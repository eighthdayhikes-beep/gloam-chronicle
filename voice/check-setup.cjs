'use strict';
// Read-only local configuration audit; deliberately never prints IDs or credentials.
const path=require('node:path');
const fs=require('node:fs');
require('dotenv').config({path:path.join(__dirname,'.env'),quiet:true});
const keys=['DISCORD_TOKEN','DISCORD_CLIENT_ID','DISCORD_GUILD_ID','DISCORD_GM_USER_ID','RAVENLOFT_BARD_SESSION_ID','RAVENLOFT_BARD_VOICE_TOKEN'];
const configured=Object.fromEntries(keys.map(key=>[key,Boolean(process.env[key]?.trim())]));
const idMatches=/^\d{15,22}$/.test(process.env.DISCORD_CLIENT_ID||'');
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validSession=uuid.test(process.env.RAVENLOFT_BARD_SESSION_ID||'');
// win32: WHISPER_PYTHON or %LOCALAPPDATA%/Ravenloft/voice-python (unchanged). posix: absolute WHISPER_PYTHON or
// <XDG data>/Ravenloft/voice-python/bin/python3 (platform-dirs.cjs; '' when no absolute home is known).
const {whisperPython}=require('./platform-dirs.cjs');
const python=whisperPython(process.env,process.platform);
const status={
  application:'Bard',
  applicationIdMatches:idMatches,
  configured,
  sessionIdValid:validSession,
  localWhisperPythonPresent:!!python&&fs.existsSync(python),
  stage:'not connected to Discord; no recording attempted'
};
console.log(JSON.stringify(status,null,2));
if(!idMatches||!keys.every(key=>configured[key])||!validSession||!status.localWhisperPythonPresent)process.exitCode=2;
