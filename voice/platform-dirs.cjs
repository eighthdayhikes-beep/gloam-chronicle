'use strict';
// Standalone fallbacks for the bot's folders (Linux port task 1). The managing app always
// passes absolute RAVENLOFT_BARD_PROFILE_DIR / RAVENLOFT_BARD_DIAGNOSTICS_DIR; these are used only
// when it does not. Mirrors src/desktop/platform-paths.ts (tests/v5-platform-paths.test.ts checks
// both give the same paths). win32 returns exactly the pre-port values; posix ignores APPDATA,
// LOCALAPPDATA, USERPROFILE and TEMP, uses HOME only when absolute (else os.userInfo().homedir)
// and XDG_* only when absolute, and never falls back to the working directory.
const path=require('node:path');
const os=require('node:os');

function defaultHomedir(){try{return os.userInfo().homedir||'';}catch{return '';}}

function posixDirs(env,homedir){
  const p=path.posix;
  const absolute=value=>typeof value==='string'&&value!==''&&p.isAbsolute(value)?p.normalize(value):'';
  let home=absolute(env.HOME);
  if(!home)home=absolute((homedir||defaultHomedir)());
  const pick=(xdg,...fallback)=>absolute(xdg)||(home?p.join(home,...fallback):'');
  return {home,config:pick(env.XDG_CONFIG_HOME,'.config'),data:pick(env.XDG_DATA_HOME,'.local','share'),state:pick(env.XDG_STATE_HOME,'.local','state')};
}

/** Diagnostics folder when the app passed none. posix: '' when no absolute home is known (logging is skipped). */
function diagnosticsFallback(env=process.env,platform=process.platform,homedir){
  if(platform==='win32')return path.win32.join(env.LOCALAPPDATA||env.TEMP||'.','Ravenloft-diagnostics');
  const {state}=posixDirs(env,homedir);
  return state?path.posix.join(state,'ravenloft-living-chronicle','diagnostics'):'';
}

/** Bard bot settings folder when the app passed none. posix: '' when no absolute home is known. */
function profileFallback(env=process.env,platform=process.platform,homedir){
  if(platform==='win32')return path.win32.join(env.APPDATA||path.win32.join(env.USERPROFILE||'','AppData','Roaming'),'ravenloft-living-chronicle','bardbot');
  const {config}=posixDirs(env,homedir);
  return config?path.posix.join(config,'ravenloft-living-chronicle','bardbot'):'';
}

/**
 * The Python interpreter that runs the local Whisper worker (Linux port task 4). Mirrors
 * src/desktop/voice-runtime.ts whisperPythonPath (tests check both agree).
 * win32: WHISPER_PYTHON, else %LOCALAPPDATA%/Ravenloft/voice-python/Scripts/python.exe (unchanged).
 * posix: WHISPER_PYTHON only when absolute (a relative value gives ''), else
 * <XDG data>/Ravenloft/voice-python/bin/python3; '' without an absolute home. The venv's
 * interpreter symlink is never resolved (following it would bypass the venv).
 */
function whisperPython(env=process.env,platform=process.platform,homedir){
  const configured=typeof env.WHISPER_PYTHON==='string'?env.WHISPER_PYTHON:'';
  if(platform==='win32')return configured||path.win32.join(env.LOCALAPPDATA||'','Ravenloft','voice-python','Scripts','python.exe');
  const p=path.posix;
  if(configured)return p.isAbsolute(configured)?p.normalize(configured):'';
  const {data}=posixDirs(env,homedir);
  return data?p.join(data,'Ravenloft','voice-python','bin','python3'):'';
}

module.exports={diagnosticsFallback,profileFallback,whisperPython};
