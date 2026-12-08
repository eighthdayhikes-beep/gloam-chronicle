/**
 * Private folders and files (Linux port task 3). Pure policy with an injectable filesystem so the
 * posix branch is unit-tested on Windows with fakes.
 *
 * win32: exactly the pre-port behaviour (plain recursive mkdir, plain writes); Windows folders under
 * the user's profile already inherit user-only access rules.
 * posix: folders are created 0700, must be real directories owned by this account, and are tightened
 * to 0700; files that hold campaign data, exports, backups or configuration are 0600.
 */
import {mkdirSync,chmodSync,lstatSync,writeFileSync,renameSync,unlinkSync,existsSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {currentPlatform,type PathPlatform} from './platform-paths.ts';

export class PrivateFolderError extends Error{}

export interface PrivateStat{uid:number;mode:number;isDirectory():boolean;isSymbolicLink():boolean;}
export interface PrivateFs{
  mkdirSync:(p:string,o:{recursive:true;mode?:number})=>unknown;
  chmodSync:(p:string,mode:number)=>void;
  lstatSync:(p:string)=>PrivateStat;
  existsSync:(p:string)=>boolean;
  writeFileSync:(p:string,data:string|Uint8Array,o:{encoding?:'utf8';flag:string;mode?:number})=>void;
  renameSync:(from:string,to:string)=>void;
  unlinkSync:(p:string)=>void;
  /** posix account id; undefined when the platform has none. */
  getuid:()=>number|undefined;
}
export const realPrivateFs:PrivateFs={
  mkdirSync:(p,o)=>mkdirSync(p,o),chmodSync:(p,m)=>chmodSync(p,m),lstatSync:p=>lstatSync(p),existsSync:p=>existsSync(p),
  writeFileSync:(p,d,o)=>writeFileSync(p,d,o as any),renameSync:(a,b)=>renameSync(a,b),unlinkSync:p=>unlinkSync(p),
  getuid:()=>typeof process.getuid==='function'?process.getuid():undefined
};

export const PRIVATE_DIR_MODE=0o700;
export const PRIVATE_FILE_MODE=0o600;

/** posix: the folder must be a real directory owned by this account (not a symlink, not someone else's). */
export function assertOwnedDirectory(dir:string,fs:PrivateFs=realPrivateFs):void{
  let st:PrivateStat;
  try{st=fs.lstatSync(dir);}catch(error){throw new PrivateFolderError(dir+' could not be checked: '+(error instanceof Error?error.message:String(error)));}
  if(st.isSymbolicLink()||!st.isDirectory())throw new PrivateFolderError(dir+' is not a real folder');
  const uid=fs.getuid();
  if(uid===undefined)throw new PrivateFolderError('Cannot determine the account that owns '+dir);
  if(st.uid!==uid)throw new PrivateFolderError(dir+' belongs to another account (uid '+st.uid+'); Gloam Chronicle only uses folders you own');
}

/**
 * Create (if needed) a folder that holds private Gloam Chronicle data and return it.
 * win32: mkdir -p exactly as before. posix: mkdir -p with 0700, ownership check, chmod 0700, and a
 * final check that no group/other permission bit remains.
 */
export function ensurePrivateDir(dir:string,platform:PathPlatform=currentPlatform(),fs:PrivateFs=realPrivateFs):string{
  if(platform==='win32'){fs.mkdirSync(dir,{recursive:true});return dir;}
  if(!dir||!dir.startsWith('/'))throw new PrivateFolderError('Private folders must be absolute paths: '+dir);
  fs.mkdirSync(dir,{recursive:true,mode:PRIVATE_DIR_MODE});
  assertOwnedDirectory(dir,fs);
  fs.chmodSync(dir,PRIVATE_DIR_MODE);
  const after=fs.lstatSync(dir);
  if((after.mode&0o077)!==0)throw new PrivateFolderError(dir+' is still accessible to other accounts after chmod 0700');
  return dir;
}

/** posix: chmod an existing private file (database, -wal/-shm, backup) to 0600. win32 and missing files: no-op. */
export function tightenPrivateFile(file:string,platform:PathPlatform=currentPlatform(),fs:PrivateFs=realPrivateFs):void{
  if(platform==='win32'||!fs.existsSync(file))return;
  fs.chmodSync(file,PRIVATE_FILE_MODE);
}

/**
 * Write a private text file (GM/player exports). win32: exactly as before (in place).
 * posix: the content goes into a fresh 0600 'wx' sibling that is renamed over the target, so an existing
 * 0644 file never holds the new content readable by other accounts, and a symlink at the chosen path is
 * replaced rather than followed.
 */
export function writePrivateFile(file:string,text:string,platform:PathPlatform=currentPlatform(),fs:PrivateFs=realPrivateFs,id:()=>string=randomUUID):void{
  if(platform==='win32'){fs.writeFileSync(file,text,{encoding:'utf8',flag:'w'});return;}
  writePrivateFileAtomic(file,text,fs,id);
}

/**
 * Atomically replace a private file: write a fresh, randomly named sibling with flag 'wx' (never
 * reuses or follows a stale/planted file, so mode 0600 always applies), then rename over the target.
 */
export function writePrivateFileAtomic(file:string,text:string,fs:PrivateFs=realPrivateFs,id:()=>string=randomUUID):void{
  const temporary=file+'.'+id()+'.pending';
  try{
    fs.writeFileSync(temporary,text,{encoding:'utf8',flag:'wx',mode:PRIVATE_FILE_MODE});
    fs.renameSync(temporary,file);
  }catch(error){
    try{fs.unlinkSync(temporary);}catch{}
    throw error;
  }
}
