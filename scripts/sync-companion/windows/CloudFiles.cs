using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

// Cloud Files API structures from cfapi.h. The explicit union offsets are the
// Windows 11 64-bit ABI, including the alignment before the union.
internal static class CloudFiles
{
    internal const uint FetchData = 0, NotifyDelete = 9, NotifyRename = 11, End = uint.MaxValue;
    internal const uint TransferData = 0, AckDelete = 6, AckRename = 7;
    internal const int Unsuccessful = unchecked((int)0xC000CF12);
    internal const int AccessDenied = unchecked((int)0xC000CF18);

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    internal delegate void Callback(in CallbackInfo info, in CallbackParameters parameters);

    [StructLayout(LayoutKind.Sequential)]
    internal struct Registration(uint type, Callback? callback)
    {
        internal uint Type = type;
        internal Callback? Function = callback;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct CallbackInfo
    {
        internal uint Size;
        internal long ConnectionKey;
        internal nint Context, VolumeGuidName, VolumeDosName;
        internal uint VolumeSerialNumber;
        internal long SyncRootFileId;
        internal nint SyncRootIdentity;
        internal uint SyncRootIdentityLength;
        internal long FileId, FileSize;
        internal nint FileIdentity;
        internal uint FileIdentityLength;
        internal nint NormalizedPath;
        internal long TransferKey;
        internal byte PriorityHint;
        internal nint CorrelationVector, ProcessInfo;
        internal long RequestKey;
    }

    [StructLayout(LayoutKind.Explicit)]
    internal struct CallbackParameters
    {
        [FieldOffset(16)] internal long RequiredOffset;
        [FieldOffset(24)] internal long RequiredLength;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct OperationInfo
    {
        internal uint Size, Type;
        internal long ConnectionKey, TransferKey;
        internal nint CorrelationVector, SyncStatus;
        internal long RequestKey;
    }

    [StructLayout(LayoutKind.Explicit, Size = 40)]
    internal struct OperationParameters
    {
        [FieldOffset(0)] internal uint Size;
        [FieldOffset(12)] internal int Status;
        [FieldOffset(16)] internal nint Buffer;
        [FieldOffset(24)] internal long Offset;
        [FieldOffset(32)] internal long Length;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    internal struct Placeholder
    {
        [MarshalAs(UnmanagedType.LPWStr)] internal string Name;
        internal long CreationTime, LastAccessTime, LastWriteTime, ChangeTime;
        internal FileAttributes Attributes;
        internal long FileSize;
        internal nint FileIdentity;
        internal uint FileIdentityLength, Flags;
        internal int Result;
        internal long CreateUsn;
    }

    [DllImport("cldapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    internal static extern int CfConnectSyncRoot(string path, [In] Registration[] callbacks,
        nint context, uint flags, out long connectionKey);

    [DllImport("cldapi.dll", ExactSpelling = true)]
    internal static extern int CfDisconnectSyncRoot(long connectionKey);

    [DllImport("cldapi.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    internal static extern int CfCreatePlaceholders(string directory, [In, Out] Placeholder[] placeholders,
        uint count, uint flags, out uint processed);

    [DllImport("cldapi.dll", ExactSpelling = true)]
    internal static extern int CfExecute(in OperationInfo info, in OperationParameters parameters);

    [DllImport("cldapi.dll", ExactSpelling = true)]
    internal static extern int CfReportProviderProgress(long connectionKey, long transferKey, long total, long completed);

    [DllImport("cldapi.dll", ExactSpelling = true)]
    internal static extern int CfGetPlaceholderInfo(SafeFileHandle file, uint infoClass,
        [Out] byte[] buffer, uint bufferLength, out uint returnedLength);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    internal static extern SafeFileHandle CreateFile(string path, uint access, uint share,
        nint security, uint disposition, uint flags, nint template);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool CreateDirectory(string path, nint security);

    [DllImport("kernel32.dll")]
    internal static extern nint GetStdHandle(int handle);

    [DllImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    internal static extern bool PeekNamedPipe(nint pipe, nint buffer, uint bufferSize,
        nint bytesRead, nint bytesAvailable, nint bytesLeft);

    internal static void Check(int result, string operation)
    {
        if (result < 0) throw new IOException($"{operation} failed (0x{result:X8})");
    }

    internal static int Complete(in CallbackInfo callback, uint type, int status, long offset = 0,
        long length = 0, nint buffer = default)
    {
        var info = new OperationInfo
        {
            Size = (uint)Marshal.SizeOf<OperationInfo>(), Type = type,
            ConnectionKey = callback.ConnectionKey, TransferKey = callback.TransferKey,
            RequestKey = callback.RequestKey, CorrelationVector = callback.CorrelationVector
        };
        var parameters = new OperationParameters
        {
            Size = type == TransferData ? 40u : 16u, Status = status,
            Buffer = buffer, Offset = offset, Length = length
        };
        return CfExecute(in info, in parameters);
    }

    internal static long OnDiskBytes(string path)
    {
        // FILE_READ_ATTRIBUTES, share read/write/delete, OPEN_EXISTING,
        // FILE_FLAG_OPEN_REPARSE_POINT. Inspection must not hydrate the file.
        using var file = CreateFile(path, 0x80, 7, 0, 3, 0x00200000, 0);
        if (file.IsInvalid) throw new IOException($"Open placeholder failed ({Marshal.GetLastWin32Error()})");
        var buffer = new byte[8192];
        Check(CfGetPlaceholderInfo(file, 1, buffer, (uint)buffer.Length, out _), "Inspect placeholder");
        return BitConverter.ToInt64(buffer);
    }
}
