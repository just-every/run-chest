import { readFile, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { privateDirectory, writePrivateFile } from '@runeditrun/rer/private-files';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { missing, invalid } from '@runeditrun/rer/errors';
import { validateRerConfig } from '../../src/modules/mail/src/adapters/rer/contract.mjs';

// A hosted Chest's mail is chosen from the environment or --env-file. MAIL_PROVIDER=none turns mail off.
// Chest's sender (src/mail.server.mjs) sends through each provider below; every one needs MAIL_FROM. RER managed mail
// (MAIL_PROVIDER=rer: the MAIL_FROM, MAIL_RELAY_URL and MAIL_API_KEY a Business's mail.sender gives) sends through the
// assigned relay. Cloudflare also needs MAIL_ACCOUNT_ID. The key is MAIL_API_KEY, or SendGrid's / Resend's own
// SENDGRID_API_KEY / RESEND_API_KEY. With no MAIL_PROVIDER, the one provider whose key is set is used. deploy.json's own
// mail values are only what `rer verify` serves locally. Docs: docs/hosting.md (https://run-chest.com/docs/hosting).
const providers = {
  rer: { label: 'RER managed mail' },
  sendgrid: { label: 'SendGrid', key: 'SENDGRID_API_KEY', prefix: 'SG.' },
  resend: { label: 'Resend', key: 'RESEND_API_KEY', prefix: 're_' },
  cloudflare: { label: 'Cloudflare Email Sending' },
};
const choices = 'rer, sendgrid, resend or cloudflare';
const address = /^(?:[^<>]*<)?[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+>?$/;
const mailLabel = provider => providers[provider].label;
export function mailSettings(env) {
  const given = env.MAIL_PROVIDER?.trim(), key = env.MAIL_API_KEY?.trim();
  const configured = ['sendgrid', 'resend'].filter(name => env[providers[name].key]?.trim() || key?.startsWith(providers[name].prefix));
  const provider = given || (configured.length === 1 ? configured[0] : undefined);
  if (!provider) throw missing(configured.length ? 'Both SendGrid and Resend keys are set. Choose one with MAIL_PROVIDER=sendgrid or MAIL_PROVIDER=resend. Nothing was deployed.' : `Hosted Chest signs people in by email. Set MAIL_PROVIDER (${choices}), MAIL_FROM and the provider's key: for RER managed mail, the MAIL_FROM, MAIL_RELAY_URL and MAIL_API_KEY your Business's mail.sender gives; otherwise a sender your provider has verified and MAIL_API_KEY (or SENDGRID_API_KEY / RESEND_API_KEY). See https://run-chest.com/docs/hosting. Nothing was deployed.`);
  if (!Object.hasOwn(providers, provider)) throw invalid(`MAIL_PROVIDER must be ${choices} (or none to turn mail off), not ${provider}. Nothing was deployed.`);
  const { label, key: own } = providers[provider];
  const from = env.MAIL_FROM?.trim();
  if (!from) throw missing(`Set MAIL_FROM to the sender address ${provider === 'rer' ? 'mail.sender gave you' : `${label} has verified for you, for example MAIL_FROM=files@example.com`}. Nothing was deployed.`);
  if (!address.test(from) || /\.(invalid|test|example)>?$/.test(from)) throw invalid(`MAIL_FROM must be a real sender address your provider has verified (name@example.com or "Your Company <name@example.com>"), not ${from}. Nothing was deployed.`);
  const apiKey = key || (own && env[own]?.trim());
  if (!apiKey) throw missing(`Set ${own ? `${own} (or MAIL_API_KEY)` : 'MAIL_API_KEY'} to your ${label} key. Nothing was deployed.`);
  const settings = { provider, from, apiKey };
  if (provider === 'rer') {
    const relayUrl = env.MAIL_RELAY_URL?.trim();
    try { validateRerConfig({ relayUrl }); }
    catch { throw (relayUrl ? invalid : missing)('MAIL_PROVIDER=rer needs MAIL_RELAY_URL: the exact HTTPS relay URL your Business\'s mail.sender gave, without credentials, a query or a fragment. Nothing was deployed.'); }
    settings.relayUrl = relayUrl;
  } else if (env.MAIL_RELAY_URL?.trim()) throw invalid(`MAIL_RELAY_URL is RER managed mail's relay; set MAIL_PROVIDER=rer with it, or remove it to send through ${label}. Nothing was deployed.`);
  if (provider === 'cloudflare') {
    const accountId = env.MAIL_ACCOUNT_ID?.trim();
    if (!/^[a-f0-9]{32}$/i.test(accountId ?? '')) throw (accountId ? invalid : missing)('MAIL_PROVIDER=cloudflare needs MAIL_ACCOUNT_ID, the 32-character Cloudflare account ID Email Sending is enabled on. Nothing was deployed.');
    settings.accountId = accountId;
  }
  return settings;
}

// The mail inputs a person gives. With none of them, mail is rer's to decide: from a computer connected to a Run Edit Run
// Business it asks for the relay sender; otherwise it deploys with mail off (MAIL_PROVIDER=none, sign in with rer signin).
// The declaration then lists the relay's four settings as Base's template does, so rer can bind either.
const mailInputs = ['MAIL_PROVIDER', 'MAIL_FROM', 'MAIL_RELAY_URL', 'MAIL_API_KEY', 'SENDGRID_API_KEY', 'RESEND_API_KEY', 'MAIL_ACCOUNT_ID'];
const relaySettings = ['MAIL_PROVIDER', 'MAIL_FROM', 'MAIL_RELAY_URL', 'MAIL_API_KEY'];

export const deploy = lifecycle => {
  const base = ownerDeploy('deploy.json', lifecycle);
  return Object.assign(async context => {
    const { options, root } = context;
    // Removing a deployment or changing one secret keeps the mail the Worker already has.
    if (options.remove || options.setSecret || options.unsetSecret || options.rotateSecret || options.reopenInstallationKey) return base(context);
    let mail;
    const chosen = mailInputs.some(name => process.env[name]?.trim());
    try { mail = !chosen ? { provider: undefined } : process.env.MAIL_PROVIDER?.trim() === 'none' ? { provider: 'none' } : mailSettings(process.env); }
    catch (error) {
      // A dry run still builds and checks everything else, and says what a real deploy needs.
      if (!options.dryRun) throw error;
      context.store.report(`Needed for a real deploy: ${error.message.replace(' Nothing was deployed.', '')}`);
      return base(context);
    }
    const declaration = JSON.parse(await readFile(join(root, 'deploy.json'), 'utf8'));
    if (process.env.CHEST_OUTBOUND_HOSTS?.trim()) declaration.vars.CHEST_OUTBOUND_HOSTS = process.env.CHEST_OUTBOUND_HOSTS.trim();
    if (mail.provider === undefined) {
      // deploy.json's mail vars are only what rer verify serves locally: rer binds the mail it decides on instead.
      for (const name of relaySettings) delete declaration.vars[name];
      for (const binding of relaySettings) if (!declaration.secrets.some(item => item.binding === binding)) declaration.secrets.push({ binding, environment: binding, optional: true });
    } else if (mail.provider === 'none') {
      declaration.vars.MAIL_PROVIDER = mail.provider;
      delete declaration.vars.MAIL_FROM;
    } else {
      declaration.vars.MAIL_PROVIDER = mail.provider;
      declaration.vars.MAIL_FROM = mail.from;
      if (mail.relayUrl) declaration.vars.MAIL_RELAY_URL = mail.relayUrl;
      if (mail.accountId) declaration.vars.MAIL_ACCOUNT_ID = mail.accountId;
      process.env.MAIL_PROVIDER = mail.provider;
      process.env.MAIL_API_KEY = mail.apiKey;
      context.store.report(`Mail: ${mailLabel(mail.provider)}, sending from ${mail.from}.`);
    }
    const directory = await privateDirectory(root, ['.seed', 'installer']);
    const path = join(directory, 'owner-deploy.json');
    await writePrivateFile(path, JSON.stringify(declaration) + '\n');
    try { return await ownerDeploy(relative(root, path), lifecycle)(context); }
    finally { await rm(path, { force: true }); }
  }, { declaration: 'deploy.json', managesHostedOwner: true });
};
