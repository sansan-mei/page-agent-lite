'use strict';
(() => {
  const $=id=>document.getElementById(id),t=PageAgentI18n.t;
  let tabId=null,task=null,busy=false,selection=0,tabOrigin=null,composing=false,historyOpen=false,historyTask=null,historyIndex=[],historyRequest=0,listScroll=0;
  let conversationKey=null,rememberedConversation='';
  let permissionCheck=0,taskRefresh=0,scopePending=false,refreshAfterAction=false,goalMode=false,shownPrompt='';
  const ongoingTask=()=>!!task&&task.status!=='ended';
  // Goal mode is a persistent local preference: it arms every new task and supplement until toggled off.
  const goalOn=()=>goalMode;
  const switchTab=$('use-current');switchTab.textContent=t('spSwitchTab');switchTab.title=t('spUseCurrentTab');document.querySelector('.app-header').prepend(switchTab);
  async function refreshTask(){
    const target=tabId,view=selection,version=++taskRefresh;if(target===null)return;
    try{const value=await send('task:get');if(target!==tabId||view!==selection||version!==taskRefresh)return;const previousId=task?.taskId;task=value;if(task?.origin&&task.origin!=='browser'){tabOrigin=task.origin;void refreshPermissions();}render();if(historyOpen&&previousId!==task?.taskId)void loadHistory();}
    catch(error){if(target===tabId&&view===selection&&version===taskRefresh&&!scopePending)$('status').textContent=error.message;}
  }
  function invalidateTask(){if(busy){++taskRefresh;refreshAfterAction=true;}else void refreshTask();}
  async function refreshPermissions(){
    const version=++permissionCheck,origin=tabOrigin;
    if(!origin){$('grant').hidden=true;$('grant-all').hidden=true;return;}
    try{
      const [site,all]=await Promise.all([chrome.permissions.contains({origins:[origin+'/*']}),chrome.permissions.contains({origins:['http://*/*','https://*/*']})]);
      if(version!==permissionCheck||origin!==tabOrigin)return;
      $('grant').hidden=site;$('grant-all').hidden=all;
    }catch(e){
      if(version===permissionCheck&&origin===tabOrigin){$('grant').hidden=false;$('grant-all').hidden=false;}
    }
  }
  const labels={running:t('statusRunning'),waiting_page:t('statusWaitingPage'),waiting_confirmation:t('statusWaitingConfirmation'),paused:t('statusPaused'),stopped:t('statusStopped'),failed:t('statusFailed'),completed:t('statusCompleted'),ended:t('statusEnded'),interrupted:t('statusInterrupted')};
  async function send(type,extra={}){
    const result=await chrome.runtime.sendMessage({type,tabId,...extra});
    if(!result?.ok)throw new Error(result?.error||t('commonMessagingFailed'));return result.value;
  }
  function outcomeLabel(entry,status){
    const outcome=entry.outcome;
    const states={success:t('outcomeSuccess'),pending:t('outcomePending'),unknown:t('outcomeUnknown'),error:t('statusFailed'),not_satisfied:t('outcomeNotSatisfied'),returned:t('outcomeReturned')};
    if(status!=='unknown'||!outcome)return states[status]||status;
    if(outcome.dispatch==='not_sent'){
      if(outcome.code==='STALE')return t('outcomeStale');
      if(outcome.code==='TARGET_BLOCKED')return t('outcomeBlocked');
      return t('outcomeNotSent');
    }
    // Only ordinary dispatch receipts qualify; lost replies and failed checks stay unknown.
    if(outcome.dispatch==='sent'&&outcome.scope==='dispatch'&&['PAGE_CHANGED','NO_CHANGE','TARGET_VISUAL_CHANGED'].includes(outcome.code)){
      const scroll=outcome.observed;
      if(entry.action==='scroll'&&scroll&&Number.isFinite(scroll.delta)){
        if(scroll.delta!==0)return t('outcomeScrolled');
        const direction=entry.request?.value;
        if((['up','left'].includes(direction)&&scroll.atStart===true)||(['down','right'].includes(direction)&&scroll.atEnd===true))return t('outcomeAtEdge');
        return t('outcomeNoScroll');
      }
      return t('outcomeSent');
    }
    return states[status];
  }
  function toolCard(entry,key,expanded){
    const card=document.createElement('details'),summary=document.createElement('summary');
    card.className='tool-call';card.dataset.callKey=key;card.open=expanded.has(key);
    const status=entry.pending?t('statusRunning'):entry.outcome?.status||(entry.result?.error?'error':'returned');
    card.dataset.status=status;
    summary.textContent=`ƒ ${entry.action} · ${entry.label||entry.request?.id||t('spToolCall')} · ${outcomeLabel(entry,status)}`;card.append(summary);
    for(const [label,value] of [[t('spRequest'),entry.request||{action:entry.action,[t('spNote')]:t('spLegacyRequest')}],[t('spResult'),entry.pending?t('spPendingResult'):entry.outcome||entry.result]]){
      const title=document.createElement('h4'),pre=document.createElement('pre');title.textContent=label;pre.textContent=typeof value==='string'?value:JSON.stringify(value??null,null,2);card.append(title,pre);
    }
    return card;
  }
  function resizeInstruction(){
    const input=$('instruction');input.style.height='0px';input.style.height=input.scrollHeight+'px';
  }
  $('instruction').addEventListener('input',resizeInstruction);
  window.addEventListener('resize',resizeInstruction);
  function render(view=task){
    const current=view;
    if(Number.isInteger(current?.tabId))tabId=current.tabId;
    if(conversationKey&&current?.taskId){
      const saved={tabId,taskId:current.taskId},signature=JSON.stringify(saved);
      if(signature!==rememberedConversation){rememberedConversation=signature;void chrome.storage.session?.set({[conversationKey]:saved})?.catch(()=>{});}
    }
    view=historyOpen&&historyTask?historyTask:view;
    // An ended task belongs to history; the new-chat surface has no previous task content.
    if(!historyOpen&&view?.status==='ended')view=null;
    renderView(view,current);resizeInstruction();
  }
  function renderView(task,current){
    const conversation=$('conversation');
    const follow=conversation.scrollHeight-conversation.scrollTop-conversation.clientHeight<48||!conversation.dataset.taskId||conversation.dataset.taskId!==task?.taskId;
    $('conversation').hidden=historyOpen;$('history-view').hidden=!historyOpen;
    $('history').setAttribute('aria-expanded',String(historyOpen));
    $('composer').hidden=historyOpen;
    $('target').parentElement.hidden=!tabOrigin;
    $('browser-target').hidden=historyOpen||!current?.browserTarget||current?.reason!=='browser_target';
    $('browser-target-url').textContent=current?.browserTarget?t('spOpenSite',current.browserTarget):'';
    $('browser-target-open').disabled=busy;
    const frameAccess=!historyOpen&&current?.status==='paused'&&current?.reason==='frame_access'?current.frameAccessRequest:null;
    $('frame-access').hidden=!frameAccess;
    $('frame-access-origins').replaceChildren();
    for(const origin of frameAccess?.origins||[]){
      const row=document.createElement('div'),label=document.createElement('p'),button=document.createElement('button');
      label.textContent=origin;button.type='button';button.textContent=t('spFrameAccessAllow');button.disabled=busy;
      button.addEventListener('click',()=>editScope('add',origin,true,true));row.append(label,button);$('frame-access-origins').append(row);
    }
    const tabRequest=!historyOpen&&current?.status==='paused'&&current?.reason==='tab_access'?current.tabRequest:null;
    $('tab-access').hidden=!tabRequest;
    $('tab-access-reason').textContent=tabRequest?.text||'';
    $('tab-access-target').textContent=tabRequest?[tabRequest.title,tabRequest.origin].filter(Boolean).join(' · '):'';
    $('tab-access-allow').disabled=busy||!tabRequest;$('tab-access-deny').disabled=busy||!tabRequest;
    const sensitiveRequest=!historyOpen&&current?.status==='paused'&&current?.reason==='sensitive_access'?current.sensitiveRequest:null;
    $('sensitive-confirmation').hidden=!sensitiveRequest;
    $('sensitive-reason').textContent=sensitiveRequest?.text||'';
    $('sensitive-allow').disabled=busy||!sensitiveRequest;$('sensitive-deny').disabled=busy||!sensitiveRequest;
    const attachmentRequest=!historyOpen?current?.attachmentRequest:null;
    $('attachment-approval').hidden=!attachmentRequest;
    $('attachment-destination').textContent=attachmentRequest?[attachmentRequest.endpoint,attachmentRequest.model].join(' · '):'';
    $('attachment-names').replaceChildren(...(attachmentRequest?.files||[]).map(f=>{const li=document.createElement('li');li.textContent=f.name;return li;}));
    for(const id of ['attachment-approve','attachment-approve-task','attachment-reject'])$(id).disabled=busy||!attachmentRequest;
    const attachmentGrant=!historyOpen&&current?.attachmentApproval?.scope==='task'&&current.status!=='ended'?current.attachmentApproval:null;
    $('attachment-grant').hidden=!attachmentGrant;$('attachment-grant-text').textContent=attachmentGrant?t('spAttachmentGrant'):'';$('attachment-revoke').disabled=busy||!attachmentGrant;
    const fileGrant=!historyOpen&&current?.fileApproval?.scope==='task'&&current.status!=='ended'?current.fileApproval:null;
    $('file-grant').hidden=!fileGrant;$('file-grant-text').textContent=fileGrant?t('spFileGrant',fileGrant.origin):'';$('file-revoke').disabled=busy||!fileGrant;
    const fileRequest=!historyOpen?current?.fileRequest:null;
    $('file-approval').hidden=!fileRequest;
    $('file-destination').textContent=fileRequest?.url||'';
    $('file-target').textContent=fileRequest?.label||'';
    $('file-request-names').replaceChildren(...(fileRequest?.files||[]).map(file=>{const li=document.createElement('li');li.textContent=file.name;return li;}));
    for(const id of ['file-approve','file-approve-task','file-reject'])$(id).disabled=busy||!fileRequest;
    renderFileList('task-files',task?.files||[],true);
    renderFileList('file-drafts',fileDrafts,false);
    // Pending run_script: the full code is shown as text only (never parsed as HTML) before the user decides.
    const scriptRequest=!historyOpen&&current?.status==='paused'&&current?.reason==='script_approval'?current.scriptRequest:null;
    let scriptOrigin='';try{scriptOrigin=scriptRequest?new URL(scriptRequest.url).origin:'';}catch{scriptOrigin='';}
    $('script-approval').hidden=!scriptRequest;
    $('script-reason').textContent=scriptRequest?.reply||'';
    $('script-target').textContent=scriptRequest?t('spScriptTarget',scriptOrigin,t(scriptRequest.world==='MAIN'?'spScriptWorldMain':'spScriptWorldUser')):'';
    if($('script-code').textContent!==(scriptRequest?.code||''))$('script-code').textContent=scriptRequest?.code||'';
    $('script-approve').disabled=busy||!scriptRequest;$('script-approve-task').disabled=busy||!scriptRequest;$('script-reject').disabled=busy||!scriptRequest;
    // Task-scoped script approval stays visible with a Revoke control while the task keeps it.
    const scriptGrant=!historyOpen&&current?.scriptApproval?.scope==='task'&&current.status!=='ended'?current.scriptApproval:null;
    $('script-grant').hidden=!scriptGrant;$('script-grant-text').textContent=scriptGrant?t('spScriptGrant',scriptGrant.origin):'';$('script-revoke').disabled=busy||!scriptGrant;
    // Pending chrome.debugger use (screenshot, coordinate click, real click/hover): what, where, and the same three choices.
    const inputRequest=!historyOpen&&current?.status==='paused'&&current?.reason==='real_input_approval'?current.inputRequest:null,r=inputRequest;
    $('input-approval').hidden=!r;
    $('input-action').textContent=!r?'':r.kind==='shot'?(r.label?t('spInputShot',r.label):t('spInputShotViewport')):r.kind==='point'?t('spInputPoint',r.x,r.y):t(r.kind==='hover'?'spInputHover':'spInputClick',r.label||'');
    $('input-target').textContent=r?t('spInputTarget',r.origin||''):'';
    for(const id of ['input-approve','input-approve-task','input-reject'])$(id).disabled=busy||!r;
    const inputGrant=!historyOpen&&current?.inputApproval?.scope==='task'&&current.status!=='ended'?current.inputApproval:null;
    $('input-grant').hidden=!inputGrant;$('input-grant-text').textContent=inputGrant?t('spInputGrant',inputGrant.origin):'';$('input-revoke').disabled=busy||!inputGrant;
    const editableScope=current&&Number.isSafeInteger(current.scopeRevision)&&!['ended','completed'].includes(current.status);
    if($('task-scope').dataset.taskId!==(current?.taskId||'')){$('task-scope').dataset.taskId=current?.taskId||'';$('scope-status').textContent='';$('member-status').textContent='';$('member-list').replaceChildren();$('member-candidate').replaceChildren();$('member-form').hidden=true;}
    $('task-scope').hidden=historyOpen||!editableScope||current?.browserWide===true;
    $('scope-add').disabled=busy||!editableScope;$('scope-origin').disabled=busy||!editableScope;
    const scopeSignature=JSON.stringify([current?.taskId,current?.scopeRevision,current?.allowedOrigins,current?.rememberedFrameOrigins,busy]);
    if($('scope-origins').dataset.signature!==scopeSignature){
      $('scope-origins').dataset.signature=scopeSignature;$('scope-origins').replaceChildren();
      for(const origin of current?.allowedOrigins||[]){const li=document.createElement('li'),label=document.createElement('span'),button=document.createElement('button');label.textContent=origin;button.type='button';button.textContent=t('spRemoveFromTask');button.dataset.origin=origin;button.disabled=busy||!editableScope;li.append(label,button);$('scope-origins').append(li);}
    }
    const remembered=current?.rememberedFrameOrigins||[];
    $('frame-grants').hidden=historyOpen||!editableScope||!remembered.length;
    $('frame-grant-origins').replaceChildren();
    for(const origin of remembered){
      const li=document.createElement('li'),label=document.createElement('span'),button=document.createElement('button');
      label.textContent=origin;button.type='button';button.textContent=t('spForgetFrameOrigin');button.disabled=busy;
      button.addEventListener('click',()=>editScope('remove',origin));li.append(label,button);$('frame-grant-origins').append(li);
    }
    const list=$('conversation-list');
    const items=historyIndex.map(item=>item.taskId===current?.taskId?{...item,goal:current.goal,status:current.status,updatedAt:current.updatedAt}:item);
    if(current?.taskId&&!items.some(item=>item.taskId===current.taskId))items.unshift({taskId:current.taskId,goal:current.goal,status:current.status,updatedAt:current.updatedAt,origin:current.initialOrigin||current.origin,origins:current.allowedOrigins});
    // Rebuilding on every live-task update would swap a row out between mousedown and mouseup and drop the click.
    const listSignature=JSON.stringify([items,historyTask?.taskId,busy]);
    list.hidden=!!historyTask;$('history-back').textContent=t(historyTask?'spHistoryList':'spHistoryBack');
    const rebuildList=list.dataset.signature!==listSignature;
    if(rebuildList){list.dataset.signature=listSignature;list.replaceChildren();}
    for(const item of rebuildList?items:[]){
      const row=document.createElement('div');row.className='conversation-row';
      const button=document.createElement('button');button.type='button';button.className='conversation-item';button.dataset.taskId=item.taskId;
      button.setAttribute('aria-pressed',String(historyTask?.taskId===item.taskId));
      const goal=(item.goal||t('spUntitledChat')).slice(0,100);
      button.textContent=goal+' · '+siteLabel(item)+' · '+(labels[item.status]||item.status)+' · '+new Date(item.updatedAt||0).toLocaleString();
      button.addEventListener('click',()=>void openConversation(item.taskId));
      const remove=document.createElement('button');remove.type='button';remove.className='conversation-delete';remove.setAttribute('aria-label',t('spHistoryDelete',goal));remove.title=t('spHistoryDelete',goal);
      const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('width','16');icon.setAttribute('height','16');icon.setAttribute('fill','none');icon.setAttribute('stroke','currentColor');icon.setAttribute('stroke-width','1.6');icon.setAttribute('stroke-linecap','round');icon.setAttribute('stroke-linejoin','round');icon.setAttribute('aria-hidden','true');
      const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d','M3 6h18M9 6V4h6v2M5 6l1 14h12l1-14M10 10v6M14 10v6');icon.append(path);remove.append(icon);
      remove.disabled=busy||['running','waiting_page','waiting_confirmation','paused'].includes(item.status);
      remove.addEventListener('click',()=>void deleteConversation(item.taskId));
      row.append(button,remove);list.append(row);
    }
    $('history-empty').hidden=!!items.length;$('history-goal').textContent=(historyTask?.goal||'')+(historyTask?.images?.count?' · '+t('spImagesCount',historyTask.images.count):'');
    const messageList=$('timeline');
    if(historyOpen&&historyTask)$('history-messages').append(messageList);
    else $('conversation').insertBefore(messageList,$('important-notice'));
    $('history-messages').hidden=!historyTask;
    const fresh=!task||task.status==='ended';
    $('empty-state').hidden=!fresh;$('task').hidden=fresh;$('timeline').hidden=historyOpen?!historyTask:fresh;$('run-details').hidden=historyOpen?!historyTask:!task;
    $('goal').textContent=task?.goal||'';
    $('goal').title=task?.goal||'';
    // Load local thumbnails only; late reads must not populate another task or history view.
    const attached=task?.attachments||[];
    $('task-images').hidden=!attached.length;$('task-images-count').textContent=attached.length?t('spImagesCount',attached.length):'';
    $('task-images-text').replaceChildren(...attached.filter(a=>typeof a.text==='string'&&a.text).map(a=>{const p=document.createElement('p');p.textContent=t('spImageRecognized',a.text);return p;}));
    const preview=$('task-images-preview'),previewKey=JSON.stringify([task?.taskId,historyOpen,attached.map(a=>a.id)]);
    if(preview.dataset.key!==previewKey){
      preview.dataset.key=previewKey;preview.replaceChildren();
      if(!historyOpen&&attached.length)void Promise.resolve().then(()=>PageAgentAttachments.store().get(attached.map(a=>a.id))).then(rows=>{
        if(preview.dataset.key!==previewKey)return;
        preview.replaceChildren(...rows.filter(row=>/^data:image\/(png|jpeg|webp);base64,/.test(row.data)).map((row,i)=>{
          const img=document.createElement('img');img.src=row.data;img.alt=t('spImageAlt',i+1);return img;
        }));
      }).catch(()=>{});
    }
    const usage=task?.contextUsage;
    $('context-usage').textContent=usage?t('spContextUsage',usage.promptTokens,usage.cachedTokens??t('spNotReported')):(task?.contextPressure?t('spContextEstimate',task.contextPressure.tokens):'');
    $('context-panel').hidden=!task?.contextSummary;
    $('context-meta').textContent=task?.contextSummary?t('spContextMeta',task.contextSummary.through,new Date(task.contextSummary.updatedAt).toLocaleTimeString()):'';
    $('context-summary').replaceChildren();
    for(const [key,label] of Object.entries({completed:t('summaryCompleted'),remaining:t('summaryRemaining'),facts:t('summaryFacts'),failed:t('summaryFailed'),uncertain:t('summaryUncertain')})){
      const items=task?.contextSummary?.content?.[key]||[];
      if(items.length){const p=document.createElement('p');p.textContent=t('commonLabelValue',label,'\n'+items.join('\n'));p.style.whiteSpace='pre-wrap';$('context-summary').append(p);}
    }
    const activity={observe:t('activityObserve'),thinking:t('activityThinking'),executing:t('activityExecuting'),verifying:t('activityVerifying'),compacting:t('activityCompacting')};
    const active=task&&['running','waiting_page'].includes(task.status);
    $('progress').textContent=!fresh?t('spProgress',active?(task.status==='waiting_page'?(task.check?.kind==='delay'?t('spDelayWait'):t('statusWaitingPage')):activity[task.phase]||labels[task.status]):labels[task.status]||task.status,task.steps,task.prefs.maxSteps||t('spUnlimited')):t('spReady');
    $('verification').hidden=!task?.check&&!task?.lastOutcome;
    const deadline=task?.check?.deadline;
    $('waiting').textContent=task?.check?(task.check.kind==='delay'?t('spWaitingDelay',new Date(deadline).toLocaleTimeString()):t('spWaitingCheck',task.check.expected.length,new Date(deadline).toLocaleTimeString())):task?.lastOutcome?t('spLastOutcome',task.lastOutcome.status,task.lastOutcome.code):'';
    $('evidence').replaceChildren();
    for(const item of task?.lastOutcome?.evidence||[]){
      const p=document.createElement('p');p.textContent=t('spEvidence',item.kind,item.matched===true?t('spMatched'):item.matched===false?t('spMismatched'):t('commonUnknown'),item.code||'',JSON.stringify(item.target),JSON.stringify(item.expected),JSON.stringify(item.actual));$('evidence').append(p);
    }
    $('task-meta').textContent=task?t('spTaskMeta',task.taskId||'—',new Date(task.updatedAt||Date.now()).toLocaleTimeString()):'';
    const phases={observe:t('activityObserve'),thinking:t('phaseThinking'),executing:t('phaseExecuting'),verifying:t('phaseVerifying'),confirm:t('statusWaitingConfirmation'),compacting:t('activityCompacting'),idle:t('phaseIdle')};
    $('metrics').textContent=task?t('spMetrics',phases[task.phase]||task.phase||'—',task.metrics?.observations||0,task.metrics?.actions||0,task.metrics?.verifications||0)+(task.reason?t('spReasonCode',task.reason):''):'';
    $('export-diagnostics').hidden=!task||task.taskId!==current?.taskId||task.origin!==current?.origin;
    $('export-diagnostics').disabled=busy;
    const timingLabels={model:t('timingModel'),summary:t('timingSummary'),tool:t('timingTool')};
    for(const [kind,label] of Object.entries(timingLabels)){
      const timing=task?.metrics?.timings?.[kind];if(!timing)continue;
      const missing=Math.max(0,timing.attempts-timing.completed-timing.failed);
      $('metrics').textContent+=t('spTiming',label,timing.attempts,t('spSeconds',(timing.totalMs/1000).toFixed(2)),timing.lastMs===null?t('spNotReported'):t('spSeconds',(timing.lastMs/1000).toFixed(2)),timing.failed)+(missing?t('spUnreported',missing):'');
    }
    const records=task?.displayLog?.results||task?.results||[];
    $('record-count').textContent=records.length?t('spRecordCount',records.length):'';
    const results=$('results'),signature=JSON.stringify([task?.taskId,task?.contextSummary?.through,records]);
    if(results.dataset.signature!==signature){
      const expanded=new Set([...results.querySelectorAll('details[open]')].map(el=>el.dataset.index));
      results.dataset.signature=signature;results.replaceChildren();
      for(let index=records.length-1;index>=0;index--){
        const entry=records[index],card=document.createElement('article');card.className='step-card';
        const heading=document.createElement('h3');heading.textContent=t('spRecordHeading',(task.contextSummary?.through||0)+index+1,entry.action);card.append(heading);
        for(const [label,value] of [[t('spTarget'),entry.label],[t('spResultLabel'),typeof entry.result==='string'?entry.result:entry.outcome?.message],[t('spStatusLabel'),entry.outcome?`${entry.outcome.status} · ${entry.outcome.code}`:null]]){
          if(value){const p=document.createElement('p');p.textContent=t('commonLabelValue',label,value);card.append(p);}
        }
        const details=document.createElement('details'),summary=document.createElement('summary'),pre=document.createElement('pre');
        details.dataset.index=String(index);details.open=expanded.has(String(index));summary.textContent=t('spResultDetails');pre.textContent=JSON.stringify(entry,null,2);details.append(summary,pre);card.append(details);results.append(card);
      }
      if(!records.length){const p=document.createElement('p');p.className='hint';p.textContent=task?t('spNoResults'):t('spResultsHint');results.append(p);}
    }
    const timeline=$('timeline'),events=task?.displayLog?.events||task?.events||[];
    const messageSignature=JSON.stringify([task?.taskId,task?.goal,events,records,task?.pending,task?.check,task?.lastOutcome,task?.phase]);
    if(timeline.dataset.signature!==messageSignature){
      const expanded=new Set([...timeline.querySelectorAll('.tool-call[open]')].map(el=>el.dataset.callKey));
      timeline.dataset.signature=messageSignature;timeline.replaceChildren();$('event-log').replaceChildren();
      const successMessages=new Set(records.filter(r=>r.outcome?.status==='success').map(r=>r.result));
      let previousRole='user';
      const entries=events.map(e=>({time:e.time,event:e}));
      const shown=[];
      for(let i=0;i<records.length;i++){
        const record=records[i],id=record.outcome?.operationId,previous=id?shown.find(r=>r.entry.outcome?.operationId===id):null;
        // The final answer is already a chat message; its result record exists only as model-visible history.
        if(record.action==='done')continue;
        if(previous)previous.entry={...previous.entry,...record,action:previous.entry.action,request:record.request||previous.entry.request,time:previous.entry.time};
        else shown.push({entry:record,index:i});
      }
      // Records are chronological; one without a time (older builds) stays after its predecessor instead of jumping to the newest event.
      let lastTime=events[0]?.time??0;
      for(const {entry:record,index:i} of shown){
        const operationId=record.outcome?.operationId;
        const current=operationId&&operationId===task?.check?.operationId&&task.lastOutcome?{...record,outcome:task.lastOutcome}:record;
        const time=record.time??lastTime;lastTime=time;
        entries.push({time,entry:current,key:task?.taskId+':'+(operationId||((task?.contextSummary?.through||0)+i))});
      }
      if(task?.pending?.plan)entries.push({time:task.pending.time??Date.now(),entry:{action:task.pending.plan.action,request:task.pending.plan,label:task.pending.label,pending:true},key:task.taskId+':'+(task.pending.operationId||'pending')});
      if(!task?.pending&&task?.check?.request&&!records.some(r=>r.outcome?.operationId===task.check.operationId))entries.push({time:task.check.time??Date.now(),entry:{action:task.check.request.action,request:task.check.request,outcome:task.lastOutcome||{status:'pending',message:t('spWaitingReadonly')},label:t('spCurrentCheck')},key:task.taskId+':check'});
      entries.sort((a,b)=>a.time-b.time);
      for(const item of entries){
        if(item.entry){timeline.append(toolCard(item.entry,item.key,expanded));previousRole='tool';continue;}
        const e=item.event;
        const raw=document.createElement('p'),time=document.createElement('time');time.textContent=new Date(e.time).toLocaleTimeString();raw.append(time,document.createTextNode(e.text));$('event-log').prepend(raw);
        const user=e.text.startsWith('你：')||e.text.startsWith('你（补充指令）：');
        const text=user?e.text.replace(/^你(?:（补充指令）)?：/,''):e.text;
        if((user&&text.replace(/（附图 \d+ 张）$/, '').trim()===task.goal)||text==='任务已开始'||successMessages.has(text))continue;
        const role=user?'user':'assistant',message=document.createElement('div'),p=document.createElement('p');message.className='message '+role;
        if(!user&&previousRole!=='assistant'){const label=document.createElement('span');label.className='message-label';label.textContent='Page Agent';message.append(label);}
        p.textContent=text;message.append(p);timeline.append(message);previousRole=role;
      }
      if(follow)conversation.scrollTop=conversation.scrollHeight;
      conversation.dataset.taskId=task?.taskId||'';
    }
    $('task-plan').hidden=historyOpen||!task?.taskPlan?.length;
    $('task-plan-items').replaceChildren();
    for(const goal of task?.taskPlan||[]){
      const row=document.createElement('li'),state={pending:t('planPending'),active:t('planActive'),completed:t('planCompleted'),blocked:t('planBlocked')}[goal.status]||t('commonUnknown');
      row.textContent=t('commonLabelValue',state,goal.title)+(goal.verification&&goal.verification.status!=='success'?t('spPlanCheck',goal.verification.status):'');$('task-plan-items').append(row);
    }
    const question=!historyOpen&&task?.status==='paused'&&task.reason==='question'?task.question:null;
    $('choice-form').hidden=!question;
    if($('choice-form').dataset.questionId!==(question?.id||'')){
      $('choice-form').dataset.questionId=question?.id||'';$('choice-options').replaceChildren();$('choice-question').textContent=question?.text||'';
      for(const [index,text] of (question?.options||[]).entries()){const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.value=String(index);label.append(input,document.createTextNode(text));$('choice-options').append(label);}
    }
    $('choice-submit').disabled=busy;
    $('important-notice').hidden=historyOpen||!task?.notice;$('important-notice').textContent=task?.notice?t('spNotice',task.notice):'';
    $('confirmation').hidden=task?.status!=='waiting_confirmation';
    const pending=task?.pending;
    $('operation').textContent=pending?`${pending.plan.action} → ${pending.label}${pending.plan.value!==undefined?t('spOperationValue',String(pending.plan.value)):''}`:'';
    $('start').disabled=busy||tabId===null;
    for(const id of ['grant','grant-all'])$(id).disabled=busy||tabId===null||!tabOrigin;
    const ongoing=ongoingTask();
    $('goal-mode').setAttribute('aria-pressed',String(goalOn()));$('goal-mode').disabled=busy||tabId===null;$('goal-mode').title=t(goalOn()?'spGoalModeTitleOn':'spGoalModeTitle');
    // Listed with the task's approval notices under the goal, so only while a task is shown.
    $('goal-mode-notice').hidden=!goalOn()||historyOpen||$('task').hidden;$('goal-notice-off').disabled=busy||tabId===null;
    if(goalOn())$('goal-mode-confirm').hidden=true;
    $('goal-confirm-on').disabled=busy||tabId===null;
    $('attach').disabled=busy||adding||addingFiles||tabId===null;
    $('start').textContent=t('spSend');
    $('start').title=ongoing?t('spSendContinue'):t('spSendStart');
    $('instruction').placeholder=ongoing?t('spPlaceholderOngoing'):t('spPlaceholderNew');
    $('takeover').hidden=!task||['completed','ended'].includes(task.status)||task.reason==='user_takeover';
    $('takeover').disabled=busy;
    $('resume').textContent=task?.reason==='user_takeover'?t('spTakeoverDone'):t('spResume');
    $('stop').hidden=!task||!['running','waiting_page','waiting_confirmation'].includes(task.status);
    $('resume').hidden=!!current?.attachmentRequest||!!current?.fileRequest||!task||['running','waiting_page','ended'].includes(task.status)||task.reason==='script_approval'&&!!task.scriptRequest||task.reason==='real_input_approval'&&!!task.inputRequest;
    $('stop').disabled=!task||!['running','waiting_page','waiting_confirmation'].includes(task.status);
    $('resume').disabled=busy||!task||['running','waiting_page','ended'].includes(task.status);
    $('finish').disabled=busy||!current||current.status==='ended';
    $('clear').hidden=historyOpen&&(!historyTask||historyTask.taskId!==current?.taskId||historyTask.origin!==current?.origin);
    $('clear').disabled=busy||!current;$('approve').disabled=busy||!pending;
    // A decision card can appear while the conversation is scrolled elsewhere; bring each new one into view once.
    const prompt=[['attachment-approval',attachmentRequest?.id],['file-approval',fileRequest?.id],['frame-access',frameAccess?current.frameAccessRequest.url:null],['tab-access',tabRequest?.id],['script-approval',scriptRequest?.id],['input-approval',inputRequest?.id],['sensitive-confirmation',sensitiveRequest?.id],['choice-form',question?.id],['confirmation',task?.status==='waiting_confirmation'?pending?.operationId||'confirm':null],['browser-target',$('browser-target').hidden?null:current?.browserTarget]].find(([,key])=>key);
    const promptKey=prompt?prompt[0]+':'+prompt[1]:'';
    if(promptKey!==shownPrompt){shownPrompt=promptKey;if(prompt)$(prompt[0]).scrollIntoView?.({block:'end'});}
  }
  async function selectTab(useCurrent=false){
    const version=++selection,refreshVersion=++taskRefresh;
    try{
      let tab=(await chrome.tabs.query({active:true,currentWindow:true}))[0];
      if(!conversationKey&&Number.isInteger(tab?.windowId)){
        conversationKey='panelConversation:'+tab.windowId;
        try{
          const saved=(await chrome.storage.session?.get(conversationKey))?.[conversationKey];
          if(saved&&Number.isInteger(saved.tabId)){
            const existing=await send('task:get',{tabId:saved.tabId});
            if(version!==selection||refreshVersion!==taskRefresh)return;
            if(existing?.taskId===saved.taskId&&existing.status!=='ended'){
              tabId=existing.tabId??saved.tabId;task=existing;
              tabOrigin=existing.origin==='browser'?null:existing.origin;
              $('target').textContent=tabOrigin||'';$('target').title=tabOrigin||'';
              render();void refreshPermissions();return;
            }
          }
        }catch{ /* Closed conversations fall back to the current page. */ }
      }
      if(version!==selection)return;
      if(!useCurrent&&tabId!==null&&task&&task.status!=='ended'&&tab?.id!==tabId){$('use-current').hidden=true;return;}
      const nextId=tab?.id??null,nextOrigin=tab?.url&&['http:','https:'].includes(new URL(tab.url).protocol)?new URL(tab.url).origin:null;
      const value=nextId===null?null:await send('task:get',{tabId:nextId});
      if(version!==selection||refreshVersion!==taskRefresh)return;
      if(nextId!==tabId||nextOrigin!==tabOrigin){scopePending=false;refreshAfterAction=false;++historyRequest;historyTask=null;historyIndex=[];historyOpen=false;$('status').textContent='';}
      tabId=nextId;tabOrigin=nextOrigin;task=value;$('use-current').hidden=true;
      const title=tabOrigin?tab.title||t('spCurrentPage'):'',signature=JSON.stringify([title,tabOrigin]);
      if($('target').dataset.signature!==signature){
        $('target').dataset.signature=signature;$('target').replaceChildren();
        for(const [text,className] of (tabOrigin?[[title,'site-title'],[tabOrigin,'site-origin']]:[])){
          const line=document.createElement('span');line.className=className;line.textContent=text;$('target').append(line);
        }
        $('target').title=tabOrigin?`${title} · ${tabOrigin}`:'';
      }
      if(!tab?.url)$('status').textContent=t('spTabUnreadable');
      render();void refreshPermissions();
    }catch(e){if(version===selection)$('status').textContent=e.message;}
  }
  async function action(type,extra,draft){
    if(tabId===null||busy)return;
    const target=tabId,previousDraft=$('instruction').value;busy=true;render();$('status').textContent='';
    try{
      const value=await send(type,extra);
      if(tabId===target){task=value;historyTask=null;historyIndex=[];}
      if(type==='task:finish'&&tabId===target){historyOpen=false;if($('instruction').value===previousDraft)$('instruction').value='';$('instruction').focus?.();}
      if(type==='task:submit'&&tabId===target){historyOpen=false;if($('instruction').value===draft)$('instruction').value='';}
      if(type==='task:submit'&&extra?.files){const sent=new Set(extra.files);fileDrafts=fileDrafts.filter(f=>!sent.has(f.id));}
      // Sent images now belong to the task; only drafts added meanwhile stay in the composer.
      if(type==='task:submit'&&extra?.attachments){const sent=new Set(extra.attachments);drafts=drafts.filter(item=>!sent.has(item.id));renderDrafts();}
    }
    catch(e){$('status').textContent=e.message;}
    finally{busy=false;render();if(refreshAfterAction&&!scopePending){refreshAfterAction=false;void refreshTask();}}
  }
  for(const [id,allow,scope] of [['attachment-approve',true,'once'],['attachment-approve-task',true,'task'],['attachment-reject',false,'once']])$(id).addEventListener('click',()=>{if(task?.attachmentRequest)void action('task:attachment-approval',{taskId:task.taskId,requestId:task.attachmentRequest.id,allow,scope});});
  $('attachment-revoke').addEventListener('click',()=>{if(task?.attachmentApproval)void action('task:attachment-revoke',{taskId:task.taskId});});
  for(const [id,allow,scope] of [['script-approve',true,'once'],['script-approve-task',true,'task'],['script-reject',false,'once']])$(id).addEventListener('click',()=>{if(task?.scriptRequest)void action('task:script-approval',{taskId:task.taskId,requestId:task.scriptRequest.id,allow,scope});});
  $('script-revoke').addEventListener('click',()=>{if(task?.scriptApproval)void action('task:script-revoke',{taskId:task.taskId});});
  for(const [id,allow,scope] of [['input-approve',true,'once'],['input-approve-task',true,'task'],['input-reject',false,'once']])$(id).addEventListener('click',()=>{if(task?.inputRequest)void action('task:input-approval',{taskId:task.taskId,requestId:task.inputRequest.id,allow,scope});});
  $('input-revoke').addEventListener('click',()=>{if(task?.inputApproval)void action('task:input-revoke',{taskId:task.taskId});});
  for(const [id,allow] of [['tab-access-allow',true],['tab-access-deny',false]])$(id).addEventListener('click',()=>{if(task?.tabRequest)void action('task:tab-access',{taskId:task.taskId,requestId:task.tabRequest.id,allow});});
  for(const [id,allow] of [['sensitive-allow',true],['sensitive-deny',false]])$(id).addEventListener('click',()=>{if(task?.sensitiveRequest)void action('task:sensitive-access',{taskId:task.taskId,requestId:task.sensitiveRequest.id,allow});});
  function editScope(action,origin,continueTask=false,rememberFrame=false){
    if(busy||!task||!Number.isSafeInteger(task.scopeRevision))return;
    const target=tabId,taskId=task.taskId,expectedRevision=task.scopeRevision,view=selection,draft=$('scope-origin').value;
    let permission;
    try{permission=action==='add'?chrome.permissions.request({origins:[origin+'/*']}):Promise.resolve(true);}catch(error){$('scope-status').textContent=error.message;return;}
    busy=true;render();$('scope-status').textContent='';
    void (async()=>{
      try{
        if(!await permission)throw new Error(t('spScopeCanceled'));
        if(view!==selection||target!==tabId||task?.taskId!==taskId||task.scopeRevision!==expectedRevision)throw new Error(t('spScopeTaskChanged'));
        let value=await send('task:scope-change',{tabId:target,taskId,expectedRevision,origin,action,...(rememberFrame?{rememberFrame:true}:{})});
        if(continueTask){const remembered=value.rememberedFrameOrigins;value=await send('task:resume',{tabId:target});if(remembered)value={...value,rememberedFrameOrigins:remembered};}
        if(view===selection&&target===tabId){task=value;$('scope-status').textContent=continueTask?t('spScopeContinued'):t('spScopeUpdated');if(action==='add'&&$('scope-origin').value===draft)$('scope-origin').value='';}
      }catch(error){if(view===selection)$('scope-status').textContent=error.message;}
      finally{busy=false;render();if(refreshAfterAction&&!scopePending){refreshAfterAction=false;void refreshTask();}void refreshPermissions();}
    })();
  }
  $('use-current').addEventListener('click',()=>void selectTab(true));
  $('browser-target-open').addEventListener('click',()=>{if(task?.browserTarget)editScope('add',new URL(task.browserTarget).origin,true);});
  $('scope-form').addEventListener('submit',event=>{
    event.preventDefault();const raw=$('scope-origin').value.trim();
    try{const url=new URL(raw);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hostname.includes('*')||url.pathname!=='/'||url.search||url.hash||raw.length>300)throw new Error(t('spScopeInvalid'));editScope('add',url.origin);}
    catch(error){$('scope-status').textContent=error.message;}
  });
  $('scope-origins').addEventListener('click',event=>{const origin=event.target.dataset?.origin;if(origin)editScope('remove',origin);});
  let memberView=null,memberRequest=0;
  const memberKinds={initial:t('memberInitial'),user_joined:t('memberUserJoined'),task_created:t('memberTaskCreated')};
  function renderMembers(){
    const list=$('member-list'),select=$('member-candidate');list.replaceChildren();select.replaceChildren();
    const usable=memberView&&memberView.taskId===task?.taskId;$('member-form').hidden=!usable;if(!usable)return;
    for(const member of memberView.members){
      const li=document.createElement('li'),label=document.createElement('span');
      label.textContent=[member.tabRef,memberKinds[member.kind]||member.kind,member.active?t('spActiveMember'):'',member.open?(member.title||t('spUntitled'))+' · '+(member.origin||t('spNotWebpage')):t('spClosed'),member.open&&member.origin&&!member.authorized?t('spSiteNotAllowed'):''].filter(Boolean).join(' · ');li.append(label);
      if(!member.active){const button=document.createElement('button');button.type='button';button.textContent=t('spRemove');button.dataset.tabRef=member.tabRef;button.disabled=busy;li.append(button);}
      list.append(li);
    }
    for(const candidate of memberView.candidates){
      const option=document.createElement('option');option.value=String(candidate.tabId);option.disabled=candidate.occupied;
      option.textContent=(candidate.title||t('spUntitled'))+' · '+candidate.origin+(candidate.occupied?' · '+t('spOccupied'):candidate.authorized?'':' · '+t('spSiteNotAllowed'));select.append(option);
    }
    $('member-add').disabled=busy||!memberView.candidates.some(candidate=>!candidate.occupied);
  }
  async function loadMembers(){
    if(tabId===null||!task?.taskId)return;
    const target=tabId,taskId=task.taskId,view=selection,version=++memberRequest;
    try{const value=await send('task:members',{tabId:target,taskId});if(view!==selection||target!==tabId||version!==memberRequest||task?.taskId!==taskId)return;memberView=value;renderMembers();}
    catch(error){if(view===selection&&version===memberRequest)$('member-status').textContent=error.message;}
  }
  async function editMembers(extra,done){
    if(busy||!memberView||memberView.taskId!==task?.taskId)return;
    const target=tabId,view=selection;busy=true;render();renderMembers();$('member-status').textContent='';
    try{
      const value=await send('task:member-change',{tabId:target,taskId:memberView.taskId,expectedMembersRevision:memberView.membersRevision,...extra});
      if(view===selection&&target===tabId){$('member-status').textContent=done;if(value?.taskId===task?.taskId)task=value;}
    }catch(error){if(view===selection)$('member-status').textContent=error.message;}
    finally{busy=false;render();if(view===selection&&target===tabId)await loadMembers();}
  }
  $('members-refresh').addEventListener('click',()=>void loadMembers());
  $('member-form').addEventListener('submit',event=>{event.preventDefault();const id=Number($('member-candidate').value);if(Number.isInteger(id))void editMembers({action:'join',memberTabId:id},t('spMemberJoined'));});
  $('member-list').addEventListener('click',event=>{const ref=event.target.dataset?.tabRef;if(ref)void editMembers({action:'remove',tabRef:ref},t('spMemberRemoved'));});
  $('chat').addEventListener('submit',e=>{e.preventDefault();const draft=$('instruction').value;if(!draft.trim())return;if(addingFiles){$('status').textContent=t('spFileBusy');return;}if(adding){$('status').textContent=t('spImageBusy');return;}void action('task:submit',{goal:draft.trim(),browserWide:true,goalMode:goalOn(),...(fileDrafts.length?{files:fileDrafts.map(f=>f.id)}:{}),...(drafts.length?{attachments:drafts.map(item=>item.id)}:{})},draft);});
  const U=globalThis.PageAgentUploadFiles,uploadStore=U?.createStore(chrome);
  let fileDrafts=[],addingFiles=false;
  function renderFileList(id,files,claimed){
    // Image upload copies are represented by their thumbnail, not a second attachment row.
    const imageIds=new Set((claimed?[]:drafts).map(image=>'file_'+image.id));
    files=files.filter(file=>!imageIds.has(file.id));
    const box=$(id);box.hidden=!files.length;box.replaceChildren();
    for(const file of files){
      const li=document.createElement('li'),label=document.createElement('span'),button=document.createElement('button');
      label.textContent=`${file.name} · ${file.type||t('spFileUnknownType')} · ${file.size} B`;
      button.type='button';button.textContent=t('spFileRemove');button.setAttribute('aria-label',t('spFileRemove')+': '+file.name);button.disabled=busy||addingFiles||historyOpen||claimed&&task?.status==='ended';
      button.addEventListener('click',()=>{if(claimed){if(task)void action('task:file-remove',{taskId:task.taskId,id:file.id});}else void removeFileDraft(file.id);});
      li.append(label,button);box.append(li);
    }
  }
  async function removeFileDraft(id){
    if(busy||addingFiles)return;
    addingFiles=true;render();
    try{await uploadStore.removeDraft(id);fileDrafts=fileDrafts.filter(f=>f.id!==id);}catch{$('status').textContent=t('spFileFailed');}
    finally{addingFiles=false;render();}
  }
  async function addFiles(files){
    if(!uploadStore||busy||addingFiles||!files.length)return;
    addingFiles=true;$('status').textContent='';render();
    try{
      for(const file of files){
        const attached=ongoingTask()?task.files||[]:[];
        if(fileDrafts.length+attached.length>=U.PER_TASK||file.size>U.MAX_BYTES||fileDrafts.concat(attached).reduce((n,f)=>n+f.size,0)+file.size>U.MAX_TOTAL_BYTES){$('status').textContent=t('spFileLimit');break;}
        const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(reader.error);reader.onabort=()=>reject(new Error('aborted'));reader.readAsDataURL(file);});
        const item=await uploadStore.putDraft({id:'file_'+crypto.randomUUID().replace(/-/g,''),name:file.name,type:file.type,size:file.size,lastModified:file.lastModified,data});
        fileDrafts.push(item);
      }
    }catch{$('status').textContent=t('spFileFailed');}finally{addingFiles=false;render();}
  }
  $('file-revoke').addEventListener('click',()=>{if(task?.fileApproval)void action('task:file-revoke',{taskId:task.taskId});});
  for(const [id,allow,scope] of [['file-approve',true,'once'],['file-approve-task',true,'task'],['file-reject',false,'once']])$(id).addEventListener('click',()=>{if(task?.fileRequest)void action('task:file-approval',{taskId:task.taskId,requestId:task.fileRequest.id,allow,scope});});
  // Task images: compressed and stored as drafts in IndexedDB here; only their ids go with the next send.
  const A=globalThis.PageAgentAttachments;let drafts=[],adding=false;
  const imageRoom=()=>A.PER_TASK-drafts.length-(ongoingTask()?task.attachments?.length||0:0);
  function renderDrafts(){
    const box=$('drafts');box.replaceChildren();box.hidden=!drafts.length;
    drafts.forEach((item,i)=>{
      const wrap=document.createElement('span'),img=document.createElement('img'),remove=document.createElement('button');
      wrap.className='draft';img.src=item.data;img.alt=t('spImageAlt',i+1);
      remove.type='button';remove.textContent='×';remove.title=t('spImageRemove',i+1);remove.setAttribute('aria-label',t('spImageRemove',i+1));
      remove.addEventListener('click',()=>void discardDraft(item.id));wrap.append(img,remove);box.append(wrap);
    });
  }
  async function addImages(files){
    if(!A||adding||!files.length)return;adding=true;$('status').textContent='';
    try{
      for(const file of files){
        if(imageRoom()<=0){$('status').textContent=t('spImageLimit',A.PER_TASK);break;}
        const problem=A.check(file);if(problem){$('status').textContent=t(problem);continue;}
        let image;try{image=await A.compress(file);}catch{$('status').textContent=t('spImageDecode');continue;}
        const id=A.newId();
        try{await A.store().put({id,...image});}catch{$('status').textContent=t('spImageSaveFailed');continue;}
        let uploadId=null;
        if(uploadStore){
          try{
            const data=image.data.split(',')[1],size=Math.floor(data.length*3/4)-(data.endsWith('==')?2:data.endsWith('=')?1:0);
            const item=await uploadStore.putDraft({id:'file_'+id,name:'image-'+(drafts.length+1)+'.jpg',type:'image/jpeg',size,lastModified:Date.now(),data});
            uploadId=item.id;fileDrafts.push(item);
          }catch{$('status').textContent=t('spFileFailed');await A.store().discard(id);continue;}
        }
        drafts.push({id,data:image.data,uploadId});renderDrafts();
      }
    }finally{adding=false;render();}
  }
  async function discardDraft(id){const uploadId=drafts.find(item=>item.id===id)?.uploadId;if(uploadId){await uploadStore.removeDraft(uploadId);fileDrafts=fileDrafts.filter(f=>f.id!==uploadId);}drafts=drafts.filter(item=>item.id!==id);renderDrafts();try{await A.store().discard(id);}catch{ /* pruned after a day */ }}
  async function addAttachments(files){
    if(busy||adding||addingFiles||!files.length)return;
    const isImage=file=>file.type.startsWith('image/');
    const images=files.filter(isImage);
    if(images.length)await addImages(images);
    await addFiles(files.filter(file=>!isImage(file)));
  }
  if(A){
    $('attach').hidden=false;
    $('attach').addEventListener('click',()=>$('image-file').click());
    $('image-file').addEventListener('change',()=>{const files=Array.from($('image-file').files||[]);$('image-file').value='';void addAttachments(files);});
    $('instruction').addEventListener('paste',e=>{const {files}=A.fromTransfer(e.clipboardData);if(!files.length)return;e.preventDefault();void addAttachments(files);});
    $('composer').addEventListener('dragover',e=>{e.preventDefault();$('composer').classList.add('dragging');});
    $('composer').addEventListener('dragleave',()=>$('composer').classList.remove('dragging'));
    $('composer').addEventListener('drop',e=>{e.preventDefault();$('composer').classList.remove('dragging');const {files,url}=A.fromTransfer(e.dataTransfer);if(url){$('status').textContent=t('spImageUrl');return;}void addAttachments(files);});
  }
  // Turning goal mode on also gets run_script and chrome.debugger ready, since goal mode runs them without per-action
  // approval: ask for the optional userScripts permission inside this click (user gesture), turn on the real input &
  // screenshots switch (storage.local debuggerEnabled), then hint once if Chrome's "Allow User Scripts" toggle is off.
  // Turning goal mode off keeps both.
  const S=globalThis.PageAgentScriptTools;let scriptsGranted=null;
  function setupHint(part,shown){$(part).hidden=!shown;$('script-setup').hidden=$('script-toggle-setup').hidden;}
  async function refreshScripts(){
    if(!S)return null;let state={permission:false,api:false,available:false};
    try{state=await S.status(chrome);}catch{ /* treated as unavailable */ }
    scriptsGranted=state.permission;if(state.available)setupHint('script-toggle-setup',false);return state;
  }
  function prepareScripts(){
    if(!S)return;let request=true;
    if(scriptsGranted!==true)try{request=chrome.permissions.request({permissions:[S.permission]});}catch{request=false;}
    void Promise.resolve(request).catch(()=>false).then(()=>refreshScripts()).then(state=>{if(goalMode&&state?.permission&&!state.available)setupHint('script-toggle-setup',true);});
  }
  $('script-setup-open').addEventListener('click',()=>{void Promise.resolve(chrome.tabs.create({url:'chrome://extensions/?id='+chrome.runtime.id})).catch(()=>{});});
  $('script-setup-close').addEventListener('click',()=>setupHint('script-toggle-setup',false));
  // The toggle is flipped in another tab: re-check when the panel becomes visible again.
  document.addEventListener('visibilitychange',()=>{if(!$('script-setup').hidden&&document.visibilityState!=='hidden')void refreshScripts();});
  globalThis.addEventListener?.('focus',()=>{if(!$('script-setup').hidden)void refreshScripts();});
  // Goal mode runs scripts and real input without asking, so turning it on needs an explicit confirm; the confirm
  // click is the user gesture for the userScripts request. Turning it off never asks.
  function setGoalMode(on){
    if(busy)return;goalMode=on;$('goal-mode-confirm').hidden=true;
    if(goalMode)prepareScripts();else setupHint('script-toggle-setup',false);
    void chrome.storage.local?.set(goalMode?{goalMode,debuggerEnabled:true}:{goalMode})?.catch(()=>{});
    if(ongoingTask()&&task.goalMode!==goalMode)void action('task:goal-mode',{taskId:task.taskId,enabled:goalMode});else render();
  }
  $('goal-mode').addEventListener('click',()=>{if(busy)return;if(goalMode)setGoalMode(false);else $('goal-mode-confirm').hidden=!$('goal-mode-confirm').hidden;});
  $('goal-confirm-on').addEventListener('click',()=>setGoalMode(true));
  $('goal-confirm-cancel').addEventListener('click',()=>{$('goal-mode-confirm').hidden=true;});
  $('goal-notice-off').addEventListener('click',()=>{if(goalMode)setGoalMode(false);});
  async function loadGoalMode(){
    try{const value=(await chrome.storage.local.get('goalMode')).goalMode;goalMode=value===true;render();}catch{}
  }
  $('instruction').addEventListener('compositionstart',()=>{composing=true;});
  $('instruction').addEventListener('compositionend',()=>{composing=false;});
  $('instruction').addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&!composing&&e.keyCode!==229){e.preventDefault();$('chat').requestSubmit();}
  });
  for(const [id,type] of Object.entries({takeover:'task:takeover',stop:'task:stop',resume:'task:resume',finish:'task:finish',clear:'task:clear'}))$(id).addEventListener('click',()=>void action(type));
  $('choice-form').addEventListener('submit',e=>{e.preventDefault();const indices=[...$('choice-options').querySelectorAll('input')].filter(n=>n.checked).map(n=>Number(n.value));if(!indices.length){$('status').textContent=t('spChooseOne');return;}void action('task:choose',{taskId:task?.taskId,questionId:task?.question?.id,indices});});
  $('export-diagnostics').addEventListener('click',async()=>{
    const target=tabId,identity=task?.taskId;if(!identity)return;
    try{
      const value=await send('task:diagnostics',{taskId:identity});
      if(target!==tabId||identity!==task?.taskId)return;
      const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
      try{const link=document.createElement('a');link.href=url;link.download='page-agent-diagnostics-'+Date.now()+'.json';link.click();}finally{URL.revokeObjectURL(url);}
      $('status').textContent=t('spDiagnosticsExported');
    }catch(error){$('status').textContent=error.message||t('spDiagnosticsFailed');}
  });
  $('approve').addEventListener('click',()=>void action('task:approve',{taskId:task?.taskId}));
  async function loadHistory(){
    const request=++historyRequest,target=tabId;
    try{const value=await send('task:history');if(request!==historyRequest||target!==tabId||!historyOpen)return;historyIndex=Array.isArray(value)?value:[];render();}
    catch(e){if(request===historyRequest&&target===tabId)$('status').textContent=e.message;}
  }
  function siteLabel(item){
    let site=t('spNotWebpage');
    if(item.origin&&item.origin!=='browser')try{site=new URL(item.origin).host;}catch{site=item.origin;}
    const extra=(item.origins||[]).filter(origin=>origin!==item.origin).length;
    return extra?site+' +'+extra:site;
  }
  async function deleteConversation(taskId){
    const target=tabId;
    try{
      await send('task:history-delete',{taskId});if(target!==tabId)return;
      if(historyTask?.taskId===taskId)historyTask=null;
      if(task?.taskId===taskId)task=null;
      $('status').textContent=t('spHistoryDeleted');
    }catch(e){if(target===tabId)$('status').textContent=e.message;}
    if(historyOpen&&target===tabId)void loadHistory();
  }
  async function openConversation(taskId){
    const request=++historyRequest,target=tabId;
    try{const value=await send('task:history-get',{taskId});if(request!==historyRequest||target!==tabId||!historyOpen)return;listScroll=$('history-view').scrollTop;historyTask=value;$('run-details').open=true;render();$('history-view').scrollTop=0;}
    catch(e){if(request===historyRequest&&target===tabId)$('status').textContent=e.message;}
  }
  function showHistory(open){++historyRequest;historyOpen=open;historyTask=null;render();if(open){$('history-view').scrollTop=0;void loadHistory();}}
  $('history').addEventListener('click',()=>showHistory(!historyOpen));
  // From one opened conversation, Back returns to the list where the user left it.
  $('history-back').addEventListener('click',()=>{if(!historyTask)return showHistory(false);++historyRequest;historyTask=null;render();$('history-view').scrollTop=listScroll;});
  $('settings').addEventListener('click',()=>void chrome.runtime.openOptionsPage());
  function authorize(all){
    if(busy||!tabOrigin||tabId===null)return;
    const id=tabId,origin=tabOrigin;
    busy=true;render();
    // Request directly from this gesture, before any awaited messages.
    const grant=chrome.permissions.request({origins:all?['http://*/*','https://*/*']:[origin+'/*']});
    void (async()=>{
      try{
        if(!await grant)throw new Error(t('spGrantCanceled'));
        await send('task:connect',{tabId:id});
        if(tabId===id)$('status').textContent=all?t('spGrantedAll'):t('spGrantedSite');
      }catch(e){if(tabId===id)$('status').textContent=e.message;}
      finally{busy=false;render();void refreshPermissions();}
    })();
  }
  $('grant').addEventListener('click',()=>authorize(false));
  $('grant-all').addEventListener('click',()=>authorize(true));
  chrome.permissions.onAdded.addListener(()=>{void refreshPermissions();void refreshScripts();});
  chrome.permissions.onRemoved.addListener(()=>{void refreshPermissions();void refreshScripts();});
  chrome.tabs.onActivated.addListener(()=>void selectTab());
  chrome.tabs.onUpdated.addListener((id,change)=>{
    if(id===tabId&&(change.url||change.status==='complete'))void selectTab();
  });
  async function loadInputLimit(){
    try{const value=await send('agentPreferences');if(Number.isInteger(value?.inputChars)&&value.inputChars>0)$('instruction').setAttribute('maxlength',String(value.inputChars));}catch{}
  }
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&changes.goalMode){goalMode=changes.goalMode.newValue===true;render();}
    if(area==='local'&&changes.agentPreferences){void loadInputLimit();return;}
    if(area!=='session'||tabId===null)return;
    const registry=changes.taskRegistry;
    if(registry){
      const before=registry.oldValue||{},after=registry.newValue||{};
      const relevant=before.pending?.tabId===tabId||after.pending?.tabId===tabId||JSON.stringify(before.bindings?.[tabId])!==JSON.stringify(after.bindings?.[tabId]);
      if(relevant){scopePending=after.pending?.tabId===tabId;if(scopePending){++taskRefresh;return;}invalidateTask();return;}
    }
    if(!scopePending&&task?.taskId&&changes['taskRoot:'+task.taskId])invalidateTask();
  });
  void loadInputLimit();void loadGoalMode();void refreshScripts();
  void selectTab();
})();
