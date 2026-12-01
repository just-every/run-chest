import { unzipSync, zipSync, strToU8 } from 'fflate/browser'
import { OfficeArchive } from './archive'
import { attr, descendants, elements, parseXml, serializeXml, type Element, type Node } from './xml'
import { insist } from '../model'

export type ReviewRecord = { key:string; author:string; value:string; kind:'comment'|'ins'|'del'; part:string; id:string }
const mainNs = /(?:wordprocessingml|spreadsheetml|presentationml)/
const writerNs = /^(?:http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main|http:\/\/purl\.oclc\.org\/ooxml\/wordprocessingml\/main)$/
const tracked = new Set(['ins','del','moveFrom','moveTo','rPrChange','pPrChange','tblPrChange','trPrChange','tcPrChange','sectPrChange','numberingChange'])
export function packageParts(bytes:Uint8Array) {
 new OfficeArchive(bytes)
 return unzipSync(bytes)
}
const isXml=(path:string)=>/\.(xml|rels)$/i.test(path)
const nodeName=(node:Element)=>`{${node.namespaceURI??''}}${node.localName}`
export function canonical(node:Node):string {
 if(node.nodeType===3||node.nodeType===4)return node.nodeValue??''
 if(node.nodeType!==1)return Array.from(node.childNodes).map(canonical).join('')
 const e=node as Element,attributes=Array.from(e.attributes).filter(a=>a.namespaceURI!=='http://www.w3.org/2000/xmlns/').map(a=>[`{${a.namespaceURI??''}}${a.localName}`,a.value]).sort(([a],[b])=>a.localeCompare(b))
 const textBearing=['t','delText','instrText'].includes(e.localName??'')||e.getAttributeNS('http://www.w3.org/XML/1998/namespace','space')==='preserve'
 return JSON.stringify([nodeName(e),attributes,Array.from(e.childNodes).filter(n=>n.nodeType===1||n.nodeType===3&&(textBearing||!!n.nodeValue?.trim())||n.nodeType===4).map(canonical)])
}
function visit(node:Node,fn:(e:Element)=>void){for(const e of elements(node)){fn(e);visit(e,fn)}}
function commentMarkerRevision(node:Element){
 const runs=elements(node)
 return runs.length>0&&runs.every(run=>run.localName==='r'&&elements(run).length>0&&elements(run).every(e=>e.localName==='rPr'||['commentReference','annotationRef'].includes(e.localName??'')))&&runs.some(run=>elements(run).some(e=>['commentReference','annotationRef'].includes(e.localName??'')))
}
export function reviewRecords(bytes:Uint8Array):ReviewRecord[]{
 const parts=packageParts(bytes),records:ReviewRecord[]=[],keys=new Set<string>()
 for(const [part,bytes]of Object.entries(parts))if(isXml(part)){
  const doc=parseXml(bytes)
  visit(doc,e=>{
   const name=e.localName??'',ns=e.namespaceURI??''
   insist(!['threadedComment','threadedComments'].includes(name),'review_change_unsupported',409)
   if(mainNs.test(ns)&&tracked.has(name)){
    insist(['ins','del'].includes(name),'review_change_unsupported',409)
    const id=attr(e,'id'),author=attr(e,'author');insist(id&&author,'invalid_review_author',403)
    if(!commentMarkerRevision(e))records.push({key:`${part}#${name}:${id}`,id,part,kind:name as 'ins'|'del',author,value:canonical(e)})
   }
   if((name==='comment'&&/wordprocessingml/.test(ns))||(name==='cm'&&/presentationml/.test(ns))||(name==='comment'&&/spreadsheetml/.test(ns))){
    const id=attr(e,'id')||attr(e,'idx')||attr(e,'ref'),author=/wordprocessingml/.test(ns)?attr(e,'author'):/spreadsheetml/.test(ns)?Array.from(doc.getElementsByTagName('*')).filter(x=>x.localName==='author')[Number(attr(e,'authorId'))]?.textContent??'':Array.from(parseXml(parts['ppt/commentAuthors.xml']??strToU8('<authors/>')).getElementsByTagName('*')).find(x=>x.localName==='cmAuthor'&&attr(x,'id')===attr(e,'authorId'))?.getAttribute('name')??''
    insist(id&&author,'invalid_review_author',403);records.push({key:`${part}#comment:${id}`,id,part,kind:'comment',author,value:canonical(e)})
   }
  })
 }
 for(const record of records){insist(!keys.has(record.key),'duplicate_review_identifier',409);keys.add(record.key)}
 return records
}

// Writer exports rich comment links as either relationships or HYPERLINK fields.
const writerElements = (node: Node, name: string) => descendants(node, name).filter(element => writerNs.test(element.namespaceURI ?? ''))
function writerFieldLinks(comment: Element) {
 const links: string[] = []
 let field: { instruction: string; label: string; result: boolean } | undefined
 for (const run of writerElements(comment, 'r')) for (const node of elements(run)) {
  if (!writerNs.test(node.namespaceURI ?? '')) continue
  if (node.localName === 'fldChar') {
   const type = attr(node, 'fldCharType')
   if (type === 'begin') field = { instruction: '', label: '', result: false }
   if (type === 'separate' && field) field.result = true
   if (type === 'end' && field) {
    const match = /^\s*HYPERLINK\s+"([^"]+)"(?:\s+\\l\s+"([^"]+)")?\s*$/i.exec(field.instruction)
    if (match && field.label.startsWith('@')) links.push(match[1] + (match[2] ? `#${match[2]}` : ''))
    field = undefined
   }
  }
  if (field && node.localName === 'instrText' && !field.result) field.instruction += node.textContent
  if (field?.result && node.localName === 't') field.label += node.textContent
 }
 return links
}

// Match the current file's URL and a mention run, never document text or pasted addresses.
export function newWriterMentions(source: Uint8Array, content: Uint8Array, profile: string) {
 const parts = packageParts(content), comments = parts['word/comments.xml'], relations = parts['word/_rels/comments.xml.rels']
 if (!comments) return []
 const links = new Map<string, string>()
 for (const rel of relations ? descendants(parseXml(relations), 'Relationship') : []) {
  if (attr(rel, 'Type').endsWith('/hyperlink') && attr(rel, 'TargetMode') === 'External') links.set(attr(rel, 'Id'), attr(rel, 'Target'))
 }
 const original = packageParts(source)['word/comments.xml']
 const previous = new Set(original ? writerElements(parseXml(original), 'comment').map(node => attr(node, 'id')) : [])
 const entries = []
 for (const node of writerElements(parseXml(comments), 'comment')) {
  if (previous.has(attr(node, 'id'))) continue
  const targets = [...writerFieldLinks(node), ...writerElements(node, 'hyperlink').filter(link => link.textContent?.startsWith('@')).map(link => links.get(attr(link, 'id')))]
  const emails = [...new Set(targets.flatMap(target => {
   if (!target?.startsWith(profile)) return []
   let email: string
   try { email = decodeURIComponent(target.slice(profile.length)) } catch { return [] }
   return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? [email.toLowerCase()] : []
  }))]
  if (!emails.length) continue
  const message = writerElements(node, 'p').map(p => writerElements(p, 't').map(t => t.textContent).join('')).join('\n').replaceAll('\u00a0', ' ').trim()
  insist(emails.length <= 20 && entries.length < 20 && message.length <= 4000, 'invalid_mentions')
  if (message) entries.push({ message, emails })
 }
 return entries
}
export function projectReview(bytes:Uint8Array,decisions:Map<string,'accept'|'reject'>=new Map(),stripAll=false):Uint8Array{
 const parts=packageParts(bytes),removed=new Set<string>()
 for(const path of Object.keys(parts))if(/(?:^|\/)(?:comments?\d*|commentAuthors|commentsExtended|commentsIds|people)\.xml$/i.test(path))removed.add(path)
 for (const path of [...removed]) {
  const i = path.lastIndexOf('/') + 1, relations = `${path.slice(0, i)}_rels/${path.slice(i)}.rels`
  if (parts[relations]) removed.add(relations)
 }
 for(const [path,bytes]of Object.entries(parts))if(isXml(path)&&!removed.has(path)){
  const doc=parseXml(bytes)
  const walk=(parent:Node,restoring=false)=>{for(const e of elements(parent)){
   const name=e.localName??'',ns=e.namespaceURI??''
   if(/wordprocessingml/.test(ns)&&['trackRevisions','revisionView','proofState','rsids'].includes(name)){parent.removeChild(e);continue}
   for(const a of Array.from(e.attributes))if(/wordprocessingml/.test(a.namespaceURI??'')&&(a.localName??'').startsWith('rsid'))e.removeAttributeNode(a)
   if(mainNs.test(ns)&&['commentRangeStart','commentRangeEnd','commentReference','annotationRef'].includes(name)){parent.removeChild(e);continue}
   if(e.localName==='Relationship'&&/comments|commentAuthors|people/.test(attr(e,'Type'))||e.localName==='Override'&&removed.has(attr(e,'PartName').replace(/^\//,''))){parent.removeChild(e);continue}
   if(mainNs.test(ns)&&['ins','del'].includes(name)){
    const decision=stripAll?'reject':decisions.get(`${path}#${name}:${attr(e,'id')}`)
    if(decision){
     if((name==='ins')===(decision==='accept')){walk(e,name==='del');while(e.firstChild)parent.insertBefore(e.firstChild,e)}
     parent.removeChild(e);continue
    }
   }
   if(mainNs.test(ns)&&name==='delText'&&restoring){
    const t=doc.createElementNS(ns,`${e.prefix??'w'}:t`);for(const a of Array.from(e.attributes))t.setAttributeNS(a.namespaceURI,a.name,a.value);t.textContent=e.textContent;parent.replaceChild(t,e);continue
   }
   walk(e,restoring)
  }}
  walk(doc)
  visit(doc,e=>{if(mainNs.test(e.namespaceURI??'')&&e.localName==='r'&&elements(e).every(c=>c.localName==='rPr'))e.parentNode?.removeChild(e)})
  visit(doc,e=>{if(mainNs.test(e.namespaceURI??'')&&['ins','del'].includes(e.localName??'')&&!elements(e).length&&!e.textContent?.trim())e.parentNode?.removeChild(e)})
  if(path.endsWith('.rels')&&!elements(doc.documentElement).length)removed.add(path)
  else parts[path]=serializeXml(doc)
 }
 for(const path of removed)delete parts[path]
 return zipSync(parts)
}
const protectedPart=(path:string)=>path.startsWith('customXml/')||/\.(?:bin|vba|png|jpe?g|gif|svg|emf|wmf|mp3|mp4|wav|ttf|woff2?)$/i.test(path)&&!path.startsWith('docProps/')
export function protectedPartsEqual(a:Uint8Array,b:Uint8Array){
 const left=packageParts(a),right=packageParts(b)
 for(const path of new Set([...Object.keys(left),...Object.keys(right)]))if(protectedPart(path)){
  const x=left[path],y=right[path];if(!x||!y)return false
  if(isXml(path)){if(canonical(parseXml(x))!==canonical(parseXml(y)))return false}
  else if(x.length!==y.length||!x.every((v,i)=>v===y[i]))return false
 }
 return true
}
// Compare engine-normalized packages without exporter clocks, ZIP metadata or namespace prefixes.
export function packageSignature(bytes:Uint8Array):string{
 const parts=packageParts(bytes),values:unknown[]=[]
 const lineNumbering=parts['word/document.xml']&&Array.from(parseXml(parts['word/document.xml']).getElementsByTagName('*')).some(e=>e.localName==='lnNumType')
 for(const path of Object.keys(parts).filter(p=>!p.endsWith('/')).sort()){
  if(isXml(path)){
   const doc=parseXml(parts[path]);visit(doc,e=>{
    if(path==='docProps/core.xml'&&['created','modified','lastModifiedBy','revision','lastPrinted'].includes(e.localName??'')||path==='docProps/app.xml'&&['TotalTime','Pages','Words','Characters','CharactersWithSpaces','AppVersion'].includes(e.localName??''))e.parentNode?.removeChild(e)
    // CODE may materialize its empty built-in line-number character style on a later export.
    // It has no effect without line numbering; nonempty or explicitly referenced styles remain protected.
    if(path==='word/styles.xml'&&!lineNumbering&&e.localName==='style'&&attr(e,'styleId')==='LineNumber'&&attr(e,'type')==='character'&&!attr(e,'default')){
     const empty=elements(e).every(c=>c.localName==='name'&&attr(c,'val')==='line number'||c.localName==='rPr'&&!elements(c).length&&!c.attributes.length)
     const referenced=Array.from(doc.getElementsByTagName('*')).some(n=>n!==e&&attr(n,'val')==='LineNumber')||Object.entries(parts).some(([p,b])=>p!==path&&isXml(p)&&new TextDecoder().decode(b).includes('LineNumber'))
     if(empty&&!referenced)e.parentNode?.removeChild(e)
    }
   });values.push([path,canonical(doc)])
  }else {let binary='';for(let offset=0;offset<parts[path].length;offset+=8192)binary+=String.fromCharCode(...parts[path].subarray(offset,offset+8192));values.push([path,btoa(binary)])}
 }
 return JSON.stringify(values)
}

// Preserve source parts that this engine demonstrably omits during its ordinary export.
// A changed or newly added protected part still fails the role validation below.
export function retainOmittedParts(source:Uint8Array,content:Uint8Array,engineSource:Uint8Array){
 const before=packageParts(source),after=packageParts(content),normalized=packageParts(engineSource);let restored=false
 for(const [path,value]of Object.entries(before))if(protectedPart(path)&&!after[path]&&!normalized[path]){after[path]=value;restored=true}
 return restored?zipSync(after):content
}

export function trackingEnabled(bytes:Uint8Array):boolean|null{
 const settings=packageParts(bytes)['word/settings.xml'];if(!settings)return null
 const node=Array.from(parseXml(settings).getElementsByTagName('*')).find(e=>e.localName==='trackRevisions'&&/wordprocessingml/.test(e.namespaceURI??''))
 return !!node&&!['0','false','off'].includes(attr(node,'val').toLowerCase())
}
