import { createOwnerMailProofHandler } from '@runeditrun/rer/modules/operator-auth'
import { chestBusinessTeam } from './chest/erasure/legacy-roster'
import { createBusinessSettings } from './modules/business-settings/index.ts'
import { assertDomainSession } from './chest/organisation/domains'
import { firstRunResponse } from './base/setup'
import { editorSettingsForProvider } from './chest/administration/editor-capacity'
import { bundledCollabora } from './chest/office/collabora-service'
import { fontDocumentResponse } from './base/font-response'
import { createOperatorAuth, createAuthHandler, createSignInHandler, AuthError, devGate, devNotFound, type AuthConfig } from './modules/operator-auth/index.mjs'
import { operatorMail } from './mail.server.mjs'
import { createOwnerClaimHandler, OwnerClaimError } from './modules/owner-claim/index.mjs'
import { businessOpenProof } from './modules/owner-claim/business-open.mjs'
import { signInTrust } from './chest/agent-door/trust.ts'
import { branding, brandTheme } from './branding'
import { companyResponse } from './chest/organisation/routes'
import { checkInvitationScope } from './chest/administration/invitations'
import { administrativeAuthResponse } from './chest/administration/legacy-auth'
import { identityAdminPolicy } from './chest/administration/roles'
import { securityResponse } from './chest/security/routes'
import { requireMfa } from './chest/security/session'
import { namingInviter } from './chest/invitation-mail'

// The edition's declared theme (public/rer-theme.css), as Base frames link it.
const theme = { href: brandTheme, productName: branding.name, accentColor: branding.primaryColor }

export interface Bindings {
 RER_BUSINESS_TRUST?: string
 CHEST_OUTBOUND_HOSTS?: string
 ASSETS?: { fetch(request: Request): Promise<Response> }
 RER_DEPLOY_SOURCE?: string
 RER_DEPLOY_FINGERPRINT?: string
 RER_DEPLOY_VERSION?: string
 RER_VERSION?: { id: string }
 COLLABORA_URL?: string
 CHEST_LOCAL_COLLABORA_URL?: string
 CHEST_LOCAL_COLLABORA_ORIGIN?: string
 CONTENT_SCANNER_URL?: string
 CONTENT_SCANNER_TOKEN?: string
 BLOBS: R2Bucket
 DB: D1Database
 AUTH_ORIGIN: string
 AUTH_LOCAL?: string
 CHEST_LOCAL_OCR?: string
 RER_DEV_ORIGIN?: string
 /** Local runtimes only: the checkout's key gate and dev identity switch. Deploy refuses both. */
 RER_DEV_KEY?: string
 RER_DEV_IDENTITY?: string
 RER_INSTALLATION_ID?: string
 RER_MANAGEMENT_ORIGIN?: string
 OWNER_EMAIL: string
 SIGNING_KEY_SECRET?: string
 SIGNING_KEY_PREVIOUS_SECRET?: string
 SESSION_SECRET: string
 SETUP_TOKEN?: string
 MAIL_PROVIDER?: 'development' | 'resend' | 'sendgrid' | 'cloudflare' | 'rer' | 'none'
 MAIL_FROM?: string
 MAIL_RELAY_URL?: string
 MAIL_API_KEY?: string
 MAIL_ACCOUNT_ID?: string
 /** A signed owner claim (RER Managed, or a hosted demo's front): its issuer, installation and public keys. */
 RER_OWNER_CLAIM_ISSUER?: string
 RER_OWNER_CLAIM_INSTALLATION_ID?: string
 RER_OWNER_CLAIM_PUBLIC_KEYS?: string
 /** `off` closes move-ins and the owner's switch for them, whatever the owner chose under Agents. */
 RER_IMPORT_DOOR?: string
 /** Demo mode (`rer demo`, a hosted demo container); Base modules/demo reads it. Deploy refuses both. */
 RER_DEMO?: string
 RER_DEMO_EXPIRES?: string
}

export const runtimeBindings = (env: Bindings): Bindings => {
 if (env.AUTH_LOCAL !== 'true') return env
 const local = { ...env, AUTH_ORIGIN: env.RER_DEV_ORIGIN || env.AUTH_ORIGIN }
 if (bundledCollabora(local)) local.COLLABORA_URL = local.CHEST_LOCAL_COLLABORA_URL
 return local
}
export const authConfig = (env: Bindings): AuthConfig => ({ origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true', OWNER_EMAIL: env.OWNER_EMAIL, SESSION_SECRET: env.SESSION_SECRET, SETUP_TOKEN: env.SETUP_TOKEN, MAIL_FROM: env.MAIL_FROM, branding: { productName: branding.name, accentColor: branding.primaryColor, signInPath: '/signin', theme: theme.href } })
// `inviter` names who sends the invitation this instance mails (src/chest/invitation-mail.ts).
const business = { settings:1, values:['display_name'], team:{roles:{admin:'admin',member:'member'}} } as const
export function businessSettings(env:Bindings) {
 const native=createOperatorAuth({db:env.DB,config:authConfig(env),mailSender:operatorMail(env),hooks:operatorMailHooks(env),clientIp:request=>request.headers.get('CF-Connecting-IP')??'',rolePolicy:input=>identityAdminPolicy(env,input)})
 return createBusinessSettings({db:env.DB,trust:env.RER_BUSINESS_TRUST,business,team:native.businessTeam && chestBusinessTeam(env.DB, native.businessTeam)})
}
// Whether a mail sent here arrives. The Business relay takes mail for the owner only, and with mail off none is sent.
// Where none arrives, sign-in asks for no proof that only a mail could give.
const operatorMailHooks = (env: Bindings) => ({ mailReaches: ({ email }: { email: string }) => env.MAIL_PROVIDER !== 'none' && (env.MAIL_PROVIDER !== 'rer' || email === env.OWNER_EMAIL.trim().toLowerCase()) })
export type WaitUntil = (promise: Promise<unknown>) => void
export function baseOperatorAuth(env: Bindings, inviter?: string, waitUntil?: WaitUntil) {
 // The Business the agent door trusts can show who its owner is, so they answer an agent without a mail.
 const linked = signInTrust(env)
 return createOperatorAuth({businessSettings:businessSettings(env), ...(linked ? { businessOpenProof: businessOpenProof({ db: env.DB, trust: linked }) } : {}),db: env.DB, config: authConfig(env), mailSender: inviter ? namingInviter(operatorMail(env), inviter) : operatorMail(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '',rolePolicy:input=>identityAdminPolicy(env,input),waitUntil,hooks:{...operatorMailHooks(env),afterConfirm:async({session,operator})=>{await checkInvitationScope(env,session,operator)}} })
}

export function operatorAuth(env:Bindings,inviter?:string,waitUntil?:WaitUntil){
 const auth=baseOperatorAuth(env,inviter,waitUntil)
 const mailOff = env.MAIL_PROVIDER === 'none'
 return {...auth, ...(mailOff ? {
  emailSignInAvailable: false,
  async requestMagicLink(request: Request) {
   const url = new URL(request.url), host = request.headers.get('host')
   if (url.origin !== env.AUTH_ORIGIN || (host && host.toLowerCase() !== url.host.toLowerCase())) throw new AuthError('invalid_host')
   if (request.headers.get('origin') !== env.AUTH_ORIGIN || request.headers.get('sec-fetch-site') === 'cross-site') throw new AuthError('invalid_origin')
   throw new AuthError('mail_off', 503)
  },
 } : {}), async getSession(request:Request){const s=await auth.getSession(request);if(s){await assertDomainSession(env,s);await requireMfa(env,s)}return s}}
}

const ownerMail = createOwnerMailProofHandler((env: Bindings) => ({
 db: env.DB,
 config: authConfig(env),
 mailSender: operatorMail(env),
 mailProofDeployment: env,
}))

export async function authResponse(request: Request, original: Bindings, waitUntil?: WaitUntil): Promise<Response | null> {
 const env = runtimeBindings(original), url = new URL(request.url)
 const security=await securityResponse(request,env);if(security)return security
 const administrativeAuth=await administrativeAuthResponse(env,request);if(administrativeAuth)return administrativeAuth
 // The key exchange answers only a local runtime holding RER_DEV_KEY.
 if (url.pathname === '/__dev/key') {
  const gate = devGate({ key: env.RER_DEV_KEY, origin: env.AUTH_ORIGIN, local: env.AUTH_LOCAL === 'true' })
  return gate ? await gate.exchange(request) ?? devNotFound() : devNotFound()
 }
 const company = await companyResponse(request, env)
 if (company) return fontDocumentResponse(company)
 // The shared server-rendered sign-in page: plain forms that work before any script.
 if (url.pathname === '/signin') {
  // A signed-in person who opens sign-in goes to the library instead of an empty form.
  if (request.method === 'GET' && await operatorAuth(env).getSession(request)) return new Response(null, { status: 303, headers: { location: '/app/files', 'cache-control': 'no-store' } })
  const page = await createSignInHandler(operatorAuth(env, undefined, waitUntil), { defaultReturnTo: '/setup' })(request)
  if (page) return fontDocumentResponse(page)
 }
 // The signed owner claim: deployment bindings are the authority, the request carries only the signed token.
 if (url.pathname === '/auth/owner-claim' && env.RER_OWNER_CLAIM_PUBLIC_KEYS) return await ownerClaim(request, env)
 const proof = await ownerMail(request, env)
 if (proof) return proof
 if (url.pathname.startsWith('/auth/')) return fontDocumentResponse(await createAuthHandler(operatorAuth(env, undefined, waitUntil))(request))
 if (url.pathname === '/setup' || url.pathname === '/app' || url.pathname.startsWith('/app/')) {
  const setup = await firstRunResponse(request, env, operatorAuth(env), { theme })
  if (url.pathname === '/setup' && request.method === 'POST' && setup?.headers.get('location') === '/app' &&
      bundledCollabora(env) && !await editorSettingsForProvider(env)) {
   setup.headers.set('location', '/app/setup/editor')
  }
  if (setup) return setup
 }
 return null
}

async function ownerClaim(request: Request, env: Bindings): Promise<Response> {
 try {
  const handler = createOwnerClaimHandler({ db: env.DB, authConfig: authConfig(env), clientIp: request => request.headers.get('CF-Connecting-IP') ?? '', issuer: env.RER_OWNER_CLAIM_ISSUER ?? '', installationId: env.RER_OWNER_CLAIM_INSTALLATION_ID ?? env.RER_INSTALLATION_ID ?? '', appOrigin: env.AUTH_ORIGIN, expectedEmail: env.OWNER_EMAIL, publicKeys: JSON.parse(env.RER_OWNER_CLAIM_PUBLIC_KEYS!) })
  return (await handler(request))!
 } catch (error) {
  if (error instanceof OwnerClaimError) return Response.json({ error: error.code }, { status: error.status, headers: { 'cache-control': 'no-store' } })
  return Response.json({ error: 'owner_claim_configuration_invalid' }, { status: 503, headers: { 'cache-control': 'no-store' } })
 }
}
