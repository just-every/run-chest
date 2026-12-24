import {
  ToolRefusal,
  type ToolDefinition,
} from "../../modules/agent-door/index.ts";
import { ChestError } from "../model";
/** What Chest's own refusals tell the agent. */
const words = {
  commitment_value_unavailable:
    "Chest cannot read one clear amount in this version, so it cannot ask for the right approval. A person can approve it in Chest.",
  filing_undo_stale:
    "The filed items changed after this ran, so it was not undone. Read the plan again and correct what is still wrong.",
  insufficient_scope:
    "This credential cannot change who belongs to a space. A person can do it in Chest.",
  narrow_target_required:
    "Name one thing to narrow: either makePrivate or one principal.",
  native_effect_unconfirmed:
    "Chest holds no receipt for this change, so it cannot say that it ran. Read the record before you try again.",
  native_proof_required:
    "This needs a person who proves again in Chest who they are. Ask the person you work for to do it there.",
  original_capacity:
    "An agent can read an original of at most 512 KB. Ask for its text or a preview, or send a person the link.",
  original_unavailable:
    "Chest could not read this original now. Nothing changed. Try again, or ask the owner to check its storage.",
  owner_approval_required:
    "Only the owner of this Chest can do this. Ask them to do it there.",
  person_session_required:
    "This runs in the session of the person who approves it. Ask them to open the request in Chest.",
  rename_undo_stale:
    "The item changed after it was renamed, so the rename was not undone. Read it again and set the name you want.",
  resource_unavailable:
    "This does not exist here, or the person you work for cannot do this with it.",
  unauthenticated:
    "The person you work for is not active in this Chest.",
} as const;
export const refuse = (code: keyof typeof words) =>
  new ToolRefusal(code, words[code]);
/** Keep native symbolic refusals (including source pauses and budgets) intact. */
export function nativeRefusals(tool: ToolDefinition): ToolDefinition {
  const guarded = { ...tool };
  for (const key of [
    "classify",
    "summary",
    "target",
    "revision",
    "run",
    "undo",
    "authority",
  ] as const) {
    const fn = tool[key];
    if (typeof fn === "function")
      (guarded as any)[key] = async (...args: any[]) => {
        try {
          return await (fn as Function)(...args);
        } catch (error) {
          if (error instanceof ChestError)
            throw new ToolRefusal(error.code, error.code, {
              native_status: error.status,
            });
          throw error;
        }
      };
  }
  return guarded;
}
