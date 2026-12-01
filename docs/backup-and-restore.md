One export holds your whole Chest in one file: team spaces, folders and files,
every original and version, people, groups, roles and grants, the
Library's document types, typed fields, relationships and review decisions,
completed work, trash, the audit trail, move-in history and saved sharing policy.
The native archive excludes sign-in sessions and private setup configuration.
New exports preserve sharing and request definitions, original expiry and
download or upload history. They remove access digests, password proofs,
signer PIN credentials and related session credentials. Restored links and
file requests are inactive. Keep the exact adapted source
commit and your private setup information separately. Branding written to `src/branding.json`
and any edited wording or style files are part of that source commit.

This page is for Chest on your computer. A hosted Chest is backed up with its own
command; see [Back up a hosted Chest](#back-up-a-hosted-chest) below.
`rer export` saves only the copy on this computer and refuses a hosted address.

## Export

Stop all writers, including dev and preview, then export into the `exports`
folder inside your Chest folder. Use a new archive filename for each backup.
Commit the source and branding you are running before recording the commit.

```sh
rer dev --stop &&
  rer preview --stop &&
  git diff --quiet HEAD &&
  (umask 077
   mkdir -p exports &&
     rer export --output exports/library.rer --json > exports/library.export.jsonl &&
     git rev-parse HEAD > exports/library.source-commit &&
     sha256sum exports/library.rer > exports/library.sha256)
```

Export and restore take time in proportion to your files: on a busy computer,
about half an hour for each gigabyte (1.2 GB took 29 minutes to export and 37 to
restore). Wait for exit status 0 and the final result before copying the archive.
The JSON log has the archive receipt with table counts, original count, content
and archive hashes, and exclusions. The separate file checksum is for checking
the copy on disk. On macOS, use `shasum -a 256` in place of `sha256sum`.

The file holds your private originals and records. Keep the archive, receipt,
commit and checksum together in private storage, with a second copy away from
this computer. Verify that copy with `sha256sum -c exports/library.sha256`
from a directory with the same `exports` layout, or `shasum -a 256 -c` on macOS.
Use [Move in](/docs/move-in) for importing files from another service.

## Restore into a fresh Chest

Clone your adapted source and check out the recorded source commit. For an
unmodified installation, use the upstream repository at the recorded commit.
Keep the destination empty. `rer dev` can set up a fresh owner on its own, so
wait until the import has completed before running setup or dev.

```sh
git clone YOUR_SOURCE_REPOSITORY chest-restored
cd chest-restored
git switch --detach SAVED_SOURCE_COMMIT
rer install
umask 077
mkdir -p exports
```

Copy the archive and checksum into the new checkout's `exports` folder as private
regular files. Verify the copy before running `rer import`.

```sh
sha256sum -c exports/library.sha256 &&
  rer import --input exports/library.rer --yes --json > exports/library.import.jsonl
```

RER reads the whole archive and checks every part before it restores anything.
It refuses a damaged archive or a Chest that already holds data. For an older
archive, check for later erasures before using it in a recovery. See
[Source erasures and recovery](https://github.com/just-every/run-chest/blob/main/ARCHIVE.md#source-erasures-and-recovery).

If a restore stops partway (an error, a closed terminal, a restart), run the same
`rer import` command again in the same copy: it starts over. If it is refused
because the copy now holds data, clear that copy with `rer reset --yes` and run
the import again. Your archive is never changed by a restore.

## After a restore

Restored people and grants use the original email addresses. Set up the owner
with the original address, reapply private setup answers where needed and invite
staff again at their original addresses so they can sign in afresh.

```sh
rer setup --owner-email you@example.com --owner-name "Your Name"
rer dev
```

Old sign-in links and sessions do not open the restored Chest.
Current native import refuses archives whose records still carry the old link
or session authority (`staged_validation`). If the source installation is
available, upgrade it and make a fresh export. Otherwise recover using the
recorded older revision on an isolated machine, with no staff or public
access. Stop it, upgrade the recovery copy and export again before restoring
into the current revision. Keep that legacy archive under owner custody.

Before returning to work, finish first-run setup and check Library and Files
counts, search for a known business field or relationship, and download the
current and earlier originals. Compare their SHA-256 values with the source.
Check one saved workflow rule and [a teammate's access](/docs/access#check-a-teammates-access).

## Start over

`rer reset --yes` removes every record and setting from this copy of Chest.
Export first if anything should survive.

## Back up a hosted Chest

`rer export` without a target saves the copy on your computer. For a native
installation archive, use `rer export --target remote --origin YOUR_DEPLOYED_HTTPS_ORIGIN
--output exports/hosted.rer` with your deploying credentials in the process
environment and the matching `.rer/deploy` record in this checkout. Restore that
archive with `rer import --target remote --origin YOUR_DEPLOYED_HTTPS_ORIGIN
--input exports/hosted.rer --yes` into an empty deployment. See
[Linux server installation](/docs/server) for moving between targets.

For Chest's existing hosted backup directory format, run the hosted backup from
the same folder:

```sh
rer run hosted-backup --environment production --env-file chest.env
```

`rer run` uses the Node that rer keeps for itself, so this works right after the
`install.sh` install with nothing else to set up. If something stops it (a wrong
environment name, the wrong Cloudflare token, a dropped connection), it says so
in one line and saves nothing partial you need to clean up: fix that and run the
same command again.

It saves the whole database (with `wrangler d1 export --remote`) and every
original file from the bucket, each checked against its SHA-256, into a new
folder such as `exports/hosted-production-2026-10-17T09-00-00`, readable only by
you. The folder holds every file and record, so keep it private and keep a
second copy somewhere safe.

## Restore a hosted backup

Restore into a freshly deployed environment of the same Chest version, before
anyone adds files to it:

```sh
rer deploy --environment production --env-file chest.env
rer run hosted-restore --environment production --input exports/hosted-production-2026-10-17T09-00-00 --env-file chest.env
```

The restore checks the backup's checksums, that the database versions match and
that the new Chest holds nothing yet, before it writes anything. It puts every
original back, then replaces the database with the backup's. People sign in
again by email. If you read scans with an AI model key, enter the key again
under **People & settings**. Company sign-in is locked to the deployment it was
saved in, so the restore switches it off: if you used it, enter your provider's
details again under **People & settings › Company sign-in** and test it. SCIM
tokens, links and file requests keep working. Invitations sent before the backup
stop working: invite anyone who had not accepted yet again, with the same email.

## Remove a hosted Chest

Removal deletes the Worker, the database and the bucket, with every file in
them. Back up first, then remove from the folder that deployed it:

```sh
rer run hosted-backup --environment production --env-file chest.env
rer deploy --environment production --env-file chest.env --remove --yes
```

Remove only after the backup ends with "Backed up … to exports/…". If the backup
stopped with a message instead, nothing is removed yet: fix what it names and
back up again before you remove.

rer deletes only what this environment's deploy created, then reads back that
none of it remains. The address stops working at once.
