// Embedded Roll20 / D&D Beyond lifecycle hardening (no real sign-in, no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hardenEmbedSession,guardEmbedContents} from '../src/desktop/embed-guard.ts';
import {nextEmbedLoad,EMPTY_LOAD,ROLL20_LOAD_LABEL,DDB_LOAD_LABEL,LOAD_ABORTED,type EmbedLoadEvent,type EmbedLoadState} from '../src/desktop/embed-load-state.ts';
import {approvedRoll20Navigation,approvedRoll20LaunchUrl,classifyRoll20Popup,describeBlockedHost,safeRoll20Bounds,safeRoll20ViewportBounds} from '../src/desktop/roll20-security.ts';
import {approvedDdbNavigation,approvedDdbLaunchUrl} from '../src/desktop/dndbeyond-security.ts';

const src=(name:string)=>readFileSync(new URL('../src/desktop/'+name,import.meta.url),'utf8').replace(/\r\n/g,'\n');

// ---------- fakes standing in for Electron's Session / WebContents ----------
function fakeSession(){
  const h:Record<string,any>={};const listeners:Record<string,any[]>={};
  const session={
    setPermissionRequestHandler:(f:any)=>{h.request=f;},setPermissionCheckHandler:(f:any)=>{h.check=f;},
    setDevicePermissionHandler:(f:any)=>{h.device=f;},setDisplayMediaRequestHandler:(f:any)=>{h.display=f;},
    on:(name:string,f:any)=>{(listeners[name]??=[]).push(f);return session;}
  };
  return {session,h,listeners};
}
function fakeContents(){
  const listeners:Record<string,any[]>={};const loads:string[]=[];let open:any=null;
  const contents={
    setWindowOpenHandler:(f:any)=>{open=f;},
    on:(name:string,f:any)=>{(listeners[name]??=[]).push(f);return contents;},
    loadURL:(url:string)=>{loads.push(url);return Promise.resolve();}
  };
  const emit=(name:string,...args:any[])=>{
    let prevented=false;const event={preventDefault:()=>{prevented=true;}};
    for(const f of listeners[name]??[])f(event,...args);
    return prevented;
  };
  return {contents,listeners,loads,emit,popup:(url:string)=>open({url})};
}

test('Embed sessions refuse every permission, device, screen capture and download',()=>{
  const {session,h,listeners}=fakeSession();
  hardenEmbedSession(session as any);
  for(const permission of ['media','clipboard-read','clipboard-sanitized-write','notifications','geolocation','midiSysex',
    'fullscreen','pointerLock','openExternal','display-capture','idle-detection','window-management','keyboardLock']){
    let granted:unknown='never called';
    h.request({},permission,(ok:boolean)=>{granted=ok;},{});
    assert.equal(granted,false,permission);
    assert.equal(h.check({},permission,'https://app.roll20.net',{}),false,permission);
  }
  for(const device of ['hid','serial','usb','bluetooth'])assert.equal(h.device({deviceType:device,origin:'https://app.roll20.net'}),false,device);
  let streams:unknown=null;h.display({},(s:unknown)=>{streams=s;});
  assert.deepEqual(streams,{},'screen capture gets no source');
  assert.equal(listeners['will-download']?.length,1);
  let prevented=false;listeners['will-download'][0]({preventDefault:()=>{prevented=true;}});
  assert.equal(prevented,true,'downloads are cancelled before any file is written');
});

const hostile=[
  'http://app.roll20.net/editor/','http://www.dndbeyond.com/','data:text/html,<script>alert(1)</script>','javascript:alert(1)',
  'file:///C:/Windows/win.ini','file:///etc/passwd','file:///home/fixture/.config/ravenloft-living-chronicle/campaign/ravenloft.sqlite','file://localhost/etc/shadow','blob:https://app.roll20.net/1234','about:blank','chrome://settings','devtools://devtools/bundled/x.html',
  'view-source:https://app.roll20.net/','ws://app.roll20.net/','wss://app.roll20.net/','ftp://app.roll20.net/','filesystem:https://app.roll20.net/temporary/x',
  'https://evil.example\\@app.roll20.net/','https://app.roll20.net%2eevil.example/','https://app.roll20.net./','https://roll20.net./',
  'https://xn--rll20-9ve.net/','https://r\u043ell20.net/','https://roll20-net.com/','https://app-roll20.net/','https://104.16.0.1/','https://[::1]/',
  'https://app.roll20.net:443@evil.example/','https://accounts.google.com/o/oauth2/v2/auth?state=SECRET','https://dndbeyond.com.evil.example/',
  'https://www.dndbeyond.com.evil.example/','https://wizards.com.evil.example/','https://evilwizards.com/','https://id.twitch.tv/oauth2/authorize',
  'https://app.roll20.net/'+'a'.repeat(4100),'','   ',
];
test('Neither allow-list admits a downgrade, a non-web scheme, a look-alike, an IP literal or an identity provider',()=>{
  for(const url of hostile){
    assert.equal(approvedRoll20Navigation(url),false,'roll20 '+url.slice(0,80));
    assert.equal(approvedDdbNavigation(url),false,'ddb '+url.slice(0,80));
  }
  // Exact default port and percent-free hosts normalise to the real sites.
  assert.equal(approvedRoll20Navigation('https://app.roll20.net:443/editor/'),true);
  assert.equal(approvedDdbNavigation('https://www.dndbeyond.com:443/characters/1'),true);
  // The two embeds never admit each other's site.
  assert.equal(approvedRoll20Navigation('https://www.dndbeyond.com/'),false);
  assert.equal(approvedDdbNavigation('https://app.roll20.net/'),false);
  for(const bad of ['data:text/html,x','javascript:alert(1)','file:///C:/x','file:///etc/passwd','file:///home/fixture/x','about:blank','http://app.roll20.net/','blob:https://app.roll20.net/1'])
    assert.throws(()=>approvedRoll20LaunchUrl(bad),bad);
  for(const bad of ['data:text/html,x','javascript:alert(1)','file:///C:/x','file:///etc/passwd','file:///home/fixture/x','http://www.dndbeyond.com/characters/1','https://www.dndbeyond.com.evil.example/characters/1'])
    assert.throws(()=>approvedDdbLaunchUrl(bad),bad);
});

test('Redirect chains stop at the first hop that leaves the allow-list (each hop is checked in will-redirect)',()=>{
  const firstBlocked=(chain:string[],ok:(u:string)=>boolean)=>chain.findIndex(u=>!ok(u));
  assert.equal(firstBlocked(['https://app.roll20.net/sessions/new','https://auth.roll20.net/login','https://accounts.roll20.net/oauth/redirect','https://app.roll20.net/campaigns/'],approvedRoll20Navigation),-1);
  assert.equal(firstBlocked(['https://app.roll20.net/','https://auth.roll20.net/login','https://accounts.google.com/o/oauth2/auth','https://app.roll20.net/'],approvedRoll20Navigation),2);
  assert.equal(firstBlocked(['https://app.roll20.net/','http://app.roll20.net/editor/'],approvedRoll20Navigation),1,'http downgrade');
  assert.equal(firstBlocked(['https://app.roll20.net/','https://roll20.net.evil.example/'],approvedRoll20Navigation),1,'look-alike');
  assert.equal(firstBlocked(['https://www.dndbeyond.com/sign-in','https://auth.dndbeyond.com/','https://myaccount.wizards.com/login','https://www.dndbeyond.com/characters/1'],approvedDdbNavigation),-1);
  assert.equal(firstBlocked(['https://www.dndbeyond.com/sign-in','https://id.twitch.tv/oauth2/authorize'],approvedDdbNavigation),1);
  assert.equal(firstBlocked(['https://www.dndbeyond.com/','file:///C:/Users/x'],approvedDdbNavigation),1);
  assert.equal(firstBlocked(['https://www.dndbeyond.com/','file:///home/fixture/.config/BraveSoftware/Brave-Browser/Default/Cookies'],approvedDdbNavigation),1);
});

test('Guarded views: pop-ups never open a window, approved ones load in the same visible view only',()=>{
  for(const sameViewPopups of [true,false]){
    const f=fakeContents();const blocked:string[]=[];
    guardEmbedContents(f.contents as any,{approved:approvedRoll20Navigation,sameViewPopups,onBlocked:(url,via)=>blocked.push(via+' '+describeBlockedHost(url).host)});
    for(const url of ['https://app.roll20.net/sessions/new','https://accounts.google.com/o/oauth2?state=SECRET','javascript:alert(1)','data:text/html,x','about:blank','file:///C:/x'])
      assert.deepEqual(f.popup(url),{action:'deny'},url);
    assert.deepEqual(f.loads,sameViewPopups?['https://app.roll20.net/sessions/new']:[]);
    assert.deepEqual(blocked,['pop-up accounts.google.com','pop-up javascript link','pop-up data link','pop-up about link','pop-up file link']);
    assert.equal(JSON.stringify(blocked).includes('SECRET'),false);
  }
  assert.deepEqual(classifyRoll20Popup('blob:https://app.roll20.net/1'),{action:'block',host:'blob link',provider:null});
});

test('Guarded views cancel foreign links and main-frame redirects, and never attach a <webview>',()=>{
  const f=fakeContents();const blocked:string[]=[];
  guardEmbedContents(f.contents as any,{approved:approvedDdbNavigation,sameViewPopups:true,onBlocked:(_u,via)=>blocked.push(via)});
  assert.equal(f.emit('will-navigate','https://www.dndbeyond.com/characters/5'),false);
  assert.equal(f.emit('will-navigate','https://accounts.google.com/'),true);
  assert.equal(f.emit('will-navigate','http://www.dndbeyond.com/'),true);
  assert.equal(f.emit('will-redirect','https://myaccount.wizards.com/',false,true),false);
  assert.equal(f.emit('will-redirect','https://evil.example/',false,true),true);
  assert.equal(f.emit('will-redirect','https://ads.example/frame',false,false),false,'sub-frame redirects stay inside the sandboxed renderer');
  assert.equal(f.emit('will-attach-webview',{},{}),true);
  assert.deepEqual(blocked,['link','link','redirect']);
  // The hidden D&D Beyond worker passes no onBlocked: blocks still happen, silently.
  const w=fakeContents();
  guardEmbedContents(w.contents as any,{approved:approvedDdbNavigation,sameViewPopups:false});
  assert.equal(w.emit('will-navigate','https://evil.example/'),true);
  assert.deepEqual(w.popup('https://www.dndbeyond.com/'),{action:'deny'});
  assert.deepEqual(w.loads,[]);
});

test('Both embeds use the shared guards (visible views follow pop-ups; the hidden worker does not)',()=>{
  const roll20=src('roll20-preview.ts'),ddb=src('dndbeyond-sync.ts');
  assert.match(roll20,/hardenEmbedSession\(sandbox\)/);
  assert.match(roll20,/guardEmbedContents\(contents,\{approved:approvedRoll20Navigation,sameViewPopups:true,/);
  assert.match(ddb,/hardenEmbedSession\(s\)/);
  assert.match(ddb,/guardEmbedContents\(contents,\{approved:approvedDdbNavigation,sameViewPopups:visible,/);
  assert.match(ddb,/this\.guard\(view\.webContents,visible\)/);
  for(const s of [roll20,ddb]){
    assert.match(s,/webviewTag:false,navigateOnDragDrop:false/);
    assert.equal(/preload\s*:|nodeIntegration:true|webSecurity:false|action:'allow'/.test(s),false);
    // Every load event goes through the reducer, including did-stop-loading.
    for(const e of ['did-start-loading','did-fail-load','did-finish-load','did-stop-loading','render-process-gone'])
      assert.match(s,new RegExp("on\\('"+e+"',[^\\n]*this\\.loadEvent\\(view,"),e);
  }
  const guard=src('embed-guard.ts');
  assert.equal(/from 'electron'/.test(guard.replace(/import type[^\n]*/g,'')),false,'guard module has no runtime Electron import');
});

// ---------- load / offline state ----------
const run=(events:EmbedLoadEvent[],label=ROLL20_LOAD_LABEL,start:EmbedLoadState=EMPTY_LOAD)=>events.reduce((s,e)=>nextEmbedLoad(s,e,label),start);
test('Offline or refused load surfaces an error instead of a blank view (Electron 45 event order)',()=>{
  // Measured: did-start-loading → did-fail-load → dom-ready → did-finish-load (error page) → did-stop-loading.
  const offline=run([{type:'start'},{type:'fail',code:-105,description:'ERR_NAME_NOT_RESOLVED',mainFrame:true},{type:'finish',standing:''},{type:'stop'}]);
  assert.equal(offline.loading,false);
  assert.equal(offline.failed,true);
  assert.match(offline.error,/^Roll20 view failed to load \(-105\): ERR_NAME_NOT_RESOLVED\. Check the connection\. Close and reopen it, or use Brave\.$/);
  const ddb=run([{type:'start'},{type:'fail',code:-106,description:'ERR_INTERNET_DISCONNECTED',mainFrame:true},{type:'finish',standing:''},{type:'stop'}],DDB_LOAD_LABEL);
  assert.match(ddb.error,/^D&D Beyond failed to load \(-106\)/);
  assert.equal(/Brave/.test(ddb.error),false);
  // Coming back online: the next successful load clears the stale failure.
  const back=run([{type:'start'},{type:'finish',standing:''},{type:'stop'}],ROLL20_LOAD_LABEL,offline);
  assert.deepEqual(back,EMPTY_LOAD);
  // While retrying, the old explanation stays up until the outcome is known.
  assert.equal(run([{type:'start'}],ROLL20_LOAD_LABEL,offline).error,offline.error);
});
test('Cancelled navigations, sub-frames and blocked sign-ins do not leave a stuck or wrong state',()=>{
  // will-navigate/will-redirect preventDefault and a blocked download emit only start → stop.
  assert.equal(run([{type:'start'},{type:'stop'}]).loading,false,'never stuck on "Connecting…"');
  assert.deepEqual(run([{type:'start'},{type:'fail',code:LOAD_ABORTED,description:'ERR_ABORTED',mainFrame:true},{type:'stop'}]),EMPTY_LOAD);
  const ad=run([{type:'start'},{type:'fail',code:-105,description:'x',mainFrame:false},{type:'finish',standing:''}]);
  assert.deepEqual(ad,EMPTY_LOAD,'a failing ad/iframe is not a page failure');
  const signin='Roll20 asked to open Google sign-in, which the secure embed never loads.';
  assert.equal(run([{type:'start'},{type:'finish',standing:signin}]).error,signin,'blocked sign-in explanation survives later loads');
  assert.match(run([{type:'start'},{type:'fail',code:-7,description:'ERR_TIMED_OUT',mainFrame:true},{type:'finish',standing:signin}]).error,/failed to load \(-7\)/,'a real failure outranks the older block note');
  const crashed=run([{type:'start'},{type:'gone',reason:'crashed'}]);
  assert.deepEqual([crashed.loading,crashed.failed],[false,true]);
  assert.match(crashed.error,/^Roll20 view stopped \(crashed\)\. Close and reopen it, or use Brave\.$/);
  assert.equal(run([{type:'fail',code:-105,description:'d'.repeat(500),mainFrame:true}]).error.length<260,true,'bounded message');
});
test('Network failure on first open keeps the specific did-fail-load explanation',()=>{
  for(const s of [src('roll20-preview.ts'),src('dndbeyond-sync.ts')])
    assert.match(s,/loadURL\(launch\)\.catch\([\s\S]{0,200}?(this\.view!==view\|\|this\.failed|this\.view===view&&!this\.failed)/);
});

// ---------- bounds ----------
test('Bounds: zero, negative, fractional, non-numeric and oversized frames are rejected; edges fit exactly',()=>{
  const vp={width:1920,height:1080};
  assert.deepEqual(safeRoll20ViewportBounds({x:0,y:0,width:1920,height:1080},vp),{x:0,y:0,width:1920,height:1080});
  assert.deepEqual(safeRoll20ViewportBounds({x:1600,y:840,width:320,height:240},vp),{x:1600,y:840,width:320,height:240});
  for(const bad of [{x:1601,y:840,width:320,height:240},{x:1600,y:841,width:320,height:240},{x:0,y:0,width:1921,height:1080}])
    assert.throws(()=>safeRoll20ViewportBounds(bad,vp),/inside the Gloam Chronicle window/,JSON.stringify(bad));
  for(const bad of [
    {x:0,y:0,width:0,height:0},{x:0,y:0,width:319,height:600},{x:0,y:0,width:800,height:239},
    {x:-1,y:0,width:800,height:600},{x:0,y:-1,width:800,height:600},{x:0,y:0,width:-800,height:600},
    {x:0.5,y:0,width:800,height:600},{x:0,y:0,width:800,height:600.25},{x:NaN,y:0,width:800,height:600},
    {x:0,y:0,width:4201,height:600},{x:0,y:0,width:800,height:2601},{x:5001,y:0,width:800,height:600},{x:0,y:4001,width:800,height:600},
    {x:0,y:0,width:Number.MAX_SAFE_INTEGER+1,height:600},{x:'0',y:0,width:800,height:600},{x:0,y:0,width:800},{},[],'0,0,800,600',undefined,null,42
  ])assert.throws(()=>safeRoll20Bounds(bad),/Roll20|Invalid/,JSON.stringify(bad));
  for(const vpBad of [{width:319,height:600},{width:800,height:239},{width:NaN,height:600},{width:1920.5,height:1080},{width:-1,height:-1}])
    assert.throws(()=>safeRoll20ViewportBounds({x:0,y:0,width:320,height:240},vpBad),/inside the Gloam Chronicle window/,JSON.stringify(vpBad));
});
test('Bounds failures hide a live view instead of painting it over Gloam Chronicle; a new view needs a valid frame first',()=>{
  for(const s of [src('roll20-preview.ts'),src('dndbeyond-sync.ts')]){
    const position=s.slice(s.indexOf('  position(window:BrowserWindow'),s.indexOf('\n  }\n',s.indexOf('  position(window:BrowserWindow')));
    assert.match(position,/this\.parked\|\|this\.window!==window\|\|window\.isDestroyed\(\)/);
    assert.match(position,/catch\{this\.view\.setVisible\(false\);\}/);
    assert.match(s,/if\(!this\.view\)safeRoll20ViewportBounds\(input,window\.getContentBounds\(\)\);/,'validated before any view is created');
    assert.match(s,/ticket===this\.generation\?this\.openNow/,'an open superseded by close never creates a view');
    assert.match(s,/if\(window\.isDestroyed\(\)\)throw Error\('Gloam Chronicle window closed'\)/);
  }
  const ui=readFileSync(new URL('../src/ui/tabletop-v5.tsx',import.meta.url),'utf8');
  assert.match(ui,/Math\.max\(0,Math\.round\(box\.left\)\)/,'renderer sends whole pixels clipped to the viewport');
  assert.match(ui,/Math\.min\(window\.innerWidth,Math\.round\(box\.right\)\)/);
});
test('Park keeps the session, close/release destroy it; stale views cannot report into a new one',()=>{
  const roll20=src('roll20-preview.ts'),ddb=src('dndbeyond-sync.ts');
  const ddbPark=ddb.slice(ddb.indexOf('  park(){'),ddb.indexOf('\n',ddb.indexOf('  park(){')));
  assert.match(ddbPark,/this\.parked=true;try\{this\.view\.setVisible\(false\);\}catch\{\}/);
  assert.equal(/clearStorageData|detachAll|close\(\)/.test(ddbPark),false);
  for(const s of [roll20,ddb]){
    assert.match(s,/private loadEvent\(view:WebContentsView,event:EmbedLoadEvent\)\{\n\s*if\(this\.view!==view\)return;/);
    assert.match(s,/this\.failed=false;this\.error='';this\.blockedMessage=''/,'close resets failure and block notes');
  }
  assert.match(roll20,/onBlocked:\(url,via\)=>\{if\(this\.view!==view\)return;/);
  assert.match(ddb,/onBlocked:visible\?\(url,via\)=>\{if\(this\.view&&this\.view\.webContents===contents\)this\.record/);
});
