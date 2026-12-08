import {BrowserWindow,WebContentsView,session as electronSession} from 'electron';
import {approvedRoll20Navigation,approvedRoll20LaunchUrl,safeRoll20ViewportBounds,describeBlockedHost,type BlockedAttempt,type BlockedVia} from './roll20-security.ts';
import {hardenEmbedSession,guardEmbedContents} from './embed-guard.ts';
import {SerialLifecycle} from './roll20-lifecycle.ts';
import {forwardPaletteShortcut} from './embed-shortcut.ts';
import {nextEmbedLoad,ROLL20_LOAD_LABEL,type EmbedLoadEvent} from './embed-load-state.ts';
import {embedPartition,allPartitions,isSavedPartition,TemporaryEmbedPartition} from './signin-policy.ts';
import {persistentCopy,SITE_DOMAINS} from './signin-cookies.ts';
import type {EmbedSandboxGuard} from './platform-security.ts';
import {refuseUnsandboxedOpen,enforceRendererSandbox} from './embed-sandbox-check.ts';

export interface SigninHooks{persistent():boolean;opened():void;signedOut():void;expiresAt():number|null}
/** While stay-signed-in is on, keep this site's session cookies until the sign-in period ends. */
export function keepSigninCookies(ses:Electron.Session,site:'roll20'|'ddb',expiresAt:()=>number|null){
  let flush:NodeJS.Timeout|null=null;
  const keep=(cookie:Electron.Cookie)=>{
    const details=persistentCopy(cookie,SITE_DOMAINS[site],expiresAt());
    if(!details)return;
    void ses.cookies.set(details).then(()=>{if(flush)clearTimeout(flush);flush=setTimeout(()=>{void ses.cookies.flushStore().catch(()=>{});},1500);}).catch(()=>{});
  };
  ses.cookies.on('changed',(_event,cookie,_cause,removed)=>{if(!removed)keep(cookie);});
  void ses.cookies.get({}).then(list=>list.forEach(keep)).catch(()=>{});
}

import {CAPTURE_WORLD_ID,scannerSource,markerSource,sanitizeScan,isRoll20GamePage,type ChatCandidate} from './roll20-embed-capture.ts';

export type CaptureOutcome='captured'|'ignored';
export type ChatSink=(url:string,candidates:ChatCandidate[])=>CaptureOutcome[];

const tableUrl='https://app.roll20.net/';

/** This remote content never sees Gloam Chronicle's preload/IPC bridge, files,
 * V4 Brave cookies, Roll20 extensions, voice credentials, or permissions.
 * It is a V5-only experimental view; it does not replace the real Brave tab.
 *
 * Lifecycle: open/hide are serialized. Linux retires the memory-only partition
 * and blocks saved reuse until async cleanup finishes; Windows waits for the wipe.
 */
export class Roll20Preview {
  /** sandbox: Linux only (undefined on Windows): refuse to show remote pages without Chromium's renderer sandbox. */
  constructor(private readonly sink?:ChatSink,private readonly signin?:SigninHooks,private readonly sandbox?:EmbedSandboxGuard){}
  /** Linux: the embed's own renderer must be sandboxed too; otherwise close it at once and say why. */
  private checkRenderer(view:WebContentsView){
    enforceRendererSandbox(this.sandbox,this.view===view,view.webContents,()=>this.detach(),problem=>{this.error=problem;});
  }
  private partition=embedPartition('roll20',false);
  private readonly temporaryPartition=new TemporaryEmbedPartition('roll20');
  private captureEnabled=true;
  private captureTimer:NodeJS.Timeout|null=null;
  private scanning=false;
  private capture={chatFound:false,messagesOnPage:0,captured:0,lastScanAt:0,lastCapturedAt:0,error:''};
  private resetCapture(){this.capture={chatFound:false,messagesOnPage:0,captured:0,lastScanAt:0,lastCapturedAt:0,error:''};}
  private startCapture(){
    if(this.captureTimer||!this.sink)return;
    this.captureTimer=setInterval(()=>{void this.scan();},1000);
  }
  private stopCapture(){if(this.captureTimer){clearInterval(this.captureTimer);this.captureTimer=null;}}
  /** One read-only pass over the embedded Roll20 chat (continues while parked on another tab). */
  async scan(){
    const view=this.view;
    if(!view||!this.sink||!this.captureEnabled||this.scanning)return;
    const contents=view.webContents;
    if(contents.isDestroyed()||contents.isLoading()||!isRoll20GamePage(contents.getURL())){this.capture.chatFound=false;return;}
    this.scanning=true;
    try{
      const url=contents.getURL();
      const result=sanitizeScan(await contents.executeJavaScriptInIsolatedWorld(CAPTURE_WORLD_ID,[{code:scannerSource}]));
      if(this.view!==view)return;
      this.capture.chatFound=result.chatFound;this.capture.messagesOnPage=result.total;this.capture.lastScanAt=Date.now();this.capture.error='';
      if(!result.candidates.length)return;
      const outcomes=this.sink(url,result.candidates);
      const captured=result.candidates.filter((_,i)=>outcomes[i]==='captured').map(c=>c.token);
      const ignored=result.candidates.filter((_,i)=>outcomes[i]!=='captured').map(c=>c.token);
      if(captured.length){this.capture.captured+=captured.length;this.capture.lastCapturedAt=Date.now();}
      if(!contents.isDestroyed())await contents.executeJavaScriptInIsolatedWorld(CAPTURE_WORLD_ID,[{code:markerSource(captured,ignored)}]);
    }catch(error){
      if(this.view===view)this.capture.error='Chat capture paused: '+String(error).slice(0,120);
    }finally{this.scanning=false;}
  }
  setCaptureEnabled(enabled:unknown){
    if(typeof enabled!=='boolean')throw Error('Invalid capture setting');
    this.captureEnabled=enabled;
    return this.status();
  }
  private window:BrowserWindow|null=null;
  private view:WebContentsView|null=null;
  private loading=false;
  /** The main frame's last load failed (Chromium's error page is showing). */
  private failed=false;
  private error='';
  private lastLocation=tableUrl;
  private configuredPartitions=new Set<string>();
  private blocked=0;
  private attempts:BlockedAttempt[]=[];
  /** Explanation of the latest blocked attempt; stays shown after later successful loads. */
  private blockedMessage='';
  private record(url:string,via:BlockedVia){
    const {host,provider}=describeBlockedHost(url);
    this.blocked++;
    this.attempts=[{host,provider,via,at:Date.now()},...this.attempts.filter(a=>!(a.host===host&&a.via===via))].slice(0,8);
    this.error=this.blockedMessage=provider&&provider!=='Cloudflare verification'
      ?'Roll20 asked to open '+provider+' sign-in, which the secure embed never loads. Sign in with your Roll20 email and password, or continue in Brave.'
      :'Roll20 tried to open '+host+' ('+via+'), which is outside the secure embed. Use Brave for that step.';
  }
  /** Apply one load event of the CURRENT view (see embed-load-state.ts for the measured event order). */
  private loadEvent(view:WebContentsView,event:EmbedLoadEvent){
    if(this.view!==view)return;
    const next=nextEmbedLoad({loading:this.loading,failed:this.failed,error:this.error},event,ROLL20_LOAD_LABEL);
    this.loading=next.loading;this.failed=next.failed;this.error=next.error;
  }
  private lifecycle=new SerialLifecycle();
  private generation=0;
  /** Hidden while the GM is on another Gloam Chronicle tab; the signed-in session is kept. */
  private parked=false;
  private configureSession(){
    const sandbox=electronSession.fromPartition(this.partition);
    if(this.configuredPartitions.has(this.partition))return;
    // An embedded VTT must not write files or access microphone/camera/clipboard/devices.
    hardenEmbedSession(sandbox);
    if(isSavedPartition(this.partition)&&this.signin)keepSigninCookies(sandbox,'roll20',()=>this.signin!.expiresAt());
    this.configuredPartitions.add(this.partition);
  }
  open(window:BrowserWindow,input:unknown,requestedUrl?:unknown){
    // Validate synchronously so malformed requests fail without queuing work.
    const launch=approvedRoll20LaunchUrl(requestedUrl);
    // A brand-new view needs a valid on-screen frame. Resuming a parked view may
    // happen while the frame is scrolled off-screen; it then stays hidden until visible.
    if(!this.view)safeRoll20ViewportBounds(input,window.getContentBounds());
    // Linux: no remote page is created unless Chromium's renderer sandbox is active.
    refuseUnsandboxedOpen(this.sandbox,!!this.view,window,problem=>{this.error=problem;});
    const ticket=this.generation;
    // An open superseded by a later hide() never creates a view.
    return this.lifecycle.run(()=>ticket===this.generation?this.openNow(window,input,launch):this.status());
  }
  private openNow(window:BrowserWindow,input:unknown,launch:string){
    if(window.isDestroyed())throw Error('Gloam Chronicle window closed');
    if(this.window&&this.window!==window)this.detach();
    if(this.view&&this.window===window){
      this.parked=false;
      try{this.view.setBounds(safeRoll20ViewportBounds(input,window.getContentBounds()));this.view.setVisible(true);}
      catch{this.view.setVisible(false);}
      return this.status();
    }
    const bounds=safeRoll20ViewportBounds(input,window.getContentBounds());
    this.window=window;
    if(!this.view){
      this.partition=embedPartition('roll20',!!this.signin?.persistent());
      if(process.platform!=='win32'&&!isSavedPartition(this.partition))this.partition=this.temporaryPartition.current;
      this.signin?.opened();
      this.configureSession();
      const view=new WebContentsView({
        webPreferences:{
          partition:this.partition,
          sandbox:true,nodeIntegration:false,contextIsolation:true,
          webSecurity:true,allowRunningInsecureContent:false,
          webviewTag:false,navigateOnDragDrop:false,spellcheck:false
        }
      });
      this.view=view;
      const contents=view.webContents;
      // Never create a second window. A Roll20 page that asks for a new tab/pop-up
      // (e.g. target=_blank sign-in links) loads in this same sandboxed view instead.
      // Links, scripts and server redirects outside roll20.net are cancelled; no <webview>.
      guardEmbedContents(contents,{approved:approvedRoll20Navigation,sameViewPopups:true,
        onBlocked:(url,via)=>{if(this.view!==view)return;this.record(url,via);if(via==='redirect')this.loading=false;}});
      forwardPaletteShortcut(contents,()=>this.window);
      contents.on('did-navigate',(_event,url)=>{this.lastLocation=url;this.checkRenderer(view);});
      contents.on('did-start-loading',()=>this.loadEvent(view,{type:'start'}));
      contents.on('did-fail-load',(_event,code,description,_url,isMainFrame)=>this.loadEvent(view,{type:'fail',code,description,mainFrame:isMainFrame}));
      // Also fires for Chromium's error page right after a failure; the reducer keeps that error.
      contents.on('did-finish-load',()=>this.loadEvent(view,{type:'finish',standing:this.blockedMessage}));
      // A blocked link/redirect/download only emits start → stop; never leave "Connecting…" stuck.
      contents.on('did-stop-loading',()=>this.loadEvent(view,{type:'stop'}));
      contents.on('render-process-gone',(_event,details)=>this.loadEvent(view,{type:'gone',reason:details.reason}));
      contents.on('unresponsive',()=>{this.error='Roll20 view is not responding. Close it and use Brave.';});
      window.contentView.addChildView(view);
      this.resetCapture();
      this.startCapture();
      this.loading=true;
      // Load only the official login/dashboard. No saved Brave credentials or automatic auth.
      this.lastLocation=launch;
      void contents.loadURL(launch).catch(error=>{
        // did-fail-load already explained a network failure; only cover other rejections.
        if(this.view!==view||this.failed)return;
        this.error='Roll20 preview unavailable: '+String(error).slice(0,140);
        this.loading=false;
      });
    }
    this.view.setBounds(bounds);
    this.parked=false;
    this.view.setVisible(true);
    return this.status();
  }
  position(window:BrowserWindow,input:unknown){
    // A late resize/scroll message must never re-show a parked view over another tab.
    if(!this.view||this.parked||this.window!==window||window.isDestroyed())return this.status();
    // If the frame scrolls out of the window or becomes too small, hide the remote
    // view rather than leaving it painted over Gloam Chronicle's own controls.
    try{this.view.setBounds(safeRoll20ViewportBounds(input,window.getContentBounds()));this.view.setVisible(true);}
    catch{this.view.setVisible(false);}
    return this.status();
  }
  /** Synchronously remove and destroy the view (safe after the window is destroyed). */
  private detach(){
    this.stopCapture();
    const view=this.view,window=this.window;
    this.view=null;this.window=null;this.parked=false;this.loading=false;this.failed=false;this.error='';this.blockedMessage='';this.blocked=0;this.attempts=[];this.lastLocation=tableUrl;
    if(view){
      try{if(window&&!window.isDestroyed())window.contentView.removeChildView(view);}catch{}
      try{if(!view.webContents.isDestroyed())view.webContents.close();}catch{}
    }
  }
  /** Leaving the Tabletop tab: hide the view but keep it (and its Roll20 sign-in) alive.
   * The in-memory session is still wiped by hide(), on window close and on quit. */
  park(){
    if(this.view){
      this.parked=true;
      try{this.view.setVisible(false);}catch{}
    }
    return this.status();
  }
  /** Close the view and wipe the in-memory partition before any reopen. */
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
  /** Window closing or app quitting: close the view but KEEP a saved sign-in.
   * Only the in-memory partition (used when "sign out when I quit" is chosen) is wiped. */
  release(){
    this.generation++;
    this.detach();
    return this.lifecycle.run(async()=>{
      this.detach();
      if(process.platform!=='win32'){
        this.retireTemporaryPartition();
        // A wedged Chromium service cannot prevent window close.
        if(isSavedPartition(this.partition))void Promise.resolve().then(()=>electronSession.fromPartition(embedPartition('roll20',true)).cookies.flushStore()).catch(()=>{});
        return this.status();
      }
      try{await electronSession.fromPartition(embedPartition('roll20',true)).cookies.flushStore();}catch{}
      try{const partition=electronSession.fromPartition(embedPartition('roll20',false));await partition.clearStorageData();await partition.clearCache();await partition.clearAuthCache();}catch{}
      return this.status();
    });
  }
  /** "Close and sign out": erase every saved and in-memory sign-in for Roll20. */
  hide(){
    this.generation++;
    this.detach();
    return this.lifecycle.run(async()=>{
      this.detach();
      if(process.platform!=='win32'){
        // Quarantine the saved partition before open() can select it again.
        this.signin?.signedOut();
        this.retireTemporaryPartition();
        return this.status();
      }
      try{
        for(const name of allPartitions('roll20')){
          const partition=electronSession.fromPartition(name);
          await partition.clearStorageData();
          await partition.clearCache();
          await partition.clearAuthCache();
        }
        this.signin?.signedOut();
      }catch{}
      return this.status();
    });
  }
  status(){return {active:!!this.view,parked:!!this.view&&this.parked,loading:this.loading,error:this.error,url:this.lastLocation,blockedNavigations:this.blocked,blockedAttempts:this.attempts.map(a=>({...a})),isolated:true,extensionsSupported:false,capture:{enabled:this.captureEnabled,available:!!this.sink,...this.capture,gamePage:!!this.view&&!this.view.webContents.isDestroyed()&&isRoll20GamePage(this.view.webContents.getURL())}};}
}
