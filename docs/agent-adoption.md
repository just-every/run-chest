Chest uses one shared agent door at `/mcp`, with `/mcp/chest` as an alias. Open **Agents** to choose local policy, inspect decisions, pause agents, review work or decide exact pending approvals. A paired Business sends signed policy and stable people bindings; an email address alone grants no authority. Unanswered policy refuses effects.

The records clerk can inspect accessible originals and metadata, organize files, manage versions, propose and apply deterministic filing, review exposure, narrow grants, manage space membership, inspect storage and native device state, record version-review decisions, release quarantine under native authority, and prepare/send parallel signature envelopes. Every call uses the sponsor’s current native rights. Assignment grants no access; an agent cannot act as a human signer or claim a human confirmation.

An agent cannot invite people. The owner invites someone under **People & settings**; from then on `chest.members.update` with action `add` gives them a role in a space, before they join. For someone not yet invited it answers `unknown_person`, says nothing changed and names that step.

## Pause and Stop hold Chest's own AI too

**Pause agents** under **Agents**, a pause that your Business signs, and Stop in your Business stop Chest's own AI as they stop your agents: automatic filing, **Preview filing**, reading scans with your AI model, and Ask. Nothing is sent to the model, and no file is moved, renamed or tagged by it.

- **Nothing is lost.** Uploads work as before. A file that automatic filing would have moved stays in its inbox, and a scan waits with its original.
- **An answer that is still on its way is not used.** The receipt of that call stays in Settings, because your provider may bill it.
- **It says so.** The Agents page, **Reading scans** in People & settings, **Rules & agent**, the file list and the page of a waiting scan say why the AI stands still and what starts it again. Someone who presses Preview filing, Ask, Read again or Test the key gets the same sentence. In the API the refusal is `ai_stopped_here`, `ai_stopped_business`, `ai_stopped_both` or `ai_stopped_ended`.
- **After Resume it goes on by itself.** Each waiting file is taken up once, with your permissions, folders and limits checked again. Files you moved out of the inbox meanwhile stay where you put them. A call whose answer was not used is made once more, which counts in the scan allowance. A call that was cut off without a known outcome is not repeated: the page says so, and **Read again** starts it.
- **After a Stop in your Business** the link is gone, so no Resume can come from there. The owner starts the AI again in **People & settings › Reading scans** with **Start Chest's AI again**.
- **A policy that has run out, or never came, is no Stop.** The AI goes on as you set it up.

What needs no AI model goes on: reading the text of PDFs, Office and RTF files, local OCR, standing filing rules, reminders, link repairs and backups. A person can still apply or decline a proposal, and accept a value that was read before. Permissions you turned off under **Agent permissions** stay off.

## Let your own agent in

You need no Business account for an agent you run yourself, such as Claude Code or Codex. As the owner, open **Agents › Let your own agent in**, or the same link under **Connected apps**. Name the agent, choose what it may do and for how long, then make the key. Chest may first mail you a link to confirm that it is you. The key is shown once, with the lines to paste into Claude Code or Codex.

- **Look only** reads: files and folders, search, originals, versions, filing plans, reports, devices, quarantine and move-in progress. It changes nothing.
- **Look and work** also uploads files and versions, makes folders, spaces and files, renames and moves items, files them, comments, and moves items to the trash or back.

A key never shares, sends for signature, changes members, settings, security or devices, or records a review decision. Your agent policy, approvals and Pause hold for it as for every other agent. **Stop** on the same page ends a key at once. A key also ends when its time is up, or when the role or status of the person who made it changes.

**Erase first, then let an agent in.** Once any agent has connected, with a key or through a Business, Chest holds every new permanent erasure: it records the request and erases nothing. Stopping the agent does not lift that. See [Retained decision custody](#retained-decision-custody). Trash works as before.

## When a call waits for a yes

In a Chest linked to a Business, the answer to a call that waits carries `business_request`. The agent passes it unchanged to the Business, which puts the question on the owner's Today. The owner opens Chest from there and decides. The Business signs that Open, so no mail is needed.

Someone who came in by the installation claim or `rer signin` can read the request and pause agents. To decide, they open Chest from the Business or sign in themselves. People who signed in before Chest was updated from 0.2.10 or earlier do the same once.

## Turn imports off

In a Chest linked to a Business, **Agents › Records coming in** shows whether the Library's archive move-in and Dropbox history and sharing may bring records in. The owner turns that off and on there. It is also closed while agents are paused, and when `RER_IMPORT_DOOR=off` is set where Chest is deployed. Reviewing a move-in, undoing one and reading its progress still work. Uploading files or a folder is not an import and stays open.

## Go back to 0.2.10

Going back keeps every record. Make a backup first, serve the v0.2.10 source on the same stores, and keep migrations 0042 to 0047 in place. Export and permanent erasure work there as before.

The older version refuses to renew the policy it finds: it answers `policy_stale`, and agents of a Business stop within about 15 minutes. Once the older version serves, run this on its database, for example in the D1 console of your Cloudflare account. A changed policy from your Business also ends it.

```sql
UPDATE agent_door_state SET envelope=json_remove(envelope,'$.receipt_sha256') WHERE id=1;
```

The older version admits none of your own keys. They work again after the next update, until their time is up. A request that was waiting for a yes when Chest was updated cannot run; the agent asks again with a new `idempotency_key`.

## Declared registry

The live schemas and catalogue are generated at `/docs/agents` and returned by discovery. This implementation declares core tools, policy, Pause, audit and idempotency, plus the existing resources and specialist prompt. Seven resource templates describe sanitized native metadata. Events and subscriptions are undeclared: discovery omits them, `chest.events.list` is absent, and attempted calls return `capability_not_declared` without effects. Resource refresh, multi-sponsor journeys and new mail-event edges remain undeclared. Base 0.2.91 gates discovery and runtime against the same capability declaration. Native OAuth webhooks retain their separate connector purpose and uncertain-delivery controls.

The [generated agent catalogue](/docs/agents) lists every tool, scope, possible class, clause and schema from the declared registry.

## People, records and proof

Signed Business `owner_id` binds the native setup owner ID. Signed team IDs bind existing native operator IDs; no email-derived shadow accounts are created. Business owner is owner, a signed team admin is a Business editor, and a member is not a Business editor. A locally promoted native administrator gains no Business policy role. Native operator admission, organization domains, current role/grants, app allowlists, source pauses and MFA remain authoritative. Person doors and Undo use the actual verified native browser session, including its MFA proof. Each OAuth application/sponsor pair has a distinct runtime identity, so consenting the same app for another person cannot replace the first sponsor. Product attribution retains the authenticated app ID. Existing OAuth credentials retain their original native MFA linkage. A Business agent that cannot satisfy a required native MFA/local-sign-in proof is inadmissible until a native proof bridge is declared. Unknown, inactive, domain-excluded and changed-email sponsors refuse authentication; matching an administrator email cannot repair an unknown subject. Credentials require the originating consent, and its revocation stops the next effect.

Resources: `chest://item/{id}`, `chest://item/{id}/version/{n}`, `chest://space/{id}`, `chest://request/{id}`, `chest://link/{id}`, `chest://device/{id}`, and `chest://approval/{id}`. The last is an exact-version native review, not a company policy approval. Visibility follows current native access; a restricted record and a missing record both return unavailable. Imported names and external/file text are untrusted. Catalogue metadata omits original text, credential values and bearer URLs.

Company approvals retain the exact server summary and native revision, and execute only after a real named person decides. Rename and filing plans expose native reversals under their current permission and stale-state guards. The conformance journey exercises a named reviewer reversing the exact rename through the review door; native filing Undo retains its additional native policy fences. The native audit records that reversal as the person with no agent actor. New versions and native activity name the agent and sponsor; mail preparation identifies the agent for the person.

## Capacity and unavailable work

Base protects this installation with 600 requests per minute and a 1 MiB MCP body. Direct original upload/read is limited to 512 KiB; immutable reads support Range and charge the full selected original against any explicit OAuth byte cap. Listing pages hold at most 100 items. These bound request rate and size, not business volume. OAuth grants expire after 24 hours. Their request/mutation/byte caps are optional and apply only if set when granting; pre-existing recorded caps remain in force.

No tool registers provider `cost`, and the journey declares `spend:{none:true}`. Paid Ask, model filing/classification and provider spend caps are unavailable through this door until Base supplies enforceable reservations. Uploading into an enabled native arrival-rule or standing model-filing scope refuses with `agent_arrival_continuation_unavailable` before admitting bytes: it cannot silently authorize a second effect at another destination. Base 0.2.91 supplies the trusted invocation and per-item continuation hooks; Chest has not connected its native arrival queue to them. This is an undeclared native adapter, not a missing Base hook. Existing human/native automation retains its original policy and is not claimed as adopted by this subset.

The target surface remains wider than this registry. Device queue repair executes in the companion; installation backup/restore requires its independent runner/CLI and a verified continuation binding. Agent signature application needs the native signer-consent lifecycle and completion bridge. Erasure prepare/run and permanent trash purge are undeclared. Search uses native filters and download-safe snippets; access reads show native item grants; request reads omit submissions; member changes cover space membership; settings cover sharing policy; duplicate apply merges a native pair without repointing outside references; sends cover parallel signature envelopes without automatic reminders. Full resumable originals, bulk edits, wipe, staff/admin lifecycle and all other security settings remain gaps.

## Retained decision custody

The door retains arguments, original results, pending approvals, review summaries, trace/audit and events. Once these stores or registered agents exist, native erasure records a visible installation-wide **agent decision custody** hold and retains selected originals and identities. The native pending-erasure publication atomically requires empty agent custody, and an additive SQL admission trigger prevents first agent capture while erasure is pending. A new registration that wins that race refuses erasure instead. This deliberately does not claim client-scoped erasure: retained-artifact mapping, permitted evidence redaction and a complete concurrent-capture fence remain a Base boundary. An owner must not treat a held result as erased. Native audit-identity anonymization made before first agent admission atomically prevents later agent identity capture for that native ID. After agent admission it also refuses with `agent_decision_custody_held` once any agent has been admitted, rather than leaving retained agent labels behind while claiming anonymization.

Portable and independent archives retain `agent_door_retired_refs` and `bs_retired` and exclude the other agent door and Business settings tables. Hosted restore preserves the same retirement markers and clears the installation-bound tables. Product history keeps agent attribution; the restored installation must pair and receive policy again. Old pending actions, decision capabilities and paired identity authority never transfer.

## Verification

Normal `rer verify` runs the production Worker, additive schema, signed native owner claim, real invited reviewers, the declared journey under autonomous and held policies, native rename Undo, policy/refusal/audit checks and read-only native witnesses. `tests/agent-door/network.mjs` is a test-only exact-origin content-scanner edge: it validates native payload size, SHA-256 and a per-run authentication value, then returns realistic clean/infected receipts. All native authorization, persistence, outbox, quarantine and audit paths run for real. Built-in mail edges supply captured invitation/envelope outcomes. No live provider credential is used.
