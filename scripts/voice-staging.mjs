// Voice runtime staging (scripts/stage-voice-runtime.mjs). Linux port task 4.
// win32 (and any non-Linux host): EXACTLY the pre-port behaviour, a filtered copy of voice/node_modules
// to voice/vendor plus the five-package check. Linux build host (x64 only): a fresh
// `npm ci --omit=dev` for linux-x64/glibc first, then the same copy, then every package built for
// another OS/CPU/libc is removed and @snazzah/davey-linux-x64-gnu must be present with an ELF binary.
// Functions take the folder root and the installer as arguments so tests run them on a synthetic tree.
import {cp,readFile,readdir,rm,stat,open} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

export const REQUIRED=['discord.js','@discordjs/voice','@snazzah/davey','prism-media','opusscript'];
export const LINUX_X64={os:'linux',cpu:'x64',libc:'glibc',davey:'@snazzah/davey-linux-x64-gnu',binary:'davey.linux-x64-gnu.node'};
const ELF=Buffer.from([0x7f,0x45,0x4c,0x46]);

/** The Linux target for this host, or null (non-Linux hosts keep the pre-port staging). */
export function stagingTarget(platform=process.platform,arch=process.arch){
  if(platform!=='linux')return null;
  if(arch!=='x64')throw Error('Linux voice staging supports x64 only (this host is '+arch+')');
  return LINUX_X64;
}

/** True when the bytes start with the ELF magic 7F 45 4C 46. */
export function isElf(bytes){return !!bytes&&bytes.length>=4&&Buffer.from(bytes).subarray(0,4).equals(ELF);}
/** True for an ELF header that is 64-bit (EI_CLASS byte 4 == 2, ELFCLASS64) and x86-64 (e_machine, bytes 18-19 LE, == 0x3E). */
export function isElf64X86(bytes){
  if(!isElf(bytes)||bytes.length<20)return false;
  const b=Buffer.from(bytes);
  return b[4]===2&&b.readUInt16LE(18)===0x3e;
}

/** True when a package.json's os/cpu/libc fields exclude the target (no field = portable). */
export function foreignPackage(manifest,target){
  const excludes=(list,value)=>{
    if(!Array.isArray(list)||list.length===0)return false;
    const denied=list.filter(v=>typeof v==='string'&&v.startsWith('!')).map(v=>v.slice(1));
    const allowed=list.filter(v=>typeof v==='string'&&!v.startsWith('!'));
    return denied.includes(value)||(allowed.length>0&&!allowed.includes(value));
  };
  return excludes(manifest?.os,target.os)||excludes(manifest?.cpu,target.cpu)||excludes(manifest?.libc,target.libc);
}

async function packageDirs(folder){
  const out=[];
  for(const entry of await readdir(folder,{withFileTypes:true}).catch(()=>[])){
    if(!entry.isDirectory()||entry.name.startsWith('.'))continue;
    const dir=path.join(folder,entry.name);
    if(entry.name.startsWith('@')){
      for(const scoped of await readdir(dir,{withFileTypes:true})){
        if(!scoped.isDirectory())continue;
        const scopedDir=path.join(dir,scoped.name);
        out.push(scopedDir);
        out.push(...await packageDirs(path.join(scopedDir,'node_modules')));
      }
      continue;
    }
    out.push(dir);
    out.push(...await packageDirs(path.join(dir,'node_modules')));
  }
  return out;
}

/** Removes every staged package built for another platform; returns the removed names (relative to vendor). */
export async function dropForeignPackages(vendor,target){
  const removed=[];
  for(const dir of await packageDirs(vendor)){
    let manifest;
    try{manifest=JSON.parse(await readFile(path.join(dir,'package.json'),'utf8'));}catch{continue;}
    if(foreignPackage(manifest,target)){await rm(dir,{recursive:true,force:true});removed.push(path.relative(vendor,dir).split(path.sep).join('/'));}
  }
  return removed.sort();
}

/** Throws unless the target's DAVE package is staged with a 64-bit x86-64 ELF binary. */
export async function assertDaveBinary(vendor,target){
  const file=path.join(vendor,...target.davey.split('/'),target.binary);
  const handle=await open(file,'r').catch(()=>null);
  if(!handle)throw Error('Missing staged DAVE binary for '+target.os+'-'+target.cpu+': '+target.davey+'/'+target.binary);
  try{
    const head=Buffer.alloc(20);
    const {bytesRead}=await handle.read(head,0,20,0);
    const bytes=head.subarray(0,bytesRead);
    if(!isElf(bytes))throw Error('Staged DAVE binary is not an ELF file: '+target.davey+'/'+target.binary);
    if(!isElf64X86(bytes))throw Error('Staged DAVE binary is not a 64-bit x86-64 ELF file: '+target.davey+'/'+target.binary);
  }finally{await handle.close();}
}

/**
 * The npm install a Linux host runs before copying (fresh, production only, for linux-x64 glibc).
 * --ignore-scripts: no package install script runs; DAVE ships a prebuilt binary that is checked above.
 */
export const LINUX_INSTALL_ARGS=['ci','--omit=dev','--ignore-scripts','--no-audit','--no-fund','--os=linux','--cpu=x64','--libc=glibc'];
export function linuxInstall(voiceDir){
  execFileSync('npm',LINUX_INSTALL_ARGS,{cwd:voiceDir,stdio:'inherit'});
}

export async function stageVoiceRuntime({root=process.cwd(),platform=process.platform,arch=process.arch,install=linuxInstall}={}){
  const target=stagingTarget(platform,arch);
  const voiceDir=path.resolve(root,'voice');
  const source=path.join(voiceDir,'node_modules');
  const vendor=path.join(voiceDir,'vendor');
  if(target)install(voiceDir);
  if(!(await stat(path.join(source,'@discordjs/voice/package.json')).catch(()=>null)))throw Error('Voice dependencies must be installed before packaging');
  await rm(vendor,{force:true,recursive:true});
  await cp(source,vendor,{
    recursive:true,
    filter:location=>!location.split(path.sep).includes('.bin')&&!location.split(path.sep).includes('.cache')
  });
  const removed=target?await dropForeignPackages(vendor,target):[];
  for(const item of REQUIRED){
    if(!(await stat(path.join(vendor,item,'package.json')).catch(()=>null)))throw Error('Missing staged voice dependency: '+item);
  }
  if(target)await assertDaveBinary(vendor,target);
  return {target:target?target.os+'-'+target.cpu:null,removed};
}
