import {BrowserWindow,WebContentsView,session as electronSession,type WebContents} from 'electron';
import {SerialLifecycle} from './roll20-lifecycle.ts';
import {forwardPaletteShortcut} from './embed-shortcut.ts';
import {nextEmbedLoad,DDB_LOAD_LABEL,type EmbedLoadEvent} from './embed-load-state.ts';
import {embedPartition,allPartitions,isSavedPartition,TemporaryEmbedPartition} from './signin-policy.ts';
import {keepSigninCookies,type SigninHooks} from './roll20-preview.ts';
import {safeRoll20ViewportBounds,describeBlockedHost,type BlockedAttempt,type BlockedVia} from './roll20-security.ts';
import {hardenEmbedSession,guardEmbedContents} from './embed-guard.ts';
import {approvedDdbNavigation,approvedDdbLaunchUrl,ddbCharacterId,ddbSheetUrl,sheetProbeSource,SHEET_SECTIONS,
  validRefreshMinutes,readDiagnosis,layoutProbeSource,sanitizeLayout,structuredProbeSource,sanitizeStructured,spellOpenProbeSource,spellPaneProbeSource,sanitizeSpellPane,spellsNeedingDescriptions,
  spellPaneLayoutProbeSource,type SpellDescription,type WatchedCharacter} from './dndbeyond-security.ts';
import {cleanRowName,spellKey} from '../capture/sheet-names.ts';
import type {EmbedSandboxGuard} from './platform-security.ts';
import {refuseUnsandboxedOpen,enforceRendererSandbox} from './embed-sandbox-check.ts';

const WORLD=1021;
/** Per character, per refresh: at most this long opening spell panels. */
const SPELL_TIME_BUDGET=60_000;
/** A spell panel that did not validate is retried after a day. */
const SPELL_RETRY_AFTER=24*60*60*1000;
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

export interface DdbSettings{
  watched():WatchedCharacter[];
  saveWatched(list:WatchedCharacter[]):void;
  interval():number;
  saveInterval(minutes:number):void;
  /** Store one section of sheet text; returns the parsed character name or null if it did not parse. */
  ingest(url:string,text:string,section:string):string|null;
  /** Persist a structure-only layout recording; returns where it was saved. */
  saveLayout(id:string,layout:unknown):string;
  /** Attach the row-level structured reading of one section to the stored character. */
  ingestStructured(characterId:string,section:string,data:Record<string,unknown>):void;
  /** Spell descriptions already stored for this character, keyed by spellKey. */
  spellDescriptions(characterId:string):Record<string,{at?:number}>;
  /** Merge spell descriptions read from the sheet's spell panel. */
  ingestSpellDescriptions(characterId:string,entries:SpellDescription[]):void;
}
interface CharacterStatus{lastAttempt:number;lastOk:number;error:string;sections:number;spellNote?:string}

/**
 * V5 embedded D&D Beyond: a visible sandboxed view for sign-in/browsing and a hidden
 * worker view (same in-memory session) that periodically reloads watched sheets and
 * reads them. No preload/IPC/Node; permissions, downloads and devices are denied;
 * navigation is limited to dndbeyond.com and wizards.com. Memory-only partitions
 * are retired on close; saved partitions are available only under the sign-in policy.
 */
export class DdbSync{
  /** sandbox: Linux only (undefined on Windows): refuse to show remote pages without Chromium's renderer sandbox. */
  constructor(private readonly settings:DdbSettings,private readonly signin?:SigninHooks,private readonly sandbox?:EmbedSandboxGuard){}
  /** Linux: each embed renderer (visible or worker) must be sandboxed; otherwise close both views and say why. */
  private checkRenderer(view:WebContentsView){
    enforceRendererSandbox(this.sandbox,this.view===view||this.worker===view,view.webContents,
      ()=>{this.generation++;this.detachAll();},problem=>{this.error=problem;});
  }
  private partition=embedPartition('ddb',false);
  private readonly temporaryPartition=new TemporaryEmbedPartition('ddb');
  private configuredPartitions=new Set<string>();
  private window:BrowserWindow|null=null;
  private view:WebContentsView|null=null;
  private worker:WebContentsView|null=null;
  private parked=false;
  private loading=false;
  /** The visible view's last main-frame load failed (Chromium's error page is showing). */
  private failed=false;
  private error='';
  private location='';
  private attempts:BlockedAttempt[]=[];
  /** Explanation of the latest blocked attempt; stays shown after later successful loads. */
  private blockedMessage='';

  private lifecycle=new SerialLifecycle();
  private generation=0;
  private timer:NodeJS.Timeout|null=null;
  private refreshing=false;
  private lastCycle=0;
  private signedIn:boolean|null=null;
  private progress='';
  private statuses=new Map<string,CharacterStatus>();
  /** characterId|spellKey -> when its spell panel last failed to read (memory only). */
  private spellFailures=new Map<string,number>();

  private configure(){
    if(this.configuredPartitions.has(this.partition))return;
    const s=electronSession.fromPartition(this.partition);
    hardenEmbedSession(s);
    if(isSavedPartition(this.partition)&&this.signin)keepSigninCookies(s,'ddb',()=>this.signin!.expiresAt());
    this.configuredPartitions.add(this.partition);
  }
  /** Apply one load event of the CURRENT visible view (see embed-load-state.ts). */
  private loadEvent(view:WebContentsView,event:EmbedLoadEvent){
    if(this.view!==view)return;
    const next=nextEmbedLoad({loading:this.loading,failed:this.failed,error:this.error},event,DDB_LOAD_LABEL);
    this.loading=next.loading;this.failed=next.failed;this.error=next.error;
  }
  private record(url:string,via:BlockedVia){
    const {host,provider}=describeBlockedHost(url);
    this.attempts=[{host,provider,via,at:Date.now()},...this.attempts.filter(a=>!(a.host===host&&a.via===via))].slice(0,8);
    this.error=this.blockedMessage=provider&&provider!=='Cloudflare verification'
      ?'D&D Beyond asked to open '+provider+' sign-in, which the secure embed never loads. Use your Wizards account email and password.'
      :'Blocked '+host+' ('+via+'): only D&D Beyond and Wizards sign-in pages open here.';
  }
  private guard(contents:WebContents,visible:boolean){
    // The hidden worker never follows pop-ups and never reports blocks (it only reloads sheets).
    guardEmbedContents(contents,{approved:approvedDdbNavigation,sameViewPopups:visible,
      onBlocked:visible?(url,via)=>{if(this.view&&this.view.webContents===contents)this.record(url,via);}:undefined});
  }
  private makeView(visible:boolean){
    this.configure();
    const view=new WebContentsView({webPreferences:{partition:this.partition,sandbox:true,nodeIntegration:false,contextIsolation:true,
      webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,navigateOnDragDrop:false,spellcheck:false,
      // The hidden refresh view must keep running scripts at full speed to finish rendering sheets.
      backgroundThrottling:visible}});
    this.guard(view.webContents,visible);
    view.webContents.on('did-navigate',()=>this.checkRenderer(view));
    if(!visible)view.webContents.setAudioMuted(true);
    return view;
  }

  // ---------- visible sign-in / browsing view (same lifecycle as the Roll20 embed) ----------
  open(window:BrowserWindow,input:unknown,requested?:unknown){
    const launch=approvedDdbLaunchUrl(requested);
    if(!this.view)safeRoll20ViewportBounds(input,window.getContentBounds());
    // Linux: no remote page is created unless Chromium's renderer sandbox is active.
    refuseUnsandboxedOpen(this.sandbox,!!this.view,window,problem=>{this.error=problem;});
    const ticket=this.generation;
    return this.lifecycle.run(()=>ticket===this.generation?this.openNow(window,input,launch,requested!==undefined&&requested!==''):this.status());
  }
  private openNow(window:BrowserWindow,input:unknown,launch:string,explicit:boolean){
    if(window.isDestroyed())throw Error('Gloam Chronicle window closed');
    if(this.window&&this.window!==window)this.detachAll();
    this.window=window;
    if(!this.view){
      this.partition=embedPartition('ddb',!!this.signin?.persistent());
      if(process.platform!=='win32'&&!isSavedPartition(this.partition))this.partition=this.temporaryPartition.current;
      this.signin?.opened();
      const view=this.makeView(true);
      this.view=view;
      const c=view.webContents;
      forwardPaletteShortcut(c,()=>this.window);
      c.on('did-navigate',(_e,url)=>{this.location=url;});
      c.on('did-navigate-in-page',(_e,url,isMain)=>{if(isMain)this.location=url;});
      c.on('did-start-loading',()=>this.loadEvent(view,{type:'start'}));
      c.on('did-stop-loading',()=>this.loadEvent(view,{type:'stop'}));
      c.on('did-fail-load',(_e,code,description,_u,isMain)=>this.loadEvent(view,{type:'fail',code,description,mainFrame:isMain}));
      // Fires for Chromium's error page too (kept); a later good load clears a stale load error.
      c.on('did-finish-load',()=>this.loadEvent(view,{type:'finish',standing:this.blockedMessage}));
      c.on('render-process-gone',(_e,d)=>this.loadEvent(view,{type:'gone',reason:d.reason}));
      window.contentView.addChildView(view);
      this.location=launch;
      void c.loadURL(launch).catch(e=>{if(this.view===view&&!this.failed)this.error='D&D Beyond unavailable: '+String(e).slice(0,120);});
    }else if(explicit){void this.view.webContents.loadURL(launch).catch(()=>{});}
    this.parked=false;
    try{this.view.setBounds(safeRoll20ViewportBounds(input,window.getContentBounds()));this.view.setVisible(true);}
    catch{this.view.setVisible(false);}
    this.ensureTimer();
    return this.status();
  }
  position(window:BrowserWindow,input:unknown){
    if(!this.view||this.parked||this.window!==window||window.isDestroyed())return this.status();
    try{this.view.setBounds(safeRoll20ViewportBounds(input,window.getContentBounds()));this.view.setVisible(true);}
    catch{this.view.setVisible(false);}
    return this.status();
  }
  park(){if(this.view){this.parked=true;try{this.view.setVisible(false);}catch{}}return this.status();}
  private detachAll(){
    if(this.timer){clearInterval(this.timer);this.timer=null;}
    const window=this.window;
    for(const view of [this.view,this.worker]){
      if(!view)continue;
      try{if(window&&!window.isDestroyed())window.contentView.removeChildView(view);}catch{}
      try{if(!view.webContents.isDestroyed())view.webContents.close();}catch{}
    }
    this.view=null;this.worker=null;this.window=null;this.parked=false;this.loading=false;this.failed=false;this.error='';this.blockedMessage='';this.attempts=[];
    this.location='';this.signedIn=null;this.refreshing=false;this.progress='';
  }
  /** Close both views and erase the in-memory D&D Beyond session (sign-out). */
  private retireTemporaryPartition(){
    if(!this.configuredPartitions.has(this.temporaryPartition.current))return;
    const old=this.temporaryPartition.retire();
    this.configuredPartitions.delete(old);
    setImmediate(()=>{
      void Promise.resolve().then(async()=>{
        const gone=electronSession.fromPartition(old);
        await gone.clearStorageData();
        await gone.clearCache();
        await gone.clearAuthCache();
      }).catch(()=>{});
    });
  }
  /** Window closing or app quitting: close the views but KEEP a saved sign-in. */
  release(){
    this.generation++;
    this.detachAll();
    return this.lifecycle.run(async()=>{
      this.detachAll();
      if(process.platform!=='win32'){
        this.retireTemporaryPartition();
        // A wedged Chromium service cannot prevent window close.
        if(isSavedPartition(this.partition))void Promise.resolve().then(()=>electronSession.fromPartition(embedPartition('ddb',true)).cookies.flushStore()).catch(()=>{});
        return this.status();
      }
      try{await electronSession.fromPartition(embedPartition('ddb',true)).cookies.flushStore();}catch{}
      try{const s=electronSession.fromPartition(embedPartition('ddb',false));await s.clearStorageData();await s.clearCache();await s.clearAuthCache();}catch{}
      return this.status();
    });
  }
  /** "Close and sign out": erase every saved and in-memory sign-in for D&D Beyond. */
  hide(){
    this.generation++;
    this.detachAll();
    return this.lifecycle.run(async()=>{
      this.detachAll();
      if(process.platform!=='win32'){
        // Quarantine the saved partition before open() can select it again.
        this.signin?.signedOut();
        this.retireTemporaryPartition();
        return this.status();
      }
      try{for(const name of allPartitions('ddb')){const s=electronSession.fromPartition(name);await s.clearStorageData();await s.clearCache();await s.clearAuthCache();}}catch{}
      this.signin?.signedOut();
      return this.status();
    });
  }

  // ---------- watched characters and refresh ----------
  watchCurrent(){
    const id=ddbCharacterId(this.location);
    if(!id)throw Error('Open a character sheet in the D&D Beyond view first');
    return this.watch(ddbSheetUrl(id));
  }
  watch(link:unknown){
    const id=ddbCharacterId(link);
    if(!id)throw Error('Paste a D&D Beyond character link like https://www.dndbeyond.com/characters/12345');
    const list=this.settings.watched();
    if(!list.some(c=>c.id===id)){
      if(list.length>=12)throw Error('Watch at most 12 characters');
      this.settings.saveWatched([...list,{id,name:''}]);
    }
    void this.refresh(id);
    return this.status();
  }
  unwatch(id:unknown){
    if(typeof id!=='string'||!/^\d{1,12}$/.test(id))throw Error('Invalid character');
    this.settings.saveWatched(this.settings.watched().filter(c=>c.id!==id));
    this.statuses.delete(id);
    return this.status();
  }
  setInterval(minutes:unknown){this.settings.saveInterval(validRefreshMinutes(minutes));return this.status();}
  private ensureTimer(){
    if(this.timer)return;
    this.timer=setInterval(()=>{
      if(this.refreshing||!this.view)return;
      if(Date.now()-this.lastCycle>=this.settings.interval()*60000)void this.refresh();
    },15000);
  }
  private workerView(){
    if(this.worker&&!this.worker.webContents.isDestroyed())return this.worker;
    if(!this.window||this.window.isDestroyed())throw Error('Open the D&D Beyond panel first');
    const worker=this.makeView(false);
    // Desktop-sized but never shown: the sheet lays out exactly as in a normal browser.
    worker.setBounds({x:0,y:0,width:1280,height:1000});
    worker.setVisible(false);
    this.window.contentView.addChildView(worker,0);
    this.worker=worker;
    return worker;
  }
  private async probe(contents:WebContents,section?:string){
    return await contents.executeJavaScriptInIsolatedWorld(WORLD,[{code:sheetProbeSource(section)}]) as
      {ready:boolean;signIn?:boolean;private?:boolean;switched?:boolean;section?:string;text?:string;
       header?:boolean;abilities?:boolean;rendered?:boolean;width?:number;length?:number;tabs?:number};
  }
  /** Reload and read every watched sheet (or one), one at a time. */
  async refresh(onlyId?:string){
    if(this.refreshing||!this.view)return this.status();
    const list=this.settings.watched().filter(c=>!onlyId||c.id===onlyId);
    if(!list.length)return this.status();
    this.refreshing=true;
    if(!onlyId)this.lastCycle=Date.now();
    const generation=this.generation;
    try{
      for(const character of list){
        if(generation!==this.generation)break;
        const status:CharacterStatus={...(this.statuses.get(character.id)||{lastOk:0,sections:0,error:''}),lastAttempt:Date.now(),error:'',sections:0};
        this.statuses.set(character.id,status);
        this.progress='Reading '+(character.name||'character '+character.id)+'…';
        try{
          const worker=this.workerView();
          const url=ddbSheetUrl(character.id);
          await worker.webContents.loadURL(url);
          let state=await this.probe(worker.webContents);
          for(let i=0;i<40&&!state.ready&&!state.signIn&&!state.private;i++){await wait(500);state=await this.probe(worker.webContents);}
          if(!state.ready){
            if(state.signIn){this.signedIn=false;status.error='Sign in to D&D Beyond in the panel above';break;}
            status.error=state.private?'Sheet is private or not shared with your account':'Sheet did not finish loading';
            continue;
          }
          this.signedIn=true;
          // The sheet container appears before D&D Beyond fills it in. Wait (up to 30 s)
          // until the character header and Ability Scores are present, like the V4
          // extension, which kept re-checking until a sheet parsed.
          let full=await this.probe(worker.webContents);
          for(let i=0;i<60&&!(full.ready&&full.header&&full.abilities);i++){await wait(500);full=await this.probe(worker.webContents);}
          let name:string|null=null;
          let previous=full.text||'';
          let last=full;
          let spellNames:string[]=[];
          for(const section of SHEET_SECTIONS){
            let read=await this.probe(worker.webContents,section);
            if(read.switched){
              // Wait (up to 8 s) for the newly selected section's content to replace the old one.
              for(let i=0;i<16;i++){
                await wait(500);read=await this.probe(worker.webContents);
                if(read.section===section&&read.header&&read.abilities&&read.text!==previous)break;
              }
            }
            last=read;
            if(read.text&&read.section===section){
              const parsed=this.settings.ingest(url,read.text,section);
              if(parsed){
                name=parsed;status.sections++;previous=read.text;
                try{
                  const rows=sanitizeStructured(await worker.webContents.executeJavaScriptInIsolatedWorld(WORLD,[{code:structuredProbeSource(section)}]),section);
                  if(rows)this.settings.ingestStructured(character.id,section,rows);
                  if(rows&&section==='SPELLS')spellNames=((rows.levels as any[])||[]).flatMap(l=>(l?.spells||[]).map((x:any)=>cleanRowName(x?.name,x?.meta))).filter(Boolean);
                }catch{/* structured rows are optional; the text capture above still stands */}
              }
            }
          }
          if(name&&spellNames.length&&generation===this.generation){
            try{await this.readSpellDescriptions(worker.webContents,character,spellNames,status,generation);}
            catch{status.spellNote='Spell descriptions could not be read this time';}
          }
          if(name){
            status.lastOk=Date.now();
            if(status.sections<4)status.error='Read '+status.sections+'/4 sections; some tabs did not finish loading';
            this.settings.saveWatched(this.settings.watched().map(c=>c.id===character.id?{...c,name}:c));
          }else status.error='Sheet opened but could not be read: '+readDiagnosis(full.ready?full:last);
        }catch(error){status.error='Refresh failed: '+String(error).replace(/^Error: /,'').slice(0,120);}
      }
    }finally{
      this.refreshing=false;this.progress='';
      // Free memory between cycles; the next cycle reloads anyway.
      if(this.worker&&!this.worker.webContents.isDestroyed())void this.worker.webContents.loadURL('about:blank').catch(()=>{});
    }
    return this.status();
  }
  /**
   * After the four sections are read: return to the Spells tab (one of the four allowed tabs), then for
   * each spell that has no fresh stored description, click ONLY its name label to open D&D Beyond's
   * spell panel and read that panel. Stops early if the panel never matches (D&D Beyond changed).
   */
  private async readSpellDescriptions(contents:WebContents,character:WatchedCharacter,spellNames:string[],status:CharacterStatus,generation:number){
    const now=Date.now();
    // A spell whose panel did not validate is not retried for a day, so it cannot slow every refresh.
    const failedRecently=(name:string)=>now-(this.spellFailures.get(character.id+'|'+spellKey(name))??0)<SPELL_RETRY_AFTER;
    const wanted=spellsNeedingDescriptions(spellNames,this.settings.spellDescriptions(character.id)).filter(name=>!failedRecently(name));
    status.spellNote='';
    if(!wanted.length)return;
    let tab=await this.probe(contents,'SPELLS');
    if(tab.switched)for(let i=0;i<16;i++){await wait(500);tab=await this.probe(contents);if(tab.section==='SPELLS')break;}
    if(tab.section!=='SPELLS'){status.spellNote='Spell descriptions skipped: the Spells tab did not open';return;}
    await wait(600);
    let found=0,misses=0,tried=0;
    const deadline=Date.now()+SPELL_TIME_BUDGET;
    for(const [n,spell] of wanted.entries()){
      if(generation!==this.generation||!this.view||Date.now()>deadline)break;
      this.progress='Reading spell descriptions for '+(character.name||'character '+character.id)+' ('+(n+1)+'/'+wanted.length+')…';
      const opened=await contents.executeJavaScriptInIsolatedWorld(WORLD,[{code:spellOpenProbeSource(spell)}]) as {clicked?:boolean;reason?:string}|null;
      tried++;
      if(!opened?.clicked){
        if(opened?.reason==='unsafe')break;
        this.spellFailures.set(character.id+'|'+spellKey(spell),Date.now());continue;
      }
      let read:SpellDescription|null=null;
      for(let i=0;i<10&&!read;i++){
        await wait(i?300:400);
        read=sanitizeSpellPane(await contents.executeJavaScriptInIsolatedWorld(WORLD,[{code:spellPaneProbeSource()}]),spell);
      }
      if(read){
        // Saved as it is read, so a stopped refresh keeps what it already has.
        this.settings.ingestSpellDescriptions(character.id,[read]);found++;misses=0;
      }else{
        this.spellFailures.set(character.id+'|'+spellKey(spell),Date.now());
        if(++misses>=(found?4:3))break;// the panel is not where the reader expects it
      }
    }
    if(found<wanted.length)status.spellNote=found
      ?'Read '+found+' of '+wanted.length+' new spell descriptions'+(tried<wanted.length?'; the rest continue next refresh':'; unread ones are retried tomorrow')
      :'Spell descriptions could not be read; press Record layout on this character and send the file';
  }
  /** Record the STRUCTURE (never text) of one watched sheet and its four sections. */
  async recordLayout(id:unknown){
    if(typeof id!=='string'||!/^\d{1,12}$/.test(id)||!this.settings.watched().some(c=>c.id===id))throw Error('Watch this character first');
    if(!this.view)throw Error('Open D&D Beyond and sign in first');
    if(this.refreshing)throw Error('A refresh is running; try again in a moment');
    this.refreshing=true;this.progress='Recording sheet layout…';
    try{
      const worker=this.workerView();
      await worker.webContents.loadURL(ddbSheetUrl(id));
      let state=await this.probe(worker.webContents);
      for(let i=0;i<60&&!(state.ready&&state.header&&state.abilities);i++){await wait(500);state=await this.probe(worker.webContents);}
      if(!state.ready)throw Error(state.signIn?'Sign in to D&D Beyond first':'The sheet did not load');
      const sections:Record<string,unknown>={};
      for(const section of SHEET_SECTIONS){
        let read=await this.probe(worker.webContents,section);
        if(read.switched){for(let i=0;i<16;i++){await wait(500);read=await this.probe(worker.webContents);if(read.section===section)break;}}
        await wait(800);
        const raw=await worker.webContents.executeJavaScriptInIsolatedWorld(WORLD,[{code:layoutProbeSource()}]) as {tree?:unknown;width?:number;truncated?:boolean}|null;
        sections[section]={width:raw?.width??0,truncated:!!raw?.truncated,tree:sanitizeLayout(raw?.tree)};
      }
      // Also the spell side panel, opened by clicking the first spell's NAME (the same click a refresh makes).
      try{
        let tab=await this.probe(worker.webContents,'SPELLS');
        if(tab.switched)for(let i=0;i<16;i++){await wait(500);tab=await this.probe(worker.webContents);if(tab.section==='SPELLS')break;}
        const rows=sanitizeStructured(await worker.webContents.executeJavaScriptInIsolatedWorld(WORLD,[{code:structuredProbeSource('SPELLS')}]),'SPELLS') as any;
        const first=rows?.levels?.flatMap((l:any)=>l.spells||[])[0];
        const opened=first&&await worker.webContents.executeJavaScriptInIsolatedWorld(WORLD,[{code:spellOpenProbeSource(cleanRowName(first.name,first.meta))}]) as {clicked?:boolean}|null;
        if(opened?.clicked){
          await wait(1500);
          const raw=await worker.webContents.executeJavaScriptInIsolatedWorld(WORLD,[{code:spellPaneLayoutProbeSource()}]) as {tree?:unknown;width?:number;truncated?:boolean}|null;
          sections['SPELL PANEL']={width:raw?.width??0,truncated:!!raw?.truncated,tree:sanitizeLayout(raw?.tree)};
        }else sections['SPELL PANEL']={missing:true};
      }catch{sections['SPELL PANEL']={missing:true};}
      return {savedTo:this.settings.saveLayout(id,{recordedAt:new Date().toISOString(),characterId:id,sections})};
    }finally{
      this.refreshing=false;this.progress='';
      if(this.worker&&!this.worker.webContents.isDestroyed())void this.worker.webContents.loadURL('about:blank').catch(()=>{});
    }
  }
  status(){
    const minutes=this.settings.interval();
    return {
      active:!!this.view,parked:!!this.view&&this.parked,loading:this.loading,error:this.error,
      currentCharacterId:ddbCharacterId(this.location),onDdb:approvedDdbNavigation(this.location),
      blockedAttempts:this.attempts.map(a=>({...a})),signedIn:this.signedIn,refreshing:this.refreshing,progress:this.progress,
      intervalMinutes:minutes,nextRefreshAt:this.view&&this.lastCycle?this.lastCycle+minutes*60000:null,
      watched:this.settings.watched().map(c=>({...c,...(this.statuses.get(c.id)||{lastAttempt:0,lastOk:0,error:'',sections:0})}))
    };
  }
}
