# Saltmarsh Outdoor Co.

Saltmarsh sells outdoor gear online and handles warranty claims from a small
warehouse in Biddeford, Maine. Its customer service team asks shoppers for
receipt photos and photos of damaged gear. Staff track each decision against
the storefront order number.

## Start a local copy

Follow the [local install instructions](../../README.md#run-it-locally) through
`rer install` in a disposable checkout. Apply the example settings from the
checkout root.

```sh
mkdir -p .rer/local
install -m 600 examples/saltmarsh-outdoor/setup.answers.json .rer/local/saltmarsh.answers.json
rer setup --answers .rer/local/saltmarsh.answers.json --non-interactive
rer dev
```

RER requires a private answers file. The example uses an invented mailbox.
If setup fails after applying migrations, follow the
[startup recovery instructions](../../RUN-LOCALLY.md#resume-a-first-launch).
On your computer, use the private
`RER_OPEN` line and finish first-run setup if prompted. Setup writes the name and
colour to this checkout's tracked `src/branding.json`. A business fork can
commit its resulting branding file. Keep personal settings and credentials local.

## Ask for warranty evidence

1. In **Files**, create the team space **Warehouse** and a folder named
   **Warranty intake**. Open **Manage this folder** and find
   **File request**.
2. Set **Title** to `Send photos for your Saltmarsh warranty claim`. Set
   **Message** to `Upload a photo of the damaged gear and a copy of your receipt. Put your Saltmarsh order number in each filename, for example SM-10428-stove.jpg.`
   Enter `jpg, jpeg, png, pdf` in **Accepted types** and `20` in **Largest file in MB**.
3. Set **Duplicate content** to **Hold duplicates for review** and create
   the request. The ordinary default keeps a separate submission. Saltmarsh
   holds repeated bytes so warehouse staff can check whether a second
   submission belongs to another claim. Each new request has its own setting.
4. Open the upload link in a signed-out browser on the same computer. The
   upload page and receipts carry the Saltmarsh name and spruce accent. Send
   a sample photo twice, using a different filename for the second upload.
   The first arrives in the folder. The second shows **Files held for review**.
   Staff can find it under **File request** in **Manage this folder**
   and release or reject it.

## File and find the warranty decision

1. In **People & settings**, create a collection called **Warranty records**.
   In **Document types**, create **Warranty claim** with one **Text** field
   called **Order number**. Select **Required** and **Show in Library list**.
2. In **Library** choose **Upload a document**. Give the record the title
   **Damaged camp stove**, choose that collection and type, and enter
   `SM-10428` as its order number. Attach a short sample decision as a text file.
   For the local walkthrough, use the local owner as the responsible owner and
   reviewer. A warehouse colleague can review on a staffed installation with
   the appropriate collection grant.
3. Find **Order number** on the record row. Search for `sm-10428` in **Library**
   to find the same row. The search in the top bar searches Files.
4. Keep the export private. The owner archive includes the document type,
   its display option, the order number and the original.

   ```sh
   rer dev --stop
   rer export --output exports/saltmarsh-warranty.rer
   ```

5. In a fresh checkout, run `rer install`. Copy the archive into its
   `exports/` directory with mode 0600. Restore it before running setup.

   ```sh
   rer import --input exports/saltmarsh-warranty.rer --yes
   ```

   Run the setup commands above in the restored checkout to reapply the brand
   and claim the owner. Open **Library** and search for `sm-10428` again.

See [Adapt Chest for your business](../../docs/adapt-chest.md) for the settings
behind this example.
