// One installation archive policy for local, Linux and hosted transfers.
export const policy = { product: 'documents/chest', excludeTables: ['agent_door_state','agent_door_agents','agent_door_audit','agent_door_calls','agent_door_approvals','agent_door_reviews','agent_door_events','agent_door_usage','agent_door_relay','agent_door_replay_aliases','bs_settings','bs_team','bs_overrides','bs_logo','bs_audit','bs_assert','chest_mfa_factors', 'chest_mfa_challenges', 'chest_mfa_verified', 'chest_mfa_recovery', 'chest_mfa_limits', 'chest_mfa_resets', 'chest_assert', 'chest_storage_assert', 'chest_sso_config', 'chest_sso_group_reviews', 'chest_sso_transactions', 'chest_saml_requests', 'chest_scim_tokens', 'chest_scim_resources', 'chest_device_credentials', 'chest_integration_secrets', 'chest_reader', 'chest_signing_key'], buckets: { originals: { prefix: 'sha256/' } }, requiredConfiguration: ['OWNER_EMAIL', 'SESSION_SECRET', 'SIGNING_KEY_SECRET', 'SETUP_TOKEN', 'AUTH_ORIGIN', 'MAIL_PROVIDER', 'MAIL_FROM'] };
export const transient = ['local runtime caches and logs'];

const inactiveAt = '1970-01-01T00:00:00.000Z';
const linkKinds = new Set(['link', 'public-link', 'file-request']);
const authorityFields = {
 'guest-challenge': ['tokenHash', 'pinHash'],
 'guest-session': ['tokenHash'],
 'member-link-session': ['tokenHash', 'sessionHash', 'passwordHash'],
 'request-challenge': ['tokenHash'],
 'request-visitor': ['tokenHash'],
 'transfer-session': ['tokenHash'],
 'editor-session': ['tokenHash'],
};

export default {
 ...policy,
 exportRow(table, row) {
  if (table !== 'chest_records' || !(linkKinds.has(row.kind) || row.kind === 'signature' || Object.hasOwn(authorityFields, row.kind))) return row;
  const payload = JSON.parse(row.payload);
  if (linkKinds.has(row.kind)) {
   // Keep the original expiry, limits and usage. An empty digest marks a historical link.
   payload.tokenHash = '';
   if (row.kind === 'file-request') payload.closedAt ??= inactiveAt;
   else {
    payload.password = null;
    if (row.kind === 'public-link') payload.revokedAt ??= inactiveAt;
   }
  } else if (row.kind === 'signature') {
   for (const signer of payload.signers) {
    signer.tokenHash = '';
    delete signer.credential;
   }
  } else {
   for (const field of authorityFields[row.kind]) delete payload[field];
  }
  return { ...row, payload: JSON.stringify(payload) };
 },
 async validateStaged({ db, tables }) {
  const records = tables.chest_records;
  if (!records) return true;
  const predicates = [
   "(kind IN ('link', 'public-link', 'file-request') AND json_extract(payload, '$.tokenHash') IS NOT '')",
   "(kind IN ('link', 'public-link') AND json_extract(payload, '$.password') IS NOT NULL)",
   "(kind = 'public-link' AND coalesce(json_extract(payload, '$.revokedAt'), '') = '')",
   "(kind = 'file-request' AND coalesce(json_extract(payload, '$.closedAt'), '') = '')",
   ...Object.entries(authorityFields).map(([kind, fields]) =>
    `(kind = '${kind}' AND (${fields.map(field => `json_extract(payload, '$.${field}') IS NOT NULL AND json_extract(payload, '$.${field}') IS NOT ''`).join(' OR ')}))`),
   `(kind = 'signature' AND EXISTS (SELECT 1 FROM json_each(payload, '$.signers') AS signer
    WHERE coalesce(json_extract(signer.value, '$.tokenHash'), '') <> '' OR json_extract(signer.value, '$.credential') IS NOT NULL))`,
  ];
  const unsafe = await db.prepare(`SELECT 1 FROM "${records.replaceAll('"', '""')}" WHERE ${predicates.join(' OR ')} LIMIT 1`).first();
  return unsafe === null;
 },
};
