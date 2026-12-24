import { chestAgentDoor } from './chest/agent-door/index.ts'
import { expireReplayCalls } from './modules/agent-door/index.ts'
import { expireSignInRows } from './modules/operator-auth/index.mjs'
import { withOutboundPolicy } from './chest/outbound'
import { wopiResponse } from './chest/office/wopi'
import { integrationsResponse } from './chest/integrations/http'
import { sweepIntegrations } from './chest/integrations/webhooks'
import { sweepBackups } from './chest/backups/service'
import { sweepBulkMoves } from './chest/bulk/jobs'
import { collectionSweep } from './chest/collection'
import { withDemo } from './modules/demo/index.mjs'
import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import firstRun from './first-run.json'
import { applyFirstRun, completeFirstRunClaim, firstRunHome } from './chest/first-run'
import start from '@tanstack/react-start/server-entry'
import { Hono } from 'hono'
import { apiResponse } from './chest/api'
import { uiResponse } from './chest/ui'
import { scimResponse } from './chest/organisation/scim'
import { publicAttempt } from './chest/audit/public'
import { publicResponse } from './chest/files/public'
import { signResponse } from './chest/signatures/public'
import { sweepSignatures } from './chest/signatures/sweep'
import { sweepDocumentReminders } from './chest/reminders'
import { dispatch } from './base/dispatch'
import { staticAssetResponse } from './base/static-assets'
import { deploymentHealth } from './base/deployment-health'
import { lobbyResponse } from './base/lobby'
import { admitted, setupStateResponse } from './base/setup-state'
import { installedIdentity } from './identity'
import { brandStyles } from './branding'
import { authResponse, operatorAuth, runtimeBindings, businessSettings, type Bindings } from './auth.server'
import { sweepAgents } from './chest/filing/agent-arrivals'
import { sweepLinkRepairs } from './chest/filing/link-repairs'
import { receiveIntake } from './chest/filing/intake'
import { seedDemo } from './demo'

const api = new Hono<{ Bindings: Bindings }>()
api.get('/health', (context) => context.json({ status: 'ok', ...deploymentHealth(context.env) }))
const firstContent = (firstRun as { content?: FirstRunContent }).content

function documentResponse(response: Response): Response {
  if (!(response.headers.get('content-type') ?? '').includes('text/html')) return response
  const headers = new Headers(response.headers)
  const control = headers.get('cache-control') ?? 'no-store'
  headers.set('cache-control', control.includes('no-transform') ? control : `${control}, no-transform`)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

const worker = withOutboundPolicy({
  async scheduled(controller, original) {
    const env = runtimeBindings(original)
    await Promise.all([sweepIntegrations(env), sweepBackups(env), collectionSweep(env), sweepLinkRepairs(env), sweepAgents(env), sweepSignatures(env), sweepDocumentReminders(env, controller.scheduledTime), sweepBulkMoves(env),
      // Forgets answers and held calls past their time, and sign-in rows and counters that ended.
      expireReplayCalls({ options: { db: env.DB }, now: Date.now }), expireSignInRows(env.DB), operatorAuth(env).expireLimits()])
  },
  async email(message, env) { await receiveIntake(runtimeBindings(env), message) },
  async fetch(request, original, execution) {
    const asset = brandStyles(request) ?? await staticAssetResponse(request, original)
    if (asset) return documentResponse(asset)
    const env = runtimeBindings(original)
    const business = await businessSettings(env).handle(request)
    if (business) return business
    const agentPath = new URL(request.url).pathname
    if (agentPath === '/mcp' || agentPath === '/mcp/chest' || agentPath === '/agents' || agentPath.startsWith('/agents/') || agentPath === '/api/rer/agent-decisions' || agentPath === '/api/rer/agent-access/revoke' || agentPath === '/api/rer/agent-policy' || agentPath.startsWith('/.well-known/oauth-protected-resource')) {
      const metadataAlias = agentPath === '/.well-known/oauth-protected-resource/mcp/chest'
      const agent = await chestAgentDoor(env).handle(metadataAlias ? new Request(new URL('/.well-known/oauth-protected-resource/mcp', request.url), request) : request)
      if (agent) return documentResponse(agent)
    }
    if(new URL(request.url).pathname.startsWith('/app') || new URL(request.url).pathname.startsWith('/api/chest'))execution.waitUntil(Promise.all([sweepBackups(env),collectionSweep(env),sweepLinkRepairs(env),sweepAgents(env),sweepSignatures(env)]))
    const publicPage = await setupStateResponse(request, env)
      ?? (firstContent && await firstRunHome(request, env))
      ?? await lobbyResponse(request, env, installedIdentity, undefined, req => operatorAuth(env).getSession(req))
    if (publicPage) return documentResponse(publicPage)
    const wopi = await wopiResponse(request,env);if(wopi)return documentResponse(wopi)
    const signing = await signResponse(request, env)
    if (signing) return documentResponse(signing)
    const shared = await publicAttempt(env, request, ()=>publicResponse(request, env))
    if (shared) return documentResponse(shared)
    const provisioning = await scimResponse(request, env)
    if (provisioning) return provisioning
    const auth = await authResponse(request, env, promise => execution.waitUntil(promise))
    if (auth) {
      if (firstContent) await completeFirstRunClaim(env, request, auth)
      return documentResponse(auth)
    }
    const product = await integrationsResponse(request, env) ?? await apiResponse(request, env) ?? await uiResponse(request, env)
    if (product) { execution.waitUntil(sweepIntegrations(env)); return documentResponse(product) }
    return documentResponse(await dispatch(request, () => api.fetch(request, env, execution), () => start.fetch(request)))
  },
} satisfies ExportedHandler<Bindings>)

const seededWorker = withFirstRun(worker, { content: firstContent, apply: applyFirstRun })

export default withDemo({
  ...worker,
  async fetch(request, env, execution) {
    const { pathname } = new URL(request.url)
    // Local setup validates its company input at startup. A hosted recovery
    // target must stay empty through deployment probes, owner claim and cron.
    const home = pathname === '/' && ['GET', 'HEAD'].includes(request.method)
    const workspace = pathname === '/setup' || pathname === '/app' || pathname.startsWith('/app/') || pathname.startsWith('/api/chest/')
    const seed = env.AUTH_LOCAL === 'true' || (home || workspace) && admitted(request, env.AUTH_ORIGIN)
    return (seed ? seededWorker : worker).fetch!(request, env, execution)
  },
} satisfies ExportedHandler<Bindings>, { seed: seedDemo })
