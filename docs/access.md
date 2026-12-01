## Roles

Chest has three roles. Each one includes reading.

| Role | Can |
| --- | --- |
| reader | Find, open, preview and download the record, and comment on versions. |
| editor | Also upload, submit replacements and change the filing. |
| reviewer | Also record decisions on versions assigned to them. |

Give someone both **editor** and **reviewer** when they need both. Being
assigned as a record's reviewer grants nothing by itself: they also need the
reviewer role on it.

## Grant access to a collection

In **People & settings → Collections and access**, open a collection. It lists
each person or group with access and their role, each with **Remove**. To add
one, type the person's email under **Person (email)** (the box suggests the
people in this Chest), choose a **Role** and press **Give access**; for a group,
choose it under **Group** and press **Give group access**. Every record in the
collection follows it.

## Grant access to one document

The owner sees **Document access** on each record: its own grants, added and
removed the same way, and **Private: only the people above, not the whole
collection** with **Save privacy**. A private record is visible only through its
own grants.

## See who can read a record

The owner sees **Effective readers** on each record: every active person who can
read it right now, by name and email, with the roles that give them access.

## Remove access

Press **Remove** on the grant. The change reaches every door at once:
the library list, counts, search, the record, previews and downloads. To stop
someone entirely, use **Deactivate and revoke sessions** in **People & settings**;
their sessions end immediately.

## Check a teammate's access

In **People & settings → People and sign-in**, invite the teammate by their
actual email. Leave their installation role as ordinary staff. Give them a
**reader** grant on one Library collection. Team-space roles under **Files**
are separate from Library grants.

For a local check, open the owner run's private `RER_OPEN` link in a separate
browser profile on the same computer. In that profile, open `/signin` with the
app still running and select **Sign in as** for the actual invited teammate.
The chooser uses the local gate established by the private link. The `member`
shortcut selects a development persona with a different email and different
grants. Return to `/signin` to choose the owner again. RER's `--as` command
can wait for a signed persona entry that this pinned Chest runtime does not
redeem. Use the sign-in chooser if `--as` stops before announcing `RER_READY`.

Search for a record in the granted collection and open and download its
original. Search for a control record in a second collection with no grant.
It should be absent, and its direct record URL should return 404. Check that
filing, replacement and approval controls are absent on the readable record.
After a restore, repeat this check with fresh sign-in and the same email to
exercise the restored grants.
