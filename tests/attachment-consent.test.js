const {test}=require('node:test');const assert=require('node:assert/strict');
const {createRuntime}=require('../extension/runtime.js'),{createTaskStore}=require('../extension/task-store.js'),U=require('../extension/upload-files.js');
function fixture(){
 const values={},models=[];let seq=0,modelId='one',holdRead=null;
 const area={async get(k){return structuredClone(k===null?values:{[k]:values[k]});},async set(v){Object.assign(values,structuredClone(v));},async remove(k){for(const key of [].concat(k))delete values[key];}};
 const store=createTaskStore({storage:{session:area}}),files=U.createStore({storage:{session:area}}),url={value:'https://a.test/form'};
 const target=async()=>({identity:modelId,endpoint:'https://api.test/v1',model:'test-'+modelId});
 const tools={async tab(id){return {id,url:url.value,status:'complete'};},async hasOriginAccess(){return true;},async observe(){return {url:url.value,documentId:'doc',snapshotId:'s'+(++seq),readyState:'complete',page:{text:'Form',elements:[],regions:[]}};},async clearPointer(){}};
 const read=files.claim.bind(files);files.claim=async(...args)=>{if(holdRead)await holdRead;return read(...args);};
 const make=()=>createRuntime({store,tools,files,fileModelTarget:target,identity:async()=>modelId,preferences:async()=>({maxSteps:100,contextTokens:32768}),uuid:()=>'id'+(++seq),schedule(){},cancelSchedule:async()=>{},model:async(text,signal,caps)=>{models.push({text,caps});return {text:JSON.stringify({action:'pause',reply:'Read',pauseReason:'user'})};}});
 const runtime=make();return {store,files,runtime,models,url,make,setModel:v=>modelId=v,hold:p=>holdRead=p,async add(id='file_a'){const text='{"private":"PRIVATE_BODY"}',f={id,name:id+'.json',type:'application/json',size:Buffer.byteLength(text),lastModified:0,data:Buffer.from(text).toString('base64')};await files.putDraft(f);return f;}};
}
async function ask(f){const file=await f.add();await f.runtime.submit(1,'Read this file',{files:[file.id]});await f.runtime.tick(1);const t=await f.runtime.get(1);assert.equal(t.reason,'attachment_approval');assert.equal(f.models.length,0);return t;}
const decision=(t,allow=true,scope='task')=>({taskId:t.taskId,requestId:t.attachmentRequest.id,allow,scope});
test('content waits before any model request; deny uses metadata and does not repeat automatically',async()=>{
 const f=fixture(),t=await ask(f);await assert.rejects(f.runtime.resume(1));await assert.rejects(f.runtime.attachmentApproval(1,{...decision(t),requestId:'old'}));
 await f.runtime.attachmentApproval(1,decision(t,false,'once'));await f.runtime.tick(1);assert.equal(f.models.length,1);assert.equal(f.models[0].caps.files,undefined);assert.ok(!f.models[0].text.includes('PRIVATE_BODY'));await f.runtime.resume(1);await f.runtime.tick(1);assert.equal(f.models.length,2);assert.equal((await f.runtime.get(1)).attachmentRequest,null);
});
test('once permits one turn, task permits later turns, and revocation makes the next request ask again',async()=>{
 const f=fixture();let t=await ask(f);await f.runtime.attachmentApproval(1,decision(t,true,'once'));await f.runtime.tick(1);assert.deepEqual(f.models[0].caps.files,['file_a']);assert.equal(f.models[0].caps.fileConsentIdentity,'one');assert.equal((await f.runtime.get(1)).attachmentApproval,null);
 await f.runtime.resume(1);await f.runtime.tick(1);t=await f.runtime.get(1);assert.equal(t.reason,'attachment_approval');await f.runtime.attachmentApproval(1,decision(t));await f.runtime.tick(1);await f.runtime.resume(1);await f.runtime.tick(1);assert.equal(f.models.length,3);
 await f.runtime.revokeAttachmentApproval(1,{taskId:t.taskId});await f.runtime.resume(1);await f.runtime.tick(1);assert.equal((await f.runtime.get(1)).reason,'attachment_approval');assert.equal(f.models.length,3);
});
test('changed model or added files needs new consent; stale decisions cannot approve a new target',async()=>{
 const f=fixture();let t=await ask(f);f.setModel('two');await assert.rejects(f.runtime.attachmentApproval(1,decision(t)),/变化/);await f.runtime.stop(1);await f.runtime.resume(1);await f.runtime.tick(1);t=await f.runtime.get(1);await f.runtime.attachmentApproval(1,decision(t));await f.runtime.tick(1);assert.equal(f.models[0].caps.fileConsentIdentity,'two');
 await f.add('file_b');await f.runtime.submit(1,'Also read this',{files:['file_b']});await f.runtime.tick(1);t=await f.runtime.get(1);assert.equal(t.attachmentRequest.files.length,2);assert.equal(f.models.length,1);
});
test('stop/takeover invalidate pending decisions; worker recovery expires a once grant',async()=>{
 for(const method of ['stop','takeover']){const f=fixture(),t=await ask(f);await f.runtime[method](1);await assert.rejects(f.runtime.attachmentApproval(1,decision(t)));assert.equal(f.models.length,0);}
 const f=fixture(),t=await ask(f);await f.runtime.attachmentApproval(1,decision(t,true,'once'));await f.make().recover();await f.make().tick(1);assert.equal(f.models.length,0);assert.equal((await f.runtime.get(1)).reason,'attachment_expired');
});
test('stop while files are being prepared drops the late load before any model request',async()=>{
 const f=fixture(),t=await ask(f);await f.runtime.attachmentApproval(1,decision(t));let resolve;f.hold(new Promise(r=>resolve=r));const pending=f.runtime.tick(1);await new Promise(r=>setImmediate(r));await f.runtime.stop(1);resolve();await pending;assert.equal(f.models.length,0);assert.equal((await f.runtime.get(1)).status,'stopped');
});

test('navigation discards a pending attachment decision before it can transmit',async()=>{
 const f=fixture(),t=await ask(f);await f.runtime.navigationChanged(1,'https://a.test/next');assert.equal((await f.runtime.get(1)).attachmentRequest,null);await assert.rejects(f.runtime.attachmentApproval(1,decision(t)));assert.equal(f.models.length,0);
});
test('task consent follows user attachments across sites without granting another model',async()=>{
 const f=fixture(),t=await ask(f);await f.runtime.attachmentApproval(1,decision(t));await f.runtime.tick(1);f.url.value='https://b.test/form';await f.runtime.resume(1);await f.runtime.tick(1);assert.equal(f.models.length,2);assert.equal((await f.runtime.get(1)).attachmentApproval.scope,'task');f.setModel('other');await f.runtime.resume(1);await f.runtime.tick(1);assert.equal((await f.runtime.get(1)).reason,'attachment_approval');assert.equal(f.models.length,2);
});
