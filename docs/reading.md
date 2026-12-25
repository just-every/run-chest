Chest reads what is inside your files, so search finds the words in them. It
reads in the background: an upload never waits for it, and the file's page
shows how far it has got.

## What Chest reads

- **PDFs with text** (most PDFs made on a computer): Chest reads the text
  itself. No key and no outside service are needed.
- **Word, Excel and PowerPoint files**, and their OpenDocument cousins: Chest
  reads their text itself.
- **Scans and photos**: scanned PDFs, common TIFF encodings, and JPEG, PNG, WebP,
  GIF and HEIC photos. A local install reads English and Spanish with bundled
  OCR. It can index words from these images without an AI account or a
  connection to an OCR service.
- **Plain text files**: read as they are.

On a file's page, **Text inside** says how many characters are searchable and
how they were read. Scanned pages show their page number, detected language and
OCR confidence. **Read the text** shows the extracted text. For a photo the
page also shows the image that was read.

Chest reads up to 60 scanned pages and keeps up to 900,000 characters per
file. Encrypted PDFs and unsupported images show a reading problem on the page.

## Add a key for AI reading

Only the owner can add the key, on **People & settings**, in the
**Reading scans** card. On local installs it enables AI features such as typed
field proposals. On provider-based installs it also enables scan transcription
once the owner approves the scan policy.

1. Create an API key with your AI provider. For Anthropic, open
   console.anthropic.com, then API keys, then Create Key. Any provider with an
   OpenAI-compatible Chat Completions endpoint that reads images also works;
   choose OpenAI-compatible and enter its endpoint under More settings.
2. Paste the key, check the model name and choose **Save the key**.
3. Choose **Test the key**. Chest sends one made-up line of text, never a file,
   and shows what the model read back.

Chest keeps the key sealed and excludes it from exports. Add it again after
restoring an installation that uses AI reading.

AI reading sends page images to your provider under the approved scan policy,
and your provider bills you for it. Text inside a document is treated as data.

On RER Managed hosting, reading scans is not available yet: Managed has no
outbound connection for AI providers. PDF and Office text is still read there.

When agents are paused on the Agents page or in your Business, or your Business
stopped this Chest, no page goes to your provider. Scans wait and are read once
after the agents go on. PDF, Office and RTF text and local OCR go on meanwhile.
See [Pause and Stop](/docs/agent-adoption#pause-and-stop-hold-chests-own-ai-too).

## Search

Search covers file names and the words inside, with a short extract around the
match. It only shows files you can open now: when someone loses access, their
next search no longer finds the file or its words. The same holds in the
Library for records.

## Fields read from a scan

When a scanned record in the Library has a document type with fields (for
example an NDA with Party, Effective date and Term), Chest reads those fields
from the scan. The record's page shows each page with a numbered box around
the words each value came from, its page and how sure the model is.

Nothing is saved until an editor of the record says yes:

- **Accept** saves the value as read.
- **Correct** saves the value you type instead.
- **Reject** saves nothing.

A value someone already saved is never replaced: the reading is shown beside
it. A field the model could not read is shown as not readable and left empty.
Readers see the values and the boxes, but not the buttons. Each accept,
correction and rejection is in the audit trail with the version, page, box and
the model that read it. A new version is read again; earlier decisions stay
with their own version.

## Current reading limits moved from the contract

Moved out of CONTRACT.md on 28 October 2026; the contract links here where it needs these rules.

- Searchable extraction covers UTF-8 text up to 500 kB, native RTF displayed text, PDF text layers, Office and OpenDocument text, and OCR of scans and photos (up to 60 scanned pages and 900,000 characters per file). Originals sent through the plain upload form or the JSON API have an 8 MB admission limit. Resumable uploads take up to 4 GB per file, and reviewed JSON move-in archives have 100-item and 16 MB limits.
