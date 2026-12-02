# Repair a device sync queue

Chest includes a runnable Node 22 companion for one selected Chest folder. It
downloads the folder's currently visible descendants into a real local directory,
then sends edits to those tracked files through Chest's device API. It records
actual file hashes, interrupted downloads, conflicts and cache health. It is a
command line companion; it does not install a native app or a background service.

In **Sync devices**, enroll a device and keep its one-time credential private.
Supply it through `CHEST_DEVICE_TOKEN` in the companion process's environment,
using a private secret manager or environment file outside this checkout and any
served directory. Do not put a credential in arguments, source or shell history.
Choose the folder's stable ID and a local directory that is not served publicly.

```sh
node scripts/sync-companion/cli.mjs --origin https://chest.example --folder FOLDER_ID --root /private/path/chest-files
```

Use an HTTPS origin, without a path, credentials or query. TLS verification stays
enabled and redirects are refused. `--allow-http` permits local tests only at
literal `localhost`, `127.0.0.1` or `[::1]`.

The first run downloads visible files; it never uploads unrelated existing local
files. An existing local file with different bytes waits as a conflict. Later
runs hash local files, refresh the authorized server tree and compare original
response bytes with the server's SHA-256 and size. A file is reported
`up-to-date` only after both ends match an exact current version. Edits to a
tracked file use its stored base version in `If-Match`. If that base is stale,
Chest keeps the current remote version and creates a named conflict copy from
the local bytes. The companion preserves the local file and reports the conflict
copy for a person to inspect.

In **Sync repair**, open the server file and the preserved conflict copy, then
choose **Keep the server version current** or **Make the preserved offline copy current**.
Save the choice and run the companion again. The choice applies to the versions
shown and uses the device's current access. If either the server version or
the working file changes while the choice is pending, review the change and
choose again. If access is removed, the local edit stays on disk. Choices
on a paused queue wait for resume. The offline choice adds a version to the
server file. When a choice replaces the working file, the companion keeps its
prior bytes under `.chest-sync/retained/`. Both originals stay available through
the server file's version history and the named conflict copy, which starts
with the source file's restrictions. Files with an approved version
still require ordinary review before a replacement can become current.
For conflicts created before this picker was available, recover the originals
from the named copy and the server file's version history.

Pause transfers with:

```sh
node scripts/sync-companion/cli.mjs --origin https://chest.example --folder FOLDER_ID --root /private/path/chest-files --pause
```

The paused queue survives process exit. Repeating the ordinary command does not
resume it. `--resume` is explicit local permission to continue; a matching resume
grant issued through Chest's sync repair workflow also resumes it. `--pause`
wins over a grant. The companion consumes the current grant before sending its
new queue report, then reports actual queue state before and after transfers.
Reports continue while paused; file uploads and downloads do not.

State and partial downloads live under `.chest-sync/` inside the local root.
Its directories are private (0700), state and new downloaded files are private
(0600), and the manifest is written atomically with a durable rename. A process
lock prevents concurrent companion runs against the same root; a lock belonging
to a process that has exited can be recovered on the next run. A root is bound
to one origin and folder. Keep that state with its directory: it contains base
versions and queue evidence, but never the device credential.

After an interrupted download, rerun the command. It resumes the immutable
version using a range request and hashes the complete assembled file before
publishing it. A changed remote version gets a separate staging file; partial
bytes are not mistaken for a completed local file. Low free space produces
`insufficient_cache`, retaining the queue. Prior cache bytes replaced by a
verified remote version are retained privately under `.chest-sync/retained/`.
No automated cache deletion is performed.

Revoked access, unsafe paths and uncertain upload outcomes wait for a person.
For an interrupted content upload with no receipt, check the remote version
history and conflict items, preserve the wanted local bytes and reconcile them
before starting with a new local root. For a saved conflict choice, rerun the
companion after an interruption. Chest returns the recorded version of a
committed choice, even if another edit has since become current. The companion
verifies that version and reconciles later edits through the normal queue.
In the sync mode the companion leaves local and remote files intact and never
widens permissions. Revocation leaves existing local bytes in place.

This sync mode handles up to 500 tracked files per folder/root. It leaves local
deletions, renames, remote path changes and cache maintenance to you. Use the
upload-only backup mode below to send new files and local deletions to Chest.
Symlinks, hard-linked local files, path traversal, reserved metadata
names and ambiguous local paths are refused. Existing local permissions are
preserved; new files are private. A concurrently open editor's prior inode is
retained when a verified remote version replaces an unchanged cached file.

The command prints JSON with each tracked path, base version, observed local
checksum, queue state and reason. Exit 0 means verified or intentionally paused,
2 means queued/conflicted/failed work remains, and 1 means an invocation or
transport failure. The importable entry point is
`runCompanion({ origin, folder, root, token, pause, resume, allowHttp, fetch })`
from `scripts/sync-companion/run.mjs` or `cli.mjs`; omitted `fetch` uses Node's
normal fetch. Integration callers can supply the real Worker's HTTP transport.

## Back up a computer folder

Open **Files → Sync devices → Command-line companion** and create a companion
key named for this computer. Supply the key through `CHEST_DEVICE_TOKEN` as
described above. Choose an existing folder, for example Documents.

```sh
node scripts/sync-companion/cli.mjs --origin https://chest.example --backup --root "$HOME/Documents"
```

The backup appears in **My files** inside the device-named folder. Its name
defaults to the local folder's name. Use `--name NAME` on every run if you choose
a different name. Each command runs once. Repeat it to upload new files and
create versions for edits. Local deletions of previously backed-up items go
to Chest's **Trash**, where they can be restored. Keep the private `.chest-sync`
state in the source folder so each run tracks the same items. The companion
reserves directories named `.chest-sync` and leaves them on the computer.

**Sync devices** shows each backup's last successful run, a link to its folder,
and an ID for restoring it. On a replacement computer, sign in to the same
Chest account, create a new companion key, and use the backup's restore ID.

```sh
node scripts/sync-companion/cli.mjs --origin https://chest.example --restore BACKUP_ID --root "$HOME/Recovered Documents"
```

Restore downloads the current originals and verifies their SHA-256 hashes.
If a run was interrupted, the folder can include changes made since the last
successful run. Each original is kept in version history or Trash.
Choose an empty destination or retry in the same folder. A retry reuses
matching files. Extra paths and files with different bytes stop the restore.
Backup uses Chest's direct upload limits of 8 MB per original and 500 KB for
text classified by the uploader. Chest's usual content and storage policies
apply. If files are added or changed in My files, reconcile the backup with the
local folder before running it again. To keep a file recovered from Trash in the
backup, put its original bytes back at the corresponding local path.
