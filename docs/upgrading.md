Keep the exact adapted source commit, a private Chest archive, and your setup
answers and provider settings for each release you operate. The archive carries
records and policies saved in Chest. Source edits, including `src/branding.json`
and changes to installed-page wording, travel through Git. Store secrets in
your private configuration store.

## Rehearse the source upgrade

1. Stop dev and preview and make a private pre-upgrade archive. Save the
   current adapted source commit and upstream tag alongside the backup receipt.
   Keep the running checkout at that commit until the rehearsal is accepted.
2. In a separate clone of your adapted source, start a rehearsal branch at the
   commit you recorded. Add Chest as the `upstream` remote if needed, then fetch
   the release you intend to adopt. Substitute your target tag for `v0.2.4`.

   ```sh
   git switch -c upgrade-rehearsal SAVED_SOURCE_COMMIT
   git remote add upstream https://github.com/just-every/run-chest.git
   git fetch upstream tag v0.2.4
   git merge --no-ff --no-commit v0.2.4
   ```

3. Check `git status --short` and `git diff --name-only --diff-filter=U`.
   Review what the release changed even if Git merged cleanly. Keep both the
   release's source changes and the business's intended settings. If setup has
   modified tracked `src/branding.json`, compare it with your saved answers.
   Preserve released migrations and their checksums. Resolve input files
   first and stage new source files, then regenerate `sources.lock.json` with
   `node scripts/edition-authoring/cli.mjs lock` and check them with the same
   CLI's `check` command. For changes to `CONTRACT.md`, run
   `node src/base/contract-docs.mjs write` and `check` before regenerating the
   edition lock. Stage the resolutions and commit the merge.
4. Run `rer install` in the rehearsal clone and use the restore drill below.
   If you need to abandon the rehearsal before committing the merge, use
   `git merge --abort` in that clone.

## Rehearse the data upgrade

Use [Backup and restore](/docs/backup-and-restore) to restore the archive into
an empty copy of the **previous adapted revision**, with its original runtime
pins. Keep rehearsal access private. Reapply setup there and confirm the owner
and a scoped colleague can work. Stop the rehearsal server. The rehearsal clone
can be cloned locally so that the new recovery copy has both Git revisions.
Check out the tested merge commit in that
same rehearsal checkout, then run `rer install` and `rer dev` so the normal
forward migrations run against the restored store. If you made an archive
while staff were still working, quiesce writers and take a new backup before
the real upgrade.

Compare record counts, business fields, exact version hashes, approval
history, and the settings and grants your workflow depends on. Exercise the
same allowed and denied actions as the scoped colleague. Stop the rehearsal
server and run the checks in `AGENTS.md` on the merged source. Once accepted,
advance the actual installation to the tested commit and run the matching
install and start steps. For a hosted installation, follow its separate
[backup procedure](/docs/backup-and-restore#back-up-a-hosted-chest).

If an upgrade stops after migrations begin, keep that store for diagnosis.
Restore the pre-upgrade archive into a new empty copy of the previous adapted
revision, reapply private setup, and check access and originals there before
resuming work. For backups produced by older editions, follow the legacy
archive isolation steps in the restore guide before returning a copy to use.
