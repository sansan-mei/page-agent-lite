const {test}=require('node:test');const assert=require('node:assert/strict');
const H=require('../extension/history-store.js');

test('saved conversations keep display fields and drop tokens, checkpoints, archives and approvals',()=>{
 const view=H.snapshot({taskId:'a',goal:'Goal',status:'completed',origin:'https://a.test',token:'secret-token',pending:{plan:{}},check:{deadline:1},contextArchive:[{id:'h1',results:[{result:'archived body'}]}],scriptRequest:{code:'alert(1)'},members:[{tabId:9}],events:[{time:1,text:'hi'}],results:[{action:'click',result:'ok'}],updatedAt:7});
 for(const field of ['token','pending','check','contextArchive','scriptRequest','members'])assert.equal(view[field],undefined,field);
 assert.equal(view.archived,true);assert.equal(view.events[0].text,'hi');assert.equal(view.results[0].result,'ok');assert.equal(view.updatedAt,7);
});

test('sensitive operation values are hidden everywhere they repeat, short values only in their own fields',()=>{
 const task={taskId:'s',goal:'Use pass hunter22 and pin 12',status:'completed',events:[{time:1,text:'Filled hunter22'}],
  lastOutcome:{evidence:[{actual:'hunter22'}]},
  results:[{action:'fill',label:'Password',sensitive:true,request:{action:'fill',id:'t0',value:'hunter22',reply:'type hunter22'},result:'Matched hunter22',outcome:{status:'success',dispatch:'sent',code:'CONDITIONS_MATCH',observed:{value:'hunter22'},message:'ok'}},
   {action:'fill',label:'PIN',sensitive:true,request:{action:'fill',value:'12'},result:'Matched'},
   {action:'fill',label:'Name',request:{action:'fill',value:'Alice'},result:'Matched'}]};
 const view=H.snapshot(task),text=JSON.stringify(view);
 assert.equal(text.includes('hunter22'),false);
 assert.equal(view.results[0].request.value,H.HIDDEN);assert.equal(view.results[0].outcome.observed,undefined);assert.equal(view.results[0].outcome.code,'CONDITIONS_MATCH');
 assert.equal(view.results[1].request.value,H.HIDDEN);assert.match(view.goal,/pin 12/);
 assert.equal(view.results[2].request.value,'Alice');
 assert.equal(task.results[0].request.value,'hunter22','the live task is not modified');
});

test('oversized conversations keep the newest records and mark the copy truncated',()=>{
 const results=Array.from({length:200},(_,i)=>({action:'observe',result:'r'+i+'x'.repeat(500)}));
 const view=H.snapshot({taskId:'big',goal:'Long goal',status:'ended',results,events:[{time:1,text:'e'}]},20000);
 assert.ok(JSON.stringify(view).length<=20000);assert.equal(view.truncated,true);assert.equal(view.goal,'Long goal');
 assert.equal(view.results.at(-1).result.slice(0,4),'r199');
});

test('history store reports a clear error when IndexedDB is unavailable',async()=>{
 const store=H.createHistoryStore({factory:null});
 await assert.rejects(store.save({taskId:'a'}),/不支持/);await assert.rejects(store.list(),/不支持/);
});


test('model conversation reads paginate, redact and refuse foreign or mixed origins',async()=>{
 const origin='https://a.test';
 const rows=Array.from({length:6},(_,i)=>({taskId:'old'+i,goal:'Goal '+i,origin,origins:[origin],conversationSummary:'Summary '+i}));
 rows.push({taskId:'foreign',origin:'https://b.test',origins:['https://b.test']},{taskId:'mixed',origin,origins:[origin,'https://b.test']});
 const view={...rows[0],allowedOrigins:[origin],conversationSummary:'Filled hunter22',results:[{action:'fill',sensitive:true,request:{value:'hunter22'},result:'hunter22'},{action:'done',result:'x'.repeat(6000)}]};
 const store={async list(){return rows;},async get(id){return id==='old0'?view:rows.find(r=>r.taskId===id);}};
 const list=await H.modelRead(store,origin,{action:'conversation_list'},'current');assert.equal(list.items.length,5);assert.equal(list.nextOffset,5);assert.equal(list.items[0].summary,'Summary 0');
 const tail=await H.modelRead(store,origin,{action:'conversation_list',value:5},'current');assert.equal(tail.items.length,1);assert.equal(tail.nextOffset,null);
 for(const id of ['foreign','mixed','missing'])assert.ok((await H.modelRead(store,origin,{action:'conversation_read',id},'current')).error);
 const read=await H.modelRead(store,origin,{action:'conversation_read',id:'old0'},'current');assert.equal(read.text.length,4000);assert.equal(read.nextOffset,4000);assert.ok(!read.text.includes('hunter22'));
 const next=await H.modelRead(store,origin,{action:'conversation_read',id:'old0',value:read.nextOffset},'current');assert.equal(next.nextOffset,null);
 assert.ok((await H.modelRead(store,origin,{action:'conversation_read',id:'old0'},'old0')).error);
 assert.equal(H.snapshot(view).conversationSummary,'Filled '+H.HIDDEN);
});


test('history tool shares native and JSON validation',()=>{
 const C=require('../extension/core.js'),P=require('../extension/prompts.js'),snap={nodes:new Map()};
 const plan={action:'conversation_history',op:'read',id:'old-id',value:0,reply:'Read'};
 assert.equal(C.agentModelPlan(JSON.stringify(plan),snap).action,'conversation_read');
 const tool=P.agentTools().find(t=>t.function.name==='conversation_history');assert.ok(tool);assert.deepEqual(tool.function.parameters.required,['reply','op']);
 for(const changes of [{op:'delete'},{value:-1},{id:'../bad'}])assert.throws(()=>C.agentModelPlan(JSON.stringify({...plan,...changes}),snap));
});


test('ended summary uses only redacted text and rejects invalid or cancelled replies',async()=>{
 const task={taskId:'t',status:'ended',goal:'Read',files:[{id:'f',data:'FILE_BYTES'}],results:[{action:'fill',sensitive:true,request:{value:'hunter22'},result:'hunter22'}]};
 let input;const generate=async text=>{input=text;return {text:'{"conversationSummary":"Stopped with work remaining"}'};};
 assert.equal(await H.generateConversationSummary(task,generate),'Stopped with work remaining');assert.ok(!input.includes('hunter22'));assert.ok(!input.includes('FILE_BYTES'));
 for(const text of ['{}','{"conversationSummary":""}',JSON.stringify({conversationSummary:'x'.repeat(2001)}),'not json'])await assert.rejects(()=>H.generateConversationSummary(task,async()=>({text})));
 await assert.rejects(()=>H.generateConversationSummary({...task,status:'running'},generate));
 const controller=new AbortController();controller.abort();await assert.rejects(()=>H.generateConversationSummary(task,generate,controller.signal));
});
