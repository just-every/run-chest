// One installation archive policy for local, Linux and hosted transfers.
export const firstRunTables = ['rer_first_run', 'rer_first_run_rows'];
const linkAuthority = new Map([
 ['link', ['tokenHash', 'password']],
 ['public-link', ['tokenHash', 'password']],
 ['member-link-session', ['tokenHash', 'sessionHash', 'passwordHash']],
 ['guest-session', ['tokenHash']],
 ['guest-challenge', ['tokenHash', 'pinHash']],
 ['file-request', ['tokenHash']],
 ['request-visitor', ['tokenHash']],
 ['request-challenge', ['tokenHash']],
]);
const historicKind = kind => 'archived-' + kind;
const historicAuthority = new Map([...linkAuthority].map(([kind, keys]) => [historicKind(kind), keys]));

function exportRow(table, row) {
 if (table !== 'chest_records') return row;
 const keys = linkAuthority.get(row.kind) ?? historicAuthority.get(row.kind);
 if (!keys) return row;
 const payload = JSON.parse(row.payload);
 for (const key of keys) delete payload[key];
 return { ...row, kind: linkAuthority.has(row.kind) ? historicKind(row.kind) : row.kind, payload: JSON.stringify(payload) };
}

export const policy = {
 product: 'documents/chest',
 // The retirement tables travel with restored data so erased authority stays retired.
 excludeTables: [...firstRunTables,'agent_door_installer_grants','agent_door_state','agent_door_agents','agent_door_audit','agent_door_calls','agent_door_approvals','agent_door_reviews','agent_door_events','agent_door_usage','agent_door_relay','agent_door_replay_aliases','agent_door_standing_approvals','bs_settings','bs_team','bs_overrides','bs_logo','bs_audit','bs_assert','chest_bulk_move_authority','chest_mfa_factors', 'chest_mfa_challenges', 'chest_mfa_verified', 'chest_mfa_recovery', 'chest_mfa_limits', 'chest_mfa_resets', 'chest_assert', 'chest_storage_assert', 'chest_sso_config', 'chest_sso_group_reviews', 'chest_sso_transactions', 'chest_saml_requests', 'chest_scim_tokens', 'chest_scim_resources', 'chest_device_credentials', 'chest_integration_secrets', 'chest_reader', 'chest_signing_key'],
 buckets: { originals: { prefix: 'sha256/' } },
 requiredConfiguration: ['OWNER_EMAIL', 'SESSION_SECRET', 'SIGNING_KEY_SECRET', 'SETUP_TOKEN', 'AUTH_ORIGIN', 'MAIL_PROVIDER', 'MAIL_FROM'],
 exportRow,
 // Older archives can contain live kinds. Keep their cells under inert kinds
 // that no public door uses. RER reports the changed kinds in its import receipt.
 importSafety: { chest_records: { kind: [...historicAuthority.keys()] } },
 importRow(table, row) {
  return table === 'chest_records' && linkAuthority.has(row.kind) ? { ...row, kind: historicKind(row.kind) } : row;
 },
};
export const transient = ['local runtime caches and logs', 'credentials for sharing links and file requests'];
export default policy;
