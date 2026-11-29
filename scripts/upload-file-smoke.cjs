'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.PAGE_AGENT_CHROMIUM});
 try{
  const page=await browser.newPage();
  await page.route('https://fixture.test/**',r=>r.fulfill({contentType:'text/html',body:`<input type="file" id="plain" aria-label="Plain" accept=".txt"><label for="hidden">Hidden upload</label><input hidden type="file" id="hidden" multiple accept="text/*"><input hidden type="file" id="orphan"><div><button>Wrapper upload</button><input hidden type="file" id="wrapped"></div><iframe src="/frame"></iframe>`}));
  await page.goto('https://fixture.test/');
  await page.evaluate(()=>{document.querySelector('iframe').remove();globalThis.chrome={runtime:{id:'test',getURL:p=>'chrome-extension://test/'+p,onMessage:{addListener(fn){globalThis.listener=fn;}},sendMessage:async()=>({ok:true})}};globalThis.events=[];document.addEventListener('input',e=>events.push(e.target.id+':input'));document.addEventListener('change',e=>events.push(e.target.id+':change'));});
  for(const file of ['tool-protocol.js','conditions.js','core.js','content.js'])await page.addScriptTag({path:path.join(__dirname,'../extension',file)});
  const r=await page.evaluate(async()=>{
   const send=m=>new Promise(resolve=>listener(m,{id:'test',url:'chrome-extension://test/background.js'},resolve));
   const file={id:'file_a',name:'sample.txt',type:'text/plain',size:3,lastModified:1,data:btoa('abc')};
   const observe=async()=> (await send({type:'agent:observe'})).value;
   const operation=(s,node,value=['file_a'])=>({type:'agent:execute',url:s.url,documentId:s.documentId,snapshotId:s.snapshotId,plan:{reply:'Upload',action:'upload_file',id:s.page.elements.find(e=>e.key===node).id,value},uploadFiles:[file]});
   let s=await observe();const initial=s.page.elements.filter(e=>e.type==='file');
   // Node keys survive observation; snapshot IDs do not.
   const keys={};const raw=PageAgentCore.agentSnapshot(document);for(const e of raw.page.elements)if(e.type==='file')keys[raw.nodes.get(e.id).node.id]=e.key;
   const goodOp=operation(s,keys.plain),good=await send(goodOp),replay=await send(goodOp);
   s=await observe();const hidden=await send(operation(s,keys.hidden));
   s=await observe();const multi=await send({...operation(s,keys.plain,['file_a','file_b']),uploadFiles:[file,{...file,id:'file_b'}]});
   s=await observe();const mismatch=await send({...operation(s,keys.plain),uploadFiles:[{...file,id:'file_other'}]});
   s=await observe();const accept=await send({...operation(s,keys.plain),uploadFiles:[{...file,name:'image.png'}]});
   s=await observe();const staleOp=operation(s,keys.hidden);document.querySelector('label').setAttribute('for','orphan');const stale=await send(staleOp);
   s=await observe();const replacedOp=operation(s,keys.plain);document.querySelector('#plain').addEventListener('input',e=>e.target.replaceWith(e.target.cloneNode()),{once:true});const replaced=await send(replacedOp);
   const after=await observe();return {initial,good,replay,hidden,multi,mismatch,accept,stale,replaced,events,after:after.page,bytes:await document.querySelector('#hidden').files[0].text()};
  });
  assert.equal(r.initial.length,3);assert.equal(r.good.value.dispatch,'sent');assert.equal(r.replay.code,'STALE');assert.equal(r.hidden.value.dispatch,'sent');assert.equal(r.bytes,'abc');
  for(const k of ['multi','mismatch','accept']){assert.equal(r[k].code,'INVALID_UPLOAD');assert.equal(r[k].result.dispatch,'not_sent');}
  assert.equal(r.stale.code,'STALE');assert.equal(r.replaced.code,'TARGET_CHANGED');assert.equal(r.replaced.result.dispatch,'sent');
  assert.deepEqual(r.events,['plain:input','plain:change','hidden:input','hidden:change','plain:input']);
  assert.ok(!JSON.stringify(r.after).includes('fakepath'));assert.ok(!JSON.stringify(r.after).includes('YWJj'));
  const boxless=await page.evaluate(async()=>{
   const host=document.createElement('file-uploader');host.style.display='contents';
   host.innerHTML='<button role="menuitem" aria-haspopup="dialog" aria-label="Upload documents"><span aria-hidden="true">attach_file</span><span>Upload documents</span></button><input id="boxless-file" style="display:none" type="file" accept=".json">';
   const outer=document.createElement('upload-menu');outer.innerHTML='<input hidden type="file" accept="image/*"><input hidden type="file" accept=".json">';outer.append(host);document.body.append(outer);
   let clicks=0;host.querySelector('button').onclick=()=>clicks++;
   const send=m=>new Promise(resolve=>listener(m,{id:'test',url:'chrome-extension://test/background.js'},resolve));
   const s=(await send({type:'agent:observe'})).value,target=s.page.elements.find(e=>e.type==='file'&&e.label==='Upload documents');
   if(!target)return {found:false};
   const result=await send({type:'agent:execute',url:s.url,documentId:s.documentId,snapshotId:s.snapshotId,plan:{action:'upload_file',id:target.id,value:['file_json'],reply:'Upload selected attachment'},uploadFiles:[{id:'file_json',name:'data.json',type:'application/json',size:2,lastModified:1,data:btoa('{}')}]});
   const text=await host.querySelector('input').files[0]?.text();
   const excluded=[];
   for(const html of ['<button>One</button><button>Two</button><input hidden type="file">','<button>One</button><input hidden type="file"><input hidden type="file">']){
    host.innerHTML=html;const snap=PageAgentCore.agentSnapshot(document);excluded.push(![...snap.nodes.values()].some(ref=>ref.node?.type==='file'&&host.contains(ref.node)));
   }
   host.innerHTML='<button>Upload documents</button><input hidden type="file">';
   const before=(await send({type:'agent:observe'})).value,id=before.page.elements.find(e=>e.type==='file'&&e.label==='Upload documents').id;
   host.querySelector('button').hidden=true;
   const stale=await send({type:'agent:execute',url:before.url,documentId:before.documentId,snapshotId:before.snapshotId,plan:{action:'upload_file',id,value:['file_json'],reply:'Stale upload'},uploadFiles:[]});
   outer.remove();return {found:true,result,text,clicks,excluded,stale};
  });
  assert.equal(boxless.found,true,'Hidden file input must use the visible button even when its wrapper has no layout box');
  assert.equal(boxless.result.ok,true);assert.equal(boxless.text,'{}');assert.equal(boxless.clicks,0);
  assert.deepEqual(boxless.excluded,[true,true]);assert.equal(boxless.stale.code,'STALE');assert.equal(boxless.stale.result.dispatch,'not_sent');
  const frameResult=await page.evaluate(async()=>{
   const f=document.createElement('iframe');f.srcdoc='<label>Frame upload<input type="file" hidden></label>';document.body.append(f);await new Promise(resolve=>f.onload=resolve);
   const send=m=>new Promise(resolve=>listener(m,{id:'test',url:'chrome-extension://test/background.js'},resolve));
   const s=(await send({type:'agent:observe'})).value,target=s.page.elements.find(e=>e.type==='file'&&e.frame);
   const result=await send({type:'agent:execute',url:s.url,documentId:s.documentId,snapshotId:s.snapshotId,plan:{reply:'Upload frame',action:'upload_file',id:target.id,value:['file_a']},uploadFiles:[{id:'file_a',name:'a.txt',type:'text/plain',size:1,lastModified:1,data:btoa('z')}]});
   return {result,text:await f.contentDocument.querySelector('input').files[0].text()};
  });
  assert.equal(frameResult.result.value.dispatch,'sent');assert.equal(frameResult.text,'z');
  const directory=await page.evaluate(async()=>{
   const n=document.createElement('input');n.type='file';n.setAttribute('aria-label','Directory candidate');document.body.append(n);
   const send=m=>new Promise(resolve=>listener(m,{id:'test',url:'chrome-extension://test/background.js'},resolve));
   const output=[];
   for(const attribute of ['webkitdirectory','directory']){
    n.setAttribute(attribute,'');let s=(await send({type:'agent:observe'})).value;
    output.push({excluded:!s.page.elements.some(e=>e.label==='Directory candidate')});n.removeAttribute(attribute);
    s=(await send({type:'agent:observe'})).value;const id=s.page.elements.find(e=>e.label==='Directory candidate').id;
    n.setAttribute(attribute,'');const result=await send({type:'agent:execute',url:s.url,documentId:s.documentId,snapshotId:s.snapshotId,plan:{action:'upload_file',id,value:['file_directory'],reply:'Refuse directory'},uploadFiles:[{id:'file_directory',name:'a.bin',type:'application/octet-stream',size:1,lastModified:1,data:'YQ=='}]});
    output.push({result,files:n.files.length});n.removeAttribute(attribute);
   }
   return {output,events:events.filter(e=>e===':input'||e===':change')};
  });
  for(let i=0;i<directory.output.length;i+=2){assert.equal(directory.output[i].excluded,true);assert.equal(directory.output[i+1].result.code,'STALE');assert.equal(directory.output[i+1].result.result.dispatch,'not_sent');assert.equal(directory.output[i+1].files,0);}
  assert.deepEqual(directory.events,[]);
  const binary=await page.evaluate(async()=>{
   const expected=new Uint8Array(2*1024*1024);for(let i=0;i<expected.length;i++)expected[i]=(i*37+(i>>>8))&255;
   const parts=[];for(let offset=0;offset<expected.length;offset+=8192)parts.push(String.fromCharCode(...expected.subarray(offset,offset+8192)));
   const data=btoa(parts.join('')),n=document.createElement('input');n.type='file';n.setAttribute('aria-label','Large binary');document.body.append(n);
   const send=m=>new Promise(resolve=>listener(m,{id:'test',url:'chrome-extension://test/background.js'},resolve));
   const s=(await send({type:'agent:observe'})).value;
   const result=await send({type:'agent:execute',url:s.url,documentId:s.documentId,snapshotId:s.snapshotId,plan:{action:'upload_file',id:s.page.elements.find(e=>e.label==='Large binary').id,value:['file_binary'],reply:'Upload binary'},uploadFiles:[{id:'file_binary',name:'binary.bin',type:'application/octet-stream',size:expected.length,lastModified:1,data}]});
   if(!result.ok)return {result};
   const actual=new Uint8Array(await n.files[0].arrayBuffer());
   return {result,length:actual.length,equal:actual.length===expected.length&&actual.every((b,i)=>b===expected[i]),events:events.filter(e=>e===n.id+':input'||e===n.id+':change')};
  });
  assert.equal(binary.result.ok,true,JSON.stringify(binary.result));assert.equal(binary.length,2*1024*1024);assert.equal(binary.equal,true);assert.deepEqual(binary.events,[':input',':change']);
  console.log('Upload Chromium checks passed: native File bytes including exact 2 MiB binary roundtrip, labels/wrappers, accept, payload IDs, replacement, one-shot events, replay and snapshot privacy.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
