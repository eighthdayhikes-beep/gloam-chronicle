import {spawn, type ChildProcess, type SpawnOptions} from 'node:child_process';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {secretStorePolicy,WINDOWS_TOKEN_NOTE,type SecretBackend} from './platform-security.ts';
import {ensurePrivateDir,writePrivateFileAtomic} from './private-files.ts';
import {currentPlatform} from './platform-paths.ts';
import {DAVE_UNAVAILABLE_EXIT,DAVE_UNAVAILABLE_MESSAGE,speechEngineNote,type BotRuntime} from './voice-runtime.ts';

export interface BardBotSecretStore {
  isEncryptionAvailable():boolean;
  encryptString(value:string):Buffer;
  decryptString(value:Buffer):string;
  /** Electron safeStorage on Linux: which secret store backs the encryption (refused when basic_text/unknown). */
  getSelectedStorageBackend?():SecretBackend;
}
interface SavedConfig {guildId:string;gmUserId:string;botTokenEncrypted:string;consentChannelId?:string;applicationId?:string}
const snowflake=/^\d{15,22}$/;
const states=['offline','idle','waiting','connecting','recording'] as const;
type VoiceState=typeof states[number];
const issues:Record<string,string>={
  'gm-not-in-voice':'Join your voice channel in the configured server and try again.',
  'prompt-failed':'Could not post consent buttons. Check the text channel ID and Bard’s View Channel and Send Messages permissions.',
  'consent-expired':'The consent request expired. Ask for consent again when everyone is ready.',
  'consent-withdrawn':'A participant withdrew consent. Capture stopped.',
  'roster-changed':'Someone joined or left the voice channel, so capture stopped (the group consent rule). Re-arm the receiver, then run /bard-start again.',
  'join-failed':'Voice startup failed. See the local Bard diagnostics.',
  'voice-lost':'The Discord voice connection ended. A fresh request is required.',
  'receiver-disarmed':'The transcript receiver is unavailable. Check Bard before trying again.',
  'receiver-unavailable':'Gloam Chronicle stopped accepting transcript lines. Re-arm the receiver, then run /bard-start again.',
  'gm-stopped':'You ran /bard-leave, so capture stopped.',
  'app-stopped':'Capture was stopped from Gloam Chronicle.',
  'discord-disconnected':'Discord’s connection dropped. Once Bard is back online, re-arm and run /bard-start again.',
  'discord-error':'Discord reported an error. Re-arm and run /bard-start again.',
  'async-failure':'Bard hit an unexpected error. Re-arm and run /bard-start again.',
  'asr-stopped':'The local speech model stopped. Re-arm and run /bard-start again.',
  'asr-errors':'The local speech model failed three times in a row. Re-arm and run /bard-start again.',
  'audio-decoder':'Discord audio could not be decoded. Re-arm and run /bard-start again.',
  'asr-runtime-missing':'The local Whisper speech runtime (Python with faster-whisper) was not found. Set WHISPER_PYTHON to its absolute path or create it at the default location (voice/README.md), then try again.',
  'shutdown':'Bard shut down.'
};
export interface VoiceStop {at:number;issue:string;message:string}
export class BardBotController {
  private child:ChildProcess|null=null;
  private stopping=false;
  private lastError='';
  // Survives later idle/status lines so the GM sees WHY and WHEN capture ended.
  private lastStop:VoiceStop|null=null;
  private state:VoiceState='offline';
  private participants=0;
  private consented=0;
  private desired=false;
  private retry:ReturnType<typeof setTimeout>|null=null;
  private delay=5000;
  private armId:string|null=null;
  private readonly folder:string;
  private readonly script:string;
  private readonly crypt:BardBotSecretStore;
  private readonly runtime:BotRuntime;
  private readonly onLost:()=>void;
  private readonly bridge:()=>{endpoint:string;diagnosticsDir:string}|null;
  /** process.platform (injectable for tests). win32 keeps the 0.1.0-alpha.2 checks and messages exactly. */
  private readonly platform:string;
  /** Spawner (replaceable by tests with a fake child process). */
  spawnProcess:(command:string,args:string[],options:SpawnOptions)=>ChildProcess=spawn;
  /**
   * stop(): EOF first; after graceMs the child gets kill() (SIGTERM on posix; on Windows a forced
   * termination, as before). posix only: still alive killMs later, it gets SIGKILL.
   */
  stopTimeouts={graceMs:5000,killMs:3000};
  /** nodeBinary: a command (as before) or a BotRuntime from voice-runtime.ts (posix: Electron as Node). */
  constructor(folder:string,script:string,crypt:BardBotSecretStore,nodeBinary:string|BotRuntime='node',onLost=()=>{},bridge:()=>{endpoint:string;diagnosticsDir:string}|null=()=>null,platform:string=process.platform){
    this.folder=folder;this.script=script;this.crypt=crypt;this.onLost=onLost;this.bridge=bridge;this.platform=platform;
    this.runtime=typeof nodeBinary==='string'?{command:nodeBinary,env:{}}:{command:nodeBinary.command,env:{...nodeBinary.env}};
  }
  /** Linux: refuse the basic_text/unknown secret backends (the token would only be obfuscated). */
  private secretPolicy(){
    // isEncryptionAvailable() FIRST: on Linux it initialises the store, and getSelectedStorageBackend()
    // reads 'unknown' until that has happened.
    let available=false;
    try{available=this.crypt.isEncryptionAvailable();}catch{}
    let backend:SecretBackend|undefined;
    if(this.platform!=='win32'){try{backend=this.crypt.getSelectedStorageBackend?.();}catch{backend='unknown';}}
    return secretStorePolicy(this.platform,backend,available);
  }
  private configPath(){return path.join(this.folder,'config.json');}
  private config():SavedConfig|null{
    try{
      const raw=JSON.parse(readFileSync(this.configPath(),'utf8'));
      if(!snowflake.test(raw.guildId)||!snowflake.test(raw.gmUserId)||typeof raw.botTokenEncrypted!=='string')return null;
      return raw;
    }catch{return null;}
  }
  status(){
    const cfg=this.config();
    return {application:'Bard',applicationId:cfg?.applicationId||'',configured:!!cfg,guildId:cfg?.guildId||'',gmUserId:cfg?.gmUserId||'',
      consentChannelId:cfg?.consentChannelId||'',botRunning:!!this.child,stopping:this.stopping,retrying:!!this.retry,
      state:this.state,participants:this.participants,consented:this.consented,setupRequired:!cfg,lastError:this.lastError,lastStop:this.lastStop,
      speechNote:speechEngineNote(this.platform),...this.secretStatus()};
  }
  /** Where the token is kept and, on Linux, why it cannot be stored (shown on the setup screen). */
  private secretStatus(){
    if(this.platform==='win32')return {secretNote:WINDOWS_TOKEN_NOTE,secretProblem:''};
    const policy=this.secretPolicy();
    return {secretNote:policy.note,secretProblem:policy.reason};
  }
  save(guildId:string,gmUserId:string,botToken?:string,consentChannelId?:string,applicationId?:string){
    if(this.child||this.retry)throw Error('Stop Bard before changing its Discord settings');
    if(!snowflake.test(guildId)||!snowflake.test(gmUserId))throw Error('Valid Discord server and GM IDs required');
    if(this.platform==='win32'){if(!this.crypt.isEncryptionAvailable())throw Error('Windows account encryption is unavailable; refusing to store a bot token');}
    else{const policy=this.secretPolicy();if(!policy.ok)throw Error(policy.reason);}
    const existing=this.config();
    const channel=consentChannelId??existing?.consentChannelId??'';
    if(channel&&!snowflake.test(channel))throw Error('Enter a valid Discord consent text channel ID');
    const appId=applicationId??existing?.applicationId??'';
    if(appId&&!snowflake.test(appId))throw Error('Enter a valid Discord application ID');
    if(botToken!==undefined&&botToken!==''&&(typeof botToken!=='string'||botToken.length<30||botToken.length>300||/\s/.test(botToken)))throw Error('Invalid bot token');
    const ciphertext=botToken?this.crypt.encryptString(botToken).toString('base64'):existing?.botTokenEncrypted;
    if(!ciphertext)throw Error('Enter the Discord bot token inside Gloam Chronicle');
    // posix: 0700 folder owned by this account. win32: plain mkdir as before.
    if(this.platform==='win32')mkdirSync(this.folder,{recursive:true});
    else ensurePrivateDir(this.folder,currentPlatform(this.platform));
    // Fresh randomly named 'wx' temporary (0600 always applies; a stale or planted .pending is never reused), then rename.
    writePrivateFileAtomic(this.configPath(),JSON.stringify({guildId,gmUserId,botTokenEncrypted:ciphertext,consentChannelId:channel,applicationId:appId},null,2));
    this.lastError='';
    return this.status();
  }
  start(){
    if(this.child)throw Error('Bard is already running');
    const cfg=this.config();
    if(!cfg)throw Error('Configure the Discord token and IDs in Gloam Chronicle first');
    if(!existsSync(this.script))throw Error('Voice gateway is not packaged at this location; reinstall Gloam Chronicle or run it from a full source checkout');
    if(this.platform==='win32'){if(!this.crypt.isEncryptionAvailable())throw Error('Windows account encryption unavailable');}
    else{const policy=this.secretPolicy();if(!policy.ok)throw Error(policy.reason);}
    let token:string;
    if(!cfg.applicationId||!snowflake.test(cfg.applicationId))throw Error('Enter your Discord application ID in the Bard settings first');
    try{token=this.crypt.decryptString(Buffer.from(cfg.botTokenEncrypted,'base64'));}
    catch{throw Error(this.platform==='win32'?'Could not unlock the stored Discord token for this Windows account'
      :'Could not unlock the stored Discord token with this desktop keyring (it may have changed). Re-enter the token in Gloam Chronicle and save.');}
    if(!token||token.length<30)throw Error('Stored bot token is invalid');
    // Credentials exist ONLY in the child environment and encrypted config. Never in logs or CLI arguments.
    const env={...Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^RAVENLOFT_BARD_/i.test(key))),
      ...this.runtime.env,
      NODE_PATH:[path.join(path.dirname(this.script),'vendor'),process.env.NODE_PATH||''].filter(Boolean).join(path.delimiter),
      DISCORD_TOKEN:token,DISCORD_CLIENT_ID:cfg.applicationId||'',DISCORD_GUILD_ID:cfg.guildId,DISCORD_GM_USER_ID:cfg.gmUserId,
      DISCORD_CONSENT_CHANNEL_ID:cfg.consentChannelId||'',RAVENLOFT_BARD_MANAGED:'1',
      // Always use the app's own settings folder, even when the voice bridge could not start.
      RAVENLOFT_BARD_PROFILE_DIR:this.folder,
      ...(()=>{const b=this.bridge();return b?{RAVENLOFT_BARD_ENDPOINT:b.endpoint,RAVENLOFT_BARD_DIAGNOSTICS_DIR:b.diagnosticsDir}:{};})()};
    const child=this.spawnProcess(this.runtime.command,[this.script],{windowsHide:true,stdio:['pipe','pipe','pipe'],shell:false,env,cwd:path.dirname(this.script)});
    if(this.retry)clearTimeout(this.retry);
    this.retry=null;this.child=child;this.lastError='';this.desired=true;
    if(child.stdout){
      createInterface({input:child.stdout}).on('line',line=>{
        if(this.child!==child||this.stopping||line.length>512)return;
        try{
          const event=JSON.parse(line);
          if(event?.type!=='bardbot-status'||!states.includes(event.state))return;
          const previous=this.state;
          this.state=event.state;
          if(this.state==='recording')this.lastStop=null;
          else if(typeof event.issue==='string'&&Object.hasOwn(issues,event.issue)&&(previous==='recording'||previous==='connecting'||previous==='waiting'))
            this.lastStop={at:Date.now(),issue:event.issue,message:issues[event.issue]};
          this.participants=this.safeCount(event.participants);
          this.consented=Math.min(this.participants,this.safeCount(event.consented));
          this.lastError=typeof event.issue==='string'&&Object.hasOwn(issues,event.issue)?issues[event.issue]:'';
          if(this.state==='idle')this.delay=5000;
          if(event.revoked===true&&this.armId!==null&&event.armId===this.armId){
            this.onLost();
            this.armId=null;
          }
        }catch{}
      });
    }
    child.stderr?.resume();
    child.stdin?.on('error',()=>{
      if(this.child!==child||this.stopping)return;
      // The child can no longer receive disarm requests.
      this.onLost();
      this.stop();
    });
    child.on('error',()=>{if(this.child===child&&!this.stopping)this.lastError='Could not start the local Bard process.';});
    child.on('close',(code)=>{
      if(this.child!==child)return;
      // posix: the bot could not load Discord's DAVE voice encryption module: restarting cannot fix that.
      // win32 is unchanged (the bot never exits 3 there; any exit restarts with backoff as before).
      if(!this.stopping&&this.platform!=='win32'&&code===DAVE_UNAVAILABLE_EXIT){this.lastError=DAVE_UNAVAILABLE_MESSAGE;this.desired=false;}
      if(!this.stopping&&!this.lastError)this.lastError='Bard exited unexpectedly. See '+(this.bridge()?.diagnosticsDir||'the local diagnostics folder')+' (bardbot-events.log).';
      if(!this.stopping&&this.state==='recording')this.lastStop={at:Date.now(),issue:'process-exit',message:'Bard exited unexpectedly while recording. It restarts automatically; then re-arm and run /bard-start again.'};
      if(this.stopping&&code!==0)this.lastError='Bard did not shut down cleanly. The transcript receiver is disarmed.';
      const interrupted=!this.stopping;
      this.child=null;this.stopping=false;this.state='offline';this.participants=0;this.consented=0;this.armId=null;
      if(interrupted)this.onLost();
      if(this.desired){
        this.retry=setTimeout(()=>{
          this.retry=null;
          try{this.start();}
          catch{this.lastError='Bard could not restart. Check the local settings and try again.';}
        },this.delay);
        this.retry.unref();
        this.delay=Math.min(this.delay*2,60000);
      }
    });
    return this.status();
  }
  private safeCount(value:unknown){
    return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=1000?value:0;
  }
  arm(sessionId:string,token:string,saveAudio=false){
    if(!/^[0-9a-f-]{36}$/i.test(sessionId)||!/^[\w-]{43}$/.test(token))throw Error('No valid active GM session');
    const armId=randomUUID();
    this.armId=this.send({type:'arm',sessionId,token,armId,saveAudio})?armId:null;
  }
  join(){
    if(this.state!=='idle'||!this.config()?.consentChannelId)throw Error('Bard must be idle with a consent channel configured');
    if(!this.send({type:'join'}))throw Error('Start the idle Bard bot first');
  }
  disarm(){this.armId=null;this.send({type:'disarm'});}
  private send(command:object){
    const input=this.child?.stdin;
    if(this.stopping||!input||!input.writable)return false;
    input.write(JSON.stringify(command)+'\n');
    return true;
  }
  stop(){
    this.desired=false;
    if(this.retry)clearTimeout(this.retry);
    this.retry=null;
    const child=this.child;
    if(child&&!this.stopping){
      this.stopping=true;
      child.stdin?.end();
      const alive=()=>this.child===child&&child.exitCode===null&&child.signalCode===null;
      let escalate:ReturnType<typeof setTimeout>|null=null;
      const deadline=setTimeout(()=>{
        if(alive()){
          try{child.kill();}catch{this.lastError='Could not stop Bard';}
          // posix: kill() is a SIGTERM the bot traps for its own shutdown; never let a hung shutdown keep it alive.
          if(this.platform!=='win32'){
            escalate=setTimeout(()=>{
              if(alive()){try{child.kill('SIGKILL');}catch{this.lastError='Could not stop Bard';}}
            },this.stopTimeouts.killMs);
            escalate.unref();
          }
        }
      },this.stopTimeouts.graceMs);
      deadline.unref();
      child.once('close',()=>{clearTimeout(deadline);if(escalate)clearTimeout(escalate);});
    }
    return this.status();
  }
  /** Resolves once the bot process has closed (at once when none runs), or after timeoutMs. */
  waitForExit(timeoutMs:number):Promise<void>{
    const child=this.child;
    if(!child)return Promise.resolve();
    return new Promise(resolve=>{
      const timer=setTimeout(resolve,timeoutMs);
      child.once('close',()=>{clearTimeout(timer);resolve();});
    });
  }
}
