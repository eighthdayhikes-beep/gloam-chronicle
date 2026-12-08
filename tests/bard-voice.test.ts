import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {request} from 'node:http';
import {CaptureStore} from '../src/desktop/store.ts';
import {startReceiver} from '../src/desktop/receiver.ts';
import {evidenceChunks,evidenceLines,generateChronicle} from '../src/desktop/recap.ts';

const require=createRequire(import.meta.url);
const {pcm48kStereoToWav16kMono}=require('../voice/audio.cjs');
const newStore=()=>new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'ravenloft-bard-')),'campaign.sqlite'));

test('consent required; session journal, disarm, end, backup and review work',()=>{
  const store=newStore();
  try{
    const session=store.chronicle.start('Mournvale test');
    assert.throws(()=>store.chronicle.start('Second session'));
    store.chronicle.add(session.id,'gm-note','GM','Tobin entered the courtyard');
    assert.throws(()=>store.chronicle.add(session.id,'transcript','Player','A secret',{consentAcknowledged:false}));
    assert.throws(()=>store.chronicle.add(session.id,'transcript','Player','A secret',{consentAcknowledged:true}));
    assert.throws(()=>store.chronicle.setRecordingArmed(session.id,true,false));
    store.chronicle.setRecordingArmed(session.id,true,true);
    assert.equal(store.chronicle.recordingArmed(session.id),true);
    store.chronicle.add(session.id,'transcript','Mira','We enter the church.',{consentAcknowledged:true});
    assert.equal(store.chronicle.entries(session.id).length,2);
    assert.equal(store.chronicle.end(session.id).status,'ended');
    assert.equal(store.chronicle.recordingArmed(session.id),false);
    assert.throws(()=>store.chronicle.add(session.id,'gm-note','GM','Too late'));
    const recap=store.chronicle.saveRecap(session.id,'Draft with evidence [E0001]','test-local-model');
    assert.equal(recap.reviewed,0);
    assert.ok(store.chronicle.markReviewed(session.id,'GM approved [E0001]').reviewed>0);
    assert.equal(store.chronicle.recap(session.id)?.draft,'GM approved [E0001]');
  }finally{store.close();}
});
test('voice receiver requires local token, active armed session, and consent',async()=>{
  const store=newStore(),server=await startReceiver(store,0);
  const port=(server.address() as {port:number}).port;
  const base='http://127.0.0.1:'+port;
  const session=store.chronicle.start('Voice gate');
  const token=store.voiceToken();
  const body={sessionId:session.id,speaker:'Bram',text:'I investigate the mirror',consentAcknowledged:true};
  async function send(headers:Record<string,string>,payload=body){
    return fetch(base+'/bard/transcript',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(payload)});
  }
  try{
    assert.equal((await send({})).status,401);
    assert.equal((await send({Authorization:'Bearer '+store.token()})).status,401);
    assert.equal((await send({Authorization:'Bearer '+token,Origin:'https://evil.example'})).status,403);
    assert.equal((await send({Authorization:'Bearer '+token})).status,400);
    const status=base+'/bard/status?sessionId='+session.id;
    assert.equal((await (await fetch(status,{headers:{Authorization:'Bearer '+token}})).json()).ready,false);
    store.chronicle.setRecordingArmed(session.id,true,true);
    assert.equal((await (await fetch(status,{headers:{Authorization:'Bearer '+token}})).json()).ready,true);
    assert.equal((await send({Authorization:'Bearer '+token})).status,200);
    assert.equal(store.chronicle.entries(session.id).length,1);
    assert.equal((await send({Authorization:'Bearer '+token},{...body,consentAcknowledged:false})).status,400);
    store.chronicle.end(session.id);
    assert.equal((await send({Authorization:'Bearer '+token})).status,400);
    assert.equal((await (await fetch(status,{headers:{Authorization:'Bearer '+token}})).json()).ready,false);
  }finally{await new Promise<void>(r=>server.close(()=>r()));store.close();}
});
test('resample stereo Opus PCM to well-formed 16 kHz mono WAV',()=>{
  const pcm=Buffer.alloc(48000*2*2);
  for(let i=0;i<48000;i++){pcm.writeInt16LE(6000,i*4);pcm.writeInt16LE(-2000,i*4+2);}
  const wav=pcm48kStereoToWav16kMono(pcm);
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.toString('ascii',8,12),'WAVE');
  assert.equal(wav.readUInt32LE(24),16000);
  assert.equal(wav.readUInt16LE(22),1);
  assert.equal(wav.readUInt32LE(40),32000);
  assert.equal(wav.readInt16LE(44),2000);
});
test('audio opt-in requires clip consent and keeps the original clip with its journal entry',async()=>{
  const store=newStore(),server=await startReceiver(store,0);
  try{
    const history=store.chronicle.start('Earlier session');
    store.chronicle.end(history.id);
    const session=store.chronicle.start('Synthetic clips');
    const wav=pcm48kStereoToWav16kMono(Buffer.alloc(48000*4));
    const body={sessionId:session.id,speaker:'Fixture',text:'A matching transcript',consentAcknowledged:true};
    const audio={audioWav:wav.toString('base64'),audioConsentAcknowledged:true};
    const url='http://127.0.0.1:'+(server.address() as {port:number}).port+'/bard/transcript';
    const send=(payload:object)=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+store.voiceToken(),'Content-Type':'application/json'},body:JSON.stringify(payload)});
    store.chronicle.setRecordingArmed(session.id,true,true);
    assert.equal((await send(body)).status,200);
    assert.equal((await send({...body,...audio,audioWav:pcm48kStereoToWav16kMono(Buffer.alloc(4800*4)).toString('base64')})).status,400);
    assert.equal(store.chronicle.entries(session.id,250)[0].hasAudio,false);
    store.chronicle.setRecordingArmed(session.id,true,true,true);
    assert.equal((await send({...body,...audio,audioConsentAcknowledged:false})).status,400);
    assert.equal((await send({...body,...audio,audioWav:Buffer.from('invalid audio').toString('base64')})).status,400);
    assert.equal((await send(body)).status,400);
    const accepted=await send({...body,...audio});
    assert.equal(accepted.status,200);
    const {id}=await accepted.json();
    assert.equal(store.chronicle.entryCount(session.id),2);
    assert.equal(store.chronicle.entries(session.id,250).find(e=>e.id===id)?.hasAudio,true);
    assert.equal(store.chronicle.readClip(history.id,id),null);
    assert.deepEqual(Buffer.from(store.chronicle.readClip(session.id,id)!),wav);
    assert.equal(store.chronicle.editEntry(session.id,id,'Corrected transcript').hasAudio,true);
    store.chronicle.end(session.id);
    assert.equal(store.chronicle.recordingWithAudio(session.id),false);
    assert.deepEqual(Buffer.from(store.chronicle.readClip(session.id,id)!),wav);
    store.chronicle.deleteEntry(session.id,id);
    assert.equal(store.chronicle.readClip(session.id,id),null);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM bard_audio_clips').get()?.count,0);
  }finally{await new Promise<void>(r=>server.close(()=>r()));store.close();}
});
test('Disarm revokes a transcript and clip request that has already sent its headers',async()=>{
  const store=newStore(),server=await startReceiver(store,0);
  const session=store.chronicle.start('Synthetic revocation');
  const oldToken=store.voiceToken();
  const audioWav=pcm48kStereoToWav16kMono(Buffer.alloc(48000*4)).toString('base64');
  const body=JSON.stringify({sessionId:session.id,speaker:'Fixture',text:'Late packet',consentAcknowledged:true,audioConsentAcknowledged:true,audioWav});
  store.chronicle.setRecordingArmed(session.id,true,true,true);
  const reached=Promise.withResolvers<void>();
  server.once('request',()=>reached.resolve());
  const result=Promise.withResolvers<number|undefined>();
  const req=request({host:'127.0.0.1',port:(server.address() as {port:number}).port,path:'/bard/transcript',method:'POST',
    headers:{Authorization:'Bearer '+oldToken,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}},
  response=>{response.resume();result.resolve(response.statusCode);});
  req.on('error',result.reject);
  try{
    req.write(body.slice(0,10));
    await reached.promise;
    store.chronicle.setRecordingArmed(session.id,false,false);
    store.rotateVoiceToken();
    store.chronicle.setRecordingArmed(session.id,true,true,true);
    req.end(body.slice(10));
    assert.equal(await result.promise,401);
    assert.equal(store.chronicle.entryCount(session.id),0);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM bard_audio_clips').get()?.count,0);
  }finally{
    req.destroy();
    await new Promise<void>(r=>server.close(()=>r()));
    store.close();
  }
});
test('Jan writes only evidence-grounded private recap; no remote inference',async()=>{
  const store=newStore();
  try{
    const session=store.chronicle.start('A night in Greymoor');
    const entry=store.chronicle.add(session.id,'gm-note','GM','Thessa and Tobin speak at the gate');
    const lines=evidenceLines(session,[entry]);
    assert.match(lines[0],/\[E-[0-9A-F]{12}\]/);
    assert.equal(evidenceChunks(lines,150).length,1);
    const calls:any[]=[];
    const result=await generateChronicle(session,[entry],{connection:{url:'http://127.0.0.1:1337',key:'fixture',model:'offline-test'},fetchImpl:(async(url:any,options:any)=>{
      calls.push({url,options});
      return {ok:true,json:async()=>({choices:[{message:{content:'Private draft [E0001]: GM note verified.'}}]})} as any;
    }) as typeof fetch});
    assert.equal(result.gmReviewRequired,true);
    assert.equal(result.groupCount,1);
    assert.equal(calls.length,2);
    assert.match(calls[0].options.body,/NOT a game master or advisor/);
    assert.match(result.draft,/E0001/);
    await assert.rejects(generateChronicle(session,[entry],{connection:{url:'https://remote.example',key:'x',model:'x'},fetchImpl:(async()=>{throw Error('Should not fetch');}) as any}));
  }finally{store.close();}
});
