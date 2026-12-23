// Every line of the homepage's copy: the owner-accepted structure (desk-chest/README.md and page-s1/page-01 …
// page-11), worded to what the current release does. docs/CLAIMS.md maps the original capability claims to the
// clauses behind them. A "\n" is the desk's line break on wide screens and a space on phones.

export const heroCopy = {
  sub: 'Team file storage you share and search in the\nbrowser, and that files what arrives.',
  /** The hosted demo (deploy-demo.json, DEMO.md). */
  demo: 'https://demo.run-chest.com/',
}

export type SectionCopy = { eyebrow: string; ink: string; grad: string; lead: string }

/** One supplier's folder, Sat Sep 26 to the renewal: each section's date eyebrow, two-tone heading and lead. */
export const sectionCopy = {
  moveIn: { eyebrow: 'Move in', ink: 'Bring your files\n', grad: 'with\u00a0you.', lead: 'Import the downloads Dropbox, Google Drive\nand Box give you, folders and all. A prepared\nDropbox history bundle can also bring revisions,\nreviewed grants and named replacement links.' },
  folder: { eyebrow: 'One supplier, end to end', ink: 'Follow ', grad: 'one folder.', lead: 'Acme Supply joined in October. Everything about them lives here.' },
  arrivals: { eyebrow: 'Fri, Oct 2 · Arrivals', ink: 'Files that\n', grad: 'file themselves.', lead: 'Where you allow it, the Chest agent\nreads what lands in an inbox folder,\nnames it, files it and closes links\nshared too widely. Filing uses your\nAI key; email arrives once Chest is\non your Cloudflare account.' },
  road: { eyebrow: 'Fri, Oct 9 · On the road', ink: 'On every desk\n', grad: 'and phone.', lead: 'Open Chest in the browser on any\ncomputer, and add photos from your\nphone. A command-line tool syncs one\nfolder when you run it, and keeps both\ncopies if edits clash.' },
  pricing: { eyebrow: 'Wed, Oct 14 · Pricing', ink: 'Open it and\n', grad: 'edit together.', lead: 'Word, Excel and PowerPoint files\nopen in the browser. Add the bundled\nCollabora editor to edit at the same\ntime, comment, and keep one copy.' },
  shareOut: { eyebrow: 'Tue, Oct 20 · Contract out', ink: 'Share out. ', grad: 'Collect in.', lead: 'Send a link with a password and an expiry, and ask for files back without an\u00a0account.' },
  signOff: { eyebrow: 'Wed, Oct 28 · Sign-off', ink: 'Every version,\n', grad: 'kept.', lead: 'Restore any earlier version in one click.\nA sign-off stays with the exact version\nthat was approved.' },
  closeOut: { eyebrow: 'Mon, Nov 30 · Close out', ink: 'The right version ', grad: 'reached everyone.', lead: 'Send the approved version, see who confirmed it, and close the links left open.' },
  renewal: { eyebrow: 'Oct 2027 · Renewal', ink: 'Find the sentence\n', grad: 'inside the file.', lead: 'Chest reads PDFs, Office files and scans,\nso search finds the words inside, and\nonly shows what you are allowed to see.' },
} satisfies Record<string, SectionCopy>

export const closingCopy = {
  limitsTitle: 'Not in Chest yet.',
  limits: 'No Mac, Windows, Linux or iPhone app, no background sync, and no editor for CAD, video or design files.',
  line: 'Open source file storage for your whole\u00a0team.',
  licence: 'Free and open source, MIT licensed.',
}
