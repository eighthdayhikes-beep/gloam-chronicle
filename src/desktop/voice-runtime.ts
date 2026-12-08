/**
 * How the Bard bot and its speech worker are started (Linux port task 4). Pure functions:
 * platform, environment, home-folder lookup and the existence check are injectable, so the posix
 * branch is unit-tested on Windows.
 *
 * win32 returns EXACTLY what main.ts and the bot used before: the system node.exe under
 * %ProgramFiles% when present, else `node` from PATH, and no extra environment. Every new rule is
 * posix-only:
 *  - the bot runs on this app's own Electron binary as Node (process.execPath with
 *    ELECTRON_RUN_AS_NODE=1). Distro Node is usually too old for @discordjs/voice (>=22.12) and is
 *    often missing from a desktop session's PATH;
 *  - the Whisper Python is always handed to the bot as an absolute WHISPER_PYTHON;
 *  - the speech engine is Whisper only (Qwen stays Windows-only for now).
 */
import nodePath from 'node:path';
import {posixDirs,defaultHomedir,currentPlatform,type Env,type PathPlatform} from './platform-paths.ts';

export interface BotRuntime{
  /** Executable to spawn with the bot script as its only argument. */
  command:string;
  /** Extra environment for the bot process (never credentials). */
  env:Record<string,string>;
}

/**
 * The Python interpreter for the Whisper worker. Mirrors voice/platform-dirs.cjs whisperPython.
 * win32: WHISPER_PYTHON, else %LOCALAPPDATA%\Ravenloft\voice-python\Scripts\python.exe (unchanged).
 * posix: WHISPER_PYTHON only when absolute (relative gives ''), else <XDG data>/Ravenloft/voice-python/bin/python3,
 * '' without an absolute home. The venv's interpreter symlink is never resolved.
 */
export function whisperPythonPath(env:Env=process.env,platform:PathPlatform=currentPlatform(),homedir:()=>string=defaultHomedir):string{
  const configured=typeof env.WHISPER_PYTHON==='string'?env.WHISPER_PYTHON:'';
  if(platform==='win32')return configured||nodePath.win32.join(env.LOCALAPPDATA||'','Ravenloft','voice-python','Scripts','python.exe');
  const p=nodePath.posix;
  if(configured)return p.isAbsolute(configured)?p.normalize(configured):'';
  const {data}=posixDirs(env,homedir);
  return data?p.join(data,'Ravenloft','voice-python','bin','python3'):'';
}

export interface BotRuntimeInputs{
  env?:Env;
  exists?:(file:string)=>boolean;
  homedir?:()=>string;
}

/** The process that runs voice/discord-bard.cjs. */
export function botRuntime(platform:string,execPath:string,inputs:BotRuntimeInputs={}):BotRuntime{
  const env=inputs.env??process.env;
  if(currentPlatform(platform)==='win32'){
    // Unchanged: standalone Node, never Electron-as-Node, on Windows.
    const systemNode=nodePath.win32.join(env.ProgramFiles||'C:\\Program Files','nodejs','node.exe');
    return {command:(inputs.exists??(()=>false))(systemNode)?systemNode:'node',env:{}};
  }
  if(!execPath||!nodePath.posix.isAbsolute(execPath))throw Error('The app executable path must be absolute to run the Bard');
  const python=whisperPythonPath(env,'posix',inputs.homedir??defaultHomedir);
  return {command:execPath,env:{ELECTRON_RUN_AS_NODE:'1',...(python?{WHISPER_PYTHON:python}:{})}};
}

/** The bot exits with this code when Discord's DAVE voice encryption module cannot load. */
export const DAVE_UNAVAILABLE_EXIT=3;
export const DAVE_UNAVAILABLE_MESSAGE='Discord voice encryption (DAVE) could not load: this install is missing the @snazzah/davey native module for this system. '+
  'Reinstall Gloam Chronicle for this platform. The Bard will not restart until then.';

/** posix: shown on the Bard and setup screens. win32: '' (Qwen stays available there). */
export function speechEngineNote(platform:string):string{
  return currentPlatform(platform)==='win32'?'':
    'Speech recognition on this system uses the local Whisper model only; Qwen speech recognition is Windows-only for now.';
}
