# Adapt Chest for your business

[Saltmarsh Outdoor Co.](../examples/saltmarsh-outdoor/README.md) is a worked
example. Use a disposable checkout while you try the settings. Each checkout
has its own owner, sessions and data.

## Brand the installed workspace

Use a setup answers JSON object with the exact keys from `rer-setup.json`.
Save it inside the checkout with mode 0600, for example under `.rer/local/`.
For a new local installation, set `APP_NAME`, `PRIMARY_COLOR` (six-digit
hex, including `#`), and `OWNER_EMAIL`. Run
`rer setup --answers PATH --non-interactive` in the checkout, then `rer dev`.
If setup applies migrations but fails during local startup, follow
[startup recovery](../RUN-LOCALLY.md#resume-a-first-launch).

Setup saves name and colour in `src/branding.json`. Keep that file in your
business fork when you want the same brand in other installations. Use
`git diff -- src/branding.json` before committing to review the change.
Your name appears on local and email-link sign-in, the signed-in workspace,
shared links and file requests. A colour other than the shipped value (`#181818`)
sets the action accent on those pages and the installed lobby. Chest's
product site and its logo assets have their own edition identity.

Set the title, message and optional checklist when creating a file request.
Those are the customer-facing instructions on the upload page. The title
also identifies the request in the customer's receipt. Use a signed-out
browser to review what a recipient sees.

## Capture a custom field

In **People & settings**, create a collection and a document type. Enter the
field name, kind and whether it is required. Turn on **Show in Library list**
for fields staff need at a glance. Existing types can opt in when edited.
The corresponding field option in the Chest schema API is `showInList: true`.
The setting applies only to Library rows the viewer may already open.

**Library** → **Upload a document** prompts for the chosen type's fields.
The field is saved on the record and searchable with the search box inside
**Library**. The top bar instead searches the **Files** workspace. A field
remains searchable even if its value is omitted from the row.

Stop the local app and run `rer export --output exports/business.rer`. The
full owner archive includes the document type, its display setting, the saved
value and the retained original. Export covers the whole installation, so
keep it private. In the empty checkout, run `rer install` and then `rer import`
before setup. Install branding lives in `src/branding.json`. Restore with the
same business fork or reapply the setup answers after import.

## Set an intake workflow

Open a folder you can manage, then **Manage this folder** → **File request**. You can
choose allowed file types, a deadline, verification and the handling of late
or duplicate content. For example, **Hold duplicates for review** keeps
repeated content outside the destination folder until a staff member decides
whether to release or reject it. Save these choices on each request that
should use them. Create a separate private folder for each team or process
whose incoming files need different access.
