(function(root){
  'use strict';
  const HIDDEN='已隐藏';
  const TERMINAL=new Set(['completed','ended','stopped','failed','interrupted']);
  // Fields needed to show a finished conversation read-only; tokens, checkpoints, archives and approvals stay out.
  const KEEP=['taskId','goal','instructions','status','reason','origin','initialOrigin','allowedOrigins','steps','prefs','metrics','events','results','contextSummary','conversationSummary','contextUsage','lastOutcome','goalMode','sensitiveAccess','updatedAt'];
  const memory=()=>typeof module!=='undefined'?require('./site-memory.js'):root.PageAgentSiteMemory;
  function redact(view){
    const secrets=new Set();
    const results=(view.results||[]).map(entry=>{
      if(!entry?.sensitive)return entry;
      if(typeof entry.request?.value==='string'&&entry.request.value)secrets.add(entry.request.value);
      return {action:entry.action,label:entry.label,time:entry.time,origin:entry.origin,tabRef:entry.tabRef,sensitive:true,
        request:entry.request?{action:entry.request.action,reply:entry.request.reply,...(entry.request.value!==undefined?{value:HIDDEN}:{})}:undefined,
        result:HIDDEN,outcome:entry.outcome?{status:entry.outcome.status,dispatch:entry.outcome.dispatch,code:entry.outcome.code,message:HIDDEN}:undefined};
    });
    // Very short values would blank unrelated text; their structured fields are already hidden above.
    const list=[...secrets].filter(value=>value.length>=3).sort((a,b)=>b.length-a.length);
    const scrub=value=>{
      if(typeof value==='string'){let out=value;for(const secret of list)out=out.split(secret).join(HIDDEN);return out;}
      if(Array.isArray(value))return value.map(scrub);
      if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,scrub(v)]));
      return value;
    };
    return scrub({...view,results});
  }
  function snapshot(task,maxChars=400000){
    const picked=Object.fromEntries(KEEP.filter(name=>task[name]!==undefined).map(name=>[name,structuredClone(task[name])]));
    // Attached images: only the count and recognition text are kept, never ids or image data.
    if(task.attachments?.length)picked.images={count:task.attachments.length,texts:task.attachments.map(a=>a.text).filter(text=>typeof text==='string'&&text)};
    const view={...redact(picked),archived:true};
    // Oversized conversations keep their newest records; the goal and summary always survive.
    while(JSON.stringify(view).length>maxChars&&((view.results||[]).length||(view.events||[]).length>1)){
      if(view.results?.length)view.results=view.results.slice(Math.max(1,Math.floor(view.results.length/10)));
      else view.events=view.events.slice(Math.max(1,Math.floor(view.events.length/10)));
      view.truncated=true;
    }
    return view;
  }
  function summaryOf(view){
    return {taskId:view.taskId,...(typeof view.conversationSummary==='string'?{conversationSummary:view.conversationSummary.slice(0,2000)}:{}),goal:typeof view.goal==='string'?view.goal.slice(0,300):'',status:view.status,origin:view.initialOrigin||view.origin||'browser',origins:(view.allowedOrigins||[]).slice(0,16),updatedAt:Number.isFinite(view.updatedAt)?view.updatedAt:0};
  }
  function createHistoryStore({factory=root.indexedDB,name='page-agent-memory',limit=50,maxChars=400000}={}){
    let opening;
    function open(){
      if(!opening){const pending=memory().openDatabase(factory,name,()=>{opening=null;});opening=pending;pending.catch(()=>{if(opening===pending)opening=null;});}
      return opening;
    }
    async function run(mode,work){
      const db=await open();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction(['history','historyViews'],mode);let value;
        tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(new Error('历史记录读写失败'));tx.onerror=()=>{};
        work(tx.objectStore('history'),tx.objectStore('historyViews'),result=>{value=result;});
      });
    }
    async function save(task){
      if(!task||typeof task.taskId!=='string')return null;
      const view=snapshot(task,maxChars),summary=summaryOf(view);
      return run('readwrite',(index,views,done)=>{
        index.put(summary);views.put(view);
        const keys=index.index('updatedAt').getAllKeys();
        keys.onsuccess=()=>{const extra=keys.result.filter(id=>id!==summary.taskId);for(const id of extra.slice(0,Math.max(0,keys.result.length-limit))){index.delete(id);views.delete(id);}done(summary);};
      });
    }
    async function list(){
      return run('readonly',(index,views,done)=>{const request=index.getAll();request.onsuccess=()=>done(request.result.sort((a,b)=>b.updatedAt-a.updatedAt));});
    }
    async function get(taskId){
      return run('readonly',(index,views,done)=>{const request=views.get(taskId);request.onsuccess=()=>done(request.result||null);});
    }
    async function remove(taskId){return run('readwrite',(index,views,done)=>{index.delete(taskId);views.delete(taskId);done(true);});}
    // After a browser restart session tasks are gone and cannot resume; their saved copies become read-only "interrupted".
    async function interrupt(liveTaskIds){
      return run('readwrite',(index,views,done)=>{
        const request=index.getAll();let count=0;
        request.onsuccess=()=>{
          for(const summary of request.result){
            if(TERMINAL.has(summary.status)||liveTaskIds.has(summary.taskId))continue;
            count++;index.put({...summary,status:'interrupted'});
            const read=views.get(summary.taskId);read.onsuccess=()=>{if(read.result)views.put({...read.result,status:'interrupted',reason:'browser_restarted'});};
          }
          done(count);
        };
      });
    }
    async function close(){if(opening){const db=await opening;db.close();opening=null;}}
    return {save,list,get,remove,interrupt,close};
  }
  // Only single-origin records are exposed: merged cross-site histories cannot safely be separated here.
  async function modelRead(store,origin,plan,currentTaskId){
    if(!store)return {error:'对话历史暂不可用'};
    const allowed=v=>v&&v.taskId!==currentTaskId&&v.origin===origin&&(v.origins||v.allowedOrigins||[origin]).every(o=>o===origin);
    const offset=plan.value||0;
    if(plan.action==='conversation_list'){
      const rows=(await store.list()).filter(allowed),items=rows.slice(offset,offset+5).map(v=>({id:v.taskId,goal:v.goal,status:v.status,updatedAt:v.updatedAt,summary:(v.conversationSummary||'').slice(0,400)}));
      return {items,nextOffset:offset+5<rows.length?offset+5:null};
    }
    const view=await store.get(plan.id);
    if(!allowed(view))return {error:'对话不存在或不属于当前网站'};
    const safe=snapshot(view),text=JSON.stringify({goal:safe.goal,conversationSummary:safe.conversationSummary,status:safe.status,results:safe.results,events:safe.events,truncated:safe.truncated});
    return {id:plan.id,offset,text:text.slice(offset,offset+4000),nextOffset:offset+4000<text.length?offset+4000:null};
  }
  async function generateConversationSummary(task,generate,signal){
    if(signal?.aborted)throw new Error('Conversation summary cancelled');
    if(task?.status!=='ended')throw new Error('对话尚未结束');
    const P=typeof module!=='undefined'?require('./prompts.js'):root.PageAgentPrompts;
    const response=await generate(P.reviewInput(snapshot(task),null,null),signal);
    if(signal?.aborted)throw new Error('对话摘要已取消');
    let value;try{value=JSON.parse(response.text);}catch{throw new Error('对话摘要格式无效');}
    if(!value||Array.isArray(value)||Object.keys(value).join()!=='conversationSummary'||typeof value.conversationSummary!=='string'||!value.conversationSummary.trim()||value.conversationSummary.length>2000)throw new Error('对话摘要格式无效');
    // Scrub known sensitive values if the model repeats one despite the redacted input.
    return redact({...task,conversationSummary:value.conversationSummary.trim()}).conversationSummary;
  }
  const api={createHistoryStore,snapshot,redact,modelRead,generateConversationSummary,HIDDEN};root.PageAgentHistoryStore=api;
  if(typeof module!=='undefined')module.exports=api;
})(typeof globalThis!=='undefined'?globalThis:this);
