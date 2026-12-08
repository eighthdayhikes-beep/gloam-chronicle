import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync,readdirSync,readFileSync,writeFileSync,copyFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';

// Archive/restore/delete at scale. Disposable V5-only fixture
// databases in os.tmpdir(); synthetic sessions only. Default size keeps the suite fast;
// RAVENLOFT_SCALE=50000 runs the full-size measurement.
const SCALE=Math.max(300,Number.parseInt(process.env.RAVENLOFT_SCALE||'',10)||3000);
const CLIPS=Math.min(300,Math.floor(SCALE/10));
const ROLL_EVENTS=Math.floor(SCALE/5);
const TITLE='Synthetic scale night';
const MARK='ZqScaleDeleteMarker';
const SHEET='Tobin Hale MANAGE Level 9 Ability Scores CURRENT 25 / MAX Max hit points 57 TEMP 11 ARMOR CLASS ARMOR 14 CLASS INITIATIVE INITIATIVE + 3';
const fixture=()=>{const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-scale-'));return {dir,file:path.join(dir,'db','campaign.sqlite'),done:()=>{try{rmSync(dir,{recursive:true,force:true});}catch{}}};};
const ms=(start:bigint)=>Number(process.hrtime.bigint()-start)/1e6;
const roll20=(id:string,text:string,observedAt:number)=>({url:'https://app.roll20.net/editor/?viewas=',kind:'roll20-event',visibility:'public',id,text,author:'Tobin Hale',observedAt});

const sessionTables=(store:CaptureStore)=>(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'bard_%'").all() as {name:string}[]).map(r=>r.name);
function rowsFor(store:CaptureStore,sessionId:string,entryIds:string[]){
  const counts:Record<string,number>={};
  for(const table of sessionTables(store)){
    const cols=(store.db.prepare('PRAGMA table_info('+table+')').all() as {name:string}[]).map(c=>c.name);
    let n=0;
    if(cols.includes('session_id'))n+=(store.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE session_id=?').get(sessionId) as {n:number}).n;
    else if(table==='bard_sessions')n+=(store.db.prepare('SELECT COUNT(*) n FROM bard_sessions WHERE id=?').get(sessionId) as {n:number}).n;
    else if(cols.includes('entry_id'))n+=(store.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE entry_id IN (SELECT value FROM json_each(?))').get(JSON.stringify(entryIds)) as {n:number}).n;
    else throw Error('Unclassified session table '+table+'; extend the orphan check');
    counts[table]=n;
  }
  return counts;
}
function allCounts(store:CaptureStore){
  const tables=(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {name:string}[]).map(r=>r.name);
  return Object.fromEntries(tables.map(t=>[t,(store.db.prepare('SELECT COUNT(*) n FROM '+t).get() as {n:number}).n]));
}
const windowEvents=(store:CaptureStore,started:number,ended:number)=>
  (store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='roll20' AND observed>=? AND observed<=?").get(started,ended) as {n:number}).n;

/** One large session: SCALE journal entries (CLIPS of them speech with voice clips read from
 *  placeholder WAV files), ROLL_EVENTS Roll20 events in its window, and a recap of each kind. */
function buildLarge(store:CaptureStore,clipDir:string){
  const s=store.chronicle.start(TITLE);
  store.chronicle.setRecordingArmed(s.id,true,true,true);
  const ids:string[]=[];
  const clipEvery=Math.floor(SCALE/CLIPS);
  let clips=0;
  for(let i=0;i<SCALE;i++){
    if(i%clipEvery===0&&clips<CLIPS){
      clips++;
      const file=path.join(clipDir,'clip-'+i+'.wav');
      writeFileSync(file,Buffer.from([82,73,70,70,i%251,(i>>8)%251]));
      ids.push(store.chronicle.add(s.id,'transcript','Fixture player '+(i%7),'we attack the zombie at the gate '+i+' '+MARK,
        {consentAcknowledged:true,wav:new Uint8Array(readFileSync(file))}).id);
    }else if(i%4===1){
      ids.push(store.chronicle.add(s.id,'public-roll20','Tobin Hale','Attack: Longsword '+i+' Attack Total: '+(i%20)).id);
    }else{
      ids.push(store.chronicle.add(s.id,'gm-note','GM','Synthetic note '+i+' the party rests '+MARK).id);
    }
  }
  // A live-ingested public roll also writes one journal entry: SCALE+1 entries in total.
  store.ingest(roll20('scale-ingested','Tobin Hale attacks '+MARK+' Attack Total: 19',Date.now()));
  store.chronicle.end(s.id);
  ids.push(...(store.db.prepare('SELECT id FROM bard_entries WHERE session_id=? AND id NOT IN (SELECT value FROM json_each(?))')
    .all(s.id,JSON.stringify(ids)) as {id:string}[]).map(r=>r.id));
  const session=store.chronicle.sessions().find(x=>x.id===s.id)!;
  // Bulk Roll20 events: copies of a really parsed public roll (so Activity would render
  // them), spread across the session window.
  const template=store.db.prepare("SELECT kind,payload,source_id FROM events WHERE source='roll20' LIMIT 1").get() as {kind:string;payload:string;source_id:string};
  assert.ok(template&&template.payload.includes(MARK),'template roll parsed');
  const insert=store.db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?)');
  store.db.exec('BEGIN');
  for(let i=0;i<ROLL_EVENTS;i++){
    const at=session.started+Math.floor((session.ended!-session.started)*i/Math.max(1,ROLL_EVENTS));
    insert.run('scale-roll-'+i,'roll20',template.source_id,template.kind,template.payload,at,at);
  }
  store.db.exec('COMMIT');
  store.chronicle.saveRecap(s.id,'Private recap '+MARK,'fixture-model');
  store.chronicle.savePlayerRecap(s.id,'Player recap '+MARK,'fixture-model',180,[ids[1]],'Safe fact');
  return {session,ids};
}

test('Scale: archive, restore, backup, delete and restore-from-backup on a '+SCALE+'-entry synthetic session',(t)=>{
  const f=fixture();
  const clipDir=mkdtempSync(path.join(f.dir,'clips-'));
  try{
    let store=new CaptureStore(f.file);
    // Throwaway fixture only: skip fsync per commit so building tens of thousands of
    // entries through the real add() path stays fast. Lifecycle calls run normally.
    store.db.exec('PRAGMA synchronous=OFF');
    // A small unrelated session and a D&D Beyond sheet observation that must both survive.
    const keep=store.chronicle.start('Synthetic keep');
    store.chronicle.add(keep.id,'gm-note','GM','Keep note');
    store.chronicle.end(keep.id);
    store.ingest({url:'https://www.dndbeyond.com/characters/1001',text:SHEET,section:'ACTIONS',observedAt:Date.now()});
    const sheets=(store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='dndbeyond'").get() as {n:number}).n;

    let t0=process.hrtime.bigint();
    const {session,ids}=buildLarge(store,clipDir);
    const timings:Record<string,number>={build:ms(t0)};
    const before=rowsFor(store,session.id,ids);
    assert.equal(before.bard_entries,SCALE+1);
    assert.equal(before.bard_audio_clips,CLIPS);
    assert.ok(before.bard_event_candidates>0,'fixture indexes event candidates');
    const inWindow=windowEvents(store,session.started,session.ended!);
    assert.ok(inWindow>=ROLL_EVENTS,'Roll20 events fall inside the session window');

    t0=process.hrtime.bigint();store.chronicle.archiveSession(session.id);timings.archive=ms(t0);
    assert.equal(store.chronicle.sessions().some(s=>s.id===session.id),false);
    t0=process.hrtime.bigint();const hidden=store.dashboard();store.workspace('activity');timings.dashboardAndActivityWhileArchived=ms(t0);
    assert.equal(hidden.counts.totalEvents,sheets,'archived rolls are hidden from the dashboard count');
    store.close();
    store=new CaptureStore(f.file);
    t0=process.hrtime.bigint();store.chronicle.restoreSession(session.id);timings.restore=ms(t0);
    assert.deepEqual(rowsFor(store,session.id,ids),before,'restore keeps every row');
    assert.equal(store.chronicle.entryCount(session.id),SCALE+1);

    // Deletion guards.
    for(const wrong of ['',TITLE.toLowerCase(),' '+TITLE,TITLE+' ','Synthetic scale nigh'])
      assert.throws(()=>store.chronicle.deleteSession(session.id,wrong),/exact session title/);
    assert.throws(()=>store.chronicle.deleteSession(session.id,undefined as unknown as string),/exact session title/);
    assert.throws(()=>store.chronicle.deleteSession('00000000-0000-4000-8000-000000000000',TITLE),/not found/);
    assert.deepEqual(rowsFor(store,session.id,ids),before,'refused deletes change nothing');

    const backup=path.join(f.dir,'backup.sqlite');
    const fullBefore=allCounts(store);
    t0=process.hrtime.bigint();store.backup(backup);timings.backup=ms(t0);

    t0=process.hrtime.bigint();store.chronicle.deleteSession(session.id,TITLE);timings.delete=ms(t0);
    store.close();
    store=new CaptureStore(f.file);
    for(const [table,n] of Object.entries(rowsFor(store,session.id,ids)))assert.equal(n,0,table+' retained deleted-session rows');
    assert.equal(windowEvents(store,session.started,session.ended!),0,'deleted-session Roll20 events are gone');
    assert.equal((store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='dndbeyond'").get() as {n:number}).n,sheets,'sheet observations survive');
    assert.equal(store.dashboard().counts.totalEvents,sheets,'deleted rolls do not reappear in the dashboard');
    assert.equal(JSON.stringify(store.workspace('activity')).includes(MARK),false,'deleted rolls do not reappear in Activity');
    assert.equal(JSON.stringify(store.recentRolls(200)).includes(MARK),false);
    assert.equal(store.chronicle.entryCount(keep.id),1,'unrelated session untouched');
    assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length,0);
    assert.equal((store.db.prepare('PRAGMA integrity_check').get() as {integrity_check:string}).integrity_check,'ok');
    store.close();
    // secure_delete + WAL checkpoint: the deleted text is not left in the database files.
    const dbFiles=readdirSync(path.dirname(f.file));
    assert.ok(dbFiles.every(name=>/^campaign\.sqlite(-wal|-shm)?$/.test(name)),'no stray files beside the database: '+dbFiles.join(','));
    for(const name of dbFiles)assert.equal(readFileSync(path.join(path.dirname(f.file),name)).includes(MARK),false,name+' still holds deleted text');
    // Voice clips live in the database only; the app never writes or removes clip files.
    assert.equal(readdirSync(clipDir).length,CLIPS,'placeholder clip sources untouched');

    // Restore from the pre-delete backup: every count matches.
    for(const suffix of ['','-wal','-shm'])if(existsSync(f.file+suffix))rmSync(f.file+suffix);
    copyFileSync(backup,f.file);
    t0=process.hrtime.bigint();store=new CaptureStore(f.file);timings.reopenFromBackup=ms(t0);
    assert.deepEqual(allCounts(store),fullBefore,'backup restores every table');
    assert.deepEqual(rowsFor(store,session.id,ids),before);
    assert.equal(windowEvents(store,session.started,session.ended!),inWindow);
    assert.equal(store.chronicle.readClip(session.id,ids[0])?.length,6);
    assert.equal(store.chronicle.recap(session.id)?.draft,'Private recap '+MARK);
    store.close();
    const line='V5 lifecycle scale '+SCALE+' entries / '+CLIPS+' clips / '+ROLL_EVENTS+' roll events (ms): '+
      Object.entries(timings).map(([k,v])=>k+'='+v.toFixed(1)).join(' ');
    t.diagnostic(line);
    if(process.env.RAVENLOFT_SCALE)console.log(line);
  }finally{f.done();}
});

test('Delete removes the deleted session\'s Roll20 events but keeps those inside another session\'s window',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const base=Date.now()-3*3600000;
    const make=(title:string)=>{const s=store.chronicle.start(title);store.chronicle.end(s.id);return s;};
    const gone=make('Synthetic deleted night');
    const overlap=make('Synthetic overlapping night');
    const archived=make('Synthetic archived neighbour');
    // Synthetic windows: deleted [base, base+60m]; overlapping [base+50m, base+90m];
    // archived neighbour [base+100m, base+120m].
    const set=store.db.prepare('UPDATE bard_sessions SET started=?,ended=? WHERE id=?');
    set.run(base,base+60*60000,gone.id);
    set.run(base+50*60000,base+90*60000,overlap.id);
    set.run(base+100*60000,base+120*60000,archived.id);
    store.chronicle.archiveSession(archived.id);
    const at=(minutes:number)=>base+minutes*60000;
    store.ingest(roll20('only-deleted','Tobin Hale attacks ZqDeletedOnly Attack Total: 11',at(10)));
    store.ingest(roll20('deleted-edge','Tobin Hale attacks ZqDeletedEdge Attack Total: 12',at(0)));
    store.ingest(roll20('shared','Tobin Hale attacks ZqSharedOverlap Attack Total: 13',at(55)));
    store.ingest(roll20('overlap-only','Tobin Hale attacks ZqOverlapOnly Attack Total: 14',at(80)));
    store.ingest(roll20('archived-only','Tobin Hale attacks ZqArchivedOnly Attack Total: 15',at(110)));
    store.ingest(roll20('between','Tobin Hale attacks ZqOutsideAll Attack Total: 16',at(95)));
    store.ingest({url:'https://www.dndbeyond.com/characters/1001',text:SHEET,section:'ACTIONS',observedAt:at(20)});
    const ids=()=>(store.db.prepare("SELECT source_id,source,payload FROM events").all() as {source:string;payload:string}[])
      .map(r=>r.source==='dndbeyond'?'sheet':(/Zq\w+/.exec(r.payload)||['?'])[0]).sort();
    assert.ok(ids().includes('ZqDeletedOnly'),'fixture parsed the synthetic roll');
    assert.ok(JSON.stringify(store.workspace('activity')).includes('ZqDeletedOnly'),'visible before delete');

    // A refused delete removes nothing.
    assert.throws(()=>store.chronicle.deleteSession(gone.id,'synthetic deleted night'),/exact session title/);
    assert.equal(ids().length,7);

    store.chronicle.deleteSession(gone.id,'Synthetic deleted night');
    assert.deepEqual(ids(),['ZqArchivedOnly','ZqOutsideAll','ZqOverlapOnly','ZqSharedOverlap','sheet']);
    const activity=JSON.stringify(store.workspace('activity'));
    assert.equal(activity.includes('ZqDeletedOnly')||activity.includes('ZqDeletedEdge'),false,'deleted rolls do not reappear');
    assert.ok(activity.includes('ZqSharedOverlap')&&activity.includes('ZqOverlapOnly'),'overlapping remaining session keeps its rolls');
    assert.equal(activity.includes('ZqArchivedOnly'),false,'archived neighbour stays hidden');
    // Restoring the archived neighbour still brings its roll back.
    store.chronicle.restoreSession(archived.id);
    assert.ok(JSON.stringify(store.workspace('activity')).includes('ZqArchivedOnly'));
    store.close();
  }finally{f.done();}
});

test('Delete keeps Roll20 events observed after a still-active session started',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const base=Date.now()-3600000;
    const old=store.chronicle.start('Synthetic earlier night');store.chronicle.end(old.id);
    const live=store.chronicle.start('Synthetic live night');
    // Corrupt/odd clock case: the active session began inside the ended session's window.
    store.db.prepare('UPDATE bard_sessions SET started=?,ended=? WHERE id=?').run(base,base+30*60000,old.id);
    store.db.prepare('UPDATE bard_sessions SET started=? WHERE id=?').run(base+20*60000,live.id);
    store.ingest(roll20('old','Tobin Hale attacks ZqOldOnly Attack Total: 11',base+10*60000));
    store.ingest(roll20('live','Tobin Hale attacks ZqLiveRoll Attack Total: 12',base+25*60000));
    assert.throws(()=>store.chronicle.deleteSession(live.id,'Synthetic live night'),/live or armed/);
    store.chronicle.deleteSession(old.id,'Synthetic earlier night');
    const payloads=JSON.stringify(store.db.prepare("SELECT payload FROM events WHERE source='roll20'").all());
    assert.equal(payloads.includes('ZqOldOnly'),false);
    assert.ok(payloads.includes('ZqLiveRoll'),'active session roll kept');
    store.close();
  }finally{f.done();}
});

test('Delete is refused for an active session and for an ended session still marked armed',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const s=store.chronicle.start('Synthetic guard night');
    store.chronicle.setRecordingArmed(s.id,true,true,true);
    store.chronicle.add(s.id,'transcript','Fixture player','we hold the line',{consentAcknowledged:true,wav:new Uint8Array([82,73,70,70])});
    assert.throws(()=>store.chronicle.deleteSession(s.id,'Synthetic guard night'),/live or armed/);
    store.chronicle.end(s.id);
    // end() disarms; simulate a stuck armed flag on an ended session.
    store.db.prepare('UPDATE bard_recording SET armed=1 WHERE session_id=?').run(s.id);
    assert.throws(()=>store.chronicle.deleteSession(s.id,'Synthetic guard night'),/live or armed/);
    assert.equal(store.chronicle.entryCount(s.id),1,'nothing removed');
    store.db.prepare('UPDATE bard_recording SET armed=0 WHERE session_id=?').run(s.id);
    assert.equal(store.chronicle.deleteSession(s.id,'Synthetic guard night'),true);
    store.close();
  }finally{f.done();}
});

test('A deleted session\'s Roll20 message re-rendered later does not come back as an event or journal entry',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const old=store.chronicle.start('Synthetic deleted roll night');
    const first=Date.now()-60000;
    store.db.prepare('UPDATE bard_sessions SET started=? WHERE id=?').run(first-1000,old.id);
    store.ingest(roll20('v5msg_-Nrerender1','Tobin Hale attacks ZqRerenderMarker Attack Total: 17',first));
    store.chronicle.end(old.id);
    store.chronicle.deleteSession(old.id,'Synthetic deleted roll night');
    assert.equal((store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='roll20'").get() as {n:number}).n,0);
    const tomb=store.db.prepare('SELECT * FROM deleted_events').all() as {id:string}[];
    assert.equal(tomb.length,1);
    assert.equal(JSON.stringify(tomb).includes('Zq'),false,'tombstone holds only the id hash');
    const live=store.chronicle.start('Synthetic next night');
    // Roll20 reloads its chat history: same message id, observed now.
    const result=store.ingest(roll20('v5msg_-Nrerender1','Tobin Hale attacks ZqRerenderMarker Attack Total: 17',Date.now()));
    assert.deepEqual(result,{ok:true,ignored:true});
    assert.equal((store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='roll20'").get() as {n:number}).n,0);
    assert.equal(store.chronicle.entryCount(live.id),0,'no journal entry in the active session');
    assert.equal(JSON.stringify([store.dashboard(),store.workspace('activity'),store.recentRolls(200)]).includes('ZqRerenderMarker'),false);
    // A genuinely new message still captures normally.
    store.ingest(roll20('v5msg_-Nfresh2','Tobin Hale attacks ZqFreshMarker Attack Total: 9',Date.now()));
    assert.equal(store.chronicle.entryCount(live.id),1);
    store.close();
  }finally{f.done();}
});

test('Re-rendering an archived session\'s roll refreshes its payload but never moves it out of the archived window',()=>{
  const f=fixture();
  try{
    const store=new CaptureStore(f.file);
    const old=store.chronicle.start('Synthetic archived roll night');
    const first=Date.now()-60000;
    store.db.prepare('UPDATE bard_sessions SET started=? WHERE id=?').run(first-1000,old.id);
    store.ingest(roll20('v5msg_-Narch1','Tobin Hale attacks ZqArchRerender Attack Total: 17',first));
    store.chronicle.end(old.id);
    store.chronicle.archiveSession(old.id);
    const live=store.chronicle.start('Synthetic next night');
    store.ingest(roll20('v5msg_-Narch1','Tobin Hale attacks ZqArchRerender Attack Total: 18',Date.now()));
    const row=store.db.prepare("SELECT observed,payload,received FROM events WHERE source='roll20'").get() as {observed:number;payload:string;received:number};
    assert.equal(row.observed,first,'observed keeps the first sighting');
    assert.ok(row.payload.includes('18'),'payload still refreshes on re-render');
    assert.ok(row.received>=first);
    assert.equal(store.chronicle.entryCount(live.id),0,'re-render writes no journal entry');
    assert.equal(JSON.stringify([store.dashboard(),store.workspace('activity'),store.recentRolls(200)]).includes('ZqArchRerender'),false,'still hidden while archived');
    store.close();
  }finally{f.done();}
});

test('Deleting a still-archived session removes and tombstones its rolls, leaves no orphans and keeps other sessions intact',()=>{
  const f=fixture();
  try{
    let store=new CaptureStore(f.file);
    const base=Date.now()-4*3600000;
    const at=(minutes:number)=>base+minutes*60000;
    const set=store.db.prepare('UPDATE bard_sessions SET started=?,ended=? WHERE id=?');
    // Unrelated sessions that must survive: one ended and visible, one archived.
    const keep=store.chronicle.start('Synthetic visible keeper');
    store.chronicle.add(keep.id,'gm-note','GM','Keeper note ZqKeepVisible');
    store.chronicle.end(keep.id);
    set.run(at(100),at(120),keep.id);
    const keepArchived=store.chronicle.start('Synthetic archived keeper');
    store.chronicle.add(keepArchived.id,'gm-note','GM','Archived keeper note ZqKeepArchived');
    store.chronicle.end(keepArchived.id);
    set.run(at(130),at(150),keepArchived.id);
    store.chronicle.archiveSession(keepArchived.id);
    // The session that is deleted while still archived.
    const doomed=store.chronicle.start('Synthetic archived doomed night');
    store.db.prepare('UPDATE bard_sessions SET started=? WHERE id=?').run(at(0),doomed.id);
    store.chronicle.setRecordingArmed(doomed.id,true,true,true);
    store.ingest(roll20('v5msg_-Narch1','Tobin Hale attacks ZqArchDoomedA Attack Total: 11',at(10)));
    store.ingest(roll20('v5msg_-Narch2','Tobin Hale attacks ZqArchDoomedB Attack Total: 12',at(20)));
    const clip=store.chronicle.add(doomed.id,'transcript','Fixture player 1','we flee ZqArchDoomedSpeech',
      {consentAcknowledged:true,wav:new Uint8Array([82,73,70,70,1,2])});
    store.chronicle.add(doomed.id,'gm-note','GM','Doomed note ZqArchDoomedNote');
    store.chronicle.end(doomed.id);
    set.run(at(0),at(60),doomed.id);
    store.ingest(roll20('v5msg_-Nkeep1','Tobin Hale attacks ZqKeepRoll Attack Total: 13',at(110)));
    store.ingest(roll20('v5msg_-Nkeep2','Tobin Hale attacks ZqKeepArchivedRoll Attack Total: 14',at(140)));
    store.chronicle.saveRecap(doomed.id,'Private recap ZqArchDoomedRecap','fixture-model');
    store.chronicle.savePlayerRecap(doomed.id,'Player recap ZqArchDoomedRecap','fixture-model',180,[clip.id],'Safe fact');
    const doomedIds=(store.db.prepare('SELECT id FROM bard_entries WHERE session_id=?').all(doomed.id) as {id:string}[]).map(r=>r.id);
    assert.ok(doomedIds.length>=4,'doomed session holds the ingested rolls and notes');
    const before=rowsFor(store,doomed.id,doomedIds);
    assert.equal(before.bard_audio_clips,1);
    assert.ok(before.bard_event_candidates>0&&before.bard_recaps===1&&before.bard_player_recaps===1);
    assert.equal(windowEvents(store,at(0),at(60)),2);
    const keepCounts=[rowsFor(store,keep.id,[]),rowsFor(store,keepArchived.id,[])];
    store.chronicle.archiveSession(doomed.id);
    assert.ok(store.chronicle.archivedSessions().some(s=>s.id===doomed.id),'still archived when deleted');

    assert.throws(()=>store.chronicle.deleteSession(doomed.id,'synthetic archived doomed night'),/exact session title/);
    assert.deepEqual(rowsFor(store,doomed.id,doomedIds),before,'a refused delete of an archived session changes nothing');
    assert.equal(store.chronicle.deleteSession(doomed.id,'Synthetic archived doomed night'),true);
    store.close();
    store=new CaptureStore(f.file);
    for(const [table,n] of Object.entries(rowsFor(store,doomed.id,doomedIds)))assert.equal(n,0,table+' retained deleted-session rows');
    assert.equal(store.chronicle.archivedSessions().some(s=>s.id===doomed.id),false);
    assert.equal(windowEvents(store,at(0),at(60)),0,'archived session rolls removed');
    const tomb=store.db.prepare('SELECT * FROM deleted_events').all() as {id:string}[];
    assert.equal(tomb.length,2,'both removed rolls tombstoned');
    assert.equal(JSON.stringify(tomb).includes('Zq'),false,'tombstone holds only id hashes');
    // A Roll20 re-render of a deleted archived-session roll is ignored.
    const live=store.chronicle.start('Synthetic next night');
    assert.deepEqual(store.ingest(roll20('v5msg_-Narch1','Tobin Hale attacks ZqArchDoomedA Attack Total: 11',Date.now())),{ok:true,ignored:true});
    assert.equal(store.chronicle.entryCount(live.id),0);
    store.chronicle.end(live.id);
    // Orphans: no row anywhere refers to a missing session or entry.
    for(const table of sessionTables(store)){
      const cols=(store.db.prepare('PRAGMA table_info('+table+')').all() as {name:string}[]).map(c=>c.name);
      if(cols.includes('session_id'))assert.equal((store.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE session_id NOT IN (SELECT id FROM bard_sessions)').get() as {n:number}).n,0,table+' orphan session rows');
      if(cols.includes('entry_id'))assert.equal((store.db.prepare('SELECT COUNT(*) n FROM '+table+' WHERE entry_id NOT IN (SELECT id FROM bard_entries)').get() as {n:number}).n,0,table+' orphan entry rows');
    }
    const text=JSON.stringify([store.dashboard(),store.workspace('activity'),store.recentRolls(200),store.db.prepare('SELECT * FROM bard_entries').all()]);
    assert.equal(/ZqArchDoomed/.test(text),false,'deleted archived-session content does not reappear');
    // Other sessions intact, including their rolls.
    assert.deepEqual([rowsFor(store,keep.id,[]),rowsFor(store,keepArchived.id,[])],keepCounts);
    assert.equal(store.chronicle.entryCount(keep.id),1);
    assert.ok(store.chronicle.archivedSessions().some(s=>s.id===keepArchived.id),'archived keeper still archived');
    assert.ok(text.includes('ZqKeepRoll'),'visible keeper roll kept');
    assert.equal(windowEvents(store,at(130),at(150)),1,'archived keeper roll kept');
    store.chronicle.restoreSession(keepArchived.id);
    assert.equal(store.chronicle.entryCount(keepArchived.id),1);
    assert.equal(store.db.prepare('PRAGMA foreign_key_check').all().length,0);
    assert.equal((store.db.prepare('PRAGMA integrity_check').get() as {integrity_check:string}).integrity_check,'ok');
    store.close();
  }finally{f.done();}
});
