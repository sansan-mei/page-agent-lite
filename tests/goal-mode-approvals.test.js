// Goal mode runs run_script and chrome.debugger actions without the side-panel approval card; normal mode still asks.
const {test}=require('node:test');const assert=require('node:assert/strict');
const {createRuntime}=require('../extension/runtime.js');
const T=require('../extension/tool-protocol.js');

function fixture(plans,{realInput=true,scripts=true}={}){
  const data=new Map(),executed=[],shots=[];let seq=0;
  const store={async get(id){return structuredClone(data.get(id)||null);},async set(id,t){data.set(id,structuredClone(t));},async remove(id){data.delete(id);},async list(){return [...data.values()].map(t=>structuredClone(t));}};
  const images={mode:async()=>'supported',async claim(){return [];},async recognize(){return '';},async saveShot(){return 'shot_'+String(++seq).padStart(8,'0');},async dropShots(){},async present(ids){return ids;},async remove(){},async prune(){}};
  const tools={async tab(id){return {id,url:'https://a.test/',status:'complete'};},
    async observe(){return {url:'https://a.test/',documentId:'d1',snapshotId:'s'+(++seq),page:{text:'page',elements:[{id:'t0',key:'k0',label:'Go',tag:'button'}]}};},
    async screenshot(...args){shots.push(args);return {data:'SlBFRw==',masked:0,width:800,height:600};},
    async execute(id,p,policy){executed.push({action:p.plan.action,inputApproval:policy.inputApproval});
      if(p.plan.action==='run_script')return T.result({status:'success',dispatch:'sent',scope:'dispatch',code:'SCRIPT_RESULT',recovery:'observe',observed:{result:'1',truncated:false,world:'USER_SCRIPT'},message:'脚本已执行'});
      return T.result({status:'success',dispatch:'sent',scope:'ui',code:'TARGET_VISUAL_CHANGED',recovery:'observe',message:'外观已变化'});},
    async realInputEnabled(){return realInput;},async releaseInput(){return true;}};
  const runtime=createRuntime({store,tools,images,schedule:()=>{},cancelSchedule:async()=>{},uuid:()=>'id'+(++seq),preferences:async()=>({maxSteps:50}),
    scriptAccess:async()=>({permission:scripts,api:scripts,available:scripts}),
    model:async()=>({text:JSON.stringify(plans.shift()||{reply:'ok',action:'done'})})});
  return {runtime,store,executed,shots,get:()=>store.get(1)};
}
const SCRIPT={reply:'Count',action:'run_script',value:{code:'return 1;',world:'USER_SCRIPT'}};
const SHOT={reply:'Look',action:'view_image',id:'viewport'};
const TRUSTED={reply:'Press',action:'click',id:'t0',trusted:true};
const CLICK={reply:'Press',action:'click',id:'t0'};

test('normal mode: scripts, screenshots and trusted clicks still pause for side-panel approval',async()=>{
  for(const [plan,reason,request] of [[SCRIPT,'script_approval','scriptRequest'],[SHOT,'real_input_approval','inputRequest'],[TRUSTED,'real_input_approval','inputRequest']]){
    const f=fixture([plan]);
    await f.runtime.submit(1,'Work');await f.runtime.tick(1);
    const t=await f.get();
    assert.equal(t.status,'paused');assert.equal(t.reason,reason);assert.ok(t[request]?.pending,plan.action+' waits for the card');
    assert.equal(f.executed.length,0);assert.equal(f.shots.length,0);
  }
});

test('goal mode: scripts, screenshots and trusted clicks run without a card and are logged',async()=>{
  const f=fixture([SCRIPT,SHOT,TRUSTED,CLICK]);
  await f.runtime.submit(1,'Work',{goalMode:true});
  for(let i=0;i<4;i++)await f.runtime.tick(1);
  const t=await f.get();
  assert.equal(t.status,'running');assert.equal(t.scriptRequest||null,null);assert.equal(t.inputRequest||null,null);
  assert.deepEqual(f.executed,[{action:'run_script',inputApproval:'task'},{action:'click',inputApproval:'action'},{action:'click',inputApproval:'task'}],'plain clicks may fall back to real input');
  assert.equal(f.shots.length,1);
  assert.equal(t.scriptApproval||null,null,'no task grant is created');assert.equal(t.inputApproval||null,null);
  const events=t.events.map(e=>e.text).join('\n');
  assert.match(events,/目标模式：脚本自动执行一次/);assert.match(events,/目标模式：截图\/真实输入直接执行/);
  assert.ok(t.results.some(r=>r.request?.value?.code==='return 1;'),'the script code stays in the conversation');
});

test('turning goal mode off mid-task brings the approval card back',async()=>{
  const f=fixture([SCRIPT,SCRIPT]);
  const task=await f.runtime.submit(1,'Work',{goalMode:true});await f.runtime.tick(1);
  assert.equal(f.executed.length,1);
  await f.runtime.setGoalMode(1,task.taskId,false);await f.runtime.tick(1);
  const t=await f.get();
  assert.equal(t.status,'paused');assert.equal(t.reason,'script_approval');assert.equal(f.executed.length,1);
});

test('goal mode does not bypass the real input switch',async()=>{
  const f=fixture([SHOT,TRUSTED],{realInput:false});
  await f.runtime.submit(1,'Work',{goalMode:true});await f.runtime.tick(1);
  assert.equal((await f.get()).results.at(-1).outcome.code,'REAL_INPUT_DISABLED');assert.equal(f.shots.length,0);
});
