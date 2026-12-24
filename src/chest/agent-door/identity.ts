import {
  operatorAuthPeople,
  type PeopleAdapter,
  type Person,
  type ToolContext,
} from "../../modules/agent-door/index.ts";
import { operatorAuth, type Bindings } from "../../auth.server";
import type { Session } from "../../modules/operator-auth/index.mjs";
import {
  assertDomainSession,
  assertCompanyDomain,
} from "../organisation/domains";
import { sessionSecurity, requireMfa } from "../security/session";
import {
  authorize,
  credentialSession,
  requestBudget,
  type Authorized,
} from "../integrations/auth";
import { attach, demandPolicy } from "../integrations/policy";
import type { Action } from "../integrations/model";
import { refuse } from "./errors.ts";
import { trust } from "./trust.ts";

export async function nativeSession(
  env: Bindings,
  person: Pick<Person, "id">,
): Promise<Session> {
  const o = await env.DB.prepare(
    "SELECT * FROM oa_operators WHERE id=? AND status='active'",
  )
    .bind(person.id)
    .first<any>();
  if (!o) throw refuse("unauthenticated");
  const at = Date.now();
  const session = {
    id: `agent-door:${o.id}`,
    kind: "agent-door",
    operatorId: o.id,
    operator: {
      id: o.id,
      email: o.email,
      displayName: o.display_name,
      role: o.role,
      status: o.status,
      version: o.version,
      createdAt: o.created_at,
    },
    createdAt: at,
    expiresAt: at + 60_000,
    predicate: {
      sql: "EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND email=? AND role=? AND status='active' AND version=?)",
      params: [o.id, o.email, o.role, o.version],
    },
  } as unknown as Session;
  await assertDomainSession(env, session);
  if (!(await sessionSecurity(env, session, false)).allowed)
    throw refuse("native_proof_required");
  return session;
}
export type HumanSessions = Map<string, Session>;
export async function humanSession(
  env: Bindings,
  person: Pick<Person, "id">,
  sessions: HumanSessions,
): Promise<Session> {
  const session = sessions.get(person.id);
  if (!session || session.operator.id !== person.id)
    throw refuse("person_session_required");
  await assertDomainSession(env, session);
  await requireMfa(env, session);
  return session;
}
export function chestPeople(
  env: Bindings,
  humans: HumanSessions,
): PeopleAdapter {
  const native = operatorAuthPeople({
    db: env.DB,
    session: (request) => operatorAuth(env).getSession(request),
    // A key outlives the session that makes it, so its maker shows who they are where mail reaches them.
    provenNow: (request) => operatorAuth(env).provenWhereMailReaches!(request),
    // Whoever came in by the installation claim or `rer signin` reads and pauses, and decides once they have shown who
    // they are. Without a Business no signed Open can show it, so every signed-in person decides as before.
    ...(trust(env)
      ? {
          provesPerson: (request: Request) =>
            operatorAuth(env).provesPerson!(request),
        }
      : {}),
  });
  const roles = new Map<string, "owner" | "editor" | null>();
  const admitted = async (person: Person | null) => {
    if (!person?.active) return null;
    try {
      if (!humans.has(person.id)) await assertCompanyDomain(env, person.email);
      roles.set(
        person.id,
        (await native.businessMember?.(person))?.role ??
          // While no Business runs, Chest's own owner keeps the Agents page: Pause, own keys and imports. What an agent
          // asked under a Business still waits for that Business.
          (person.role === "owner" &&
          (!env.RER_BUSINESS_TRUST || (await native.businessStopped?.()))
            ? "owner"
            : null),
      );
      return person;
    } catch {
      return null;
    }
  };
  return {
    ...native,
    businessRole: (person) => roles.get(person.id) ?? null,
    async session(request) {
      try {
        const session = await operatorAuth(env).getSession(request);
        if (!session) return null;
        humans.set(session.operator.id, session);
        return admitted(await native.person(session.operator.id));
      } catch {
        return null;
      }
    },
    person: async (id) => admitted(await native.person(id)),
    async sponsor(claims) {
      const person = await native.sponsor(claims);
      if (!person) return null;
      try {
        await nativeSession(env, person);
        return admitted(person);
      } catch {
        return null;
      }
    },
  };
}
// OAuth applications may be consented by several people. The shared door binds
// one runtime identity to one sponsor, while product attribution keeps the app ID.
export const localAgentId = (a: Authorized) => `${a.client.id}:${a.session.operator.id}`;
export async function localCredential(env: Bindings, request: Request) {
  if (!/^Bearer chest_oauth_/.test(request.headers.get("authorization") ?? ""))
    return null;
  const a = await requestBudget(env, await authorize(env, request));
  return {
    sponsor: { id: a.session.operator.id },
    agent: {
      id: localAgentId(a),
      name: a.client.payload.name,
      specialist: "records clerk",
    },
    scopes: [...a.grant.payload.actions],
    clientId: a.tokenId,
  };
}
export async function currentScopes(
  env: Bindings,
  principal: { clientId?: string; consent?: string; scopes: readonly string[] },
) {
  if (principal.consent || !principal.clientId?.startsWith("token:"))
    return [...principal.scopes];
  try {
    return [
      ...(
        await credentialSession(
          env,
          new Request(env.AUTH_ORIGIN),
          principal.clientId,
        )
      ).grant.payload.actions,
    ];
  } catch {
    return [];
  }
}
export async function agentSession(
  env: Bindings,
  ctx: ToolContext,
): Promise<{ session: Session; local?: Authorized }> {
  const local =
    !ctx.consent && ctx.clientId?.startsWith("token:")
      ? await credentialSession(env, new Request(env.AUTH_ORIGIN), ctx.clientId)
      : undefined;
  const session = local?.session ?? (await nativeSession(env, ctx.person));
  if (session.operator.id !== ctx.person.id)
    throw refuse("unauthenticated");
  (session as any).agent = {
    id: local?.client.id ?? ctx.agent.id,
    name: ctx.agent.name,
    sponsor: ctx.person.id,
    sponsorName: ctx.person.name,
    grant: ctx.consent ?? local?.grant.id ?? ctx.operationId,
    label: ctx.actor.label,
    approvers: ctx.approvers,
    door: true,
  };
  if (!local)
    await demandPolicy(env, session, ctx.agent.id, [
      ...new Set(
        ctx.scopes.map((s) =>
          [
            "read",
            "search",
            "download",
            "upload",
            "folder",
            "versions",
            "share",
            "request",
            "picker",
            "webhook",
          ].includes(s)
            ? (s as Action)
            : "upload",
        ),
      ),
    ]);
  // A later signed policy/pause/revocation invalidates the native transaction as well as door admission.
  const state = await env.DB.prepare(
    "SELECT envelope,local_document,local_revision,local_paused FROM agent_door_state WHERE id=1",
  ).first<any>();
  attach(session, {
    sql: "EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0)",
    params: [ctx.agent.id, ctx.person.id],
  });
  if (state)
    attach(session, {
      sql: "EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND envelope IS ? AND local_document IS ? AND local_revision=? AND local_paused=?)",
      params: [
        state.envelope,
        state.local_document,
        state.local_revision,
        state.local_paused,
      ],
    });
  return { session, local };
}
