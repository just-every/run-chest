# Brightpath Physio

Brightpath Physio is a fictional Leeds clinic group with 30 practitioners
across Headingley, Chapel Allerton, Horsforth and Roundhay. Practice manager
Asha Malik maintains equipment safety records. Headingley coordinator Erin
Shaw needs to read approved records for that site. The example uses synthetic
operations records and `.example` addresses.

## Start the adapted copy

Use a fresh Chest checkout with the seed's pinned dependencies installed.
Start in the root of that checkout before running setup or dev.

```sh
git apply --check examples/brightpath-physio/installed-brand.patch
git apply examples/brightpath-physio/installed-brand.patch
install -m 600 examples/brightpath-physio/branding.answers.json .brightpath-answers.json
rer setup --answers .brightpath-answers.json --non-interactive \
  --owner-email owner@brightpath.example --owner-name 'Asha Malik' &&
  rm .brightpath-answers.json &&
  rer dev
```

Finish setup with the private owner link. Check `/` and `/signin` in a signed-out
browser profile for **Brightpath Physio**, deep teal (`#164e63`) and the Lobby's
clinic records wording. Setup writes the name and colour to `src/branding.json`.
The example patch supplies the Lobby wording in `src/identity.ts` and applies the
colour to the CSS tokens that take precedence on the Lobby and sign-in pages.
The shared Lobby does not render the configured purpose, so the example also
edits `src/base/lobby.ts` to use the installation name and render that wording.
Record this intentional Base copy change and regenerate the source lock before
committing the branding in your adapted copy.

```sh
node scripts/edition-authoring/cli.mjs adapt-base src/base/lobby.ts
node scripts/edition-authoring/cli.mjs lock
node scripts/edition-authoring/cli.mjs check
```

Keep the local answer file and private settings out of the business commit.

## File and share a clinic record

1. Under **People & settings**, create a Library collection **Headingley equipment**
   and a separate **Horsforth equipment** collection. Create the document type
   **Equipment safety check** with the required text field **Asset ID**.
2. In the Library, upload **Treatment couch inspection** to Headingley equipment
   with asset ID `BP-EQ-014`, using a small synthetic text file. Set **Business
   relationship** to **Project** and **Relationship name** to **Headingley clinic**.
   Use **Horsforth clinic** on a second sample record in Horsforth equipment.
   The relationship is the site category used on the Library row, in Library
   search and in the full installation archive. Search for **Headingley clinic**
   in the Library to find the first record by category. Searching `BP-EQ-014`
   finds it by its typed field. Assign Asha as reviewer and approve the first
   version as Asha. Submit a replacement with different contents and leave it
   pending. The approved pointer stays on the first version. A Library reader
   can download both versions, so grant that role only to staff who may see
   pending originals as well.
3. Under **Files → Links → Link policy**, choose **Whole organization**. Set
   **Links for anyone**, **Organization links** and **Discoverable organization
   links** to **No**, and **Default audience for new links** to **Only people
   already given access**. Set **External sharing** to **No** and save.
   Brightpath uses named staff access across its clinics.
   Check with a synthetic file in **My files** that a new link uses the restricted
   audience and that making an anyone link is refused.
4. Invite **Erin Shaw** at `erin.shaw@brightpath.example`, then grant **reader**
   on **Headingley equipment** only. Follow the
   [scoped teammate check](../../docs/access.md#check-a-teammates-access) using
   Erin's address. She can find and download the Headingley record. She has no
   Library upload, filing, replacement or approval controls. A search for
   Horsforth clinic returns zero, and the direct Horsforth record URL returns 404.

## Back up, restore and upgrade

Follow the [backup procedure](../../docs/backup-and-restore.md) with the adapted
source commit and the same owner email. Use the archive copy in a fresh checkout
of that source. Search both the category and the Asset ID after restore, compare
the hashes of both retained Headingley originals, and check the saved link policy
and Erin's access again. Re-invite Erin using the same address to recover her
sign-in against the archived grant.

For a release rehearsal, follow the [upgrade guide](../../docs/upgrading.md).
The source patch and branding answers can also be used in separate checkouts at
`v0.2.3` and `v0.2.4`. The releases have the same branding inputs and migration
files. In the rehearsal, `v0.2.4` merged into the branded `v0.2.3` copy with no
conflicts. Git combined the release and branding entries in `sources.lock.json`,
and the result passed the lock check. If a future release changes the same
branding files, review the changes together and regenerate the lock from the
resolved source. The Library setup and link policy live in the data store, so
verify them through the running app after the source merge and restart.
