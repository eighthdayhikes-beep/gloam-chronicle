'use strict';
// Bard. Explicit opt-in; no automatic join or recording. No private messages.
const path=require('node:path');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const crypto=require('node:crypto');
const readline=require('node:readline');
require('dotenv').config({path:path.join(__dirname,'.env'),quiet:true});
// Linux port task 4: posix-only rules (Whisper only, hard exit on shutdown, DAVE refusal). win32 is unchanged,
// including its pre-port load order: Discord and voice modules first, then diagnostics.
const posix=process.platform!=='win32';
let diagnostics=null;
function startDiagnostics(){
  diagnostics=require('./diagnostics.cjs');
  diagnostics.event('PROCESS_START');
  process.on('uncaughtExceptionMonitor',error=>diagnostics.event('FATAL_EXCEPTION',error));
  process.on('exit',code=>diagnostics.event('PROCESS_EXIT',{name:'Exit',code}));
}
// posix: voice/.env loaded first (pure JS) so a diagnostics folder set there is honoured; diagnostics then
// load before any native module so a missing one still leaves a log line.
if(posix)startDiagnostics();
const {Client,GatewayIntentBits,SlashCommandBuilder,REST,Routes,ChannelType,PermissionFlagsBits}=require('discord.js');
// posix: @discordjs/voice needs Discord's DAVE end-to-end encryption (native @snazzah/davey). A package
// staged for another platform cannot load: exit with fixed code 3 so the app explains it and does
// not restart in a loop.
if(posix){
  try{require('@snazzah/davey');}
  catch(error){diagnostics.event('DAVE_UNAVAILABLE',error);console.error('DAVE_UNAVAILABLE: Discord voice encryption module missing for this platform');process.exit(3);}
}
const {joinVoiceChannel,EndBehaviorType,entersState,VoiceConnectionStatus}=require('@discordjs/voice');
const prism=require('prism-media');
const {pcm48kStereoToWav16kMono,MAX_PCM_BYTES}=require('./audio.cjs');
const {ConsentGate,isVoiceRosterChange}=require('./safety.cjs');
const {acknowledgeJoin,respond}=require('./interaction-response.cjs');
if(!posix)startDiagnostics();
const {profileFallback,whisperPython}=require('./platform-dirs.cjs');
const stage=diagnostics.event;
const causeOf=typeof diagnostics.cause==='function'?diagnostics.cause:()=>'unspecified';
const cfg=process.env;
const managed=cfg.RAVENLOFT_BARD_MANAGED==='1';
const required=['DISCORD_TOKEN','DISCORD_CLIENT_ID','DISCORD_GUILD_ID','DISCORD_GM_USER_ID'];
if(!managed)required.push('RAVENLOFT_BARD_SESSION_ID','RAVENLOFT_BARD_VOICE_TOKEN');
const missing=required.filter(k=>!cfg[k]);
if(missing.length){console.error('Configuration incomplete (no Discord login): '+missing.join(', '));process.exit(2);}
if(!/^\d{15,22}$/.test(cfg.DISCORD_GM_USER_ID)||!/^\d{15,22}$/.test(cfg.DISCORD_GUILD_ID)||!/^\d{15,22}$/.test(cfg.DISCORD_CLIENT_ID))throw Error('Invalid Discord identifiers');
// Explicit local allowlist for a second guild. Never process commands in arbitrary servers.
// The Gloam Chronicle app passes its own loopback receiver and settings folder.
// When run by hand (npm run voice:start), it uses Gloam Chronicle's own profile folder and default receiver port.
const bardBotDir=(typeof cfg.RAVENLOFT_BARD_PROFILE_DIR==='string'&&path.isAbsolute(cfg.RAVENLOFT_BARD_PROFILE_DIR))
  ?cfg.RAVENLOFT_BARD_PROFILE_DIR
  :profileFallback(cfg);
// posix with no absolute home: refuse rather than read settings from the working directory.
if(!bardBotDir){console.error('No absolute settings folder (set RAVENLOFT_BARD_PROFILE_DIR or HOME)');process.exit(2);}
const testConfigPath=path.join(bardBotDir,'test-server.json');
let testGuildId=null;
try{
  const config=JSON.parse(fs.readFileSync(testConfigPath,'utf8'));
  if(/^\d{15,22}$/.test(config.guildId)&&config.guildId!==cfg.DISCORD_GUILD_ID)testGuildId=config.guildId;
}catch{}
const commandGuildIds=new Set([cfg.DISCORD_GUILD_ID,...(testGuildId?[testGuildId]:[])]);
const endpoint=/^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(cfg.RAVENLOFT_BARD_ENDPOINT||'')?cfg.RAVENLOFT_BARD_ENDPOINT:'http://127.0.0.1:38791';
let session=managed?null:{id:cfg.RAVENLOFT_BARD_SESSION_ID,token:cfg.RAVENLOFT_BARD_VOICE_TOKEN};
const policy=new ConsentGate();
const client=new Client({intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildVoiceStates]});
client.on('error',error=>{stage('DISCORD_CLIENT_ERROR',error);stop('Discord client error','discord-error');});
function gatewayUnavailable(){
  stage('DISCORD_GATEWAY_DISCONNECT');
  online=false;
  stop('Discord gateway disconnected','discord-disconnected');
}
client.on('shardDisconnect',gatewayUnavailable);
client.on('shardReconnecting',gatewayUnavailable);
client.on('shardResume',()=>{online=true;report('idle');});
// A fresh gateway IDENTIFY after an invalid session emits shardReady, not shardResume.
// Without this the bot can stay marked offline indefinitely after a reconnect.
client.on('shardReady',()=>{online=true;stage('DISCORD_GATEWAY_READY');report('idle');});
client.on('clientReady',()=>{online=true;report('idle');});
process.on('unhandledRejection',error=>{stage('UNHANDLED_REJECTION',error);stop('Unexpected asynchronous failure','async-failure');});
const commands=[
  new SlashCommandBuilder().setName('bard-status').setDescription('GM only: check Bard connection and session state'),
  new SlashCommandBuilder().setName('bard-start').setDescription('GM only: announce and start capture with previously agreed group'),
  new SlashCommandBuilder().setName('bard-request').setDescription('GM only: request informed voice consent in this text channel'),
  new SlashCommandBuilder().setName('bard-consent').setDescription('Consent to local Bard transcription during this session'),
  new SlashCommandBuilder().setName('bard-withdraw').setDescription('Revoke transcription consent and disconnect Bard'),
  new SlashCommandBuilder().setName('bard-join').setDescription('GM only: join a voice channel after everybody consents'),
  new SlashCommandBuilder().setName('bard-leave').setDescription('GM only: stop voice capture immediately')
].map(x=>x.toJSON());
let connection=null,channelId=null,whisper=null,joinAttempt=null,work=Promise.resolve(),queued=0,failures=0;
let asrEngine='idle';
let active=new Map(),speechDropped=0;
let heartbeatRunning=false,heartbeatPending=false;
let online=false,prompt=null,consentGuildId=null,voiceGuildId=null;
const CONSENT_WINDOW=5*60*1000;
function report(state=online?'idle':'offline',issue='',armId){
  if(!managed)return;
  const participants=prompt?.participants.length??policy.participantCount();
  const consented=prompt?prompt.participants.filter(id=>prompt.accepted.has(id)).length:policy.consentCount();
  process.stdout.write(JSON.stringify({type:'bardbot-status',state,issue,participants,consented,armId,revoked:!!armId})+'\n');
}
const MAX_QUEUED=40;
const WHISPER_LOAD_TIMEOUT=60000;
function roster(channel){
  if(!channel?.guild?.voiceStates?.cache)return null;
  const members=Array.from(channel.guild.voiceStates.cache.values()).filter(v=>v.channelId===channel.id&&v.id!==client.user?.id);
  // Fail closed if Discord identity/roster visibility is incomplete. Never infer missing consent.
  const users=members.map(v=>v.member?.user??client.users.cache.get(v.id));
  if(users.some(user=>!user))return null;
  return members.filter((_member,index)=>!users[index].bot).map(member=>member.id).sort();
}
async function bridge(scope,method,route,body=null,timeout=2500,captureSignal){
  if(!scope)return null;
  try{
    const deadline=AbortSignal.timeout(timeout);
    const signal=captureSignal?AbortSignal.any([deadline,captureSignal]):deadline;
    const r=await fetch(endpoint+route,{method,headers:{Authorization:'Bearer '+scope.token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal});
    return r.ok?await r.json():null;
  }catch{return null;}
}
async function ready(signal,scope=session){return (await bridge(scope,'GET','/bard/status?sessionId='+encodeURIComponent(scope?.id??''),null,2500,signal))?.ready===true;}
async function heartbeat(){
  heartbeatPending=true;
  if(heartbeatRunning)return;
  heartbeatRunning=true;
  try{
    while(heartbeatPending){
      heartbeatPending=false;
      const scope=session;
      if(!scope)continue;
      const state={sessionId:scope.id,connected:policy.joined&&!!connection,participants:policy.participantCount(),consented:policy.consentCount(),dropped:speechDropped};
      await bridge(scope,'POST','/bard/heartbeat',state);
    }
  }finally{heartbeatRunning=false;}
}
function closePrompt(current){
  if(!current)return;
  if(current.timeout)clearTimeout(current.timeout);
  if(current.message)void current.message.edit({content:current.priorAgreement?'Bard voice capture has ended. No audio is being received.':'Bard’s consent request has ended. The bot must receive a new request before joining again.',components:[]}).catch(()=>{});
}
function stop(reason,issue=''){
  const revoked=managed&&reason&&joinAttempt?session?.armId:undefined;
  // Say WHY capture ended, so the log never just stops without a reason.
  if(reason&&(joinAttempt||connection||prompt||policy.joined))stage('VOICE_STOPPED',undefined,issue||'unspecified');
  // Invalidate every queued and in-flight job before touching streams or Discord.
  policy.stop();
  consentGuildId=null;voiceGuildId=null;
  joinAttempt?.abort();
  joinAttempt=null;
  const previousPrompt=prompt;prompt=null;
  closePrompt(previousPrompt);
  failures=0;
  const old=connection;connection=null;channelId=null;
  for(const item of active.values()){
    for(const chunk of item.chunks)chunk.fill(0);
    item.chunks.length=0;item.bytes=0;
    try{item.stream.destroy();}catch{}
    try{item.decoder.destroy();}catch{}
  }
  active.clear();
  const worker=whisper;whisper=null;
  asrEngine='idle';
  worker?.close();
  if(old){try{old.destroy();}catch{}}
  if(reason)console.log('Bard stopped: '+reason);
  if(revoked)session=null;
  report(undefined,issue,revoked);
  void heartbeat();
}
let qwenRefusalLogged=false;
function asrWorkerScript(){
  // UserData-only opt-in. Unknown or corrupt profiles preserve Whisper.
  const file=path.join(bardBotDir,'asr-profile.json');
  try{
    const profile=JSON.parse(fs.readFileSync(file,'utf8'));
    // Qwen's llama-server is contained by a Windows Job object only: Linux/macOS use Whisper.
    if(profile?.engine==='qwen3-asr-1.7b-q8_0'&&posix){qwenRefusalLogged||stage('ASR_QWEN_UNSUPPORTED');qwenRefusalLogged=true;return 'transcriber.py';}
    if(profile?.engine==='qwen3-asr-1.7b-q8_0'&&fs.existsSync(path.join(__dirname,'asr-qwen.py')))
      return 'asr-qwen.py';
  }catch{}
  return 'transcriber.py';
}
function makeWhisper(){
  const selected=asrWorkerScript();
  // win32: WHISPER_PYTHON or %LOCALAPPDATA%/Ravenloft/voice-python. posix: absolute WHISPER_PYTHON (the app always
  // passes one) or <XDG data>/Ravenloft/voice-python/bin/python3.
  const python=whisperPython(cfg,process.platform);
  if(!python||!fs.existsSync(python))throw Error('Local offline faster-whisper runtime missing');
  // ELECTRON_RUN_AS_NODE (posix: the bot runs on Electron as Node) must never reach Python or its children.
  const workerEnv=Object.fromEntries(Object.entries(cfg).filter(([key])=>
    !/^DISCORD_|^RAVENLOFT_BARD_|^ELECTRON_RUN_AS_NODE$/i.test(key)));
  // The worker reads the GM's campaign name dictionary from THIS app's settings folder.
  workerEnv.RAVENLOFT_ASR_VOCABULARY=path.join(bardBotDir,'asr-vocabulary.json');
  const child=spawn(python,['-u',path.join(__dirname,selected)],{stdio:['pipe','pipe','pipe'],windowsHide:true,env:{...workerEnv,PYTHONUNBUFFERED:'1',PYTHONIOENCODING:'utf-8'}});
  const requests=new Map();
  let init=false,started=false,finishInit,rejectInit;
  const loaded=new Promise((resolve,reject)=>{finishInit=resolve;rejectInit=reject;});
  const loadTimer=setTimeout(()=>{
    stage('WHISPER_LOAD_TIMEOUT');
    rejectInit(Error('Whisper startup timed out'));
  },WHISPER_LOAD_TIMEOUT);
  const reader=readline.createInterface({input:child.stdout});
  reader.on('line',line=>{
    let msg;try{msg=JSON.parse(line);}catch{console.error('Whisper protocol error');return;}
    if(!msg||typeof msg!=='object')return;
    if(!init){
      init=true;started=msg.ready===true;clearTimeout(loadTimer);
      asrEngine=msg.ready===true?(typeof msg.engine==='string'?msg.engine:'faster-whisper'):'unavailable';
      stage(msg.ready===true?(selected==='asr-qwen.py'?(asrEngine==='qwen3-asr-1.7b-q8_0'?'ASR_QWEN_READY':'ASR_WHISPER_FALLBACK_READY'):'WHISPER_READY'):'WHISPER_MODEL_FAILED');
      msg.ready===true?finishInit(true):rejectInit(Error('Local speech model could not load'));
      return;
    }
    const request=requests.get(msg.id);if(!request)return;
    requests.delete(msg.id);clearTimeout(request.timer);
    msg.error?request.reject(Error('Whisper processing failed')):request.resolve(typeof msg.text==='string'?msg.text:'');
  });
  // Never log raw PCM, transcripts, tokens, or private message content.
  child.stderr.on('data',()=>{});
  function workerFailed(){
    clearTimeout(loadTimer);
    rejectInit(Error('Whisper offline'));
    // Before the model is ready, connectVoice handles the failure (and may retry once).
    if(whisper?.child===child&&started)stop('Offline transcriber stopped','asr-stopped');
  }
  child.on('error',error=>{stage('WHISPER_PROCESS_ERROR',error);workerFailed();});
  child.stdin.on('error',error=>{stage('WHISPER_PIPE_ERROR',error);workerFailed();});
  child.on('close',(code,signal)=>{
    stage('WHISPER_PROCESS_EXIT',{name:signal||'Normal',code:code??'UNKNOWN'});
    workerFailed();
  });
  return {
    child,loaded,
    transcribe:async wav=>{
      await loaded;
      const id=crypto.randomUUID();
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{requests.delete(id);reject(Error('Whisper timed out'));try{child.kill();}catch{}},120000);
        requests.set(id,{resolve,reject,timer});
        child.stdin.write(JSON.stringify({kind:'wav',id,data:wav.toString('base64')})+'\n');
      });
    },
    close:()=>{
      clearTimeout(loadTimer);
      rejectInit(Error('Capture stopped'));
      reader.close();
      for(const request of requests.values()){clearTimeout(request.timer);request.reject(Error('Capture stopped'));}
      requests.clear();
      try{child.kill();}catch{}
    }
  };
}
// A missing Whisper runtime has its own fixed issue so the GM sees what to fix; anything else stays join-failed.
// posix only: a missing Whisper Python gets its own issue. win32 keeps 'join-failed' as before the port.
function joinIssue(error){return posix&&causeOf(error)==='asr-runtime-missing'?'asr-runtime-missing':'join-failed';}
function participantLabel(user,discordName){
  const file=path.join(bardBotDir,'speaker-map.json');
  try{
    const settings=JSON.parse(fs.readFileSync(file,'utf8'));
    const alias=settings?.speakers?.[user];
    if(typeof alias==='string'&&alias.length<=64&&/^[\\p{L}\\p{N}][\\p{L}\\p{N}\\s'.’,-]{1,63}$/u.test(alias)){
      return discordName.slice(0,28)+' (playing '+alias.slice(0,55)+')';
    }
  }catch{}
  return discordName.slice(0,100);
}
function queueSpeech(user,pcm,observedAt,generation){
  if(!policy.allows(user,generation)){pcm.fill(0);return;}
  if(queued>=MAX_QUEUED){speechDropped++;pcm.fill(0);console.error('Audio backpressure: speech segment dropped');return;}
  queued++;
  const signal=joinAttempt.signal;
  const scope=session;
  work=work.catch(()=>{}).then(async()=>{
    try{
      if(!policy.allows(user,generation)||!await ready(signal,scope)||!policy.allows(user,generation))return;
      const wav=pcm48kStereoToWav16kMono(pcm);
      pcm.fill(0);
      try{
        if(!policy.allows(user,generation)||!whisper)return;
        const text=(await whisper.transcribe(wav)).trim();
        if(!scope||!text||!policy.allows(user,generation)||!await ready(signal,scope))return;
        const label=client.guilds.cache.get(voiceGuildId||cfg.DISCORD_GUILD_ID)?.members.cache.get(user)?.displayName||client.users.cache.get(user)?.globalName||client.users.cache.get(user)?.username||('Speaker '+user.slice(-5));
        // Only submit after repeated consent, roster and GM-receiver validation.
        if(!policy.allows(user,generation))return;
        const payload={sessionId:scope.id,speaker:participantLabel(user,label),text,observedAt,consentAcknowledged:true};
        if(scope.saveAudio){
          payload.audioWav=wav.toString('base64');
          payload.audioConsentAcknowledged=true;
        }
        const result=await bridge(scope,'POST','/bard/transcript',payload,6000,signal);
        if(!result?.ok&&policy.allows(user,generation))stop('Private journal receiver unavailable','receiver-unavailable');
      }finally{wav.fill(0);}
    }catch(error){
      if(policy.allows(user,generation)){failures++;stage('WHISPER_TRANSCRIPTION_ERROR',error);if(failures>=3)stop('Repeated local transcription errors','asr-errors');}
    }finally{pcm.fill(0);queued--;}
  });
}
function listen(conn,channel){
  conn.receiver.speaking.on('start',user=>{
    if(connection!==conn||!policy.joined||active.has(user))return;
    const ids=roster(channel);
    if(!ids||!policy.roster(ids)){stop('Consent or participant roster changed','roster-changed');return;}
    const generation=policy.generation;
    if(!policy.allows(user,generation))return;
    let stream,decoder;
    try{
      decoder=new prism.opus.Decoder({rate:48000,channels:2,frameSize:960});
      stream=conn.receiver.subscribe(user,{end:{behavior:EndBehaviorType.AfterSilence,duration:1500}});
    }catch(error){
      decoder?.destroy();
      stage('AUDIO_SUBSCRIPTION_FAILED',error);
      stop('Discord audio decoder unavailable','audio-decoder');
      return;
    }
    const state={stream,decoder,chunks:[],bytes:0,observedAt:Date.now(),generation,closed:false};
    active.set(user,state);
    // Preserve short combat calls such as "Yes!", but reject tiny noise fragments.
    const minBytes=48000*2*2/4; // 250 ms of decoded 48 kHz stereo PCM
    function flush(){
      if(state.bytes>=minBytes&&policy.allows(user,generation)){
        queueSpeech(user,Buffer.concat(state.chunks),state.observedAt,generation);
        return true;
      }
      return false;
    }
    function clearChunks(){
      for(const chunk of state.chunks)chunk.fill(0);
      state.chunks.length=0;
      state.bytes=0;
    }
    function cleanup(){
      if(state.closed)return;
      state.closed=true;
      if(active.get(user)===state)active.delete(user);
      clearChunks();
      stream.unpipe(decoder);
      stream.destroy();
      decoder.destroy();
    }
    function finish(reason='normal'){
      if(state.closed)return;
      const recovered=flush();
      if(reason!=='normal'){
        if(recovered)stage('AUDIO_FRAGMENT_RECOVERED');
        else{speechDropped++;stage('AUDIO_FRAGMENT_DISCARDED');}
      }
      cleanup();
    }
    decoder.on('data',block=>{
      if(state.closed||!policy.allows(user,generation))return;
      if(!Buffer.isBuffer(block)||block.length%4){finish('invalid-pcm');return;}
      // Split a very long uninterrupted speech stream instead of dropping it entirely.
      if(state.bytes+block.length>MAX_PCM_BYTES){
        if(flush())stage('AUDIO_SEGMENT_SPLIT');
        else{speechDropped++;stage('AUDIO_FRAGMENT_DISCARDED');}
        clearChunks();
        state.observedAt=Date.now();
      }
      if(block.length>MAX_PCM_BYTES){finish('oversize-pcm');return;}
      state.chunks.push(block);state.bytes+=block.length;
    });
    decoder.on('end',()=>finish());
    decoder.on('error',error=>{stage('AUDIO_DECODER_ERROR',error);finish('decoder-error');});
    stream.on('error',error=>{stage('AUDIO_STREAM_ERROR',error);finish('stream-error');});
    // Close without an end event can still contain valid decoded speech.
    decoder.once('close',()=>finish('decoder-closed'));
    stream.once('close',()=>finish('stream-closed'));
    stream.pipe(decoder);
  });
}
client.on('voiceStateUpdate',(before,after)=>{
  if(!channelId)return;
  if(before.id===client.user?.id||after.id===client.user?.id){
    if(before.channelId===channelId&&after.channelId!==channelId)stop('Bard was moved or disconnected','voice-lost');
    return;
  }
  // Mute, deaf, video and stream status changes are NOT roster changes.
  if(!isVoiceRosterChange(before,after,channelId))return;
  // Actual channel entry/exit is safety-relevant even if everyone consented.
  stop('Voice channel roster changed; GM must review consent and rejoin','roster-changed');
});
async function connectVoice(channel,participants,attempt,priorAgreement=false){
  const scope=session;
  channelId=channel.id;voiceGuildId=channel.guild.id;
  if(!await ready(attempt.signal,scope))throw Error('Receiver unavailable');
  attempt.signal.throwIfAborted();
  report('connecting');
  stage(asrWorkerScript()==='asr-qwen.py'?'ASR_QWEN_LOADING':'WHISPER_LOADING');
  whisper=makeWhisper();
  try{await whisper.loaded;}
  catch(error){
    // One automatic retry when only the local speech model failed to load.
    attempt.signal.throwIfAborted();
    const why=causeOf(error);
    if(!['asr-timeout','asr-failed','asr-offline'].includes(why))throw error;
    stage('ASR_LOAD_RETRY',undefined,why);
    try{whisper?.close();}catch{}
    whisper=makeWhisper();
    await whisper.loaded;
  }
  if(!await ready(attempt.signal,scope))throw Error('Receiver unavailable');
  attempt.signal.throwIfAborted();
  if(roster(channel)?.join(',')!==participants.join(','))throw Error('Voice roster changed');
  stage('VOICE_CONNECTION_START');
  const joined=joinVoiceChannel({channelId:channel.id,guildId:channel.guild.id,adapterCreator:channel.guild.voiceAdapterCreator,selfDeaf:false,selfMute:true});
  connection=joined;
  joined.on('error',error=>{if(connection===joined){stage('VOICE_CONNECTION_ERROR',error);stop('Discord voice connection failed','join-failed');}});
  joined.on('stateChange',(_old,current)=>{
    if(connection!==joined)return;
    const disconnected=[VoiceConnectionStatus.Disconnected,VoiceConnectionStatus.Destroyed].includes(current.status);
    if(disconnected||(policy.joined&&current.status!==VoiceConnectionStatus.Ready)){
      stage('VOICE_CONNECTION_LOST');
      stop('Discord voice connection lost','voice-lost');
    }
  });
  await entersState(joined,VoiceConnectionStatus.Ready,AbortSignal.any([attempt.signal,AbortSignal.timeout(20000)]));
  stage('VOICE_CONNECTION_READY');
  if(!await ready(attempt.signal,scope))throw Error('Receiver unavailable');
  attempt.signal.throwIfAborted();
  const fresh=roster(channel);
  if(!fresh||(!priorAgreement&&!policy.canJoin(fresh))||fresh.join(',')!==participants.join(',')||joined.state.status!==VoiceConnectionStatus.Ready)throw Error('Conditions changed during connection');
  if(priorAgreement)policy.joinWithPriorAgreement(fresh);
  else policy.join(fresh);
  stage('CONSENT_GATES_PASSED');
  listen(joined,channel);
  report('recording');
  void heartbeat();
}

// Alternative to repeated Discord buttons when the group agreed in advance.
// Start is GM-only, visibly announced, and never automatic.
async function startWithPriorAgreement(interaction,attempt){
  const guild=client.guilds.cache.get(interaction.guildId);
  const channel=interaction.member?.voice?.channel;
  const destination=interaction.channel;
  if(!guild||!channel||channel.guild?.id!==guild.id||!roster(channel)?.includes(cfg.DISCORD_GM_USER_ID))
    return await respond(interaction,'Join a voice channel in this server as GM before starting capture.',true);
  if(destination?.type!==ChannelType.GuildText||destination.guildId!==guild.id||typeof destination.send!=='function')
    return await respond(interaction,'Run /bard-start in a server text channel where Bard can post a recording notice.',true);
  if(!session||!await ready(attempt.signal))
    return await respond(interaction,'Start a Bard session and arm the receiver in Gloam Chronicle before capture.',true);
  const participants=roster(channel);
  if(!participants||!participants.length)return await respond(interaction,'Voice participant list unavailable; refusing capture.',true);
  attempt.signal.throwIfAborted();
  const announcement=session.saveAudio
    ? 'Bard is starting local transcription AND saving audio clips in this voice channel for the GM’s private journal. The GM has confirmed the group discussed this in advance. Anyone may use /bard-withdraw or ask the GM to stop. No recording resumes automatically after a roster change.'
    : 'Bard is starting local voice transcription for the GM’s private Gloam Chronicle journal. The GM has confirmed the group discussed this in advance. Anyone may use /bard-withdraw or ask the GM to stop. No recording resumes automatically after a roster change.';
  const message=await destination.send({content:announcement,allowedMentions:{parse:[]}});
  attempt.signal.throwIfAborted();
  if(roster(channel)?.join(',')!==participants.join(','))throw Error('Voice roster changed during announcement');
  policy.stop();
  consentGuildId=guild.id;
  prompt={priorAgreement:true,message,participants,channel,accepted:new Set()};
  await connectVoice(channel,participants,attempt,true);
  return await respond(interaction,'Bard joined and announced '+(session.saveAudio?'transcription with saved clips.':'local transcription.')+' Use /bard-leave or /bard-withdraw to stop.',true);
}
async function promptForConsent(context={}){
  if(!online||!session||joinAttempt)return false;
  const scope=session;
  const requestGuildId=context.guildId||cfg.DISCORD_GUILD_ID;
  if(!commandGuildIds.has(requestGuildId))return false;
  const guild=client.guilds.cache.get(requestGuildId);
  const target=guild?.voiceStates.cache.get(cfg.DISCORD_GM_USER_ID)?.channelId;
  const channel=client.channels.cache.get(target);
  const participants=roster(channel);
  if(!participants?.includes(cfg.DISCORD_GM_USER_ID)||channel.type!==ChannelType.GuildVoice||channel.guild.id!==requestGuildId){
    report('idle','gm-not-in-voice');
    return false;
  }
  policy.stop();
  const attempt=joinAttempt=new AbortController();
  channelId=channel.id;
  consentGuildId=requestGuildId;
  const request=prompt={id:crypto.randomUUID(),participants,channel,accepted:new Set(),attempt,message:null,joining:false};
  report('waiting');
  request.timeout=setTimeout(()=>stop('Consent request expired','consent-expired'),CONSENT_WINDOW);
  try{
    if(!await ready(attempt.signal,scope))throw Error('Receiver unavailable');
    attempt.signal.throwIfAborted();
    const destination=context.textChannel||await client.channels.fetch(cfg.DISCORD_CONSENT_CHANNEL_ID);
    attempt.signal.throwIfAborted();
    if(destination?.type!==ChannelType.GuildText||destination.guildId!==requestGuildId)throw Error('Invalid consent channel');
    request.consentChannelId=destination.id||cfg.DISCORD_CONSENT_CHANNEL_ID;
    request.message=await destination.send({
      content:scope.saveAudio
        ? 'The GM requested local voice transcription and saved audio clips by Bard for the folks in their voice channel. The GM can replay your clips alongside the transcript in their private Gloam Chronicle journal. If you are in that channel and agree to both transcription and saving clips, choose Consent. Choose Withdraw at any time to stop future capture. Ask the GM to delete earlier entries and clips if desired.'
        : 'The GM requested local voice transcription by Bard for the folks in their voice channel. If you are in that channel and agree, choose Consent. Choose Withdraw at any time to stop. The transcript stays in the GM’s private Gloam Chronicle journal.',
      allowedMentions:{parse:[]},
      components:[{type:1,components:[
        {type:2,style:1,label:'Consent',custom_id:'bard:consent:'+request.id},
        {type:2,style:4,label:'Withdraw',custom_id:'bard:withdraw:'+request.id}
      ]}]
    });
    if(prompt!==request){closePrompt(request);return false;}
    return true;
  }catch(error){
    if(prompt===request){stage('CONSENT_PROMPT_FAILED',error);stop('Consent request could not be posted','prompt-failed');}
    return false;
  }
}
async function handleConsentButton(interaction){
  const [prefix,action,id]=interaction.customId.split(':');
  if(prefix!=='bard'||!['consent','withdraw'].includes(action))return;
  const request=prompt;
  const user=interaction.user.id;
  if(!request||id!==request.id||interaction.message.id!==request.message?.id||
    interaction.guildId!==request.channel.guild.id||interaction.channelId!==request.consentChannelId||!request.participants.includes(user)){
    return await respond(interaction,'This request is unavailable for you. Ask the GM for a fresh request.',true);
  }
  if(action==='withdraw'){
    stop('Participant withdrew consent','consent-withdrawn');
    return await respond(interaction,'Consent withdrawn. The Bard has stopped capture.',true);
  }
  await respond(interaction,'Consent received for this request. Use Withdraw to revoke it at any time.',true);
  if(prompt!==request||request.joining)return;
  const current=roster(request.channel);
  if(!current||current.join(',')!==request.participants.join(',')){
    stop('Voice channel roster changed','roster-changed');
    return;
  }
  request.accepted.add(user);
  policy.consent(user);
  report('waiting');
  if(!policy.canJoin(current))return;
  request.joining=true;
  clearTimeout(request.timeout);
  try{await connectVoice(request.channel,current,request.attempt);}
  catch(error){
    if(prompt===request){stage('JOIN_COMMAND_FAILED',error,causeOf(error));stop('Could not establish permitted voice capture',joinIssue(error));}
  }
}
client.on('interactionCreate',async interaction=>{
  stage('INTERACTION_RECEIVED');
  if(!commandGuildIds.has(interaction.guildId)){stage('INTERACTION_GUILD_NOT_ALLOWED');return;}
  if(interaction.isButton?.()){
    try{await handleConsentButton(interaction);}catch(error){stage('DISCORD_COMMAND_FAILED',error);}
    return;
  }
  if(!interaction.isChatInputCommand())return;
  const name=interaction.commandName;
  let attempt;
  try{
    if(name==='bard-status'){
      if(interaction.user.id!==cfg.DISCORD_GM_USER_ID)return await respond(interaction,'Only the GM can view Bard status.',true);
      const current=policy.joined?'recording':joinAttempt?'connecting':session?'armed':'idle';
      return await respond(interaction,'Bard Discord: '+(online?'connected':'reconnecting')+'. Receiver: '+current+'. Speech model: '+asrEngine+'.',true);
    }
    if(name==='bard-start'){
      if(interaction.user.id!==cfg.DISCORD_GM_USER_ID)return await respond(interaction,'Only the GM can start voice capture.',true);
      if(!online||!session)return await respond(interaction,'Start a Bard session and arm the receiver in Gloam Chronicle first.',true);
      if(joinAttempt||policy.joined)return await respond(interaction,'Bard is already joining or recording. Use /bard-leave before a new start.',true);
      joinAttempt=attempt=new AbortController();
      await acknowledgeJoin(interaction);
      stage('JOIN_COMMAND_ACKNOWLEDGED');
      return await startWithPriorAgreement(interaction,attempt);
    }
    if(name==='bard-request'){
      if(interaction.user.id!==cfg.DISCORD_GM_USER_ID)return await respond(interaction,'Only the GM can request voice consent.',true);
      if(!online||!session)return await respond(interaction,'Start a Bard session and arm the receiver in Gloam Chronicle first.',true);
      if(joinAttempt||policy.joined)return await respond(interaction,'A voice request is already active. Use /bard-leave to stop it before starting another.',true);
      if(interaction.channel?.type!==ChannelType.GuildText)return await respond(interaction,'Run this command in a server text channel.',true);
      await acknowledgeJoin(interaction);
      const posted=await promptForConsent({guildId:interaction.guildId,textChannel:interaction.channel});
      return await respond(interaction,posted?'Consent buttons posted here. Everyone in your voice channel, including the GM, must consent before capture starts.':'Unable to post consent request. Check that you are in voice and that Bard can post messages here.',true);
    }
    if(name==='bard-consent'){
      if(!session||session.saveAudio||prompt)return await respond(interaction,'Use the current consent buttons or ask your GM to arm Bard.',true);
      if(consentGuildId&&consentGuildId!==interaction.guildId)return await respond(interaction,'A consent request is active in the other server. Ask the GM to stop it first.',true);
      if(!consentGuildId)consentGuildId=interaction.guildId;
      policy.consent(interaction.user.id);return await respond(interaction,'Consent noted for this session only. Use /bard-withdraw to revoke. No audio is captured unless the GM explicitly joins.',true);
    }
    if(name==='bard-withdraw'){
      if(consentGuildId&&consentGuildId!==interaction.guildId)return await respond(interaction,'Consent is being managed in the other server.',true);
      if(prompt&&!prompt.participants.includes(interaction.user.id))return await respond(interaction,'You are outside the current request.',true);
      stop('Participant withdrew consent','consent-withdrawn');
      return await respond(interaction,'Consent withdrawn and recording stopped. Ask the GM to delete earlier transcript entries if desired.',true);
    }
    if(!['bard-join','bard-leave'].includes(name))return;
    if(interaction.user.id!==cfg.DISCORD_GM_USER_ID)return await respond(interaction,'Only your GM can activate Bard.',true);
    if(name==='bard-leave'){stop('GM requested disconnect','gm-stopped');return await respond(interaction,'Bard left the voice channel. Recording is stopped. All consent grants were cleared.');}
    if(session?.saveAudio)return await respond(interaction,'Use /bard-request in a text channel for saved-audio consent, or Join my voice channel in Gloam Chronicle if a consent channel is configured.',true);
    if(joinAttempt)return await respond(interaction,'Bard is connecting or connected. Use /bard-leave to cancel or disconnect.',true);
    if(managed&&(!online||!session))return await respond(interaction,'Start a Bard session and arm the receiver first.',true);
    // Reserve the attempt synchronously, before even awaiting Discord's acknowledgement.
    joinAttempt=attempt=new AbortController();
    // Discord must receive an interaction acknowledgement in 3s. Whisper startup
    // and DAVE voice connection may take much longer than that.
    await acknowledgeJoin(interaction);
    stage('JOIN_COMMAND_ACKNOWLEDGED');
    attempt.signal.throwIfAborted();
    const channel=interaction.member?.voice?.channel;
    if(!channel||channel.guild?.id!==interaction.guildId||!commandGuildIds.has(channel.guild.id))return await respond(interaction,'GM must be in this server’s voice channel.');
    if(consentGuildId&&consentGuildId!==interaction.guildId)return await respond(interaction,'Consent was given in the other server. Stop capture and gather fresh consent here.',true);
    const participants=roster(channel);
    if(!participants||!participants.includes(cfg.DISCORD_GM_USER_ID)||!policy.canJoin(participants))return await respond(interaction,'Not joining: every current channel participant must individually run /bard-consent in Discord.');
    await connectVoice(channel,participants,attempt);
    return await respond(interaction,'Bard joined visibly for consented, local transcription. He will not speak or make game decisions. /bard-leave or /bard-withdraw stops capture.');
  }catch(error){
    stage(attempt?'JOIN_COMMAND_FAILED':'DISCORD_COMMAND_FAILED',error,attempt?causeOf(error):undefined);
    if(attempt&&joinAttempt===attempt)stop('Could not establish permitted voice capture',joinIssue(error));
    try{return await respond(interaction,attempt
      ? 'Bard could not start or the join was cancelled. Check the GM receiver and consent status.'
      : 'Bard could not process this command. Check the Gloam Chronicle bot status.',true);}
    catch(error){stage('DISCORD_COMMAND_FAILED',error);}
  }finally{
    if(attempt&&joinAttempt===attempt&&!policy.joined){joinAttempt=null;channelId=null;}
  }
});
// Guild command updates can take tens of seconds due to Discord rate limits.
// Never block the Gateway login or interaction acknowledgements on registration.
async function registerCommands(){
  stage('REGISTERING_COMMANDS');
  const rest=new REST({version:'10'}).setToken(cfg.DISCORD_TOKEN);
  for(const guildId of commandGuildIds){
    try{
      const route=Routes.applicationGuildCommands(cfg.DISCORD_CLIENT_ID,guildId);
      const existing=await rest.get(route);
      if(!Array.isArray(existing))throw Error('Discord returned an invalid command list');
      for(const definition of commands){
        const prev=existing.find(c=>c.name===definition.name);
        if(prev&&prev.description===definition.description&&
          (prev.type||1)===(definition.type||1)&&
          JSON.stringify(prev.options||[])===JSON.stringify(definition.options||[])&&
          (prev.default_member_permissions??null)===(definition.default_member_permissions??null))continue;
        if(prev)await rest.patch(Routes.applicationGuildCommand(cfg.DISCORD_CLIENT_ID,guildId,prev.id),{body:definition});
        else await rest.post(route,{body:definition});
      }
      stage(guildId===cfg.DISCORD_GUILD_ID?'COMMANDS_REGISTERED':'TEST_COMMANDS_REGISTERED');
    }catch(error){
      stage(guildId===cfg.DISCORD_GUILD_ID?'COMMAND_REGISTRATION_FAILED':'TEST_COMMAND_REGISTRATION_FAILED',error);
      console.error('Bard could not update guild slash commands. Check Discord app installation permissions.');
    }
  }
}
async function boot(){
  stage('DISCORD_LOGIN_START');
  await client.login(cfg.DISCORD_TOKEN);
  stage('DISCORD_IDLE_CONNECTED');
  // Do not wait for REST registration to finish before accepting slash commands.
  void registerCommands().catch(error=>stage('COMMAND_REGISTRATION_FAILED',error));
  try{
    const application=await client.application.fetch();
    stage(application?.interactionsEndpointURL?'INTERACTIONS_WEBHOOK_CONFIGURED':'INTERACTIONS_GATEWAY_MODE');
  }catch(error){stage('INTERACTIONS_MODE_LOOKUP_FAILED',error);}
  client.on('raw',packet=>{if(packet?.t==='INTERACTION_CREATE')stage('INTERACTION_GATEWAY_RAW');});
  // Verify both application identity and target-server membership, not merely a
  // successful Discord gateway login / command registration.
  stage(client.application?.id===cfg.DISCORD_CLIENT_ID?'APPLICATION_ID_MATCH':'APPLICATION_ID_MISMATCH');
  const guild=client.guilds.cache.get(cfg.DISCORD_GUILD_ID);
  stage(guild?'TARGET_GUILD_PRESENT':'TARGET_GUILD_MISSING');
  if(testGuildId)stage(client.guilds.cache.has(testGuildId)?'TEST_GUILD_PRESENT':'TEST_GUILD_MISSING');
  if(guild){
    try{
      const member=await guild.members.fetch(cfg.DISCORD_GM_USER_ID);
      stage('GM_MEMBER_PRESENT');
      stage(member.permissions.has(PermissionFlagsBits.Administrator)?'GM_HAS_ADMIN':'GM_NOT_ADMIN');
    }catch{stage('GM_MEMBER_NOT_VERIFIED');}
    try{
      const current=await new REST({version:'10'}).setToken(cfg.DISCORD_TOKEN)
        .get(Routes.applicationGuildCommands(cfg.DISCORD_CLIENT_ID,cfg.DISCORD_GUILD_ID));
      stage(Array.isArray(current)&&commands.every(c=>current.some(item=>item.name===c.name))?'COMMANDS_PRESENT':'COMMANDS_MISSING');
      if(Array.isArray(current)&&current.some(c=>commands.some(x=>x.name===c.name)&&c.default_member_permissions==='0'))stage('COMMAND_DEFAULT_DENIED');
    }catch{stage('COMMAND_FETCH_FAILED');}
  }
  console.log('Bard online: IDLE. Must obtain fresh consent and GM /bard-join to record.');
  await heartbeat();
  const checkReceiver=async()=>{
    const attempt=joinAttempt;
    if(attempt&&channelId){
      const users=roster(client.channels.cache.get(channelId));
      if(!users||(policy.joined&&!policy.roster(users))||(prompt&&users.join(',')!==prompt.participants.join(',')))stop('Consent or participant roster changed','roster-changed');
      else if(!await ready(attempt.signal)&&joinAttempt===attempt)stop('Receiver state changed','receiver-disarmed');
    }
    await heartbeat();
    setTimeout(checkReceiver,2000).unref();
  };
  setTimeout(checkReceiver,2000).unref();
}
let shuttingDown=false;
async function shutdown(label,code=0){
  // posix: a repeated signal while shutting down is ignored (and not logged again).
  if(posix&&shuttingDown)return;
  stage(label);
  if(posix){
    // posix: a SIGTERM lands here; a hung client.destroy() must never keep the token's gateway session alive.
    shuttingDown=true;
    const hardExit=setTimeout(()=>process.exit(code),3000);
    hardExit.unref?.();
  }
  stop('Shutdown','shutdown');
  try{await client.destroy();}finally{process.exit(code);}
}
boot().catch(error=>{stage('BOT_STARTUP_FAILED',error);void shutdown('STARTUP_ABORTED',1);});
process.on('SIGINT',()=>void shutdown('PROCESS_SIGINT'));
process.on('SIGTERM',()=>void shutdown('PROCESS_SIGTERM'));
if(managed){
  // Windows force-terminates Node on child.kill(); posix sends SIGTERM (handled above, with a hard exit).
  // EOF lets the gateway stop its worker first.
  const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  input.on('line',line=>{
    if(line.length>1024)return;
    let command;
    try{command=JSON.parse(line);}catch{return;}
    if(command?.type==='arm'&&/^[0-9a-f-]{36}$/i.test(command.sessionId)&&/^[\w-]{43}$/.test(command.token)&&/^[0-9a-f-]{36}$/i.test(command.armId)){
      stop('');
      session={id:command.sessionId,token:command.token,armId:command.armId,saveAudio:command.saveAudio===true};
      void heartbeat();
    }else if(command?.type==='disarm'){
      stop('Gloam Chronicle stopped capture','app-stopped');
      session=null;
    }else if(command?.type==='join'){
      void promptForConsent();
    }
  });
  input.once('close',()=>void shutdown('PARENT_DISCONNECTED'));
}
