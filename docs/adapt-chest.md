# Adapt Chest for a business

Start from a clean, disposable checkout and follow [Run it locally](../RUN-LOCALLY.md).
Keep an example's inputs and sample files under `examples/<business-slug>/`.
The [Kettle & Crumb walkthrough](../examples/kettle-and-crumb/README.md)
starts with a blank installation and proves one change at each of these doors.

## Name, colour and wording

Use the setup fields in [rer-setup.json](../rer-setup.json). Start with a JSON
object with these keys:

| Key | Where it appears |
| --- | --- |
| `APP_NAME` | Installed Lobby, sign-in, first-run setup, workspace and customer link headers |
| `PRIMARY_COLOR` | Primary actions on installed pages. Supply a six-digit hex colour. |
| `APP_PURPOSE` | Optional public description under the Lobby wordmark |

Copy your answers template into an owner-only file and pass its path
relative to the checkout. Chest ignores `.seed/` in Git. Pass owner email
separately and let setup generate the local credentials.

```sh
mkdir -m 700 -p .seed
install -m 600 path/to/answers-template.json .seed/adoption-answers.json
rer setup --owner-email owner@example.com --answers .seed/adoption-answers.json --non-interactive
rer dev
```

Setup writes these public values to `src/branding.json` before it builds.
Keep the seed's generic values in source control when adding an example. The
Chest mark and the static documentation site continue to identify the product.
For customer-facing upload instructions, use the title and message on each
[file request](sharing.md#ask-anyone-to-upload-file-requests).

## Records and custom fields

In **People & settings**, add a collection and
[a document type](set-up.md#create-a-document-type). A type declares the
field names, kinds and required fields. In **Library**, upload with that type
and enter a value. Expand **Custom fields** in the list, then use the search
inside **Library** to find that value. The search in the workspace header
searches Files. Library search and list use the same access grants.

For a portable export of the schema, values, originals and link policy, stop
the local server and run `rer export --output exports/records.rer`. In a
fresh checkout, run `rer install`, copy the archive into `exports/`, then
run `rer import --input exports/records.rer --yes` before running setup.
Use the same owner email and branding answers during setup. Branding comes
from those answers. The archive carries the records and policy, with new
credentials generated during setup. Start `rer dev` and repeat the Library
search to check the round trip. Sharing links and file requests keep their
definitions in the archive as history. Create new links and requests to share
from the restored installation. See [local backup and restore](../RUN-LOCALLY.md#install-for-a-real-owner).

## Sharing workflow

Open **Links → Link policy** as owner and choose the organization, a space,
or a creator group. **Default audience for new links** preselects an audience
when making a new link. **Links for anyone → Blocked** stops that audience on
new and existing links, and also blocks file requests at that scope. Use
**Named external guests · verify email** for a specific external recipient,
or grant access to an invited staff member by name. External email verification
needs outbound mail.
See [guest collaboration](guest-collaboration.md) for which access and expiry
controls apply to named recipients.
