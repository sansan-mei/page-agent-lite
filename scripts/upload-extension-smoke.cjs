'use strict';
// Real unpacked MV3 extension + loopback model/upload server; isolated temporary profile.
// The side panel document is opened in a tab; native side-panel placement/permission prompts are not tested.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const http=require('node:http');
const crypto=require('node:crypto');
const {chromium}=require('playwright');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
async function poll(fn,label,ms=20000){const until=Date.now()+ms;while(Date.now()<until){const value=await fn();if(value)return value;await new Promise(r=>setTimeout(r,80));}throw new Error('Timed out: '+label);}
(async()=>{
 const fixture=Buffer.alloc(2*1024*1024);for(let i=0;i<fixture.length;i++)fixture[i]=(i*37+(i>>>8))&255;
 const received=[],modelPayloads=[],errors=[];let requests=0,context,temp,permitRetry=false;
 const server=http.createServer(async(req,res)=>{
  try{
   if(req.method==='GET'&&req.url==='/fixture'){
    res.setHeader('Content-Type','text/html');res.end(`<!doctype html><title>Upload integration fixture</title><file-uploader style="display:contents"><button role="menuitem" aria-label="Upload binary" onclick="document.querySelector('input').click()">Upload binary</button><input hidden type="file" name="fixture" accept=".bin"></file-uploader><p id="status">Waiting</p><script>window.uploadEvents=[];const input=document.querySelector('input');input.addEventListener('input',()=>uploadEvents.push('input'));input.addEventListener('change',async()=>{uploadEvents.push('change');const form=new FormData();form.append('fixture',input.files[0]);const response=await fetch('/upload',{method:'POST',body:form});document.querySelector('#status').textContent=response.ok?'Upload received':'Upload failed';});</script>`);return;
   }
   if(req.method==='POST'&&req.url==='/upload'){
    requests++;const parts=[];for await(const chunk of req)parts.push(chunk);const raw=Buffer.concat(parts);
    const form=await new Response(raw,{headers:{'Content-Type':req.headers['content-type']}}).formData(),file=form.get('fixture');
    assert.ok(['fixture.bin','later.bin'].includes(file.name));assert.equal(file.type,'application/octet-stream');const bytes=Buffer.from(await file.arrayBuffer());assert.deepEqual(bytes,file.name==='later.bin'?Buffer.from('new'):fixture);
    received.push({size:bytes.length,sha256:hash(bytes)});res.end('ok');return;
   }
   if(req.method==='POST'&&req.url==='/v1/chat/completions'){
    const chunks=[];for await(const chunk of req)chunks.push(chunk);const body=JSON.parse(Buffer.concat(chunks).toString());
    const user=body.messages.findLast(m=>m.role==='user');const input=typeof user?.content==='string'?user.content:'';
    let task;try{task=JSON.parse(input);}catch{}
    let plan={action:'pause',reply:'Fixture finished',pauseReason:'user'};
    if(task?.page&&task.files?.length){
     modelPayloads.push(task);assert.ok(!input.includes(fixture.subarray(0,4096).toString('base64')),'model never sees binary bytes');
     const target=task.page.elements.find(e=>e.type==='file'),file=task.files.at(-1);
     if(!target.files?.some(selected=>selected.name===file.name)&&(permitRetry||!task.results?.some(r=>r.action==='upload_file')))plan={action:'upload_file',id:target.id,value:[file.id],reply:'Upload fixture binary'};
    }
    const {action,...args}=plan;
    const message=body.tools?{role:'assistant',content:null,tool_calls:[{id:'call_upload',type:'function',function:{name:action,arguments:JSON.stringify(args)}}]}:{role:'assistant',content:JSON.stringify(plan)};
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({id:'fixture',choices:[{index:0,message,finish_reason:body.tools?'tool_calls':'stop'}],usage:{prompt_tokens:10,completion_tokens:10}}));return;
   }
   res.writeHead(404);res.end();
  }catch(error){errors.push(error);res.writeHead(500);res.end('Fixture assertion failed');}
 });
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin='http://127.0.0.1:'+server.address().port;
  temp=await fs.mkdtemp(path.join(os.tmpdir(),'page-agent-upload-'));const extension=path.join(temp,'extension');await fs.cp(path.join(__dirname,'../extension'),extension,{recursive:true});
  const manifest=JSON.parse(await fs.readFile(path.join(extension,'manifest.json'),'utf8'));manifest.host_permissions=['http://127.0.0.1/*'];await fs.writeFile(path.join(extension,'manifest.json'),JSON.stringify(manifest));
  const fixturePath=path.join(temp,'fixture.bin');await fs.writeFile(fixturePath,fixture);
  context=await chromium.launchPersistentContext(path.join(temp,'profile'),{channel:'chromium',headless:true,executablePath:process.env.PAGE_AGENT_CHROMIUM,args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`]});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:20000});const extensionId=new URL(worker.url()).hostname;
  assert.match(extensionId,/^[a-z]{32}$/);
  const options=await context.newPage();await options.goto(`chrome-extension://${extensionId}/options.html`);
  await options.locator('#save-settings').waitFor();await poll(()=>options.locator('#save-settings').isEnabled(),'settings ready');
  await options.locator('#endpoint').fill(origin+'/v1');await options.locator('#model').fill('upload-stub');await options.locator('#key').fill('local-fixture-not-a-secret');await options.locator('#save-settings').click();
  await poll(async()=> (await worker.evaluate(()=>chrome.storage.local.get('config'))).config?.model==='upload-stub','settings saved');
  const page=await context.newPage();await page.goto(origin+'/fixture');const panel=await context.newPage();await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);await page.bringToFront();
  const tabId=await worker.evaluate(async url=>(await chrome.tabs.query({})).find(t=>t.url===url).id,origin+'/fixture');
  const command=(type,extra={})=>panel.evaluate(m=>chrome.runtime.sendMessage(m),{type,tabId,...extra});
  await poll(async()=> (await panel.locator('#target').textContent()).includes(origin),'panel targets fixture');
  // Observe the real persisted checkpoint immediately before the real content message is sent.
  // No fake reply, file mutation, injected approval, or side effect bypass.
  await worker.evaluate(()=>{
   globalThis.uploadCheckpoints=[];const original=chrome.tabs.sendMessage.bind(chrome.tabs);
   chrome.tabs.sendMessage=async(...args)=>{
    const m=args[1];if(m?.type==='agent:execute'&&m.plan?.action==='upload_file'){
     const all=await chrome.storage.session.get(null),root=Object.entries(all).find(([key,t])=>key.startsWith('taskRoot:')&&t.pending?.operationId===m.operationId)?.[1];
     uploadCheckpoints.push(root?{phase:root.phase,taskId:root.taskId,pending:root.pending,files:root.files}:null);
    }
    return original(...args);
   };
  });
  assert.equal(await panel.locator('#upload-files').count(),0);
  assert.equal(await panel.locator('#attach').isVisible(),true);
  const previewPath=path.join(temp,'preview.png');
  const preview=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=canvas.height=2;return canvas.toDataURL('image/png').split(',')[1];});
  await fs.writeFile(previewPath,Buffer.from(preview,'base64'));
  await panel.locator('#image-file').setInputFiles([previewPath,fixturePath]);
  await panel.locator('#drafts img').waitFor();
  await poll(()=>panel.locator('#attach').isEnabled(),'mixed attachment picker ready');
  assert.equal(await panel.locator('#drafts img').count(),1);
  await panel.locator('#drafts button').click();
  await poll(async()=> (await panel.locator('#file-drafts').textContent()).includes('fixture.bin'),'file draft ready');
  await panel.locator('#instruction').fill('Upload the attached fixture file');await panel.locator('#start').click();
  await panel.locator('#file-approval').waitFor({state:'visible',timeout:20000});
  assert.equal(requests,0);assert.equal(await page.locator('input').evaluate(n=>n.files.length),0);assert.deepEqual(await page.evaluate(()=>uploadEvents),[]);
  const held=(await command('task:get')).value;assert.equal(held.reason,'file_approval');assert.equal(held.files.length,1);assert.ok(!JSON.stringify(held).includes(fixture.subarray(0,4096).toString('base64')));
  const output=process.env.PAGE_AGENT_SMOKE_OUTPUT?path.resolve(process.env.PAGE_AGENT_SMOKE_OUTPUT):path.resolve(__dirname,'../tests/browser-output');await fs.mkdir(output,{recursive:true});await panel.setViewportSize({width:390,height:900});await panel.locator('#file-approval').scrollIntoViewIfNeeded();await panel.screenshot({path:path.join(output,'upload-approval-narrow.png'),fullPage:true});assert.equal(await panel.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'narrow panel has no horizontal overflow');
  assert.ok((await panel.locator('#file-destination').textContent()).includes(origin));assert.ok((await panel.locator('#file-request-names').textContent()).includes('fixture.bin'));
  await panel.locator('#file-reject').click();
  await poll(async()=>{const t=(await command('task:get')).value;return !t.fileRequest&&t.results?.some(r=>r.code==='FILE_UPLOAD_DENIED'||r.outcome?.code==='FILE_UPLOAD_DENIED');},'rejection recorded');
  assert.equal(requests,0);assert.equal(await page.locator('input').evaluate(n=>n.files.length),0);
  permitRetry=true;await poll(()=>panel.locator('#start').isEnabled(),'composer ready');await panel.locator('#instruction').fill('Try uploading the attached fixture again');await panel.locator('#start').click();
  await panel.locator('#file-approval').waitFor({state:'visible',timeout:20000});assert.equal(requests,0);
  await panel.locator('#file-approve-task').click();await poll(()=>received.length===1,'multipart upload received');
  await poll(async()=> (await page.locator('#status').textContent())==='Upload received','server acknowledgement');
  await poll(async()=>{const t=(await command('task:get')).value;return t.status==='paused'&&t.reason==='model'&&t.results?.some(r=>r.action==='upload_file'&&r.outcome?.dispatch==='sent');},'stub pauses after successful upload');
  const checkpoints=await worker.evaluate(()=>uploadCheckpoints);assert.equal(checkpoints.length,1);assert.equal(checkpoints[0].phase,'executing');assert.equal(checkpoints[0].pending.fileApproved,true);assert.deepEqual(checkpoints[0].pending.plan.value,[held.files[0].id]);
  assert.ok(!JSON.stringify(checkpoints).includes(fixture.subarray(0,4096).toString('base64')));assert.deepEqual(await page.evaluate(()=>uploadEvents),['input','change']);assert.equal(requests,1);assert.ok(modelPayloads.length>=2);assert.equal(errors.length,0,errors.map(e=>e.message).join(';'));
  assert.equal(await panel.locator('#file-grant').isVisible(),true);
  const laterPath=path.join(temp,'later.bin');await fs.writeFile(laterPath,Buffer.from('new'));
  await panel.locator('#image-file').setInputFiles(laterPath);
  await poll(async()=> (await panel.locator('#file-drafts').textContent()).includes('later.bin'),'later attachment ready');
  await panel.locator('#instruction').fill('Upload the new attachment in this same task session');await panel.locator('#start').click();
  await poll(()=>received.length===2,'later file uploads under existing session grant');
  await poll(async()=>{const t=(await command('task:get')).value;return t.status==='paused'&&t.reason==='model';},'stub pauses after later file');
  assert.equal(await panel.locator('#file-approval').isVisible(),false);assert.equal(requests,2);
  assert.deepEqual(await page.evaluate(()=>uploadEvents),['input','change','input','change']);
  await panel.locator('#file-revoke').click();
  await poll(async()=>!(await command('task:get')).value.fileApproval,'session upload grant revoked');
  assert.equal(await panel.locator('#file-grant').isVisible(),false);
  console.log('MV3 upload smoke passed: picker, metadata-only model, approval before dispatch, rejection, task-session approval, later file without another prompt, revoke, persisted executing checkpoint, two multipart POSTs, exact 2 MiB SHA-256 '+received[0].sha256+'.');
 }finally{if(context)await context.close();await new Promise(resolve=>server.close(resolve));if(temp){assert.equal(path.dirname(path.resolve(temp)),path.resolve(os.tmpdir()));assert.ok(path.basename(temp).startsWith('page-agent-upload-'));await fs.rm(temp,{recursive:true,force:true});}}
})().catch(error=>{console.error(error);process.exitCode=1;});
