import { refuse } from '@runeditrun/rer/errors';
import { fileRecords } from '@runeditrun/rer/internal/modules/portability/files.mjs';

// The manifest opens an archive. The import itself checks both files whole and names what is wrong with one.
async function manifest(path) {
 for await (const record of fileRecords(path)) return record;
}

/**
 * Chest erases a person in the row and keeps the file history without them, so a later backup cannot say which rows
 * of an older one still hold them. The older backup is refused before anything is written.
 */
export async function refuseOlderThanErasure({ path, journal }) {
 if (!journal) return;
 const [older, later] = await Promise.all([manifest(path), manifest(journal)]);
 if (older.sourceIdentity !== later.sourceIdentity || older.epoch >= later.epoch) return;
 throw refuse('Restore refused (erasure_epoch): something was permanently erased after the --input backup was made, and restoring it would bring that back. Nothing was changed. Restore the backup given with --journal instead: rer import --input FILE.');
}
