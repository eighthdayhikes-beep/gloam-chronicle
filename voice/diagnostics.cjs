'use strict';
// Process-stage diagnostics only. Never record transcripts, audio, user IDs,
// guild IDs, command arguments, secrets, arbitrary exception messages or stacks.
const fs=require('node:fs');
const path=require('node:path');
const {diagnosticsFallback}=require('./platform-dirs.cjs');
const posix=process.platform!=='win32';
// Windows fallback: %LOCALAPPDATA%\Ravenloft-diagnostics as before. posix fallback:
// <XDG state>/ravenloft-living-chronicle/diagnostics, or none (logging skipped) without an absolute home.
const directory=process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR&&path.isAbsolute(process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR)
  ?process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR
  :diagnosticsFallback();
const logfile=directory?path.join(directory,'bardbot-events.log'):'';
const maxBytes=256*1024;
const stages=new Set([
  'PROCESS_START','PROCESS_EXIT','FATAL_EXCEPTION','DISCORD_CLIENT_ERROR','DISCORD_GATEWAY_DISCONNECT',
  'UNHANDLED_REJECTION','WHISPER_LOAD_TIMEOUT','WHISPER_READY','WHISPER_MODEL_FAILED','WHISPER_PROCESS_ERROR',
  'WHISPER_PIPE_ERROR','WHISPER_PROCESS_EXIT','WHISPER_TRANSCRIPTION_ERROR','AUDIO_SUBSCRIPTION_FAILED',
  'AUDIO_SEGMENT_LIMIT','AUDIO_SEGMENT_SPLIT','AUDIO_FRAGMENT_RECOVERED','AUDIO_FRAGMENT_DISCARDED',
  'AUDIO_DECODER_ERROR','AUDIO_STREAM_ERROR','JOIN_COMMAND_ACKNOWLEDGED','WHISPER_LOADING',
  'VOICE_CONNECTION_START','VOICE_CONNECTION_ERROR','VOICE_CONNECTION_LOST','VOICE_CONNECTION_READY',
  'CONSENT_GATES_PASSED','JOIN_COMMAND_FAILED','DISCORD_COMMAND_FAILED','REGISTERING_COMMANDS',
  'ASR_QWEN_LOADING','ASR_QWEN_READY','ASR_WHISPER_FALLBACK_READY',
  'DISCORD_LOGIN_START','DISCORD_IDLE_CONNECTED','DISCORD_GATEWAY_READY','COMMANDS_REGISTERED',
  'COMMAND_REGISTRATION_FAILED','TEST_COMMANDS_REGISTERED','TEST_COMMAND_REGISTRATION_FAILED',
  'INTERACTIONS_WEBHOOK_CONFIGURED','INTERACTIONS_GATEWAY_MODE','INTERACTIONS_MODE_LOOKUP_FAILED',
  'INTERACTION_GATEWAY_RAW','INTERACTION_RECEIVED','INTERACTION_GUILD_NOT_ALLOWED',
  'APPLICATION_ID_MATCH','APPLICATION_ID_MISMATCH','TEST_GUILD_PRESENT','TEST_GUILD_MISSING',
  'TARGET_GUILD_PRESENT','TARGET_GUILD_MISSING','GM_MEMBER_PRESENT','GM_MEMBER_NOT_VERIFIED',
  'GM_HAS_ADMIN','GM_NOT_ADMIN','COMMANDS_PRESENT','COMMANDS_MISSING',
  'COMMAND_FETCH_FAILED','COMMAND_DEFAULT_DENIED','BOT_STARTUP_FAILED','STARTUP_ABORTED','PROCESS_SIGINT',
  'PROCESS_SIGTERM','PARENT_DISCONNECTED','CONSENT_PROMPT_FAILED','VOICE_STOPPED','ASR_LOAD_RETRY',
  // Linux port task 4: posix-only stages, slugs, names and codes. win32 logs exactly as before the port.
  ...(posix?['DAVE_UNAVAILABLE','ASR_QWEN_UNSUPPORTED']:[])
]);
// Fixed reason slugs only (never free text) so a stop or failed join explains itself.
const reasons=new Set([
  'roster-changed','consent-withdrawn','consent-expired','prompt-failed','join-failed','voice-lost',
  'receiver-disarmed','receiver-unavailable','gm-stopped','app-stopped','discord-disconnected',
  'discord-error','asr-stopped','asr-timeout','asr-failed','asr-offline','asr-errors','audio-decoder',
  'async-failure','shutdown','conditions-changed','capture-stopped','aborted',...(posix?['asr-runtime-missing']:[]),'unspecified'
]);
const names=new Set([
  'Error','TypeError','RangeError','SyntaxError','AbortError','TimeoutError','DiscordAPIError','HTTPError',
  'VoiceConnectionError','Exit','Normal','SIGTERM','SIGINT','SIGKILL',...(posix?['SIGSEGV','SIGBUS','SIGABRT','SIGILL']:[])
]);
const codes=new Set(['ABORT_ERR','EPIPE','ENOENT','EACCES','EPERM','ECONNREFUSED','ECONNRESET','ETIMEDOUT',...(posix?['MODULE_NOT_FOUND']:[])]);
function safeCode(value){
  if(typeof value==='string'&&codes.has(value))return value;
  const code=typeof value==='string'&&/^\d{1,5}$/.test(value)?Number(value):value;
  return Number.isInteger(code)&&code>=0&&code<=65535?String(code):'UNKNOWN';
}
function event(stage,error,reason){
  try{
    if(!stages.has(stage)||!logfile)return;
    const name=names.has(error?.name)?error.name:'UNKNOWN';
    const why=typeof reason==='string'&&reasons.has(reason)?['reason='+reason]:[];
    const line=[new Date().toISOString(),stage,...(error?[name,safeCode(error.code)]:[]),...why].join(' ')+'\n';
    if(posix)fs.mkdirSync(directory,{recursive:true,mode:0o700});
    else fs.mkdirSync(directory,{recursive:true});
    const size=fs.statSync(logfile,{throwIfNoEntry:false})?.size??0;
    if(size+Buffer.byteLength(line)>maxBytes)fs.renameSync(logfile,logfile+'.previous');
    fs.appendFileSync(logfile,line,'utf8');
  }catch{}
}
// Maps this bot's own Error messages to a fixed slug. Unknown messages are never logged.
const causes={
  'Receiver unavailable':'receiver-unavailable','Voice roster changed':'roster-changed',
  'Voice roster changed during announcement':'roster-changed','Conditions changed during connection':'conditions-changed',
  'Capture stopped':'capture-stopped','Whisper startup timed out':'asr-timeout',
  'Local speech model could not load':'asr-failed','Whisper offline':'asr-offline',
  ...(posix?{'Local offline faster-whisper runtime missing':'asr-runtime-missing'}:{})
};
function cause(error){
  if(error?.name==='AbortError')return 'aborted';
  if(error?.name==='TimeoutError')return 'voice-lost';
  return typeof error?.message==='string'&&Object.hasOwn(causes,error.message)?causes[error.message]:'unspecified';
}
module.exports={event,logfile,cause,reasons};
