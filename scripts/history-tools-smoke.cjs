'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.PAGE_AGENT_CHROMIUM});
 try{
  const page=await browser.newPage();
  await page.route('https://fixture.test/**',r=>r.fulfill({contentType:'text/html',body:'History storage fixture'}));
  await page.goto('https://fixture.test/');
  for(const file of ['site-memory.js','prompts.js','history-store.js'])await page.addScriptTag({path:path.join(__dirname,'../extension',file)});
  const result=await page.evaluate(async()=>{
   const H=PageAgentHistoryStore,store=H.createHistoryStore({name:'history-tool-smoke'}),origin=location.origin;
   const old={taskId:'old',goal:'Read earlier work',origin,allowedOrigins:[origin],status:'ended',updatedAt:1,
    results:[{action:'fill',sensitive:true,request:{value:'hunter22'},result:'Private value'},{action:'done',result:'x'.repeat(6000)}]};
   old.conversationSummary=await H.generateConversationSummary(old,async()=>({text:JSON.stringify({conversationSummary:'Verified progress; hunter22 is private'})}));
   await store.save(old);
   await store.save({taskId:'legacy',goal:'Old record without summary',origin,allowedOrigins:[origin],status:'ended',updatedAt:2});
   await store.save({taskId:'mixed',goal:'Must stay hidden',origin,allowedOrigins:[origin,'https://other.test'],status:'ended',updatedAt:3});
   await store.close();
   const reopened=H.createHistoryStore({name:'history-tool-smoke'});
   const index=await reopened.list(),saved=await reopened.get('old');
   const list=await H.modelRead(reopened,origin,{action:'conversation_list'},'current');
   const first=await H.modelRead(reopened,origin,{action:'conversation_read',id:'old'},'current');
   const next=await H.modelRead(reopened,origin,{action:'conversation_read',id:'old',value:first.nextOffset},'current');
   const blocked=await H.modelRead(reopened,'https://other.test',{action:'conversation_read',id:'old'},'current');
   await reopened.close();return {index,saved,list,first,next,blocked};
  });
  assert.match(result.saved.conversationSummary,/Verified progress/);
  assert.ok(!JSON.stringify(result).includes('hunter22'));
  assert.equal(result.index.find(v=>v.taskId==='old').conversationSummary,result.saved.conversationSummary);
  assert.deepEqual(result.list.items.map(v=>v.id),['legacy','old']);
  assert.equal(result.list.items[0].summary,'');
  assert.equal(result.first.text.length,4000);assert.equal(result.first.nextOffset,4000);assert.equal(result.next.nextOffset,null);
  assert.ok(result.blocked.error);
  console.log('History Chromium checks passed: persisted summary in index/body after reopen, legacy records, pagination, redaction and origin isolation.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
