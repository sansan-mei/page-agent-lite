'use strict';
// Shared by trusted extension contexts. Raw bytes never enter task metadata or IndexedDB.
(function(root) {
  const MAX_BYTES=2*1024*1024,MAX_TOTAL_BYTES=3*1024*1024,PER_TASK=4,MAX_TEXT_BYTES=100*1024,PREFIX='taskFiles:';
  const queues=new WeakMap();
  const fail=()=>{throw new Error('Invalid upload file');};
  function validId(id){if(typeof id!=='string'||!/^file_[a-zA-Z0-9_-]{1,64}$/.test(id))fail();return id;}
  function validTask(id){if(typeof id!=='string'||!id.trim()||id.length>256)fail();return id;}
  function validate(f){
    if(!f||typeof f!=='object')fail();validId(f.id);
    if(typeof f.name!=='string'||!f.name.trim()||f.name.length>255||/[\\/:*?"<>|\x00-\x1f\x7f]/.test(f.name)||/[. ]$/.test(f.name)||['.','..'].includes(f.name))fail();
    if(typeof f.type!=='string'||f.type.length>255||f.type!==''&&!/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(f.type))fail();
    if(!Number.isSafeInteger(f.size)||f.size<0||f.size>MAX_BYTES||!Number.isSafeInteger(f.lastModified)||f.lastModified<0)fail();
    const d=f.data;
    if(typeof d!=='string'||d.length!==Math.ceil(f.size/3)*4||! /^[A-Za-z0-9+/]*={0,2}$/.test(d))fail();
    const padding=d.endsWith('==')?2:d.endsWith('=')?1:0,alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    if(d.length/4*3-padding!==f.size||padding&&(alphabet.indexOf(d[d.length-padding-1])&(padding===2?15:3)))fail();
    if(f.modelInput!==undefined&&!['pdf','text'].includes(f.modelInput))fail();
    if(f.modelInput==='pdf'&&(!isPdf(f)||!d.startsWith('JVBERi0')))fail();
    const text=f.modelInput==='text'?decodeText(f):null;
    return {id:f.id,name:f.name,type:f.type,size:f.size,lastModified:f.lastModified,data:d,...(f.modelInput?{modelInput:f.modelInput}:{}),...(text!==null?{textTokens:estimateText(text)}:{})};
  }
  const isPdf=f=>f.type==='application/pdf'||/\.pdf$/i.test(f.name||'');
  const textExtensions=/\.(?:txt|text|md|markdown|csv|tsv|json|jsonl|ndjson|yaml|yml|xml|html?|log|rst|toml|ini|cfg|conf|js|mjs|cjs|ts|tsx|jsx|css|scss|less|py|sh|bash|sql|c|h|cpp|hpp|java|go|rs|rb|vue|svelte|tex)$/i;
  const inputKind=f=>isPdf(f)?'pdf':textExtensions.test(f.name||'')||/^text\//i.test(f.type||'')||['application/json','application/ld+json','application/xml','application/javascript','application/yaml','application/x-yaml','application/toml','application/x-ndjson'].includes(f.type)?'text':null;
  function decodeText(f){
    if(inputKind(f)!=='text'||f.size>MAX_TEXT_BYTES)throw new Error('文本正文最多 100 KiB；请缩小文件，或撤销读取授权后选择拒绝');
    const raw=atob(f.data),bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
    const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
    let text;try{text=new TextDecoder(encoding,{fatal:true}).decode(bytes);}catch{throw new Error('文本须为 UTF-8 或带 BOM 的 UTF-16；请转换编码，或撤销读取授权后选择拒绝');}
    if(/[\x00-\x08\x0b\x0e-\x1f]/.test(text))throw new Error('文本含二进制控制字符；请撤销读取授权后选择拒绝');
    return text;
  }
  const estimateText=text=>{let n=0;for(const c of JSON.stringify(text))n+=c.codePointAt(0)<128?0.25:1;return Math.ceil(n);};
  const metadata=({id,name,type,size,lastModified,modelInput,textTokens})=>({id,name,type,size,lastModified,...(modelInput?{modelInput}:{}),...(modelInput==='text'?{textTokens}:{})});
  function createStore(chrome){
    const storage=chrome.storage.session;
    // Web Locks serialize read/modify/write across side panels and the service worker.
    const serial=fn=>{
      if(root.navigator?.locks)return root.navigator.locks.request('page-agent-upload-files',fn);
      const next=(queues.get(storage)||Promise.resolve()).then(fn);queues.set(storage,next.catch(()=>{}));return next;
    };
    const all=async()=>Object.entries(await storage.get(null)).filter(([k])=>k.startsWith(PREFIX)).map(([key,value])=>({key,value}));
    return {
      putDraft(file){return serial(async()=>{const f=validate(file),rows=await all();if(rows.some(r=>r.key===PREFIX+f.id))throw new Error('File id already exists');if(rows.reduce((n,r)=>n+r.value.size,0)+f.size>MAX_TOTAL_BYTES)throw new Error('Upload session exceeds 3 MiB');await storage.set({[PREFIX+f.id]:{...f,taskId:null,createdAt:Date.now()}});return metadata(f);});},
      claim(ids,taskId,sendContents){return serial(async()=>{
        validTask(taskId);if(sendContents!==undefined&&typeof sendContents!=='boolean')fail();if(!Array.isArray(ids)||ids.length>PER_TASK||new Set(ids).size!==ids.length)fail();ids.forEach(validId);
        const rows=await all(),files=ids.map(id=>rows.find(r=>r.key===PREFIX+id)?.value);
        if(files.some(f=>!f||f.taskId!==null&&f.taskId!==taskId))throw new Error('File unavailable for this task');
        files.forEach(validate);const combined=rows.filter(r=>r.value.taskId===taskId&&!ids.includes(r.value.id)).map(r=>r.value).concat(files);
        if(combined.length>PER_TASK||combined.reduce((n,f)=>n+f.size,0)>MAX_TOTAL_BYTES)throw new Error('Task upload limit exceeded');
        const selected=sendContents===undefined?files:combined.map(f=>validate({...f,modelInput:sendContents?inputKind(f)||undefined:undefined}));
        if(selected.length)await storage.set(Object.fromEntries(selected.map(f=>[PREFIX+f.id,{...f,taskId}])));return selected.map(metadata);
      });},
      release(ids,taskId){return serial(async()=>{validTask(taskId);if(!Array.isArray(ids))fail();ids.forEach(validId);const rows=await all(),values={};for(const id of ids){const f=rows.find(r=>r.key===PREFIX+id)?.value;if(f?.taskId===taskId)values[PREFIX+id]={...f,taskId:null};}if(Object.keys(values).length)await storage.set(values);});},
      list(taskId){return serial(async()=>{validTask(taskId);return (await all()).filter(r=>r.value.taskId===taskId).map(r=>metadata(r.value));});},
      read(id,taskId){return serial(async()=>{validId(id);validTask(taskId);const f=(await storage.get(PREFIX+id))[PREFIX+id];if(!f||f.taskId!==taskId)return null;return {...validate(f),taskId};});},
      removeFile(id,taskId){return serial(async()=>{validId(id);validTask(taskId);const key=PREFIX+id,f=(await storage.get(key))[key];if(f?.taskId===taskId)await storage.remove(key);});},
      // Preserve fresh picker drafts; discard abandoned drafts after one day.
      prune(activeTaskIds){return serial(async()=>{if(!Array.isArray(activeTaskIds)&&!(activeTaskIds instanceof Set))fail();const active=new Set(activeTaskIds);active.forEach(validTask);const keys=(await all()).filter(r=>r.value.taskId===null?Date.now()-(r.value.createdAt||0)>86400000:!active.has(r.value.taskId)).map(r=>r.key);if(keys.length)await storage.remove(keys);});},
      remove(taskId){return serial(async()=>{validTask(taskId);const keys=(await all()).filter(r=>r.value.taskId===taskId).map(r=>r.key);if(keys.length)await storage.remove(keys);});},
      removeDraft(id){return serial(async()=>{validId(id);const key=PREFIX+id,f=(await storage.get(key))[key];if(f?.taskId===null)await storage.remove(key);});}
    };
  }
  root.PageAgentUploadFiles={createStore,MAX_BYTES,MAX_TOTAL_BYTES,PER_TASK,MAX_TEXT_BYTES,isPdf,inputKind,decodeText};
  if(typeof module!=='undefined')module.exports=root.PageAgentUploadFiles;
})(globalThis);
