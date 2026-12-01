import { card, esc, form, hidden, stamp, field, details, select } from '../ui-shared'
import type { Diagnosis } from './model'
const reasons: Record<string,string> = {queue_paused:'This queue is paused. Authorize resume to let the companion continue.',access_or_scope_changed:'Access or the folder scope changed. The local copy is retained.',local_path_collision:'Two file names collide on this computer. Rename one before continuing.',remote_path_changed:'The file moved or was renamed in Chest. Reconcile its local path before continuing.',download_denied:'Your current role cannot download this original.',upload_outcome_uncertain:'The connection ended during an upload. Its outcome is uncertain; inspect both copies before retrying.',network_interrupted:'The connection was interrupted. Run the companion again when it is available.',transfer_interrupted:'The download was interrupted. Its saved parts will resume on the next run.',insufficient_cache:'There is not enough free local storage to finish this download.',local_file_missing:'The local file is missing. Choose how to recover it before continuing.',untracked_local_file:'A different local file already uses this name. Both copies are retained.',local_permission_denied:'The companion cannot read or write this local file. Check its permissions.',local_io_failed:'The local file could not be read or written. Check the disk and its permissions.',local_change:'Local changes are waiting to upload.',verify_remote_bytes:'The companion is checking the original bytes.',changed_after_verification:'The file changed again after verification. It is waiting for another comparison.',divergent_versions_kept:'Different local and remote versions are preserved for a person to reconcile.'}
reasons.sync_conflict_changed='The server version changed after the choice was saved. Review the latest version before choosing again.'
reasons.local_conflict_changed='The local file changed after the choice was saved. Review the preserved copy and choose again.'
reasons.local_changed_after_resolution='A newer local edit is held for the next sync.'
reasons.conflict_requires_review='An approved version stays current until its replacement passes review.'
const explanation = (reason:string) => reasons[reason] ?? (/^[a-z0-9_]+$/.test(reason)?'The companion could not finish this file. Inspect its local report before continuing.':reason)

function versionPicker(report: Diagnosis, file: Diagnosis['files'][number]) {
 const picker=file.picker
 if(!picker)return ''
 if(picker.waiting)return `<p>Choice saved: ${picker.waiting==='offline'?'offline copy':'server version'}. Run the companion to apply the choice and verify the current file.</p>`
 const fields=hidden('device',report.device)+hidden('folder',report.folder)+hidden('revision',report.revision)
  +hidden('item',file.item)+hidden('remoteVersion',picker.remoteVersion)
 const options=[{id:'',label:'Choose a version'}, {id:'server',label:'Keep the server version current'}]
 if(picker.canKeepOffline)options.push({id:'offline',label:'Make the preserved offline copy current'})
 return `<p>Both originals stay recoverable. The choice takes effect on the next companion run.</p>
  <p><a class="link" href="/app/items/${esc(file.item)}#history">Open the server file and its version history</a></p>
  <p class="mono hash">Preserved offline SHA-256 ${esc(picker.offlineChecksum)}</p>
  ${picker.localEdited?'<p>The working file contains a newer edit. The companion will keep those bytes in its private retained folder if the choice replaces them.</p>':''}
  ${picker.canKeepOffline?'':`<p>${reasons.conflict_requires_review}</p>`}
  ${form('/sync-repair/conflict',fields+select('Version to make current','side',options),'Save conflict choice','/app/devices',{buttonClass:'btn btn-outline'})}`
}

function fileRow(report: Diagnosis, file: Diagnosis['files'][number]) {
 return `<li><strong>${esc(file.path)}</strong> · ${esc(file.state)}<p>${esc(explanation(file.reason))}</p>
  ${file.localChecksum?`<p class="mono hash">Local SHA-256 ${esc(file.localChecksum)}</p>`:''}
  ${file.remoteChecksum?`<p class="mono hash">Server SHA-256 ${esc(file.remoteChecksum)}</p>`:''}
  ${file.conflictItem?`<p><a class="link" href="/app/items/${esc(file.conflictItem)}">Open the preserved conflict copy</a></p>`:''}
  ${versionPicker(report,file)}</li>`
}

function reportRow(report: Diagnosis) {
 return `<section><h3>${esc(report.deviceName)} · ${esc(report.folderName)}</h3>
  <p>Last report ${stamp(report.at)} · ${esc(report.state)} · ${esc(report.freeBytes.toLocaleString('en-US'))} bytes of free local storage</p>
  ${report.state==='stale'?'<p>The device has not reported in five minutes. Recovery is unconfirmed.</p>':''}
  <ul class="events">${report.files.map(file=>fileRow(report,file)).join('')}</ul>
  ${report.resumeAuthorized?'<p>Resume authorized for this report. Waiting for the device; no recovery is confirmed yet.</p>':''}
  ${report.canResume?form('/sync-repair/resume',hidden('device',report.device)+hidden('folder',report.folder)+hidden('revision',report.revision),'Authorize this paused queue to resume','/app/devices',{buttonClass:'btn btn-outline'}):''}</section>`
}

export function repairPanel(rows: Diagnosis[]) {
 const enrollment=details('Connect the command-line companion',`<p>Use this checkout’s Node companion with one selected folder and a private local directory. The next page shows its key once; keep it outside source and shell history. <a class="link" href="https://github.com/just-every/run-chest/blob/main/docs/sync-repair.md">Read the companion guide</a>.</p>${form('/devices',field('Device name','name')+hidden('platform','other'),'Create companion key','/app/devices')}`,'btn btn-outline')
 return card('Sync repair',`<p>Check the companion’s latest report against the originals in Chest. Resume transfers or choose which copy becomes current after a conflict.</p>
  ${enrollment}${rows.length?rows.map(reportRow).join(''):'<p class="quiet">No companion reports yet. The companion reports its actual queue, local SHA-256 values and free storage after each run.</p>'}`,'sync-repair')
}
