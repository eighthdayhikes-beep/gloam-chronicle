/**
 * V5 profile/data isolation guards. Pure functions with injectable filesystem
 * lookups so they can be tested on fabricated paths without touching V4.
 *
 * Every V5 path override (RAVENLOFT_V5_PROFILE, RAVENLOFT_V5_DATA) MUST pass
 * assertIsolatedPath BEFORE app.setPath('userData'), mkdir, or SQLite open.
 * A path is refused when it equals, is inside, or contains any protected root
 * (V4 profile, V4 install, V4 diagnostics, browser profiles, Jan models, the
 * Discord bot folder), compared case-insensitively on Windows and again after
 * resolving junctions/symlinks/8.3 short names of the nearest existing ancestor.
 *
 * posix (Linux port task 2) has its own branch, assertPosixIsolated; win32 is unchanged.
 * It protects browser, Jan, Hugging Face, keyring and other Gloam Chronicle folders derived from
 * BOTH the environment's XDG folders and the real account home; refuses broad parents and
 * system folders; raises on resolution errors other than ENOENT and on dangling symlinks;
 * compares by (dev, ino) identity (bind mounts, case-insensitive names) instead of case
 * folding; and refuses network, removable and Windows-side filesystems via mountinfo.
 */
import nodePath from 'node:path';
import {realpathSync,lstatSync,statSync,readFileSync,existsSync} from 'node:fs';
import {windowsDirs,posixDirs,defaultHomedir,defaultProfilePath,type PosixDirs} from './platform-paths.ts';

export type IsolationPlatform='win32'|'posix';
export interface IsolationContext {
  platform:IsolationPlatform;
  appData:string;
  localAppData:string;
  userProfile:string;
  /**
   * posix only (Linux port): XDG base folders from platform-paths.ts. On posix appData mirrors
   * config (Electron's appData on Linux), localAppData mirrors data and userProfile is the home
   * folder; APPDATA, LOCALAPPDATA and USERPROFILE are ignored there. Absent on win32 contexts.
   */
  home?:string;
  config?:string;
  data?:string;
  state?:string;
  cache?:string;
  /** Resolve a path that exists to its canonical form; return null if it does not exist. */
  realpath?:(p:string)=>string|null;
  /**
   * posix only. Every set of base folders whose protected roots and broad parents are refused:
   * the environment's (HOME/XDG_*) and the real account home's defaults. Defaults to the
   * single set formed by the fields above.
   */
  homes?:PosixDirs[];
  /** posix only: $HF_HOME when absolute (Whisper/Qwen weights). */
  hfHome?:string;
  /** posix only: running under WSL, so /mnt/<letter> is a Windows drive. */
  wsl?:boolean;
  /** posix only: lstat a path. 'symlink', 'other', or null when missing; throws on other errors. */
  lstatKind?:(p:string)=>'symlink'|'other'|null;
  /** posix only: (dev, ino) identity of what p points at, or null when missing; throws on other errors. */
  identity?:(p:string)=>string|null;
  /** posix only: the text of /proc/self/mountinfo, or null when it does not exist. */
  mountinfo?:()=>string|null;
  /** posix only: refuse when mountinfo is unavailable (set on Linux). */
  requireMountinfo?:boolean;
}

export class IsolationError extends Error{}

export const V4_PROFILE_NAME='ravenloft-gm-desktop';
export const V5_PROFILE_NAME='ravenloft-living-chronicle';

const api=(platform:IsolationPlatform)=>platform==='win32'?nodePath.win32:nodePath.posix;

export function defaultRealpath(p:string):string|null{
  try{return realpathSync.native(p);}catch{return null;}
}

const errnoOf=(error:unknown)=>(error as NodeJS.ErrnoException|undefined)?.code;
const fsError=(what:string,p:string,error:unknown)=>Object.assign(new IsolationError('cannot '+what+' '+p+' ('+(errnoOf(error)??String(error))+')'),{code:errnoOf(error)});

/** posix realpath: null ONLY for ENOENT; ELOOP, EACCES, ENOTDIR and others raise. */
export function posixRealpath(p:string):string|null{
  try{return realpathSync.native(p);}catch(error){if(errnoOf(error)==='ENOENT')return null;throw fsError('resolve',p,error);}
}
/** posix lstat kind; null when missing (ENOENT/ENOTDIR). */
export function posixLstatKind(p:string):'symlink'|'other'|null{
  try{return lstatSync(p).isSymbolicLink()?'symlink':'other';}
  catch(error){const code=errnoOf(error);if(code==='ENOENT'||code==='ENOTDIR')return null;throw fsError('inspect',p,error);}
}
/** posix (dev, ino) of the target of p; null when missing (ENOENT/ENOTDIR). */
export function posixIdentity(p:string):string|null{
  try{const st=statSync(p,{bigint:true});return st.dev+':'+st.ino;}
  catch(error){const code=errnoOf(error);if(code==='ENOENT'||code==='ENOTDIR')return null;throw fsError('stat',p,error);}
}
export function readMountinfo():string|null{
  try{return readFileSync('/proc/self/mountinfo','utf8');}
  catch(error){if(errnoOf(error)==='ENOENT')return null;throw fsError('read','/proc/self/mountinfo',error);}
}
export function detectWsl(env:NodeJS.ProcessEnv=process.env,exists:(p:string)=>boolean=existsSync):boolean{
  if(env.WSL_DISTRO_NAME)return true;
  try{return exists('/proc/sys/fs/binfmt_misc/WSLInterop');}catch{return false;}
}

export function contextFromEnv(env:NodeJS.ProcessEnv=process.env,platform:IsolationPlatform=process.platform==='win32'?'win32':'posix',homedir:()=>string=defaultHomedir):IsolationContext{
  if(platform==='win32'){
    // Unchanged Windows rules (USERPROFILE before HOME, APPDATA/LOCALAPPDATA with AppData fallbacks).
    const dirs=windowsDirs(env);
    return {platform,userProfile:dirs.userProfile,appData:dirs.appData,localAppData:dirs.localAppData,realpath:defaultRealpath};
  }
  const dirs=posixDirs(env,homedir);
  // Also protect the REAL account home's defaults: a faked HOME/XDG_CONFIG_HOME (or AppImage
  // portable mode) must not move protection away from the real ~/.config/BraveSoftware.
  const real=posixDirs({},homedir);
  const homes=[dirs];
  if(real.home&&JSON.stringify(real)!==JSON.stringify(dirs))homes.push(real);
  const hf=env.HF_HOME;
  return {platform,userProfile:dirs.home,appData:dirs.config,localAppData:dirs.data,...dirs,homes,
    hfHome:hf&&nodePath.posix.isAbsolute(hf)?nodePath.posix.normalize(hf):undefined,
    wsl:detectWsl(env),realpath:posixRealpath,lstatKind:posixLstatKind,identity:posixIdentity,
    mountinfo:readMountinfo,requireMountinfo:process.platform==='linux'};
}

function homesOf(ctx:IsolationContext):PosixDirs[]{
  if(ctx.homes?.length)return ctx.homes;
  return [{home:ctx.home??ctx.userProfile,config:ctx.config??ctx.appData,data:ctx.data??ctx.localAppData,state:ctx.state??'',cache:ctx.cache??''}];
}

/** posix protected roots, from every home set (environment and real account). */
export function posixProtectedRoots(ctx:IsolationContext):string[]{
  const p=nodePath.posix;
  const out=new Set<string>();
  const add=(base:string,...names:string[][])=>{if(base&&p.isAbsolute(base))for(const n of names)out.add(p.join(base,...n));};
  for(const h of homesOf(ctx)){
    // Earlier Gloam Chronicle builds' profiles (legacy V4 and preview names), browsers, Jan.
    add(h.config,['ravenloft-gm-desktop'],['ravenloft-v5-preview'],['BraveSoftware'],['google-chrome'],['google-chrome-beta'],
      ['google-chrome-unstable'],['chromium'],['Jan']);
    add(h.data,['ravenloft-gm-desktop'],['ravenloft-v5-preview'],['Jan'],['jan.ai.app'],['keyrings'],['kwalletd']);
    add(h.state,['Ravenloft-v4-diagnostics'],['ravenloft'],['ravenloft-v5-preview']);
    add(h.cache,['BraveSoftware'],['google-chrome'],['google-chrome-beta'],['google-chrome-unstable'],['chromium'],['mozilla'],['huggingface']);
    add(h.home,['.var','app','com.brave.Browser'],['snap','brave'],['.var','app','com.google.Chrome'],['snap','chromium'],
      ['.var','app','org.chromium.Chromium'],['.mozilla'],['snap','firefox'],['.var','app','org.mozilla.firefox'],
      ['.pki'],['jan'],['.gnupg'],['.ssh']);
  }
  if(ctx.hfHome&&p.isAbsolute(ctx.hfHome))out.add(p.normalize(ctx.hfHome));
  return [...out];
}

const POSIX_SYSTEM_EXACT=['/','/tmp','/var/tmp','/home','/media','/mnt','/opt','/usr','/etc','/var','/root','/srv'];
const POSIX_SYSTEM_PREFIXES=['/proc','/sys','/dev','/run'];
/** Folders a Gloam Chronicle profile must never BE (exact match): system folders and each home's shared bases. */
export function posixBroadParents(ctx:IsolationContext):string[]{
  const p=nodePath.posix;
  const out=new Set<string>(POSIX_SYSTEM_EXACT);
  for(const h of homesOf(ctx)){
    for(const base of [h.home,h.config,h.data,h.state,h.cache])if(base&&p.isAbsolute(base))out.add(comparable(base,'posix'));
    if(h.home&&p.isAbsolute(h.home))for(const n of [['.local'],['.var'],['.var','app'],['snap']])out.add(p.join(h.home,...n));
  }
  return [...out];
}

/**
 * Filesystem types Gloam Chronicle refuses: network, removable/Windows-formatted and Windows-side (WSL) mounts,
 * and EVERY FUSE filesystem ('fuse', 'fuse.*', 'fuseblk'). No FUSE subtype is allowlisted: the
 * subtype is chosen by the unprivileged daemon that mounts it (-o subtype=...), and bindfs, mergerfs
 * or unionfs can mirror a protected folder under a fresh st_dev that path and (dev, ino) checks miss.
 */
const REFUSED_FS=new Set(['cifs','smb3','smbfs','9p','virtiofs','drvfs','fuse','fuseblk','vfat','msdos','exfat','ntfs','ntfs3',
  'iso9660','udf','squashfs','afs','ceph','glusterfs',
  // Hypervisor host shares (VirtualBox, VMware) and Mac-formatted removable disks.
  'vboxsf','vmhgfs','hfs','hfsplus']);
export function refusedFsType(fstype:string):boolean{
  return REFUSED_FS.has(fstype)||fstype.startsWith('fuse.')||/^nfs\d*$/.test(fstype);
}
/** RAM-backed filesystems: allowed only for an explicit override (QA), never for the default profile or data. */
export function ramFsType(fstype:string):boolean{
  return fstype==='tmpfs'||fstype==='ramfs';
}
export interface MountEntry{mountPoint:string;fstype:string;
  /** Field 3: the filesystem's major:minor device ('' when absent). */
  device:string;
  /** Field 4: the folder of that filesystem mounted here ('/' for a whole-filesystem mount; a bind mount's source). */
  root:string;}
const unescapeMount=(v:string)=>v.replace(/\\([0-7]{3})/g,(_m,o:string)=>String.fromCharCode(parseInt(o,8)));
/**
 * Parse /proc/self/mountinfo: field 3 is major:minor, field 4 the mount root, field 5 the mount point
 * (both octal-escaped), the field after ' - ' the fs type.
 */
export function parseMountinfo(text:string):MountEntry[]{
  const out:MountEntry[]=[];
  for(const line of text.split('\n')){
    const f=line.trim().split(' ');
    const dash=f.indexOf('-',6);
    if(f.length<7||dash<0||!f[dash+1])continue;
    out.push({mountPoint:unescapeMount(f[4]),fstype:f[dash+1],device:f[2]??'',root:unescapeMount(f[3]??'/')});
  }
  return out;
}
const trimMount=(mp:string)=>mp.length>1?mp.replace(/\/+$/,''):mp;
/**
 * The mount that contains p: the longest mount-point prefix (the later entry wins a tie, as over-mounts do).
 * A later mount over a parent folder hides earlier, deeper submounts, so those shadowed entries are
 * dropped first (except under '/', which mountinfo lists first and is not over-mounted in practice).
 */
export function mountFor(p:string,mounts:MountEntry[]):MountEntry|null{
  const visible=mounts.filter((m,i)=>{
    const mp=trimMount(m.mountPoint);
    return !mounts.slice(i+1).some(later=>{const lp=trimMount(later.mountPoint);return lp!=='/'&&lp!==mp&&mp.startsWith(lp+'/');});
  });
  let best:MountEntry|null=null;
  for(const m of visible){
    const mp=trimMount(m.mountPoint);
    if(!(mp==='/'||p===mp||p.startsWith(mp+'/')))continue;
    if(!best||mp.length>=trimMount(best.mountPoint).length)best=m;
  }
  return best;
}
/**
 * Where p lives inside its filesystem: the mount's root plus p relative to the mount point. A bind mount
 * of ~/.config/BraveSoftware/Brave-Browser at /srv/b maps /srv/b/p to /home/fx/.config/BraveSoftware/Brave-Browser/p.
 */
export function mountSourcePath(p:string,mount:MountEntry):string{
  const mp=trimMount(mount.mountPoint);
  const rest=mp==='/'?p.slice(1):p===mp?'':p.slice(mp.length+1);
  return nodePath.posix.join(mount.root||'/',rest||'.');
}

/** Roots V5 must never read, write, or nest inside (or contain). */
export function protectedRoots(ctx:IsolationContext):string[]{
  if(ctx.platform==='posix')return posixProtectedRoots(ctx);
  const path=api(ctx.platform);
  const roots:string[]=[];
  if(ctx.appData){
    // Earlier Gloam Chronicle builds and local AI data are never opened by this app.
    roots.push(path.join(ctx.appData,V4_PROFILE_NAME),path.join(ctx.appData,'ravenloft-v5-preview'),path.join(ctx.appData,'Jan'));
  }
  if(ctx.localAppData){
    roots.push(
      path.join(ctx.localAppData,'Programs','Ravenloft GM'),
      path.join(ctx.localAppData,'Ravenloft-v4-diagnostics'),
      path.join(ctx.localAppData,'BraveSoftware'),
      path.join(ctx.localAppData,'Google','Chrome'));
  }
  return roots;
}

/** Normalize for comparison: resolve, unify separators, drop \\?\ prefix, trailing separators, case-fold on Windows. */
export function comparable(p:string,platform:IsolationPlatform):string{
  const path=api(platform);
  let value=p;
  if(platform==='win32'){
    value=value.replace(/\//g,'\\');
    if(/^\\\\\?\\UNC\\/i.test(value))value='\\\\'+value.slice(8);
    else if(/^\\\\\?\\/.test(value))value=value.slice(4);
  }
  value=path.resolve(value);
  const root=path.parse(value).root;
  while(value.length>root.length&&(value.endsWith(path.sep)))value=value.slice(0,-1);
  return platform==='win32'?value.toLowerCase():value;
}

/** True when a equals b, a is inside b, or b is inside a. */
export function pathsOverlap(a:string,b:string,platform:IsolationPlatform):boolean{
  const sep=platform==='win32'?'\\':'/';
  const x=comparable(a,platform),y=comparable(b,platform);
  const within=(child:string,parent:string)=>child===parent||child.startsWith(parent.endsWith(sep)?parent:parent+sep);
  return within(x,y)||within(y,x);
}

/**
 * Canonicalize via the nearest existing ancestor so a junction anywhere in the chain is followed.
 * posix only: realpath errors other than ENOENT raise (ENOTDIR counts as missing unless strict),
 * and strict also refuses a dangling symlink anywhere in the missing part of the path.
 */
export function canonicalize(p:string,ctx:IsolationContext,opts:{strict?:boolean}={}):string{
  const path=api(ctx.platform);
  const real=ctx.realpath;
  const absolute=path.resolve(p);
  if(!real)return absolute;
  const tail:string[]=[];
  let current=absolute;
  for(let i=0;i<256;i++){
    let resolved:string|null;
    if(ctx.platform==='posix'){
      try{resolved=real(current);}
      catch(error){if(!opts.strict&&errnoOf(error)==='ENOTDIR')resolved=null;else throw error;}
      if(!resolved&&opts.strict&&ctx.lstatKind?.(current)==='symlink')
        throw new IsolationError('dangling symlink '+current);
    }else resolved=real(current);
    if(resolved)return tail.length?path.join(resolved,...tail.reverse()):resolved;
    const parent=path.dirname(current);
    if(parent===current)break;
    tail.push(path.basename(current));
    current=parent;
  }
  return absolute;
}

/**
 * Validate a V5 directory. Returns the resolved absolute path.
 * Throws IsolationError if the candidate is unsafe; never touches the filesystem except via
 * ctx.realpath (and, on posix, ctx.lstatKind, ctx.identity and ctx.mountinfo).
 */
export interface IsolationOptions{
  /** posix only: the path is Gloam Chronicle's DEFAULT location (no env override), so RAM-backed tmpfs/ramfs is refused. */
  defaultLocation?:boolean;
}
export function assertIsolatedPath(label:string,candidate:string,ctx:IsolationContext,opts:IsolationOptions={}):string{
  const path=api(ctx.platform);
  if(typeof candidate!=='string'||!candidate.trim())throw new IsolationError(label+' is empty');
  const raw=candidate.trim();
  if(/[\x00-\x1f]/.test(raw))throw new IsolationError(label+' contains control characters');
  if(ctx.platform==='posix'){
    try{return assertPosixIsolated(label,raw,ctx,opts);}
    catch(error){
      if(error instanceof IsolationError&&error.message.startsWith(label))throw error;
      throw new IsolationError(label+' cannot be verified safely: '+(error instanceof Error?error.message:String(error)));
    }
  }
  if(ctx.platform==='win32'){
    // Device namespace, UNC and network shares are never valid V5 profile locations.
    if(/^\\\\|^\/\//.test(raw))throw new IsolationError(label+' must be a local drive path, not UNC/device: '+raw);
    if(!/^[a-z]:[\\/]/i.test(raw))throw new IsolationError(label+' must be an absolute drive path');
    // Alternate data streams (C:\x\y:stream) are never accepted.
    if(raw.slice(2).includes(':'))throw new IsolationError(label+' must not contain alternate data streams');
  }else if(!path.isAbsolute(raw))throw new IsolationError(label+' must be absolute');
  const resolved=path.resolve(raw);
  if(path.parse(resolved).root===resolved||comparable(resolved,ctx.platform)===comparable(path.parse(resolved).root,ctx.platform))
    throw new IsolationError(label+' must not be a filesystem root');
  // Never accept a broad parent like %APPDATA%, %LOCALAPPDATA% or the user profile.
  for(const broad of [ctx.appData,ctx.localAppData,ctx.userProfile].filter(Boolean)){
    if(comparable(resolved,ctx.platform)===comparable(broad,ctx.platform))
      throw new IsolationError(label+' must not be a shared Windows profile root');
  }
  const canonical=canonicalize(resolved,ctx);
  for(const root of protectedRoots(ctx)){
    const rootCanonical=canonicalize(root,ctx);
    for(const left of [resolved,canonical])for(const right of [root,rootCanonical]){
      if(pathsOverlap(left,right,ctx.platform))
        throw new IsolationError(label+' overlaps a protected location; refusing to start Gloam Chronicle');
    }
  }
  return resolved;
}

/** Every ancestor of an absolute posix path, the path itself first, '/' last. */
function posixChain(p:string):string[]{
  const out=[p];
  let current=p;
  while(current!=='/'){current=nodePath.posix.dirname(current);out.push(current);}
  return out;
}

function assertPosixIsolated(label:string,raw:string,ctx:IsolationContext,opts:IsolationOptions):string{
  // Fail closed: without a known absolute home the per-user protected roots cannot be listed.
  const abs=(v:string|undefined)=>!!v&&nodePath.posix.isAbsolute(v);
  if(!homesOf(ctx).some(h=>abs(h.home)&&abs(h.config)&&abs(h.data)&&abs(h.state)&&abs(h.cache)))
    throw new IsolationError(label+' cannot be verified: no absolute home folder is known');
  if(!nodePath.posix.isAbsolute(raw))throw new IsolationError(label+' must be absolute (~ is not expanded)');
  const resolved=comparable(raw,'posix');
  if(resolved==='/')throw new IsolationError(label+' must not be a filesystem root');
  const canonical=comparable(canonicalize(resolved,ctx,{strict:true}),'posix');
  const forms=[...new Set([resolved,canonical])];
  for(const v of forms){
    if(v==='/')throw new IsolationError(label+' must not be a filesystem root');
    if(POSIX_SYSTEM_PREFIXES.some(pre=>v===pre||v.startsWith(pre+'/')))
      throw new IsolationError(label+' must not be inside /proc, /sys, /dev or /run: '+v);
    if(ctx.wsl&&/^\/mnt\/[a-z](\/|$)/i.test(v))
      throw new IsolationError(label+' must not be on a Windows drive (WSL /mnt/<letter>): '+v);
  }
  const canonicalOf=(x:string)=>comparable(canonicalize(x,ctx),'posix');
  const broad=posixBroadParents(ctx);
  for(const b of broad){
    const forbidden=new Set([comparable(b,'posix'),canonicalOf(b)]);
    if(forms.some(v=>forbidden.has(v)))throw new IsolationError(label+' must not be a shared profile or system folder: '+resolved);
  }
  const roots=protectedRoots(ctx);
  for(const root of roots){
    const rootCanonical=canonicalOf(root);
    for(const left of forms)for(const right of [root,rootCanonical]){
      if(pathsOverlap(left,right,'posix'))
        throw new IsolationError(label+' overlaps a protected location; refusing to start Gloam Chronicle');
    }
  }
  // (dev, ino) identity: catches bind mounts and case-insensitive aliases that realpath cannot see.
  if(ctx.identity){
    const lookup=ctx.identity;
    const memo=new Map<string,string|null>();
    const id=(x:string)=>{if(!memo.has(x))memo.set(x,lookup(x));return memo.get(x)??null;};
    const ancestors=new Set(posixChain(resolved).map(id).filter((v):v is string=>!!v));
    const self=id(resolved);
    for(const root of roots){
      const rid=id(root);
      if(rid&&ancestors.has(rid))
        throw new IsolationError(label+' is the same folder as (or inside) a protected location; refusing to start Gloam Chronicle');
      if(self)for(const a of posixChain(root))if(id(a)===self)
        throw new IsolationError(label+' is the same folder as a parent of a protected location; refusing to start Gloam Chronicle');
    }
    if(self)for(const b of broad)if(id(b)===self)
      throw new IsolationError(label+' must not be a shared profile or system folder: '+resolved);
  }
  if(ctx.mountinfo){
    const text=ctx.mountinfo();
    if(text===null){
      if(ctx.requireMountinfo)throw new IsolationError(label+' filesystem type cannot be verified (/proc/self/mountinfo is missing)');
    }else{
      const mounts=parseMountinfo(text);
      const mount=mountFor(canonical,mounts);
      // Bind mount of a protected root's SUBFOLDER (or parent) elsewhere: (dev, ino) of the candidate's chain
      // never matches the root itself, so compare where both paths live inside the same filesystem.
      if(mount&&mount.device){
        const source=mountSourcePath(canonical,mount);
        for(const root of roots)for(const r of new Set([root,canonicalOf(root)])){
          const rm=mountFor(r,mounts);
          if(rm&&rm.device===mount.device&&pathsOverlap(source,mountSourcePath(r,rm),'posix'))
            throw new IsolationError(label+' is a bind-mounted view of a protected location ('+r+'); refusing to start Gloam Chronicle');
        }
      }
      if(mount&&refusedFsType(mount.fstype))
        throw new IsolationError(label+' is on a '+mount.fstype+' filesystem at '+mount.mountPoint+' (network, removable, FUSE or Windows-side); Gloam Chronicle needs a local Linux folder');
      if(mount&&opts.defaultLocation&&ramFsType(mount.fstype))
        throw new IsolationError(label+' default location is on a '+mount.fstype+' filesystem at '+mount.mountPoint+' (RAM-backed, lost at reboot); set '+label+' to a folder on a disk');
    }
  }
  return resolved;
}

/**
 * Re-check a Gloam Chronicle folder after it was created and return the path to USE (app.setPath and children).
 * win32: exactly the validated path, as before. posix: its realpath, validated again, so per-process
 * aliases such as /proc/self/cwd or a symlink in the chain cannot redirect child processes.
 */
export function finalizeIsolatedDir(label:string,dir:string,ctx:IsolationContext,opts:IsolationOptions={}):string{
  const checked=assertIsolatedPath(label,dir,ctx,opts);
  if(ctx.platform==='win32')return checked;
  let real:string|null|undefined;
  try{real=ctx.realpath?.(checked);}catch(error){throw new IsolationError(label+' cannot be resolved after creation: '+(error instanceof Error?error.message:String(error)));}
  if(!real)throw new IsolationError(label+' does not exist after creation: '+checked);
  return assertIsolatedPath(label,real,ctx,opts);
}

/** V5's Bard receiver port. Never V4's 38790; 0 (ephemeral) is allowed for tests. */
export const V4_RECEIVER_PORT=38790;
export const V5_RECEIVER_PORT=38791;
export function v5ReceiverPort(raw:string|undefined):number{
  if(raw===undefined||raw==='')return V5_RECEIVER_PORT;
  if(!/^\d{1,5}$/.test(raw))throw new IsolationError('RAVENLOFT_V5_RECEIVER_PORT must be a number');
  const port=Number(raw);
  if(port===V4_RECEIVER_PORT)throw new IsolationError('Port 38790 is reserved for the older Ravenloft GM app');
  if(port!==0&&(port<1024||port>65535))throw new IsolationError('RAVENLOFT_V5_RECEIVER_PORT out of range');
  return port;
}
const unset=(v:string|undefined)=>v===undefined||v==='';
/** True when Gloam Chronicle uses its default profile folder (no RAVENLOFT_V5_PROFILE override). */
export const isDefaultProfile=(env:NodeJS.ProcessEnv)=>unset(env.RAVENLOFT_V5_PROFILE);
/** True when the campaign folder is the default one inside the default profile (neither override set). */
export const isDefaultData=(env:NodeJS.ProcessEnv)=>unset(env.RAVENLOFT_V5_DATA)&&unset(env.RAVENLOFT_V5_PROFILE);
/** Resolve the V5 profile directory (validated) without side effects. */
export function resolveV5Profile(env:NodeJS.ProcessEnv,ctx:IsolationContext):string{
  const override=env.RAVENLOFT_V5_PROFILE;
  // win32: <APPDATA>\ravenloft-living-chronicle exactly as before; posix: <XDG config>/ravenloft-living-chronicle.
  const candidate=override!==undefined&&override!==''?override:defaultProfilePath(ctx.platform,{appData:ctx.appData,userProfile:ctx.userProfile,config:ctx.config??ctx.appData});
  return assertIsolatedPath('RAVENLOFT_V5_PROFILE',candidate,ctx,{defaultLocation:isDefaultProfile(env)});
}

/** Resolve the V5 campaign directory (validated) without side effects. */
export function resolveV5Data(env:NodeJS.ProcessEnv,profile:string,ctx:IsolationContext):string{
  const path=api(ctx.platform);
  const override=env.RAVENLOFT_V5_DATA;
  const candidate=override!==undefined&&override!==''?override:path.join(profile,'campaign');
  return assertIsolatedPath('RAVENLOFT_V5_DATA',candidate,ctx,{defaultLocation:isDefaultData(env)});
}
