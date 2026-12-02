**Move in** (in the top bar) brings your files into Chest with their folders.
Today it takes:

- the `.zip` files that Google Drive (Google Takeout), Dropbox and Box give you
  when you download, or
- a folder on your computer, such as your Dropbox, Google Drive or Box Drive
  folder.

Downloaded ZIPs and folders use the destination's existing sharing. For
Workspace files, people and named access together, use the
[Google Workspace API export](#google-workspace-api-export).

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

## Google Workspace API export

This owner-operated route takes one offline ZIP
of Google API responses and the original or exported file bytes. Google
Workspace Takeout ZIPs use the browser route above. The import reads no live
Google data, provisions no Google credentials and sends no invitations,
notifications or integration events.

### Package the export

Copy the following authenticated, read-only response bodies into the ZIP. The
ZIP layout belongs to Chest. Each JSON body uses Google's own fields and
resource types. For a paginated collection, concatenate every page's array
into one response of the same type and omit `nextPageToken` only after reaching
the final page. Use an array with zero entries where a complete list is empty.
An incomplete search or a remaining page token stops the preview.

| ZIP member | Source |
| --- | --- |
| `users.json` | [Directory users.list](https://developers.google.com/workspace/admin/directory/reference/rest/v1/users/list) for the Workspace customer. Include `id,primaryEmail,name(fullName),suspended,archived,deletionTime,isAdmin,isDelegatedAdmin`. |
| `roots/<id>.json` | [Drive files.get](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/get) of each selected My Drive root (resolve the `root` alias) or shared-drive root (use its actual drive ID). Keep one resource per root. |
| `files.json` | [Drive files.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/files/list) for the selected trees, including trash. Request `id,name,description,mimeType,createdTime,modifiedTime,parents,driveId,owners(displayName,emailAddress),trashed,explicitlyTrashed,trashedTime,size,md5Checksum,sha1Checksum,sha256Checksum,headRevisionId,webViewLink,shortcutDetails,contentRestrictions(readOnly),inheritedPermissionsDisabled,copyRequiresWriterPermission,viewersCanCopyContent,downloadRestrictions` plus the pagination fields. Include the same metadata on roots and keep roots out of the list. |
| `permissions/<id>.json` | [Drive permissions.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/permissions/list) for every item and root, with effective permissions including inherited grants. Include `id,type,role,emailAddress,expirationTime,deleted,pendingOwner,view,inheritedPermissionsDisabled,permissionDetails,allowFileDiscovery` and the pagination token. A missing list withholds the item. |
| `media/<id>` | [Drive downloads and exports](https://developers.google.com/workspace/drive/api/guides/manage-downloads). Save the binary response from `files.get?alt=media`. For Docs, Sheets and Slides, use `files.export` as DOCX, XLSX and PPTX, respectively. Use the Drive ID as the ZIP name, without an extension. |
| `revisions/<id>.json` | Optional [Drive revisions.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/revisions/list). Include revision IDs for reconciliation against the retained head. |
| `comments/<id>.json` | Optional [Drive comments.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/comments/list) with replies. Include complete reply lists if the export supplies them. |

Use `supportsAllDrives=true` where Google requires it and export shared drives
separately with the appropriate corpus before combining the lists. The
exporting operator must be able to see the same files, bytes and effective
permission records they want to move. Keep the export private. The committed
synthetic example is `tests/chest/fixtures/google-drive-api.zip` in the checkout.

### Preview and apply

Use a current installation-owner Chest session. Keep the Cookie header in a
private, mode-0600 file and pass its path. Take a restore point first if the
destination already holds business data. The command sends the export only to
the supplied HTTPS Chest origin or a loopback HTTP origin.

```sh
node scripts/drive-import.mjs workspace.zip --base "$CHEST_ORIGIN" --cookie-file "$OWNER_COOKIE_FILE"
node scripts/drive-import.mjs workspace.zip --base "$CHEST_ORIGIN" --cookie-file "$OWNER_COOKIE_FILE" --apply "$REVIEWED_FINGERPRINT"
```

The first command inventories the ZIP without writing. Review its counts,
change notes and gaps, then pass its fingerprint to the second command. The
receipt contains source IDs, eligible destination IDs, timings and a reason for
each record withheld. Repeat the same command after interruption. Each item and
its receipt are committed together. A repeat preserves native edits and keeps
an erased item erased. Changed source records are reported for reconciliation.
Use the same set of root IDs on a retry.

The CLI uses the installation owner’s browser session. The Business agent import door cannot submit or track these jobs. The JSON routes are under
`/api/chest/drive-import/`. Send `{export}` to `preview`, then
`{export,fingerprint}` to `approve`. The `export` object contains the ZIP's
`files` and `users` objects, a `roots` array, ID-keyed `permissions`,
`revisions` and `comments` objects and ID-keyed `media` entries with `size`, `sha256` and any source-listed `md5` and `sha1` digests. Publish the returned steps in order using `{ticket,base64}`
with original bytes for media steps. Tickets expire after an hour and are
bound to the owner session that approved them. The script assembles and
checks the complete receipt.

### What moves

- The destination is a new owner-managed **Google Drive move-in** space. Access
  stops at each imported item and is rebuilt using that item's effective named
  grants. Source readers, commenters and writers become viewers, commenters
  and contributors. Writers retain content editing and lose the ability to
  reshare or manage. Google ownership stays in source metadata. Chest's
  existing download and sharing policies still apply. Inherited Drive access
  becomes an explicit grant on each item where it was effective. To revoke
  that access after cutover, remove the applicable item grants or deactivate
  the person.
- Directory users arrive with their names and active or inactive state.
  Ordinary Chest sign-in works for active users. Existing identities are reused
  only when their status, display name and permitted role match. Workspace
  administration grants no Chest administrator role. Groups, domain grants,
  metadata-only permissions, deleted accounts, unproved accounts and permissions that would bypass
  destination policy get a reason in the receipt.
- Folder hierarchy, original bytes, names, descriptions and timestamps move.
  Chest rewrites colliding or incompatible names and records each change. The
  exact source name stays on the item. Source trash stays recoverable in
  Chest. Docs, Sheets and Slides hold the supplied Office conversion. Google
  URLs, shortcuts, content-locked files, missing or empty originals, earlier revisions and supplied
  review history receive separate reasons. Use **Import review threads** on
  the file page to move supported comment history after reviewing the exact
  version and identity mapping.
- This door accepts up to 2,500 items and roots, 500 users, 8 MB of JSON
  metadata and 192 MiB of expanded ZIP content. Each original can be up to
  8 MB, with Chest's existing 500 KB limit for indexed UTF-8 text. Oversize
  originals are individually reported in the receipt.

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
