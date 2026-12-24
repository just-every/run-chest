# Chest source ownership

Chest adopts Base revision `8b925fa5ffaa577df9f2e4ebab6ede8af5155baa` (tag `rer-v0.2.96`) for its
runtime, operator-auth, mail, dependencies, owner-claim, import-kit and
edition-authoring source. `base-copies.json` records verbatim copies;
`edition.json`, `.edition/sources` and `sources.lock.json` retain comparison
provenance, including their historical comparison origins. The hydration README is adapted for package-mode commands, with its
original path mapped in `edition.json`; it makes no claim of byte equality.

The published `@runeditrun/rer` 0.2.192 is pinned exactly in `package.json` and
`pnpm-lock.yaml`. It owns command execution and archive format v2, whose integrity
digest binds the manifest, including source identity, erasure epoch and journal.
Version 1 archives require the acknowledged, backup-only recovery procedure in
[ARCHIVE.md](ARCHIVE.md#legacy-rer-backup-recovery); upgrading the source
installation and making a new export is preferred.

Chest owns `src/chest`, its UI/CSS, domain migrations, tests, installer adapter,
archive policy and consumer documentation. Its native import target uses
current-session SQL predicates, actor binding, atomic publication and exact
payload/revision snapshots. The command adapter retains original R2 objects and
the credential-free semantic graph; public-asset checks prevent private archives
entering built assets.

Preserve previously applied numbered migrations. Migrations `0001` through
`0007` retain their original schema; `0008` through `0015` adopt Base auth and
import-custody additions without rewriting existing records. The original auth
migration derives from `modules/operator-auth/accounts/schema/operator-auth.sql`
at Base `3d643dda1d203d36e3fa57e8e5ba14e414bba6f9`. Current additive schema copies
are recorded at the current adopted Base revision.

The installed root uses Base's Lobby and real `oa_first_run` claim state.
A company can opt to show its upload-only intake at that root. Rer fills
`src/first-run.json` during setup, and Chest applies the declared content to
its native workspace using rer’s first-run module.
Chest adopts hydration helpers, document `no-transform`, static-asset routing
and deployment health. Chest owns `src/base/font-head.ts`, its font definitions,
`public/brand/` (the mark, favicons and run-site art), `public/rer-theme.css`, `public/chest.css`,
`public/chest-app.css`, `public/chest-files.css` and `public/chest-tools.css`. Inter, IBM Plex Mono and Caveat
retain their licenses.
The run site in `src/site` renders the landing page, `/run` and `docs/*.md`.

MIT applies to eligible source; adopted Base modules, fonts and dependencies
retain their licences. Reading (`src/chest/read`) bundles pdf.js through unpdf (Apache-2.0
and MIT), jpeg-js (BSD-3-Clause) and libheif-js (LGPL-3.0). libheif ships as its own
WebAssembly module (`libheif.wasm`), loaded unchanged, so it can be replaced. Logical edition, package and infrastructure identities
remain `documents/chest`, `@documents/chest`, `documents-chest`, `foundation` and
`chest-originals`. The public repository is
[just-every/run-chest](https://github.com/just-every/run-chest).

The installed-package refresh updates recorded modules and their dependency closure
to the adopted Base revision, including import-kit’s shared d1-transport dependency.
Applied migrations remain unchanged; their original Base origins and intentional
workflow and clause-judgment adaptations remain recorded in `base-copies.json`.

Chest owns the reversible arrival-rule planner and executor in `src/chest/filing/batch-*.ts`,
its bounded Office-to-text and ZIP transforms, and the exercising HTTP and browser journeys.

The arrival agent uses explicit inbox/destination grants and the installation reader provider.
`src/chest/filing/agent-*.ts` owns classification plans, standing execution and current-access
notices; classification never grants permissions or assigns ownership.

Chest owns two-step sign-in under `src/chest/security`; it uses SimpleWebAuthn Server (MIT) for WebAuthn verification. TOTP secrets and public credential records are sealed to this installation. Portable archives exclude factor secrets, recovery codes, challenges, resets and proof sessions; sign-in policy remains, so a restored installation requires fresh enrollment. Hosted restore clears the deployment-bound factors without transferring their authority.

Chest owns delegated administrative authority, ownership offers and content-free recovery in `src/chest/administration`. Migration `0022_admin_roles.sql` preserves earlier native admins as explicit super-admin grants while removing their native content role; operator-auth remains an unmodified Base copy.

Chest owns the scoped integration protocol, OAuth/PKCE consent, native agent adapters, picker component and durable signed webhook queue in `src/chest/integrations/` and `public/chest-picker.js`. Migration `0023_integrations.sql` stores sealed installation-only credentials and event publication proofs; portable archives exclude this table and hosted restore clears it. Product records retain grants and outcomes without transferring their authentication authority.

The agent door, operator auth, owner claim, import kit, demo, mail and Business settings are recorded from Base `a4492b07312521036c1ae6f57fa4bc959d7721fc` (`rer-v0.2.282`). Portability comes from the pinned `@runeditrun/rer` package. Chest mounts that package’s owner-mail proof with its native auth configuration and ordinary sender. Chest adapts the Business retirement compiler to match a native operator’s unbound roster conflict by its current address and keep a genuinely newer invitation when retiring the old generation. Other Base copies retain their separately recorded revisions. The installed-package `refresh-base` refreshed the recorded runtime and dependency mappings without changing applied migrations; core migrations 0029–0031 install the door and signed Business people mapping. `base-copies.json` records each independent revision. Migrations 0032–0033 are Chest’s native erasure/admission and audit-identity custody fences. Additive migration 0034 installs the decision relay and its consent/current-Business backfill; 0035 supplies the shared runtime’s replay window and private alias custody. The Worker routes signed decision pulls through the agent door before native app authentication. Chest currently uses a native custody hold rather than an AgentArtifactMap; the relay stores only decision IDs and the installation Business ID. The runtime remains an unmodified Base copy; Chest owns `src/chest/agent-door` and the public-door fixtures in `tests/agent-door`. Installation-only door and Business authority stays out of portable and independent backups. Hosted restore clears that authority, so a restored installation must pair again. Migrations 0038–0039 preserve existing audits and add portable policy and roster retirement markers. Migrations 0042–0047 are Base’s, copied unchanged: proof of the owner’s mailbox, signed Opens from the Business, and the saved authority and lasting approvals of the agent door. Their tables belong to one installation, so archives exclude them and a hosted restore clears them. `src/chest/agent-door/trust.ts` names the Business that both the door and sign-in trust, and `src/chest/imports.ts` asks the owner’s import switch for Chest’s two importers.
