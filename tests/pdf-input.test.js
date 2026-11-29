const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createService,chatRequest}=require('../extension/backend.js');
const U=require('../extension/upload-files.js');
const P=require('../extension/prompts.js');
const H=require('../extension/history-store.js');
const bytes=Buffer.from('%PDF-1.4\nPrivate resume body\n%%EOF');
const pdf=(patch={})=>({id:'file_pdf',name:'resume.pdf',type:'application/pdf',size:bytes.length,lastModified:0,data:bytes.toString('base64'),modelInput:'pdf',...patch});
function fixture(fetcher,override={}){
 const local={config:{endpoint:'https://api.test/v1',key:'secret',model:'test',language:'中文',toolMode:'json'}},session={};
 const chrome={storage:{local:{async get(k){return {[k]:local[k]};},async set(v){Object.assign(local,v);}},session:{async get(k){return structuredClone(k===null?session:{[k]:session[k]});},async set(v){Object.assign(session,structuredClone(v));},async remove(k){for(const id of [].concat(k))delete session[id];}}},permissions:{async contains(){return true;}}};
 const files=U.createStore(chrome),service=createService(chrome,fetcher,{files,...override});
 return {files,service,local,session,generate:async(text,signal,caps)=>service.generateAgent(text,signal,{...caps,fileConsentIdentity:await service.identity()}),async attach(f=pdf()){await files.putDraft(f);return files.claim([f.id],'task');}};
}
const reply=()=>new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({action:'done',reply:'Read'})}}]}));
const caps={files:['file_pdf'],taskId:'task'};
test('PDF marking validates bytes and limits; older upload-only PDFs stay upload-only',async()=>{
 const f=fixture(()=>{throw Error('unexpected');});
 for(const patch of [{data:Buffer.alloc(bytes.length).toString('base64')},{name:'a.txt',type:'text/plain'},{modelInput:true},{size:U.MAX_BYTES+1}])await assert.rejects(f.files.putDraft(pdf(patch)));
 const old=pdf();delete old.modelInput;await f.attach(old);assert.equal((await f.files.list('task'))[0].modelInput,undefined);
 await f.files.remove('task');const [meta]=await f.attach();assert.equal(meta.modelInput,'pdf');assert.equal(meta.data,undefined);
});
test('OpenAI sends owned PDF in each execution turn; JSON and history remain metadata-only',async()=>{
 const requests=[],f=fixture(async(url,opts)=>{requests.push({url,...opts});return reply();});const files=await f.attach();
 for(let i=0;i<2;i++)await f.generate(P.agentInput({goal:'Read',files},{}),null,caps);
 for(const req of requests){const body=JSON.parse(req.body),parts=body.messages[1].content;assert.equal(req.url,'https://api.test/v1/chat/completions');assert.deepEqual(parts.find(p=>p.type==='file'),{type:'file',file:{filename:'resume.pdf',file_data:'data:application/pdf;base64,'+bytes.toString('base64')}});assert.match(parts[0].text,/file_pdf.*untrusted/);const json=parts.at(-1).text;assert.equal(JSON.parse(json).files[0].modelInput,'pdf');assert.ok(!json.includes(bytes.toString('base64')));assert.equal(req.signal.aborted,false);assert.equal(req.redirect,'error');}
 assert.ok(!JSON.stringify(H.snapshot({taskId:'task',goal:'Read',files})).includes(bytes.toString('base64')));
 await f.service.summarizeAgent('Summary');await f.service.reviewAgent('Review');for(const req of requests.slice(2))assert.equal(typeof JSON.parse(req.body).messages[1].content,'string');
});
test('Claude document and OpenAI file parts coexist with images and native tools',()=>{
 const file=pdf(),image={mediaType:'image/png',data:'aGVsbG8='},tools=P.agentTools();
 for(const apiFormat of ['anthropic','openai']){const r=chatRequest({apiFormat,model:'m',key:'k'},'native','system','task',tools,[image],0,[file]),parts=r.body.messages.at(-1).content;assert.ok(r.body.tools.length);assert.equal(parts.at(-1).text,'task');assert.ok(parts.find(p=>p.type===(apiFormat==='anthropic'?'image':'image_url')));const doc=parts.find(p=>p.type===(apiFormat==='anthropic'?'document':'file'));if(apiFormat==='anthropic')assert.deepEqual(doc.source,{type:'base64',media_type:'application/pdf',data:file.data});else assert.equal(doc.file.file_data,'data:application/pdf;base64,'+file.data);}
});
test('PDF refusal never drops the PDF, leaks response bodies or marks tools/vision unsupported',async()=>{
 for(const status of [400,413,415,422]){let count=0;const f=fixture(async()=>{count++;return new Response('private body unsupported image tools file',{status});});f.local.config.toolMode='auto';await f.attach();await assert.rejects(f.generate('Read',null,caps),e=>e.code==='MODEL_PDF_REJECTED'&&/PDF/.test(e.message)&&!e.message.includes('private body'));assert.equal(count,1);assert.equal(f.local.nativeToolsUnsupported,undefined);assert.equal(f.local.visionSupport,undefined);}
});
test('foreign, deleted, unmarked and malformed file refs cause no model request',async()=>{
 let count=0;const f=fixture(async()=>{count++;return reply();});await f.attach();
 for(const c of [{...caps,taskId:'foreign'},{...caps,files:['file_missing']},{...caps,files:['file_pdf','file_pdf']},{...caps,files:['C:/resume.pdf']}])await assert.rejects(async()=>f.generate('Read',null,c));
 await f.files.removeFile('file_pdf','task');await assert.rejects(f.generate('Read',null,caps));const old=pdf();delete old.modelInput;await f.attach(old);await assert.rejects(f.generate('Read',null,caps));assert.equal(count,0);
});
test('cancellation before or during a delayed PDF load sends no late model request',async()=>{
 let resolve,count=0;const f=fixture(async()=>{count++;return reply();},{files:{read:()=>new Promise(r=>resolve=r)}}),controller=new AbortController();
 const pending=f.generate('Read',controller.signal,caps);while(!resolve)await new Promise(r=>setImmediate(r));controller.abort();resolve(pdf());await assert.rejects(pending,/取消/);assert.equal(count,0);
 const stopped=new AbortController();stopped.abort();await assert.rejects(f.generate('Read',stopped.signal,caps),/取消/);assert.equal(count,0);
});

test('missing or stale model consent prevents file transmission before fetch',async()=>{
 let calls=0;const f=fixture(async()=>{calls++;return reply();});await f.attach();
 await assert.rejects(f.service.generateAgent('Read',null,caps),e=>e.code==='MODEL_FILE_APPROVAL_CHANGED');
 const old=await f.service.identity();f.local.config.endpoint='https://different.test/v1';await assert.rejects(f.service.generateAgent('Read',null,{...caps,fileConsentIdentity:old}),e=>e.code==='MODEL_FILE_APPROVAL_CHANGED');assert.equal(calls,0);
});
