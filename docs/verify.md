# Verify a Chest installation

The acceptance text and status live in [CONTRACT.md](../CONTRACT.md), and [ACCEPTANCE.md](../ACCEPTANCE.md) is generated from it. This page keeps the source-verification steps.

- Use the pinned Node and pnpm versions and frozen dependencies in a fresh clone.
- Run `rer verify` for build, typecheck and current public HTTP flows.
- Run `CHEST_TEST_CHECKOUT=1 pnpm run test:journey` only in a disposable genuine fresh clone: it exercises ordinary identities, responsive browser pages at 1440 and 390 and complete export/restore.
- Never use that switch on owner data.
- See [README.md](../README.md) and [RUN-LOCALLY.md](../RUN-LOCALLY.md) for setup and commands.
- Check the Verify workflow on the exact source revision you intend to adopt.
- Branch pushes start Verify, including the Scale diagnostic when its workflow, generator or journey changes. The Nightly journeys workflow runs fresh-clone and upgrade checks twice a week and can also be dispatched for full coverage.
- Run `node scripts/check-test-budget.mjs` after changing the verification manifest or a workflow's test commands. The budget counts distinct standalone test scripts referenced by those commands, including `pnpm test:*` aliases, scheduled journeys and Scale. Each script can exercise multiple public flows.
- CI remains the full source wall.
- Read [ARCHIVE.md](../ARCHIVE.md) for current bounded move-in and legacy-backup limitations.
