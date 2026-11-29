const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createRuntime}=require('../extension/runtime.js');
const {createTaskStore}=require('../extension/task-store.js');

const META={id:'file_a',name:'report.txt',type:'text/plain',size:24,lastModified:1};
const SECRET='PRIVATE_UPLOAD_BYTES_ONLY';
const upload=(value=['file_a'])=>({reply:'Attach the report',action:'upload_file',id:'t0',value});
function fixture(plans=[upload()],extra={}){
  const page={url:'https://a.test/upload',documentId:'d1'},session={},reads=[],executed=[],models=[],claims=[],releases=[],writes=[];
  let seq=0,owner=null,raw={...META,data:SECRET};
  const area={async get(k){return structuredClone(k===null?session:{[k]:session[k]});},async set(v){writes.push(structuredClone(v));Object.assign(session,structuredClone(v));},async remove(k){for(const id of [].concat(k))delete session[id];}};
  const store=createTaskStore({storage:{session:area}});
  const files={async claim(ids,taskId){claims.push({ids,taskId});if(ids.some(id=>id!==META.id)||owner&&owner!==taskId)throw new Error('File not available');owner=taskId;return ids.map(()=>({...META}));},
    async release(ids,taskId){releases.push({ids,taskId});if(ids.includes(META.id)&&owner===taskId)owner=null;},
    async read(id,taskId){reads.push({id,taskId,phase:(await store.get(1)).phase});return id===META.id&&owner===taskId?raw:null;},
    async removeFile(id,taskId){if(id===META.id&&owner===taskId)raw=null;},async remove(){raw=null;},async prune(){}};
  const tools={async tab(id){return {id,url:page.url,status:'complete'};},async listTabs(){return [{id:1,url:page.url}];},async hasOriginAccess(){return true;},
    async observe(){return {url:page.url,documentId:page.documentId,snapshotId:'s'+(++seq),readyState:'complete',page:{text:'Upload a document',elements:[{id:'t0',key:'upload',label:'Report',tag:'input',type:'file',upload:true,...page.target}],regions:[]}};},
    async execute(tabId,pending,policy){
      // The tool validates document identity, as browser-tools does before touching the DOM.
      if(pending.documentId!==page.documentId)throw Object.assign(new Error('Document changed'),{code:'STALE',beforeDispatch:true});
      assert.equal((await store.get(tabId)).phase,'executing');
      executed.push({pending:structuredClone(pending),policy});
      return {version:2,operationId:pending.operationId,documentId:pending.documentId,status:'success',dispatch:'sent',scope:'ui',code:'FILES_UPLOADED',evidence:[],recovery:'none',message:'Files attached'};
    },async clearPointer(){}};
  const make=(deps={})=>createRuntime({store,tools,files,schedule(){},cancelSchedule:async()=>{},uuid:()=>'u'+(++seq),preferences:async()=>({maxSteps:50,contextTokens:32768}),
    model:async text=>{models.push(text);return {text:JSON.stringify(plans.shift()||{reply:'Done',action:'done'})};},...extra,...deps});
  return {page,store,files,reads,executed,models,claims,releases,writes,make,runtime:make(),expire(){raw=null;}};
}
async function paused(f){await f.runtime.submit(1,'Upload the selected report',{files:['file_a']});await f.runtime.tick(1);const t=await f.runtime.get(1);assert.equal(t.reason,'file_approval');return t;}
const decision=(t,allow=true,scope='once')=>({taskId:t.taskId,requestId:t.fileRequest.id,allow,scope});
const last=t=>t.results.at(-1).outcome;
test('task upload grant covers later files in the same session, but revocation pauses future uploads',async()=>{
 const f=fixture([upload(),upload(['file_b']),upload(['file_b'])]),t=await paused(f);
 await f.runtime.fileApproval(1,decision(t,true,'task'));await f.runtime.tick(1);
 assert.equal(f.executed.length,1);assert.equal((await f.runtime.get(1)).fileApproval.scope,'task');
 const meta={...META,id:'file_b',name:'later.txt'},read=f.files.read;
 f.files.claim=async ids=>ids.map(()=>meta);
 f.files.read=async(id,taskId)=>id==='file_b'?{...meta,data:SECRET}:read(id,taskId);
 await f.runtime.submit(1,'Upload the new file too',{files:['file_b']});await f.runtime.tick(1);
 assert.equal(f.executed.length,2);assert.deepEqual(f.executed[1].pending.plan.value,['file_b']);
 assert.equal((await f.runtime.get(1)).fileRequest,null);
 await f.runtime.revokeFileApproval(1,{taskId:t.taskId});
 const revoked=await f.runtime.get(1);assert.equal(revoked.fileApproval,null);assert.equal(revoked.status,'paused');
 await f.runtime.resume(1);await f.runtime.tick(1);
 assert.equal((await f.runtime.get(1)).reason,'file_approval');assert.equal(f.executed.length,2);
});

test('task upload grant never carries across sites or tabs, and finish removes it',async()=>{
 for(const change of ['origin','tab','finish']){
  const f=fixture([upload(),upload()]),t=await paused(f);
  await f.runtime.fileApproval(1,decision(t,true,'task'));await f.runtime.tick(1);
  if(change==='finish'){await f.runtime.finish(1);assert.equal((await f.runtime.get(1)).fileApproval,null);continue;}
  if(change==='origin'){f.page.url='https://b.test/upload';f.page.documentId='d2';}
  else{const current=await f.store.get(1);current.fileApproval.tabId=2;await f.store.set(1,current);}
  await f.runtime.tick(1);if(change==='origin')await f.runtime.tick(1);
  assert.equal((await f.runtime.get(1)).reason,'file_approval');assert.equal(f.executed.length,1);
 }
});

test('revoking a task upload grant invalidates approved actions and late file reads',async()=>{
 for(const loading of [false,true]){
  const f=fixture(),t=await paused(f);await f.runtime.fileApproval(1,decision(t,true,'task'));
  let ticking,release;
  if(loading){const read=f.files.read;let entered;const started=new Promise(r=>entered=r),blocked=new Promise(r=>release=r);f.files.read=async(...args)=>{const file=await read(...args);entered();await blocked;return file;};ticking=f.runtime.tick(1);await started;}
  await f.runtime.revokeFileApproval(1,{taskId:t.taskId});if(release)release();if(ticking)await ticking;
  await f.runtime.tick(1);assert.equal(f.executed.length,0);assert.equal((await f.runtime.get(1)).fileApproval,null);
 }
});
function privateOnly(f,t){for(const value of [t,f.writes,f.models])assert.ok(!JSON.stringify(value).includes(SECRET),'raw bytes must stay out of task storage and model context');}

test('submit claims metadata; upload waits without reading bytes or dispatching until a single approval',async()=>{
  const f=fixture([upload(),upload()]),t=await paused(f);
  assert.deepEqual(f.claims,[{ids:['file_a'],taskId:t.taskId}]);assert.deepEqual(t.files,[META]);
  assert.equal(t.status,'paused');assert.equal(t.pending,null);assert.equal(t.fileRequest.origin,'https://a.test');
  assert.equal(t.fileRequest.url,f.page.url);assert.equal(t.fileRequest.documentId,'d1');assert.deepEqual(t.fileRequest.files,[META]);
  assert.notEqual(t.fileRequest.pending.fileApproved,true);assert.deepEqual(t.fileRequest.pending.plan.value,['file_a']);
  await f.runtime.tick(1);assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
  await assert.rejects(()=>f.runtime.resume(1));
  const approved=await f.runtime.fileApproval(1,decision(t));assert.equal(approved.phase,'approved');assert.equal(approved.pending.fileApproved,true);
  assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);privateOnly(f,approved);
  await f.runtime.tick(1);assert.equal(f.executed.length,1);assert.deepEqual(f.reads,[{id:'file_a',taskId:t.taskId,phase:'executing'}]);
  assert.equal(f.executed[0].policy.uploadFiles[0].data,SECRET);assert.ok(!JSON.stringify(f.executed[0].pending).includes(SECRET));
  await f.runtime.tick(1);assert.equal((await f.runtime.get(1)).reason,'file_approval');assert.equal(f.executed.length,1);privateOnly(f,await f.runtime.get(1));
});

test('deny reports not_sent and no bytes are read; malformed and stale decisions fail closed',async()=>{
  const f=fixture(),t=await paused(f);
  for(const patch of [{scope:'always'},{taskId:'other'},{requestId:'other'},{allow:'yes'}])await assert.rejects(()=>f.runtime.fileApproval(1,{...decision(t),...patch}));
  assert.equal((await f.runtime.get(1)).fileRequest.id,t.fileRequest.id);
  await f.runtime.fileApproval(1,decision(t,false));const denied=await f.runtime.get(1);
  assert.equal(last(denied).code,'FILE_UPLOAD_DENIED');assert.equal(last(denied).dispatch,'not_sent');
  await assert.rejects(()=>f.runtime.fileApproval(1,decision(t)));await f.runtime.tick(1);
  assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);privateOnly(f,await f.runtime.get(1));
});

test('stop, takeover, navigation and supplemental instructions revoke pending and approved uploads',async()=>{
  for(const approved of [false,true])for(const action of ['stop','takeover','navigation','submit']){
    const f=fixture(),t=await paused(f);if(approved)await f.runtime.fileApproval(1,decision(t));
    const before=await f.runtime.get(1);
    if(action==='navigation')await f.runtime.navigationChanged(1,'https://a.test/next');
    else if(action==='submit')await f.runtime.submit(1,'Do not upload');else await f.runtime[action](1);
    const after=await f.runtime.get(1);assert.notEqual(after.token,before.token);assert.equal(after.fileRequest,null);
    assert.equal(last(after).code,'FILE_UPLOAD_DISCARDED');await assert.rejects(()=>f.runtime.fileApproval(1,decision(t)));
    await f.runtime.tick(1);assert.equal(f.reads.length,0,action);assert.equal(f.executed.length,0,action);
  }
});

test('changed URL before decision or dispatch and changed document at dispatch never upload',async()=>{
  for(const when of ['decision','dispatch','document']){
    const f=fixture(),t=await paused(f);
    if(when!=='decision')await f.runtime.fileApproval(1,decision(t));
    if(when==='document')f.page.documentId='d2';else f.page.url='https://a.test/next';
    if(when==='decision')await f.runtime.fileApproval(1,decision(t));else await f.runtime.tick(1);
    assert.equal(f.executed.length,0);assert.equal(last(await f.runtime.get(1)).code,'STALE');
  }
});

test('foreign file IDs and missing bytes cannot dispatch',async()=>{
  const f=fixture([upload(['file_other'])]);await f.runtime.submit(1,'Upload',{files:['file_a']});await f.runtime.tick(1);
  assert.equal((await f.runtime.get(1)).fileRequest,undefined);assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
  assert.equal(last(await f.runtime.get(1)).code,'FILE_UNAVAILABLE');
  const g=fixture(),t=await paused(g);g.expire();await g.runtime.fileApproval(1,decision(t));await g.runtime.tick(1);
  assert.equal(last(await g.runtime.get(1)).code,'FILE_UNAVAILABLE');assert.equal(g.executed.length,0);
  await assert.rejects(()=>fixture().runtime.submit(1,'Upload',{files:['file_other']}));
});

test('removing a file pauses, rotates the token, deletes bytes and invalidates pending or approved permission',async()=>{
  for(const approved of [false,true]){
    const f=fixture(),t=await paused(f);if(approved)await f.runtime.fileApproval(1,decision(t));const before=await f.runtime.get(1);
    await assert.rejects(()=>f.runtime.removeFile(1,{taskId:'other',id:'file_a'}));
    const after=await f.runtime.removeFile(1,{taskId:t.taskId,id:'file_a'});
    assert.notEqual(after.token,before.token);assert.equal(after.status,'paused');assert.equal(after.reason,'files_changed');
    assert.deepEqual(after.files,[]);assert.equal(after.fileRequest,null);assert.equal(after.pending,null);
    await assert.rejects(()=>f.runtime.fileApproval(1,decision(t)));await f.runtime.tick(1);assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
    assert.equal(await f.files.read('file_a',t.taskId),null);
  }
});

test('worker recovery keeps a waiting approval inert and never replays an executing upload',async()=>{
  const f=fixture();let t=await paused(f);const recovered=f.make();await recovered.recover();await recovered.tick(1);
  assert.equal((await recovered.get(1)).reason,'file_approval');assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
  await recovered.fileApproval(1,decision(t));t=await f.store.get(1);t.phase='executing';await f.store.set(1,t);
  const interrupted=f.make();await interrupted.recover();await interrupted.tick(1);await interrupted.tick(1);
  const after=await interrupted.get(1);assert.equal(after.status,'paused');assert.equal(after.reason,'uncertain');
  assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
});

test('cross-origin switch preserves selected file metadata and requires approval for the new destination',async()=>{
  const f=fixture([upload(),upload()]),t=await paused(f);await f.runtime.fileApproval(1,decision(t));await f.runtime.tick(1);
  f.page.url='https://b.test/upload';f.page.documentId='d2';await f.runtime.tick(1);await f.runtime.tick(1);
  const next=await f.runtime.get(1);assert.equal(next.origin,'https://b.test');assert.deepEqual(next.files,[META]);
  assert.equal(next.reason,'file_approval');assert.equal(next.fileRequest.origin,'https://b.test');assert.equal(next.fileRequest.url,f.page.url);
  assert.equal(f.reads.length,1);assert.equal(f.executed.length,1);privateOnly(f,next);
  await f.runtime.fileApproval(1,decision(next));await f.runtime.tick(1);assert.equal(f.executed.length,2);
});


test('stop or file removal while bytes are loading prevents a late read from dispatching',async()=>{
  for(const action of ['stop','remove']){
    const f=fixture(),t=await paused(f);await f.runtime.fileApproval(1,decision(t));
    const read=f.files.read;let release,entered;
    const started=new Promise(r=>entered=r),blocked=new Promise(r=>release=r);
    f.files.read=async(...args)=>{const raw=await read(...args);entered();await blocked;return raw;};
    const ticking=f.runtime.tick(1);await started;
    try{
      if(action==='stop')await f.runtime.stop(1);else await f.runtime.removeFile(1,{taskId:t.taskId,id:'file_a'});
    }finally{release();}
    await ticking;assert.equal(f.executed.length,0);privateOnly(f,await f.runtime.get(1));
  }
});

test('expired image rejects mixed submission before claiming files; file-only retry can upload',async()=>{
  for(const existing of [false,true]){
    let imageClaims=0;
    const f=fixture([upload()],{images:{async mode(){return 'supported';},async claim(){imageClaims++;throw new Error('Image expired');},async prune(){}}});
    if(existing)await f.runtime.submit(1,'Prepare an upload');
    const before=await f.store.get(1);
    await assert.rejects(()=>f.runtime.submit(1,'Upload both',{attachments:['image_expired'],files:['file_a']}),/Image expired/);
    assert.equal(imageClaims,1);assert.equal(f.claims.length,0);assert.equal(f.releases.length,0);
    assert.deepEqual(await f.store.get(1),before);
    const retry=await f.runtime.submit(1,'Upload file only',{files:['file_a']});
    assert.deepEqual(retry.files,[META]);assert.equal(f.claims.length,1);
    await f.runtime.tick(1);const waiting=await f.runtime.get(1);assert.equal(waiting.reason,'file_approval');
    await f.runtime.fileApproval(1,decision(waiting));await f.runtime.tick(1);
    assert.equal(f.executed.length,1);assert.equal(f.executed[0].policy.uploadFiles[0].data,SECRET);
  }
});

test('failed task publication releases unpublished file claims back to drafts so retry succeeds',async()=>{
  for(const existing of [false,true]){
    const f=fixture();if(existing)await f.runtime.submit(1,'Prepare an upload');
    const before=await f.store.get(1),set=f.store.set.bind(f.store);let fail=true;
    f.store.set=async(...args)=>{if(fail){fail=false;throw new Error('Publication failed');}return set(...args);};
    await assert.rejects(()=>f.runtime.submit(1,'Upload',{files:['file_a']}),/Publication failed/);
    assert.deepEqual(await f.store.get(1),before);assert.equal(f.claims.length,1);
    assert.deepEqual(f.releases,[{ids:['file_a'],taskId:f.claims[0].taskId}]);
    assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
    const retry=await f.runtime.submit(1,'Retry upload',{files:['file_a']});
    assert.equal(f.claims.length,2);assert.deepEqual(retry.files,[META]);
    if(!existing)assert.notEqual(retry.taskId,f.claims[0].taskId,'new task can reclaim the returned draft');
    await f.runtime.tick(1);const waiting=await f.runtime.get(1);await f.runtime.fileApproval(1,decision(waiting));await f.runtime.tick(1);
    assert.equal(f.executed.length,1);assert.equal(f.executed[0].policy.uploadFiles[0].data,SECRET);
  }
});

test('publication that persisted before throwing does not release a referenced file',async()=>{
  const f=fixture(),set=f.store.set.bind(f.store);let fail=true;
  f.store.set=async(...args)=>{await set(...args);if(fail){fail=false;throw new Error('Acknowledgment lost');}};
  await assert.rejects(()=>f.runtime.submit(1,'Upload',{files:['file_a']}),/Acknowledgment lost/);
  const persisted=await f.store.get(1);assert.deepEqual(persisted.files,[META]);assert.equal(f.releases.length,0);
  await f.runtime.tick(1);const waiting=await f.runtime.get(1);await f.runtime.fileApproval(1,decision(waiting));await f.runtime.tick(1);
  assert.equal(f.executed.length,1);
});

test('file already attached to the active task cannot be claimed again or disturb its pending approval',async()=>{
  const f=fixture(),t=await paused(f);
  await assert.rejects(()=>f.runtime.submit(1,'Attach again',{files:['file_a']}),/重复/);
  assert.equal(f.claims.length,1);assert.equal(f.releases.length,0);assert.deepEqual(await f.runtime.get(1),t);
  await f.runtime.fileApproval(1,decision(t));await f.runtime.tick(1);assert.equal(f.executed.length,1);
});

test('revoking a file from an ended task cannot resurrect the task or its upload approval',async()=>{
  const f=fixture(),t=await paused(f);await f.runtime.finish(1);
  const ended=await f.runtime.get(1);assert.equal(ended.status,'ended');assert.deepEqual(ended.files,[META]);
  await assert.rejects(()=>f.runtime.removeFile(1,{taskId:t.taskId,id:'file_a'}));
  assert.deepEqual(await f.runtime.get(1),ended);
  await assert.rejects(()=>f.runtime.fileApproval(1,decision(t)));await f.runtime.tick(1);
  assert.equal((await f.runtime.get(1)).status,'ended');assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
});

test('PDF model input is task-bound across origins and removed refs never reach later turns',async()=>{
 const seen=[],f=fixture([], {model:async(text,signal,caps)=>{seen.push({input:JSON.parse(text),caps});return {text:JSON.stringify({action:'pause',reply:'Read PDF',pauseReason:'user'})};}});
 const claim=f.files.claim;f.files.claim=async(...args)=>(await claim(...args)).map(m=>({...m,modelInput:'pdf'}));
 await f.runtime.submit(1,'Read my PDF',{files:['file_a']});await f.runtime.tick(1);let task=await f.runtime.get(1);
 assert.deepEqual(seen[0].caps.files,['file_a']);assert.equal(seen[0].caps.taskId,task.taskId);assert.equal(seen[0].input.files[0].modelInput,'pdf');assert.equal(f.executed.length,0);assert.equal(f.reads.length,0,'runtime passes refs; backend owns model bytes');
 f.page.url='https://b.test/form';await f.runtime.resume(1);await f.runtime.tick(1);task=await f.runtime.get(1);assert.equal(seen.at(-1).input.taskScope.activeOrigin,'https://b.test');assert.deepEqual(seen.at(-1).caps.files,['file_a']);
 await f.runtime.removeFile(1,{taskId:task.taskId,id:'file_a'});await f.runtime.resume(1);await f.runtime.tick(1);assert.equal(seen.at(-1).caps.files,undefined);assert.equal(seen.at(-1).input.files,undefined);
});

test('upload button is rejected before approval and bytes; a fresh file target can then be approved',async()=>{
 const f=fixture([upload(),upload()]);f.page.target={tag:'button',type:'button'};
 await f.runtime.submit(1,'Upload the report',{files:['file_a']});await f.runtime.tick(1);
 const rejected=await f.runtime.get(1);
 assert.equal(last(rejected).code,'INVALID_PLAN');assert.equal(rejected.status,'running');
 assert.ok(!rejected.fileRequest);assert.equal(f.reads.length,0);assert.equal(f.executed.length,0);
 f.page.target={};await f.runtime.tick(1);const t=await f.runtime.get(1);
 assert.equal(t.reason,'file_approval');await f.runtime.fileApproval(1,decision(t));await f.runtime.tick(1);
 assert.equal(f.executed.length,1);assert.equal(f.reads.length,1);
});
