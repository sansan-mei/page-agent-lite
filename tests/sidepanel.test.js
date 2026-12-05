const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const {parseHTML}=require('linkedom');const {runUi}=require('./i18n-helper.js');
const flush=()=>new Promise(r=>setImmediate(r));
async function fixture(granted,hook=()=>undefined,management=false,contains=async()=>false,extraGlobals={},activeTab={id:9,url:'https://example.test/task',title:'Homework'},panelSession=undefined){
 const {document,window}=parseHTML(fs.readFileSync(management?'extension/options.html':'extension/sidepanel.html','utf8'));
 const calls=[];let updated,added,removed,storageChanged,activated;const chrome={tabs:{async query(){return [activeTab];},onRemoved:{addListener(){}},onActivated:{addListener(fn){activated=fn;}},onUpdated:{addListener(fn){updated=fn;}}},permissions:{contains,onAdded:{addListener(fn){added=fn;}},onRemoved:{addListener(fn){removed=fn;}},request(p){calls.push(['permission',p]);return Promise.resolve(granted);}},runtime:{async sendMessage(m){calls.push(['message',m]);const result=hook(m);if(result!==undefined)return await result;return {ok:true,value:m.type==='task:get'?null:{connected:true}};},async openOptionsPage(){}},storage:{session:panelSession,onChanged:{addListener(fn){storageChanged=fn;}}}};
 runUi(management?'extension/management.js':'extension/sidepanel.js',{chrome,document,window,URL,Date,...extraGlobals});await flush();
 return {document,window,calls,updated,added,removed,storageChanged,async activate(tab){activeTab=tab;activated();await flush();}};
}
test('live timeline keeps archived site logs after an origin switch',async()=>{
 const task={taskId:'cross',goal:'Compare',status:'running',phase:'thinking',steps:57,prefs:{maxSteps:200},results:[],events:[{time:2,text:'new site'}],displayLog:{results:[{time:1,action:'observe',result:'old page',outcome:{status:'success'}}],events:[{time:1,text:'old site reply'},{time:2,text:'new site'}]}};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined);
 assert.match(f.document.getElementById('timeline').textContent,/old site reply/);
 assert.match(f.document.getElementById('timeline').textContent,/new site/);
 assert.equal(f.document.querySelectorAll('#timeline .tool-call').length,1);
 assert.match(f.document.getElementById('progress').textContent,/57/);
});

test('sidepanel requests only current origin directly from gesture, then connects',async()=>{
 const f=await fixture(true);assert.equal(f.document.getElementById('grant').disabled,false);
 assert.match(f.document.getElementById('target').textContent,/Homework/);
 f.calls.length=0;f.document.getElementById('grant').dispatchEvent(new f.window.Event('click'));
 assert.equal(f.calls[0][0],'permission');assert.equal(f.calls[0][1].origins[0],'https://example.test/*');
 await flush();assert.equal(f.calls[1][1].type,'task:connect');assert.equal(f.calls[1][1].tabId,9);
 assert.match(f.document.getElementById('status').textContent,/已授权并连接/);
});

test('successful send clears submitted text but preserves new edits and failed drafts',async()=>{
 let resolve;const f=await fixture(true,m=>m.type==='task:submit'?new Promise(r=>resolve=r):undefined);
 const input=f.document.getElementById('instruction'),form=f.document.getElementById('chat');
 const task={goal:'任务',status:'running',steps:0,prefs:{maxSteps:50},events:[]};
 input.value='第一条';form.dispatchEvent(new f.window.Event('submit'));resolve({ok:true,value:task});await flush();
 assert.equal(input.value,'');assert.match(f.document.getElementById('start').title,/继续当前任务/);
 input.value='第二条';form.dispatchEvent(new f.window.Event('submit'));input.value='正在写第三条';resolve({ok:true,value:task});await flush();assert.equal(input.value,'正在写第三条');
 form.dispatchEvent(new f.window.Event('submit'));resolve({ok:false,error:'连接失败'});await flush();assert.equal(input.value,'正在写第三条');
});
test('composer uses the configured input character limit and follows later changes',async()=>{
 let limit=6000;const f=await fixture(true,m=>m.type==='agentPreferences'?{ok:true,value:{maxSteps:50,inputChars:limit}}:undefined);await flush();
 const input=f.document.getElementById('instruction');assert.equal(input.getAttribute('maxlength'),'6000');
 limit=300;f.storageChanged({agentPreferences:{newValue:{inputChars:300}}},'local');await flush();assert.equal(input.getAttribute('maxlength'),'300');
 const fallback=await fixture(true,m=>m.type==='agentPreferences'?{ok:false,error:'x'}:undefined);await flush();
 assert.equal(fallback.document.getElementById('instruction').getAttribute('maxlength'),'2000');
});
test('denied website grant never injects or starts a task',async()=>{
 const f=await fixture(false);f.calls.length=0;
 f.document.getElementById('grant').dispatchEvent(new f.window.Event('click'));await flush();
 assert.equal(f.calls.length,1);assert.match(f.document.getElementById('status').textContent,/取消/);
});

test('all-site button requests HTTP and HTTPS optional hosts explicitly before connecting',async()=>{
 const f=await fixture(true,()=>undefined,true);f.calls.length=0;
 f.document.getElementById('grant-all').dispatchEvent(new f.window.Event('click'));
 assert.deepEqual(Array.from(f.calls[0][1].origins),['http://*/*','https://*/*']);
 await flush();assert.match(f.document.getElementById('grant-all-status').textContent,/所有普通网站已授权/);
});


test('sidepanel shows task summary as text without interpreting page HTML',async()=>{
 const task={goal:'任务',status:'running',steps:15,prefs:{maxSteps:50},events:[],contextSummary:{through:7,updatedAt:Date.now(),content:{completed:['<img src=x onerror=alert(1)>'],remaining:['待核对'],facts:[],failed:[],uncertain:['不能重复提交']}}};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined);
 assert.equal(f.document.getElementById('context-panel').hidden,false);assert.match(f.document.getElementById('context-meta').textContent,/7/);assert.match(f.document.getElementById('context-summary').textContent,/不能重复提交/);assert.equal(f.document.getElementById('context-summary').querySelector('img'),null);
});


test('durable note viewer escapes HTML, sends origin and revision, and retains edited drafts',async()=>{
 let current={origin:'https://example.test',version:2,notes:[{id:'workflow',text:'<img src=x onerror=alert(1)>',source:'user'}]},mutation;
 const f=await fixture(true,m=>{
  if(m.type==='task:site-memory')return {ok:true,value:current};
  if(m.type==='task:site-memory-change'){mutation=m;current={...current,version:3,notes:[{id:m.id,text:m.text}]};return {ok:true,value:current};}
 },true);
 await flush();assert.match(f.document.getElementById('site-memories').textContent,/workflow/);assert.equal(f.document.getElementById('site-memories').querySelector('img'),null);
 const id=f.document.getElementById('site-memory-id'),text=f.document.getElementById('site-memory-text');id.value='workflow';text.value='corrected';
 f.document.getElementById('site-memory-form').dispatchEvent(new f.window.Event('submit'));text.value='new draft';await flush();
 assert.equal(mutation.origin,'https://example.test');assert.equal(mutation.expectedVersion,2);assert.equal(text.value,'new draft');
});

test('task result cards escape page data and keep expandable outcome details',async()=>{
 const task={goal:'检查',status:'paused',phase:'observe',steps:3,prefs:{maxSteps:50},events:[],results:[{action:'click',label:'<img src=x>',result:'等待结果',outcome:{status:'unknown',code:'RECEIPT_LOST',evidence:[{actual:'<script>bad</script>'}]}}]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined);
 const results=f.document.getElementById('results');assert.match(results.textContent,/RECEIPT_LOST/);assert.match(results.textContent,/<script>bad/);assert.equal(results.querySelector('img,script'),null);assert.ok(results.querySelector('details pre'));
 assert.equal(f.document.getElementById('site-memory-panel'),null);assert.notEqual(f.document.getElementById('grant-all'),null);
});


test('chat shows chronological text messages and keeps operational details collapsed',async()=>{
 const task={taskId:'chat',goal:'<img src=x> original',status:'running',phase:'thinking',steps:4,prefs:{maxSteps:50},events:[{time:1,text:'你：<img src=x> original'},{time:2,text:'任务已开始'},{time:3,text:'First reply'},{time:4,text:'你（补充指令）：New requirement'},{time:5,text:'Second reply'}]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined),d=f.document;
 assert.equal(d.getElementById('run-details').hasAttribute('open'),false);
 assert.equal(d.getElementById('empty-state').hidden,true);
 assert.deepEqual([...d.querySelectorAll('#timeline .message p')].map(p=>p.textContent),['First reply','New requirement','Second reply']);
 assert.equal(d.getElementById('goal').querySelector('img'),null);
 assert.equal(d.getElementById('stop').hidden,false);assert.equal(d.getElementById('resume').hidden,true);
 assert.match(d.getElementById('progress').textContent,/正在思考/);
});

test('Enter submits while Shift Enter and composing Chinese text do not',async()=>{
 const f=await fixture(true),input=f.document.getElementById('instruction');let submissions=0;
 f.document.getElementById('chat').requestSubmit=()=>submissions++;
 const key=(props={})=>{const e=new f.window.Event('keydown',{cancelable:true});Object.assign(e,{key:'Enter',...props});input.dispatchEvent(e);return e;};
 key({shiftKey:true});key({isComposing:true});key({keyCode:229});assert.equal(submissions,0);
 input.dispatchEvent(new f.window.Event('compositionstart'));key();assert.equal(submissions,0);
 input.dispatchEvent(new f.window.Event('compositionend'));assert.equal(key().defaultPrevented,true);assert.equal(submissions,1);
});

test('paused and completed tasks both keep the conversation open; only ended invites a new task',async()=>{
 const placeholders={};
 for(const status of ['paused','completed','ended']){
  const task={taskId:'one',goal:'Work',status,steps:2,prefs:{maxSteps:50},events:[{time:1,text:'FINAL_ANSWER'}],results:[{action:'done',result:'FINAL_ANSWER'}]};
  const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined),d=f.document;
  placeholders[status]=d.getElementById('instruction').placeholder;
  assert.equal(d.querySelectorAll('.tool-call').length,0);
  assert.equal(d.getElementById('start').disabled,false);
  if(status==='ended')continue;
  assert.equal(d.getElementById('stop').hidden,true);assert.equal(d.getElementById('resume').hidden,false);
  assert.equal(d.getElementById('run-details').hasAttribute('open'),false);
 }
 assert.equal(placeholders.completed,placeholders.paused);assert.notEqual(placeholders.ended,placeholders.completed);
});


test('sidepanel all-site grant requests both schemes from gesture then connects only current tab',async()=>{
 for(const granted of [true,false]){
  const f=await fixture(granted);f.calls.length=0;
  f.document.getElementById('grant-all').dispatchEvent(new f.window.Event('click'));
  assert.equal(f.calls[0][0],'permission');assert.deepEqual(Array.from(f.calls[0][1].origins),['http://*/*','https://*/*']);
  await flush();
  if(granted){assert.equal(f.calls[1][1].type,'task:connect');assert.equal(f.calls[1][1].tabId,9);assert.match(f.document.getElementById('status').textContent,/所有普通网站已授权/);}
  else{assert.equal(f.calls.length,1);assert.match(f.document.getElementById('status').textContent,/取消/);}
 }
});


test('header history is read-only and new dialogue resets the view while retaining ended records',async()=>{
 const task={origin:'https://example.test',taskId:'dialogue',goal:'Current goal',files:[{id:'file_a',name:'all_douyin.json',type:'application/json',size:53447}],notice:'Send the uploaded file',status:'running',steps:2,prefs:{maxSteps:50},events:[{time:1,text:'Recent reply'}]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:finish'?{ok:true,value:{...task,status:'ended'}}:m.type==='task:history'?{ok:true,value:[task]}:m.type==='task:history-get'?{ok:true,value:task}:undefined),d=f.document;
 assert.deepEqual([...d.querySelectorAll('.app-header button')].map(el=>el.id),['use-current','history','finish','settings']);
 assert.equal(d.querySelector('.app-header img'),null);assert.equal(d.getElementById('task-menu'),null);
 assert.equal(d.getElementById('chat').contains(d.getElementById('finish')),false);
 f.calls.length=0;d.getElementById('history').click();
 assert.equal(d.getElementById('history-view').hidden,false);assert.equal(d.getElementById('conversation').hidden,true);
 await flush();d.querySelector('.conversation-item').click();await flush();
 assert.equal(d.getElementById('history-goal').textContent,'Current goal');assert.match(d.getElementById('event-log').textContent,/Recent reply/);
 assert.deepEqual(f.calls.map(c=>c[1].type),['task:history','task:history-get']);f.calls.length=0;
 assert.equal(d.getElementById('conversation-list').hidden,true);assert.equal(d.getElementById('history-back').textContent,'返回列表');
 d.getElementById('history-back').click();assert.equal(d.getElementById('conversation-list').hidden,false);assert.equal(d.getElementById('history-view').hidden,false);assert.equal(d.getElementById('history-messages').hidden,true);
 d.getElementById('history-back').click();assert.equal(d.getElementById('conversation').hidden,false);
 d.getElementById('instruction').value='Old draft';d.getElementById('finish').click();await flush();assert.equal(f.calls[0][1].type,'task:finish');assert.equal(d.getElementById('finish').disabled,true);
 assert.equal(d.getElementById('empty-state').hidden,false);assert.equal(d.getElementById('timeline').hidden,true);assert.equal(d.getElementById('instruction').value,'');
 assert.equal(d.getElementById('task-files').hidden,true);assert.equal(d.getElementById('task-files').children.length,0);
 assert.equal(d.getElementById('important-notice').hidden,true);assert.equal(d.getElementById('important-notice').textContent,'');
 d.getElementById('history').click();await flush();d.querySelector('.conversation-item').click();await flush();assert.equal(d.getElementById('history-goal').textContent,'Current goal');
 assert.equal(d.getElementById('grant-all').disabled,false);
});


test('failed new dialogue retains the task and input draft',async()=>{
 const task={taskId:'old',goal:'Keep task',status:'running',steps:1,prefs:{maxSteps:50},events:[]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:finish'?{ok:false,error:'结束失败'}:undefined),d=f.document;
 d.getElementById('instruction').value='Keep draft';d.getElementById('finish').click();await flush();
 assert.equal(d.getElementById('instruction').value,'Keep draft');assert.equal(d.getElementById('empty-state').hidden,true);assert.match(d.getElementById('status').textContent,/结束失败/);
});


test('conversation tool cards show safe parameters, outcomes and legacy parameter gaps',async()=>{
 const task={taskId:'calls',goal:'Work',status:'running',phase:'executing',steps:2,prefs:{maxSteps:50},events:[{time:1,text:'Prepare'}],results:[{time:2,request:{action:'fill',id:'t0',value:'<img src=x>'},action:'fill',outcome:{status:'unknown',dispatch:'sent',code:'REPLY_LOST'}},{time:3,action:'observe',outcome:{status:'success',code:'PAGE_OBSERVED'}}],pending:{time:4,plan:{action:'click',id:'t1'},label:'Save'}};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined),cards=f.document.querySelectorAll('#timeline .tool-call');
 assert.equal(cards.length,3);assert.match(cards[0].textContent,/请求参数/);assert.match(cards[0].textContent,/REPLY_LOST/);assert.match(cards[0].textContent,/结果未知/);
 assert.equal(cards[0].querySelector('img'),null);assert.equal(cards[0].hasAttribute('open'),false);
 assert.match(cards[1].textContent,/旧记录未保存完整参数/);assert.match(cards[2].textContent,/执行中/);
});

test('timeline keeps a record without a time in its place instead of pinning it to the newest message',async()=>{
 const task={taskId:'order',goal:'Work',status:'running',phase:'thinking',steps:3,prefs:{maxSteps:50},events:[{time:1,text:'你：Work'},{time:2,text:'Clicking'},{time:4,text:'正在尝试其他方法（1/3）'},{time:6,text:'Newest reply'}],
  results:[{time:3,action:'click',request:{action:'click',id:'t0'},outcome:{status:'error',code:'NO_CHANGE'}},{action:'replan',result:'尚未解决：入口未找到'}]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined);
 const order=[...f.document.getElementById('timeline').children].map(el=>el.classList.contains('tool-call')?'tool:'+el.querySelector('summary').textContent.split(' · ')[0].replace('ƒ ',''):el.querySelector('p').textContent);
 assert.deepEqual(order,['Clicking','tool:click','tool:replan','正在尝试其他方法（1/3）','Newest reply']);
});


test('later verification updates one operation card and preserves its original request',async()=>{
 const task={taskId:'verify',goal:'Work',status:'running',steps:2,prefs:{maxSteps:50},events:[],results:[{time:1,action:'click',request:{action:'click',id:'t0'},outcome:{operationId:'op',status:'unknown'}},{time:2,action:'action',outcome:{operationId:'op',status:'success',code:'CONDITIONS_MATCH'}}]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined),cards=f.document.querySelectorAll('#timeline .tool-call');
 assert.equal(cards.length,1);assert.match(cards[0].textContent,/click/);assert.match(cards[0].textContent,/t0/);assert.match(cards[0].textContent,/CONDITIONS_MATCH/);
});

test('history selects one conversation as text, returns to live task and discards a late detail response',async()=>{
 const live={taskId:'live',origin:'https://example.test',goal:'Current work',status:'running',steps:1,prefs:{maxSteps:50},events:[{time:2,text:'Live reply'}],results:[]};
 const old={...live,taskId:'old',goal:'<img src=x> Old work',status:'ended',events:[{time:1,text:'Old reply only'}],results:[]};
 let delayed=false,resolve;
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:live}:m.type==='task:history'?{ok:true,value:[live,old]}:m.type==='task:history-get'?delayed?new Promise(r=>resolve=r):{ok:true,value:old}:undefined),d=f.document;
 d.getElementById('history').click();await flush();
 assert.equal(d.querySelectorAll('.conversation-item').length,2);assert.equal(d.querySelector('#conversation-list img'),null);
 d.querySelector('[data-task-id="old"]').click();await flush();
 assert.match(d.getElementById('history-messages').textContent,/Old reply only/);assert.doesNotMatch(d.getElementById('history-messages').textContent,/Live reply/);
 assert.equal(d.getElementById('composer').hidden,true);assert.equal(d.getElementById('clear').hidden,true);assert.equal(d.getElementById('finish').disabled,false);
 d.getElementById('history-back').click();d.getElementById('history-back').click();assert.equal(d.getElementById('goal').textContent,'Current work');assert.match(d.getElementById('timeline').textContent,/Live reply/);
 delayed=true;d.getElementById('history').click();await flush();d.querySelector('[data-task-id="old"]').click();d.getElementById('history-back').click();resolve({ok:true,value:old});await flush();
 assert.equal(d.getElementById('goal').textContent,'Current work');assert.equal(d.getElementById('history-view').hidden,true);
 assert.equal(f.calls.some(c=>['task:submit','task:resume','task:finish'].includes(c[1].type)),false);
});

test('live task updates keep history rows in place so a click is not lost',async()=>{
 let live={taskId:'live',origin:'https://example.test',goal:'Current work',status:'running',phase:'thinking',steps:1,prefs:{maxSteps:50},events:[],results:[],updatedAt:5};
 const old={taskId:'old',origin:'https://example.test',goal:'Old work',status:'ended',events:[{time:1,text:'Old reply only'}],results:[],updatedAt:1};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:live}:m.type==='task:history'?{ok:true,value:[live,old]}:m.type==='task:history-get'?{ok:true,value:old}:undefined),d=f.document;
 d.getElementById('history').click();await flush();
 const row=d.querySelector('[data-task-id="old"]');
 live={...live,phase:'executing',steps:2};f.storageChanged({'taskRoot:live':{newValue:{taskId:'live'}}},'session');await flush();
 assert.equal(d.querySelector('[data-task-id="old"]'),row);
 row.click();await flush();assert.match(d.getElementById('history-messages').textContent,/Old reply only/);
});

test('decision form renders escaped options and submits multiple choices once',async()=>{
 const task={taskId:'t',goal:'整理',status:'paused',reason:'question',steps:1,prefs:{maxSteps:50},events:[],question:{id:'q',text:'选择内容',options:['<img src=x>','明细','建议']},notice:'即将提交'};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:choose'?{ok:true,value:{...task,status:'running',question:null}}:undefined);
 const form=f.document.getElementById('choice-form');assert.equal(form.hidden,false);assert.equal(form.querySelector('img'),null);
 const inputs=form.querySelectorAll('input');inputs[0].checked=true;inputs[2].checked=true;form.dispatchEvent(new f.window.Event('submit'));await flush();
 const msg=f.calls.find(c=>c[1].type==='task:choose')[1];assert.equal(JSON.stringify(msg.indices),'[0,2]');assert.equal(msg.questionId,'q');assert.equal(form.hidden,true);
 assert.match(f.document.getElementById('important-notice').textContent,/即将提交/);
});


test('tool summaries distinguish dispatch, scroll boundaries, stale targets and uncertain effects',async()=>{
 const receipt={status:'unknown',dispatch:'sent',scope:'dispatch',code:'PAGE_CHANGED'};
 const cases=[
  {action:'click',outcome:receipt,label:'已派发，待核对'},
  {action:'click',outcome:{...receipt,code:'TARGET_VISUAL_CHANGED'},label:'已派发，待核对'},
  {action:'wheel',outcome:{...receipt,observed:{input:'wheel',deltaY:600}},label:'已派发，待核对'},
  {action:'click',outcome:{...receipt,scope:'page',code:'CONDITION_TIMEOUT'},label:'结果未知'},
  {action:'click',outcome:{...receipt,dispatch:'not_sent',code:'STALE'},label:'目标过期，未执行'},
  {action:'click',outcome:{...receipt,dispatch:'not_sent',code:'TARGET_BLOCKED'},label:'目标被遮挡，未执行'},
  {action:'scroll',outcome:{...receipt,observed:{delta:300}},label:'已滚动'},
  {action:'scroll',request:{value:'down'},outcome:{...receipt,code:'NO_CHANGE',observed:{delta:0,atEnd:true}},label:'已到边界'},
  {action:'scroll',request:{value:'left'},outcome:{...receipt,observed:{delta:0,atStart:true}},label:'已到边界'},
  {action:'scroll',request:{value:'up'},outcome:{...receipt,observed:{delta:0,atEnd:true}},label:'未观察到滚动'},
  {action:'click',outcome:{...receipt,dispatch:'unknown',code:'REPLY_LOST'},label:'结果未知'},
  {action:'click',outcome:{...receipt,scope:'ui',code:'CONDITIONS_UNMET'},label:'结果未知'},
  {action:'scroll',outcome:{...receipt,code:'REPLY_LOST',observed:{delta:300}},label:'结果未知'},
 ];
 const task={taskId:'outcomes',goal:'Work',status:'running',steps:2,prefs:{maxSteps:50},events:[],results:cases.map((c,i)=>({...c,time:i+1}))};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:undefined);
 const cards=[...f.document.querySelectorAll('#timeline .tool-call')];
 assert.equal(cards.length,cases.length);
 cards.forEach((card,i)=>{assert.ok(card.querySelector('summary').textContent.endsWith(cases[i].label));assert.equal(card.dataset.status,'unknown');});
});


test('authorization buttons follow existing grants and permission revocation',async()=>{
 let site=true,all=true;
 const f=await fixture(true,()=>undefined,false,async p=>p.origins.length===2?all:site),d=f.document;
 assert.equal(d.getElementById('grant').hidden,true);assert.equal(d.getElementById('grant-all').hidden,true);
 all=false;f.removed();await flush();
 assert.equal(d.getElementById('grant').hidden,true);assert.equal(d.getElementById('grant-all').hidden,false);
 site=false;f.removed();await flush();assert.equal(d.getElementById('grant').hidden,false);
 site=true;all=true;f.added();await flush();
 assert.equal(d.getElementById('grant').hidden,true);assert.equal(d.getElementById('grant-all').hidden,true);
});

test('sidepanel exposes takeover and labels its fresh-observation continuation',async()=>{
 let state={taskId:'t',goal:'Work',status:'running',steps:3,prefs:{maxSteps:50},events:[],results:[]};
 const f=await fixture(true,m=>{
  if(m.type==='task:get')return {ok:true,value:state};
  if(m.type==='task:takeover'){state={...state,status:'paused',reason:'user_takeover'};return {ok:true,value:state};}
  if(m.type==='task:resume'){state={...state,status:'running',reason:null};return {ok:true,value:state};}
 });
 assert.equal(f.document.getElementById('takeover').hidden,false);
 f.document.getElementById('takeover').dispatchEvent(new f.window.Event('click'));await flush();
 assert.equal(f.document.getElementById('resume').textContent,'操作完成，重新观察');assert.equal(f.document.getElementById('takeover').hidden,true);
 f.document.getElementById('resume').dispatchEvent(new f.window.Event('click'));await flush();
 assert.equal(f.calls.filter(c=>c[0]==='message'&&c[1].type==='task:takeover').length,1);
 assert.equal(f.calls.filter(c=>c[0]==='message'&&c[1].type==='task:resume').length,1);
});

test('milestone UI shows historical verification and renders untrusted titles as text',async()=>{
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:{taskId:'t',goal:'Work',status:'running',steps:1,prefs:{maxSteps:50},events:[],results:[],taskPlan:[{id:'one',title:'<img src=x onerror=alert(1)>',status:'completed',verification:{status:'success'}},{id:'two',title:'Save',status:'active',verification:{status:'unknown'}}]}}:undefined);
 assert.equal(f.document.getElementById('task-plan').hidden,false);assert.match(f.document.getElementById('task-plan-items').textContent,/曾核对通过/);assert.match(f.document.getElementById('task-plan-items').textContent,/unknown/);assert.equal(f.document.getElementById('task-plan-items').querySelector('img'),null);
});

test('diagnostic UI separates reported timing from interrupted requests',async()=>{
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:{goal:'Work',taskId:'t',status:'stopped',phase:'observe',steps:2,prefs:{maxSteps:50},events:[],results:[],metrics:{timings:{model:{attempts:2,completed:1,failed:0,totalMs:1500,lastMs:1500},tool:{attempts:1,completed:0,failed:1,totalMs:50,lastMs:50}}}}}:undefined);
 const text=f.document.getElementById('metrics').textContent;assert.match(text,/模型请求 2 次/);assert.match(text,/1.50 秒/);assert.match(text,/未回报 1/);assert.match(text,/工具派发 1 次/);assert.match(text,/失败 1/);
});

test('statistics export creates only the trusted report download and reports success',async()=>{
 let blob,revoked=false;class ExportURL extends URL{static createObjectURL(value){blob=value;return 'blob:test';}static revokeObjectURL(value){revoked=value==='blob:test';}}
 const report={schema:'page-agent-diagnostics',version:1,steps:3};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:{taskId:'t',goal:'Work',status:'stopped',phase:'observe',steps:3,prefs:{maxSteps:50},events:[],results:[]}}:m.type==='task:diagnostics'?{ok:true,value:report}:undefined,false,async()=>false,{URL:ExportURL,Blob});
 f.document.getElementById('export-diagnostics').dispatchEvent(new f.window.Event('click'));await flush();
 assert.deepEqual(JSON.parse(await blob.text()),report);assert.equal(revoked,true);assert.match(f.document.getElementById('status').textContent,/已导出当前任务统计/);
 assert.equal(f.calls.filter(c=>c[0]==='message'&&c[1].type==='task:diagnostics').length,1);
});


test('root changes refresh through backend while obsolete mirrors and unrelated bindings are ignored',async()=>{
 let current={taskId:'root',goal:'Original',status:'paused',steps:1,prefs:{maxSteps:50},events:[]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:current}:undefined);f.calls.length=0;
 f.storageChanged({'task:9':{newValue:{...current,goal:'Forged mirror'}},'taskRoot:other':{newValue:current}},'session');
 f.storageChanged({taskRegistry:{oldValue:{bindings:{}},newValue:{bindings:{8:{taskId:'other',revision:2}}}}},'session');await flush();
 assert.equal(f.calls.length,0);assert.equal(f.document.getElementById('goal').textContent,'Original');
 current={...current,goal:'Canonical update'};f.storageChanged({'taskRoot:root':{newValue:{goal:'Untrusted event'}}},'session');await flush();
 assert.deepEqual(f.calls.map(c=>c[1].type),['task:get']);assert.equal(f.document.getElementById('goal').textContent,'Canonical update');
});

test('pending ownership blocks refresh and discards a late root read until committed binding',async()=>{
 const task={taskId:'root',goal:'Original',status:'paused',steps:1,prefs:{maxSteps:50},events:[]};let delayed=false,resolve,current=task;
 const f=await fixture(true,m=>m.type==='task:get'?delayed?new Promise(r=>resolve=r):{ok:true,value:current}:undefined);
 delayed=true;f.storageChanged({'taskRoot:root':{newValue:task}},'session');
 const before={bindings:{9:{taskId:'root',revision:1}}},pending={...before,pending:{tabId:9,binding:{taskId:'replacement',revision:2}}};
 f.storageChanged({taskRegistry:{oldValue:before,newValue:pending}},'session');resolve({ok:true,value:{...task,goal:'Late obsolete'}});await flush();
 const count=f.calls.length;f.storageChanged({'taskRoot:root':{newValue:task}},'session');await flush();assert.equal(f.calls.length,count);assert.equal(f.document.getElementById('goal').textContent,'Original');
 delayed=false;current={...task,taskId:'replacement',goal:'Replacement'};
 f.storageChanged({taskRegistry:{oldValue:pending,newValue:{bindings:{9:{taskId:'replacement',revision:2}}}}},'session');await flush();
 assert.equal(f.document.getElementById('goal').textContent,'Replacement');
});

test('a root update during a command is reread after its older response',async()=>{
 const task={taskId:'root',goal:'Original',status:'paused',steps:1,prefs:{maxSteps:50},events:[]};let current=task,resolve;
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:current}:m.type==='task:submit'?new Promise(r=>resolve=r):undefined);
 f.document.getElementById('instruction').value='Continue';f.document.getElementById('chat').dispatchEvent(new f.window.Event('submit'));
 current={...task,goal:'New checkpoint'};f.storageChanged({'taskRoot:root':{newValue:current}},'session');resolve({ok:true,value:task});await flush();
 assert.equal(f.document.getElementById('goal').textContent,'New checkpoint');
});


test('task scope grant starts on gesture, sends exact origin and revision, and renders untrusted labels as text',async()=>{
 const task={taskId:'scope',scopeRevision:4,allowedOrigins:['https://example.test','<img src=x>'],origin:'https://example.test',goal:'Scope',status:'running',steps:3,prefs:{maxSteps:50},events:[]};let mutation;
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:scope-change'?(mutation=m,{ok:true,value:{...task,status:'paused',scopeRevision:5,allowedOrigins:[...task.allowedOrigins,m.origin]}}):undefined);
 const d=f.document;assert.equal(d.getElementById('task-scope').hidden,false);assert.equal(d.querySelector('#scope-origins img'),null);f.calls.length=0;
 d.getElementById('scope-origin').value='https://other.test:8443';d.getElementById('scope-form').dispatchEvent(new f.window.Event('submit',{cancelable:true}));assert.equal(f.calls[0][0],'permission');assert.equal(f.calls[0][1].origins[0],'https://other.test:8443/*');await flush();
 assert.equal(mutation.origin,'https://other.test:8443');assert.equal(mutation.taskId,'scope');assert.equal(mutation.expectedRevision,4);assert.equal(mutation.action,'add');assert.equal(d.getElementById('scope-origin').value,'');assert.match(d.getElementById('scope-status').textContent,/暂停/);
 f.calls.length=0;d.querySelector('#scope-origins button').dispatchEvent(new f.window.Event('click',{bubbles:true}));await flush();assert.equal(f.calls[0][0],'message');assert.equal(f.calls[0][1].action,'remove');assert.equal(f.calls[0][1].expectedRevision,5);
});

test('denied or invalid scope grants never change the task and keep the origin draft',async()=>{
 const task={taskId:'scope',scopeRevision:1,allowedOrigins:['https://example.test'],goal:'Scope',status:'paused',steps:0,prefs:{maxSteps:50},events:[]};
 const f=await fixture(false,m=>m.type==='task:get'?{ok:true,value:task}:undefined);const input=f.document.getElementById('scope-origin'),form=f.document.getElementById('scope-form');
 for(const value of ['https://other.test/path','https://user:secret@other.test','https://*.other.test','file:///tmp']){f.calls.length=0;input.value=value;form.dispatchEvent(new f.window.Event('submit',{cancelable:true}));await flush();assert.equal(f.calls.length,0);}
 f.calls.length=0;input.value='https://other.test';form.dispatchEvent(new f.window.Event('submit',{cancelable:true}));await flush();assert.equal(f.calls.filter(c=>c[0]==='message').length,0);assert.equal(input.value,'https://other.test');assert.match(f.document.getElementById('scope-status').textContent,/取消/);
});

test('permission reply for a replaced task cannot add its origin to the new task',async()=>{
 let resolve,current={taskId:'scope',scopeRevision:1,allowedOrigins:['https://example.test'],goal:'Old',status:'paused',steps:0,prefs:{maxSteps:50},events:[]};
 const delayed=await fixture(new Promise(r=>resolve=r),m=>m.type==='task:get'?{ok:true,value:current}:undefined);
 delayed.document.getElementById('scope-origin').value='https://other.test';delayed.document.getElementById('scope-form').dispatchEvent(new delayed.window.Event('submit',{cancelable:true}));
 current={...current,taskId:'replacement',scopeRevision:2,goal:'New'};delayed.updated(9,{status:'complete'});await flush();resolve(true);await flush();
 assert.equal(delayed.calls.some(c=>c[0]==='message'&&c[1].type==='task:scope-change'),false);assert.equal(delayed.document.getElementById('goal').textContent,'New');
});
test('task tab directory loads only on gesture, renders untrusted titles as text, and sends exact member revision',async()=>{
 const task={taskId:'scope',scopeRevision:4,membersRevision:7,allowedOrigins:['https://example.test'],origin:'https://example.test',goal:'Scope',status:'running',steps:1,prefs:{maxSteps:50},events:[]};
 const view={taskId:'scope',membersRevision:7,members:[{tabRef:'tab0',kind:'initial',tabId:9,active:true,open:true,origin:'https://example.test',title:'Homework',authorized:true},{tabRef:'tab1',kind:'user_joined',tabId:5,active:false,open:true,origin:'https://b.test',title:'<img src=x>',authorized:false}],candidates:[{tabId:6,origin:'https://c.test',title:'<b>busy</b>',authorized:false,occupied:true},{tabId:7,origin:'https://example.test',title:'Free',authorized:true,occupied:false}]};
 const changes=[];const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:members'?{ok:true,value:view}:m.type==='task:member-change'?(changes.push(m),{ok:true,value:{...task,membersRevision:8}}):undefined);
 const d=f.document;assert.equal(f.calls.some(c=>c[1]?.type==='task:members'),false);assert.equal(d.getElementById('member-form').hidden,true);
 d.getElementById('members-refresh').dispatchEvent(new f.window.Event('click'));await flush();
 assert.equal(d.querySelector('#member-list img'),null);assert.equal(d.querySelector('#member-candidate b'),null);assert.match(d.getElementById('member-list').textContent,/<img src=x>/);
 const options=[...d.querySelectorAll('#member-candidate option')];assert.deepEqual(options.map(o=>[o.value,o.disabled]),[['6',true],['7',false]]);assert.match(options[0].textContent,/占用/);
 assert.equal(d.querySelectorAll('#member-list button').length,1);
 Object.defineProperty(d.getElementById('member-candidate'),'value',{value:'7',configurable:true});d.getElementById('member-form').dispatchEvent(new f.window.Event('submit',{cancelable:true}));await flush();await flush();await flush();
 assert.equal(changes[0].action,'join');assert.equal(changes[0].memberTabId,7);assert.equal(changes[0].expectedMembersRevision,7);assert.equal(changes[0].taskId,'scope');assert.equal(changes[0].tabId,9);
 d.querySelector('#member-list button').dispatchEvent(new f.window.Event('click',{bubbles:true}));await flush();
 assert.equal(changes[1].action,'remove');assert.equal(changes[1].tabRef,'tab1');assert.match(d.getElementById('member-status').textContent,/未关闭/);
});


test('sensitive confirmation displays model reason as text and sends explicit decision',async()=>{
 for(const allow of [true,false]){
  const task={taskId:'sensitive-task',origin:'https://example.test',goal:'Fill',status:'paused',reason:'sensitive_access',phase:'observe',steps:1,prefs:{},results:[],events:[],sensitiveRequest:{id:'request-1',text:'<b>Need card</b>'}};
  const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:sensitive-access'?{ok:true,value:{...task,sensitiveRequest:null}}:undefined);
  const box=f.document.getElementById('sensitive-confirmation');assert.equal(box.hidden,false);
  assert.equal(f.document.getElementById('sensitive-reason').textContent,'<b>Need card</b>');assert.equal(box.querySelector('b'),null);
  f.document.getElementById(allow?'sensitive-allow':'sensitive-deny').click();await flush();
  const sent=f.calls.find(c=>c[1]?.type==='task:sensitive-access')[1];assert.equal(sent.allow,allow);assert.equal(sent.taskId,task.taskId);assert.equal(sent.requestId,'request-1');assert.equal(box.hidden,true);
 }
});


test('script approval shows the full code as text with site and world, hides resume and sends an explicit decision',async()=>{
 for(const [id,allow,scope] of [['script-approve',true,'once'],['script-approve-task',true,'task'],['script-reject',false,'once']]){
  const code='document.body.innerHTML="<img src=x onerror=alert(1)>";\n'+'// line\n'.repeat(300)+'return 1;';
  const task={taskId:'script-task',origin:'https://example.test',goal:'Read',status:'paused',reason:'script_approval',phase:'observe',steps:1,prefs:{},results:[],events:[],scriptRequest:{id:'request-7',code,world:'MAIN',url:'https://example.test/task?q=1',reply:'<b>Need page state</b>'}};
  const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:script-approval'?{ok:true,value:{...task,status:'running',reason:null,scriptRequest:null}}:undefined);
  const box=f.document.getElementById('script-approval');assert.equal(box.hidden,false);
  const pre=f.document.getElementById('script-code');assert.equal(pre.tagName,'PRE');assert.equal(pre.textContent,code);assert.equal(box.querySelector('img'),null);
  assert.equal(f.document.getElementById('script-reason').textContent,'<b>Need page state</b>');assert.equal(box.querySelector('b'),null);
  assert.match(f.document.getElementById('script-target').textContent,/https:\/\/example\.test[\s\S]*MAIN/);
  assert.equal(f.document.getElementById('resume').hidden,true);
  assert.equal(f.document.getElementById('script-grant').hidden,true);
  f.document.getElementById(id).click();await flush();
  const sent=f.calls.find(c=>c[1]?.type==='task:script-approval')[1];
  assert.equal(sent.allow,allow);assert.equal(sent.scope,scope);assert.equal(sent.taskId,'script-task');assert.equal(sent.requestId,'request-7');assert.equal(sent.tabId,9);
  assert.equal(box.hidden,true);assert.equal(pre.textContent,'');
 }
});

test('decision cards sit below the conversation and each new request scrolls into view once',async()=>{
 const base={taskId:'script-task',origin:'https://example.test',goal:'Read',status:'running',phase:'observe',steps:1,prefs:{},results:[],events:[{time:1,text:'第一步'},{time:2,text:'第二步'}]};
 let current=base;const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:current}:undefined);
 const conversation=f.document.getElementById('conversation'),order=[...conversation.children].map(el=>el.id),timeline=order.indexOf('timeline');
 for(const id of ['choice-form','confirmation','sensitive-confirmation','script-approval','browser-target'])assert.ok(order.indexOf(id)>timeline,id+' is below the timeline');
 ['goal-mode-notice','script-grant','input-grant'].forEach((id,i)=>assert.ok(order.indexOf(id)===order.indexOf('task')+1+i,id+' sits right under the goal, above the timeline'));
 const scrolled=[];for(const id of ['script-approval','sensitive-confirmation','choice-form'])f.document.getElementById(id).scrollIntoView=function(){scrolled.push(this.id);};
 const paused=request=>({...base,status:'paused',reason:'script_approval',scriptRequest:{id:request,code:'return 1;',world:'USER_SCRIPT',url:'https://example.test/task',reply:'Need state'},events:base.events.concat({time:3,text:'等待你在侧栏批准脚本'})});
 current=paused('r1');f.updated(9,{status:'complete'});await flush();
 assert.equal(f.document.getElementById('script-approval').hidden,false);assert.deepEqual(scrolled,['script-approval']);
 f.updated(9,{status:'complete'});await flush();assert.deepEqual(scrolled,['script-approval'],'same request does not scroll again');
 current=paused('r2');f.updated(9,{status:'complete'});await flush();assert.deepEqual(scrolled,['script-approval','script-approval']);
 current={...base,status:'paused',reason:'sensitive_access',sensitiveRequest:{id:'s1',text:'Need card'}};f.updated(9,{status:'complete'});await flush();
 assert.deepEqual(scrolled,['script-approval','script-approval','sensitive-confirmation']);
});

test('task-scoped script approval shows a compact indicator with an always-available revoke',async()=>{
 const grant={scope:'task',origin:'https://example.test',tabId:9,grantedAt:1};
 const task={taskId:'script-task',origin:'https://example.test',goal:'Read',status:'paused',reason:'user_takeover',phase:'observe',steps:1,prefs:{},results:[],events:[],scriptApproval:grant};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:script-revoke'?{ok:true,value:{...task,scriptApproval:null}}:undefined);
 const indicator=f.document.getElementById('script-grant');
 assert.equal(indicator.hidden,false);assert.match(f.document.getElementById('script-grant-text').textContent,/https:\/\/example\.test/);
 assert.equal(f.document.getElementById('script-revoke').disabled,false);
 f.document.getElementById('script-revoke').click();await flush();
 const sent=f.calls.find(c=>c[1]?.type==='task:script-revoke')[1];assert.equal(sent.taskId,'script-task');assert.equal(sent.tabId,9);
 assert.equal(indicator.hidden,true);
});


test('internal tabs accept conversation and tab switching preserves the executing conversation',async()=>{
 const task={taskId:'browser-chat',origin:'browser',goal:'Open site',status:'paused',reason:'browser_target',browserTarget:'https://example.test/',scopeRevision:1,allowedOrigins:[],steps:1,prefs:{maxSteps:50},events:[],results:[]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:submit'?{ok:true,value:task}:undefined,false,async()=>false,{}, {id:9,url:'chrome://newtab/'});
 const d=f.document;assert.equal(d.getElementById('start').disabled,false);assert.equal(d.getElementById('target').parentElement.hidden,true);assert.equal(d.getElementById('status').textContent,'');assert.equal(d.getElementById('browser-target').hidden,false);
 await f.activate({id:10,url:'https://other.test/'});assert.equal(d.getElementById('goal').textContent,'Open site');assert.equal(d.getElementById('use-current').hidden,true);
 d.getElementById('instruction').value='Continue';d.getElementById('chat').dispatchEvent(new f.window.Event('submit',{cancelable:true}));await flush();assert.equal(f.calls.find(c=>c[1]?.type==='task:submit')[1].tabId,9);
});

test('proposed browser destination asks exact host permission before adding scope and resuming',async()=>{
 const task={taskId:'browser-chat',origin:'browser',goal:'Open site',status:'paused',reason:'browser_target',browserTarget:'https://example.test/start',scopeRevision:1,allowedOrigins:[],steps:1,prefs:{maxSteps:50},events:[],results:[]};
 const f=await fixture(true,m=>['task:get','task:scope-change','task:resume'].includes(m.type)?{ok:true,value:task}:undefined);
 f.calls.length=0;f.document.getElementById('browser-target-open').click();await flush();await flush();
 assert.equal(f.calls[0][0],'permission');assert.equal(f.calls[0][1].origins[0],'https://example.test/*');assert.equal(f.calls[1][1].type,'task:scope-change');assert.equal(f.calls[1][1].origin,'https://example.test');assert.equal(f.calls[2][1].type,'task:resume');
});


test('tab refresh keeps header nodes and permission layout while asynchronous reads are pending',async()=>{
 let delayed=false,resolveTask;const permissionReplies=[];
 const f=await fixture(true,m=>m.type==='task:get'?delayed?new Promise(resolve=>resolveTask=resolve):{ok:true,value:null}:undefined,false,()=>delayed?new Promise(resolve=>permissionReplies.push(resolve)):Promise.resolve(false));
 const d=f.document,title=d.getElementById('target').firstChild,bar=d.getElementById('target').parentElement;
 assert.equal(bar.hidden,false);assert.equal(d.getElementById('grant').hidden,false);
 delayed=true;f.updated(9,{status:'complete'});await flush();
 assert.equal(bar.hidden,false);assert.equal(d.getElementById('target').firstChild,title);assert.equal(d.getElementById('grant').hidden,false);
 resolveTask({ok:true,value:null});await flush();assert.equal(d.getElementById('target').firstChild,title);assert.equal(d.getElementById('grant').hidden,false);
 for(const resolve of permissionReplies)resolve(false);await flush();assert.equal(d.getElementById('grant').hidden,false);
});

test('history lists every site with a label, marks interrupted copies and deletes one finished conversation',async()=>{
 const live={taskId:'live',origin:'https://example.test',goal:'Current work',status:'running',steps:1,prefs:{maxSteps:50},events:[],results:[]};
 let saved=[{taskId:'live',goal:'Current work',status:'running',origin:'https://example.test',updatedAt:3},{taskId:'other',goal:'Other site work',status:'interrupted',origin:'https://other.test:8443',origins:['https://other.test:8443','https://third.test'],updatedAt:2}];
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:live}:m.type==='task:history'?{ok:true,value:saved}:m.type==='task:history-delete'?(saved=saved.filter(item=>item.taskId!==m.taskId),{ok:true,value:true}):undefined),d=f.document;
 d.getElementById('history').click();await flush();
 const rows=[...d.querySelectorAll('.conversation-row')];assert.equal(rows.length,2);
 assert.match(rows[1].textContent,/other\.test:8443 \+1/);assert.match(rows[1].textContent,/已中断/);
 assert.equal(rows[0].querySelector('.conversation-delete').disabled,true);
 const remove=rows[1].querySelector('.conversation-delete');assert.equal(remove.disabled,false);assert.match(remove.getAttribute('aria-label'),/Other site work/);
 f.calls.length=0;remove.click();await flush();await flush();
 assert.deepEqual(f.calls.filter(c=>c[1].type.startsWith('task:history')).map(c=>[c[1].type,c[1].taskId]),[['task:history-delete','other'],['task:history',undefined]]);
 assert.equal(d.querySelectorAll('.conversation-row').length,1);assert.match(d.getElementById('status').textContent,/已删除/);
});


test('embedded frame card grants exact host on gesture, adds task scope then resumes without navigating',async()=>{
 for(const granted of [true,false]){
  const task={taskId:'embedded',scopeRevision:4,allowedOrigins:['https://example.test'],goal:'Fill test form',status:'paused',reason:'frame_access',steps:1,prefs:{},events:[],frameAccessRequest:{url:'https://example.test/task',origins:['https://embedded.test']}};
  const f=await fixture(granted,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:scope-change'?{ok:true,value:{...task,scopeRevision:5,allowedOrigins:[...task.allowedOrigins,m.origin],rememberedFrameOrigins:[m.origin]}}:m.type==='task:resume'?{ok:true,value:{...task,status:'running',reason:null}}:undefined);
  const card=f.document.getElementById('frame-access');assert.equal(card.hidden,false);assert.match(card.textContent,/https:\/\/embedded.test/);
  f.calls.length=0;card.querySelector('button').dispatchEvent(new f.window.Event('click'));
  assert.equal(f.calls[0][0],'permission');assert.deepEqual(Array.from(f.calls[0][1].origins),['https://embedded.test/*']);
  await flush();await flush();
  const messages=f.calls.filter(c=>c[0]==='message').map(c=>c[1]);
  if(granted){const scope=messages.find(m=>m.type==='task:scope-change');assert.equal(scope.origin,'https://embedded.test');assert.equal(scope.taskId,'embedded');assert.equal(scope.expectedRevision,4);assert.equal(scope.action,'add');assert.equal(scope.rememberFrame,true);assert(messages.some(m=>m.type==='task:resume'));assert.match(f.document.getElementById('frame-grant-origins').textContent,/https:\/\/embedded.test/);assert(!messages.some(m=>m.type==='task:submit'));}
  else assert(!messages.some(m=>['task:scope-change','task:resume'].includes(m.type)));
 }
});


test('remembered embedded access is listed and removable even outside the current task scope',async()=>{
 const task={taskId:'remembered',scopeRevision:2,allowedOrigins:['https://example.test'],rememberedFrameOrigins:['https://embedded.test'],status:'paused',goal:'Test',prefs:{},events:[]};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:scope-change'?{ok:true,value:{...task,rememberedFrameOrigins:[]}}:undefined);
 assert.equal(f.document.getElementById('frame-grants').hidden,false);const rows=[...f.document.querySelectorAll('#frame-grant-origins li')];const row=rows.find(r=>r.textContent.includes('https://embedded.test'));
 assert(row);f.calls.length=0;row.querySelector('button').dispatchEvent(new f.window.Event('click',{bubbles:true}));await flush();
 assert(!f.calls.some(c=>c[0]==='permission'));const call=f.calls.find(c=>c[1]?.type==='task:scope-change')[1];assert.equal(call.action,'remove');assert.equal(call.origin,'https://embedded.test');assert.equal(call.expectedRevision,2);
});

test('real-input approval card says what and where, hides resume, sends the decision; the task grant has a revoke',async()=>{
 const zh=require('../extension/_locales/zh_CN/messages.json'),msg=(k,...a)=>a.reduce((s,v,i)=>s.replace('{'+(i+1)+'}',v),zh[k].message);
 for(const [request,text] of [[{kind:'shot',label:null},msg('spInputShotViewport')],[{kind:'shot',label:'<b>Chart</b>'},msg('spInputShot','<b>Chart</b>')],[{kind:'point',x:12,y:34},msg('spInputPoint',12,34)],[{kind:'click',label:'Buy'},msg('spInputClick','Buy')],[{kind:'hover',label:'Menu'},msg('spInputHover','Menu')]]){
  for(const [id,allow,scope] of [['input-approve',true,'once'],['input-approve-task',true,'task'],['input-reject',false,'once']]){
   const task={taskId:'input-task',origin:'https://example.test',goal:'Look',status:'paused',reason:'real_input_approval',phase:'observe',steps:1,prefs:{},results:[],events:[],inputRequest:{id:'req-3',origin:'https://example.test',url:'https://example.test/a',...request}};
   const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:input-approval'?{ok:true,value:{...task,status:'running',reason:null,inputRequest:null}}:undefined);
   const box=f.document.getElementById('input-approval');assert.equal(box.hidden,false);assert.equal(box.querySelector('b'),null);
   assert.equal(f.document.getElementById('input-action').textContent,text);assert.match(f.document.getElementById('input-target').textContent,/https:\/\/example\.test/);
   assert.equal(f.document.getElementById('resume').hidden,true);assert.equal(f.document.getElementById('script-approval').hidden,true);
   f.document.getElementById(id).click();await flush();
   const sent=f.calls.find(c=>c[1]?.type==='task:input-approval')[1];
   assert.equal(sent.allow,allow);assert.equal(sent.scope,scope);assert.equal(sent.taskId,'input-task');assert.equal(sent.requestId,'req-3');assert.equal(sent.tabId,9);
   assert.equal(box.hidden,true);
  }
 }
 const grant={scope:'task',origin:'https://example.test',tabId:9,grantedAt:1};
 const task={taskId:'input-task',origin:'https://example.test',goal:'Look',status:'running',phase:'observe',steps:1,prefs:{},results:[],events:[],inputApproval:grant};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:input-revoke'?{ok:true,value:{...task,inputApproval:null}}:undefined);
 assert.equal(f.document.getElementById('input-grant').hidden,false);assert.match(f.document.getElementById('input-grant-text').textContent,/https:\/\/example\.test/);
 f.document.getElementById('input-revoke').click();await flush();
 const sent=f.calls.find(c=>c[1]?.type==='task:input-revoke')[1];assert.equal(sent.taskId,'input-task');assert.equal(f.document.getElementById('input-grant').hidden,true);
 const conversation=f.document.getElementById('conversation'),order=[...conversation.children].map(el=>el.id);
 assert.ok(order.indexOf('input-approval')>order.indexOf('timeline'),'input-approval is below the timeline');
 assert.ok(order.indexOf('input-grant')<order.indexOf('timeline'),'input-grant is above the timeline');
});

test('upload approval displays destination and names as text and sends once decisions',async()=>{
 const task={taskId:'upload',goal:'Upload',steps:0,prefs:{maxSteps:100},status:'paused',reason:'file_approval',events:[],files:[{id:'file_a',name:'<img>.txt',type:'text/plain',size:1}],fileRequest:{id:'request1',url:'https://example.test/upload',origin:'https://example.test',label:'Document',files:[{id:'file_a',name:'<img>.txt'}]}};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:['task:file-approval','task:file-remove'].includes(m.type)?{ok:true,value:{...task,fileRequest:null}}:undefined);
 assert.equal(f.document.getElementById('file-approval').hidden,false);
 assert.equal(f.document.getElementById('file-destination').textContent,task.fileRequest.url);
 assert.equal(f.document.getElementById('file-request-names').querySelector('img'),null);
 assert.match(f.document.getElementById('file-request-names').textContent,/<img>/);
 assert.equal(f.document.getElementById('resume').hidden,true);
 f.document.getElementById('file-approve').click();await flush();
 const message=f.calls.find(c=>c[1]?.type==='task:file-approval')[1];
 assert.equal(message.requestId,'request1');assert.equal(message.taskId,'upload');assert.equal(message.allow,true);assert.equal(message.scope,'once');
 assert.equal(f.document.getElementById('file-approval').hidden,true);
 f.document.querySelector('#task-files button').click();await flush();
 const removal=f.calls.find(c=>c[1]?.type==='task:file-remove')[1];assert.equal(removal.id,'file_a');assert.equal(removal.taskId,'upload');
});

test('upload task-session approval and its revoke control send trusted commands',async()=>{
 const task={taskId:'upload',origin:'https://example.test',goal:'Upload',steps:0,prefs:{maxSteps:100},status:'paused',events:[],fileRequest:{id:'request1',url:'https://example.test/upload',files:[{name:'a.txt'}]}};
 const granted={...task,status:'running',fileRequest:null,fileApproval:{scope:'task',origin:task.origin,tabId:1}};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:file-approval'?{ok:true,value:granted}:m.type==='task:file-revoke'?{ok:true,value:{...granted,fileApproval:null,status:'paused'}}:undefined);
 f.document.getElementById('file-approve-task').click();await flush();
 const approval=f.calls.find(c=>c[1]?.type==='task:file-approval')[1];assert.equal(approval.scope,'task');assert.equal(approval.allow,true);
 assert.equal(f.document.getElementById('file-grant').hidden,false);assert.match(f.document.getElementById('file-grant-text').textContent,/example.test/);
 f.document.getElementById('file-revoke').click();await flush();
 assert.equal(f.calls.find(c=>c[1]?.type==='task:file-revoke')[1].taskId,'upload');assert.equal(f.document.getElementById('file-grant').hidden,true);
});

test('rejecting a file request uses once scope and failed removal keeps metadata visible',async()=>{
 const task={taskId:'upload',goal:'Upload',steps:0,prefs:{maxSteps:100},status:'paused',events:[],files:[{id:'file_a',name:'a.txt',size:1,type:'text/plain'}],fileRequest:{id:'request1',url:'https://example.test/upload',label:'Document',files:[{name:'a.txt'}]}};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:task}:m.type==='task:file-remove'?{ok:false,error:'File removal failed'}:m.type==='task:file-approval'?{ok:true,value:{...task,fileRequest:null}}:undefined);
 f.document.getElementById('file-reject').click();await flush();
 const message=f.calls.find(c=>c[1]?.type==='task:file-approval')[1];assert.equal(message.allow,false);assert.equal(message.scope,'once');assert.equal(message.requestId,'request1');
 f.document.querySelector('#task-files button').click();await flush();assert.match(f.document.getElementById('task-files').textContent,/a.txt/);assert.match(f.document.getElementById('status').textContent,/File removal failed/);
});

test('attachment content approval uses one card, names the destination and separates once/task/deny',async()=>{
 const task={taskId:'files',goal:'Read',status:'paused',reason:'attachment_approval',steps:0,prefs:{maxSteps:100},events:[],attachmentRequest:{id:'req',endpoint:'https://api.test/v1',model:'test',files:[{name:'a.pdf'},{name:'b.json'}]}};
 const f=await fixture(true,m=>['task:get','task:attachment-approval'].includes(m.type)?{ok:true,value:task}:undefined);
 assert.equal(f.document.getElementById('send-file-contents'),null);assert.equal(f.document.getElementById('attachment-approval').hidden,false);assert.equal(f.document.getElementById('resume').hidden,true);assert.match(f.document.getElementById('attachment-destination').textContent,/api.test/);assert.match(f.document.getElementById('attachment-names').textContent,/a.pdf/);
 for(const [id,allow,scope] of [['attachment-approve',true,'once'],['attachment-approve-task',true,'task'],['attachment-reject',false,'once']]){f.document.getElementById(id).click();await flush();const m=f.calls.filter(c=>c[1]?.type==='task:attachment-approval').at(-1)[1];assert.equal(m.allow,allow);assert.equal(m.scope,scope);assert.equal(m.requestId,'req');}
});


test('sent image thumbnails are visible without expanding a disclosure',async()=>{
 let resolveImages;
 const task={taskId:'images',goal:'Upload',status:'paused',steps:0,prefs:{maxSteps:100},events:[],attachments:[{id:'img_12345678'}]};
 let current=task;
 const extra={PageAgentAttachments:{store:()=>({get:()=>new Promise(resolve=>{resolveImages=resolve;})})}};
 const f=await fixture(true,m=>m.type==='task:get'?{ok:true,value:current}:undefined,false,async()=>false,extra);
 resolveImages([{id:'img_12345678',data:'data:image/jpeg;base64,QQ=='}]);await flush();
 assert.equal(f.document.getElementById('task-images').hidden,false);
 assert.equal(f.document.querySelector('#task-images-preview img').src,'data:image/jpeg;base64,QQ==');

});


test('one image draft supplies both a visible preview and an uploadable file',async()=>{
 const stored=[];let submitted;
 const imageApi={PER_TASK:4,check:()=>null,newId:()=> 'img_dual',compress:async()=>({data:'data:image/jpeg;base64,QQ==',width:1,height:1,size:1}),store:()=>({put:async()=>{},discard:async()=>{}})};
 const uploadApi={createStore:()=>({putDraft:async file=>{stored.push(file);return file;}})};
 const f=await fixture(true,m=>{if(m.type==='task:submit'){submitted=m;return {ok:true,value:null};}},false,async()=>false,{PageAgentAttachments:imageApi,PageAgentUploadFiles:uploadApi});
 const input=f.document.getElementById('image-file');Object.defineProperty(input,'files',{value:[{type:'image/png',size:1,name:'clipboard.png'}]});
 input.dispatchEvent(new f.window.Event('change'));await flush();await flush();
 assert.equal(stored.length,1);assert.equal(stored[0].type,'image/jpeg');assert.equal(stored[0].data,'QQ==');
 assert.equal(f.document.querySelectorAll('#drafts img').length,1);
 f.document.getElementById('instruction').value='Upload this';f.document.getElementById('chat').dispatchEvent(new f.window.Event('submit',{cancelable:true}));await flush();
 assert.deepEqual(Array.from(submitted.attachments),['img_dual']);assert.deepEqual(Array.from(submitted.files),['file_img_dual']);assert.equal(submitted.browserWide,true);
});


test('reopening the panel restores its conversation even on another foreground tab',async()=>{
 const task={taskId:'persisted',tabId:9,origin:'https://example.test',goal:'Original conversation',browserWide:true,status:'paused',steps:0,prefs:{maxSteps:100},events:[],results:[]};
 const values={'panelConversation:1':{tabId:9,taskId:'persisted'}};
 const session={async get(key){return {[key]:values[key]};},async set(items){Object.assign(values,items);}};
 const f=await fixture(true,m=>m.type==='task:get'||m.type==='task:submit'?{ok:true,value:task}:undefined,false,async()=>true,{}, {id:10,windowId:1,url:'https://other.test/',title:'Another page'},session);
 await flush();assert.equal(f.document.getElementById('goal').textContent,task.goal);
 f.document.getElementById('instruction').value='Continue';f.document.getElementById('chat').dispatchEvent(new f.window.Event('submit',{cancelable:true}));await flush();
 assert.equal(f.calls.find(c=>c[1]?.type==='task:submit')[1].tabId,9);
});
