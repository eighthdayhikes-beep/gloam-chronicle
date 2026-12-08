import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {sanitizeScan,markerSource,isRoll20GamePage,ingestEmbeddedChat,scannerSource,MAX_BATCH} from '../src/desktop/roll20-embed-capture.ts';

const game='https://app.roll20.net/editor/';
const fixture=()=>{const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-embed-'));return {store:new CaptureStore(path.join(dir,'c.sqlite')),done(this:{store:CaptureStore}){this.store.close();try{rmSync(dir,{recursive:true,force:true});}catch{}}};};

test('Embedded chat capture: public rolls reach the V5 store and active journal; whispers, GM rolls and chatter do not',()=>{
  const f=fixture();
  try{
    const session=f.store.chronicle.start('Synthetic embed session');
    let n=0;const id=()=>'id'+(++n);
    const outcomes=ingestEmbeddedChat(f.store,game,[
      {token:'t1',messageId:'-Nabc1',author:'Tobin Hale:',text:'Tobin Hale Deception (+9) { 27 }'},
      {token:'t2',messageId:'',author:'',text:'PrivateRoll: Attack Total: 19 (to GM)'},
      {token:'t3',messageId:'',author:'Fixture Player',text:'brb grabbing snacks'},
      {token:'t4',messageId:'-Nabc2',author:'',text:'Mira Ashgrove Perception (+4) { 16 }'}
    ],id);
    assert.deepEqual(outcomes,['captured','ignored','ignored','captured']);
    const rolls=f.store.recentRolls(10);
    assert.equal(rolls.length,2);
    assert.equal(rolls.some(r=>/snack|PrivateRoll/i.test(JSON.stringify(r))),false);
    assert.equal(f.store.chronicle.entries(session.id).filter(e=>e.source==='public-roll20').length,2);
    // Same Roll20 message id seen again (e.g. after a reload) is not duplicated.
    ingestEmbeddedChat(f.store,game,[{token:'t9',messageId:'-Nabc1',author:'Tobin Hale',text:'Tobin Hale Deception (+9) { 27 }'}],id);
    assert.equal(f.store.recentRolls(10).length,2);
    assert.equal(f.store.chronicle.entries(session.id).filter(e=>e.source==='public-roll20').length,2);
  }finally{f.done();}
});
test('Embedded chat capture refuses non-game pages and malformed scanner output',()=>{
  const f=fixture();
  try{
    const c=[{token:'t1',messageId:'',author:'',text:'Tobin Hale Deception (+9) { 27 }'}];
    for(const url of ['https://app.roll20.net/','https://roll20.net/editor/','https://accounts.roll20.net/editor/','http://app.roll20.net/editor/','https://app.roll20.net:8443/editor/'])
      assert.deepEqual(ingestEmbeddedChat(f.store,url,c,()=>'x'),['ignored'],url);
    assert.equal(f.store.recentRolls(5).length,0);
    assert.equal(isRoll20GamePage('https://app.roll20.net/editor/setcampaign/123'),true);
    assert.equal(isRoll20GamePage('https://app.roll20.net/editorx'),false);
    const scan=sanitizeScan({chatFound:true,total:3,candidates:[
      {token:'t1',messageId:'-N<script>',author:'A\u0000B',text:'  hi  '},
      {token:'bad token',text:'x'},{token:'t2',text:''},{token:'t3',text:42},null,'str',
      ...Array.from({length:80},(_,i)=>({token:'t'+(100+i),text:'x'}))]});
    assert.equal(scan.candidates[0].messageId,'-Nscript');
    assert.equal(scan.candidates[0].author,'AB');
    assert.equal(scan.candidates[0].text,'hi');
    assert.ok(scan.candidates.length<=MAX_BATCH);
    assert.equal(scan.candidates.some(c=>c.token==='bad token'),false);
    assert.deepEqual(sanitizeScan('nonsense'),{chatFound:false,total:0,candidates:[]});
    assert.deepEqual(sanitizeScan({total:-4,chatFound:'yes'}),{chatFound:false,total:0,candidates:[]});
  }finally{f.done();}
});
test('Marker script only accepts scanner tokens (no code injection from chat text)',()=>{
  const src=markerSource(['t1','t2"];alert(1);//','t3'],['t4',"');x('"]);
  assert.match(src,/\["t1","t3"\]/);
  assert.match(src,/\["t4"\]/);
  assert.equal(src.includes('alert'),false);
});
test('Scanner is read-only and runs only in an isolated world',()=>{
  assert.equal(/\.click\(|dispatchEvent|\.value\s*=|innerHTML\s*=|sendMessage|fetch\(|XMLHttpRequest|WebSocket|localStorage|document\.cookie|postMessage/.test(scannerSource),false);
  assert.match(scannerSource,/whispers\?/);
  assert.match(scannerSource,/\.gmroll/);
  const preview=readFileSync(new URL('../src/desktop/roll20-preview.ts',import.meta.url),'utf8');
  assert.match(preview,/executeJavaScriptInIsolatedWorld\(CAPTURE_WORLD_ID/);
  assert.equal(/\.executeJavaScript\(/.test(preview),false,'never run in the page main world');
  assert.equal(/preload\s*:/.test(preview),false);
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  assert.equal(/registerBrowserHost\(|startBrowserPairing\(/.test(main),false,'extension pairing stays disabled in V5');
  assert.match(main,/startReceiver\(store,receiverPort,\(\)=>false\)/,'receiver extension routes stay disabled');
});
