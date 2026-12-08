import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {backupsToPrune,pruneBackups,backupStatus,localDay} from '../src/desktop/backup-retention.ts';
import {CaptureStore} from '../src/desktop/store.ts';

const at=(y:number,m:number,d:number,h=12)=>new Date(y,m-1,d,h).getTime();
const name=(ms:number)=>ms+'.sqlite';

test('Retention keeps the newest five plus the last backup of every game night',()=>{
  const files=[
    // Day 1: three launches, then a game night
    name(at(2026,11,17,13)),name(at(2026,11,17,19)),name(at(2026,11,17,22)),
    // Day 2: a game night, two launches
    name(at(2026,11,18,18)),name(at(2026,11,18,23)),
    // Days 3 to 7: one launch a day, no games
    ...[19,20,21,22,23].map(d=>name(at(2026,11,d,9))),
    'notes.txt','ravenloft-backup.sqlite','123.sqlite'
  ];
  const doomed=new Set(backupsToPrune(files,[localDay(at(2026,11,17)),localDay(at(2026,11,18))]));
  // Newest five (Nov 19-23) kept; last of Nov 17 (22:00) and Nov 18 (23:00) kept.
  assert.deepEqual([...doomed].sort(),[name(at(2026,11,17,13)),name(at(2026,11,17,19)),name(at(2026,11,18,18))].sort());
  for(const other of ['notes.txt','ravenloft-backup.sqlite','123.sqlite'])assert.equal(doomed.has(other),false,'unrecognised files are never deleted');
});

test('Fewer backups than the limit: nothing is deleted',()=>{
  assert.deepEqual(backupsToPrune([name(at(2026,11,1)),name(at(2026,11,2))],[]),[]);
});

test('Pruning deletes only matching files in the backup folder and reports status',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'rl5-backups-'));
  try{
    for(let d=1;d<=9;d++)writeFileSync(path.join(dir,name(at(2026,10,d))),'x'.repeat(10));
    writeFileSync(path.join(dir,'keep-me.txt'),'mine');
    const removed=pruneBackups(dir,[localDay(at(2026,10,2))]);
    assert.equal(removed.length,3,'9 backups - newest 5 - Oct 2 game night = 3');
    assert.ok(readdirSync(dir).includes(name(at(2026,10,2))));
    assert.ok(readdirSync(dir).includes('keep-me.txt'));
    assert.deepEqual(backupStatus(dir),{count:6,bytes:60,newest:at(2026,10,9)});
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('Bulk review: dismiss every pending roll suggestion at once, leave others and reviewed items alone',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'rl5-bulk-'));
  const store=new CaptureStore(path.join(dir,'c.sqlite'));
  try{
    const c=store.chronicle;
    const s=c.start('Bulk Night');
    c.setRecordingArmed(s.id,true,true,false);
    c.add(s.id,'public-roll20','Mira Ashgrove','spell: Guiding Bolt {20} Radiant Damage 28');
    c.add(s.id,'public-roll20','Bram','check: Perception { 14 }');
    c.add(s.id,'transcript','Player','I attack the tree blight with my sword.',{consentAcknowledged:true});
    c.end(s.id);
    const before=c.pendingEventCounts(s.id);
    assert.ok(before['public-roll']>=2,JSON.stringify(before));
    const first=c.eventCandidates(s.id).find(e=>e.kind==='public-roll')!;
    c.reviewEventCandidate(s.id,first.id,'confirmed');
    c.saveRecap(s.id,'old draft','m');
    const result=c.reviewPendingEvents(s.id,'dismissed','public-roll');
    assert.equal(result.changed,before['public-roll']-1);
    const after=c.eventCandidates(s.id);
    assert.equal(after.find(e=>e.id===first.id)!.status,'confirmed','a GM decision is never overwritten');
    assert.equal(after.filter(e=>e.kind==='public-roll'&&e.status==='pending').length,0);
    assert.equal(c.pendingEventCounts(s.id)['public-roll'],undefined);
    assert.equal(c.recap(s.id),null,'recap built on old reviews is cleared');
    assert.throws(()=>c.reviewPendingEvents(s.id,'pending' as any,null));
    assert.throws(()=>c.reviewPendingEvents(s.id,'dismissed','x; DROP TABLE'));
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
