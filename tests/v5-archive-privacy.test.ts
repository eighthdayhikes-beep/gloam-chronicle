import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {CaptureStore} from '../src/desktop/store.ts';

// Archived-session privacy audit. Disposable V5-only fixture
// databases in os.tmpdir(); synthetic sessions and marker strings only.
const fixture=()=>{const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-archive-privacy-'));return {dir,file:path.join(dir,'campaign.sqlite'),done:()=>{try{rmSync(dir,{recursive:true,force:true});}catch{}}};};
const M={
  note:'ZqArchNoteMarker',speech:'ZqArchSpeechMarker',roll:'ZqArchRollMarker',recap:'ZqArchRecapMarker',
  player:'ZqArchPlayerMarker',safe:'ZqArchSafeFactMarker'
};
const ACTIVE={note:'ZqActiveNoteMarker',roll:'ZqActiveRollMarker'};
const roll20=(id:string,text:string,observedAt:number)=>({url:'https://app.roll20.net/editor/?viewas=',kind:'roll20-event',visibility:'public',id,text,author:'Tobin Hale',observedAt});

function build(file:string){
  const store=new CaptureStore(file);
  const archived=store.chronicle.start('Synthetic archived night');
  const note=store.chronicle.add(archived.id,'gm-note','GM','The secret door is behind the altar '+M.note);
  store.chronicle.setRecordingArmed(archived.id,true,true,true);
  const speech=store.chronicle.add(archived.id,'transcript','Fixture player','we attack the zombie at the gate '+M.speech,
    {consentAcknowledged:true,wav:new Uint8Array([82,73,70,70,1,2,3])});
  store.ingest(roll20('archived-roll','Tobin Hale attacks '+M.roll+' Attack Total: 19',Date.now()));
  store.chronicle.end(archived.id);
  store.chronicle.saveRecap(archived.id,'Private recap '+M.recap,'fixture-model');
  store.chronicle.savePlayerRecap(archived.id,'Player recap '+M.player,'fixture-model',180,[note.id],'Safe fact '+M.safe);
  assert.ok(store.chronicle.eventCandidates(archived.id).length>0,'fixture needs event candidates');
  store.chronicle.archiveSession(archived.id);
  const current=store.chronicle.start('Synthetic current night');
  store.chronicle.add(current.id,'gm-note','GM','Current scene '+ACTIVE.note);
  // Observed clearly after the archived session ended.
  store.ingest(roll20('current-roll','Tobin Hale attacks '+ACTIVE.roll+' Attack Total: 12',Date.now()+2000));
  return {store,archived,current,note,speech};
}

/** Mirror of main.ts 'bard-state' composition (asserted against the source below). */
function bardState(store:CaptureStore,id?:string){
  const c=store.chronicle;
  const sessions=c.sessions();
  const chosen=(typeof id==='string'?sessions.find(s=>s.id===id):undefined)||sessions[0];
  return {sessions,active:c.active(),selected:chosen||null,
    entries:chosen?c.entries(chosen.id,250):[],eventCandidates:chosen?c.eventCandidates(chosen.id,100):[],
    pendingEventCounts:chosen?c.pendingEventCounts(chosen.id):{},totalEntries:chosen?c.entryCount(chosen.id):0,
    recap:chosen?c.recap(chosen.id):null,playerRecap:chosen?c.playerRecap(chosen.id):null,
    playerAudit:chosen&&c.playerRecap(chosen.id)?c.auditPlayerDraft(chosen.id,c.playerRecap(chosen.id)!.draft):null};
}
/** Every session-id-free GM output: dashboard, Activity/Party/summary, state, Tabletop log, Bard state. */
function globalOutputs(store:CaptureStore,archivedId:string){
  return JSON.stringify({
    dashboard:store.dashboard(),summary:store.workspace('summary'),party:store.workspace('party'),
    activity:store.workspace('activity'),state:store.state(),tabletop:store.recentRolls(200),
    bardDefault:bardState(store),bardAskingForArchived:bardState(store,archivedId),
    activeSearch:store.chronicle.active()?store.chronicle.searchEntries(store.chronicle.active()!.id,'Zq',250):[]
  });
}
const archivedMarkers=Object.values(M);
function assertHidden(store:CaptureStore,archivedId:string,label:string){
  const text=globalOutputs(store,archivedId);
  for(const marker of archivedMarkers)assert.equal(text.includes(marker),false,label+': '+marker+' leaked');
  for(const marker of Object.values(ACTIVE))assert.ok(text.includes(marker),label+': active marker '+marker+' should be visible');
}
/** Every Chronicle call that takes a session id must refuse the archived session. */
function sessionCalls(store:CaptureStore,id:string,entryId:string):[string,()=>unknown][]{
  const c=store.chronicle;
  return [
    ['entries',()=>c.entries(id)],['entries(limit)',()=>c.entries(id,10)],['entryCount',()=>c.entryCount(id)],
    ['searchEntries',()=>c.searchEntries(id,M.note)],['evidencePage',()=>c.evidencePage(id,'',0)],
    ['readClip',()=>c.readClip(id,entryId)],['eventCandidates',()=>c.eventCandidates(id)],
    ['pendingEventCounts',()=>c.pendingEventCounts(id)],['lastObserved',()=>c.lastObserved(id,'public-roll20')],
    ['recap',()=>c.recap(id)],['playerRecap',()=>c.playerRecap(id)],['playerRecapSources',()=>c.playerRecapSources(id)],
    ['recapPlan',()=>c.recapPlan(id)],['wholeSessionEvidence',()=>c.wholeSessionEvidence(id,[])],
    ['playerSafeEvidence',()=>c.playerSafeEvidence(id,[entryId])],['auditPlayerDraft',()=>c.auditPlayerDraft(id,'A quiet night.')],
    ['repairSessionNames(dry)',()=>c.repairSessionNames(id,true)],['repairSessionNames',()=>c.repairSessionNames(id,false)],
    ['reviewPendingEvents',()=>c.reviewPendingEvents(id,'dismissed')],
    ['reviewEventCandidate',()=>c.reviewEventCandidate(id,'00000000-0000-0000-0000-000000000000','confirmed')],
    ['editEntry',()=>c.editEntry(id,entryId,'overwritten')],['deleteEntry',()=>c.deleteEntry(id,entryId)],
    ['saveRecap',()=>c.saveRecap(id,'overwritten','m')],['markReviewed',()=>c.markReviewed(id,'overwritten')],
    ['savePlayerRecap',()=>c.savePlayerRecap(id,'overwritten','m',90,[entryId],'')],
    ['saveSessionPlayerRecap',()=>c.saveSessionPlayerRecap(id,'overwritten','m',90,[],'x','')],
    ['saveRevisedPlayerRecap',()=>c.saveRevisedPlayerRecap(id,'overwritten','m')],
    ['approvePlayerRecap',()=>c.approvePlayerRecap(id,'overwritten',true)],
    ['archiveSession(again)',()=>c.archiveSession(id)],['add',()=>c.add(id,'gm-note','GM','late note')]
  ];
}

test('Archived session content never reaches dashboard, Activity, Tabletop log, Bard state, search or counts until restore',()=>{
  const f=fixture();
  try{
    const {store,archived}=build(f.file);
    assertHidden(store,archived.id,'archived');
    const dash=store.dashboard();
    assert.equal(dash.counts.publicRolls,1,'archived public roll is not counted');
    assert.equal(dash.counts.totalEvents,1);
    assert.equal(store.workspace('summary').totalEvents,1);
    assert.equal(store.state().totalEvents,1);
    assert.equal(store.recentRolls(200).length,1);
    // Archived metadata (title/dates for the restore list) is the only thing visible.
    assert.deepEqual(store.chronicle.archivedSessions().map(s=>s.id),[archived.id]);
    assert.equal(JSON.stringify(store.chronicle.archivedSessions()).includes('Zq'),false);
    // Export / generate / revise handlers resolve the session through sessions(): archived is absent.
    assert.equal(store.chronicle.sessions().some(s=>s.id===archived.id),false);
    store.close();
  }finally{f.done();}
});

test('Every session-scoped Chronicle call refuses the archived session and changes nothing',()=>{
  const f=fixture();
  try{
    const {store,archived,note}=build(f.file);
    const before=JSON.stringify(store.db.prepare('SELECT * FROM bard_entries ORDER BY id').all())+JSON.stringify(store.db.prepare('SELECT * FROM bard_recaps').all())+JSON.stringify(store.db.prepare('SELECT * FROM bard_player_recaps').all())+JSON.stringify(store.db.prepare('SELECT * FROM bard_event_candidates ORDER BY id').all());
    for(const [name,call] of sessionCalls(store,archived.id,note.id)){
      assert.throws(call,/archived|unavailable|no active session/i,name+' must refuse an archived session');
    }
    const after=JSON.stringify(store.db.prepare('SELECT * FROM bard_entries ORDER BY id').all())+JSON.stringify(store.db.prepare('SELECT * FROM bard_recaps').all())+JSON.stringify(store.db.prepare('SELECT * FROM bard_player_recaps').all())+JSON.stringify(store.db.prepare('SELECT * FROM bard_event_candidates ORDER BY id').all());
    assert.equal(after,before,'refused calls must not modify archived data');
    // A marker search in the ACTIVE session cannot surface archived rows.
    const active=store.chronicle.active()!;
    for(const marker of archivedMarkers)assert.deepEqual(store.chronicle.searchEntries(active.id,marker),[]);
    store.close();
  }finally{f.done();}
});

test('Archive exclusion survives restart; restore brings every surface back intact',()=>{
  const f=fixture();
  try{
    let {store,archived,note,speech}=build(f.file);
    store.close();
    store=new CaptureStore(f.file);
    assertHidden(store,archived.id,'after restart');
    store.chronicle.restoreSession(archived.id);
    const c=store.chronicle;
    const journal=JSON.stringify(c.entries(archived.id));
    for(const marker of [M.note,M.speech,M.roll])assert.ok(journal.includes(marker),marker+' back in journal');
    assert.ok(c.recap(archived.id)!.draft.includes(M.recap));
    assert.ok(c.playerRecap(archived.id)!.draft.includes(M.player));
    assert.ok(c.playerRecap(archived.id)!.safe_notes.includes(M.safe));
    assert.ok(c.playerRecapSources(archived.id).join(' ').includes(M.note));
    assert.deepEqual([...c.readClip(archived.id,speech.id)!],[82,73,70,70,1,2,3]);
    assert.ok(c.eventCandidates(archived.id).length>0);
    assert.equal(c.searchEntries(archived.id,M.note)[0]?.id,note.id);
    // Campaign-wide surfaces show the restored session's public roll again.
    assert.ok(JSON.stringify(store.workspace('activity')).includes(M.roll));
    assert.ok(JSON.stringify(store.recentRolls(200)).includes(M.roll));
    assert.ok(JSON.stringify(store.dashboard()).includes(M.roll));
    assert.equal(store.dashboard().counts.publicRolls,2);
    assert.equal(store.workspace('summary').totalEvents,2);
    // Selecting the restored session in the Bard view shows its private recap again.
    const state=JSON.stringify(bardState(store,archived.id));
    for(const marker of [M.note,M.speech,M.roll,M.recap,M.player])assert.ok(state.includes(marker),marker+' in restored bard state');
    store.close();
  }finally{f.done();}
});

test('Sheet observations stay visible and rolls outside any archived window are untouched',()=>{
  const f=fixture();
  try{
    const {store}=build(f.file);
    const before=Date.now()-60000;// a roll observed before the archived session existed
    store.ingest(roll20('earlier-roll','Tobin Hale attacks ZqEarlierRoll Attack Total: 8',before));
    const activity=JSON.stringify(store.workspace('activity'));
    assert.ok(activity.includes('ZqEarlierRoll'));
    assert.equal(activity.includes(M.roll),false);
    store.close();
  }finally{f.done();}
});

test('Backups are complete VACUUM copies (archived data kept for restore), opened read-only here',()=>{
  const f=fixture();
  try{
    const {store,archived}=build(f.file);
    const copy=path.join(f.dir,'backup.sqlite');
    store.backup(copy);
    store.close();
    const db=new DatabaseSync(copy,{readOnly:true});
    try{
      const row=db.prepare('SELECT archived FROM bard_sessions WHERE id=?').get(archived.id) as {archived:number};
      assert.equal(row.archived,1,'backup preserves the archived flag, so restoring a backup keeps it hidden');
      assert.ok((db.prepare('SELECT COUNT(*) n FROM bard_entries WHERE session_id=?').get(archived.id) as {n:number}).n>=3);
    }finally{db.close();}
  }finally{f.done();}
});

test('main.ts resolves every session-scoped IPC through sessions()/Chronicle guards, never archivedSessions()',()=>{
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  // archivedSessions() only feeds the restore list (bard-state) and backup-retention day keys.
  const uses=[...main.matchAll(/archivedSessions\(\)/g)].length;
  assert.equal(uses,2);
  const state=main.slice(main.indexOf("ipcMain.handle('bard-state'"),main.indexOf("ipcMain.handle('bard-copy-voice-setup'"));
  assert.match(state,/const sessions=store\.chronicle\.sessions\(\);/);
  assert.match(state,/sessions\.find\(s=>s\.id===id\):undefined\)\|\|sessions\[0\]/);
  for(const channel of ['bard-generate','bard-generate-player','bard-generate-session-recap','bard-revise-player','bard-export-player','bard-export']){
    const start=main.indexOf("ipcMain.handle('"+channel+"'");
    assert.ok(start>0,channel);
    const body=main.slice(start,main.indexOf('ipcMain.handle(',start+20));
    assert.match(body,/store\.chronicle\.sessions\(\)\.find\(/,channel+' must look the session up among non-archived sessions');
  }
  // Raw SQL against session tables lives only in Chronicle (whose methods all call allowed()).
  assert.equal(/bard_entries|bard_recaps|bard_player_recaps|bard_audio_clips/.test(main),false);
  const store=readFileSync(new URL('../src/desktop/store.ts',import.meta.url),'utf8');
  assert.equal(/bard_entries|bard_recaps|bard_player_recaps|bard_audio_clips/.test(store),false);
  // Every events read in CaptureStore applies the archived-window filter, except
  // sheet-only counts and the ingest de-duplication lookup by id.
  for(const match of store.matchAll(/FROM events/g)){
    const after=store.slice(match.index!,match.index!+140);
    const ok=after.includes('VISIBLE_EVENT')||/^FROM events WHERE source='dndbeyond'/.test(after)||/^FROM events WHERE id=\?/.test(after);
    assert.ok(ok,'unfiltered events read: '+after.slice(0,90));
  }
});
