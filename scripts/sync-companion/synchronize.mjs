import { SyncError } from './api.mjs';
import { versionOf } from './tree.mjs';
import { measure, status } from './state.mjs';
import { download, verifyRemote } from './transfer.mjs';

export async function synchronize(disk, api, record, remote, save, currentItem) {
  let version = versionOf(remote), local = await measure(disk, record);
  if (record.baseVersion && !local) throw new SyncError('local_file_missing');
  const localChanged = record.baseVersion && local.checksum !== record.baseChecksum;
  if (!record.baseVersion && local && (local.checksum !== version.checksum || local.size !== version.size)) {
    status(record, 'conflicted', 'untracked_local_file'); return;
  }
  if (localChanged && (local.checksum !== version.checksum || local.size !== version.size)) {
    // Persist an uncertain-write marker before crossing the HTTP boundary. Without
    // a server idempotency key, an interrupted PUT must not be blindly replayed.
    const upload = await disk.inspect(record.path, true);
    if (upload.checksum !== local.checksum || upload.size !== local.size) throw new SyncError('local_file_changed_during_read');
    record.inflight = { baseVersion: record.baseVersion, checksum: upload.checksum, at: new Date().toISOString() };
    await save();
    let result;
    try { result = await api.upload(record.item, record.baseVersion, upload.bytes); }
    catch (error) {
      // An explicit server rejection does not have an ambiguous commit outcome.
      if (error instanceof SyncError && error.status >= 400 && error.status < 500) delete record.inflight;
      throw error;
    }
    if (result?.conflict === true && typeof result.kept === 'string') {
      record.conflictItem = result.kept; delete record.inflight;
      status(record, 'conflicted', 'divergent_versions_kept'); await save(); return;
    }
    if (result?.conflict !== false || result.item !== record.item) throw new SyncError('invalid_upload_receipt');
    // Learn the actual current version from the server, then verify its original
    // bytes. A successful HTTP status alone is not a recovery receipt.
    remote = await currentItem();
    if (!remote || !remote.download) throw new SyncError('access_or_scope_changed', 403);
    version = versionOf(remote);
    if (version.checksum !== upload.checksum || version.size !== upload.size) throw new SyncError('upload_superseded_before_verification');
    record.baseVersion = version.id; record.baseChecksum = version.checksum;
    delete record.inflight; await save();
    local = await measure(disk, record);
    if (!local || local.checksum !== version.checksum) { status(record, 'queued', 'local_changed_after_upload'); return; }
  }
  if (!local || local.checksum !== version.checksum || local.size !== version.size) {
    const staging = await download(disk, api, record, version, save);
    local = await disk.install(record.path, staging, local);
    delete record.transfer;
  } else await verifyRemote(api, record.item, version);
  if (!local || local.checksum !== version.checksum || local.size !== version.size) throw new SyncError('local_checksum_mismatch');
  record.baseVersion = version.id; record.baseChecksum = version.checksum;
  record.localChecksum = local.checksum; record.localSize = local.size;
  record.receipt = { version: version.id, localChecksum: local.checksum, remoteChecksum: version.checksum, size: local.size, verifiedAt: new Date().toISOString() };
  status(record, 'up-to-date', 'both_ends_verified');
}
