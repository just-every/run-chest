(() => {
 const form=document.querySelector('[data-request-upload],[data-guest-upload]');if(!form)return;
 const status=form.querySelector('[data-request-progress]'),meter=form.querySelector('[data-request-meter]'),pause=form.querySelector('[data-request-pause]'),button=form.querySelector('button[type="submit"],button.action');
 let controller=null;
 const guest=form.dataset.guestUpload,endpoint=guest||form.action.replace(/\/$/,'');
 const checksums=new WeakMap();
 const guestErrors={
  revoked:'This link was turned off. Ask the person who shared it for a new one.',
  expired:'This link has expired. Ask the person who shared it for a new one.',
  guest_pin_required:'Open the shared folder again to verify your email.',
  password_required:'Open the shared folder again to enter the password.',
  name_taken:'A file with that name is already in this folder.',
  file_too_large:'Chest accepts files up to 4 GB.',
  invalid_size:'Empty files cannot be uploaded.',
  invalid_name:'Choose a file with a valid name.',
  checksum_mismatch:'The file changed while it was being sent. Select the file again.',
  upload_file_changed:'The selected file differs from the unfinished upload. Choose the original file to resume, or rename this copy to upload it separately.',
  upload_expired:'Choose the file again to start a new upload.',
 };
 async function call(path,options={}) {
  const response=await fetch(endpoint+path,{credentials:'same-origin',...options,headers:{accept:'application/json',...options.headers},signal:controller.signal});
  const value=await response.json();
  if(!response.ok){
   const error=new Error(value.message||(guest?guestErrors[value.error]:value.error)||'Chest did not accept the upload.');
   error.status=response.status;throw error;
  }
  return value;
 }
 async function partChecksums(file){
  if(checksums.has(file))return checksums.get(file);
  const hashes=[],partSize=Number(form.dataset.partSize);
  for(let start=0;start<file.size;start+=partSize){
   controller.signal.throwIfAborted();
   const buffer=await file.slice(start,start+partSize).arrayBuffer();
   const hash=await crypto.subtle.digest('SHA-256',buffer);
   hashes.push(Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join(''));
  }
  checksums.set(file,hashes);
  return hashes;
 }
 async function send(file,metadata){
  let upload=await call('/uploads',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(metadata)});
  const path=`/uploads/${encodeURIComponent(upload.id)}`;
  if(guest&&upload.state==='complete')return;
  const done=new Set(upload.parts);
  const update=()=>{
   meter.value=Math.floor(upload.received*100/file.size);
   status.textContent=`${file.name} · ${meter.value}% received`;
  };
  update();
  for(let n=1;n<=Math.ceil(file.size/upload.partSize);n++){
   if(done.has(n))continue;
   upload=await call(`${path}?part=${n}`,{method:'POST',headers:{'content-type':'application/octet-stream'},body:file.slice((n-1)*upload.partSize,Math.min(n*upload.partSize,file.size))});
   update();
  }
  status.textContent=`Verifying ${file.name}…`;
  return call(path,{method:'POST'});
 }
 pause.addEventListener('click',()=>controller?.abort());
 form.addEventListener('submit',async event=>{
  event.preventDefault();if(controller)return;
  const selected=Array.from(form.elements.files.files);if(!selected.length)return;
  const data=guest?new FormData():new FormData(form),replace=String(data.get('replace')||'');
  if(selected.length>10||replace&&selected.length!==1){status.textContent=replace?'Choose one file to replace this submission.':'Choose up to ten files.';return;}
  controller=new AbortController();button.disabled=true;pause.hidden=false;meter.hidden=false;
  if(guest)form.elements.files.disabled=true;
  const filing=Object.fromEntries([...data].filter(([k,v])=>(k==='schema'||k.startsWith('typed:'))&&typeof v==='string'));
  try {
   const receipts=[],errors=[];
   for(let index=0;index<selected.length;index++) {
    const file=selected[index];status.textContent=`Starting ${file.name} (${index+1} of ${selected.length})…`;
    const metadata={name:file.name,size:file.size,lastModified:file.lastModified};
    if(!guest){
     receipts.push(await send(file,{...metadata,submitterName:String(data.get('name')||''),email:String(data.get('email')||''),checklist:String(data.get('checklist')||''),replace,filing}));
     continue;
    }
    meter.value=0;
    if(!file.size||file.size>Number(form.dataset.maxSize)){
     errors.push(`${file.name}: ${guestErrors[file.size?'file_too_large':'invalid_size']}`);
     continue;
    }
    try{
     status.textContent=`Checking ${file.name}…`;
     await send(file,{...metadata,partChecksums:await partChecksums(file)});
    }catch(error){
     if(![400,409,413,422].includes(error.status)&&error.name!=='NotReadableError')throw error;
     errors.push(`${file.name}: ${error.name==='NotReadableError'?'The file could not be read. Select it again.':error.message}`);
    }
   }
   if(guest){
    if(errors.length){
     const count=selected.length-errors.length;
     status.textContent=`${count?`Files uploaded: ${count}. `:''}${errors.join(' ')}`;
    }else{status.textContent='Upload complete.';window.location.assign(endpoint);}
    return;
   }
   status.replaceChildren(document.createTextNode('Upload complete. '));
   for(const receipt of receipts){const link=document.createElement('a');link.href=endpoint+'/receipt/'+encodeURIComponent(receipt.id);link.textContent=`${receipt.files.map(f=>f.name).join(', ')} · ${receipt.status}`;status.append(link,document.createElement('br'));}
   if(receipts.length===1)window.location.assign(endpoint+'/receipt/'+encodeURIComponent(receipts[0].id));
  }catch(error){
   if(guest){
    status.textContent=error.name==='AbortError'||error instanceof TypeError
     ? `${error.name==='AbortError'?'Upload paused':'Connection interrupted'} at ${meter.value}%. Choose Upload files to continue.`
     : error.message;
   }else status.textContent=error.name==='AbortError'?'Upload paused. Choose Upload to continue from the parts already received.':`${error.message} Choose Upload to try again from the parts already received.`;
  }
  finally{controller=null;button.disabled=false;pause.hidden=true;if(guest)form.elements.files.disabled=false;}
 });
})();
