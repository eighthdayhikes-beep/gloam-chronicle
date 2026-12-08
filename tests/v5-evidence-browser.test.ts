import test from 'node:test';
import assert from 'node:assert/strict';
import {CaptureStore} from '../src/desktop/store.ts';

test('Player-safe evidence browsing can reach the oldest entry in a long session without automatic selection',()=>{
 const store=new CaptureStore(':memory:');
 try {
  const s=store.chronicle.start('Long synthetic Chronicle');
  const ids:string[]=[];
  const started=Date.now()-180000;
  for(let i=0;i<167;i++){
   const entry=store.chronicle.add(s.id,'gm-note','Fixture narrator',i===3?'Unique safe marker at the beginning':'Synthetic event '+i,{observedAt:started+i*1000});
   ids.push(entry.id);
  }
  store.chronicle.end(s.id);
  const all:string[]=[];
  let offset=0;
  for(let page=0;page<4;page++){
   const found=store.chronicle.evidencePage(s.id,'',offset);
   assert.ok(found.entries.length<=60);
   all.push(...found.entries.map(e=>e.id));
   if(found.nextOffset===null)break;
   assert.equal(found.nextOffset,offset+60);
   offset=found.nextOffset;
  }
  assert.equal(all.length,167);
  assert.equal(new Set(all).size,167);
  assert.equal(all.at(-1),ids[0]);
  assert.equal(store.chronicle.evidencePage(s.id,'Unique safe marker',0).entries[0]?.id,ids[3]);
  assert.deepEqual(store.chronicle.evidencePage(s.id,'missing event',0),{entries:[],nextOffset:null});
  assert.equal(store.chronicle.playerSafeEvidence(s.id,[ids[3]])[0]?.id,ids[3]);
  assert.equal(store.chronicle.playerRecap(s.id),null,'Browsing must never generate or approve a recap');
 }finally{store.close();}
});

test('Archived sessions never leak through paginated evidence API, including search and late pages',()=>{
 const store=new CaptureStore(':memory:');
 try{
  const hidden=store.chronicle.start('Archive for privacy');
  store.chronicle.add(hidden.id,'gm-note','GM','Old Mother Grell secret spoiler');
  store.chronicle.end(hidden.id);
  const visible=store.chronicle.start('Allowed session');
  store.chronicle.add(visible.id,'gm-note','GM','Visible harmless fact');
  store.chronicle.end(visible.id);
  store.chronicle.archiveSession(hidden.id);
  assert.throws(()=>store.chronicle.evidencePage(hidden.id,'Grell',0),/archived/);
  assert.throws(()=>store.chronicle.evidencePage(hidden.id,'',60),/archived/);
  assert.equal(store.chronicle.evidencePage(visible.id,'Grell',0).entries.length,0);
  assert.equal(store.chronicle.evidencePage(visible.id,'',0).entries.length,1);
  assert.throws(()=>store.chronicle.evidencePage(visible.id,'',-1),/Invalid journal search/);
  assert.throws(()=>store.chronicle.evidencePage(visible.id,'',1000001),/Invalid journal search/);
  assert.throws(()=>store.chronicle.evidencePage(visible.id,'X'.repeat(121),0),/Invalid journal search/);
  store.chronicle.restoreSession(hidden.id);
  assert.equal(store.chronicle.evidencePage(hidden.id,'Grell',0).entries.length,1);
 }finally{store.close();}
});

test('Evidence search treats SQL wildcard input literally so it cannot access unrelated rows',()=>{
 const store=new CaptureStore(':memory:');
 try{
  const s=store.chronicle.start('Escaped search');
  store.chronicle.add(s.id,'gm-note','GM','The 100% ward is in place.');
  store.chronicle.add(s.id,'gm-note','GM','The _ underscore is literal.');
  store.chronicle.add(s.id,'gm-note','GM','The ordinary token has no wildcard.');
  store.chronicle.end(s.id);
  assert.equal(store.chronicle.evidencePage(s.id,'100%',0).entries.length,1);
  assert.equal(store.chronicle.evidencePage(s.id,'_',0).entries.length,1);
 }finally{store.close();}
});
