Build the Explorer companion from the Chest checkout on Windows 11 x64
(22H2 or later) with a local NTFS drive, Node 22 and the x64 .NET 8 SDK.
Run these commands in PowerShell from the repository root.

```powershell
dotnet build scripts/sync-companion/windows/ChestExplorer.csproj --configuration Release
```

1. In your Chest, open **Sync devices → Connect Windows Explorer**, name the
   device and choose **Create Windows key**. Supply the key as
   `CHEST_DEVICE_TOKEN` in the companion’s private process environment.
   PowerShell 7 can prompt for it with
   `$env:CHEST_DEVICE_TOKEN = Read-Host 'Chest device key' -MaskInput`.
2. Open the Chest folder in the browser and copy the ID after `/app/items/` in
   its address. Use your Chest HTTPS origin and a new local path under your
   Windows account.

   ```powershell
   node scripts/sync-companion/windows/cli.mjs mount --origin https://chest.example --folder FOLDER_ID --root "$env:LOCALAPPDATA\Chest Files"
   ```

3. When the command reports the mount, open that directory in Explorer. In
   **Details** view, names and sizes are available before contents download.
   Open a file to fetch its contents. Close it, right-click that file and select
   **Free up space** (under **Show more options** if needed). The file remains
   listed and its contents download again the next time an app reads them.
   Preview panes and other apps may read files automatically.

The mount shows a read-only snapshot of one folder. It includes empty folders and
excludes files your account cannot download. Each online-only read rechecks
access, the folder path and the version before retrieving the original. Chest
checks the device key, download permission, mounted folder, path and current
version at the content endpoint.
Use a fresh mount to pick up changes to the folder or its current versions.
Rename any files whose names conflict with Windows naming rules before mounting.

Keep the command running while using the mount. Press Ctrl+C to disconnect and
unregister it. Windows removes online-only placeholders and keeps fully downloaded
files as ordinary local copies. Cached files are readable locally even after the
key is revoked. Use a private directory and free space on files before closing the
companion when you want Windows to discard those cached copies. Remove the key
from PowerShell after use with `Remove-Item Env:CHEST_DEVICE_TOKEN`.

To preview the names and sizes without mounting, use `list` with the same
`--origin` and `--folder` options. Use a literal loopback origin and
`--allow-http` for local HTTP testing.

## Run the local Windows journey

From a disposable checkout on Windows 11, install the locked Chest dependencies
and build the Worker and the native helper. Run the test from an interactive
Windows session with Explorer available.

```powershell
pnpm install --frozen-lockfile
pnpm run build
dotnet build scripts/sync-companion/windows/ChestExplorer.csproj --configuration Release
node tests/chest/windows-explorer.mjs --native
```

The test creates a temporary Chest, enrolls a device, and counts the bytes from
the real sync endpoint. It checks the Explorer listing and NTFS residency before
and after opening a file, then checks the shell’s **Free up space** action. If
Windows does not expose the localized action to Shell automation, run with
`--native --manual-free` and choose it in Explorer when prompted.
