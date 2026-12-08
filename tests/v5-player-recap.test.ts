import test from 'node:test';
import assert from 'node:assert/strict';
import {generatePlayerRecap} from '../src/desktop/recap.ts';
import type {BardSession,BardEntry} from '../src/desktop/chronicle.ts';

const session:BardSession={id:'11111111-1111-4111-8111-111111111111',title:'Test in Greymoor',status:'ended',
 started:Date.now()-180000,ended:Date.now(),archived:0,archived_at:null};
const allowed:BardEntry={id:'22222222-2222-4222-8222-222222222222',session_id:session.id,
 source:'gm-note',speaker:'GM',text:'The party chose the bridge at dawn.',created:Date.now(),observed:Date.now(),hasAudio:false};
test('Player script prompt contains only GM-cleared facts, never hidden GM-only evidence',async()=>{
 let inspected:any;
 const fetchImpl=async (_url:any,options:any)=>{
  inspected=JSON.parse(options.body);
  return {ok:true,json:async()=>({choices:[{message:{content:'The heroes crossed the bridge when dawn arrived.'}}]})} as any;
 };
 const result=await generatePlayerRecap(session,[allowed],'The party knows the bridge was guarded.',180,{
  fetchImpl:fetchImpl as typeof fetch,connection:{url:'http://127.0.0.1:1337',model:'local-model',key:'fixture'}
 });
 assert.equal(result.gmReviewRequired,true);
 assert.equal(result.sourceScope,'explicitly-approved-session-evidence-only');
 assert.equal(result.draft,'The heroes crossed the bridge when dawn arrived.');
 const prompt=inspected.messages[1].content as string;
 assert.match(prompt,/The party chose the bridge at dawn/);
 assert.match(prompt,/The party knows the bridge was guarded/);
 assert.doesNotMatch(prompt,/Old Mother Grell captured Elric/);
 assert.match(inspected.messages[0].content,/ONLY the GM-approved facts/);
 assert.equal(inspected.temperature,0.1);
 assert.equal(inspected.stream,false);
});
test('Player script cannot run from archived or unrelated sessions',async()=>{
 const mock=async()=>({ok:true,json:async()=>({choices:[{message:{content:'Fixture'}}]})}) as any;
 const options={fetchImpl:mock as typeof fetch,connection:{url:'http://127.0.0.1:1337',model:'fixture',key:'fixture'}};
 await assert.rejects(()=>generatePlayerRecap({...session,archived:1},[allowed],'',90,options),/unarchived/);
 await assert.rejects(()=>generatePlayerRecap(session,[{...allowed,session_id:'unrelated'}],'',90,options),/Invalid session evidence/);
 await assert.rejects(()=>generatePlayerRecap(session,[],'',90,options),/Select facts/);
 await assert.rejects(()=>generatePlayerRecap(session,[allowed],'',100 as any,options),/Invalid reading/);
});
