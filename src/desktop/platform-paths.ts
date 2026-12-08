/**
 * Platform folder helper (Linux port task 1). Pure functions: every input (platform,
 * environment, home-folder lookup, filesystem) is injectable so the posix branch is
 * unit-tested on Windows with path.posix and fakes.
 *
 * win32 returns EXACTLY the values V5 used before this module existed (APPDATA,
 * LOCALAPPDATA, TEMP, USERPROFILE). Every new rule is posix-only:
 *  - APPDATA, LOCALAPPDATA, USERPROFILE and TEMP/TMPDIR are ignored;
 *  - home = HOME when absolute, else os.userInfo().homedir (when absolute), else '' (fails closed);
 *  - XDG_CONFIG_HOME / XDG_DATA_HOME / XDG_STATE_HOME / XDG_CACHE_HOME are used only when
 *    absolute (relative values are ignored, as the XDG spec says), else ~/.config,
 *    ~/.local/share, ~/.local/state, ~/.cache;
 *  - nothing ever falls back to the working directory.
 */
import nodePath from 'node:path';
import {userInfo} from 'node:os';
import {mkdirSync,chmodSync,lstatSync} from 'node:fs';

export type PathPlatform='win32'|'posix';
export type Env=Readonly<Record<string,string|undefined>>;

export const V5_PROFILE_FOLDER='ravenloft-living-chronicle';
/** Windows diagnostics folder name under %LOCALAPPDATA% (unchanged). */
export const WIN_DIAGNOSTICS_FOLDER='Ravenloft-diagnostics';

export function currentPlatform(platform:string=process.platform):PathPlatform{
  return platform==='win32'?'win32':'posix';
}

/** The app's private smoke-run switch (no window shown, offline, no dialogs). */
export const SMOKE_SWITCH='ravenloft-smoke';
/**
 * True for a packaged smoke run. win32: --ravenloft-smoke or the original --headless (unchanged).
 * posix: --ravenloft-smoke only, because Chromium's Ozone layer reads --headless on Linux and would switch
 * to its headless display backend, so the Linux smoke would test a different window path than users get.
 */
export function isSmokeRun(hasSwitch:(name:string)=>boolean,platform:string=process.platform):boolean{
  if(hasSwitch(SMOKE_SWITCH))return true;
  return platform==='win32'&&hasSwitch('headless');
}

export function defaultHomedir():string{
  try{return userInfo().homedir||'';}catch{return '';}
}

export interface PosixDirs{home:string;config:string;data:string;state:string;cache:string;}

/** XDG base folders. Empty strings mean "unknown" (no absolute home): callers must fail closed. */
export function posixDirs(env:Env=process.env,homedir:()=>string=defaultHomedir):PosixDirs{
  const p=nodePath.posix;
  const absolute=(value:string|undefined)=>typeof value==='string'&&value!==''&&p.isAbsolute(value)?p.normalize(value):'';
  let home=absolute(env.HOME);
  if(!home)home=absolute(homedir());
  const pick=(xdg:string|undefined,...fallback:string[])=>absolute(xdg)||(home?p.join(home,...fallback):'');
  return {
    home,
    config:pick(env.XDG_CONFIG_HOME,'.config'),
    data:pick(env.XDG_DATA_HOME,'.local','share'),
    state:pick(env.XDG_STATE_HOME,'.local','state'),
    cache:pick(env.XDG_CACHE_HOME,'.cache')
  };
}

export interface WindowsDirs{userProfile:string;appData:string;localAppData:string;}

/** Exactly the pre-port Windows rules from v5-isolation.ts contextFromEnv. */
export function windowsDirs(env:Env=process.env):WindowsDirs{
  const p=nodePath.win32;
  const userProfile=env.USERPROFILE||env.HOME||'';
  return {
    userProfile,
    appData:env.APPDATA||(userProfile?p.join(userProfile,'AppData','Roaming'):''),
    localAppData:env.LOCALAPPDATA||(userProfile?p.join(userProfile,'AppData','Local'):'')
  };
}

/**
 * Default V5 profile (userData). win32: <APPDATA or USERPROFILE\AppData\Roaming>\ravenloft-living-chronicle,
 * identical to before. posix: <config>/ravenloft-living-chronicle; relative (and so refused by the
 * isolation guard) when no absolute home is known.
 */
export function defaultProfilePath(platform:PathPlatform,dirs:{appData?:string;userProfile?:string;config?:string}):string{
  if(platform==='win32'){
    const p=nodePath.win32;
    return p.join(dirs.appData||p.join(dirs.userProfile||'.','AppData','Roaming'),V5_PROFILE_FOLDER);
  }
  return dirs.config?nodePath.posix.join(dirs.config,V5_PROFILE_FOLDER):V5_PROFILE_FOLDER;
}

/**
 * Diagnostics folder (startup log, bootstrap log, D&D Beyond layout recordings, bot events).
 * win32: <LOCALAPPDATA|TEMP|.>\Ravenloft-diagnostics, identical to before.
 * posix: <state>/ravenloft-living-chronicle/diagnostics, or '' when no absolute home is known
 * (diagnostics are then skipped rather than written to the working directory).
 */
export function diagnosticsDir(env:Env=process.env,platform:PathPlatform=currentPlatform(),homedir:()=>string=defaultHomedir):string{
  if(platform==='win32')return nodePath.win32.join(env.LOCALAPPDATA||env.TEMP||'.',WIN_DIAGNOSTICS_FOLDER);
  const {state}=posixDirs(env,homedir);
  return state?nodePath.posix.join(state,V5_PROFILE_FOLDER,'diagnostics'):'';
}

export interface DirFs{
  mkdirSync:(p:string,o:{recursive:true;mode?:number})=>unknown;
  chmodSync:(p:string,mode:number)=>void;
  /** posix ownership check (task 3): when given, the folder must be a real directory owned by getuid(). */
  lstatSync?:(p:string)=>{uid:number;isDirectory():boolean;isSymbolicLink():boolean};
  getuid?:()=>number|undefined;
}
const realFs:DirFs={mkdirSync:(p,o)=>mkdirSync(p,o),chmodSync:(p,m)=>chmodSync(p,m),lstatSync:p=>lstatSync(p),
  getuid:()=>typeof process.getuid==='function'?process.getuid():undefined};

/**
 * Create the diagnostics folder and return it. win32: plain recursive mkdir as before.
 * posix: refuses a non-absolute folder, creates it 0700, refuses a symlink or a folder owned by another
 * account, and tightens an existing one to 0700.
 */
export function ensureDiagnosticsDir(dir:string,platform:PathPlatform=currentPlatform(),fs:DirFs=realFs):string{
  if(platform==='win32'){fs.mkdirSync(dir,{recursive:true});return dir;}
  if(!dir||!nodePath.posix.isAbsolute(dir))throw Error('Diagnostics folder must be an absolute path');
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  if(fs.lstatSync){
    const st=fs.lstatSync(dir);
    if(st.isSymbolicLink()||!st.isDirectory())throw Error('Diagnostics folder is not a real folder: '+dir);
    const uid=fs.getuid?.();
    if(uid===undefined||st.uid!==uid)throw Error('Diagnostics folder belongs to another account: '+dir);
  }
  fs.chmodSync(dir,0o700);
  return dir;
}

/**
 * The log file inside the diagnostics folder, or '' when nothing may be written there.
 * posix: '' when there is no folder (no home) or ensureDiagnosticsDir refuses it (symlink, another
 * account's folder), so a log append never follows a planted link. win32: always the path, as before
 * (a failed mkdir only made the append fail silently).
 */
export function diagnosticsLogFile(root:string,name:string,platform:PathPlatform=currentPlatform(),
  ensure:(dir:string,platform:PathPlatform)=>string=ensureDiagnosticsDir):string{
  if(!root)return '';
  try{ensure(root,platform);}catch{if(platform!=='win32')return '';}
  return platform==='win32'?nodePath.win32.join(root,name):nodePath.posix.join(root,name);
}

/** Prefixes of the throwaway userData folders a Linux refusal/failure dialog runs in. */
export const THROWAWAY_PROFILE_PREFIXES=['ravenloft-v5-refused-','ravenloft-v5-failed-'] as const;
/**
 * Remove a throwaway userData folder made by mkdtemp under the temp folder. Refuses (returns false)
 * anything that is not a direct child of tmp with one of THROWAWAY_PROFILE_PREFIXES.
 */
export function removeThrowawayProfile(dir:string,tmp:string,remove:(dir:string)=>void,platform:PathPlatform=currentPlatform()):boolean{
  if(!dir||!tmp)return false;
  const p=platform==='win32'?nodePath.win32:nodePath.posix;
  if(p.dirname(p.resolve(dir))!==p.resolve(tmp))return false;
  const base=p.basename(dir);
  if(!THROWAWAY_PROFILE_PREFIXES.some(prefix=>base.startsWith(prefix)&&base.length>prefix.length))return false;
  try{remove(p.resolve(dir));return true;}catch{return false;}
}

/**
 * Where Jan's settings.json may live, in lookup order. Never a relative path.
 * win32: only %APPDATA%\Jan\data\settings.json (unchanged, including its old behaviour when APPDATA is unset).
 * posix: RAVENLOFT_JAN_SETTINGS (absolute, basename settings.json), then <data>/Jan/data/settings.json,
 * then <config>/Jan/data/settings.json.
 */
export function janSettingsCandidates(env:Env=process.env,platform:PathPlatform=currentPlatform(),homedir:()=>string=defaultHomedir):string[]{
  if(platform==='win32')return [nodePath.win32.join(env.APPDATA||'','Jan','data','settings.json')];
  const p=nodePath.posix;
  const out:string[]=[];
  const override=env.RAVENLOFT_JAN_SETTINGS;
  if(override!==undefined&&override!==''){
    if(!p.isAbsolute(override)||p.basename(override)!=='settings.json')
      throw Error('RAVENLOFT_JAN_SETTINGS must be an absolute path to Jan\'s settings.json');
    out.push(p.normalize(override));
  }
  const {data,config}=posixDirs(env,homedir);
  if(data)out.push(p.join(data,'Jan','data','settings.json'));
  if(config)out.push(p.join(config,'Jan','data','settings.json'));
  return out;
}
