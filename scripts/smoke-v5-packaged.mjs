import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {openSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {CaptureStore} from '../src/desktop/store.ts';
import audio from '../voice/audio.cjs';
import {scannerSource,markerSource} from '../src/desktop/roll20-embed-capture.ts';
import {sheetProbeSource,layoutProbeSource,sanitizeLayout,structuredProbeSource} from '../src/desktop/dndbeyond-security.ts';
import {parseSheetText} from '../src/capture/character.ts';
import {packagedExecutable,smokeArgs,smokeEnv,startupLog,linuxLaunchProblem,fakeLinuxDirs,processUsage,linuxSandboxReport,realProc,cdpRendererPids} from './smoke-platform.mjs';

// The headless package uses an ephemeral receiver port and an independent profile.
// Windows: the unpacked .exe, fake LOCALAPPDATA (unchanged). Linux: linux-unpacked binary under Xvfb with a fake
// HOME/XDG tree, X11 and the basic password store (scripts/smoke-platform.mjs); the sandbox always stays on, never root.
const packageInfo=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const linux=process.platform==='linux';
const launchProblem=linuxLaunchProblem();
if(launchProblem){console.error(launchProblem);process.exit(1);}
const executable=packagedExecutable(packageInfo);
console.log('Smoke executable: '+executable);
const root=await mkdtemp(path.join(tmpdir(),'ravenloft-package-smoke-'));
if(linux)for(const dir of Object.values(fakeLinuxDirs(root)))await mkdir(dir,{recursive:true,mode:0o700});
const profile=path.join(root,'profile');
const campaign=path.join(root,'campaign');
const database=new CaptureStore(path.join(campaign,'ravenloft.sqlite'));
const past=database.chronicle.start('Synthetic past session');
const approvedEvidence=database.chronicle.add(past.id,'gm-note','Fixture GM','Synthetic journal evidence');
const observedBase=Date.now()-200000;
for(let i=0;i<135;i++)database.chronicle.add(past.id,'gm-note','Fixture GM','Older synthetic event '+i,{observedAt:observedBase+i*1000});
database.chronicle.end(past.id);
database.chronicle.savePlayerRecap(past.id,'The party heard the night winds gather.','fixture',90,[approvedEvidence.id],'');
database.chronicle.approvePlayerRecap(past.id,'The party heard the night winds gather.');
const active=database.chronicle.start('The Road to Gloam Chronicle');
database.chronicle.setRecordingArmed(active.id,true,true,true);
database.chronicle.add(active.id,'gm-note','Fixture GM','Older GM note',{observedAt:Date.now()-2000});
database.chronicle.add(active.id,'transcript','Fixture narrator','Synthetic clip transcript',{
  consentAcknowledged:true,wav:audio.pcm48kStereoToWav16kMono(Buffer.alloc(48000*4))
});
const fields=Object.fromEntries(Object.entries({level:3,hpCurrent:12,hpMaximum:20,armorClass:14,initiative:2,hpTemporary:0,
  'ability.Strength':16,'modifier.Strength':3,'save.Strength':5,'ability.Dexterity':14,'modifier.Dexterity':2,'save.Dexterity':0
}).map(([key,value])=>[key,{value}]));
const sheetPrefix='Fixture MANAGE Level 3 Ability Scores 15 PASSIVE PERCEPTION 11 PASSIVE INVESTIGATION 12 PASSIVE INSIGHT Skills STR Athletics + 5 DEX Stealth + 0 ACTIONS SPELLS INVENTORY FEATURES & TRAITS BACKGROUND NOTES EXTRAS';
const sections=Object.fromEntries(Object.entries({
  ACTIONS:'Actions ALL ATTACK ACTION BONUS ACTION REACTION OTHER Attacks Training Blade',
  SPELLS:'Spells CANTRIP Ember 1 action 1ST LEVEL Veil 1 action',
  INVENTORY:'Inventory EQUIPMENT Traveler’s pack',
  'FEATURES & TRAITS':'Features & Traits ALL CLASS FEATURES SPECIES TRAITS FEATS CLASS FEATURES Rally'
}).map(([key,text])=>[key,{text:sheetPrefix+' '+text,observedAt:Date.now()}]));
sections.SPELLS.structured={section:'SPELLS',v:1,casting:['Spell Attack +5','Save DC 13'],levels:[
  {name:'Cantrip',slots:null,spells:[{name:'Ember',meta:'Evocation',time:'1A',range:'60 ft.',hit:'+5',effect:'1d10',notes:'V, S',concentration:false,ritual:false}]},
  {name:'1st Level',slots:{total:4,used:1},spells:[{name:'Veil Illusion',meta:'Illusion',time:'1A',range:'Self',hit:'',effect:'Utility',notes:'Concentration, up to 1 minute',concentration:true,ritual:false}]}]};
// A spell description as read from the D&D Beyond spell panel; Veil's name above has its source glued on, as older captures did.
sections.SPELLS.descriptions={ember:{name:'Ember',school:'Evocation Cantrip',props:[['Casting Time','1 Action'],['Range/Area','60 ft.']],text:'Synthetic smoke description: a mote of ember light.',at:Date.now()}};
sections.INVENTORY.structured={section:'INVENTORY',v:1,currency:['12 GP'],attuned:[],groups:[{name:'Equipment',items:[{name:"Traveler's pack",meta:['Gear'],qty:'1',weight:'5 lb.',cost:'2 GP',notes:''}]}]};
for(let i=1;i<=7;i++){
  database.db.prepare('INSERT INTO characters VALUES (?,?,?,?,?)')
    .run('fixture-'+i,'Fixture character '+i,JSON.stringify(fields),JSON.stringify(i===1?sections:{}),Date.now());
}
const rawRoll='Fixture Mage SourceEvocation Cantrip Range120ft. Components:V, S Sorcerous Burst{9} Roll DamagesClick';
const timestamp=Date.now();
const insertEvent=database.db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?)');
const mixedRoll='Ember Bolt (Fixture Hero) Source1st Level Evocation Range60ft. Components:V, S Ember Bolt{19}{24} Fire Damage12 Fire (Bonus) Damage4 Fire Critical Damage8 TotalsTotal Damage16 Total Critical Damage8 Total Combined24';
insertEvent.run('mixed-roll','roll20','https://app.roll20.net/editor/?viewas=','spell',JSON.stringify({action:'spell',summary:mixedRoll}),timestamp+1,timestamp+1);
insertEvent.run('legacy-roll','roll20','https://app.roll20.net/editor/?viewas=','roll',JSON.stringify({action:'roll',summary:rawRoll}),timestamp,timestamp+2000);
insertEvent.run('sheet-update','dndbeyond','fixture-1','sheet',JSON.stringify({section:'FEATURES & TRAITS'}),timestamp-1,timestamp-1);
database.close();

// Linux CI: keep the app's own output so a failure can be explained (Windows unchanged: output ignored).
const appLog=linux?openSync(path.join(root,'app-output.log'),'a'):null;
const launchOptions={windowsHide:true,stdio:linux?['ignore',appLog,appLog]:'ignore',env:smokeEnv(process.env,root,process.platform,{RAVENLOFT_V5_PROFILE:profile,RAVENLOFT_V5_DATA:campaign,RAVENLOFT_V5_RECEIVER_PORT:'0'})};
// The Linux smoke must be deterministic without internet. All external DNS fails;
// the one expected Roll20 document is served by a fixture in the real embedded target.
const offlineChromium=linux?['--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost']:[];
const profileArgs=[...smokeArgs(),...offlineChromium,'--user-data-dir='+profile];
const child=spawn(executable,[...profileArgs,'--bardbot-background','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1'],launchOptions);
const exited=once(child,'exit');
// Observe spawn failure through the same promise used during cleanup.
exited.catch(()=>{});
let socket;
// Linux CI (Xvfb, software rendering) is much slower than a desktop: wait longer there, and treat a DevTools
// command that timed out inside a wait as 'not ready yet'. Windows timings are unchanged.
const UNTIL_MS=linux?30000:10000;
async function until(check,message){
  const deadline=Date.now()+UNTIL_MS;
  while(Date.now()<deadline){
    let result;
    try{result=await check();}
    catch(error){if(!(linux&&/DevTools command timed out/.test(String(error))))throw error;}
    if(result)return result;
    await wait(50);
  }
  throw Error(message);
}
try{
  await until(async()=>{
    const logFile=startupLog(launchOptions.env);
    return (await readFile(logFile,'utf8').catch(()=>'' )).includes('BACKGROUND_READY');
  },'Background startup did not reach idle');
  const port=await until(async()=>{
    assert.equal(child.exitCode,null,'Packaged app exited during startup');
    const info=await readFile(path.join(profile,'DevToolsActivePort'),'utf8').catch(()=>null);
    return info?.split('\n')[0];
  },'Packaged app did not start DevTools');
  async function renderer(){
    const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1500)});
    return (await response.json()).find(item=>item.type==='page'&&item.url.startsWith('file:'));
  }
  assert.equal(await renderer(),undefined,'Background startup must not open a renderer');
  // Windows: PowerShell Get-Process (unchanged). Linux: /proc/<pid>/stat and status. Same {CPU, WorkingSet64} keys.
  const idleUsage=()=>processUsage(child.pid);
  const beforeIdle=idleUsage();
  await wait(2000);
  const afterIdle=idleUsage();
  let nextId=0;
  const exceptions=[];
  async function reopen(){
    const opening=spawn(executable,profileArgs,launchOptions);
    const openingExit=once(opening,'exit');
    openingExit.catch(()=>{});
    try{
      const target=await until(renderer,'Second launch did not open the packaged renderer');
      socket=new WebSocket(target.webSocketDebuggerUrl);
      await Promise.race([once(socket,'open'),wait(3000).then(()=>{throw Error('DevTools connection timed out');})]);
      socket.addEventListener('message',event=>{
        if(JSON.parse(event.data).method==='Runtime.exceptionThrown')exceptions.push('renderer error');
      });
    }finally{
      if(opening.exitCode===null)await Promise.race([openingExit,wait(3000).then(()=>{opening.kill();throw Error('Second instance did not exit');})]);
    }
  }
  await reopen();
  // Linux: the browser has no sandbox-off switch and every renderer runs under seccomp-bpf in its own PID namespace.
  // Renderers come from the browser's own process list (CDP SystemInfo.getProcessInfo) plus a /proc scan, so the
  // SUID chrome-sandbox layout (zygote reparented away from the browser) is covered too.
  const linuxSandboxNow=async()=>linuxSandboxReport(child.pid,realProc,{rendererPids:await cdpRendererPids(port)});
  // Embeds: wait until a renderer not seen by any earlier check exists (the embed's own, remote content), then
  // every renderer must be sandboxed. seen: pids already checked; returns the grown set.
  async function linuxEmbedSandbox(label,seen){
    let report=null;
    const fresh=()=>report.renderers.filter(r=>!seen.has(r.pid));
    await until(async()=>{report=await linuxSandboxNow();return report.problems.length===0&&fresh().length>0;},label+' renderer never appeared sandboxed').catch(()=>{});
    assert.deepEqual(report.problems,[],'Linux '+label+' renderer sandbox: '+report.problems.join('; '));
    assert.ok(fresh().length>0,'Linux '+label+': no new (embed) renderer was checked; renderers '+report.renderers.map(r=>r.pid).join(',')+' were all seen before');
    console.log('Linux-sandbox '+label+' pass ('+report.renderers.length+' renderers, '+fresh().length+' new, all Seccomp 2 in their own PID namespace)');
    return new Set([...seen,...report.renderers.map(r=>r.pid)]);
  }
  // Retried like the embed checks: a spare renderer may exit between the CDP reply and the /proc reads.
  let linuxSandbox=null;
  if(linux)await until(async()=>{linuxSandbox=await linuxSandboxNow();return linuxSandbox.problems.length===0;},'app renderer never appeared sandboxed').catch(()=>{});
  if(linuxSandbox)assert.deepEqual(linuxSandbox.problems,[],'Linux renderer sandbox: '+linuxSandbox.problems.join('; '));
  let linuxRenderers=new Set(linuxSandbox?linuxSandbox.renderers.map(r=>r.pid):[]);
  async function cdp(method,params={}){
    const id=++nextId;
    const result=Promise.withResolvers();
    const handler=event=>{
      const message=JSON.parse(event.data);
      if(message.id===id)result.resolve(message);
    };
    socket.addEventListener('message',handler);
    const timer=setTimeout(()=>result.reject(Error('DevTools command timed out: '+method)),method==='Page.captureScreenshot'?20000:linux?15000:3000);
    try{
      socket.send(JSON.stringify({id,method,params}));
      const message=await result.promise;
      assert.equal(message.error,undefined);
      return message.result;
    }finally{
      clearTimeout(timer);
      socket.removeEventListener('message',handler);
    }
  }
  async function evaluate(expression,userGesture=false){
    const result=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture});
    assert.equal(result.exceptionDetails,undefined);
    return result.result.value;
  }
  const nav=view=>evaluate(`[...document.querySelectorAll('nav button')].find(b=>b.textContent===${JSON.stringify(view)}).click()`);
  const ctrlK=selector=>evaluate(`(()=>{const target=${JSON.stringify(selector)}?document.querySelector(${JSON.stringify(selector)}):document.body;
    const event=new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true,cancelable:true});target.dispatchEvent(event);return event.defaultPrevented;})()`);
  const paletteOpen=()=>evaluate(`Boolean(document.querySelector('[role=dialog][aria-label="Search or jump"]'))`);
  const click=label=>evaluate(`[...document.querySelectorAll('main button')].find(b=>!b.closest('[hidden]')&&b.textContent===${JSON.stringify(label)}).click()`,true);
  const fill=(selector,value)=>evaluate(`(()=>{
    const element=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element),'value').set.call(element,${JSON.stringify(value)});
    element.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await cdp('Runtime.enable');
  await until(()=>evaluate('document.querySelectorAll("nav button").length===8'),'Packaged navigation did not mount');
  // The frame: grouped sidebar, icon rail and slim header. Nav text stays exactly the view names at every width.
  const groupedViews=['Dashboard','Tabletop','Bard','Party','Prep','Campaign','Activity','Connection'];
  const frameShot=async name=>{
    if(!process.env.RAVENLOFT_LAYOUT_PREVIEWS)return;
    await mkdir(process.env.RAVENLOFT_LAYOUT_PREVIEWS,{recursive:true});
    await evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const {data}=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,name+'.png'),Buffer.from(data,'base64'));
  };
  const frameAt=()=>evaluate(`(()=>{
    const aside=document.querySelector('aside'),header=document.querySelector('.workspace-header'),buttons=[...document.querySelectorAll('nav button')];
    return {count:buttons.length,names:buttons.map(b=>b.textContent),titles:buttons.map(b=>b.title),
      labelWidth:Math.round(buttons[0].querySelector('.nav-label').getBoundingClientRect().width),
      fits:document.documentElement.scrollWidth<=window.innerWidth,position:getComputedStyle(aside).position,
      asideBottom:Math.round(aside.getBoundingClientRect().bottom),headerTop:Math.round(header.getBoundingClientRect().top),
      headerHeight:Math.round(header.getBoundingClientRect().height),mainLeft:Math.round(document.querySelector('main').getBoundingClientRect().left),
      glyphs:document.querySelectorAll('nav button svg[aria-hidden="true"]').length,
      chips:[...document.querySelectorAll('.status-strip .status-chip')].map(c=>c.textContent),palette:Boolean(document.querySelector('.palette-button')),
      groups:[...document.querySelectorAll('nav [role="group"]')].map(g=>document.getElementById(g.getAttribute('aria-labelledby'))?.textContent)};
  })()`);
  {
    await evaluate('window.scrollTo(0,0)');
    await until(()=>evaluate("!document.querySelector('.status-strip .status-checking')"),'receiver chip stayed in the checking state');
    const wide=await frameAt();
    assert.equal(await evaluate('document.title'),'Gloam Chronicle');
    assert.equal(wide.count,8);
    assert.deepEqual(wide.names,groupedViews,'nav button textContent must be exactly the view names');
    assert.deepEqual(wide.groups,['At the table','Between sessions','Setup']);
    assert.equal(wide.glyphs,8,'every nav button carries an aria-hidden glyph');
    assert.equal(wide.chips.length,3,'status strip shows receiver, characters and observations');
    assert.ok(/^\d+ characters$/.test(wide.chips[1])&&/^\d+ observations$/.test(wide.chips[2]),'counts are numeric once loaded: '+JSON.stringify(wide.chips));
    assert.ok(/^(Bard receiver (ready|unavailable)|Receiver status unavailable)$/.test(wide.chips[0]),'receiver chip: '+wide.chips[0]);
    assert.equal(wide.palette,true,'header carries the palette button');
    await frameShot('Frame-default');
    // Icon rail by choice (>=1100px), persisted under ravenloft-v5-rail
    await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:850,deviceScaleFactor:1,mobile:false});
    // The forced-rail media query updates React state asynchronously after the viewport changes; wait for it to settle.
    await until(()=>evaluate("[...document.querySelectorAll('nav button')].every(b=>!b.title)"),'sidebar kept rail tooltips at 1440px');
    const full=await frameAt();
    assert.ok(full.labelWidth>20&&full.titles.every(t=>t===''),'full sidebar shows labels without tooltips');
    assert.ok(full.headerHeight<=64,'slim header is '+full.headerHeight+'px tall at 1440px');
    await evaluate("document.querySelector('.rail-toggle').click()");
    await until(()=>evaluate("document.querySelector('aside').classList.contains('rail')&&localStorage.getItem('ravenloft-v5-rail')==='1'"),'rail toggle did not collapse the sidebar');
    const railed=await frameAt();
    assert.deepEqual(railed.names,groupedViews);
    assert.ok(railed.labelWidth<=1&&railed.mainLeft<=80,'rail hides labels visually and narrows the sidebar ('+railed.labelWidth+'px label, main at '+railed.mainLeft+'px)');
    assert.deepEqual(railed.titles,groupedViews,'rail buttons get a title tooltip');
    assert.equal(railed.fits,true,'rail overflows at 1440px');
    await frameShot('Frame-rail-1440');
    await evaluate("document.querySelector('.rail-toggle').click()");
    await until(()=>evaluate("!document.querySelector('aside').classList.contains('rail')&&localStorage.getItem('ravenloft-v5-rail')==='0'"),'rail toggle did not expand the sidebar');
    await frameShot('Frame-full-1440');
    // Forced rail (1000px) and the stacked icon bar (700px)
    for(const [width,height] of [[1000,800],[700,900]]){
      await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
      await evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      const at=await frameAt();
      assert.equal(at.count,8,'nav buttons at '+width+'px');
      assert.deepEqual(at.names,groupedViews,'nav accessible names at '+width+'px');
      assert.equal(at.fits,true,'frame overflows horizontally at '+width+'px');
      assert.ok(at.labelWidth<=1,'labels are visually hidden at '+width+'px');
      assert.deepEqual(at.titles,groupedViews,'icon buttons get title tooltips at '+width+'px');
      if(width===700){
        assert.equal(at.position,'relative','sidebar must stack (not stay fixed) at 700px');
        assert.ok(at.asideBottom<=at.headerTop,'stacked nav ('+at.asideBottom+') must sit above the header ('+at.headerTop+')');
        assert.equal(at.mainLeft,0,'main starts at the window edge when stacked');
      }else assert.ok(at.position==='fixed'&&at.mainLeft<=80,'forced rail at 1000px');
      await frameShot('Frame-'+width);
    }
    await cdp('Emulation.clearDeviceMetricsOverride');
    console.log('Frame pass (8 grouped nav buttons, rail toggle persisted, forced rail at 1000px, stacked at 700px, no overflow)');
  }
  // The bundled Cinzel woff2 faces must load and render (not silently fall back to Georgia).
  const cinzel=await evaluate(`document.fonts.load('700 30px Cinzel').then(faces=>({loaded:faces.filter(f=>f.family.replace(/["']/g,'')==='Cinzel'&&f.status==='loaded').length,check:document.fonts.check('700 30px Cinzel')}))`);
  assert.ok(cinzel.loaded>0,'Cinzel 700 did not load from the packaged woff2 files');
  assert.equal(cinzel.check,true,'Cinzel 700 does not render');
  console.log('Fonts pass (Cinzel 700 loaded: '+cinzel.loaded+' face(s); document.fonts.check true)');
  const views=[
    ['Dashboard','document.querySelectorAll(".roster-member").length===7'],
    ['Prep','Boolean(document.querySelector(".prep-overview textarea"))'],
    ['Party','document.querySelectorAll(".character").length===7'],
    ['Campaign','Boolean(document.querySelector(".codex-detail h2"))'],
    ['Tabletop','Boolean(document.querySelector("main .detail button"))'],
    ['Activity','document.querySelectorAll(".activity-card").length===3'],
    ['Connection','Boolean(document.querySelector(".v5-ddb"))&&document.querySelector("main").innerText.includes("How Gloam Chronicle captures")'],
    ['Bard','document.querySelector("main").innerText.includes("The Road to Gloam Chronicle")']
  ];
  for(const [view,ready] of views){
    await nav(view);
    await until(()=>evaluate(`document.querySelector('h1')?.textContent===${JSON.stringify(view)} && (${ready})`),view+' failed to load');
    if(view==='Bard'){
      await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:850,deviceScaleFactor:1,mobile:false});
      const libraryPadding=await evaluate('getComputedStyle(document.querySelector(".bard-workspace>.v5-session-library")).paddingTop');
      assert.equal(libraryPadding,'12px','session library padding-top must be 12px (got '+libraryPadding+')');
      await cdp('Emulation.clearDeviceMetricsOverride');
    }
    if(view==='Tabletop'||view==='Connection'){
      const notes=await evaluate('[...document.querySelectorAll("main .v5-capture-note")].map(n=>getComputedStyle(n).fontSize)');
      assert.ok(notes.length>0&&notes.every(size=>size==='11px'),view+' capture notes must use the quiet note style: '+JSON.stringify(notes));
    }
    for(const width of [420,740,1024,1440]){
      await cdp('Emulation.setDeviceMetricsOverride',{width,height:850,deviceScaleFactor:1,mobile:false});
      assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),true,view+' overflows at '+width+'px');
      if(process.env.RAVENLOFT_LAYOUT_PREVIEWS && (width===1440||width===740)){
        await mkdir(process.env.RAVENLOFT_LAYOUT_PREVIEWS,{recursive:true});
        await evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const {data}=await cdp('Page.captureScreenshot',{format:'png'});
        await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,view+'-'+width+'.png'),Buffer.from(data,'base64'));
      }
    }
    if(process.env.RAVENLOFT_WIDE_PREVIEWS){
      await mkdir(process.env.RAVENLOFT_WIDE_PREVIEWS,{recursive:true});
      for(const [width,height] of [[2560,1400],[1920,1040]]){
        await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        await evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),true,view+' overflows at '+width+'px');
        const {data}=await cdp('Page.captureScreenshot',{format:'png'});
        await writeFile(path.join(process.env.RAVENLOFT_WIDE_PREVIEWS,view+'-'+width+'.png'),Buffer.from(data,'base64'));
      }
      await cdp('Emulation.clearDeviceMetricsOverride');
    }
    await evaluate('window.scrollTo(0,400)');
    assert.equal(await evaluate('document.querySelector(".workspace-header").getBoundingClientRect().top>=0'),true,view+' heading scrolled out of view');
    await evaluate('window.scrollTo(0,0)');
    await cdp('Emulation.clearDeviceMetricsOverride');
    if(view==='Dashboard'){
      assert.deepEqual(await evaluate(`(()=> {
        const heading=[...document.querySelectorAll('.dashboard-panel h2')].find(el=>el.textContent==='Latest journal evidence');
        return [...heading.closest('.dashboard-panel').querySelectorAll('.dashboard-feed article p')].map(el=>el.textContent);
      })()`),['Synthetic clip transcript','Older GM note']);
      const art=await evaluate(`(async()=>{
        const brand=document.querySelector('.brand img');
        await brand.decode();
        return brand.naturalWidth>0;
      })()`);
      assert.equal(art,true,'Packaged crest must load');
    }
    if(view==='Party'){
      await evaluate('document.querySelector(".party-roster-list button").click()');
      await until(()=>evaluate('document.querySelector(".v5-sheet-identity h2")?.textContent==="Fixture character 1"'),'Selected sheet did not render');
      assert.equal(await evaluate('document.querySelectorAll(".v5-sheet-abilities .v5-ability").length'),6);
      assert.equal(await evaluate('document.querySelector(".v5-sheet-hp strong").textContent.startsWith("12")'),true);
      assert.equal(await evaluate('[...document.querySelectorAll(".sheet-card")].some(c=>c.textContent.includes("Training Blade"))'),true);
      // Proficiency dots inferred from level 3 (+2): Athletics +5 with STR +3 is proficient; Stealth +0 with DEX +2 is not.
      const dots=await evaluate(`(()=>{const row=n=>[...document.querySelectorAll('.v5-skills li')].find(li=>li.textContent.includes(n));return {athletics:row('Athletics')?.querySelector('.v5-dot').className,stealth:row('Stealth')?.querySelector('.v5-dot').className,prof:document.querySelector('.v5-sheet-vitals').textContent.includes('+2')};})()`);
      assert.deepEqual(dots,{athletics:'v5-dot proficient',stealth:'v5-dot none',prof:true});
      if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
        for(const width of [1440,2560]){
          await cdp('Emulation.setDeviceMetricsOverride',{width,height:width===2560?1400:850,deviceScaleFactor:1,mobile:false});
          await evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
          const {data}=await cdp('Page.captureScreenshot',{format:'png'});
          await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'Party-selected-'+width+'.png'),Buffer.from(data,'base64'));
        }
        await cdp('Emulation.clearDeviceMetricsOverride');
      }
      // Clicking a card opens the detail drawer; Escape closes it.
      await evaluate('document.querySelector(".sheet-card").click()');
      await until(()=>evaluate('Boolean(document.querySelector(".sheet-drawer h3"))'),'Detail drawer did not open');
      if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
        await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:850,deviceScaleFactor:1,mobile:false});
        await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const {data}=await cdp('Page.captureScreenshot',{format:'png'});
        await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'Party-drawer-1440.png'),Buffer.from(data,'base64'));
        await cdp('Emulation.clearDeviceMetricsOverride');
      }
      await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
      await until(()=>evaluate('!document.querySelector(".sheet-drawer")'),'Escape did not close the drawer');
      await evaluate('[...document.querySelectorAll(".sheet-tabs button")].find(b=>b.textContent.startsWith("Spells")).click()');
      const spellRows=await evaluate(`({rows:[...document.querySelectorAll('.v5-level .v5-row:not(.v5-row-head)')].map(r=>r.querySelector('b').textContent),
        pips:document.querySelectorAll('.v5-pips i.free').length,used:document.querySelectorAll('.v5-pips i.used').length,conc:document.querySelectorAll('.v5-tag').length})`);
      assert.deepEqual(spellRows,{rows:['Ember','Veil'],pips:3,used:1,conc:1},'structured spell rows, slots and concentration tag');
      await evaluate(`[...document.querySelectorAll('.v5-level .v5-row:not(.v5-row-head)')].find(r=>r.querySelector('b').textContent==='Ember').click()`);
      await until(()=>evaluate('document.querySelector(".sheet-drawer")?.textContent.includes("Synthetic smoke description")'),'spell drawer did not show the stored description');
      assert.match(await evaluate('document.querySelector(".sheet-drawer").textContent'),/Casting Time: 1 Action/,'spell drawer shows the panel properties');
      if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
        const {data}=await cdp('Page.captureScreenshot',{format:'png'});
        await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'Party-spell-drawer.png'),Buffer.from(data,'base64'));
      }
      await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape"}))');
      await until(()=>evaluate('!document.querySelector(".sheet-drawer")'),'Escape did not close the spell drawer');
      if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
        await cdp('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
        await evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
        const {data}=await cdp('Page.captureScreenshot',{format:'png'});
        await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'Party-spells-1920.png'),Buffer.from(data,'base64'));
        await cdp('Emulation.clearDeviceMetricsOverride');
      }
      await fill('.sheet-filter input','Traveler');
      assert.equal(await evaluate('document.querySelector(".sheet-section-heading h3").textContent'),'Inventory');
      await cdp('Emulation.setDeviceMetricsOverride',{width:740,height:850,deviceScaleFactor:1,mobile:false});
      assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),true,'Character sheet horizontally overflows at 740px');
      await cdp('Emulation.clearDeviceMetricsOverride');
      await evaluate('document.querySelectorAll(".party-roster-list button")[1].click()');
      await until(()=>evaluate('document.querySelector(".v5-sheet-identity h2")?.textContent==="Fixture character 2"'),'Sheet selection did not switch');
      assert.equal(await evaluate('[...document.querySelectorAll(".sheet-quiet")].some(p=>p.textContent.includes("has not been read"))'),true);
    }
    if(view==='Activity'){
      const cards=await evaluate(`[...document.querySelectorAll('.activity-card')].map(card=>({
        source:card.querySelector('.activity-source').textContent,
        title:card.querySelector('h2').textContent,
        actor:card.querySelector('.activity-actor').textContent,
        results:[...card.querySelectorAll('.activity-result')].map(field=>[
          field.querySelector('dt').textContent,[...field.querySelectorAll('strong')].map(score=>score.textContent)
        ]),
        visibleRawSource:card.innerText.includes('https://app.roll20.net')||card.innerText.includes('Roll DamagesClick')
      }))`);
      assert.deepEqual(cards,[
        {source:'Roll20',title:'Ember Bolt',actor:'Fixture Hero',results:[['Attack rolls',['19','24']],['Total damage',['16']],['Critical damage',['8']],['Combined damage',['24']]],visibleRawSource:false},
        {source:'Roll20',title:'Sorcerous Burst',actor:'Fixture Mage',results:[['Attack roll',['9']]],visibleRawSource:false},
        {source:'D&D Beyond',title:'Features & traits',actor:'Fixture character 1',results:[],visibleRawSource:false}
      ]);
      assert.equal(await evaluate('document.querySelectorAll(".activity-damage li").length'),3);
      assert.equal(await evaluate('getComputedStyle(document.querySelector(".result-attack")).borderTopColor!==getComputedStyle(document.querySelector(".result-damage")).borderTopColor'),true);
      await cdp('Emulation.setDeviceMetricsOverride',{width:420,height:850,deviceScaleFactor:1,mobile:false});
      assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),true,'Roll cards overflow at 420px');
      await cdp('Emulation.clearDeviceMetricsOverride');
      if(process.env.RAVENLOFT_ACTIVITY_PREVIEW){
        await cdp('Emulation.setDeviceMetricsOverride',{width:1100,height:850,deviceScaleFactor:1,mobile:false});
        const {data}=await cdp('Page.captureScreenshot',{format:'png'});
        await writeFile(process.env.RAVENLOFT_ACTIVITY_PREVIEW,Buffer.from(data,'base64'));
        await cdp('Emulation.clearDeviceMetricsOverride');
      }
      await fill('.activity-filter input','Sorcerous');
      assert.equal(await evaluate('document.querySelectorAll(".activity-card").length'),1);
      await fill('.activity-filter input','');
    }
  }
  // V5 Roll20 remains a deliberate, isolated user opt-in. Check the actual
  // packaged WebContentsView can mount and cleanly detach; do not authenticate.
  await nav('Tabletop');
  await until(()=>evaluate('Boolean(document.querySelector(".v5-roll20-mount"))'),'V5 secure tabletop panel not rendered');
  const initiallyInactive=await evaluate('window.ravenloft.v5Roll20Status().then(s=>!s.active&&s.isolated&&!s.extensionsSupported)');
  assert.equal(initiallyInactive,true,'Roll20 must never auto-launch');
  const previewOpened=await evaluate(`(async()=>{
    // CDP emulates a viewport wider than the actual headless Electron window.
    // Test secure view attachment with guaranteed in-window coordinates.
    const bounds={x:16,y:16,width:400,height:300};
    return (await window.ravenloft.v5Roll20Open(bounds)).active;
  })()`);
  assert.equal(previewOpened,true,'Roll20 sandbox failed to attach');
  await wait(900);
  // Linux: the remote-content renderer of the Roll20 view (an error page if Roll20 is unreachable) is sandboxed too.
  if(linux)linuxRenderers=await linuxEmbedSandbox('Roll20 view',linuxRenderers);
  // Pop-up policy inside the REAL embedded view (no sign-in attempted, nothing typed):
  // a Roll20 pop-up must load in the same view, a third-party sign-in pop-up must be blocked.
  let popupCheck='skipped (Roll20 unreachable)';
  const remote=await until(async()=>{
    const list=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1500)})).json();
    return list.find(item=>item.type==='page'&&/^https:\/\/(app\.)?roll20\.net\//.test(item.url))||null;
  },'Roll20 view target not found').catch(()=>null);
  if(linux)assert.ok(remote,'Linux Roll20 target must exist without network access');
  if(remote){
    const rs=new WebSocket(remote.webSocketDebuggerUrl);
    await Promise.race([once(rs,'open'),wait(3000)]);
    const send=(id,expression)=>new Promise(resolve=>{
      const h=e=>{const m=JSON.parse(e.data);if(m.id===id){rs.removeEventListener('message',h);resolve(m);}};
      rs.addEventListener('message',h);rs.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,userGesture:true,returnByValue:true}}));
    });
    // Use DevTools for the isolated test fixture only; normal application navigation and policy are unchanged.
    const fixtureUrl='https://app.roll20.net/sessions/new?smoke=1';
    let fixtureRequests=0,fixtureSequence=100;
    if(linux){
      await new Promise((resolve,reject)=>{
        const id=++fixtureSequence;
        const timer=setTimeout(()=>finish(Error('Could not start the offline Roll20 fixture')),3000);
        const finish=error=>{
          clearTimeout(timer);rs.removeEventListener('message',onReply);
          if(error)reject(error);else resolve();
        };
        const onReply=event=>{
          const message=JSON.parse(event.data);
          if(message.id===id)finish(message.error?Error(JSON.stringify(message.error)):null);
        };
        rs.addEventListener('message',onReply);
        rs.send(JSON.stringify({id,method:'Fetch.enable',params:{patterns:[
          {urlPattern:'https://app.roll20.net/sessions/new*',requestStage:'Request'}
        ]}}));
      });
      rs.addEventListener('message',event=>{
        const message=JSON.parse(event.data);
        if(message.method!=='Fetch.requestPaused')return;
        const item=message.params,expected=item.request.url===fixtureUrl;
        if(expected)fixtureRequests++;
        rs.send(JSON.stringify({id:++fixtureSequence,method:'Fetch.fulfillRequest',params:{
          requestId:item.requestId,responseCode:expected?200:404,responseHeaders:[{name:'Content-Type',value:'text/html'}],
          body:Buffer.from('<!doctype html><title>Gloam Chronicle offline test fixture</title>').toString('base64')
        }}));
      });
    }
    await send(1,"window.open('https://accounts.google.com/o/oauth2/v2/auth?state=SMOKESECRET','_blank');0");
    await wait(300);
    const blocked=await evaluate('window.ravenloft.v5Roll20Status()');
    assert.equal(blocked.active,true);
    assert.equal(blocked.blockedAttempts.some(a=>a.host==='accounts.google.com'&&a.provider==='Google'&&a.via==='pop-up'),true,'Google pop-up not blocked/recorded');
    assert.equal(JSON.stringify(blocked).includes('SMOKESECRET'),false,'OAuth query leaked into status');
    await send(2,"window.open('https://app.roll20.net/sessions/new?smoke=1','_blank');0");
    await until(async()=>(await evaluate('window.ravenloft.v5Roll20Status()')).url.includes('smoke=1'),'Roll20 pop-up did not load in the same view');
    const targets=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).filter(item=>item.type==='page'&&/roll20|google/.test(item.url));
    assert.equal(targets.length,1,'a second Roll20/Google window was created');
    if(linux)assert.equal(fixtureRequests,1,'the Roll20 navigation must use the offline fixture');
    // Stay signed in: a session cookie set by Roll20 must be re-saved with an expiry ~7 days out, unless this
    // computer forces "Sign out when I quit" (Linux with the basic password store): then it stays a session cookie.
    const signin=await evaluate('window.ravenloft.v5SigninStatus()');
    await send(3,"document.cookie='v5smoke=1; path=/; secure; samesite=lax';0");
    await wait(1500);
    const cookieReply=await new Promise(resolve=>{const h=e=>{const m=JSON.parse(e.data);if(m.id===4){rs.removeEventListener('message',h);resolve(m);}};rs.addEventListener('message',h);rs.send(JSON.stringify({id:4,method:'Network.getCookies',params:{urls:['https://app.roll20.net/']}}));});
    const smokeCookie=(cookieReply.result?.cookies||[]).find(c=>c.name==='v5smoke');
    assert.ok(smokeCookie,'test cookie missing');
    if(signin.forced){
      assert.equal(signin.days,0,'forced sign-out should report 0 days');
      assert.equal(smokeCookie.session,true,'cookie was persisted although sign-out is forced');
      console.log('Signin-forced-signout pass ('+signin.reason+')');
    }else{
      const days=(smokeCookie.expires*1000-Date.now())/86_400_000;
      assert.equal(smokeCookie.session,false,'session cookie was not converted');
      assert.ok(days>6.9&&days<=7.01,'converted cookie should expire at the end of the 7-day period, got '+days.toFixed(2)+' days');
      console.log('Signin-cookie-keep pass ('+days.toFixed(2)+' days)');
    }
    rs.close();
    popupCheck='pass';
  }
  console.log('Roll20-popups',popupCheck);
  // Tab switching parks (hides) the view without destroying it; returning re-shows it.
  const before=await evaluate('window.ravenloft.v5Roll20Status()');
  await nav('Bard');
  await until(()=>evaluate('window.ravenloft.v5Roll20Status().then(s=>s.active&&s.parked)'),'Leaving Tabletop destroyed or failed to park the Roll20 view');
  await evaluate('window.ravenloft.v5Roll20Position({x:16,y:16,width:400,height:300})');
  assert.equal(await evaluate('window.ravenloft.v5Roll20Status().then(s=>s.parked)'),true,'A late position update re-showed the parked view');
  if(remote){
    const targets=(await (await fetch('http://127.0.0.1:'+port+'/json/list')).json()).filter(item=>item.type==='page'&&/roll20/.test(item.url));
    assert.equal(targets.length,1,'parked Roll20 page must stay alive (same session), not be recreated');
  }
  await nav('Tabletop');
  await until(()=>evaluate('window.ravenloft.v5Roll20Status().then(s=>s.active&&!s.parked)'),'Returning to Tabletop did not re-show the Roll20 view').catch(async error=>{
    console.log('Roll20-tab-switch debug',JSON.stringify(await evaluate(`({alerts:[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent),mount:JSON.stringify(document.querySelector('.v5-roll20-mount')?.getBoundingClientRect()),inner:[innerWidth,innerHeight]})`)));
    throw error;
  });
  assert.equal((await evaluate('window.ravenloft.v5Roll20Status()')).url,before.url,'Roll20 view was reloaded instead of resumed');
  console.log('Roll20-tab-switch pass');
  // The native view would draw over the palette, so opening it parks the view; closing re-shows the same page.
  await ctrlK('');
  await until(async()=>(await paletteOpen())&&(await evaluate('window.ravenloft.v5Roll20Status().then(s=>s.active&&s.parked)')),'Opening the palette did not park the Roll20 view');
  await wait(700);
  assert.equal(await evaluate('window.ravenloft.v5Roll20Status().then(s=>s.parked)'),true,'Roll20 view re-showed while the palette was open');
  await evaluate('document.querySelector(".palette-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until(async()=>!(await paletteOpen())&&(await evaluate('window.ravenloft.v5Roll20Status().then(s=>s.active&&!s.parked)')),'Closing the palette did not restore the Roll20 view');
  assert.equal((await evaluate('window.ravenloft.v5Roll20Status()')).url,before.url,'Roll20 view was reloaded instead of resumed after the palette');
  console.log('Palette-embed pass (Roll20 parked while the palette is open, same page restored on close)');
  // Ctrl+K pressed INSIDE the embedded Roll20 page (real key event into that page) opens Gloam Chronicle's palette.
  {
    const list=await (await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1500)})).json();
    const page=list.find(item=>item.type==='page'&&/^https:\/\/(app\.)?roll20\.net\//.test(item.url));
    if(!page)console.log('Embed-shortcut skipped (Roll20 page not loaded)');
    else{
      const ws=new WebSocket(page.webSocketDebuggerUrl);
      await Promise.race([once(ws,'open'),wait(3000)]);
      let seq=0;
      const key=type=>new Promise(resolve=>{const id=++seq;const h=e=>{const m=JSON.parse(e.data);if(m.id===id){ws.removeEventListener('message',h);resolve(m);}};
        ws.addEventListener('message',h);ws.send(JSON.stringify({id,method:'Input.dispatchKeyEvent',params:{type,modifiers:2,key:'k',code:'KeyK',windowsVirtualKeyCode:75,nativeVirtualKeyCode:75}}));});
      await key('rawKeyDown');await key('keyUp');
      await until(async()=>(await paletteOpen())&&(await evaluate('window.ravenloft.v5Roll20Status().then(s=>s.active&&s.parked)')),'Ctrl+K inside the Roll20 page did not open the palette and park the view');
      await evaluate('document.querySelector(".palette-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
      await until(async()=>!(await paletteOpen())&&(await evaluate('window.ravenloft.v5Roll20Status().then(s=>s.active&&!s.parked)')),'Closing the palette opened from inside Roll20 did not restore the view');
      ws.close();
      console.log('Embed-shortcut pass (Ctrl+K inside the Roll20 page opened the palette; view parked and restored)');
    }
  }
  // Embedded chat scanner in a real Chromium DOM with Roll20's chat sidebar COLLAPSED.
  // (Synthetic fixture page content; the scanner runs read-only.)
  await evaluate(`(()=>{const host=document.createElement('div');host.id='smoke-roll20';host.innerHTML='<div id="rightsidebar"><div id="textchat"><div class="content"><div class="message general" data-messageid="-Nold"><span class="by">Old:</span> Old Mage Arcana (+5) { 11 }</div></div></div></div>';document.body.appendChild(host);
    // The Gloam Chronicle page CSP drops inline style attributes, so hide via CSSOM like Roll20's own scripts do.
    document.getElementById('rightsidebar').style.display='none';
    const sheet=new CSSStyleSheet();sheet.replaceSync('.smoke-hidden-detail{display:none}');document.adoptedStyleSheets=[...document.adoptedStyleSheets,sheet];
    window.__smokeSheet=sheet;})()`);
  assert.equal(await evaluate("getComputedStyle(document.getElementById('rightsidebar')).display"),'none','fixture sidebar must really be collapsed');
  const scan=code=>evaluate(code);
  // Settling: nothing is captured until the chat count has stayed the same for several scans.
  let settle={settling:true};let settleScans=0;
  while(settle.settling&&settleScans<8){settle=await scan(scannerSource);settleScans++;assert.equal(settle.candidates.length,0,'settling scan must not capture');}
  assert.equal(settle.settling,false,'chat never settled');assert.ok(settleScans>=4,'must wait several scans before watching');
  // Roll20 then loads 40 older messages at once (history) — must be skipped, not imported.
  await evaluate(`(()=>{const c=document.querySelector('#smoke-roll20 .content');let h='';for(let i=0;i<40;i++)h+='<div class="message rollresult"><span class="by">Old'+i+':</span> Old Mage Arcana (+5) { 1'+(i%10)+' }</div>';c.insertAdjacentHTML('afterbegin',h);})()`);
  const burst=await scan(scannerSource);
  assert.deepEqual([burst.candidates.length,burst.historySkipped],[0,40],'history burst must be skipped');
  const baseline=await scan(scannerSource);
  assert.deepEqual([baseline.chatFound,baseline.total,baseline.candidates.length],[true,41,0],'no history may be captured');
  await evaluate(`(()=>{const c=document.querySelector('#smoke-roll20 .content');c.insertAdjacentHTML('beforeend',
    '<div class="message rollresult" data-messageid="-Nsmoke1"><span class="by">Tobin Hale:</span> Tobin Hale Deception (+9) { 27 }<span class="smoke-inline-tip">SECRETTOOLTIP</span><span class="smoke-hidden-detail">CLASSHIDDEN</span></div>'+
    '<div class="message whisper"><span class="by">GM:</span> Tobin Hale Deception (+9) { 30 }</div>'+
    '<div class="message private rollresult"><span class="by">GM:</span> Hidden Stealth (+7) { 19 }</div>'+
    '<div class="message general"><span class="by">Player:</span> (To GM): secret plan</div>');
    document.querySelector('#smoke-roll20 .smoke-inline-tip').style.display='none';})()`);
  const found=await scan(scannerSource);
  assert.equal(found.candidates.length,1,'only the public message is a candidate: '+JSON.stringify(found.candidates));
  assert.deepEqual([found.candidates[0].author,found.candidates[0].messageId],['Tobin Hale','-Nsmoke1']);
  assert.equal(found.candidates[0].text,'Tobin Hale Deception (+9) { 27 }','hidden tooltip/author must not leak into text');
  await evaluate(markerSource([found.candidates[0].token],[]));
  assert.equal((await scan(scannerSource)).candidates.length,0,'captured message must not be resent');
  await evaluate("document.getElementById('smoke-roll20').remove();document.adoptedStyleSheets=document.adoptedStyleSheets.filter(x=>x!==window.__smokeSheet);delete globalThis.__ravenloftV5Capture");
  const log=await evaluate('window.ravenloft.v5Roll20CaptureLog()');
  assert.equal(typeof log.status.enabled,'boolean');
  assert.ok(Array.isArray(log.entries)&&log.entries.length>=1,'capture log must list stored public rolls');
  console.log('Roll20-chat-scanner pass (collapsed sidebar)');
  // Effects are on by default and must work even when Windows asks for reduced motion.
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await evaluate('document.documentElement.dataset.effects'),'full','fresh profile must default to full effects');
  assert.equal(await evaluate('document.querySelector(".v5-effects-control button[aria-pressed=true]")?.dataset.level'),'full','the header must show Full');
  const motionOf=()=>evaluate(`(()=>{const f=document.querySelector('.v5-fog.a');const cs=getComputedStyle(f);const layer=getComputedStyle(document.querySelector('.v5-atmosphere.back'));return {shown:layer.display!=='none',anim:cs.animationName};})()`);
  const setEffects=async level=>{await evaluate(`document.querySelector('.v5-effects-control button[data-level="${level}"]').click()`);await until(async()=>(await evaluate('document.documentElement.dataset.effects'))===level,'effects level did not switch to '+level);};
  await until(async()=>(await motionOf()).anim==='v5Fog','Full effects did not animate under reduced-motion');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".v5-ember")).animationName'),'v5Ember');
  await setEffects('subtle');
  assert.equal((await motionOf()).shown,false,'Subtle must not show the ambient layer');
  // At Subtle under reduced motion the page entrance does not slide (opacity-only moments only).
  // Non-vacuous: the same element must first report the v5Enter slide at Subtle WITHOUT reduced motion,
  // and each check re-triggers the entrance class by switching view.
  const pageEnter=async()=>{
    await nav('Party');await until(()=>evaluate('document.querySelector("h1")?.textContent==="Party"'),'Party did not open');
    await nav('Dashboard');await until(()=>evaluate('document.querySelector("h1")?.textContent==="Dashboard"&&document.querySelector(".v5-content")?.classList.contains("v5-page-enter")'),'Dashboard entrance class not applied');
    return evaluate('getComputedStyle(document.querySelector(".v5-content")).animationName');
  };
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
  assert.equal(await pageEnter(),'v5Enter','Subtle without reduced motion: the page entrance must slide (v5Enter)');
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await pageEnter(),'none','reduced motion at Subtle: the page entrance must not slide');
  await setEffects('full');
  // Flair: tab scenes at Full, idle pauses every animation, and per-tab scene screenshots at Full and Off.
  const hadIdle=await evaluate('document.documentElement.hasAttribute("data-idle")');
  const restoreIdle=()=>evaluate(hadIdle?'document.documentElement.dataset.idle="1"':'delete document.documentElement.dataset.idle');
  const openView=async view=>{await nav(view);await until(()=>evaluate(`document.querySelector('h1')?.textContent===${JSON.stringify(view)}`),view+' did not open');};
  await openView('Bard');
  assert.notEqual(await evaluate('getComputedStyle(document.querySelector("main")).backgroundImage'),'none','Bard scene backdrop missing at Full');
  assert.equal(await evaluate('getComputedStyle(document.querySelector("main"),"::before").animationName'),'v5Candlelight','Bard candlelight must breathe at Full');
  await evaluate('document.documentElement.dataset.idle="1";new Promise(r=>setTimeout(r,450))');
  // data-idle pauses CSS animations (the continuous effects). Short CSS transitions started by the smoke's own
  // clicks are finite and cannot be paused by CSS; in a hidden window no frames are drawn so they never finish,
  // so they are excluded here (Effects Off below still proves transitions are switched off entirely).
  // Finite one-shot entrances (page enter/veil, flares) are allowed to finish while idle;
  // every looping animation must be paused.
  const idleAnimations=await evaluate(`(()=>{const all=document.getAnimations().filter(a=>(typeof CSSTransition==='undefined'||!(a instanceof CSSTransition))&&a.effect?.getTiming().iterations===Infinity);return {count:all.length,
    paused:all.filter(a=>a.playState==='paused').length,
    unpaused:all.filter(a=>!['paused','finished'].includes(a.playState)).map(a=>(a.animationName||'?')+':'+a.playState)};})()`);
  assert.ok(idleAnimations.paused>0,'expected paused animations at Full under data-idle');
  // Finished one-shot entrances (page enter/veil) may report "finished"; nothing may still be running.
  assert.deepEqual(idleAnimations.unpaused,[],'data-idle must pause every animation');
  // Finite reactive moments still play while idle (data-idle is normal whenever the window is unfocused).
  const idleFlare=await evaluate(`(async()=>{
    const host=document.createElement('div');host.id='smoke-flare';
    host.innerHTML='<div class="party-overview-bar"></div><div class="hp-track"><div class="hp-fill"></div></div><div class="v5-capture-log"></div>';
    document.querySelector('.v5-content').appendChild(host);
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    host.querySelector('.party-overview-bar').classList.add('hp-hit');host.querySelector('.hp-fill').classList.add('hp-hit');
    host.querySelector('.v5-capture-log').classList.add('v5-roll-flash');
    await new Promise(r=>setTimeout(r,120));
    const seen=document.getAnimations().filter(a=>host.contains(a.effect?.target)).map(a=>a.animationName+(a.effect.pseudoElement||'')+':'+a.playState).sort();
    host.remove();return seen;})()`);
  for(const wanted of ['v5HpFlare::after:running','v5HpJolt:running','v5RuneFlash::before:running'])
    assert.ok(idleFlare.includes(wanted),'under data-idle expected '+wanted+', saw '+JSON.stringify(idleFlare));
  assert.equal(idleFlare.filter(a=>a.startsWith('v5HpFlare')).length,2,'both HP bars flare under data-idle: '+JSON.stringify(idleFlare));
  await restoreIdle();
  const sceneShots=async level=>{
    if(!process.env.RAVENLOFT_LAYOUT_PREVIEWS)return;
    await mkdir(process.env.RAVENLOFT_LAYOUT_PREVIEWS,{recursive:true});
    await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await evaluate('delete document.documentElement.dataset.idle');
    for(const view of groupedViews){
      await openView(view);
      await evaluate('window.scrollTo(0,0);new Promise(r=>setTimeout(r,1600))');
      const {data}=await cdp('Page.captureScreenshot',{format:'png'});
      await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'Scene-'+view+'-'+level+'.png'),Buffer.from(data,'base64'));
    }
    await restoreIdle();
    await cdp('Emulation.clearDeviceMetricsOverride');
  };
  await sceneShots('full');
  console.log('Flair pass (Bard scene at Full; data-idle paused '+idleAnimations.paused+' of '+idleAnimations.count+' animations, none running)');
  if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
    await nav('Dashboard');
    await cdp('Emulation.setDeviceMetricsOverride',{width:1920,height:1080,deviceScaleFactor:1,mobile:false});
    await evaluate('window.scrollTo(0,0);new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const shot=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'Effects-Dashboard-1920.png'),Buffer.from(shot.data,'base64'));
    await cdp('Emulation.clearDeviceMetricsOverride');
    await nav('Tabletop');
  }
  await setEffects('off');
  assert.deepEqual(await motionOf(),{shown:false,anim:'none'},'Effects off must stop the effects');
  assert.equal(await evaluate('document.getAnimations().length'),0,'Effects off must leave no animation or transition on any element');
  await sceneShots('off');
  // Release evidence: every view at 2560x1440 and 1100x800, at Full and Off (<View>-<width>-<level>.png).
  if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
    await mkdir(process.env.RAVENLOFT_LAYOUT_PREVIEWS,{recursive:true});
    for(const level of ['off','full']){
      await setEffects(level);
      await evaluate('delete document.documentElement.dataset.idle');
      for(const [width,height] of [[2560,1440],[1100,800]]){
        await cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
        for(const view of groupedViews){
          await openView(view);
          await evaluate('window.scrollTo(0,0);new Promise(r=>setTimeout(r,'+(level==='full'?900:250)+'))');
          assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),true,view+' overflows at '+width+'px ('+level+')');
          const {data}=await cdp('Page.captureScreenshot',{format:'png'});
          await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,view+'-'+width+'-'+level+'.png'),Buffer.from(data,'base64'));
        }
      }
      await cdp('Emulation.clearDeviceMetricsOverride');
    }
    await setEffects('off');
    await restoreIdle();
  }
  assert.equal(await evaluate('document.getAnimations().length'),0,'Effects off must stay still across every tab');
  await openView('Tabletop');
  await cdp('Emulation.setEmulatedMedia',{features:[]});
  console.log('Effects pass (default full under reduced motion; subtle no ambient and no sliding under reduced motion; off stops all)');
  // D&D Beyond sheet probe against a synthetic sheet in a real Chromium DOM.
  await evaluate(`(()=>{const host=document.createElement('div');host.id='smoke-ddb';
    host.innerHTML='<div id="character-tools-target"><div class="sheet-body"></div><div class="tabs"></div></div>';document.body.appendChild(host);
    const body=host.querySelector('.sheet-body'),tabs=host.querySelector('.tabs');
    const prefix=${JSON.stringify(sheetPrefix)};
    const texts={'ACTIONS':'Actions ALL ATTACK Training Blade','SPELLS':'Spells CANTRIP Ember','INVENTORY':'Inventory Traveler pack','FEATURES & TRAITS':'Features & Traits Rally'};
    window.__smokeOtherClicks=0;
    const other=document.createElement('button');other.textContent='Short Rest';other.onclick=()=>window.__smokeOtherClicks++;host.querySelector('#character-tools-target').appendChild(other);
    for(const label of Object.keys(texts)){const t=document.createElement('div');t.setAttribute('role','radio');t.textContent=label.toLowerCase();
      t.setAttribute('aria-checked',label==='ACTIONS'?'true':'false');
      t.onclick=()=>{tabs.querySelectorAll('[role=radio]').forEach(x=>x.setAttribute('aria-checked','false'));t.setAttribute('aria-checked','true');body.textContent=prefix+' '+texts[label];};
      tabs.appendChild(t);}
    body.textContent=prefix+' '+texts.ACTIONS;})()`);
  const first=await evaluate(sheetProbeSource());
  assert.deepEqual([first.ready,first.switched,first.section],[true,false,'ACTIONS']);
  assert.ok(parseSheetText(first.text,'https://www.dndbeyond.com/characters/424242'),'probe text must parse as a sheet');
  const switched=await evaluate(sheetProbeSource('SPELLS'));
  assert.deepEqual([switched.switched,switched.section],[true,'SPELLS']);
  const spells=await evaluate(sheetProbeSource());
  assert.equal(spells.section,'SPELLS');assert.match(spells.text,/CANTRIP Ember/);
  assert.equal(await evaluate('window.__smokeOtherClicks'),0,'probe must never click other sheet controls');
  // Slow sheet: the container exists but is empty, then fills in after 2 s.
  await evaluate("document.querySelector('#smoke-ddb .sheet-body').textContent='Loading…'");
  const loading=await evaluate(sheetProbeSource());
  assert.deepEqual([loading.ready,loading.header,loading.abilities,loading.rendered],[true,false,false,true],'empty sheet must not count as readable');
  assert.ok(loading.width>=200,'renderer width reported');
  // Fill from outside after 2 s: the hidden headless window throttles its own page timers.
  const startedWait=Date.now();let filled=loading;
  while(!(filled.header&&filled.abilities)&&Date.now()-startedWait<6000){
    await wait(250);
    if(Date.now()-startedWait>2000)await evaluate(`document.querySelector('#smoke-ddb .sheet-body').textContent=${JSON.stringify(sheetPrefix)}+' Spells CANTRIP Ember'`);
    filled=await evaluate(sheetProbeSource());
    if(Date.now()-startedWait<2000)assert.equal(filled.header,false,'still loading');
  }
  if(!(filled.header&&filled.abilities))console.log('DDB-debug',JSON.stringify({...filled,text:filled.text?.slice(0,240)}));
  assert.equal(filled.header&&filled.abilities,true,'filled sheet must become readable');
  assert.ok(parseSheetText(filled.text,'https://www.dndbeyond.com/characters/424242'));
  await evaluate(`(()=>{const r=document.getElementById('character-tools-target');const g=document.createElement('div');g.className='ct-content-group';
    g.innerHTML='<div class="ct-content-group__header"><div class="ct-content-group__header-content">1st Level</div><div class="ct-content-group__header-extra"><div class="ct-slot-manager"><span class="ct-slot-manager__slot ct-slot-manager__slot--used"></span><span class="ct-slot-manager__slot"></span></div></div></div>'+
      '<div class="ct-spells-spell"><div class="ct-spells-spell__name">Shield</div><div class="ct-spells-spell__activation">1R</div><div class="ct-spells-spell__range">Self</div><div class="ct-spells-spell__damage">AC +5</div><div class="ct-spells-spell__notes">V, S</div><span class="styles_concentrationIcon__X"></span></div>';
    r.appendChild(g);})()`);
  const structured=await evaluate(structuredProbeSource('SPELLS'));
  assert.deepEqual([structured.levels[0].name,structured.levels[0].slots,structured.levels[0].spells[0].name,structured.levels[0].spells[0].time,structured.levels[0].spells[0].concentration],
    ['1st Level',{total:2,used:1},'Shield','1R',true],'structured reader must read rows, slots and concentration');
  // Features tab layout as recorded: modifier class only, CSS-module heading/content, name in the heading's own text.
  await evaluate(`(()=>{const r=document.getElementById('character-tools-target');const f=document.createElement('div');f.className='ct-features';
    f.innerHTML='<div class="ct-content-group"><div class="ct-content-group__header"><div class="ct-content-group__header-content">Class Features</div></div>'+
      '<div class="ct-feature-snippet--class"><div class="styles_heading__yD0Cm">Arcane Recovery<span><span class="styles_metaItem__wEnyV"><p class="styles_reference__4pmEk"><span class="styles_name__mZMFY">PHB</span><span>pg. 115</span></p></span></span></div>'+
      '<div class="styles_content__VHVQW">Once per day after a short rest, recover spell slots.</div><div class="styles_extra__BgeMp"><div class="ct-feature-snippet__choices"><div class="ct-feature-snippet__choice">Choice A</div></div></div></div></div>';
    r.appendChild(f);})()`);
  const feats=await evaluate(structuredProbeSource('FEATURES & TRAITS'));
  assert.deepEqual([feats.features.length,feats.features[0].name,feats.features[0].kind,feats.features[0].group,feats.features[0].text.startsWith('Once per day'),feats.features[0].choices],
    [1,'Arcane Recovery','class','Class Features',true,['Choice A']],'Features tab rows must be read');
  const layout=JSON.stringify(sanitizeLayout((await evaluate(layoutProbeSource()))?.tree));
  assert.ok(layout.includes('"role":"radio"'),'layout must capture structure');
  assert.equal(/Fixture|CANTRIP|Ember|Training|Rally|Ability Scores|Shield|Arcane|Once per day/.test(layout),false,'layout must not contain sheet text');
  await evaluate("document.getElementById('smoke-ddb').remove()");
  // Connection tab panel + watch list/interval IPC (no sign-in attempted).
  await nav('Connection');
  await until(()=>evaluate('Boolean(document.querySelector(".v5-ddb"))'),'D&D Beyond panel missing');
  const ddbFlow=await evaluate(`(async()=>{
    const r=window.ravenloft;const initial=await r.v5DdbStatus();
    let badLink=false;try{await r.v5DdbWatch('https://evil.example/characters/1');}catch{badLink=true;}
    const added=await r.v5DdbWatch('https://www.dndbeyond.com/characters/424242');
    const interval=await r.v5DdbInterval(10);
    let badInterval=false;try{await r.v5DdbInterval(1);}catch{badInterval=true;}
    const removed=await r.v5DdbUnwatch('424242');await r.v5DdbInterval(5);
    return {inactive:!initial.active,badLink,added:added.watched.map(c=>c.id),interval:interval.intervalMinutes,badInterval,removed:removed.watched.length};
  })()`);
  assert.deepEqual(ddbFlow,{inactive:true,badLink:true,added:['424242'],interval:10,badInterval:true,removed:0});
  const ddbOpened=await evaluate('window.ravenloft.v5DdbOpen({x:16,y:16,width:400,height:300}).then(s=>s.active)');
  assert.equal(ddbOpened,true,'D&D Beyond view failed to attach');
  await wait(1500);
  // Linux: the Roll20 view is still open, so the D&D Beyond view adds at least one more sandboxed renderer.
  if(linux)linuxRenderers=await linuxEmbedSandbox('D&D Beyond view',linuxRenderers);
  // F1 (D&D Beyond): once the panel sees the open view, the palette parks it and closing restores it.
  await until(()=>evaluate('[...document.querySelectorAll(".v5-ddb button")].find(b=>b.textContent==="Close and sign out")?.disabled===false'),'D&D Beyond panel did not pick up the open view');
  await ctrlK('');
  await until(async()=>(await paletteOpen())&&(await evaluate('window.ravenloft.v5DdbStatus().then(s=>s.active&&s.parked)')),'Opening the palette did not park the D&D Beyond view');
  await evaluate('document.querySelector(".palette-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until(async()=>!(await paletteOpen())&&(await evaluate('window.ravenloft.v5DdbStatus().then(s=>s.active&&!s.parked)')),'Closing the palette did not restore the D&D Beyond view');
  console.log('Palette-embed pass (D&D Beyond parked while the palette is open, restored on close)');
  await nav('Dashboard');
  await until(()=>evaluate('window.ravenloft.v5DdbStatus().then(s=>s.active&&s.parked)'),'Leaving Connection did not park the D&D Beyond view');
  assert.equal(await evaluate('window.ravenloft.v5DdbHide().then(s=>!s.active&&!s.watched.length)'),true,'D&D Beyond view failed to close');
  await nav('Tabletop');
  console.log('DDB-sync pass (synthetic sheet, panel, lifecycle)');
  if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
    for(const width of [1440,1024]){
      await cdp('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});
      await evaluate('document.querySelector(".v5-roll20-stage").scrollIntoView({block:"start"});new Promise(r=>setTimeout(r,500))');
      const {data}=await cdp('Page.captureScreenshot',{format:'png'});
      await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'TabletopCapture-'+width+'.png'),Buffer.from(data,'base64'));
    }
    await cdp('Emulation.clearDeviceMetricsOverride');
    await evaluate('window.scrollTo(0,0)');
  }
  assert.equal(await evaluate('window.ravenloft.v5Roll20Hide().then(s=>!s.active&&!s.blockedAttempts.length)'),true,'Roll20 sandbox failed to detach');
  await nav('Bard');
  const slim=await evaluate('window.ravenloft.workspace("summary").then(s=>s.partyCount===7 && !s.characters.length && !s.events.length)');
  assert.equal(slim,true);
  const safety=await evaluate(`(async()=>{
    const prior=await window.ravenloft.bardState(${JSON.stringify(past.id)});
    const bot=await window.ravenloft.bardBotState();
    const voiceControls=[...document.querySelectorAll('button')]
      .filter(b=>['Arm transcript receiver','Start the Bard bot (idle)','Request individual Discord consent (optional)'].includes(b.textContent));
    let registrationBlocked=false;
    try{await window.ravenloft.bardBotStartup(true);}catch{registrationBlocked=true;}
    return {
      localReceiverAvailable:prior.receiverAvailable,
      recoveredDisarmed:prior.active.id===${JSON.stringify(active.id)} && !prior.recordingArmed && !prior.recordingWithAudio,
      historyLoaded:prior.selected.id===${JSON.stringify(past.id)} && prior.totalEntries===136,
      botUnconfigured:!bot.configured && !bot.botRunning,
      voiceActionsDisabled:voiceControls.length===3 && voiceControls.every(b=>b.disabled),
      registrationBlocked
    };
  })()`);
  assert.deepEqual(safety,{localReceiverAvailable:true,recoveredDisarmed:true,historyLoaded:true,botUnconfigured:true,voiceActionsDisabled:true,registrationBlocked:true});
  assert.equal(await evaluate('Boolean(document.querySelector(".v5-session-library"))'),true,'V5 Session Library missing');
  assert.equal(await evaluate('Boolean(document.querySelector("[aria-label=\\"The Bard bot setup\\"]"))'),true,'Bard setup form missing from Bard');
  assert.equal(await evaluate('document.querySelector("main").innerText.includes("The Bard remains with V4")'),false,'stale V4 placeholder still shown');
  assert.equal(await evaluate('Boolean(document.querySelector(".v5-preview-notice"))'),true,'V5 isolation notice missing');
  const appInfo=await evaluate(`window.ravenloft.bardState(${JSON.stringify(past.id)}).then(s=>({archived:s.archivedSessions.length,playerReviewed:s.playerRecap.reviewed>0,preview:s.v5Preview}))`);
  assert.deepEqual(appInfo,{archived:0,playerReviewed:true,preview:true});
  const arch=await evaluate(`window.ravenloft.bardSessionArchive(${JSON.stringify(past.id)}).then(s=>s.archived)`);
  assert.equal(arch,1,'V5 archive IPC failed');
  assert.equal(await evaluate(`window.ravenloft.bardState(${JSON.stringify(past.id)}).then(s=>s.archivedSessions.some(x=>x.id===${JSON.stringify(past.id)})&&!s.sessions.some(x=>x.id===${JSON.stringify(past.id)}))`),true);
  assert.equal(await evaluate(`window.ravenloft.bardSessionRestore(${JSON.stringify(past.id)}).then(s=>s.archived)`),0);
  await evaluate(`(()=>{const el=document.querySelector('.bard-journal select');el.value=${JSON.stringify(past.id)};el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await until(()=>evaluate('Boolean(document.querySelector(".v5-recap-panel"))'),'V5 player recap screen missing');
  if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
    await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:1100,deviceScaleFactor:1,mobile:false});
    await evaluate('document.querySelector(".v5-recap-panel").scrollIntoView({block:"start"});new Promise(r=>setTimeout(r,500))');
    const {data}=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'PlayerRecap-1440.png'),Buffer.from(data,'base64'));
    if(process.env.RAVENLOFT_WIDE_PREVIEWS){
      await cdp('Emulation.setDeviceMetricsOverride',{width:2560,height:1400,deviceScaleFactor:1,mobile:false});
      await evaluate('window.scrollTo(0,0);new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
      assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),true,'Bard recap overflows at 2560px');
      const wide=await cdp('Page.captureScreenshot',{format:'png'});
      await writeFile(path.join(process.env.RAVENLOFT_WIDE_PREVIEWS,'BardRecap-2560.png'),Buffer.from(wide.data,'base64'));
    }
    await cdp('Emulation.clearDeviceMetricsOverride');
  }
  // Whole-session mode is the default: GM notes are held back for approval, nothing auto-approved.
  await until(()=>evaluate('Boolean(document.querySelector(".v5-recap-plan .v5-plan-summary b"))&&document.querySelector(".v5-recap-plan").innerText.includes("held back")'),'Whole-session recap plan missing');
  const planView=await evaluate(`(async()=>{const p=await window.ravenloft.bardRecapPlan(${JSON.stringify(past.id)});return {included:p.included,held:p.held.length,gmNote:p.held.every(h=>h.reasons.includes('gm-note')),ticked:[...document.querySelectorAll('.v5-held-list input')].filter(i=>i.checked).length};})()`);
  assert.deepEqual(planView,{included:0,held:136,gmNote:true,ticked:0},'GM notes must be held and unticked by default');
  let unconfirmedSession=false;try{await evaluate(`window.ravenloft.bardGenerateSessionRecap(${JSON.stringify(past.id)},90,[],'x',false)`);}catch{unconfirmedSession=true;}
  assert.equal(unconfirmedSession,true,'whole-session generation requires GM confirmation');
  assert.equal(await evaluate('Boolean(document.querySelector(".v5-revise textarea"))'),true,'change-request box missing');
  await evaluate('[...document.querySelectorAll(".v5-mode-switch button")].find(b=>b.textContent.startsWith("Hand-picked")).click()');
  await until(()=>evaluate('Boolean(document.querySelector(".v5-facts-picker"))'),'Hand-picked mode missing');
  await evaluate('document.querySelector(".v5-facts-picker").open=true');
  await until(()=>evaluate('document.querySelectorAll(".v5-evidence-page .v5-fact-row").length===60'),'V5 full-history first evidence page missing');
  assert.equal(await evaluate('document.querySelector(".v5-evidence-page-status").textContent.includes("1–60")'),true);
  await click('Older entries');
  await until(()=>evaluate('document.querySelector(".v5-evidence-page-status").textContent.includes("61–120")'),'V5 older evidence page missing');
  await click('Older entries');
  await until(()=>evaluate('document.querySelector(".v5-evidence-page-status").textContent.includes("121–136")'),'V5 oldest evidence page missing');
  await fill('input[aria-label="Find player-safe evidence"]','Synthetic journal evidence');
  await click('Find evidence');
  await until(()=>evaluate('document.querySelectorAll(".v5-evidence-page .v5-fact-row").length===1'),'V5 full-session evidence search failed');
  await evaluate('document.querySelector(".v5-evidence-page input[type=checkbox]").click()');
  await until(()=>evaluate('document.querySelector(".v5-facts-picker summary").textContent.includes("(1 selected)")'),'V5 selected facts did not persist');
  assert.equal(await evaluate('document.querySelector(".v5-review-gate input").checked'),false,'Selecting facts must not authorize release');
  await click('Clear all selections');
  await until(()=>evaluate('document.querySelector(".v5-facts-picker summary").textContent.includes("(0 selected)")'),'V5 selection clear failed');
  assert.equal(await evaluate('[...document.querySelectorAll("button")].some(b=>b.textContent==="Open reading room"&&!b.disabled)'),true);
  await setEffects('full');
  await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent==="Open reading room").focus()');
  await click('Open reading room');
  await until(()=>evaluate('Boolean(document.querySelector(".v5-reading-room"))'),'V5 reading room missing');
  assert.equal(await evaluate('document.querySelector(".v5-reading-body")?.textContent.includes("night winds")'),true);
  // Reader accessibility: focus enters the reader, Escape exits and returns focus.
  await until(()=>evaluate('document.activeElement?.classList.contains("v5-reading-body")'),'Reader did not take focus');
  assert.equal(await ctrlK(''),true,'Ctrl+K is still swallowed over the reader');
  await evaluate('new Promise(r=>setTimeout(r,250))');
  assert.equal(await paletteOpen(),false,'palette must not open over the player reader');
  assert.equal(await evaluate('document.querySelector(".v5-reading-room").getAttribute("aria-modal")'),'true');
  // The reader is a quiet room even at Full: no atmosphere layer and no tab scene around it.
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.v5-atmosphere')].map(a=>getComputedStyle(a).display)`),['none','none'],'reader must hide the atmosphere at Full');
  // The page entrance (restarted by switching to Full) is a one-shot; once it settles nothing may contain the fixed reader.
  await until(()=>evaluate('getComputedStyle(document.querySelector(".v5-content")).transform==="none"'),'page entrance did not settle');
  const room=await evaluate(`(()=>{const r=document.querySelector('.v5-reading-room').getBoundingClientRect();const corner=document.elementFromPoint(12,12);
    return {left:Math.round(r.left),top:Math.round(r.top),fills:Math.round(r.width)===window.innerWidth&&Math.round(r.height)===window.innerHeight,corner:Boolean(corner?.closest('.v5-reading-room'))};})()`);
  assert.deepEqual(room,{left:0,top:0,fills:true,corner:true},'reader must cover the whole window at Full, sidebar included');
  // Behind the opaque reader nothing animates (brand candle, active-tab flame), even when not idle.
  const readerIdle=await evaluate('document.documentElement.hasAttribute("data-idle")');
  await evaluate('delete document.documentElement.dataset.idle;new Promise(r=>setTimeout(r,120))');
  const behindReader=await evaluate(`(()=>{const room=document.querySelector('.v5-reading-room');const all=document.getAnimations();
    const behind=all.filter(a=>{const t=a.effect?.target;return t&&(t.closest('aside')||t.closest('main'))&&!room.contains(t)&&(a.effect.pseudoElement||!t.contains(room));});
    return {candle:behind.some(a=>a.animationName==='v5Candle'),running:behind.filter(a=>a.playState==='running').map(a=>a.animationName+(a.effect.pseudoElement||''))};})()`);
  if(readerIdle)await evaluate('document.documentElement.dataset.idle="1"');
  assert.equal(behindReader.candle,true,'brand candle should exist (paused) behind the reader at Full');
  assert.deepEqual(behindReader.running,[],'animations behind the reader must be paused');
  assert.deepEqual(await evaluate(`['::before','::after'].map(p=>getComputedStyle(document.querySelector('main'),p).display).concat(getComputedStyle(document.querySelector('main')).backgroundImage)`),['none','none','none'],'reader must hide the tab scene');
  if(process.env.RAVENLOFT_LAYOUT_PREVIEWS){
    await cdp('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await evaluate('new Promise(r=>setTimeout(r,600))');
    const {data}=await cdp('Page.captureScreenshot',{format:'png'});
    await writeFile(path.join(process.env.RAVENLOFT_LAYOUT_PREVIEWS,'ReadingRoom-1440.png'),Buffer.from(data,'base64'));
    await cdp('Emulation.clearDeviceMetricsOverride');
  }
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
  await until(()=>evaluate('!document.querySelector(".v5-reading-room")'),'Escape did not close the reader');
  assert.equal(await evaluate('document.activeElement?.textContent==="Open reading room"'),true,'Focus did not return to the opener');
  await setEffects('off');
  // A GM secret term in the approved script blocks reader and export server-side.
  await evaluate('window.ravenloft.bardSetSpoilerTerms("night winds")');
  const spoilerGate=await evaluate(`(async()=>{
    const a=await window.ravenloft.bardAuditPlayer(${JSON.stringify(past.id)},'The party heard the night winds gather.');
    let exportBlocked=false;try{await window.ravenloft.bardExportPlayer(${JSON.stringify(past.id)});}catch(e){exportBlocked=/spoiler/i.test(String(e));}
    let approveBlocked=false;try{await window.ravenloft.bardApprovePlayer(${JSON.stringify(past.id)},'The party heard the night winds gather.',true);}catch(e){approveBlocked=/spoiler/i.test(String(e));}
    let unconfirmedBlocked=false;try{await window.ravenloft.bardGeneratePlayer(${JSON.stringify(past.id)},90,[],'The party rested.',false);}catch(e){unconfirmedBlocked=/Confirm/.test(String(e));}
    await window.ravenloft.bardSetSpoilerTerms('');
    return {hits:a.spoilerHits,exportBlocked,approveBlocked,unconfirmedBlocked};
  })()`);
  assert.deepEqual(spoilerGate,{hits:['night winds'],exportBlocked:true,approveBlocked:true,unconfirmedBlocked:true});
  // Archived knowledge fails closed across every renderer IPC route.
  const archivedClosed=await evaluate(`(async()=>{
    const id=${JSON.stringify(past.id)},entry=${JSON.stringify(approvedEvidence.id)};
    await window.ravenloft.bardSessionArchive(id);
    const calls=[
      ()=>window.ravenloft.bardSearch(id,'Synthetic'),()=>window.ravenloft.bardEvidencePage(id,'',0),
      ()=>window.ravenloft.bardReadClip(id,entry),()=>window.ravenloft.bardAuditPlayer(id,'x'),
      ()=>window.ravenloft.bardApprovePlayer(id,'x',true),()=>window.ravenloft.bardExportPlayer(id),
      ()=>window.ravenloft.bardGeneratePlayer(id,90,[entry],'x',true),()=>window.ravenloft.bardEditEntry(id,entry,'x'),
      ()=>window.ravenloft.bardDeleteEntry(id,entry),()=>window.ravenloft.bardReview(id,'x')
    ];
    let refused=0;for(const call of calls){try{await call();}catch{refused++;}}
    const state=await window.ravenloft.bardState(id);
    const dash=JSON.stringify(await window.ravenloft.dashboard());
    const leaked=state.selected?.id===id||JSON.stringify(state.entries).includes('Older synthetic event')||dash.includes('Synthetic past session');
    await window.ravenloft.bardSessionRestore(id);
    return {refused,total:calls.length,leaked};
  })()`);
  assert.deepEqual(archivedClosed,{refused:10,total:10,leaked:false},'Archived session knowledge leaked through IPC');
  await evaluate(`(()=>{const el=document.querySelector('.bard-journal select');el.value=${JSON.stringify(active.id)};el.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  await until(()=>evaluate('Boolean(document.querySelector(".bard-entries"))'),'Did not restore active fixture journal');

  await evaluate('window.scrollTo(0,0)');
  const journalText=()=>evaluate('[...document.querySelectorAll(".bard-entries .event>p")].map(p=>p.textContent)');
  assert.deepEqual(await journalText(),['Synthetic clip transcript','Older GM note']);
  const firstEntryVisible='(()=>{const rect=document.querySelector(".bard-entries .event").getBoundingClientRect();return rect.height>0;})()';
  console.log('Bard-geometry',await evaluate('JSON.stringify({y:document.querySelector(".bard-entries .event").getBoundingClientRect().top,bottom:document.querySelector(".bard-entries .event").getBoundingClientRect().bottom,screen:innerHeight,scrollY,search:document.querySelector(".bard-journal .buttons").getBoundingClientRect().height})'));
  assert.equal(await evaluate(firstEntryVisible),true,'Newest Bard entry requires scrolling at desktop width');
  await cdp('Emulation.setDeviceMetricsOverride',{width:740,height:850,deviceScaleFactor:1,mobile:false});
  assert.equal(await evaluate(firstEntryVisible),true,'Newest Bard entry requires scrolling at 740px');
  await cdp('Emulation.clearDeviceMetricsOverride');
  await click('Play clip');
  await until(()=>evaluate('document.querySelector(".bard-clip")?.currentTime>0'),'Packaged Bard clip did not start playing');
  assert.equal(await evaluate('window.smokePlayer=document.querySelector(".bard-clip"); window.smokePlayer.duration'),1);
  await click('Close clip');
  assert.equal(await evaluate('!document.querySelector(".bard-clip") && window.smokePlayer.paused'),true);
  // V2: live screen + IPC tests against an isolated, uncredentialed profile.
  assert.equal(await evaluate('Boolean(document.querySelector(".bard-event-review"))'),true,'V2 event desk not packaged');
  assert.equal(await evaluate(`Boolean(document.querySelector('input[aria-label="Search all journal entries"]'))`),true,'V2 search not packaged');
  assert.equal(await evaluate(`Boolean(document.querySelector('input[aria-label="New campaign vocabulary name"]'))`),true,'V2 vocabulary controls not packaged');
  await evaluate(`window.ravenloft.bardNote(${JSON.stringify(active.id)},"We decided to investigate the fictional archive.")`);
  await until(()=>evaluate('document.querySelector(".bard-event-review")?.innerText.includes("Possible decision")'), 'V2 GM evidence suggestion missing');
  await click('Confirm');
  await until(()=>evaluate(`window.ravenloft.bardState().then(s=>s.eventCandidates.some(c=>c.kind==="decision"&&c.status==="confirmed"))`),'GM event review not persisted');
  await fill('input[aria-label="Search all journal entries"]','fictional archive');
  await click('Search');
  await until(()=>evaluate('document.querySelectorAll(".bard-entries .event").length===1'),'V2 journal search failed');
  await click('Clear search');
  await fill('input[aria-label="New campaign vocabulary name"]','Orrin the Lanternwright');
  await click('Add spelling');
  await until(()=>evaluate('window.ravenloft.bardAsrNames().then(n=>n.includes("Orrin the Lanternwright"))'),'V2 campaign vocabulary save failed');
  assert.equal(await evaluate('window.ravenloft.bardSpeakerMap("444444444444444444","Elric").then(s=>s["444444444444444444"])'),'Elric');
  assert.equal(await evaluate('window.ravenloft.bardSpeakerRemove("444444444444444444").then(s=>!s["444444444444444444"])'),true);
  await evaluate(`window.ravenloft.bardNote(${JSON.stringify(active.id)},"Fresh synthetic note")`);
  await until(async()=>(await journalText())[0]==='Fresh synthetic note','New note did not appear at the top on refresh');
  assert.equal(await evaluate('document.querySelector(".bard-entries").scrollTop'),0);
  await nav('Prep');
  // Command palette (Ctrl+K): opens from inside a field without touching it, navigates, and closes with focus restored.
  await fill('.prep-overview textarea','abc');
  await evaluate('document.querySelector(".prep-overview textarea").focus()');
  assert.equal(await ctrlK('.prep-overview textarea'),true,'Ctrl+K must preventDefault');
  await until(paletteOpen,'Ctrl+K did not open the palette');
  assert.equal(await evaluate('document.querySelector(".prep-overview textarea").value'),'abc','Ctrl+K must not modify the field');
  assert.equal(await evaluate('document.activeElement===document.querySelector(".palette-input")'),true,'palette input takes focus');
  await fill('.palette-input','bard');
  await until(()=>evaluate('document.querySelector(".palette-option.active")?.textContent==="Go to Bard"'),'palette did not rank Go to Bard first');
  await evaluate('document.querySelector(".palette-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}))');
  await until(async()=>(await evaluate('document.querySelector("h1")?.textContent==="Bard"'))&&!(await paletteOpen()),'palette Enter did not open Bard and close');
  // Palette navigation moves keyboard focus to the new view's heading.
  await until(()=>evaluate('document.activeElement===document.querySelector("h1")'),'palette navigation did not focus the heading');
  assert.equal(await evaluate('document.activeElement.tagName+":"+document.activeElement.textContent'),'H1:Bard','focus must land on the Bard H1');
  await nav('Prep');
  await evaluate('document.querySelector(".prep-overview textarea").focus()');
  await ctrlK('.prep-overview textarea');
  await until(paletteOpen,'second Ctrl+K did not open the palette');
  await evaluate('document.querySelector(".palette-input").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
  await until(async()=>!(await paletteOpen()),'Escape did not close the palette');
  assert.equal(await evaluate('document.activeElement!==document.body&&document.activeElement===document.querySelector(".prep-overview textarea")'),true,'focus did not return after Escape');
  // A real click on the list padding (not an option) must not strand the keyboard; a real Escape still closes.
  await ctrlK('.prep-overview textarea');
  await until(paletteOpen,'third Ctrl+K did not open the palette');
  await evaluate('new Promise(r=>setTimeout(r,300))');
  const pad=await evaluate('(()=>{const r=document.querySelector(".palette-list").getBoundingClientRect();return {x:Math.round(r.left+2),y:Math.round(r.top+2)};})()');
  assert.equal(await evaluate(`document.elementFromPoint(${pad.x},${pad.y})?.classList.contains('palette-list')`),true,'click point is the list padding');
  for(const type of ['mousePressed','mouseReleased'])await cdp('Input.dispatchMouseEvent',{type,x:pad.x,y:pad.y,button:'left',clickCount:1});
  assert.equal(await paletteOpen(),true,'clicking the list padding closed the palette');
  assert.equal(await evaluate('document.activeElement===document.querySelector(".palette-input")'),true,'clicking the list padding took focus from the input');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27,nativeVirtualKeyCode:27});
  await until(async()=>!(await paletteOpen()),'Escape after clicking the list padding did not close the palette');
  console.log('Palette-focus pass (click on list padding keeps focus; real Escape closes)');
  console.log('Palette pass (Ctrl+K from a field leaves it untouched, "bard"+Enter opens Bard, Escape restores focus)');
  await fill('.prep-overview input','Lanterns over Greymoor');
  await fill('.prep-overview textarea','Establish why the road fell quiet. Let the party choose which clue to follow.');
  await click('Add scene');
  await fill('.prep-editor input:not([type=checkbox])','At the crossroads');
  await click('Add scene');
  await fill('.prep-editor input:not([type=checkbox])','The castle gates');
  await fill('.prep-editor textarea','The party recognizes the seal on the letter.');
  await click('Move earlier');
  await click('Current scene');
  await evaluate('document.querySelector(".prep-check input").click()');
  await fill('.prep-editor input[placeholder="NPC, creature or location"]','Vorlath');
  await until(()=>evaluate('[...document.querySelectorAll(".prep-references button")].some(b=>b.textContent.startsWith("Link Count Vorlath"))'),'Codex search did not return Vorlath');
  await evaluate('[...document.querySelectorAll(".prep-references button")].find(b=>b.textContent.startsWith("Link Count Vorlath")).click()');
  await click('Save plan');
  await until(()=>evaluate('document.querySelector(".prep-overview [role=status]")?.textContent==="Saved on this PC"'),'Session plan did not save');
  await click('Count Vorlath');
  await until(()=>evaluate('document.querySelector(".codex-detail h2")?.textContent==="Count Vorlath"'),'Prep reference did not open its Codex entry');
  await nav('Prep');
  assert.equal(await evaluate('document.querySelector(".prep-editor textarea").value'),'The party recognizes the seal on the letter.');
  await cdp('Emulation.setDeviceMetricsOverride',{width:740,height:850,deviceScaleFactor:1,mobile:false});
  assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth+1'),true,'Prep layout horizontally overflows at 740px');
  await cdp('Emulation.clearDeviceMetricsOverride');
  // V5 now owns live capture: arming still requires the group's consent, and closing the window disarms (checked below).
  assert.equal(await evaluate(`window.ravenloft.bardArm(${JSON.stringify(active.id)},true,false).then(()=>false).catch(()=>true)`),true,'Arming without consent must be refused');
  assert.equal(await evaluate(`window.ravenloft.bardArm(${JSON.stringify(active.id)},true,true)`),true,'GM can arm capture with consent');
  assert.equal(await evaluate('window.ravenloft.bardState().then(s=>s.recordingArmed&&s.receiverAvailable)'),true);
  socket.send(JSON.stringify({id:++nextId,method:'Page.close'}));
  await until(async()=>!(await renderer()),'Closing the window did not return to background');
  socket.close();
  assert.equal(child.exitCode,null,'Closing the GM window must leave the host running');
  await reopen();
  await until(()=>evaluate('Boolean(window.ravenloft?.bardState)'),'Preload did not reconnect');
  assert.equal(await evaluate('window.ravenloft.bardState().then(state=>state.recordingArmed)'),false);
  const restoredPlan=await evaluate('window.ravenloft.prepRead()');
  assert.equal(restoredPlan.plan.title,'Lanterns over Greymoor');
  assert.deepEqual(restoredPlan.plan.scenes.map(scene=>scene.title),['The castle gates','At the crossroads']);
  assert.equal(restoredPlan.plan.currentScene,restoredPlan.plan.scenes[0].id);
  assert.equal(restoredPlan.plan.scenes[0].done,true);
  assert.equal(restoredPlan.plan.scenes[0].references.length,1);
  assert.equal(exceptions.length,0);
  console.log(JSON.stringify({tabs:views.length,partyCards:7,...safety,plannerRestored:true,compactLayout:true,artLoaded:true,closeReopenDisarmed:true,rendererErrors:exceptions.length,
    idleHostWorkingSetMiB:Math.round(afterIdle.WorkingSet64/(1024*1024)),
    idleHostCpuSeconds:+(afterIdle.CPU-beforeIdle.CPU).toFixed(3),...(linuxSandbox?{linuxSandboxedRenderers:linuxSandbox.renderers.length}:{})}));
  socket.send(JSON.stringify({id:++nextId,method:'Browser.close'}));
  await Promise.race([exited,wait(3000).then(()=>{throw Error('Packaged app did not close normally');})]);
}catch(error){
  if(linux){
    for(const [label,file] of [['App output',path.join(root,'app-output.log')],['Startup log',startupLog(launchOptions.env)]]){
      const text=await readFile(file,'utf8').catch(()=>'(missing)');
      console.error('---- '+label+' (last 80 lines) ----\n'+text.split('\n').slice(-80).join('\n'));
    }
  }
  throw error;
}finally{
  socket?.close();
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  await exited.catch(()=>{});
  await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
