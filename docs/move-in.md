**Move in** (in the top bar) brings your files into Chest with their folders.
Today it takes:

- the `.zip` files that Google Drive (Google Takeout), Dropbox and Box give you
  when you download, or
- a folder on your computer, such as your Dropbox, Google Drive or Box Drive
  folder.

What arrives is every file and its folder tree. Sharing settings, shared links,
comments and earlier versions from those services are **not carried over yet**:
the files take the access of the place you put them in, so share them again in
Chest once they are in. Chest has no direct connection to those services yet, so
you download first, then move in.

## Get your files out

### Google Drive

1. Go to [takeout.google.com](https://takeout.google.com) and sign in.
2. Choose **Deselect all**, then tick **Drive** only. To take only some folders,
   choose **All Drive data included** and pick them.
3. Choose **Next step**: **Export once**, file type **.zip**, and the largest file
   size offered.
4. Choose **Create export**. Google emails you when it is ready; download every
   `.zip` it lists.

Google Docs, Sheets and Slides arrive as Word, Excel and PowerPoint files.
Takeout includes what is in My Drive, not shared drives or files other people own.
In Chest the files arrive in a folder named **Google Drive**.

### Google Drive API snapshot for agents

Use the Drive API snapshot when the company has a directory and needs to
reconcile individual files, people and permissions. Use one selected Drive
root per ZIP. Chest consumes saved Google responses and file bytes from a
read-only capture. This command requires the ZIP layout below. A ZIP downloaded
from Google Takeout currently works only in the browser workflow above.

| ZIP entry | Google response or bytes |
| --- | --- |
| `files.json` | [Drive v3 files.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list). Merge all pages into one `files` array and include trashed items. Keep IDs, names, MIME types, parent IDs, descriptions, owners, creation and modification times, trash flags and times, download restrictions, and available IDs, sizes and checksums. |
| `users.json` | [Admin SDK users.list](https://developers.google.com/workspace/admin/directory/reference/rest/v1/users/list), with all pages merged into `users`. Include primary email, full name, suspended and archived status. Optional when a directory is unavailable. |
| `content/<file ID>` | Original [files.get with alt=media](https://developers.google.com/workspace/drive/api/guides/manage-downloads) bytes, or [files.export](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/export) bytes in DOCX, XLSX or PPTX for Docs, Sheets or Slides. |
| `permissions/<file ID>.json` | [permissions.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/list), with all pages merged into `permissions`. Include effective named permissions on each item, including inherited rights. An inline `permissions` array in the Drive file record is also accepted. |
| `revisions/<file ID>.json` | Optional [revisions.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/list) response, for reconciliation. |
| `comments/<file ID>.json` | Optional [comments.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/comments/list) response with replies and deleted records, for reconciliation. |

Keep the exact Google IDs and omit consumed page tokens. The importer refuses
an incomplete response. The ZIP layout groups the API responses and downloaded
bytes by ID, so there is no path-based guessing for duplicates. Pass the actual
parent ID of items at the export root as `--root`; omit the root itself from
`files.json`.

Create a new Chest team space with the installation owner as its only member.
Make a private restore point if the installation already holds data. Point the
script at that space and an existing owner session. The session file has mode
`0600` and contains the HTTP Cookie header value. Keep it out of source control
and receipts.

```sh
timeout 10m node scripts/move-in-drive.mjs --export drive.zip --root DRIVE_ROOT_ID \
  --space CHEST_SPACE_ID --origin http://127.0.0.1:8787 --session-file "$HOME/.chest-session" \
  > drive-preview.json
```

The preview lists proposed destination names and parents, byte sizes and SHA-256
digests, and the people and roles for named grants. Chest checks live identity,
space and sharing policy on apply. Review the receipt, then repeat the command with
`--apply PREVIEW_FINGERPRINT` and save its output as the apply receipt. The
fingerprint binds the ZIP bytes, root and destination. Re-running with the same
inputs skips completed work, resumes outstanding original uploads, and flags
detected conflicts with native edits. The command exits 0 on a complete apply,
2 after writing an apply receipt with gaps, or 1 on a fatal error.

Files retain their original bytes or the supplied Office export, source
timestamps and description. Where Chest requires a different name, the
destination name changes and the original is visible on the file page. Trash
remains restorable. Each file starts private. Named viewer and commenter grants
carry from the file's effective permissions when Chest policy allows them.
Writer permissions require review because Chest's item editor role also
confers move, trash and share rights. People from the directory are active
members or inactive according to their source status.
Provisioning creates no invitation, session, notice or email. Native operational
alerts still apply to file changes. For example, crossing 90% of a space's
storage limit emails its managers when mail is configured. People use their
normal Chest sign-in. Existing accounts with conflicting names or status
require review. When the active source owner matches the installation owner by
email, Chest keeps the existing owner display name and records any difference.

The receipt accounts for supplied records by Google ID and reason. Historical
revisions, comments and replies, shortcuts, old Google URLs, unsupported
native types, expiring permissions and group, domain, public, ownership and
shared-drive manager mappings require follow-up. Old URLs inside document
bytes stay in the original content. Capture a separate inventory for Vault
holds, labels, Shared Drive policies and any objects outside the selected
root. Keep Google available until the company resolves these cutover gaps.

### Dropbox

1. Go to [dropbox.com](https://www.dropbox.com) and open **All files**.
2. Tick the folders you want, or open a folder, then choose **Download**.
3. Dropbox gives you a `.zip`. Each download must be under 250 GB and fewer than
   10,000 files, so take big folders one at a time.

With the Dropbox desktop app you can instead choose its folder on your computer.

### Box

1. Go to [app.box.com](https://app.box.com) and open **All Files**.
2. Tick the folders you want, then choose **Download**.
3. Box gives you a `.zip`. Box refuses very large downloads (about 15 GB), so take
   big folders one at a time.

With Box Drive you can instead choose its folder on your computer.

## Bring them in

1. Open **Move in**.
2. Under **Put them in**, choose **My files**, a team space or a folder you can
   add to.
3. Choose **The .zip files you downloaded** (you can pick several Takeout parts at
   once), or **A folder on this computer**.
4. Choose **Start move-in**.

Chest makes each folder, then uploads each file with the same checked upload as
any other, showing the progress, what was added, what was skipped and anything
it could not take. Leave the page open while it runs. If it stops (a closed tab,
a lost connection, or **Stop**), choose the same files and start again: files
already there are skipped and a half-sent file carries on where it was.

Chest skips a file whose name is already taken in that folder, and empty
files. It keeps a file in a folder of the same name that is already there, so a
second move-in merges into the first. A file damaged inside the zip, or one
compressed in a way Chest cannot read, is listed under **Not added**; unzip the
download on your computer and choose the folder instead.

## The Library's archive move-in

The Library (records with sign-off) has its own importer, for the owner, under
**Move in › Library archive move-in**. It reads one JSON file in the documented
`chest-archive-1` format ([ARCHIVE.md](https://github.com/just-every/run-chest/blob/main/ARCHIVE.md)),
previews every item before anything is written, and files each record private
and unapproved. Use it only when you are moving records that need an owner, a
reviewer and an approved version.

## Import rules moved from the contract

Moved out of CONTRACT.md on 28 October 2026; the contract links here where it needs these rules.

- Base D1 journal/native target publish inert records, resume after restart and undo only untouched batches.
- It is anchored to the quoted text, cell, slide, or PDF or image page and region, located from the export's comment ranges and the API's `anchor` and `quotedFileContent`.
- **Authors:** the Drive API does not return comment authors' email addresses or permission IDs, so Chest matches each author by evidence, in this order:
- (1) for domain users, the migration lists each file's comments as each migrating user under its domain-wide delegation, and the API marks that user's own comments and replies with `me`;
- (2) the Drive Activity API's comment actors, resolved to directory users through the Admin SDK Directory API;
- (3) for anyone left, the author's display name matched against the file's permission list, the domain directory and existing SHARE-005 guests, which is only a proposal, applied once the owner confirms it in the MIGRATE-001 mapping preview.
- **Mentions and action items:** the API's `mentionedEmailAddresses` become EDIT-003 mentions of the mapped people, and a mention grants no access.
- An assigned comment keeps its assignee from `assigneeEmailAddress` and becomes an open task in that person's EDIT-003 and FOLLOW-001 task lists, keeping its source age.
- If the assignee was not migrated or cannot open the migrated file, no access is granted: the report names the assignee and the reason, the task goes to the file's owner (for a space file, the space's managers), and the owner is offered EDIT-001's one-step grant.
