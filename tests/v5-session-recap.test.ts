import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {planRecapEvidence,SECRET_CONTEXT,parseRecapSelection} from '../src/desktop/recap-safety.ts';
import {generateSessionPlayerRecap,revisePlayerRecap,condensePlayerKnowledge} from '../src/desktop/recap.ts';
import type {BardEntry} from '../src/desktop/chronicle.ts';

const conn={url:'http://127.0.0.1:1337',key:'fixture',model:'fixture-model'};
const fixture=()=>{const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-srecap-'));const store=new CaptureStore(path.join(dir,'c.sqlite'));return {store,done(){store.close();try{rmSync(dir,{recursive:true,force:true});}catch{}}};};
function seed(store:CaptureStore){
  const s=store.chronicle.start('Synthetic Night');
  store.chronicle.setRecordingArmed(s.id,true,true,false);
  const said=store.chronicle.add(s.id,'transcript','Ana','We cross the bridge to Mournvale with Anton.',{consentAcknowledged:true});
  const secretSpeech=store.chronicle.add(s.id,'transcript','GM','The players don\'t know the burgomaster is a vampire spy.',{consentAcknowledged:true});
  const roll=store.chronicle.add(s.id,'public-roll20','Ana','Ana Perception (+4) { 17 }');
  const note=store.chronicle.add(s.id,'gm-note','GM','Vorlath watches from the tower.');
  const word=store.chronicle.add(s.id,'transcript','Bo','I bet the Abbot is hiding something.',{consentAcknowledged:true});
  store.chronicle.end(s.id);
  store.chronicle.setSpoilerTerms('Abbot');
  return {s,said,secretSpeech,roll,note,word};
}

test('Plan: table speech and public rolls are used; GM notes, secret words and secret-sounding lines are held',()=>{
  const f=fixture();
  try{
    const {s,said,secretSpeech,roll,note,word}=seed(f.store);
    const plan=f.store.chronicle.recapPlan(s.id);
    assert.deepEqual(plan.included.map(e=>e.id),[said.id,roll.id]);
    const held=new Map(plan.held.map(h=>[h.entry.id,h]));
    assert.deepEqual(held.get(note.id)?.reasons,['gm-note']);
    assert.deepEqual(held.get(secretSpeech.id)?.reasons,['secret-context']);
    assert.deepEqual(held.get(word.id)?.reasons,['secret-word']);
    assert.match(held.get(word.id)!.detail,/Abbot/);
  }finally{f.done();}
});
test('Secret-context wording',()=>{
  for(const yes of ['the party is unaware of the cult','they don\'t realize Lisette is Maelis','Reveal later: the heart','plot twist','behind the screen roll','GM-only: the key','foreshadowing the sunken temple','secretly a werewolf'])
    assert.ok(SECRET_CONTEXT.test(yes),yes);
  for(const no of ['We know the way to Mournvale','I rolled a 17 on perception','Anton said the tower is dangerous',
    "Oh, I just found the soundboard, I didn't know","I don't know, man","You didn't see that coming?"])
    assert.equal(SECRET_CONTEXT.test(no),false,no);
});
test('Whole-session evidence: only GM-allowed held items join; stale approvals are refused',()=>{
  const f=fixture();
  try{
    const {s,said,roll,note}=seed(f.store);
    // Which items join is what matters; two items made in the same millisecond have no fixed order.
    assert.deepEqual(f.store.chronicle.wholeSessionEvidence(s.id,[]).map(e=>e.id).sort(),[said.id,roll.id].sort());
    const withNote=f.store.chronicle.wholeSessionEvidence(s.id,[note.id]).map(e=>e.id);
    assert.ok(withNote.includes(note.id));
    assert.throws(()=>f.store.chronicle.wholeSessionEvidence(s.id,[said.id]),/no longer held/);
    assert.throws(()=>f.store.chronicle.wholeSessionEvidence(s.id,['bad']),/Invalid/);
  }finally{f.done();}
});
test('Generated prompt contains witnessed facts and allowed items only; held secrets never reach Jan',async()=>{
  const f=fixture();
  try{
    const {s,note}=seed(f.store);
    const prompts:string[]=[];
    const fetchImpl=(async(_u:unknown,o:any)=>{const b=JSON.parse(o.body);prompts.push(b.messages[1].content);
      return {ok:true,json:async()=>({choices:[{message:{content:'Across the mist, Ana led the party over the bridge toward Mournvale.'}}]})};}) as unknown as typeof fetch;
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const evidence=f.store.chronicle.wholeSessionEvidence(s.id,[]);
    const out=await generateSessionPlayerRecap(session,evidence,'',90,{connection:conn,fetchImpl});
    const all=prompts.join('\n');
    assert.match(all,/cross the bridge to Mournvale/);
    assert.doesNotMatch(all,/vampire spy|Vorlath watches|hiding something/);
    const saved=f.store.chronicle.saveSessionPlayerRecap(s.id,out.draft,out.model,90,[],'',out.knowledge);
    assert.equal(saved.reviewed,0);
    assert.deepEqual(parseRecapSelection(saved.evidence_ids),{mode:'session',approvedHeld:[]});
    // Audit sources follow the whole-session selection.
    assert.ok(f.store.chronicle.playerRecapSources(s.id).some(t=>/Mournvale/.test(t)));
    // Allowing the GM note puts it in the prompt.
    prompts.length=0;
    await generateSessionPlayerRecap(session,f.store.chronicle.wholeSessionEvidence(s.id,[note.id]),'',90,{connection:conn,fetchImpl});
    assert.match(prompts.join('\n'),/Vorlath watches/);
  }finally{f.done();}
});
test('Long sessions are condensed in stages, never truncated',async()=>{
  const lines=Array.from({length:600},(_,i)=>'- Ana: We walked mile '+i+' through the Greymoor woods past the old shrine.');
  let calls=0;
  const knowledge=await condensePlayerKnowledge(lines,async()=>{calls++;return '- The party walked through the Greymoor woods.';});
  assert.ok(calls>=4,'chunked into several summary calls');
  assert.ok(knowledge.length<=14000);
  await assert.rejects(()=>condensePlayerKnowledge(lines,async(u)=>u),/did not shrink/);
});
test('Revision follows the GM request, uses approved knowledge, and resets approval',async()=>{
  const f=fixture();
  try{
    const {s}=seed(f.store);
    f.store.chronicle.saveSessionPlayerRecap(s.id,'Ana crossed the bridge.','m',90,[],'','- Ana crossed the bridge to Mournvale.');
    f.store.chronicle.approvePlayerRecap(s.id,'Ana crossed the bridge.');
    assert.ok(f.store.chronicle.playerRecap(s.id)!.reviewed>0);
    let sent='';
    const fetchImpl=(async(_u:unknown,o:any)=>{sent=JSON.parse(o.body).messages[1].content;return {ok:true,json:async()=>({choices:[{message:{content:'Beneath a bruised sky, Ana crossed the bridge.'}}]})};}) as unknown as typeof fetch;
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const saved=f.store.chronicle.playerRecap(s.id)!;
    const revised=await revisePlayerRecap(session,saved.draft,'Make it spookier',saved.knowledge!,saved.safe_notes,saved.duration,{connection:conn,fetchImpl});
    assert.match(sent,/GM CHANGE REQUEST ---\nMake it spookier/);
    assert.match(sent,/Ana crossed the bridge to Mournvale/);
    const next=f.store.chronicle.saveRevisedPlayerRecap(s.id,revised.draft,revised.model);
    assert.equal(next.reviewed,0,'a revision must be approved again');
    assert.equal(next.draft,'Beneath a bruised sky, Ana crossed the bridge.');
    await assert.rejects(()=>revisePlayerRecap(session,saved.draft,'   ','','',90,{connection:conn,fetchImpl}),/Describe the change/);
  }finally{f.done();}
});
test('Archived sessions cannot be planned or recapped',()=>{
  const f=fixture();
  try{
    const {s}=seed(f.store);
    f.store.chronicle.archiveSession(s.id);
    assert.throws(()=>f.store.chronicle.recapPlan(s.id),/archived/);
    assert.throws(()=>f.store.chronicle.wholeSessionEvidence(s.id,[]),/archived/);
  }finally{f.done();}
});
