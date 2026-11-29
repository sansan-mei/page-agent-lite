const {test}=require('node:test');
const assert=require('node:assert/strict');
const C=require('../extension/core.js');
const {createBrowserTools}=require('../extension/browser-tools.js');
test('upload plan accepts only one to four unique opaque file IDs',()=>{
 const snap={nodes:new Map([['t0',true]])};
 const plan=value=>C.agentPlan(JSON.stringify({action:'upload_file',id:'t0',value,reply:'Upload'}),snap);
 assert.deepEqual(plan(['file_a']).value,['file_a']);
 for(const value of [[],['/tmp/a'],['file_'],['file_a','file_a'],Array(5).fill('file_a'),[{data:'bytes'}],['file_'+ 'a'.repeat(65)]])assert.throws(()=>plan(value));
 assert.deepEqual(C.agentTool('upload_file'),{route:'content',effect:'page',target:'required',timeout:true,guard:true});
});
test('upload browser route requires approval, task binding and exact payload before forwarding',async()=>{
 const sent=[];
 const tools=createBrowserTools({tabs:{sendMessage:async(id,m)=>{sent.push(m);return {ok:true,value:{status:'unknown',dispatch:'sent',code:'UPLOADED',recovery:'observe'}};}}});
 const pending={operationId:'op',documentId:'doc',snapshotId:'snap',plan:{action:'upload_file',id:'t0',value:['file_a'],reply:'Upload'}};
 const file={id:'file_a',name:'a.txt',type:'text/plain',size:1,lastModified:1,data:'YQ=='};
 for(const [p,policy] of [[pending,{taskId:'task',uploadFiles:[file]}],[{...pending,fileApproved:true},{uploadFiles:[file]}],[{...pending,fileApproved:true},{taskId:'task',uploadFiles:[{...file,id:'file_b'}]}]]){
  assert.equal((await tools.execute(1,p,policy)).dispatch,'not_sent');assert.equal(sent.length,0);
 }
 const approved={...pending,fileApproved:true},policy={taskId:'task',uploadFiles:[file]};
 assert.equal((await tools.execute(1,{...approved,frameRoute:{}},policy)).code,'UPLOAD_FRAME_UNSUPPORTED');assert.equal(sent.length,0);
 await tools.execute(1,approved,policy);assert.equal(sent.length,1);assert.deepEqual(sent[0].uploadFiles,[file]);assert.ok(!JSON.stringify(pending).includes('YQ=='));
});

test('empty observe queries refresh controls while preserving other scope options',()=>{
 const {parseHTML}=require('linkedom');
 const {document}=parseHTML('<html><body><button>Upload files</button><button>Other</button></body></html>');
 for(const query of ['', '  ']){
  const plan=C.agentPlan(JSON.stringify({action:'observe',reply:'Refresh controls',value:{query,includeText:false}}),{nodes:new Map()});
  assert.deepEqual(plan.value,{includeText:false});
  const snap=C.agentSnapshot(document,plan.value);
  assert.equal(snap.page.elements.length,2);assert.equal(snap.page.text,'');
  assert.equal(C.agentSnapshot(document,{query}).page.elements.length,2);
 }
 for(const query of [false,42,[],{}])assert.throws(()=>C.agentPlan(JSON.stringify({action:'observe',value:{query},reply:'Read'}),{nodes:new Map()}));
});
