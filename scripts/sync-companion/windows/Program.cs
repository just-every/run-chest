using System.Buffers.Binary;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text.Json;
using StorageFolder = Windows.Storage.StorageFolder;
using Windows.Storage.Provider;
using static CloudFiles;

internal sealed record Entry(string Path, long? Size);

internal sealed class Provider(Stream input, Entry[] entries)
{
    private const int ChunkSize = 64 * 1024;
    private readonly object pipe = new();

    internal static int FrameSize(Stream input)
    {
        Span<byte> header = stackalloc byte[4];
        input.ReadExactly(header);
        return BinaryPrimitives.ReadInt32LittleEndian(header);
    }

    internal unsafe void Fetch(in CallbackInfo info, in CallbackParameters request)
    {
        try
        {
            if (info.FileIdentityLength != sizeof(int)) throw new IOException("Invalid placeholder identity");
            int index = Marshal.ReadInt32(info.FileIdentity);
            if (index < 0 || index >= entries.Length || entries[index].Size != info.FileSize)
                throw new IOException("Invalid placeholder version");

            // Keep the IPC stream sequential. A file is spooled privately and
            // admitted to Cloud Files only after the Node client verifies SHA-256.
            lock (pipe)
            {
                if (info.FileSize == 0)
                {
                    Check(Complete(in info, TransferData, 0), "Hydrate empty placeholder");
                    return;
                }

                using var staged = Receive(index, in info);
                var buffer = new byte[ChunkSize];
                long offset = 0;
                while (offset < info.FileSize)
                {
                    int count = (int)Math.Min(buffer.Length, info.FileSize - offset);
                    staged.ReadExactly(buffer.AsSpan(0, count));
                    fixed (byte* data = buffer)
                        Check(Complete(in info, TransferData, 0, offset, count, (nint)data), "Hydrate placeholder");
                    offset += count;
                }
            }
        }
        catch (Exception)
        {
            Complete(in info, TransferData, Unsuccessful, request.RequiredOffset, request.RequiredLength);
        }
    }

    private FileStream Receive(int index, in CallbackInfo info)
    {
        string temp = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Temp");
        Directory.CreateDirectory(temp);
        var staged = new FileStream(Path.Combine(temp, $"chest-{Guid.NewGuid():N}.download"), FileMode.CreateNew,
            FileAccess.ReadWrite, FileShare.None, ChunkSize, FileOptions.DeleteOnClose | FileOptions.SequentialScan);
        try
        {
            Console.WriteLine($"fetch {index}");
            var buffer = new byte[ChunkSize];
            long received = 0;
            bool diskError = false;
            for (int count = FrameSize(input); count != 0; count = FrameSize(input))
            {
                if (count < 0 || count > buffer.Length) throw new IOException("Download failed");
                input.ReadExactly(buffer.AsSpan(0, count));
                received += count;
                // Drain the remaining frames if the disk fills, keeping the
                // bridge usable for later opens.
                if (!diskError && received <= info.FileSize)
                {
                    try { staged.Write(buffer, 0, count); }
                    catch (IOException) { diskError = true; }
                }
                CfReportProviderProgress(info.ConnectionKey, info.TransferKey, info.FileSize, Math.Min(received, info.FileSize));
            }
            if (diskError || received != info.FileSize) throw new IOException("Incomplete download");
            staged.Position = 0;
            return staged;
        }
        catch
        {
            staged.Dispose();
            throw;
        }
    }

    internal static void RejectDelete(in CallbackInfo info, in CallbackParameters _) =>
        Complete(in info, AckDelete, AccessDenied);

    internal static void RejectRename(in CallbackInfo info, in CallbackParameters _) =>
        Complete(in info, AckRename, AccessDenied);

    internal static unsafe void Create(string root, Entry entry, int index)
    {
        string path = Path.Combine(root, entry.Path);
        long time = DateTime.UtcNow.ToFileTimeUtc();
        bool folder = entry.Size is null;
        // MARK_IN_SYNC, plus DISABLE_ON_DEMAND_POPULATION on directories.
        var placeholder = new Placeholder
        {
            Name = Path.GetFileName(path), Attributes = folder ? FileAttributes.Directory : FileAttributes.ReadOnly,
            CreationTime = time, LastAccessTime = time, LastWriteTime = time, ChangeTime = time,
            FileSize = entry.Size.GetValueOrDefault(), FileIdentity = folder ? 0 : (nint)(&index),
            FileIdentityLength = folder ? 0u : sizeof(int), Flags = folder ? 3u : 2u
        };
        Placeholder[] batch = [placeholder];
        Check(CfCreatePlaceholders(Path.GetDirectoryName(path)!, batch, 1, 0, out uint count), "Create placeholder");
        Check(batch[0].Result, "Create placeholder entry");
        if (count != 1) throw new IOException("Placeholder was not created");
    }
}

internal static class Program
{
    private static async Task<int> Main(string[] args)
    {
        try
        {
            if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22621) || !Environment.Is64BitProcess)
                throw new IOException("Windows 11 with a 64-bit .NET runtime is required");
            if (args is ["inspect", var file])
                Console.WriteLine(OnDiskBytes(file).ToString(CultureInfo.InvariantCulture));
            else if (args is ["mount", var root] && Console.IsInputRedirected)
                await Mount(root);
            else throw new IOException("Start the provider through the Chest Explorer companion");
            return 0;
        }
        catch (Exception error)
        {
            // Do not write paths or untrusted payloads from Windows exceptions.
            Console.Error.WriteLine(error is IOException ? error.Message : $"Windows provider error (0x{error.HResult:X8})");
            return 1;
        }
    }

    private static async Task Mount(string root)
    {
        using var input = Console.OpenStandardInput();
        int length = Provider.FrameSize(input);
        if (length is < 2 or > 32 * 1024 * 1024) throw new IOException("Invalid folder manifest");
        var bytes = new byte[length];
        input.ReadExactly(bytes);
        var entries = JsonSerializer.Deserialize<Entry[]>(bytes, new JsonSerializerOptions(JsonSerializerDefaults.Web))
            ?? throw new IOException("Missing folder manifest");

        ValidateRoot(root);
        if (!CreateDirectory(root, 0)) throw new IOException($"Cannot create a new mount directory ({Marshal.GetLastWin32Error()})");
        var provider = new Provider(input, entries);
        Registration[] callbacks =
        [
            new(FetchData, provider.Fetch), new(NotifyDelete, Provider.RejectDelete),
            new(NotifyRename, Provider.RejectRename), new(End, null)
        ];

        using var identity = WindowsIdentity.GetCurrent();
        string rootId = $"ChestExplorer!{identity.User!.Value}!{Guid.NewGuid():N}";
        using var stopping = new ManualResetEvent(false);
        ConsoleCancelEventHandler cancel = (_, e) => { e.Cancel = true; stopping.Set(); };
        Console.CancelKeyPress += cancel;
        bool registered = false;
        try
        {
            var registration = new StorageProviderSyncRootInfo
            {
                Id = rootId, Path = await StorageFolder.GetFolderFromPathAsync(root),
                DisplayNameResource = "Chest",
                IconResource = Path.Combine(Environment.SystemDirectory, "shell32.dll") + ",-4",
                HydrationPolicy = StorageProviderHydrationPolicy.Full,
                HydrationPolicyModifier = StorageProviderHydrationPolicyModifier.AutoDehydrationAllowed,
                PopulationPolicy = StorageProviderPopulationPolicy.AlwaysFull,
                AllowPinning = true,
                Version = "1"
            };
            StorageProviderSyncRootManager.Register(registration);
            registered = true;
            // BLOCK_SELF_IMPLICIT_HYDRATION ensures provider operations never
            // trigger a recursive content fetch.
            Check(CfConnectSyncRoot(root, callbacks, 0, 8, out long connection), "Connect sync root");
            try
            {
                for (int index = 0; index < entries.Length; index++) Provider.Create(root, entries[index], index);
                Console.WriteLine("ready");
                nint stdin = GetStdHandle(-10);
                while (!stopping.WaitOne(200) && PeekNamedPipe(stdin, 0, 0, 0, 0, 0)) { }
            }
            finally
            {
                Check(CfDisconnectSyncRoot(connection), "Disconnect sync root");
                GC.KeepAlive(callbacks);
            }
        }
        finally
        {
            Console.CancelKeyPress -= cancel;
            if (registered) StorageProviderSyncRootManager.Unregister(rootId);
        }
    }

    private static void ValidateRoot(string root)
    {
        string? drivePath = Path.GetPathRoot(root);
        if (drivePath is not { Length: 3 } || drivePath[1] != ':')
            throw new IOException("Use a new folder on a local NTFS drive");
        var drive = new DriveInfo(drivePath);
        if (drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS")
            throw new IOException("Use a new folder on a local NTFS drive");
        for (var parent = Directory.GetParent(root); parent is not null; parent = parent.Parent)
            if (!parent.Exists || parent.Attributes.HasFlag(FileAttributes.ReparsePoint))
                throw new IOException("The mount parent must exist and use no links or junctions");
    }
}
