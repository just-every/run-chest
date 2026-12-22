import { ToolRefusal } from "../../modules/agent-door/index.ts";
import type { Bindings } from "../../auth.server";
import type { Space } from "../files/model";
import { maybe } from "../files/repo";

/**
 * Inviting someone sends mail from a person's own signed-in session, so an
 * agent cannot do it as part of a member change. Say so before any approval is
 * asked for, and name the step that makes the same change work.
 */
export async function requireKnownMember(
  env: Bindings,
  space: Space,
  input: { principal?: unknown; action?: unknown },
) {
  if (input.action !== "add" && input.action !== "role") return;
  const principal = String(input.principal).trim().toLowerCase();
  // Groups and malformed addresses keep their native answers.
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(principal)) return;
  if (space.members.some((member) => member.principal === principal)) return;
  if (!(await maybe(env, "person", principal)))
    throw new ToolRefusal("unknown_person", "unknown_person", {
      native_status: 404,
      changed: false,
      message:
        "Nothing changed. No one with this email address has been invited to this Chest, and an agent cannot send the invitation.",
      next: "Ask the Chest owner to invite them under People & settings, then call chest.members.update again with action add, the role and a new idempotency_key. That works as soon as they are invited, before they join. The owner can instead use Add a person on the space's page, which invites them and gives the role in one step.",
    });
  if (input.action === "role")
    throw new ToolRefusal("not_a_member", "not_a_member", {
      native_status: 404,
      changed: false,
      message:
        "Nothing changed. This person is not a member of this space, so there is no role to change.",
      next: "Call chest.members.update with action add, the role and a new idempotency_key. That works for anyone invited to this Chest, before or after they join.",
    });
}
