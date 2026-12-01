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

### Dropbox

1. Go to [dropbox.com](https://www.dropbox.com) and open **All files**.
2. Tick the folders you want, or open a folder, then choose **Download**.
3. Dropbox gives you a `.zip`. Each download must be under 250 GB and fewer than
   10,000 files, so take big folders one at a time.

With the Dropbox desktop app you can instead choose its folder on your computer.

### Box

1. Go to [app.box.com](https://app.box.com) and open **All Files**.
2. Tick the folders you want, then choose **Download**.
3. Box gives you a `.zip`. Take big folders one at a time. Box may omit empty
   subfolders from the ZIP.

With Box Drive you can instead choose its folder on your computer.

#### Box report and Library records

For records you want to file in the Library, download the folder ZIP and have a
Box admin open **Admin Console → Reports → Create Report → Folders & Files**.
Scope the report to the same folder on plans that support filtering. Select
**Path**, **Item ID** and **Item Type**. Select **Metadata**
for template values, or select the governance columns to inventory holds and
retention. Box offers those columns in separate reports. Download every
`folder_and_file_tree_run_on_…_Page_….csv` from the completed report.
[Box download help](https://support.box.com/hc/en-us/articles/360044196153-Common-Issues-with-Downloading-Files)
and the [Box report instructions](https://support.box.com/hc/en-us/articles/4415104536339-Folders-and-Files-Report)
describe the exports.

In Chest, open **Move in → Library archive move-in → Box export** and pick the
ZIP, its CSV pages, a destination collection, document type, owner and reviewer.
Chest fills typed fields when exactly one exported field of the same name has
a compatible value. Preview flags any required Chest field it cannot fill.
A batch supports up to 100 report rows,
an 8 MB ZIP and 8 MB of expanded originals, and up to ten CSV pages totaling
1 MB. Preview shows the file hashes, mappings and gaps. Apply the reviewed
fingerprint, then use the batch reference to reconcile the retained originals or
undo an untouched import.

Current originals become private, unapproved Library records. Source paths,
Box IDs, owner names and logins, reported sizes and dates, and any exported
template values stay as source provenance. The Library does not recreate Box
folders, template definitions, permissions, shared links, comments, tasks,
approvals, earlier versions or ad-hoc metadata. Check governance in Box before
selecting content. If the report identifies a governed original in the ZIP,
Chest shows it in the plan and blocks Apply. Keep those originals under their
source controls. Use ordinary ZIP move-in to recreate a folder tree in Files.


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
**Move in › Library archive move-in**. The Chest archive option reads one JSON file in the documented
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
