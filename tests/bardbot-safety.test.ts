import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CaptureStore} from '../src/desktop/store.ts';
import {startReceiver} from '../src/desktop/receiver.ts';
import {evidenceId,evidenceLines} from '../src/desktop/recap.ts';

const require=createRequire(import.meta.url);
const {ConsentGate,isVoiceRosterChange}=require('../voice/safety.cjs');
const ids=['111111111111111111','222222222222222222','333333333333333333'];

test('Bard refuses missing consent and invalid identity; withdrawal invalidates in-flight work',()=>{
  const gate=new ConsentGate();
  assert.equal(gate.canJoin(ids),false);
  assert.throws(()=>gate.consent('invalid'));
  ids.forEach(x=>gate.consent(x));
  assert.equal(gate.canJoin(ids),true);
  const generation=gate.join(ids);
  assert.equal(gate.allows(ids[0],generation),true);
  gate.withdraw(ids[1]);
  assert.equal(gate.allows(ids[0],generation),false);
  assert.equal(gate.canJoin(ids),false);
  assert.equal(gate.consentCount(),0,'A withdrawal invalidates every previously granted session consent');
  ids.forEach(x=>gate.consent(x));
  const next=gate.join(ids);
  assert.notEqual(next,generation);
  assert.equal(gate.allows(ids[0],generation),false);
  assert.equal(gate.allows(ids[0],next),true);
});
test('Any voice participant joining or leaving forces a rejoin',()=>{
  const gate=new ConsentGate();
  ids.forEach(x=>gate.consent(x));
  const first=gate.join(ids.slice(0,2));
  assert.equal(gate.roster(ids.slice(0,2).reverse()),true);
  assert.equal(gate.roster(ids),false);
  assert.equal(gate.allows(ids[0],first),false);
  assert.equal(gate.consentCount(),0,'Channel roster changes require renewed consent');
  ids.forEach(x=>gate.consent(x));
  const next=gate.join(ids);
  assert.equal(gate.roster(ids.slice(0,2)),false);
  assert.equal(gate.allows(ids[2],next),false);
});
test('Mute/deaf/video state changes are not treated as voice channel join/leave',()=>{
  const ch='voice-a',id=ids[0];
  assert.equal(isVoiceRosterChange({channelId:ch,selfMute:false},{channelId:ch,selfMute:true},ch),false);
  assert.equal(isVoiceRosterChange({channelId:ch,selfDeaf:false},{channelId:ch,selfDeaf:true},ch),false);
  assert.equal(isVoiceRosterChange({channelId:null},{channelId:ch},ch),true);
  assert.equal(isVoiceRosterChange({channelId:ch},{channelId:'voice-b'},ch),true);
  assert.equal(isVoiceRosterChange({channelId:'voice-b'},{channelId:'voice-c'},ch),false);
  assert.equal(isVoiceRosterChange({channelId:ch},{channelId:ch},null),false);
});
test('Stopping a session clears consent and invalidates queued generations',()=>{
  const gate=new ConsentGate();ids.forEach(x=>gate.consent(x));
  const previous=gate.join(ids);
  gate.stop();
  assert.equal(gate.joined,false);
  assert.equal(gate.consentCount(),0);
  assert.equal(gate.canJoin(ids),false);
  assert.equal(gate.allows(ids[0],previous),false);
  ids.forEach(x=>gate.consent(x));
  gate.stop(false);
  assert.equal(gate.consentCount(),3,'Pending join must preserve newly collected opt-ins');
  assert.equal(gate.canJoin(ids),true);
});
test('Bard bridge heartbeat requires unique secret and matching live session',async()=>{
  const store=new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'bardbot-gate-')),'campaign.sqlite'));
  const server=await startReceiver(store,0);
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const session=store.chronicle.start('Controlled voice test');
  const body={sessionId:session.id,connected:true,participants:3,consented:3,dropped:0};
  const post=async(token:string,payload:any=body)=>fetch(base+'/bard/heartbeat',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
  try{
    assert.equal((await post(store.token())).status,401);
    assert.equal((await post(store.voiceToken(),{...body,participants:-1})).status,400);
    assert.equal((await post(store.voiceToken())).status,200);
    assert.equal(store.voiceBridgeState(session.id).connected,true);
    assert.equal(store.voiceBridgeState(session.id).participants,3);
    assert.equal((await post(store.voiceToken(),{...body,sessionId:'wrong'})).status,400);
    store.chronicle.end(session.id);
    assert.equal((await post(store.voiceToken())).status,400);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});
test('GM can correct and delete speech, invalidating outdated recaps while IDs remain stable',()=>{
  const store=new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'bardbot-edits-')),'campaign.sqlite'));
  try{
    const session=store.chronicle.start('Corrections');
    const first=store.chronicle.add(session.id,'gm-note','GM','Wrenhal fell from a bridge');
    const second=store.chronicle.add(session.id,'gm-note','GM','Mira shouted');
    const stable=evidenceId(second);
    assert.match(stable,/^E-[0-9A-F]{12}$/);
    store.chronicle.saveRecap(session.id,'Initial recap','test');
    store.chronicle.editEntry(session.id,first.id,'Elric crossed the bridge safely');
    assert.equal(store.chronicle.recap(session.id),null);
    store.chronicle.saveRecap(session.id,'New recap','test');
    store.chronicle.deleteEntry(session.id,first.id);
    assert.equal(store.chronicle.recap(session.id),null);
    assert.equal(store.chronicle.entries(session.id).length,1);
    assert.equal(evidenceId(store.chronicle.entries(session.id)[0]),stable);
    assert.match(evidenceLines(session,store.chronicle.entries(session.id))[0],new RegExp(stable));
  }finally{store.close();}
});

test('Only explicitly public, parsed Roll20 rolls enter the GM chronicle; repeats and whispers are ignored',()=>{
  const store=new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'bardbot-roll20-')),'campaign.sqlite'));
  try{
    const session=store.chronicle.start('Public observer check');
    const base={url:'https://app.roll20.net/editor/?viewas=',kind:'roll20-event',id:'public1',observedAt:Date.now()};
    store.ingest({...base,text:'Mira Ashgrove Perception (+4) { 16 }'});
    assert.equal(store.chronicle.entries(session.id).length,0);
    const roll={...base,visibility:'public',text:'Mira Ashgrove Perception (+4) { 16 }'};
    store.ingest(roll);
    assert.equal(store.chronicle.entries(session.id).length,1);
    assert.equal(store.chronicle.entries(session.id)[0].source,'public-roll20');
    store.ingest(roll);
    assert.equal(store.chronicle.entries(session.id).length,1);
    store.ingest({...roll,id:'secret1',text:'Whisper to GM: secret roll 20'});
    assert.equal(store.chronicle.entries(session.id).length,1);
    assert.equal(store.state().events.filter((e:any)=>e.source==='roll20').length,1);
  }finally{store.close();}
});

test('Bard setup encrypts bot tokens locally and refuses unconfigured or missing services',async()=>{
  const {BardBotController}=await import('../src/desktop/bardbot-control.ts');
  const folder=mkdtempSync(path.join(tmpdir(),'bardbot-config-'));
  // A working desktop keyring (Linux hosts refuse to store the token without one).
  const crypt={
    getSelectedStorageBackend:()=>'gnome_libsecret' as const,
    isEncryptionAvailable:()=>true,
    encryptString:(value:string)=>Buffer.from('test-encrypted:'+value,'utf8').reverse(),
    decryptString:(value:Buffer)=>Buffer.from(value).reverse().toString('utf8').replace(/^test-encrypted:/,'')
  };
  const controller=new BardBotController(folder,path.join(folder,'voice-service-not-installed.cjs'),crypt);
  assert.equal(controller.status().configured,false);
  assert.throws(()=>controller.start());
  const secret='placeholder-for-unit-test-not-a-real-token-0123456789';
  assert.throws(()=>controller.save('wrong','222222222222222222',secret));
  controller.save('111111111111111111','222222222222222222',secret,'','333333333333333333');
  const {readFileSync}=await import('node:fs');
  const content=readFileSync(path.join(folder,'config.json'),'utf8');
  assert.equal(content.includes(secret),false);
  assert.equal(controller.status().configured,true);
  assert.throws(()=>controller.start(),/not packaged/);
  controller.stop();
});

test('GM prior-agreement path permits only the announced roster and cannot persist',()=>{
  const gate=new ConsentGate();
  assert.throws(()=>gate.joinWithPriorAgreement([]),/Invalid voice roster/);
  assert.throws(()=>gate.joinWithPriorAgreement([ids[0],ids[0]]),/Invalid voice roster/);
  const generation=gate.joinWithPriorAgreement(ids.slice(0,2));
  assert.equal(gate.allows(ids[0],generation),true);
  assert.equal(gate.allows(ids[2],generation),false);
  assert.equal(gate.consentCount(),0,'No individual Discord consent should be claimed');
  assert.equal(gate.roster(ids.slice(0,2).reverse()),true);
  assert.equal(gate.roster(ids),false,'A new participant must stop the session');
  assert.equal(gate.allows(ids[0],generation),false);
  const next=gate.joinWithPriorAgreement(ids);
  assert.notEqual(next,generation);
  gate.withdraw(ids[1]);
  assert.equal(gate.allows(ids[0],next),false);
});
