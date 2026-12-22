// Giving someone access before they are in Chest: the agent learns the next step, a person invites,
// and the same change then works before the invited person joins.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function accessBeforeJoining(h, owner, token) {
  const newcomer = "synthetic-chest-newcomer@example.test", second = "synthetic-chest-second@example.test";
  const space = await h.api("/spaces", owner, { name: "Starter handbook" });
  const people = async () => (await h.sql("SELECT email FROM oa_operators")).results.map((p) => p.email);
  const members = async () => (await h.api(`/spaces/${space.id}`, owner)).members.map((m) => [m.principal, m.role]);
  const update = async (args) => {
    const response = await h.fetch("/mcp/chest", {
      method: "POST",
      headers: { authorization: "Bearer " + (await token()), "content-type": "application/json", "MCP-Protocol-Version": "2025-11-25", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "chest.members.update", arguments: { id: space.id, principal: newcomer, idempotency_key: randomUUID(), ...args } } }),
    });
    const body = await response.json();
    assert.equal(body.error, undefined, "an access change never answers a bare internal error");
    return body.result;
  };
  const before = await members(), mails = h.mails.length;
  for (const action of ["add", "role"]) {
    const refused = await update({ action, role: "contributor" }), answer = JSON.parse(refused.content[0].text);
    assert.equal(refused.isError, true);
    assert.equal(answer.code, "unknown_person");
    assert.equal(answer.changed, false);
    assert.match(answer.next, /invite.*chest\.members\.update.*before they join/);
  }
  assert.deepEqual(await members(), before);
  assert.ok(!(await people()).includes(newcomer));
  assert.equal(h.mails.length, mails, "a refused access change invites nobody");
  await h.api("/people", owner, { action: "invite", email: newcomer, name: "Robin Newcomer" });
  assert.equal((await update({ action: "add", role: "contributor" })).isError, false);
  assert.deepEqual(await members(), [...before, [newcomer, "contributor"]]);
  const joined = await h.signIn(newcomer, true);
  assert.equal((await h.raw(`/api/chest/spaces/${space.id}`, joined)).status, 200);
  // The owner's own form invites and gives the role in one step.
  await h.api(`/spaces/${space.id}/member`, owner, { action: "add", principal: second, role: "viewer" });
  assert.deepEqual(await members(), [...before, [newcomer, "contributor"], [second, "viewer"]]);
  console.log("PROBE SPACE-001 agent access before joining: uninvited person -> unknown_person, nothing changed and the next step; after a person invites, the same change works before they join; the owner's one-step add invites and gives the role");
}
