import { app, BrowserWindow, ipcMain, dialog, clipboard, shell, safeStorage, powerMonitor, screen } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, existsSync, appendFileSync, mkdtempSync, readFileSync, readlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { CaptureStore } from './store.ts';
import { startReceiver } from './receiver.ts';
import { generateChronicle, generatePlayerRecap, generateSessionPlayerRecap, revisePlayerRecap, playerScriptExport, gmChronicleExport } from './recap.ts';
import { BardBotController } from './bardbot-control.ts';
import { botRuntime } from './voice-runtime.ts';
import { bardBotBackgroundSwitch as backgroundSwitch, bardBotStartupName, bardBotStartsAtLogin } from './bardbot-startup.ts';
import { CampaignCodex } from './catalog.ts';
import {Roll20Preview} from './roll20-preview.ts';
import {ingestEmbeddedChat} from './roll20-embed-capture.ts';
import {DdbSync} from './dndbeyond-sync.ts';
import {parseSigninDays,validSigninDays,signinExpired,signinExpiresAt,allPartitions,embedPartition,beginStartupSigninCleanup,type EmbedSite} from './signin-policy.ts';
import {session as electronSession} from 'electron';
import {parseWatchList,REFRESH_CHOICES} from './dndbeyond-security.ts';
import {parseSheetText} from '../capture/character.ts';
import type {EventReviewStatus} from './chronicle.ts';
import {readAsrNames,addAsrName,removeAsrName} from './asr-vocabulary.ts';
import {isAsrArtifact,isFiller} from './transcript-cleanup.ts';
import {pruneBackups,backupStatus,localDay} from './backup-retention.ts';
import {readSpeakerMap,setSpeakerMap,removeSpeakerMap} from './speaker-map.ts';
import type { SavedPlan } from './preparation.ts';
import packageInfo from '../../package.json';
import {contextFromEnv,resolveV5Profile,resolveV5Data,finalizeIsolatedDir,isDefaultProfile,isDefaultData,v5ReceiverPort} from './v5-isolation.ts';
import {diagnosticsDir as platformDiagnosticsDir,ensureDiagnosticsDir,isSmokeRun} from './platform-paths.ts';
import {ensurePrivateDir,tightenPrivateFile,writePrivateFile} from './private-files.ts';
import {signinPolicy,signinPolicyStatus,effectiveSigninDays,checkSigninChoice,embedSandboxGuard,type SecretBackend} from './platform-security.ts';
import type {AddressInfo} from 'node:net';

const here=path.dirname(fileURLToPath(import.meta.url));
if(process.platform==='win32')app.setAppUserModelId(packageInfo.build.appId);
// Windows: %LOCALAPPDATA%\Ravenloft-diagnostics as before. Linux: <XDG state>/ravenloft-living-chronicle/diagnostics (0700), never the working directory.
const diagnosticsFolder=platformDiagnosticsDir();
function trace(stage:string){try{const dir=ensureDiagnosticsDir(diagnosticsFolder);appendFileSync(path.join(dir,'startup.log'),new Date().toISOString()+' MAIN '+stage+'\n');}catch{}}
trace('MODULE_LOADED');
// P0 isolation: validate BOTH overrides before app.setPath, mkdir or SQLite.
// A refused path stops V5 before Electron writes any profile metadata.
const isolation=contextFromEnv();
// Packaged smoke runs: --ravenloft-smoke (Windows also still accepts --headless; Linux never reads it, see isSmokeRun).
const offlineSmoke=isSmokeRun(name=>app.commandLine.hasSwitch(name));
let profile:string;
let campaignFolder:string;
function refuseIsolation(error:unknown):never{
  const message=error instanceof Error?error.message:String(error);
  trace('ISOLATION_REFUSED '+message.slice(0,400));
  // Linux: dialog.showErrorBox before 'ready' only reaches stderr, so a refusal launched from the app menu
  // would be silent. Park Chromium in a throwaway userData folder (so it never creates the default
  // ~/.config/Gloam Chronicle), and let bootstrap wait for ready, show the dialog and exit 78.
  if(process.platform!=='win32'&&!offlineSmoke&&!app.isReady()){
    // bootstrap removes this throwaway folder again before exiting (v5TemporaryUserData).
    let parked='';
    try{parked=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-refused-'));app.setPath('userData',parked);}catch{parked='';}
    // Only wait for ready when Chromium is parked; otherwise ready would create the default profile folder,
    // so fall through to the stderr message and exit 78 at once.
    if(parked)throw Object.assign(error instanceof Error?error:Error(message),{v5IsolationRefusal:true,v5TemporaryUserData:parked,
      v5RefusalDialog:{title:'Gloam Chronicle refused to start',text:message+' Gloam Chronicle never opens protected folders.'}});
  }
  if(!offlineSmoke)try{dialog.showErrorBox('Gloam Chronicle refused to start',message+' Gloam Chronicle never opens protected folders.');}catch{}
  app.exit(78);
  // Stop module evaluation; bootstrap recognizes this marker and shows no second dialog.
  throw Object.assign(error instanceof Error?error:Error(message),{v5IsolationRefusal:true});
}
/** Linux: a refusal in the post-mkdir re-check gets the same trace and exit 78. Windows: unchanged (throws as before). */
function finalizeOrRefuse(label:string,dir:string,defaultLocation:boolean):string{
  if(process.platform==='win32')return finalizeIsolatedDir(label,dir,isolation);
  try{return finalizeIsolatedDir(label,dir,isolation,{defaultLocation});}catch(error){return refuseIsolation(error);}
}
/** Linux: a Gloam Chronicle folder must be a real directory owned by this account, mode 0700 (else exit 78). Windows: not called. */
function privateOrRefuse(dir:string):string{
  try{return ensurePrivateDir(dir,'posix');}catch(error){return refuseIsolation(error);}
}
try{
  profile=resolveV5Profile(process.env,isolation);
  campaignFolder=resolveV5Data(process.env,profile,isolation);
}catch(error){
  refuseIsolation(error);
}
const background=process.argv.includes(backgroundSwitch);
if(process.platform==='win32')mkdirSync(profile,{recursive:true});
else mkdirSync(profile,{recursive:true,mode:0o700});
// Re-check after creation so a junction planted in place of the folder is caught.
// Linux: the realpath (re-validated) is what setPath and child processes get; Windows unchanged.
profile=finalizeOrRefuse('RAVENLOFT_V5_PROFILE',profile,isDefaultProfile(process.env));
// Linux: owned by this account and 0700 (campaign data, sign-ins and the encrypted bot token live here).
if(process.platform!=='win32')profile=privateOrRefuse(profile);
app.setPath('userData',profile);
const ownedLock=app.requestSingleInstanceLock();
trace('SINGLE_INSTANCE_LOCK='+ownedLock);
if(!ownedLock)app.quit();
else {
  let reopenRequested=false;
  let showWindow:(()=>void)|undefined;
  app.on('second-instance',(_event,args)=>{
    if(args.includes(backgroundSwitch))return;
    trace('SECOND_INSTANCE_GUI_REQUEST');
    reopenRequested=true;
    if(showWindow)showWindow();
    else trace('GUI_REQUEST_QUEUED_UNTIL_READY');
  });
  void (async()=>{
  trace('AWAITING_READY');
  await app.whenReady();
  trace('READY');
  if(process.platform==='win32')mkdirSync(campaignFolder,{recursive:true});
  else mkdirSync(campaignFolder,{recursive:true,mode:0o700});
  const folder=finalizeOrRefuse('RAVENLOFT_V5_DATA',campaignFolder,isDefaultData(process.env));
  if(process.platform!=='win32')privateOrRefuse(folder);
  trace('BEFORE_DATABASE');
  const store=new CaptureStore(path.join(folder,'ravenloft.sqlite'));
  // Linux: the database and its WAL/SHM files are readable only by this account (umask 077 covers new files).
  if(process.platform!=='win32')for(const suffix of ['','-wal','-shm'])tightenPrivateFile(path.join(folder,'ravenloft.sqlite'+suffix),'posix');
  // Linux: the Bard's settings folder (encrypted token, speaker map, ASR vocabulary) is private too.
  if(process.platform!=='win32')privateOrRefuse(path.join(app.getPath('userData'),'bardbot'));
  // Linux: which secret store backs safeStorage. basic_text/unknown = a fixed key, so no saved sign-ins
  // and no stored bot token. Windows: not consulted (unchanged).
  // Linux: a keyring backend that is locked or unavailable (unlock cancelled) cannot protect saved cookies either.
  // Queried first: the backend is only selected once encryption has been initialised.
  const encryptionAvailable=process.platform==='win32'?true:(()=>{try{return safeStorage.isEncryptionAvailable();}catch{return false;}})();
  const secretBackend:SecretBackend|undefined=process.platform==='win32'?undefined:(()=>{
    try{return safeStorage.getSelectedStorageBackend();}catch{return 'unknown';}
  })();
  const signinRules=signinPolicy(process.platform,secretBackend,encryptionAvailable);
  if(signinRules.forcedDays!==null)trace('SIGNIN_FORCED_SIGN_OUT backend='+(secretBackend||'unknown')+' encryption='+(encryptionAvailable?'available':'unavailable'));
  // V5 captures PUBLIC Roll20 chat from its own embedded table into the V5 database
  // only (the Brave extension/receiver path stays disabled in V5).
  // "Stay signed in": saved sign-ins live only in Gloam Chronicle's profile and expire after the GM's chosen period.
  const signinDays=()=>effectiveSigninDays(parseSigninDays(store.v5Setting('v5-signin-days')),signinRules);
  const signinAt=(site:EmbedSite)=>{const n=Number(store.v5Setting(('v5-signin-at:'+site) as 'v5-signin-at:roll20'));return Number.isSafeInteger(n)&&n>0?n:null;};
  const cleanupKey=(site:EmbedSite)=>`v5-signin-cleanup-pending:${site}` as const;
  const savedCleanupDenied=new Set<EmbedSite>();
  const cleanupPending=(site:EmbedSite)=>process.platform!=='win32'&&(savedCleanupDenied.has(site)||store.v5Setting(cleanupKey(site))==='1');
  const canPersist=(site:EmbedSite)=>signinDays()>0&&!cleanupPending(site);
  const signinHooks=(site:EmbedSite)=>({
    persistent:()=>canPersist(site),
    opened:()=>{if(canPersist(site)&&!signinAt(site))store.setV5Setting(('v5-signin-at:'+site) as 'v5-signin-at:roll20',String(Date.now()));},
    signedOut:()=>{if(process.platform!=='win32')scheduleSavedCleanup(site,true);else store.clearV5Setting(('v5-signin-at:'+site) as 'v5-signin-at:roll20');},
    expiresAt:()=>canPersist(site)?signinExpiresAt(signinDays(),signinAt(site)):null
  });
  const savedCleanupRunning=new Set<EmbedSite>();
  function scheduleSavedCleanup(site:EmbedSite,expired:boolean){
    if(savedCleanupRunning.has(site)&&cleanupPending(site))return;
    if(!expired&&!cleanupPending(site))return;
    savedCleanupRunning.add(site);
    // A durable deny marker is set synchronously, before letting Chromium clear storage.
    void beginStartupSigninCleanup({
      expired,
      pending:()=>cleanupPending(site),
      setPending:value=>{
        if(value){savedCleanupDenied.add(site);store.setV5Setting(cleanupKey(site),'1');}
        else{store.clearV5Setting(cleanupKey(site));savedCleanupDenied.delete(site);}
      },
      clearSaved:async()=>{
        await new Promise<void>(resolve=>setImmediate(resolve));
        const saved=electronSession.fromPartition(embedPartition(site,true));
        await saved.clearStorageData();
        await saved.clearCache();
        await saved.clearAuthCache();
      },
      clearTimestamp:()=>store.clearV5Setting(('v5-signin-at:'+site) as 'v5-signin-at:roll20')
    }).catch(()=>trace('SIGNIN_CLEANUP_PENDING_'+site.toUpperCase())).finally(()=>savedCleanupRunning.delete(site));
  }
  for(const site of ['roll20','ddb'] as EmbedSite[]){
    if(process.platform==='win32'){
      if(signinExpired(signinDays(),signinAt(site))){
        for(const name of allPartitions(site)){const s=electronSession.fromPartition(name);await s.clearStorageData().catch(()=>{});await s.clearCache().catch(()=>{});}
        store.clearV5Setting(('v5-signin-at:'+site) as 'v5-signin-at:roll20');
        trace('SIGNIN_EXPIRED_'+site.toUpperCase());
      }
    }else scheduleSavedCleanup(site,signinExpired(signinDays(),signinAt(site)));
  }
  const signinStatus=()=>({days:signinDays(),roll20ExpiresAt:signinExpiresAt(signinDays(),signinAt('roll20')),ddbExpiresAt:signinExpiresAt(signinDays(),signinAt('ddb')),
    ...signinPolicyStatus(signinRules)});
  // Linux: Roll20 / D&D Beyond embeds open only when Chromium's renderer sandbox is really active
  // (no --no-sandbox & co., Seccomp filter mode and a separate PID namespace in /proc). Windows: no guard (unchanged).
  const embedSandbox=process.platform==='win32'?undefined:embedSandboxGuard(process.platform,name=>app.commandLine.hasSwitch(name),process.env,
    {readFile:p=>readFileSync(p,'utf8'),readlink:p=>readlinkSync(p)});
  const roll20Preview=new Roll20Preview((url,candidates)=>ingestEmbeddedChat(store,url,candidates,randomUUID),signinHooks('roll20'),embedSandbox);
  // V5 D&D Beyond sheet sync (embedded sign-in + hidden periodic reader) into the V5 database only.
  const ddb=new DdbSync({
    watched:()=>parseWatchList(store.v5Setting('v5-ddb-watch')),
    saveWatched:list=>store.setV5Setting('v5-ddb-watch',JSON.stringify(parseWatchList(list))),
    interval:()=>{const n=Number(store.v5Setting('v5-ddb-interval'));return (REFRESH_CHOICES as readonly number[]).includes(n)?n:5;},
    saveInterval:minutes=>store.setV5Setting('v5-ddb-interval',String(minutes)),
    ingest:(url,text,section)=>{
      const sheet=parseSheetText(text,url);
      if(!sheet)return null;
      try{store.ingest({url,text,section,observedAt:Date.now()});return String(sheet.fields.name);}catch{return null;}
    },
    ingestStructured:(characterId,section,data)=>{store.setStructuredSection(characterId,section,data);},
    spellDescriptions:characterId=>store.spellDescriptions(characterId),
    ingestSpellDescriptions:(characterId,entries)=>{store.setSpellDescriptions(characterId,entries);},
    saveLayout:(id,layout)=>{
      const dir=ensureDiagnosticsDir(diagnosticsFolder);
      const file=path.join(dir,'ddb-layout-'+id+'-'+Date.now()+'.json');
      const text=JSON.stringify(layout);
      if(text.length>8_000_000)throw Error('Recorded layout is unexpectedly large');
      writePrivateFile(file,text);
      return file;
    }
  },signinHooks('ddb'),embedSandbox);
  trace('DATABASE_OK');
  const catalogPath=app.isPackaged?path.join(process.resourcesPath,'sample-codex.json'):path.join(here,'../../resources/sample-codex.json');
  const codex=new CampaignCodex(catalogPath);
  store.chronicle.campaignNames=()=>codex.names();
  const voiceScript=app.isPackaged?path.join(process.resourcesPath,'voice','discord-bard.cjs'):path.join(here,'../../voice/discord-bard.cjs');
  // win32: the system node.exe or `node` exactly as before. posix: this app's Electron binary as Node
  // (ELECTRON_RUN_AS_NODE=1) and an absolute WHISPER_PYTHON (voice-runtime.ts).
  const nodeBinary=botRuntime(process.platform,process.execPath,{env:process.env,exists:existsSync});
  let quitting=false;
  const revokeReceiver=()=>{
    const active=store.chronicle.active();
    if(active&&store.chronicle.recordingArmed(active.id)){
      store.chronicle.setRecordingArmed(active.id,false,false);
      store.rotateVoiceToken();
    }
  };
  const asrNamesPath=path.join(app.getPath('userData'),'bardbot','asr-vocabulary.json');
  const speakerMapPath=path.join(app.getPath('userData'),'bardbot','speaker-map.json');
  // The GM's verified spellings (campaign vocabulary) plus the party's synced sheets drive
  // transcript name correction and the recap's spelling hints. Nothing campaign-specific is built in.
  store.chronicle.extraNames=()=>{try{return readAsrNames(asrNamesPath);}catch{return [];}};
  const recapNames=()=>store.chronicle.trustedNames();
  // V5 owns Bard now: its own loopback receiver port (never V4's receiver port),
  // its own settings folder and diagnostics. Extension routes stay disabled.
  let receiver:Awaited<ReturnType<typeof startReceiver>>|null=null;
  const receiverPort=v5ReceiverPort(process.env.RAVENLOFT_V5_RECEIVER_PORT);
  const diagnosticsDir=process.platform==='win32'?diagnosticsFolder:(()=>{try{return ensureDiagnosticsDir(diagnosticsFolder);}catch{return '';}})();
  const bardbot=new BardBotController(path.join(app.getPath('userData'),'bardbot'),voiceScript,safeStorage,nodeBinary,()=>{
    if(!quitting)revokeReceiver();
  },()=>receiver?{endpoint:'http://127.0.0.1:'+(receiver.address() as AddressInfo).port,diagnosticsDir}:null);
  const stopCapture=()=>{
    try{revokeReceiver();}finally{bardbot.disarm();}
  };
  // V5 preview never registers a Windows sign-in item (V4 owns that).
  const loginAvailable=false;
  const loginOptions={path:process.execPath,args:[backgroundSwitch]};
  const startupEnabled=()=>{
    if(!loginAvailable)return false;
    return bardBotStartsAtLogin(app.getLoginItemSettings(loginOptions).launchItems);
  };
  let backgroundError='';
  const voiceStatus=()=>{
    const status=bardbot.status();
    return {...status,startupAvailable:loginAvailable,startupEnabled:startupEnabled(),lastError:status.lastError||backgroundError};
  };
  const startIdle=()=>{
    if(!receiver)throw Error('The Bard voice receiver is not running; restart Gloam Chronicle');
    const status=bardbot.start();
    backgroundError='';
    const active=store.chronicle.active();
    if(active&&store.chronicle.recordingArmed(active.id))bardbot.arm(active.id,store.voiceToken(),store.chronicle.recordingWithAudio(active.id));
    return status;
  };
  let connectionError='';
  let win:BrowserWindow|null=null;
  // V5 voice receiver: bot-only routes on 127.0.0.1. Browser extension routes answer 503.
  // socket or request Windows Firewall permissions while running this preview.
  try{
    receiver=await startReceiver(store,receiverPort,()=>false);
    trace('V5_RECEIVER_READY');
  }catch(error){
    connectionError='Bard receiver could not start on port '+receiverPort+' (is another copy of Gloam Chronicle open?).';
    trace('V5_RECEIVER_FAILED');
  }
  // V5 never registers the shared browser native-messaging host (HKCU) or opens
  // the pairing pipe: that registration belongs to the live V4 capture workflow.
  let backedUp=false;
  const trusted=(event:any)=>{
    if(!win||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw Error('Untrusted window');
    return win;
  };
  const sessionId=(id:unknown)=>{if(typeof id!=='string'||!/^[-a-f0-9]{36}$/.test(id))throw Error('Invalid session ID');return id;};
  ipcMain.handle('state',(event)=>{trusted(event);return {...store.state(),connectionError};});
  ipcMain.handle('workspace',(event,view:unknown,character:unknown)=>{
    trusted(event);
    if(view!=='summary'&&view!=='party'&&view!=='activity')throw Error('Invalid workspace view');
    if(character!==undefined&&(typeof character!=='string'||character.length>160))throw Error('Invalid character reference');
    return {...store.workspace(view,character),connectionError};
  });
  const planWithReferences=(saved:SavedPlan)=>{
    const ids=new Set(saved.plan.scenes.flatMap(scene=>scene.references));
    return {...saved,referenceNames:Object.fromEntries([...ids].map(id=>[id,codex.get(id)?.entry.name??'Unavailable reference']))};
  };
  ipcMain.handle('prep-read',(event)=>{trusted(event);return planWithReferences(store.preparation.read());});
  ipcMain.handle('prep-save',(event,revision:unknown,plan:unknown)=>{
    trusted(event);return planWithReferences(store.preparation.save(revision,plan,id=>!!codex.get(id)));
  });
  ipcMain.handle('dashboard',(event)=>{trusted(event);return {...store.dashboard(),managedVoiceState:bardbot.status().state};});
  ipcMain.handle('codex-meta',(event)=>{trusted(event);return codex.metadata();});
  ipcMain.handle('codex-search',(event,query:unknown,kind:unknown)=>{trusted(event);return codex.search(query as string,kind as 'all'|'npc'|'creature');});
  ipcMain.handle('codex-entry',(event,id:unknown)=>{trusted(event);return codex.get(id as string);});
  ipcMain.handle('open-roll20',async(event)=>{trusted(event);return shell.openExternal('https://app.roll20.net/');});
  ipcMain.handle('v5-roll20-open',(event,bounds:unknown,url:unknown)=>{
    return roll20Preview.open(trusted(event),bounds,url);
  });
  ipcMain.handle('v5-roll20-position',(event,bounds:unknown)=>{
    return roll20Preview.position(trusted(event),bounds);
  });
  ipcMain.handle('v5-signin-status',(event)=>{trusted(event);return signinStatus();});
  ipcMain.handle('v5-signin-days',(event,days:unknown)=>{trusted(event);store.setV5Setting('v5-signin-days',String(checkSigninChoice(validSigninDays(days),signinRules)));return signinStatus();});
  ipcMain.handle('v5-ddb-open',(event,bounds:unknown,url:unknown)=>ddb.open(trusted(event),bounds,url));
  ipcMain.handle('v5-ddb-position',(event,bounds:unknown)=>ddb.position(trusted(event),bounds));
  ipcMain.handle('v5-ddb-park',(event)=>{trusted(event);return ddb.park();});
  ipcMain.handle('v5-ddb-hide',(event)=>{trusted(event);return ddb.hide();});
  ipcMain.handle('v5-ddb-status',(event)=>{trusted(event);return ddb.status();});
  ipcMain.handle('v5-ddb-watch-current',(event)=>{trusted(event);return ddb.watchCurrent();});
  ipcMain.handle('v5-ddb-watch',(event,link:unknown)=>{trusted(event);return ddb.watch(link);});
  ipcMain.handle('v5-ddb-unwatch',(event,id:unknown)=>{trusted(event);return ddb.unwatch(id);});
  ipcMain.handle('v5-ddb-interval',(event,minutes:unknown)=>{trusted(event);return ddb.setInterval(minutes);});
  ipcMain.handle('v5-ddb-record-layout',(event,id:unknown)=>{trusted(event);return ddb.recordLayout(id);});
  ipcMain.handle('v5-ddb-refresh',(event)=>{trusted(event);return ddb.refresh();});
  ipcMain.handle('v5-roll20-capture-log',(event)=>{trusted(event);return {status:roll20Preview.status().capture,entries:store.recentRolls(60)};});
  ipcMain.handle('v5-roll20-capture-enabled',(event,enabled:unknown)=>{trusted(event);return roll20Preview.setCaptureEnabled(enabled).capture;});
  ipcMain.handle('v5-roll20-park',(event)=>{trusted(event);return roll20Preview.park();});
  ipcMain.handle('v5-roll20-hide',(event)=>{trusted(event);return roll20Preview.hide();});
  ipcMain.handle('v5-roll20-status',(event)=>{trusted(event);return roll20Preview.status();});
  ipcMain.handle('backup',async(event)=>{const result=await dialog.showSaveDialog(trusted(event),{defaultPath:'ravenloft-backup.sqlite',filters:[{name:'SQLite backup',extensions:['sqlite']}]});if(result.filePath&&!result.canceled){store.backup(result.filePath);tightenPrivateFile(result.filePath);return true;}return false;});
  ipcMain.handle('bardbot-state',(event)=>{trusted(event);return voiceStatus();});
  ipcMain.handle('bardbot-open-portal',async(event)=>{trusted(event);return shell.openExternal('https://discord.com/developers/applications');});
  ipcMain.handle('bardbot-save',(event,guild:unknown,gm:unknown,token:unknown,channel:unknown,applicationId:unknown)=>{
    trusted(event);
    if(typeof guild!=='string'||typeof gm!=='string'||typeof token!=='string'||typeof channel!=='string'||(applicationId!==undefined&&typeof applicationId!=='string'))throw Error('Invalid settings');
    bardbot.save(guild,gm,token,channel,applicationId as string|undefined);backgroundError='';return voiceStatus();
  });
  ipcMain.handle('bardbot-start',(event)=>{
    trusted(event);return startIdle();
  });
  ipcMain.handle('bardbot-stop',(event)=>{
    trusted(event);stopCapture();backgroundError='';
    return bardbot.stop();
  });
  ipcMain.handle('bardbot-startup',(event,enabled:unknown)=>{
    trusted(event);
    if(!loginAvailable||typeof enabled!=='boolean')throw Error('Sign-in startup is unavailable for this profile');
    if(enabled&&!bardbot.status().configured)throw Error('Save the Discord settings first');
    app.setLoginItemSettings({...loginOptions,name:bardBotStartupName,openAtLogin:enabled});
    if(startupEnabled()!==enabled)throw Error('Windows did not apply the sign-in setting');
    return voiceStatus();
  });
  ipcMain.handle('bardbot-join',(event)=>{
    trusted(event);
    const active=store.chronicle.active();
    if(!active||!store.chronicle.recordingArmed(active.id))throw Error('Start a Bard session and arm the receiver first');
    bardbot.join();
  });
  ipcMain.handle('bard-state',(event,id:unknown)=>{trusted(event);
    const sessions=store.chronicle.sessions();
    const chosen=(typeof id==='string'?sessions.find(s=>s.id===id):undefined)||sessions[0];
    const active=store.chronicle.active();
    const {state,consented,participants,consentChannelId,lastStop,speechNote}=bardbot.status();
    const lastRoll=active?store.chronicle.lastObserved(active.id,'public-roll20'):null;
    return {sessions,archivedSessions:store.chronicle.archivedSessions(),active,selected:chosen||null,entries:chosen?store.chronicle.entries(chosen.id,250):[],eventCandidates:chosen?store.chronicle.eventCandidates(chosen.id,100):[],pendingEventCounts:chosen?store.chronicle.pendingEventCounts(chosen.id):{},totalEntries:chosen?store.chronicle.entryCount(chosen.id):0,recap:chosen?store.chronicle.recap(chosen.id):null,playerRecap:chosen?store.chronicle.playerRecap(chosen.id):null,playerAudit:chosen&&store.chronicle.playerRecap(chosen.id)?store.chronicle.auditPlayerDraft(chosen.id,store.chronicle.playerRecap(chosen.id)!.draft):null,spoilerTerms:store.chronicle.spoilerTerms(),v5Preview:true,receiverAvailable:!!receiver,recordingArmed:!!active&&store.chronicle.recordingArmed(active.id),recordingWithAudio:!!active&&store.chronicle.recordingWithAudio(active.id),voiceBridge:active?store.voiceBridgeState(active.id):null,managedVoice:{state,consented,participants,consentChannelConfigured:!!consentChannelId,lastStop:active?lastStop:null,speechNote},lastRollObserved:lastRoll};
  });
  ipcMain.handle('bard-copy-voice-setup',(event,id:unknown)=>{trusted(event);const active=store.chronicle.active();if(!active||active.id!==sessionId(id)||!store.chronicle.recordingArmed(active.id))throw Error('Arm the active session first');if(store.chronicle.recordingWithAudio(active.id))throw Error('Use Join my voice channel for audio capture');clipboard.writeText('RAVENLOFT_BARD_SESSION_ID='+active.id+'\nRAVENLOFT_BARD_VOICE_TOKEN='+store.voiceToken());return true;});
  ipcMain.handle('bard-session-archive',(event,id:unknown)=>{
    trusted(event);return store.chronicle.archiveSession(sessionId(id));
  });
  ipcMain.handle('bard-session-restore',(event,id:unknown)=>{
    trusted(event);return store.chronicle.restoreSession(sessionId(id));
  });
  ipcMain.handle('bard-session-delete',(event,id:unknown,confirmedTitle:unknown)=>{
    trusted(event);
    if(typeof confirmedTitle!=='string')throw Error('Exact session title confirmation required');
    return store.chronicle.deleteSession(sessionId(id),confirmedTitle);
  });
  ipcMain.handle('bard-start',(event,title:unknown)=>{trusted(event);return store.chronicle.start(title as string);});
  ipcMain.handle('bard-note',(event,id:unknown,note:unknown)=>{trusted(event);return store.chronicle.add(sessionId(id),'gm-note','GM',note as string);});
  ipcMain.handle('bard-arm',(event,id:unknown,enabled:unknown,consent:unknown,saveAudio:unknown=false)=>{
    trusted(event);if(typeof enabled!=='boolean'||typeof consent!=='boolean'||typeof saveAudio!=='boolean')throw Error('Invalid capture controls');
    if(enabled&&!receiver)throw Error('The Bard voice receiver is not running');
    if(enabled&&bardbot.status().stopping)throw Error('Wait for Bard to stop before arming the receiver');
    const target=sessionId(id);
    if(!enabled){
      if(store.chronicle.active()?.id!==target)throw Error('No active session');
      stopCapture();
      return false;
    }
    if(store.chronicle.recordingArmed(target))return true;
    const token=store.rotateVoiceToken();
    const result=store.chronicle.setRecordingArmed(target,true,consent,saveAudio);
    bardbot.arm(target,token,saveAudio);
    return result;
  });
  ipcMain.handle('bard-speakers',(event)=>{trusted(event);return readSpeakerMap(speakerMapPath);});
  ipcMain.handle('bard-speaker-map',(event,userId:unknown,character:unknown)=>{trusted(event);return setSpeakerMap(speakerMapPath,userId,character);});
  ipcMain.handle('bard-speaker-remove',(event,userId:unknown)=>{trusted(event);return removeSpeakerMap(speakerMapPath,userId);});
  ipcMain.handle('bard-asr-names',(event)=>{trusted(event);return readAsrNames(asrNamesPath);});
  ipcMain.handle('bard-asr-add-name',(event,name:unknown)=>{trusted(event);return addAsrName(asrNamesPath,name);});
  ipcMain.handle('bard-asr-remove-name',(event,name:unknown)=>{trusted(event);return removeAsrName(asrNamesPath,name);});
  ipcMain.handle('bard-search',(event,id:unknown,query:unknown)=>{
    trusted(event);return store.chronicle.searchEntries(sessionId(id),query as string,100);
  });
  ipcMain.handle('bard-evidence-page',(event,id:unknown,query:unknown,offset:unknown)=>{
    trusted(event);
    if(typeof query!=='string'||typeof offset!=='number')throw Error('Invalid evidence page');
    return store.chronicle.evidencePage(sessionId(id),query,offset);
  });
  ipcMain.handle('bard-event-review',(event,id:unknown,candidate:unknown,status:unknown)=>{
    trusted(event);
    if(typeof status!=='string')throw Error('Invalid event review');
    return store.chronicle.reviewEventCandidate(sessionId(id),sessionId(candidate),status as EventReviewStatus);
  });
  ipcMain.handle('bard-read-clip',(event,id:unknown,entry:unknown)=>{
    trusted(event);return store.chronicle.readClip(sessionId(id),sessionId(entry));
  });
  ipcMain.handle('bard-edit-entry',(event,id:unknown,entry:unknown,text:unknown)=>{
    trusted(event);return store.chronicle.editEntry(sessionId(id),sessionId(entry),text as string);
  });
  ipcMain.handle('bard-delete-entry',(event,id:unknown,entry:unknown)=>{
    trusted(event);return store.chronicle.deleteEntry(sessionId(id),sessionId(entry));
  });
  ipcMain.handle('bard-end',(event,id:unknown)=>{
    trusted(event);
    const ended=store.chronicle.end(sessionId(id));
    try{store.rotateVoiceToken();}finally{bardbot.disarm();}
    return ended;
  });
  ipcMain.handle('bard-generate',async(event,id:unknown)=>{trusted(event);const session=store.chronicle.sessions().find(s=>s.id===sessionId(id));
    if(!session||session.status!=='ended')throw Error('End the session before generating recap');
    // Table noise and speech-model artifacts stay in the journal but not in the recap evidence.
    const evidence=store.chronicle.entries(session.id).filter(entry=>entry.source!=='transcript'||!(isAsrArtifact(entry.text)||isFiller(entry.text)));
    const generated=await generateChronicle(session,evidence.length?evidence:store.chronicle.entries(session.id),{
      confirmedEvents:store.chronicle.eventCandidates(session.id,250).filter(candidate=>candidate.status==='confirmed')
    });
    return store.chronicle.saveRecap(session.id,generated.draft,generated.model);
  });
  ipcMain.handle('bard-review',(event,id:unknown,text:unknown)=>{trusted(event);return store.chronicle.markReviewed(sessionId(id),text as string);});
  ipcMain.handle('bard-generate-player',async(event,id:unknown,duration:unknown,selected:unknown,safeNotes:unknown,gmConfirmed:unknown)=>{
    trusted(event);
    if(gmConfirmed!==true)throw Error('Confirm that every selected fact is safe for the party first');
    const key=sessionId(id);
    const session=store.chronicle.sessions().find(s=>s.id===key);
    if(!session||session.status!=='ended')throw Error('Restore and end the session before player recap generation');
    if(![90,180,300].includes(duration as number)||!Array.isArray(selected)||typeof safeNotes!=='string')throw Error('Invalid player-safe recap request');
    const evidence=store.chronicle.playerSafeEvidence(key,selected);
    const generated=await generatePlayerRecap(session,evidence,safeNotes,duration as 90|180|300);
    const saved=store.chronicle.savePlayerRecap(key,generated.draft,generated.model,duration as number,evidence.map(e=>e.id),safeNotes);
    return {...saved,audit:store.chronicle.auditPlayerDraft(key,saved.draft)};
  });
  ipcMain.handle('v5-backup-status',(event)=>{trusted(event);return backupStatus(path.join(folder,'backups'));});
  ipcMain.handle('bard-events-bulk',(event,id:unknown,status:unknown,kind:unknown)=>{
    trusted(event);
    if(typeof status!=='string'||(kind!==null&&typeof kind!=='string'))throw Error('Invalid bulk review');
    return store.chronicle.reviewPendingEvents(sessionId(id),status as EventReviewStatus,kind as string|null);
  });
  ipcMain.handle('bard-repair-names',(event,id:unknown,dryRun:unknown)=>{
    trusted(event);
    if(typeof dryRun!=='boolean')throw Error('Invalid spelling repair request');
    return store.chronicle.repairSessionNames(sessionId(id),dryRun);
  });
  ipcMain.handle('bard-recap-plan',(event,id:unknown)=>{
    trusted(event);
    const plan=store.chronicle.recapPlan(sessionId(id));
    return {included:plan.included.length,skipped:plan.skipped,
      bySource:{transcript:plan.included.filter(e=>e.source==='transcript').length,roll:plan.included.filter(e=>e.source==='public-roll20').length},
      held:plan.held.map(item=>({id:item.entry.id,source:item.entry.source,speaker:item.entry.speaker,
        text:item.entry.text.slice(0,400),observed:item.entry.observed,reasons:item.reasons,detail:item.detail}))};
  });
  ipcMain.handle('bard-generate-session-recap',async(event,id:unknown,duration:unknown,approvedHeld:unknown,safeNotes:unknown,gmConfirmed:unknown)=>{
    trusted(event);
    if(gmConfirmed!==true)throw Error('Confirm you have reviewed the held items first');
    const key=sessionId(id);
    const session=store.chronicle.sessions().find(s=>s.id===key);
    if(!session||session.status!=='ended')throw Error('End the session before preparing a player recap');
    if(![90,180,300].includes(duration as number)||typeof safeNotes!=='string')throw Error('Invalid player recap request');
    const evidence=store.chronicle.wholeSessionEvidence(key,approvedHeld);
    const generated=await generateSessionPlayerRecap(session,evidence,safeNotes,duration as 90|180|300,{names:recapNames()});
    const saved=store.chronicle.saveSessionPlayerRecap(key,generated.draft,generated.model,duration as number,approvedHeld as string[],safeNotes,generated.knowledge);
    return {...saved,audit:store.chronicle.auditPlayerDraft(key,saved.draft)};
  });
  ipcMain.handle('bard-revise-player',async(event,id:unknown,instruction:unknown,currentDraft:unknown)=>{
    trusted(event);
    const key=sessionId(id);
    const session=store.chronicle.sessions().find(s=>s.id===key);
    const saved=session?store.chronicle.playerRecap(key):null;
    if(!session||!saved)throw Error('Generate the player-facing script first');
    if(typeof instruction!=='string'||typeof currentDraft!=='string')throw Error('Invalid revision request');
    const knowledge=saved.knowledge||store.chronicle.playerRecapSources(key).slice(2).join('\n').slice(0,14000);
    const revised=await revisePlayerRecap(session,currentDraft,instruction,knowledge,saved.safe_notes,saved.duration,{names:recapNames()});
    const next=store.chronicle.saveRevisedPlayerRecap(key,revised.draft,revised.model);
    return {...next,audit:store.chronicle.auditPlayerDraft(key,next.draft)};
  });
  ipcMain.handle('bard-approve-player',(event,id:unknown,draft:unknown,acknowledge:unknown)=>{
    trusted(event);return store.chronicle.approvePlayerRecap(sessionId(id),draft as string,acknowledge===true);
  });
  ipcMain.handle('bard-audit-player',(event,id:unknown,draft:unknown)=>{trusted(event);if(typeof draft!=='string'||draft.length>20000)throw Error('Invalid narration');return store.chronicle.auditPlayerDraft(sessionId(id),draft);});
  ipcMain.handle('bard-spoiler-terms',(event)=>{trusted(event);return store.chronicle.spoilerTerms();});
  ipcMain.handle('bard-set-spoiler-terms',(event,raw:unknown)=>{trusted(event);return store.chronicle.setSpoilerTerms(raw);});
  ipcMain.handle('bard-export-player',async(event,id:unknown)=>{
    const parent=trusted(event);
    const key=sessionId(id);
    const session=store.chronicle.sessions().find(s=>s.id===key);
    const recap=session?store.chronicle.playerRecap(key):null;
    if(!session||!recap||!recap.reviewed)throw Error('The GM must approve the player-facing script before exporting');
    const output=playerScriptExport(recap,store.chronicle.auditPlayerDraft(key,recap.draft).spoilerHits);
    const defaultName=session.title.replace(/[^a-z0-9 _-]/gi,'').trim().slice(0,72)||'session';
    const result=await dialog.showSaveDialog(parent,{defaultPath:defaultName+'-the-story-so-far.txt',filters:[{name:'Text',extensions:['txt']}]});
    if(result.canceled||!result.filePath)return false;
    // Linux: 0600 (the GM shares it deliberately). Windows: written exactly as before.
    writePrivateFile(result.filePath,output);
    return true;
  });
  ipcMain.handle('bard-export',async(event,id:unknown)=>{
    const parent=trusted(event);
    const session=store.chronicle.sessions().find(s=>s.id===sessionId(id));
    if(!session)throw Error('Session not found');
    const recap=store.chronicle.recap(session.id);
    if(!recap)throw Error('Generate a recap first');
    const defaultName=session.title.replace(/[^a-z0-9 _-]/gi,'').trim().slice(0,72)||'ravenloft-session';
    const result=await dialog.showSaveDialog(parent,{defaultPath:defaultName+'-gm-recap.md',filters:[{name:'Markdown',extensions:['md']}]});
    if(result.canceled||!result.filePath)return false;
    const output=gmChronicleExport(session,recap,store.chronicle.entries(session.id));
    // GM secrets and the journal: Linux 0600. Windows: written exactly as before.
    writePrivateFile(result.filePath,output);
    return true;
  });
  async function openWindow(){
    if(win){
      if(win.isMinimized())win.restore();
      if(!offlineSmoke){win.show();win.moveTop();win.focus();}
      trace('GUI_WINDOW_ACTIVATED');
      return;
    }
    if(!backedUp){
      const backups=path.join(folder,'backups');
      if(process.platform==='win32')mkdirSync(backups,{recursive:true});else ensurePrivateDir(backups,'posix');
      const backupFile=path.join(backups,Date.now()+'.sqlite');
      store.backup(backupFile);
      tightenPrivateFile(backupFile);
      backedUp=true;
      trace('BACKUP_OK');
      // Only after a fresh copy exists: keep the newest 5 plus one per game night.
      try{
        const days=[...store.chronicle.sessions(),...store.chronicle.archivedSessions()].flatMap(s=>[localDay(s.started),...(s.ended?[localDay(s.ended)]:[])]);
        const removed=pruneBackups(backups,days);
        trace('BACKUP_RETENTION removed='+removed.length);
      }catch{trace('BACKUP_RETENTION_FAILED');}
    }
    trace('CREATING_WINDOW');
    // A background-launched instance can otherwise open the GM window on the
    // OLED/right primary screen. Prefer the nonprimary display to its left on
    // multi-monitor Windows setups, while respecting independent QA profiles.
    const primary=screen.getPrimaryDisplay();
    const preferred=process.platform==='win32'&&!offlineSmoke
      ?screen.getAllDisplays().filter(display=>display.workArea.x<primary.workArea.x)
        .sort((a,b)=>b.workArea.x-a.workArea.x)[0]
      :undefined;
    const leftBounds=preferred?{
      x:preferred.workArea.x+60,
      y:preferred.workArea.y+60,
      width:Math.min(1440,preferred.workArea.width-120),
      height:Math.min(960,preferred.workArea.height-120)
    }:{};
    const created=new BrowserWindow({
      width:1440,height:960,...leftBounds,minWidth:740,minHeight:560,show:!offlineSmoke||!!process.env.RAVENLOFT_LAYOUT_PREVIEWS,
      backgroundColor:'#131116',title:'Gloam Chronicle',
      // Linux window icon (generated from the public crest). Windows keeps the executable's icon.
      ...(process.platform==='win32'?{}:{icon:path.join(here,'../ui/ravenloft.png')}),
      webPreferences:{preload:path.join(here,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true}
    });
    win=created;
    created.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    created.webContents.on('will-navigate',event=>event.preventDefault());
    created.webContents.on('render-process-gone',()=>{if(!quitting)stopCapture();});
    created.on('closed',()=>{
      // Closing the window keeps saved sign-ins; only "Close and sign out" or expiry erases them.
      void roll20Preview.release();
      void ddb.release();
      if(win===created)win=null;
      if(!quitting)stopCapture();
    });
    await created.loadFile(path.join(here,'../ui/index.html'));
    if(!offlineSmoke){created.show();created.moveTop();created.focus();}
    trace('RENDERER_LOADED');
  }
  showWindow=()=>{void openWindow().catch(()=>trace('WINDOW_OPEN_FAILED'));};
  powerMonitor.on('suspend',stopCapture);
  app.on('window-all-closed',()=>{
    const status=bardbot.status();
    if(!offlineSmoke&&(!status.botRunning||status.stopping)&&!status.retrying)app.quit();
  });
  // posix: true while before-quit holds the quit for the bot; every other quit request (a second
  // Ctrl+Q, window-all-closed) is ignored until the bounded wait settles.
  let quitHeld=false;
  app.on('before-quit',(event)=>{
    if(quitHeld){event.preventDefault();return;}
    if(quitting)return;
    quitting=true;
    // posix: hold the quit until the bot has closed (EOF, then SIGTERM, then SIGKILL; bounded) so it never
    // outlives the app with a live gateway session. The windows are hidden and the database stays open
    // until the wait settles. win32 quits at once, exactly as before.
    const holdForBot=process.platform!=='win32'&&bardbot.status().botRunning;
    if(holdForBot){
      event.preventDefault();
      quitHeld=true;
      for(const open of BrowserWindow.getAllWindows())open.hide();
    }
    try{stopCapture();}
    finally{void roll20Preview.release();void ddb.release();bardbot.stop();receiver?.closeAllConnections();receiver?.close();if(!holdForBot)store.close();}
    if(holdForBot)void bardbot.waitForExit(bardbot.stopTimeouts.graceMs+bardbot.stopTimeouts.killMs+2000).finally(()=>{
      quitHeld=false;
      try{store.close();}finally{app.quit();}
    });
  });
  if(startupEnabled()&&bardbot.status().configured){
    try{startIdle();}catch{backgroundError='Bard could not start at sign-in. Check the local Discord settings.';}
  }
  if(!background||reopenRequested)await openWindow();
  else if(offlineSmoke||startupEnabled())trace('BACKGROUND_READY');
  else app.quit();
  })().catch(error=>{
    // A Linux post-mkdir isolation refusal already showed its dialog and called app.exit(78).
    if(error&&(error as {v5IsolationRefusal?:boolean}).v5IsolationRefusal)return;
    const msg=error instanceof Error?error.stack||error.message:String(error);
    try{const dir=ensureDiagnosticsDir(diagnosticsFolder);appendFileSync(path.join(dir,'startup.log'),new Date().toISOString()+' MAIN INITIALIZATION_FAILED '+msg.slice(0,2800)+'\n');}catch{}
    try{dialog.showErrorBox('Gloam Chronicle failed to start',process.platform==='win32'?'The GM app could not initialize. A startup error was saved in LocalAppData/Ravenloft-diagnostics/startup.log.':'The GM app could not initialize. A startup error was saved in '+(diagnosticsFolder?path.join(diagnosticsFolder,'startup.log'):'(no diagnostics folder: HOME is not set)')+'.');}catch{}
    app.quit();
  });
}
