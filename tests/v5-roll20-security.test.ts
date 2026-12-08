import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {approvedRoll20Navigation,approvedRoll20LaunchUrl,safeRoll20Bounds,safeRoll20ViewportBounds} from '../src/desktop/roll20-security.ts';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
test('V5 Roll20 prototype is limited to official HTTPS top-level navigation',()=>{
 for(const url of ['https://app.roll20.net/','https://app.roll20.net/editor/','https://roll20.net/','https://www.roll20.net/'])
  assert.equal(approvedRoll20Navigation(url),true,url);
 for(const url of ['http://app.roll20.net/','https://app.roll20.net.evil.test/','file:///C:/Windows/win.ini','file:///etc/passwd','file:///home/fixture/.local/share/x','javascript:alert(1)',
   'https://roll20.net@evil.test/path','https://accounts.google.com','data:text/html,unsafe','https://evil.test/','about:blank']){
  assert.equal(approvedRoll20Navigation(url),false,url);
 }
});
test('Remote tabletop cannot overlay outside the actual app viewport',()=>{
 const viewport={width:1440,height:960};
 assert.deepEqual(safeRoll20ViewportBounds({x:250,y:200,width:1100,height:700},viewport),{x:250,y:200,width:1100,height:700});
 for(const bad of [{x:300,y:200,width:1200,height:700},{x:250,y:300,width:1100,height:700},{x:500,y:400,width:1100,height:700}])
   assert.throws(()=>safeRoll20ViewportBounds(bad,viewport),/inside the Gloam Chronicle window/);
 assert.throws(()=>safeRoll20ViewportBounds({x:0,y:0,width:800,height:500},{width:0,height:0}),/inside the Gloam Chronicle window/);
});
test('Remote tabletop view bounds cannot escape the preview window',()=>{
 assert.deepEqual(safeRoll20Bounds({x:0,y:0,width:800,height:500}),{x:0,y:0,width:800,height:500});
 for(const bad of [{x:-100,y:0,width:900,height:500},{x:0,y:0,width:100,height:300},{x:0,y:0,width:900,height:Infinity},
  {x:0,y:0,width:900.5,height:500},null,{x:0,y:0,width:900,height:3000}]){
  assert.throws(()=>safeRoll20Bounds(bad),/Roll20|Invalid/);
 }
});
test('Roll20 remote renderer uses sandbox, no Node access, no remote permissions or popups',()=>{
 const src=readFileSync(path.join(root,'src','desktop','roll20-preview.ts'),'utf8');
 for(const required of [
  'sandbox:true','nodeIntegration:false','contextIsolation:true','webSecurity:true',
  'hardenEmbedSession(sandbox)','guardEmbedContents(contents,{approved:approvedRoll20Navigation',
  "embedPartition('roll20'",'clearStorageData'
 ])assert.ok(src.includes(required),required);
 const guard=readFileSync(path.join(root,'src','desktop','embed-guard.ts'),'utf8');
 for(const required of ['setPermissionRequestHandler','setPermissionCheckHandler','setWindowOpenHandler','will-redirect','will-download','will-attach-webview'])
  assert.ok(guard.includes(required),required);
 assert.ok(!src.includes('webSecurity:false'));
 assert.ok(!src.includes('nodeIntegration:true'));
});
test('V5 preview identity, data and Discord endpoints remain disjoint from V4 production',()=>{
 const pkg=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8'));
 const main=readFileSync(path.join(root,'src','desktop','main.ts'),'utf8');
 assert.equal(pkg.build.appId,'community.gloamchronicle.app');
 assert.equal(pkg.build.productName,'Gloam Chronicle');
 assert.equal(pkg.build.nsis.include,undefined,'V5 must never install V4 native messaging registry hooks');
 assert.equal(pkg.build.nsis.createDesktopShortcut,false,'V5 must not create or overwrite the production desktop shortcut');
 assert.match(main,/RAVENLOFT_V5_PROFILE/);
 assert.match(main,/RAVENLOFT_V5_DATA/);
 // V5 runs Bard on its OWN loopback port.
 assert.match(main,/startReceiver\(store,receiverPort,\(\)=>false\)/,'receiver: bot routes only, extension routes disabled');
 assert.match(main,/v5ReceiverPort\(process\.env\.RAVENLOFT_V5_RECEIVER_PORT\)/);
 assert.ok(!/38790/.test(main),'V5 never hard-codes V4\'s receiver port');
 assert.ok(!main.includes('process.env.RAVENLOFT_V4_DATA'));
});

test('Direct V5 game links are opt-in HTTPS Roll20 editor pages only',()=>{
 assert.equal(approvedRoll20LaunchUrl(''),'https://app.roll20.net/');
 assert.equal(approvedRoll20LaunchUrl(undefined),'https://app.roll20.net/');
 assert.equal(approvedRoll20LaunchUrl('https://app.roll20.net/editor/setcampaign/123456'),'https://app.roll20.net/editor/setcampaign/123456');
 assert.equal(approvedRoll20LaunchUrl('https://app.roll20.net/editor/'),'https://app.roll20.net/editor/');
 for(const bad of [
  'http://app.roll20.net/editor/','https://roll20.net/editor/',
  'https://app.roll20.net.evil.test/editor/','https://app.roll20.net@evil.test/editor/',
  'https://app.roll20.net/other','https://app.roll20.net/login/',
  'file:///etc/passwd','javascript:alert(1)','https://evil.test/editor/',
  'not a URL','https://app.roll20.net/editor/'.repeat(140)
 ])assert.throws(()=>approvedRoll20LaunchUrl(bad),/Roll20|HTTPS|valid/,bad);
});
