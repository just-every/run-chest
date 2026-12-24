**Move in** (in the top bar) brings your files into Chest with their folders.
Today it takes:

- the `.zip` files that Google Drive (Google Takeout), Dropbox and Box give you
  when you download, or
- a folder on your computer, such as your Dropbox, Google Drive or Box Drive
  folder.

Ordinary downloads bring the current files and folder tree. Files take the
access of the place you put them in. With a prepared Dropbox history bundle, the
owner can also import earlier revisions and review which people get access.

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

#### Dropbox history and sharing

The installation owner can use **Move in › Dropbox history and sharing** with a
ZIP prepared from Dropbox revision downloads and sharing metadata. Create a ZIP
with `chest-dropbox.json` at the root and a ZIP entry containing the original
bytes of each revision. A Dropbox folder download uses the ordinary move-in
picker above.

1. Choose the history bundle and click **Review Dropbox bundle**.
2. Review the inventory with each revision's source ID, time, size and verified
   SHA-256. Check each source email. Chest proposes exact matches to active accounts.
   Select an account or **Leave access closed** for each person.
   If you change a mapping, review the bundle again.
3. Choose **Import files and apply reviewed access**. Files and new folders
   start restricted in the owner's **My files**. Chest checks the revision hashes,
   imports the history, and applies reviewed access allowed by current policy.
4. Copy the replacement URLs from the results and send them to the named
   recipients. Guest verification uses your Chest installation's outbound mail.
   The report lists access that stayed closed.

To retry, review the same bundle and mappings again. Chest keeps the original
file, versions, grants and links. The result says a link was already issued if
its URL is no longer on the page. Owners can revoke and replace a lost URL from
the file's sharing controls. A later publication refusal, such as a storage
limit, can leave empty destination folders for the next retry.

The manifest describes each path under **My files**. Give each Dropbox file
its stable source ID and list its revisions oldest first. Each revision needs
its Dropbox revision ID, ZIP entry path, UTC modification time, byte count and
lowercase SHA-256 of the original bytes. The newest supplied revision becomes
current. ZIP entry paths locate the original bytes for import. Chest keeps the
source file and revision IDs and modification times in file history. The review
shows source emails and link IDs alongside the intended grants and replacement
links. Chest stores the resulting Chest access records. The example below uses
`Draft terms` followed by a newline as the bytes of `originals/v1.txt`. Compute
the SHA-256 from the downloaded bytes with a tool such as `shasum -a 256`.

```json
{
  "format": "chest-dropbox-1",
  "files": [
    {
      "id": "id:dropbox-file-id",
      "path": "Contracts/Terms.txt",
      "revisions": [
        {
          "id": "dropbox-revision-id",
          "entry": "originals/v1.txt",
          "modifiedAt": "2026-07-01T08:00:00Z",
          "size": 12,
          "sha256": "3141e7920b96bf0a8caf181fe9589a1e9e6f0d70d8590ed0e1cde3fadb9f0b8e"
        }
      ],
      "grants": [{"recipient": "reader@example.com", "role": "viewer"}],
      "links": [{"id": "source-link-id", "recipient": "vendor@example.com"}]
    }
  ]
}
```

- `grants` is optional. Supported roles are `viewer`, `commenter` and `editor`.
  Use `expires` with an exact UTC timestamp when the source grant has a deadline.
- `links` is optional. Provide an opaque source link ID and the intended
  recipient's source email, or leave the recipient empty by omitting it. Use
  `expires` for the source deadline and `download: false` for preview-only links.
  Chest issues viewer links with a named recipient and its guest expiry policy.
  Leave source URLs, passwords and Dropbox credentials out of the bundle.
- The manifest accepts only the fields shown here and the optional fields named
  above. Review refuses unsupported fields and ZIP files absent from the
  manifest. ZIP directory entries are ignored. The file paths in the manifest
  define the folder tree, so empty source folders are outside this bundle format.
- A bundle supports up to 100 files, 20 revisions per file, 8 MB per nonempty
  revision and 12 MB of original bytes per file. A file can include up to 20
  grants and 10 links. Combined version metadata, including extracted text,
  must fit within 750 KB per file. Chest's file content, retention and sharing
  policies still apply.

Direct Dropbox connection, deleted files, team-folder membership, comments and
incremental catch-up remain part of the broader Dropbox Business migration
contract.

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

If this import or **Dropbox history and sharing** says that imports are off,
the owner turned them off or paused agents. The message says where they can be
opened again: see [Turn imports off](/docs/agent-adoption#turn-imports-off).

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
