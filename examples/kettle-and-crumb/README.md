# Kettle & Crumb

Kettle & Crumb is a fictional independent bakery in Auckland that supplies
40 cafés. Its wholesale team keeps allergen sheets for each account. The team
uses a short café account code to find the current sheet and shares delivery
files with a specific recipient.

## Start the example

Use a fresh checkout and install the [pinned tools](../../RUN-LOCALLY.md#when-tool-downloads-fail)
if needed. Run these commands at the checkout root:

```sh
rer install
mkdir -m 700 -p .seed
install -m 600 examples/kettle-and-crumb/setup.json .seed/adoption-answers.json
rer setup --owner-email wholesale@kettle-and-crumb.example --answers .seed/adoption-answers.json --non-interactive
rer dev
```

Open `RER_OPEN` privately and finish setup if prompted. Open the app address
in a signed-out window to see **Kettle & Crumb**, the wholesale description
and copper primary action on the Lobby. The workspace and public link pages
also use the installation name and colour. The setup command changes
`src/branding.json` in this checkout.

## File and find an allergen sheet

1. In **People & settings**, create the **Wholesale records** collection and
   the **Café allergen sheet** document type. Add one required **Text** field
   named **Café account code** and enable **Show in Library list** for it.
2. From **Library → Upload a document**, choose that collection and type. Set
   **Title** to **Country sourdough allergen sheet**, pick the local owner for
   both **Responsible owner** and **Reviewer** in this one-person example, and enter
   **AKL-042** in **Café account code**. Upload the [sample sheet](allergen-sheet.txt).
   The café code is stored as record metadata. It is absent from the file and
   title so that a search for it exercises the new field.
3. Confirm the value on the Library list row.
   Search for `AKL-042` in **Library** and expect the sheet. Search for
   `AKL-043` and expect zero records.
4. When finished with the sharing setup below, run `rer dev --stop` and
   `rer export --output exports/kettle-and-crumb.rer`. The private archive
   includes the document type, account code, original and saved link policy.
   Follow the [fresh-checkout restore steps](../../docs/adapt-chest.md#records-and-custom-fields)
   with this archive, the same owner email and this example's setup answers.
   Search for `AKL-042` again and check **Links → Link policy**.

## Keep deliveries scoped to each café

In **Links → Link policy**, select **Whole organization**, set **Links for anyone**
to **Blocked**, and select **Only people already given access** as the default
audience. Save the policy. To try this on a synthetic delivery, upload a copy
of the sheet to **My files** and open its sharing panel. New links default to
people with access. An attempt to make an anyone link is refused. For delivery
to a café manager, use **Named external guests · verify email** and enter the
manager's work address. This example runs with local mail off.
