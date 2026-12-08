import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CaptureStore} from '../src/desktop/store.ts';
import {startReceiver} from '../src/desktop/receiver.ts';
const text='Tobin Hale MANAGE Level 9 Ability Scores CURRENT 25 / MAX Max hit points 57 TEMP 11 ARMOR CLASS ARMOR 14 CLASS INITIATIVE INITIATIVE + 3';
const capture={url:'https://www.dndbeyond.com/characters/900000007',text,section:'ACTIONS',observedAt:Date.now()};
test('durable character capture, deduplication, revision and backup restore',()=>{
 const folder=mkdtempSync(path.join(tmpdir(),'ravenloft-v4-'));
 const filename=path.join(folder,'campaign.sqlite');const store=new CaptureStore(filename);
 store.ingest(capture);store.ingest(capture);
 assert.equal(store.state().characters.length,1);assert.equal(store.state().totalEvents,1);
 store.ingest({...capture,text:text.replace('CURRENT 25','CURRENT 0'),observedAt:capture.observedAt+1});
 store.ingest({...capture,observedAt:capture.observedAt-1});
 assert.equal(store.state().characters[0].fields.hpCurrent.value,0);
 const roll={url:'https://app.roll20.net/editor/?viewas=',kind:'roll20-event',visibility:'public',id:'message-one',text:'Tobin Hale Deception (+9) { 27 }',observedAt:Date.now()};
 store.ingest(roll);store.ingest(roll);assert.equal(store.state().events.filter(e=>e.source==='roll20').length,1);
 const backup=path.join(folder,'backup.sqlite');store.backup(backup);store.close();
 const restored=new CaptureStore(backup);assert.equal(restored.state().characters[0].fields.hpCurrent.value,0);restored.close();
});
test('receiver enforces extension origin and token, accepts valid capture',async()=>{
 const folder=mkdtempSync(path.join(tmpdir(),'ravenloft-v4-http-'));const store=new CaptureStore(path.join(folder,'campaign.sqlite'));
 let windowOpen=true;
 const server=await startReceiver(store,0,()=>windowOpen);const address=server.address() as {port:number};const url='http://127.0.0.1:'+address.port+'/capture';
 try{
  assert.equal((await fetch(url,{method:'POST'})).status,403);
  const headers={'Content-Type':'application/json',Origin:'chrome-extension://'+'a'.repeat(32)};
  assert.equal((await fetch(url,{method:'POST',headers,body:'{}'})).status,401);
  windowOpen=false;
  assert.equal((await fetch(url,{method:'POST',headers:{...headers,Authorization:'Bearer '+store.token()},body:JSON.stringify(capture)})).status,503);
  assert.equal(store.state().totalEvents,0);
  windowOpen=true;
  const response=await fetch(url,{method:'POST',headers:{...headers,Authorization:'Bearer '+store.token()},body:JSON.stringify(capture)});
  assert.equal(response.status,200);assert.equal(store.state().characters.length,1);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));store.close();}
});

test('Workspace polling sends only the selected view and loads character evidence on demand',()=>{
 const store=new CaptureStore(':memory:');
 try{
  const evidence='Synthetic spell description '.repeat(3000);
  for(let i=0;i<7;i++){
   store.db.prepare('INSERT INTO characters VALUES (?,?,?,?,?)').run('test-'+i,'Fixture '+i,'{}',JSON.stringify({SPELLS:{text:evidence}}),i);
  }
  store.db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?)').run('event','dndbeyond','test-0','sheet','{"section":"SPELLS"}',1,1);
  const summary=store.workspace('summary');
  assert.deepEqual(summary,{partyCount:7,totalEvents:1,characters:[],character:null,events:[]});
  assert.ok(Buffer.byteLength(JSON.stringify(summary))<150);
  const cards=store.workspace('party');
  assert.equal(cards.characters.length,7);
  assert.deepEqual(cards.events,[]);
  assert.equal(JSON.stringify(cards).includes(evidence),false);
  assert.equal(store.workspace('party','test-3').character?.sections.SPELLS.text,evidence);
  const activity=store.workspace('activity');
  assert.equal(activity.events[0].payload.section,'SPELLS');
  assert.equal(activity.characters[0].name,'Fixture 0');
  assert.equal(activity.character,null);
 }finally{store.close();}
});
