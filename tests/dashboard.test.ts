import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CaptureStore} from '../src/desktop/store.ts';

const make=()=>new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'ravenloft-gm-dashboard-')),'campaign.sqlite'));

test('GM dashboard is safe and truthful with no imported campaign data',()=>{
  const store=make();
  try{
    const result=store.dashboard();
    assert.equal(result.party.length,0);
    assert.equal(result.counts.publicRolls,0);
    assert.equal(result.session,null);
    assert.equal(result.voice,null);
    assert.equal(result.lastRollObserved,null);
    assert.equal(result.newestSheetObserved,null);
    assert.equal(result.recentNotes.length,0);
    assert.equal(JSON.stringify(result).includes(store.voiceToken()),false);
    assert.equal(JSON.stringify(result).includes(store.token()),false);
  }finally{store.close();}
});

test('GM dashboard summarizes the seven synthetic party slots without sending private sheet text',()=>{
  const store=make();
  const names=['Mira','Tobin','Elric','Bram','Selka','Ossa n','Thes sa'];
  try{
    const now=Date.now();
    for(let i=0;i<7;i++){
      const fields={name:{value:names[i]},level:{value:9},hpCurrent:{value:35+i},
        hpMaximum:{value:60+i},hpTemporary:{value:0},armorClass:{value:15+i},initiative:{value:2}};
      const secret='PRIVATE TEST INVENTORY SHOULD NOT BE IN DASHBOARD';
      store.db.prepare('INSERT INTO characters VALUES (?,?,?,?,?)').run('synthetic-'+i,names[i],
        JSON.stringify(fields),JSON.stringify({INVENTORY:{text:secret,observedAt:now}}),now-i*1000);
    }
    const session=store.chronicle.start('Fictional Greymoor session');
    const item=store.chronicle.add(session.id,'gm-note','GM','Fictional campaign clue');
    store.chronicle.setRecordingArmed(session.id,true,true);
    const dashboard=store.dashboard();
    assert.equal(dashboard.party.length,7);
    assert.equal(dashboard.party.find(x=>x.name==='Tobin')?.level,9);
    assert.equal(dashboard.party.find(x=>x.name==='Mira')?.hpCurrent,35);
    assert.equal(dashboard.session?.status,'active');
    assert.equal(dashboard.session?.entryCount,1);
    assert.equal(dashboard.session?.recordingArmed,true);
    assert.equal(dashboard.recentNotes[0].id,item.id);
    assert.equal(dashboard.voice?.online,false);
    assert.equal(JSON.stringify(dashboard).includes('PRIVATE TEST INVENTORY'),false,'Dashboard must not load full sheet contents');
    assert.equal(JSON.stringify(dashboard).includes(store.voiceToken()),false);
    assert.equal(JSON.stringify(dashboard).includes(store.token()),false);
    store.chronicle.end(session.id);
    assert.equal(store.dashboard().session?.recordingArmed,false);
    store.chronicle.saveRecap(session.id,'GM-only draft','fixture');
    assert.equal(store.dashboard().session?.recapStatus,'draft');
    store.chronicle.markReviewed(session.id,'Edited, reviewed GM-only recap');
    assert.equal(store.dashboard().session?.recapStatus,'reviewed');
  }finally{store.close();}
});
test('Dashboard only lists validated public Roll20 observations and never whispers',()=>{
  const store=make();
  try{
    const session=store.chronicle.start('Roll20 private/public test');
    const base={url:'https://app.roll20.net/editor/?viewas=',kind:'roll20-event',observedAt:Date.now()};
    store.ingest({...base,id:'public-roll',visibility:'public',text:'Tobin Hale Deception (+9) { 27 }'});
    store.ingest({...base,id:'private-roll',visibility:'private',text:'Tobin Hale Deception (+9) { 22 }'});
    const dash=store.dashboard();
    assert.equal(dash.counts.publicRolls,1);
    assert.equal(dash.latestRolls.length,1);
    assert.equal(dash.recentNotes.filter(n=>n.source==='public-roll20').length,1);
    assert.equal(JSON.stringify(dash).includes('private-roll'),false);
    assert.equal(dash.latestRolls[0].actor.length>0,true);
  }finally{store.close();}
});
