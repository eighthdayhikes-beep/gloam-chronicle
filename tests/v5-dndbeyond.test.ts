import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {isDdbHost,approvedDdbNavigation,ddbCharacterId,ddbSheetUrl,approvedDdbLaunchUrl,parseWatchList,validRefreshMinutes,sheetProbeSource,SHEET_SECTIONS} from '../src/desktop/dndbeyond-security.ts';

test('D&D Beyond embed allows only dndbeyond.com and wizards.com over https',()=>{
  for(const ok of ['https://www.dndbeyond.com/characters/123','https://dndbeyond.com/','https://auth.dndbeyond.com/x','https://myaccount.wizards.com/login','https://wizards.com/'])
    assert.equal(approvedDdbNavigation(ok),true,ok);
  for(const bad of ['http://www.dndbeyond.com/','https://www.dndbeyond.com:444/','https://dndbeyond.com.evil.example/','https://evildndbeyond.com/',
    'https://user@www.dndbeyond.com/','https://accounts.google.com/o/oauth2','https://appleid.apple.com/','https://app.roll20.net/','javascript:alert(1)','file:///C:/x','file:///etc/passwd','file:///home/fixture/.config/x'])
    assert.equal(approvedDdbNavigation(bad),false,bad);
  assert.equal(isDdbHost('-x.dndbeyond.com'),false);
});
test('Character links are canonicalized and only sheets or the home page may be launched',()=>{
  assert.equal(ddbCharacterId('https://www.dndbeyond.com/characters/123456789'),'123456789');
  assert.equal(ddbCharacterId('https://www.dndbeyond.com/characters/42/builder?x=1'),'42');
  assert.equal(ddbCharacterId('https://dndbeyond.com/characters/7/'),'7');
  for(const bad of ['https://www.dndbeyond.com/campaigns/1','http://www.dndbeyond.com/characters/1','https://evil.example/characters/1','https://www.dndbeyond.com/characters/abc',42,null])
    assert.equal(ddbCharacterId(bad as any),null,String(bad));
  assert.equal(ddbSheetUrl('5'),'https://www.dndbeyond.com/characters/5');
  assert.throws(()=>ddbSheetUrl('5/../x'));
  assert.equal(approvedDdbLaunchUrl(''),'https://www.dndbeyond.com/');
  assert.equal(approvedDdbLaunchUrl('https://www.dndbeyond.com/characters/9?share=abc'),'https://www.dndbeyond.com/characters/9');
  assert.throws(()=>approvedDdbLaunchUrl('https://www.dndbeyond.com/sources/basic-rules'));
});
test('Watch list and refresh interval are validated',()=>{
  assert.deepEqual(parseWatchList('[{"id":"1","name":"Ana"},{"id":"1"},{"id":"x"},{"id":"2","name":5}]'),[{id:'1',name:'Ana'},{id:'2',name:''}]);
  assert.deepEqual(parseWatchList('not json'),[]);
  assert.equal(parseWatchList(Array.from({length:20},(_,i)=>({id:String(i+1)}))).length,12);
  assert.equal(validRefreshMinutes(5),5);
  for(const bad of [0,1,3,60,'5',null])assert.throws(()=>validRefreshMinutes(bad));
});
test('Sheet probe only ever clicks one of the four section tabs and never types or submits',()=>{
  const plain=sheetProbeSource();
  assert.match(plain,/const want=null;/);
  assert.match(sheetProbeSource('SPELLS'),/const want="SPELLS";/);
  assert.match(sheetProbeSource('"); alert(1); ("'),/const want=null;/,'unknown sections are ignored, never interpolated');
  for(const s of SHEET_SECTIONS)assert.ok(sheetProbeSource(s).includes(JSON.stringify(s)));
  const clicks=plain.match(/\.click\(\)/g)||[];
  assert.equal(clicks.length,1);
  assert.match(plain,/root\.querySelectorAll\('\[role=radio\]'\)/);
  assert.equal(/\.value\s*=|submit\(|dispatchEvent|fetch\(|XMLHttpRequest|localStorage|document\.cookie|postMessage/.test(plain),false);
});
test('D&D Beyond views are sandboxed, unpersisted, never pop windows, and wiped on close/quit',()=>{
  const src=readFileSync(new URL('../src/desktop/dndbeyond-sync.ts',import.meta.url),'utf8');
  assert.equal(/preload\s*:/.test(src),false);
  assert.equal(/'persist:/.test(src),false);
  assert.match(src,/sandbox:true,nodeIntegration:false,contextIsolation:true/);
  assert.equal(/action:'allow'/.test(src),false);
  assert.match(src,/executeJavaScriptInIsolatedWorld\(WORLD/);
  assert.equal(/\.executeJavaScript\(/.test(src),false);
  assert.match(src,/await s\.clearStorageData\(\)/);
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  // Closing/quitting releases the views but keeps saved sign-ins.
  assert.match(main,/void roll20Preview\.release\(\);\s*void ddb\.release\(\);/);
  assert.match(main,/finally\{void roll20Preview\.release\(\);void ddb\.release\(\);/);
});
test('Watched list and interval persist in the V5 settings table; only whitelisted keys',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-ddb-'));
  try{
    let store=new CaptureStore(path.join(dir,'c.sqlite'));
    store.setV5Setting('v5-ddb-watch',JSON.stringify([{id:'11',name:'Fixture'}]));
    store.setV5Setting('v5-ddb-interval','10');
    store.close();
    store=new CaptureStore(path.join(dir,'c.sqlite'));
    assert.deepEqual(parseWatchList(store.v5Setting('v5-ddb-watch')),[{id:'11',name:'Fixture'}]);
    assert.equal(store.v5Setting('v5-ddb-interval'),'10');
    assert.throws(()=>store.setV5Setting('v5-ddb-watch','x'.repeat(30000)));
    store.close();
  }finally{try{rmSync(dir,{recursive:true,force:true});}catch{}}
});

import {readDiagnosis} from '../src/desktop/dndbeyond-security.ts';
test('Unreadable sheets get a specific reason, never sheet text',()=>{
  assert.match(readDiagnosis({rendered:false,width:0}),/did not lay out/);
  assert.match(readDiagnosis({rendered:true,width:1280,length:0}),/stayed empty/);
  assert.match(readDiagnosis({rendered:true,width:1280,length:120,header:false,abilities:false}),/never finished loading \(120/);
  assert.match(readDiagnosis({rendered:true,width:1280,length:900,header:false,abilities:true}),/MANAGE" header/);
  assert.match(readDiagnosis({rendered:true,width:1280,length:900,header:true,abilities:false}),/Ability Scores/);
  assert.match(readDiagnosis({rendered:true,width:1280,length:900,header:true,abilities:true,tabs:4}),/did not match the sheet parser \(4/);
});
test('Refresh waits for a fully rendered sheet and for each section to change before reading',()=>{
  const src=readFileSync(new URL('../src/desktop/dndbeyond-sync.ts',import.meta.url),'utf8');
  assert.match(src,/i<60&&!\(full\.ready&&full\.header&&full\.abilities\)/);
  assert.match(src,/read\.section===section&&read\.header&&read\.abilities&&read\.text!==previous/);
  assert.match(sheetProbeSource(),/header:\/\^\.\{1,100\}\? MANAGE \//);
});
test('Probe script keeps its regular-expression escapes intact (\b, \s)',()=>{
  const src=sheetProbeSource();
  assert.ok(src.includes(String.raw`/\bAbility Scores\b/`),'\b must survive');
  assert.ok(src.includes(String.raw`replace(/\s+/g,' ')`),'\s must survive');
  assert.equal(/[\x08]/.test(src),false,'no literal backspace characters');
  // The script must be valid JavaScript.
  assert.doesNotThrow(()=>new Function('return '+src.replace(/^\s*/,'')));
});
