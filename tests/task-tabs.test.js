const {test}=require('node:test');const assert=require('node:assert/strict');
const {createTaskStore}=require('../extension/task-store.js');const {createRuntime}=require('../extension/runtime.js');const C=require('../extension/core.js');

function area(hooks={}){
 const data={};
 return {data,session:{async get(k){return structuredClone(k===null?data:{[k]:data[k]});},async set(v){if(hooks.set)hooks.set(v,data);Object.assign(data,structuredClone(v));},async remove(k){delete data[k];}}};
}
// Real store + runtime; tabs are a mutable fake browser. Every observation/action records its tabId.
function fixture(options={}){
 const {data,session}=area(options.hooks);const store=createTaskStore({storage:{session}});let seq=0,nextTab=50;
 const tabs={1:{id:1,url:'https://a.test/1',title:'A one',windowId:1},2:{id:2,url:'https://b.test/x',title:'B page',windowId:1},4:{id:4,url:'https://a.test/4',title:'A four',windowId:1},...options.tabs};
 const observed=[],executed=[],opened=[],closed=[],inputs=[],scheduled=[];
 const plans=[...(options.plans||[])];
 const tools={
  async tab(id){if(!tabs[id])throw Object.assign(new Error('目标标签页已关闭'),{code:'TAB_CLOSED'});return {...tabs[id],status:'complete'};},
  async listTabs(){return Object.values(tabs);},async existingTabIds(){return Object.keys(tabs).map(Number);},
  async hasOriginAccess(origin){return options.access?options.access(origin):true;},
  async observe(id){observed.push(id);return {url:tabs[id].url,documentId:'d'+id,snapshotId:'s'+id,page:{text:'Page '+id+(options.secret&&tabs[id].url.startsWith('https://a.test')?' '+options.secret:''),elements:[{id:'t0',tag:'button',label:'Go '+id}]}};},
  async execute(id,p){executed.push([id,p.plan.action]);return {version:2,status:'success',dispatch:'sent',scope:'ui',code:'CONDITIONS_MATCH',recovery:'none'};},
  async openTab(url,{openerTabId}){opened.push([url,openerTabId]);if(options.openFails)throw new Error('lost');const id=nextTab++;tabs[id]={id,url,title:'New',windowId:1};return {id};},
  async closeTab(id){closed.push(id);delete tabs[id];},
  async clearPointer(){}
 };
 const deps={store,tools,summarize:async()=>({text:'{}'}),schedule:(id,delay)=>scheduled.push(id),cancelSchedule:async()=>{},uuid:()=>'u'+(++seq),preferences:async()=>({maxSteps:50,contextTokens:32768}),
  model:async(text,signal)=>{inputs.push(text);const next=plans.shift();if(typeof next==='function')return next(signal);return {text:JSON.stringify(next||{reply:'完成',action:'done'})};},...options.deps};
 return {data,store,tools,tabs,observed,executed,opened,closed,inputs,scheduled,plans,deps,runtime:createRuntime(deps)};
}
const joinTab=async(f,host,tabId)=>{const t=await f.store.get(host);return f.runtime.changeMembers(host,{taskId:t.taskId,expectedMembersRevision:t.membersRevision,action:'join',memberTabId:tabId});};

test('tab tools are static registry entries with strict tabRef/URL validation',()=>{
 for(const name of ['tab_switch','tab_open','tab_close'])assert.ok(C.agentTool(name),name);
 assert.equal(C.agentTool('tab_open').route,'browser');assert.equal(C.agentTool('tab_switch').target,'none');
 const snap={nodes:new Map()};
 assert.equal(C.agentPlan('{"reply":"r","action":"tab_switch","id":"tab2"}',snap).id,'tab2');
 for(const raw of ['{"reply":"r","action":"tab_switch","id":"7"}','{"reply":"r","action":"tab_switch"}','{"reply":"r","action":"tab_close","id":"tab1","value":"x"}','{"reply":"r","action":"tab_open","value":"javascript:alert(1)"}','{"reply":"r","action":"tab_open","value":"https://u:p@c.test/"}','{"reply":"r","action":"tab_open","value":"https://c.test/","id":"tab1"}'])
  assert.throws(()=>C.agentPlan(raw,snap),raw);
 assert.equal(C.agentPlan('{"reply":"r","action":"tab_open","value":"https://c.test/p"}',snap).value,'https://c.test/p');
});

test('tab_switch moves execution to a joined member: token and scopeRevision rotate, budget is kept, later work targets the new tab',async()=>{
 const f=fixture({plans:[{reply:'Switch',action:'tab_switch',id:'tab1'},{reply:'Click',action:'click',id:'t0'}]});
 await f.runtime.start(1,'Work');await joinTab(f,1,4);const before=await f.store.get(1);
 await f.runtime.tick(1);
 assert.equal(await f.store.get(1),null);const task=await f.store.get(4);
 assert.equal(task.taskId,before.taskId);assert.equal(task.tabId,4);assert.equal(task.activeTabId,4);assert.equal(task.initialTabId,1);
 assert.notEqual(task.token,before.token);assert.ok(task.scopeRevision>before.scopeRevision);assert.equal(task.steps,1);assert.equal(task.status,'running');
 assert.equal(task.results.at(-1).outcome.code,'TAB_SWITCHED');assert.deepEqual(await f.store.owner(1),{taskId:task.taskId,taskTabId:4,role:'member'});
 assert.deepEqual(f.data.taskRegistry.tabOwners[4],undefined);assert.ok(f.scheduled.includes(4),'moved task is rescheduled on its new tab');
 assert.match(f.inputs[0],/"tabs":\[\{"tabRef":"tab0","kind":"initial","active":true/);
 await f.runtime.tick(4);
 assert.deepEqual(f.observed,[1,4]);assert.deepEqual(f.executed,[[4,'click']]);
 assert.match(f.inputs[1],/"tabRef":"tab1","kind":"user_joined","active":true/);
 assert.equal((await f.runtime.members(4,task.taskId)).members.find(m=>m.active).tabRef,'tab1');
});

test('non-member, active and closed tabRefs are rejected without changing the binding',async()=>{
 const f=fixture({plans:[{reply:'s',action:'tab_switch',id:'tab9'},{reply:'s',action:'tab_switch',id:'tab0'},{reply:'s',action:'tab_switch',id:'tab1'}]});
 await f.runtime.start(1,'Work');await joinTab(f,1,4);const before=await f.store.get(1);
 await f.runtime.tick(1);let task=await f.store.get(1);assert.equal(task.results.at(-1).outcome.code,'TAB_NOT_MEMBER');assert.equal(task.results.at(-1).outcome.dispatch,'not_sent');
 await f.runtime.tick(1);task=await f.store.get(1);assert.equal(task.results.at(-1).outcome.code,'TAB_ALREADY_ACTIVE');
 delete f.tabs[4];await f.runtime.tick(1);task=await f.store.get(1);assert.equal(task.results.at(-1).outcome.code,'TAB_CLOSED');
 assert.equal(task.scopeRevision,before.scopeRevision);assert.equal(task.status,'running');assert.equal(f.data.taskRegistry.bindings[1].taskId,before.taskId);
 // A tab that is not in the directory (tab 2 here) is never reachable, even if the model guesses its id.
 assert.equal(f.observed.includes(2),false);
});

test('a stale reply from before a switch is discarded and never executes on either tab',async()=>{
 let resolve;const f=fixture({plans:[()=>new Promise(r=>resolve=r)]});
 await f.runtime.start(1,'Work');await joinTab(f,1,4);
 const old=f.runtime.tick(1);while(!resolve)await new Promise(r=>setImmediate(r));
 // A restarted worker (fresh runtime on the same store) switches the task meanwhile.
 f.plans.push({reply:'Switch',action:'tab_switch',id:'tab1'});
 const second=createRuntime(f.deps);await second.tick(1);assert.equal((await f.store.get(4)).tabId,4);
 resolve({text:JSON.stringify({reply:'Late',action:'click',id:'t0'})});await old;
 assert.deepEqual(f.executed,[]);const task=await f.store.get(4);assert.equal(task.results.filter(r=>r.action==='click').length,0);assert.equal(task.status,'running');
});

test('closing the active member while others remain pauses on another member and records the unknown action without replay',async()=>{
 const f=fixture({plans:[{reply:'Switch',action:'tab_switch',id:'tab1'}]});
 await f.runtime.start(1,'Work');await joinTab(f,1,4);await f.runtime.tick(1);
 let task=await f.store.get(4);
 task.phase='executing';task.check={kind:'action',operationId:'op',dispatch:'unknown',expected:[{kind:'element_absent',id:'t0'}],deadline:Date.now()+5000,action:'click',request:{action:'click',id:'t0'},url:'https://a.test/4',documentId:'d4',key:'k'};await f.store.set(4,task);
 delete f.tabs[4];await f.runtime.memberClosed(4);
 task=await f.store.get(1);assert.equal(task.tabId,1);assert.equal(task.status,'paused');assert.equal(task.reason,'active_tab_closed');
 assert.equal(task.check,null);assert.equal(task.pending,null);assert.deepEqual(task.members.map(m=>m.tabRef),['tab0']);
 assert.equal(task.results.at(-1).outcome.code,'TAB_CLOSED');assert.equal(task.results.at(-1).outcome.status,'unknown');assert.equal(task.uncertainClicks.at(-1).key,'k');
 assert.deepEqual(f.data.taskRegistry.tabOwners,{});assert.equal(f.data.taskRegistry.bindings[4],undefined);
 await f.runtime.resume(1);await f.runtime.tick(1);assert.deepEqual(f.executed,[]);
 // Closing the last member keeps the existing ended/member_closed behaviour.
 delete f.tabs[1];await f.runtime.memberClosed(1);assert.equal(await f.store.get(1),null);
 const archived=f.data[Object.keys(f.data).find(k=>k.startsWith('conversation:1:'))];assert.equal(archived.reason,'member_closed');
});

test('switching to another origin reuses origin isolation: old site content stays out, missing permission pauses before reading',async()=>{
 const secret='SECRET-A-MARKER';
 const f=fixture({secret,plans:[{reply:'Note',action:'observe'},{reply:'Switch',action:'tab_switch',id:'tab1'},{reply:'Look',action:'done'}]});
 await f.runtime.start(1,'Work');await joinTab(f,1,2);await f.runtime.tick(1);await f.runtime.tick(1);
 let task=await f.store.get(2);assert.equal(task.origin,'https://a.test');
 await f.runtime.tick(2);task=await f.store.get(2);
 assert.equal(task.origin,'https://b.test');assert.deepEqual(task.allowedOrigins,['https://a.test','https://b.test']);
 await f.runtime.tick(2);assert.equal(f.inputs.length,3);assert.equal(f.inputs[2].includes(secret),false);assert.equal(f.inputs[2].includes('Page 1'),false);
 assert.ok(Object.keys(f.data).some(k=>k.startsWith('conversation-origin:2:')&&k.endsWith(encodeURIComponent('https://a.test'))));

 const denied=fixture({access:origin=>origin!=='https://b.test',plans:[{reply:'Switch',action:'tab_switch',id:'tab1'}]});
 await denied.runtime.start(1,'Work');await joinTab(denied,1,2);await denied.runtime.tick(1);await denied.runtime.tick(2);
 const paused=await denied.store.get(2);assert.equal(paused.reason,'permission_denied');assert.equal(paused.origin,'https://a.test');assert.equal(denied.observed.includes(2),false);
});

test('tab_open creates exactly one background tab, registers the browser-returned id as task_created and switches to it',async()=>{
 const f=fixture({plans:[{reply:'Open',action:'tab_open',value:'https://c.test/page'},{reply:'Back',action:'tab_switch',id:'tab0'},{reply:'Close',action:'tab_close',id:'tab1'}]});
 await f.runtime.start(1,'Work');await f.runtime.tick(1);
 assert.deepEqual(f.opened,[['https://c.test/page',1]]);
 let task=await f.store.get(50);assert.equal(task.tabId,50);assert.deepEqual(task.members.map(m=>[m.tabId,m.tabRef,m.kind]),[[1,'tab0','initial'],[50,'tab1','task_created']]);
 assert.equal(task.results.at(-1).outcome.code,'TAB_OPENED');assert.equal(task.phase,'observe');assert.equal(task.pending,null);
 await f.runtime.tick(50);task=await f.store.get(50);assert.equal(task.origin,'https://c.test');assert.equal(f.observed.includes(50),false,'origin switch happens before the new tab is read');
 await f.runtime.tick(50);assert.ok(f.observed.includes(50));task=await f.store.get(1);assert.equal(task.tabId,1);
 await f.runtime.tick(1);assert.equal((await f.store.get(1)).origin,'https://a.test','returning to tab0 switches origin back before any model call');
 await f.runtime.tick(1);assert.deepEqual(f.closed,[50]);task=await f.store.get(1);
 assert.equal(task.results.at(-1).outcome.code,'TAB_CLOSED_BY_TASK');assert.deepEqual(task.members.map(m=>m.tabRef),['tab0']);assert.deepEqual(f.data.taskRegistry.tabOwners,{});assert.equal(f.opened.length,1);
});

test('tab_open without host permission pauses before creating; a lost receipt or worker restart pauses and never reopens',async()=>{
 const denied=fixture({access:origin=>origin==='https://a.test',plans:[{reply:'Open',action:'tab_open',value:'https://c.test/'}]});
 await denied.runtime.start(1,'Work');await denied.runtime.tick(1);let task=await denied.store.get(1);
 assert.equal(task.reason,'browser_target');assert.equal(task.browserTarget,'https://c.test/');assert.deepEqual(denied.opened,[]);

 const lost=fixture({openFails:true,plans:[{reply:'Open',action:'tab_open',value:'https://c.test/'}]});
 await lost.runtime.start(1,'Work');await lost.runtime.tick(1);task=await lost.store.get(1);
 assert.equal(task.status,'paused');assert.equal(task.reason,'uncertain');assert.equal(task.results.at(-1).outcome.code,'TAB_OPEN_UNKNOWN');assert.equal(task.members.length,1);assert.equal(lost.opened.length,1);

 const restart=fixture({plans:[{reply:'Open',action:'tab_open',value:'https://c.test/'}]});
 await restart.runtime.start(1,'Work');task=await restart.store.get(1);
 task.phase='executing';task.pending={plan:{action:'tab_open',value:'https://c.test/'},operationId:'op',label:'tab_open'};await restart.store.set(1,task);
 await createRuntime(restart.deps).tick(1);task=await restart.store.get(1);
 assert.equal(task.reason,'uncertain');assert.deepEqual(restart.opened,[]);assert.equal(task.members.length,1);
});

test('tab_close only closes non-active task_created members; user tabs and the executing tab are refused',async()=>{
 const f=fixture({plans:[{reply:'Close',action:'tab_close',id:'tab1'},{reply:'Close',action:'tab_close',id:'tab0'}]});
 await f.runtime.start(1,'Work');await joinTab(f,1,4);
 await f.runtime.tick(1);let task=await f.store.get(1);assert.equal(task.results.at(-1).outcome.code,'TAB_NOT_CLOSABLE');
 await f.runtime.tick(1);task=await f.store.get(1);assert.equal(task.results.at(-1).outcome.code,'TAB_NOT_CLOSABLE');
 assert.deepEqual(f.closed,[]);assert.equal(task.members.length,2);
 // A task-created tab the user navigated to an unrelated site is kept.
 const g=fixture({plans:[{reply:'Open',action:'tab_open',value:'https://a.test/new'},{reply:'Close active',action:'tab_close',id:'tab1'},{reply:'Back',action:'tab_switch',id:'tab0'},{reply:'Close',action:'tab_close',id:'tab1'}]});
 await g.runtime.start(1,'Work');await g.runtime.tick(1);await g.runtime.tick(50);
 task=await g.store.get(50);assert.equal(task.results.at(-1).outcome.code,'TAB_ACTIVE');
 await g.runtime.tick(50);assert.equal((await g.store.get(1)).tabId,1);
 g.tabs[50].url='https://elsewhere.test/';await g.runtime.tick(1);task=await g.store.get(1);
 assert.equal(task.results.at(-1).outcome.code,'TAB_NOT_CLOSABLE');assert.deepEqual(g.closed,[]);assert.equal(task.members.length,2);
});

test('member-tab side panel: supplements reach the running task; after it ends the tab is released for a new task',async()=>{
 const f=fixture({plans:[{reply:'Switch',action:'tab_switch',id:'tab1'}]});
 await f.runtime.start(1,'Work');await joinTab(f,1,4);await f.runtime.tick(1);
 assert.equal(await f.runtime.resolve(1),4);assert.equal(await f.runtime.resolve(2),2);
 const supplemented=await f.runtime.submit(1,'More detail');assert.equal(supplemented.tabId,4);assert.equal(supplemented.instructions.at(-1).text,'More detail');
 await f.runtime.tick(4);assert.equal((await f.runtime.get(4)).status,'completed');
 const continued=await f.runtime.submit(1,'Follow up');assert.equal(continued.taskId,supplemented.taskId);assert.equal(continued.tabId,4);assert.equal(continued.steps,0);
 await f.runtime.tick(4);assert.ok(JSON.parse(f.inputs.at(-1)).results.some(r=>r.action==='done'));
 await f.runtime.finish(4);
 const fresh=await f.runtime.submit(1,'New job');assert.equal(fresh.tabId,1);assert.notEqual(fresh.taskId,supplemented.taskId);
 assert.equal((await f.store.get(4)).members.some(m=>m.tabId===1),false);assert.equal((await f.store.get(1)).goal,'New job');
});

test('an interrupted tab switch reconciles to exactly one binding and pauses',async()=>{
 for(const stage of ['root','commit']){
  let fail=false;
  const f=fixture({hooks:{set(v){if(!fail)return;if(stage==='root'&&Object.keys(v).some(k=>k.startsWith('taskRoot:'))||stage==='commit'&&v.taskRegistry&&!v.taskRegistry.pending)throw Error('interrupted');}}});
  await f.runtime.start(1,'Work');await joinTab(f,1,4);const before=await f.store.get(1);fail=true;
  await assert.rejects(()=>f.store.switchTab(1,{taskId:before.taskId,expectedRevision:before.scopeRevision,expectedToken:before.token,toTabId:4,token:'next',updatedAt:5}),/interrupted/);fail=false;
  await assert.rejects(()=>f.store.get(1),e=>e.code==='TASK_SCOPE_INCONSISTENT');
  await f.store.migrate();
  const bound=Object.entries(f.data.taskRegistry.bindings).filter(([,b])=>b.taskId===before.taskId).map(([id])=>Number(id));
  assert.deepEqual(bound,[stage==='root'?1:4],stage);const task=await f.store.get(bound[0]);
  assert.equal(task.status,'paused');assert.equal(task.reason,'scope_reconciled');assert.equal(f.data.taskRegistry.pending,undefined);
  const other=bound[0]===1?4:1;assert.equal(f.data.taskRegistry.tabOwners[other].taskId,before.taskId,stage);assert.equal(f.data.taskRegistry.tabOwners[bound[0]],undefined,stage);
 }
});

test('other open tabs are listed by title and origin only; reading one waits for a side-panel grant',async()=>{
 const f=fixture({tabs:{3:{id:3,url:'chrome://settings',title:'Settings',windowId:1}},plans:[{reply:'Need the other tab',action:'tab_switch',id:'open1'},{reply:'Read',action:'done'}]});
 await f.runtime.start(1,'Compare both tabs');
 await f.runtime.tick(1);
 const input=JSON.parse(f.inputs[0]);
 assert.deepEqual(input.otherTabs,[{tabRef:'open1',origin:'https://b.test',title:'B page'},{tabRef:'open2',origin:'https://a.test',title:'A four'}]);
 assert.equal(input.tabs,undefined);assert.equal(f.inputs[0].includes('b.test/x'),false,'urls and tab ids stay out of the model input');
 let task=await f.store.get(1);
 assert.equal(task.status,'paused');assert.equal(task.reason,'tab_access');assert.equal(task.tabRequest.origin,'https://b.test');assert.equal(task.tabRequest.title,'B page');
 assert.deepEqual(f.observed,[1]);assert.equal(f.data.taskRegistry.tabOwners[2],undefined,'nothing joins before the grant');
 await assert.rejects(()=>f.runtime.resume(1),/是否允许读取/);
 await assert.rejects(()=>f.runtime.tabAccess(1,{taskId:task.taskId,requestId:'stale',allow:true}),/已过期/);
 const moved=await f.runtime.tabAccess(1,{taskId:task.taskId,requestId:task.tabRequest.id,allow:true});
 assert.equal(moved.tabId,2);assert.equal(moved.status,'running');assert.equal(moved.tabRequest,null);
 assert.equal(moved.members.find(m=>m.tabId===2).kind,'user_joined');assert.equal(moved.results.at(-1).outcome.code,'TAB_SWITCHED');
 assert.ok(f.scheduled.includes(2));
 await f.runtime.tick(2);task=await f.store.get(2);assert.equal(task.origin,'https://b.test');
 await f.runtime.tick(2);assert.equal(f.observed.at(-1),2);assert.equal(f.inputs[1].includes('Page 1'),false,'the old site is not carried into the new origin');
});

test('a denied, changed or claimed tab is never read and the model replans',async()=>{
 const f=fixture({plans:[{reply:'s',action:'tab_switch',id:'open1'},{reply:'s',action:'tab_switch',id:'open1'},{reply:'s',action:'tab_switch',id:'open9'}]});
 await f.runtime.start(1,'Work');await f.runtime.tick(1);
 let task=await f.store.get(1);
 task=await f.runtime.tabAccess(1,{taskId:task.taskId,requestId:task.tabRequest.id,allow:false});
 assert.equal(task.status,'running');assert.equal(task.results.at(-1).outcome.code,'TAB_ACCESS_DENIED');assert.equal(task.results.at(-1).outcome.dispatch,'not_sent');
 await f.runtime.tick(1);task=await f.store.get(1);assert.equal(task.reason,'tab_access');
 f.tabs[2].url='https://b.test/elsewhere';
 task=await f.runtime.tabAccess(1,{taskId:task.taskId,requestId:task.tabRequest.id,allow:true});
 assert.equal(task.tabId,1);assert.equal(task.results.at(-1).outcome.code,'TAB_CHANGED');assert.equal(f.data.taskRegistry.tabOwners[2],undefined);
 await f.runtime.tick(1);task=await f.store.get(1);assert.equal(task.results.at(-1).outcome.code,'TAB_NOT_LISTED');
 assert.deepEqual(f.observed,[1,1,1]);
 // A tab owned by another task is not offered.
 const g=fixture();await g.runtime.start(1,'One');await g.runtime.start(2,'Two');await g.runtime.tick(1);
 assert.deepEqual(JSON.parse(g.inputs[0]).otherTabs.map(t=>t.origin),['https://a.test']);
});

const activeTab=f=>Number(Object.keys(f.data.taskRegistry.bindings)[0]);
test('handoff is accepted only on tab_switch/tab_open as nonempty text up to 2000 characters',()=>{
 const snap={nodes:new Map([['t0',true]])};
 assert.equal(C.agentPlan(JSON.stringify({reply:'r',action:'tab_switch',id:'tab1',handoff:'price=12'}),snap).handoff,'price=12');
 assert.equal(C.agentPlan(JSON.stringify({reply:'r',action:'tab_open',value:'https://c.test/',handoff:'n'}),snap).handoff,'n');
 for(const plan of [{reply:'r',action:'click',id:'t0',handoff:'x'},{reply:'r',action:'tab_switch',id:'tab1',handoff:''},{reply:'r',action:'tab_switch',id:'tab1',handoff:'x'.repeat(2001)},{reply:'r',action:'tab_switch',id:'tab1',handoff:3}])
  assert.throws(()=>C.agentPlan(JSON.stringify(plan),snap),JSON.stringify(plan).slice(0,60));
});

test('a cross-origin switch keeps the move trail and handoff for the model, but not the old page text',async()=>{
 const secret='SECRET-A-MARKER';
 const f=fixture({secret,plans:[{reply:'Read',action:'observe'},{reply:'Switch',action:'tab_switch',id:'tab1',handoff:'A price is 12',progress:'A read: 12'},{reply:'Look',action:'done'}]});
 await f.runtime.start(1,'Copy A price into B');await joinTab(f,1,2);
 await f.runtime.tick(1);await f.runtime.tick(1);await f.runtime.tick(2);await f.runtime.tick(2);
 const task=await f.store.get(2);assert.equal(task.origin,'https://b.test');assert.equal(task.tabHops,1);
 const input=JSON.parse(f.inputs.at(-1));
 assert.equal(input.results.length,0,'old-origin results are still cleared');
 assert.deepEqual(input.tabTrail.map(({action,from,fromOrigin,to})=>({action,from,fromOrigin,to})),[{action:'tab_switch',from:'tab0',fromOrigin:'https://a.test',to:'tab1'}]);
 assert.deepEqual(input.handoffs.map(({from,origin,text})=>({from,origin,text})),[{from:'tab0',origin:'https://a.test',text:'A price is 12'}]);
 assert.equal(input.progress.text,'A read: 12','the progress notebook survives the origin switch');
 assert.equal(f.inputs.at(-1).includes(secret),false);assert.equal(f.inputs.at(-1).includes('Page 1'),false);
});

test('bouncing between tabs without page actions pauses as no_progress; a page action resets the count',async()=>{
 const bounce=()=>({reply:'Switch',action:'tab_switch',id:'tab'}),plans=[];
 const f=fixture({plans});
 await f.runtime.start(1,'Compare');await joinTab(f,1,2);
 const next=async plan=>{const id=activeTab(f);const t=await f.store.get(id);f.plans.push(typeof plan==='function'?{...plan(),id:t.tabId===1?'tab1':'tab0'}:plan);await f.runtime.tick(id);};
 // One click on tab0, then switches only.
 await next({reply:'Click',action:'click',id:'t0'});assert.equal((await f.store.get(1)).tabHops,0);
 for(let i=0;i<6;i++){await next(bounce);await f.runtime.tick(activeTab(f));f.plans.length=0;}
 let task=await f.store.get(activeTab(f));assert.equal(task.tabHops,6);assert.equal(task.status,'running');
 const before=f.observed.length;await next(bounce);
 task=await f.store.get(activeTab(f));assert.equal(task.status,'paused');assert.equal(task.reason,'no_progress');assert.equal(task.tabHops,6);
 assert.equal(f.observed.length,before+1,'the blocked switch did not move or observe another tab');
 // Continuing resets the count.
 await f.runtime.resume(activeTab(f));assert.equal((await f.store.get(activeTab(f))).tabHops,0);
});
test('tab_open waits while the new tab has no committed url instead of failing, then observes it once loaded',async()=>{
 const f=fixture({plans:[{reply:'Open',action:'tab_open',value:'https://c.test/page'}]});
 const {createBrowserTools}=require('../extension/browser-tools.js');
 const real=createBrowserTools({tabs:{async get(id){if(!f.tabs[id])throw Error('No tab');return {...f.tabs[id]};}}});
 f.tools.tab=(id,allowInternal)=>real.tab(id,allowInternal);
 for(const id of [1,2,4])f.tabs[id].status='complete';
 f.tools.openTab=async(url,{openerTabId})=>{f.opened.push([url,openerTabId]);f.tabs[50]={id:50,url:'',pendingUrl:url,status:'loading',windowId:1};return {id:50};};
 await f.runtime.start(1,'Work');await f.runtime.tick(1);
 await f.runtime.tick(50);let task=await f.store.get(50);
 assert.equal(task.status,'waiting_page');assert.notEqual(task.status,'failed');assert.equal(task.origin,'https://a.test');assert.equal(f.observed.includes(50),false);
 f.tabs[50]={id:50,url:'https://c.test/page',status:'complete',windowId:1};
 await f.runtime.tick(50);task=await f.store.get(50);assert.equal(task.origin,'https://c.test');
 await f.runtime.tick(50);assert.ok(f.observed.includes(50));assert.equal(f.opened.length,1,'never reopens the tab');
});

test('tab_close of a member whose url is not committed yet neither drops it from the directory nor reports it closed',async()=>{
 const f=fixture({plans:[{reply:'Open',action:'tab_open',value:'https://a.test/new'},{reply:'Back',action:'tab_switch',id:'tab0'},{reply:'Close',action:'tab_close',id:'tab1'}]});
 const {createBrowserTools}=require('../extension/browser-tools.js');
 const real=createBrowserTools({tabs:{async get(id){if(!f.tabs[id])throw Error('No tab');return {status:'complete',...f.tabs[id]};}}});
 f.tools.tab=(id,allowInternal)=>real.tab(id,allowInternal);
 await f.runtime.start(1,'Work');await f.runtime.tick(1);await f.runtime.tick(50);await f.runtime.tick(50);
 assert.equal((await f.store.get(1)).tabId,1);
 f.tabs[50]={id:50,url:'',pendingUrl:'https://a.test/next',status:'loading',windowId:1};
 await f.runtime.tick(1);const task=await f.store.get(1);
 assert.deepEqual(f.closed,[]);assert.deepEqual(task.members.map(m=>m.tabRef),['tab0','tab1']);assert.notEqual(task.status,'failed');
});

test('internal blank page can open a task tab without DOM access',async()=>{
 const f=fixture({tabs:{1:{id:1,url:'about:blank',title:'Blank',windowId:1}},plans:[{reply:'Open service',action:'tab_open',value:'https://c.test/'}]});
 await f.runtime.start(1,'Open service');await f.runtime.tick(1);
 assert.deepEqual(f.observed,[]);
 assert.deepEqual(f.opened,[['https://c.test/',1]]);
 await f.runtime.tick(50);
 assert.equal((await f.store.get(50)).origin,'https://c.test');
});


test('browser-wide conversation adopts authorized tabs automatically and preserves access across origins',async()=>{
 const f=fixture({plans:[{reply:'Use other page',action:'tab_switch',id:'open1'},{reply:'Continue',action:'observe'}]});
 await f.runtime.submit(1,'Compare pages',{browserWide:true});await f.runtime.tick(1);
 let task=await f.store.get(2);assert.equal(task.status,'running');assert.equal(task.tabRequest,null);
 assert.deepEqual(f.observed,[1]);
 await f.runtime.tick(2);task=await f.store.get(2);
 assert.equal(task.browserWide,true);assert.equal(task.origin,'https://b.test');
 await f.runtime.tick(2);
 assert.equal(f.inputs[1].includes('Page 1'),false);
});
test('browser-wide conversation still asks before reading a tab without host permission',async()=>{
 const f=fixture({access:origin=>origin==='https://a.test',plans:[{reply:'Use other page',action:'tab_switch',id:'open1'}]});
 await f.runtime.submit(1,'Compare pages',{browserWide:true});await f.runtime.tick(1);
 assert.equal((await f.store.get(1)).reason,'tab_access');assert.deepEqual(f.observed,[1]);
});


test('stopping during automatic tab permission check prevents adopting the tab',async()=>{
 let release,entered;const checking=new Promise(resolve=>{entered=resolve;});
 const f=fixture({access:origin=>origin==='https://b.test'?new Promise(resolve=>{release=resolve;entered();}):true,plans:[{reply:'Use other page',action:'tab_switch',id:'open1'}]});
 await f.runtime.submit(1,'Compare pages',{browserWide:true});const ticking=f.runtime.tick(1);await checking;
 await f.runtime.stop(1);release(true);await ticking;
 assert.equal((await f.store.get(1)).status,'stopped');assert.equal(f.data.taskRegistry.tabOwners[2],undefined);assert.deepEqual(f.observed,[1]);
});
