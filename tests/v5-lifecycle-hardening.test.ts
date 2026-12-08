import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {generatePlayerRecap} from '../src/desktop/recap.ts';
import {auditNarration,parseSpoilerTerms} from '../src/desktop/narration-audit.ts';

// Disposable V5-only fixture databases. Synthetic data only.
const fixture=()=>{const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-harden-'));return {dir,file:path.join(dir,'campaign.sqlite'),done:()=>{try{rmSync(dir,{recursive:true,force:true});}catch{}}};};
function longSession(store:CaptureStore,title:string,count:number){
  const s=store.chronicle.start(title);
  store.chronicle.setRecordingArmed(s.id,true,true,true);
  const ids:string[]=[];
  for(let i=0;i<count;i++){
    const entry=i%3===0
      ?store.chronicle.add(s.id,'transcript','Fixture player '+(i%7),title+' line '+i+' we attack the zombie at the gate',{consentAcknowledged:true,wav:new Uint8Array([82,73,70,70,i%255])})
      :store.chronicle.add(s.id,'gm-note','GM','Synthetic note '+i+' the party rests');
    ids.push(entry.id);
  }
  store.chronicle.end(s.id);
  return {session:s,ids};
}
const sessionTables=(store:CaptureStore)=>(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'bard_%'").all() as {name:string}[]).map(r=>r.name);
function rowsFor(store:CaptureStore,sessionId:string,entryIds:string[]){
  const counts:Record<string,number>={};
  for(const table of sessionTables(store)){
    const cols=(store.db.prepare('PRAGMA table_info('+table+')').all() as {name:string}[]).map(c=>c.name);
    let n=0;
    if(cols.includes('session_id'))n+=(store.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE session_id=?').get(sessionId) as {n:number}).n;
    else if(table==='bard_sessions')n+=(store.db.prepare('SELECT COUNT(*) n FROM bard_sessions WHERE id=?').get(sessionId) as {n:number}).n;
    else if(cols.includes('entry_id')&&entryIds.length){
      n+=(store.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE entry_id IN (SELECT value FROM json_each(?))').get(JSON.stringify(entryIds)) as {n:number}).n;
    }
    counts[table]=n;
  }
  return counts;
}

test('Long 1,200-entry synthetic session: archive exclusion survives restart, restore is complete, delete cascades every table',()=>{
  const f=fixture();
  try{
    let store=new CaptureStore(f.file);
    const keep=longSession(store,'Synthetic keep',5);
    const {session,ids}=longSession(store,'Synthetic long night',1200);
    assert.equal(store.chronicle.entryCount(session.id),1200);
    // Paginate the full session: every entry reachable exactly once.
    const seen=new Set<string>();let offset:number|null=0;
    while(offset!==null){const page=store.chronicle.evidencePage(session.id,'',offset);page.entries.forEach(e=>seen.add(e.id));offset=page.nextOffset;}
    assert.equal(seen.size,1200);
    store.chronicle.archiveSession(session.id);
    store.close();
    // Restart: the archived flag and its exclusion persist.
    store=new CaptureStore(f.file);
    assert.equal(store.chronicle.sessions().some(s=>s.id===session.id),false);
    for(const call of [
      ()=>store.chronicle.entries(session.id),()=>store.chronicle.entries(session.id,10),()=>store.chronicle.entryCount(session.id),
      ()=>store.chronicle.searchEntries(session.id,'zombie'),()=>store.chronicle.evidencePage(session.id,'',0),
      ()=>store.chronicle.readClip(session.id,ids[0]),()=>store.chronicle.eventCandidates(session.id),
      ()=>store.chronicle.recap(session.id),()=>store.chronicle.playerRecap(session.id),
      ()=>store.chronicle.playerSafeEvidence(session.id,[ids[0]]),()=>store.chronicle.playerRecapSources(session.id),
      ()=>store.chronicle.auditPlayerDraft(session.id,'x'),()=>store.chronicle.editEntry(session.id,ids[1],'x'),
      ()=>store.chronicle.deleteEntry(session.id,ids[1]),()=>store.chronicle.saveRecap(session.id,'d','m'),
      ()=>store.chronicle.markReviewed(session.id,'d'),()=>store.chronicle.approvePlayerRecap(session.id,'d',true),
      ()=>store.chronicle.archiveSession(session.id)
    ])assert.throws(call,/archived|not found|unavailable/i);
    // Dashboard and global state never mention the archived session.
    const projection=JSON.stringify([store.dashboard(),store.state()]);
    assert.equal(projection.includes(session.id),false);
    assert.equal(projection.includes('Synthetic long night'),false);
    assert.equal(projection.includes('Synthetic long night line'),false);
    assert.ok(projection.includes('Synthetic keep'),'non-archived session remains visible');
    // Restore after restart returns ALL knowledge.
    store.chronicle.restoreSession(session.id);
    assert.equal(store.chronicle.entryCount(session.id),1200);
    assert.equal(store.chronicle.readClip(session.id,ids[0])?.length,5);
    // Delete: wrong title refused, exact title removes every dependent row.
    assert.throws(()=>store.chronicle.deleteSession(session.id,'synthetic long night'),/exact session title/);
    assert.throws(()=>store.chronicle.deleteSession(session.id,' Synthetic long night'),/exact session title/);
    const before=rowsFor(store,session.id,ids);
    assert.ok(before.bard_entries===1200&&before.bard_audio_clips===400);
    store.chronicle.deleteSession(session.id,'Synthetic long night');
    store.close();
    store=new CaptureStore(f.file);
    const after=rowsFor(store,session.id,ids);
    for(const [table,n] of Object.entries(after))assert.equal(n,0,table+' retained deleted-session rows');
    assert.equal(store.chronicle.entryCount(keep.session.id),5,'unrelated sessions are untouched');
    store.close();
  }finally{f.done();}
});

test('Deletion is atomic: an injected failure rolls back every table',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const {session,ids}=longSession(store,'Rollback fixture',30);
    store.chronicle.saveRecap(session.id,'private','fixture');
    const before=rowsFor(store,session.id,ids);
    store.db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON bard_sessions BEGIN SELECT RAISE(ABORT,'injected failure'); END;");
    assert.throws(()=>store.chronicle.deleteSession(session.id,'Rollback fixture'),/injected failure/);
    assert.deepEqual(rowsFor(store,session.id,ids),before);
    assert.equal(store.chronicle.recap(session.id)?.draft,'private');
    store.db.exec('DROP TRIGGER fail_delete');
    assert.equal(store.chronicle.deleteSession(session.id,'Rollback fixture'),true);
    store.close();
  }finally{f.done();}
});

test('Live or armed sessions cannot be archived or deleted, and archived sessions never accept new entries',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const s=store.chronicle.start('Live fixture');
    store.chronicle.setRecordingArmed(s.id,true,true,false);
    assert.throws(()=>store.chronicle.archiveSession(s.id),/End and disarm/);
    assert.throws(()=>store.chronicle.deleteSession(s.id,'Live fixture'),/live or armed/);
    store.chronicle.setRecordingArmed(s.id,false,false);
    assert.throws(()=>store.chronicle.deleteSession(s.id,'Live fixture'),/live or armed/,'disarmed-but-active is still refused');
    // Even if a corrupted DB marks an active session archived, writes are refused.
    store.db.prepare('UPDATE bard_sessions SET archived=1 WHERE id=?').run(s.id);
    assert.throws(()=>store.chronicle.add(s.id,'gm-note','GM','late note'),/No active session/);
    assert.equal(store.chronicle.active(),null);
    store.close();
  }finally{f.done();}
});

test('Archiving while a recap is generating fails closed: nothing is saved for the archived session',async()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const {session}=longSession(store,'Race fixture',3);
    let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
    const fetchImpl=(async()=>{await gate;return {ok:true,json:async()=>({choices:[{message:{content:'Narration'}}]})};}) as unknown as typeof fetch;
    const pending=generatePlayerRecap({...session,status:'ended'},[],'The party rested.',90,{fetchImpl,connection:{url:'http://127.0.0.1:1337',key:'k',model:'m'}});
    store.chronicle.archiveSession(session.id);
    release();
    const generated=await pending;
    assert.throws(()=>store.chronicle.savePlayerRecap(session.id,generated.draft,generated.model,90,[],'The party rested.'),/archived/);
    store.chronicle.restoreSession(session.id);
    assert.equal(store.chronicle.playerRecap(session.id),null);
    store.close();
  }finally{f.done();}
});

test('Narration audit flags spoilers and invented names, ignores ordinary sentence starts',()=>{
  const sources=['The party crossed the bridge to Mournvale with Anton.','Lisette stayed behind.'];
  const clean=auditNarration('Mist clung to the road. The heroes crossed the bridge toward Mournvale, and Anton walked beside them. Lisette waited.',sources,[]);
  assert.deepEqual(clean.unsupportedNames,[]);
  assert.equal(clean.needsAcknowledgement,false);
  const invented=auditNarration('Then Corvath appeared on the bridge beside Anton. Later the Abbot smiled.',sources,[]);
  assert.ok(invented.unsupportedNames.includes('Corvath'));
  assert.ok(invented.unsupportedNames.includes('Abbot'));
  assert.equal(invented.needsAcknowledgement,true);
  const spoiled=auditNarration('Nobody suspected the Hollow Court spy.',sources,parseSpoilerTerms('hollow court spy, Dark Powers'));
  assert.deepEqual(spoiled.spoilerHits,['hollow court spy']);
  assert.equal(spoiled.blocking,true);
  assert.deepEqual(auditNarration('Darkpowersful prose',sources,['Dark Powers']).spoilerHits,[],'whole-term match only');
  assert.ok(auditNarration('The bridge [E-ABCDEF123456] held.',sources,[]).formattingIssues.length);
  assert.ok(auditNarration('- bullet',sources,[]).formattingIssues.length);
});

test('Approval gate: spoilers block, invented names need explicit GM acknowledgement, export re-checks new spoiler terms',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const s=store.chronicle.start('Gate fixture');
    const e=store.chronicle.add(s.id,'gm-note','GM','The party met Anton at the tavern.');
    store.chronicle.end(s.id);
    store.chronicle.savePlayerRecap(s.id,'draft','fixture',90,[e.id],'');
    store.chronicle.setSpoilerTerms('Secret Vault\nwerewolf');
    assert.deepEqual(store.chronicle.spoilerTerms(),['Secret Vault','werewolf']);
    assert.throws(()=>store.chronicle.approvePlayerRecap(s.id,'Anton spoke of the secret vault.',true),/spoiler terms: Secret Vault/);
    assert.throws(()=>store.chronicle.approvePlayerRecap(s.id,'Anton met Vorlath at the tavern.'),/confirm they are player-safe/);
    assert.equal(store.chronicle.playerRecap(s.id)?.reviewed,0);
    const ok=store.chronicle.approvePlayerRecap(s.id,'Anton met Vorlath at the tavern.',true);
    assert.ok(ok.reviewed>0);
    assert.ok(store.chronicle.approvePlayerRecap(s.id,'The party met Anton at the tavern.').reviewed>0);
    store.chronicle.setSpoilerTerms('tavern');
    assert.deepEqual(store.chronicle.auditPlayerDraft(s.id,store.chronicle.playerRecap(s.id)!.draft).spoilerHits,['tavern']);
    assert.throws(()=>store.chronicle.setSpoilerTerms(42 as unknown as string),/Invalid spoiler/);
    store.close();
  }finally{f.done();}
});

test('Player recap refuses to silently truncate GM-approved facts',async()=>{
  const session={id:'11111111-1111-4111-8111-111111111111',title:'T',status:'ended' as const,started:0,ended:1,archived:0,archived_at:null};
  const many=Array.from({length:3},(_,i)=>({id:'2222222'+i+'-2222-4222-8222-222222222222',session_id:session.id,source:'gm-note' as const,speaker:'GM',text:'x'.repeat(7000),observed:i,created:i,hasAudio:false}));
  let called=false;
  const fetchImpl=(async()=>{called=true;return {ok:true,json:async()=>({choices:[{message:{content:'n'}}]})};}) as unknown as typeof fetch;
  await assert.rejects(()=>generatePlayerRecap(session,many,'',300,{fetchImpl,connection:{url:'http://127.0.0.1:1337',key:'k',model:'m'}}),/too long/);
  assert.equal(called,false,'nothing is sent to Jan');
});
