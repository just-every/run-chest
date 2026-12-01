// One installation archive policy for local, Linux and hosted transfers.
export const policy = { product: 'documents/chest', excludeTables: ['agent_door_state','agent_door_agents','agent_door_audit','agent_door_calls','agent_door_approvals','agent_door_reviews','agent_door_events','agent_door_usage','agent_door_relay','agent_door_replay_aliases','bs_settings','bs_team','bs_overrides','bs_logo','bs_audit','bs_assert','chest_mfa_factors', 'chest_mfa_challenges', 'chest_mfa_verified', 'chest_mfa_recovery', 'chest_mfa_limits', 'chest_mfa_resets', 'chest_assert', 'chest_storage_assert', 'chest_sso_config', 'chest_sso_group_reviews', 'chest_sso_transactions', 'chest_saml_requests', 'chest_scim_tokens', 'chest_scim_resources', 'chest_device_credentials', 'chest_integration_secrets', 'chest_reader', 'chest_signing_key'], buckets: { originals: { prefix: 'sha256/' } }, requiredConfiguration: ['OWNER_EMAIL', 'SESSION_SECRET', 'SIGNING_KEY_SECRET', 'SETUP_TOKEN', 'AUTH_ORIGIN', 'MAIL_PROVIDER', 'MAIL_FROM'] };
export const transient = ['local runtime caches and logs'];

const inactiveAt = '1970-01-01T00:00:00.000Z';
const linkKinds = new Set(['link', 'public-link', 'file-request']);

export default {
 ...policy,
 exportRow(table, row) {
  if (table !== 'chest_records' || !linkKinds.has(row.kind)) return row;
  // Carry the definition and history without carrying the source capability.
  const payload = JSON.parse(row.payload);
  payload.tokenHash = '';
  if (row.kind === 'file-request') payload.closedAt ??= inactiveAt;
  else {
   payload.password = null;
   payload.expires = inactiveAt;
   if (row.kind === 'public-link') payload.revokedAt ??= inactiveAt;
  }
  return { ...row, payload: JSON.stringify(payload) };
 },
};
