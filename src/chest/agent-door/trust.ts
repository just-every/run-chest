import type { Trust } from "../../modules/agent-door/index.ts";
import type { Bindings } from "../../auth.server";
const complete = (env: Bindings) =>
  !!env.RER_OWNER_CLAIM_PUBLIC_KEYS &&
  !!env.RER_OWNER_CLAIM_ISSUER &&
  !!(env.RER_OWNER_CLAIM_INSTALLATION_ID ?? env.RER_INSTALLATION_ID);
/** The same for sign-in, which stays open while the door's settings are incomplete. */
export const signInTrust = (env: Bindings) =>
  complete(env) ? trust(env) : null;
/** The Business this installation trusts, or null when it is linked to none. */
export function trust(env: Bindings): Trust | null {
  if (
    !env.RER_OWNER_CLAIM_PUBLIC_KEYS &&
    !env.RER_OWNER_CLAIM_ISSUER &&
    !env.RER_OWNER_CLAIM_INSTALLATION_ID
  )
    return null;
  if (!complete(env)) throw new Error("Incomplete agent door trust");
  return {
    issuer: env.RER_OWNER_CLAIM_ISSUER!,
    installationId: (env.RER_OWNER_CLAIM_INSTALLATION_ID ??
      env.RER_INSTALLATION_ID)!,
    appOrigin: env.AUTH_ORIGIN,
    publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS!),
  };
}
