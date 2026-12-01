import type { Bindings } from '../../auth.server'
import type { Session } from '../../modules/operator-auth/index.mjs'
import { card,esc,field,select,form,stamp,hidden } from '../ui-shared'
import { editorConfiguration, editorSettingsForProvider, codeNotice } from './editor-capacity'
import { canAdmin } from './roles'
import { bundledCollabora, collaboraAvailable } from '../office/collabora-service'

export function confirmBundledEditor() {
 const fields = { edition: 'CODE', enabled: 'true', documents: '5', connections: '10', annualUsd: '0',
  quote: 'Bundled CODE at USD 0; Chest local limits, not provider-reported capacity.' }
 const terms = '<label class="check"><input type="checkbox" name="codeAcknowledged" value="true" required> I acknowledge CODE’s production warning.</label><label class="check"><input type="checkbox" name="confirm" value="true" required> I confirm the edition, limits and price.</label>'
 return card('Set up the Office editor', `<p>Collabora Online Development Edition · USD 0.</p><p>${esc(codeNotice)}</p><p>Chest allows up to 5 open documents and 10 connections for this local service.</p>${form('/administration/editor', Object.entries(fields).map(([key,value])=>hidden(key,value)).join('')+terms,'Use Collabora as the default','/app/files')}<p><a href="/app/files">Skip for now</a></p>`)
}

export async function editorCostCard(env:Bindings,s:Session){
 const d=await editorConfiguration(env,s),editable=await canAdmin(env,s,'service-settings'),bundled=bundledCollabora(env)
 const v=(await editorSettingsForProvider(env))?.payload
 const service=v?.enabled || !env.COLLABORA_URL && d.settings?.enabled ? await collaboraAvailable(env) ? '<p role="status">Collabora Online is reachable.</p>' : '<p role="alert">Collabora Online is unavailable. Originals remain downloadable.</p>' : ''
 const setup=!v&&s.operator.role==='owner'&&bundled?'<p><a href="/app/setup/editor">Finish setting up the bundled editor</a></p>':''
 const configured=v?`<p>Collabora Online · ${esc(v.edition)} · ${v.enabled?'New sessions enabled':'New sessions disabled'}</p><p>${v.documents} administrator-recorded licensed documents · ${v.connections} administrator-recorded licensed connections · USD ${v.annualUsd} per user annually, owner-entered estimate</p><p>Quote: ${esc(v.quote)} · ${stamp(v.updatedAt)}</p>`:'<p>No edition or capacity has been confirmed. Confirm the provider before opening new editing sessions.</p>'
 const observation=d.observation?`<p>Service observation: ${esc(d.observation.product??'Unknown product')} · ${esc(d.observation.version??'Unknown version')} · ${stamp(d.observation.at)}. Provider edition license, capacity and live use remain unreported by the public capabilities endpoint.</p>`:'<p>No service observation. Owner-entered edition and limits are not provider verification.</p>'
 const editions=[{id:'CODE',label:'CODE — USD 0'},...bundled?[]:[{id:'subscription',label:'Collabora Online subscription'}]]
 const body=select('Collabora edition','edition',editions,v?.edition??'CODE')+field('Concurrent document limit','documents',String(v?.documents??''),'number')+field('Concurrent connection limit','connections',String(v?.connections??''),'number')+field('Annual USD per user','annualUsd',String(v?.annualUsd??0),'number')+field('Provider quote and reported limit source','quote',v?.quote??'')+select('New editing sessions','enabled',[{id:'true',label:'Enable after confirmation'},{id:'false',label:'Disable new sessions'}],String(v?.enabled??false))+'<label class="check"><input type="checkbox" name="codeAcknowledged" value="true">I acknowledge CODE’s production warning and the reported limits.</label><label class="check"><input type="checkbox" name="confirm" value="true" required>I confirm the edition, limits and provider price above.</label>'
 return card('Collabora edition and capacity',`<p>${esc(codeNotice)}</p>${configured}${setup}${service}${observation}<p>${esc(d.basis)}</p>${editable?form('/administration/editor/probe','','Read service capabilities','/app/administration/costs')+form('/administration/editor',body,'Confirm editor configuration','/app/administration/costs'):''}`)
}
