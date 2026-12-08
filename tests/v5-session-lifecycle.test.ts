import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
const make=()=>new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'ravenloft-v5-lifecycle-')),'campaign.sqlite'));
function createSession(db:CaptureStore,title:string){
  const s=db.chronicle.start(title);
  db.chronicle.add(s.id,'gm-note','GM','We decided to seek the tower.');
  return s;
}
test('Archives truly exclude sessions from normal Chronicler, recaps, audio, search and dashboard',()=>{
 const store=make();
 try{
  const old=createSession(store,'Tonight in Greymoor');
  store.chronicle.setRecordingArmed(old.id,true,true,true);
  const wav=new Uint8Array([82,73,70,70,1,2,3,4]);
  const clip=store.chronicle.add(old.id,'transcript','Fixture player','Old Mother Grell attacks.',{consentAcknowledged:true,wav});
  store.chronicle.end(old.id);
  store.chronicle.saveRecap(old.id,'PRIVATE FIXTURE recap','Jan');
  const safe=store.chronicle.savePlayerRecap(old.id,'Fixture read-aloud recap','Jan',90,[clip.id],'');
  store.chronicle.approvePlayerRecap(old.id,'GM approved fixture words');
  assert.ok(safe);
  assert.ok(store.chronicle.eventCandidates(old.id).length>0);
  assert.equal(store.chronicle.readClip(old.id,clip.id)?.length,wav.length);
  assert.equal(store.dashboard().latest?.title,undefined); // The dashboard's projection may not expose raw session as latest.
  const archived=store.chronicle.archiveSession(old.id);
  assert.equal(archived.archived,1);
  assert.equal(store.chronicle.sessions().some(s=>s.id===old.id),false);
  assert.equal(store.chronicle.archivedSessions().some(s=>s.id===old.id),true);
  assert.throws(()=>store.chronicle.entries(old.id),/archived/);
  assert.throws(()=>store.chronicle.searchEntries(old.id,'Grell'),/archived/);
  assert.throws(()=>store.chronicle.eventCandidates(old.id),/archived/);
  assert.throws(()=>store.chronicle.readClip(old.id,clip.id),/archived/);
  assert.throws(()=>store.chronicle.recap(old.id),/archived/);
  assert.throws(()=>store.chronicle.playerRecap(old.id),/archived/);
  assert.throws(()=>store.chronicle.saveRecap(old.id,'test','model'),/archived/);
  assert.throws(()=>store.chronicle.playerSafeEvidence(old.id,[clip.id]),/archived/);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM bard_audio_clips').get().n,1,'Archive must retain recovery data');
  const restored=store.chronicle.restoreSession(old.id);
  assert.equal(restored.archived,0);
  assert.equal(store.chronicle.entries(old.id).length,2);
  assert.equal(store.chronicle.playerRecap(old.id)?.reviewed>0,true);
 }finally{store.close();}
});
test('Permanently deleting an ended session removes all session-dependent live records',()=>{
 const db=make();
 try{
  const s=createSession(db,'V5 Test Session');
  db.chronicle.setRecordingArmed(s.id,true,true,true);
  const wav=new Uint8Array([0,1,2,3,4,5,6,7]);
  const voiced=db.chronicle.add(s.id,'transcript','Player','I cast fireball.',{consentAcknowledged:true,wav});
  assert.ok(db.chronicle.eventCandidates(s.id).length);
  db.chronicle.end(s.id);
  db.chronicle.saveRecap(s.id,'Test private recap','Jan');
  db.chronicle.savePlayerRecap(s.id,'Safe narrative','Jan',180,[voiced.id],'Player knows about a fireball');
  db.chronicle.approvePlayerRecap(s.id,'Reviewed script');
  assert.throws(()=>db.chronicle.deleteSession(s.id,'Wrong title'),/exact session title/);
  db.chronicle.archiveSession(s.id);
  assert.equal(db.chronicle.deleteSession(s.id,s.title),true);
  for(const table of ['bard_sessions','bard_entries','bard_recaps','bard_recording','bard_audio_clips','bard_event_candidates','bard_player_recaps']){
    assert.equal(db.db.prepare('SELECT count(*) n FROM '+table).get().n,0,table+' should be cleared');
  }
  assert.equal(db.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.throws(()=>db.chronicle.restoreSession(s.id),/not found/);
 }finally{db.close();}
});
test('Active/armed sessions cannot be archived or deleted; another session remains isolated',()=>{
 const db=make();
 try{
  const a=createSession(db,'Open test session');
  assert.throws(()=>db.chronicle.archiveSession(a.id),/End and disarm/);
  assert.throws(()=>db.chronicle.deleteSession(a.id,a.title),/live or armed/);
  db.chronicle.end(a.id);
  const b=createSession(db,'Upcoming real campaign mock');
  db.chronicle.archiveSession(a.id);
  assert.equal(db.chronicle.sessions().length,1);
  assert.equal(db.chronicle.sessions()[0].id,b.id);
  assert.equal(db.chronicle.active()?.id,b.id);
  assert.equal(db.chronicle.entries(b.id).length,1);
  assert.equal(db.chronicle.archivedSessions().length,1);
 }finally{db.close();}
});
test('Player recap requires explicit safe facts and reverts approval after source corrections',()=>{
 const db=make();
 try{
  const s=createSession(db,'GM review');
  const [e]=db.chronicle.entries(s.id);
  db.chronicle.end(s.id);
  assert.throws(()=>db.chronicle.savePlayerRecap(s.id,'hello','Jan',90,[],'  '),/Select safe evidence/);
  assert.throws(()=>db.chronicle.playerSafeEvidence(s.id,['00000000-0000-4000-8000-000000000001']),/no longer exists/);
  const result=db.chronicle.savePlayerRecap(s.id,'Draft from safe notes','Jan',90,[e.id],'This is known to the party');
  assert.equal(result.reviewed,0);
  const ok=db.chronicle.approvePlayerRecap(s.id,'Edited reviewed script');
  assert.ok(ok.reviewed>0);
  db.chronicle.editEntry(s.id,e.id,'Player changed the plan.');
  assert.equal(db.chronicle.playerRecap(s.id),null,'Source correction must invalidate approved player script');
 }finally{db.close();}
});

test('The delete confirmation names every kind of data a delete removes, including captured Roll20 rolls',async()=>{
  const {readFileSync}=await import('node:fs');
  const gate=/v5-delete-gate[\s\S]*?<\/p>/.exec(readFileSync('src/ui/bard.tsx','utf8'))?.[0]||'';
  for(const phrase of ['live transcripts','recaps','audio clips','candidate events','public Roll20 rolls captured during it','cannot be undone'])
    assert.ok(gate.includes(phrase),'delete confirmation mentions '+phrase);
});

test('atomically() surfaces the original error when SQLite has already ended the transaction',()=>{
  const store=make();
  try{
    const c=store.chronicle;
    // Simulates SQLite's automatic rollback (disk full / I/O error): the transaction is gone
    // before atomically() tries to roll back, so ROLLBACK itself would throw.
    assert.throws(()=>c.atomically(()=>{store.db.exec('ROLLBACK');throw Error('ZqOriginalFailure');}),/ZqOriginalFailure/);
    assert.equal(store.db.isTransaction,false);
    // Nested savepoint path: ROLLBACK TO fails because the savepoint went with the transaction.
    assert.throws(()=>c.atomically(()=>c.atomically(()=>{store.db.exec('ROLLBACK');throw Error('ZqNestedFailure');})),/ZqNestedFailure/);
    assert.equal(store.db.isTransaction,false);
    // Ordinary failures still roll back their writes, and the connection stays usable.
    const s=c.start('Synthetic atomic night');
    assert.throws(()=>c.atomically(()=>{store.db.prepare('UPDATE bard_sessions SET title=? WHERE id=?').run('Changed',s.id);throw Error('ZqPlain');}),/ZqPlain/);
    assert.equal(c.active()?.title,'Synthetic atomic night');
    assert.equal(c.atomically(()=>42),42);
  }finally{store.close();}
});
