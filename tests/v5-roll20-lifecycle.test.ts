import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {SerialLifecycle} from '../src/desktop/roll20-lifecycle.ts';
import {approvedRoll20Navigation,approvedRoll20LaunchUrl} from '../src/desktop/roll20-security.ts';

test('Serial lifecycle: a rapid reopen waits for the previous storage wipe to finish',async()=>{
  const life=new SerialLifecycle();
  const log:string[]=[];
  let finishClear!:()=>void;
  const clear=life.run(()=>new Promise<void>(resolve=>{log.push('clear-start');finishClear=()=>{log.push('clear-end');resolve();};}));
  const reopen=life.run(()=>{log.push('open');return 'opened';});
  await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(log,['clear-start'],'open must not start while clearing');
  assert.equal(life.busy,true);
  finishClear();
  assert.equal(await reopen,'opened');
  await clear;
  assert.deepEqual(log,['clear-start','clear-end','open']);
  assert.equal(life.busy,false);
});
test('Serial lifecycle: a failing task does not wedge later tasks',async()=>{
  const life=new SerialLifecycle();
  await assert.rejects(life.run(()=>{throw Error('boom');}),/boom/);
  assert.equal(await life.run(()=>7),7);
  // 50 rapid open/close cycles complete strictly in order.
  const order:number[]=[];
  await Promise.all(Array.from({length:50},(_,i)=>life.run(async()=>{await new Promise(r=>setTimeout(r,i%3));order.push(i);})));
  assert.deepEqual(order,Array.from({length:50},(_,i)=>i));
});
test('Roll20 guard rejects explicit ports, credentials and look-alike hosts',()=>{
  assert.equal(approvedRoll20Navigation('https://app.roll20.net:8443/editor/'),false);
  assert.equal(approvedRoll20Navigation('https://app.roll20.net.evil.example/'),false);
  assert.equal(approvedRoll20Navigation('https://user:pw@app.roll20.net/'),false);
  assert.equal(approvedRoll20Navigation('http://app.roll20.net/'),false);
  assert.equal(approvedRoll20Navigation('https://app.roll20.net/editor/setcampaign/1'),true);
  assert.throws(()=>approvedRoll20LaunchUrl('https://app.roll20.net:444/editor/'));
  assert.throws(()=>approvedRoll20LaunchUrl('javascript:alert(1)'));
  assert.throws(()=>approvedRoll20LaunchUrl('file:///C:/Users/x'));
  assert.throws(()=>approvedRoll20LaunchUrl('file:///home/fixture/x'));
  assert.throws(()=>approvedRoll20LaunchUrl('file:///etc/passwd'));
});
test('Roll20 view source keeps the sandbox, no preload, unpersisted partition, and awaits wipes before reopen',()=>{
  const src=readFileSync(new URL('../src/desktop/roll20-preview.ts',import.meta.url),'utf8');
  assert.equal(/preload\s*:/.test(src),false,'remote content must never get a preload');
  assert.match(src,/partition:this.partition/);
  assert.equal(/'persist:/.test(src),false,'partition must stay in-memory');
  assert.match(src,/sandbox:true,nodeIntegration:false,contextIsolation:true/);
  // Permission/device/download denial lives in embed-guard.ts (behaviour-tested in v5-embed-hardening).
  assert.match(src,/hardenEmbedSession\(sandbox\)/);
  const guard=readFileSync(new URL('../src/desktop/embed-guard.ts',import.meta.url),'utf8');
  assert.ok(guard.includes('setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false))'));
  assert.match(guard,/setDevicePermissionHandler\(\(\)=>false\)/);
  assert.match(src,/await partition\.clearStorageData\(\)/);
  assert.match(src,/ticket===this\.generation/,'superseded opens are dropped');
  assert.match(src,/setVisible\(false\)/,'off-screen frames hide instead of covering Gloam Chronicle');
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  assert.match(main,/created\.on\('closed',\(\)=>\{[\s\S]{0,160}void roll20Preview\.release\(\)/,'window close destroys the remote view');
});

import {classifyRoll20Popup,describeBlockedHost} from '../src/desktop/roll20-security.ts';
test('Roll20 pop-ups: Roll20 pages reuse the same sandboxed view; third-party sign-in is blocked and labelled by host only',()=>{
  assert.deepEqual(classifyRoll20Popup('https://app.roll20.net/sessions/new?next=%2Fcampaigns'),{action:'same-view',url:'https://app.roll20.net/sessions/new?next=%2Fcampaigns'});
  assert.equal(classifyRoll20Popup('https://roll20.net/welcome').action,'same-view');
  const google=classifyRoll20Popup('https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=SECRET');
  assert.deepEqual(google,{action:'block',host:'accounts.google.com',provider:'Google'});
  assert.equal(JSON.stringify(google).includes('SECRET'),false,'OAuth state must never be retained');
  assert.deepEqual(classifyRoll20Popup('https://discord.com/oauth2/authorize?x=1'),{action:'block',host:'discord.com',provider:'Discord'});
  assert.deepEqual(classifyRoll20Popup('https://appleid.apple.com/auth/authorize'),{action:'block',host:'appleid.apple.com',provider:'Apple'});
  assert.deepEqual(classifyRoll20Popup('https://evil.example/phish'),{action:'block',host:'evil.example',provider:null});
  assert.equal(classifyRoll20Popup('http://app.roll20.net/').action,'block');
  assert.equal(classifyRoll20Popup('https://app.roll20.net:8443/').action,'block');
  assert.deepEqual(describeBlockedHost('javascript:alert(1)'),{host:'javascript link',provider:null});
  assert.deepEqual(describeBlockedHost('not a url'),{host:'unknown',provider:null});
});
test('Roll20 view never creates a second window and stores only hostnames of blocked attempts',()=>{
  const src=readFileSync(new URL('../src/desktop/roll20-preview.ts',import.meta.url),'utf8');
  const guard=readFileSync(new URL('../src/desktop/embed-guard.ts',import.meta.url),'utf8');
  assert.match(src,/guardEmbedContents\(contents,\{approved:approvedRoll20Navigation,sameViewPopups:true,/);
  const handler=guard.slice(guard.indexOf('setWindowOpenHandler('),guard.indexOf("contents.on('will-navigate'"));
  assert.match(handler,/return \{action:'deny'\};/);
  assert.equal(/action:'allow'/.test(src+guard),false,'no pop-up window may ever be allowed');
  assert.equal(/did-create-window|new BrowserWindow/.test(src),false);
  assert.match(src,/describeBlockedHost\(url\)/);
});

test('Roll20 sign-in hosts (app/auth/accounts.roll20.net) are allowed; everything outside roll20.net stays blocked',()=>{
  for(const ok of ['https://auth.roll20.net/login?client=app','https://accounts.roll20.net/oauth/redirect','https://roll20.net/welcome',
    'https://app.roll20.net/editor/','https://AUTH.Roll20.net/'])
    assert.equal(approvedRoll20Navigation(ok),true,ok);
  assert.equal(classifyRoll20Popup('https://accounts.roll20.net/login').action,'same-view');
  for(const bad of ['http://auth.roll20.net/','https://auth.roll20.net:444/','https://auth.roll20.net.evil.example/',
    'https://evilroll20.net/','https://roll20.net.evil.example/','https://xroll20.net/','https://user@accounts.roll20.net/',
    'https://accounts.google.com/','https://discord.com/oauth2/authorize','https://roll20.com/','https://-bad.roll20.net/',
    'file:///C:/roll20.net','javascript:location="https://app.roll20.net"'])
    assert.equal(approvedRoll20Navigation(bad),false,bad);
  // The launch field is still limited to app.roll20.net home/editor.
  assert.throws(()=>approvedRoll20LaunchUrl('https://auth.roll20.net/login'));
  assert.throws(()=>approvedRoll20LaunchUrl('https://accounts.roll20.net/'));
});

test('Switching Gloam Chronicle tabs parks the Roll20 view (session kept); window close and quit release it',()=>{
  const ui=readFileSync(new URL('../src/ui/tabletop-v5.tsx',import.meta.url),'utf8');
  const unmount=ui.slice(ui.indexOf('return()=>{cancelled=true;'),ui.indexOf('},[]);',ui.indexOf('return()=>{cancelled=true;')));
  assert.match(unmount,/v5Roll20Park\(\)/,'tab switch must park');
  assert.equal(/v5Roll20Hide/.test(unmount),false,'tab switch must not sign out');
  assert.match(ui,/onClick=\{\(\)=>void close\(\)\}>Close and sign out</);
  const src=readFileSync(new URL('../src/desktop/roll20-preview.ts',import.meta.url),'utf8');
  const park=src.slice(src.indexOf('  park(){'),src.indexOf('  /** Close the view and wipe'));
  assert.match(park,/setVisible\(false\)/);
  assert.equal(/clearStorageData|detach\(|close\(\)/.test(park),false,'parking must not destroy or wipe the session');
  assert.match(src,/this\.parked\|\|this\.window!==window/,'late position updates cannot re-show a parked view');
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  assert.match(main,/created\.on\('closed',\(\)=>\{[\s\S]{0,160}void roll20Preview\.release\(\)/,'window close releases the view (saved sign-in kept)');
  assert.ok(main.includes('finally{void roll20Preview.release();'),'quit closes the view (saved sign-in kept; in-memory session wiped)');
});
