// Shared platform layer of the packaged smokes (Linux port task 6), used by smoke-v5-packaged.mjs and
// smoke-v5-isolation-refusal.mjs. Pure helpers with injectable inputs so tests/v5-smoke-platform.test.ts
// covers the Linux branch on Windows. Windows values are exactly what the smokes used before the port.
//
// Linux runs (CI: ubuntu-24.04, see .github/workflows/linux.yml):
//   xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/smoke-v5-packaged.mjs
//   xvfb-run -a node scripts/smoke-v5-isolation-refusal.mjs
// They need an X display (Xvfb), a non-root account and a chrome-sandbox the OS can use (SUID root 4755
// in CI, or the .deb's AppArmor profile). Never --no-sandbox.
import {execFileSync} from 'node:child_process';
import {readFileSync,readdirSync,readlinkSync} from 'node:fs';
import path from 'node:path';
import {diagnosticsDir} from '../src/desktop/platform-paths.ts';
import {parseSeccompMode,nsPidDepth,SANDBOX_OFF_SWITCHES} from '../src/desktop/platform-security.ts';

/**
 * The unpacked packaged executable. Linux only: RAVENLOFT_PACKAGED_EXE (e.g. an installed /opt/<product>/<exe>) wins
 * (Windows ignores it, so the smoke always targets the freshly built win-unpacked exe);
 * else <RAVENLOFT_RELEASE_OUTPUT or build.directories.output>/win-unpacked/<productName>.exe on Windows,
 * or <output>/linux-unpacked/<build.linux.executableName or lower-cased package name> on Linux.
 */
export function packagedExecutable(pkg,{platform=process.platform,env=process.env,cwd=process.cwd()}={}){
  const p=platform==='win32'?path.win32:path.posix;
  if(platform==='linux'&&env.RAVENLOFT_PACKAGED_EXE)return p.resolve(cwd,env.RAVENLOFT_PACKAGED_EXE);
  const output=p.resolve(cwd,env.RAVENLOFT_RELEASE_OUTPUT||pkg.build.directories.output);
  if(platform==='win32')return p.join(output,'win-unpacked',pkg.build.productName+'.exe');
  if(platform==='linux')return p.join(output,'linux-unpacked',pkg.build.linux?.executableName||String(pkg.name).toLowerCase());
  throw Error('The packaged smokes support Windows and Linux only (this host is '+platform+').');
}

/**
 * App switches for a smoke launch. Windows: exactly the pre-port --headless (the app still accepts it there).
 * Linux: the app's own --ravenloft-smoke (Chromium's Ozone reads --headless and would pick its headless
 * display backend), X11 under Xvfb even when the host session is Wayland, and the basic password store so
 * the throwaway test profile never touches a real keyring.
 */
export function smokeArgs(platform=process.platform){
  return platform==='win32'
    ?['--headless','--mute-audio']
    :['--ravenloft-smoke','--mute-audio','--ozone-platform=x11','--password-store=basic'];
}

/** Fake HOME and XDG base folders under the smoke's temp root (Linux). */
export function fakeLinuxDirs(root){
  const home=path.posix.join(root,'home');
  return {home,config:path.posix.join(home,'.config'),data:path.posix.join(home,'.local','share'),
    state:path.posix.join(home,'.local','state'),cache:path.posix.join(home,'.cache')};
}

/** Removed from a Linux smoke launch: the Wayland session, Electron's Ozone hint and switches that would break or unsandbox it. */
export const LINUX_UNSET_ENV=Object.freeze(['WAYLAND_DISPLAY','ELECTRON_OZONE_PLATFORM_HINT','ELECTRON_RUN_AS_NODE','ELECTRON_DISABLE_SANDBOX']);

/**
 * Launch environment. Windows: base + LOCALAPPDATA=<root> (as before). Linux: HOME and every XDG base folder
 * point into <root> so Chromium, NSS (~/.pki) and the app's diagnostics never write to the real home;
 * WAYLAND_DISPLAY / ELECTRON_OZONE_PLATFORM_HINT are removed so Electron uses the Xvfb display, and
 * ELECTRON_RUN_AS_NODE / ELECTRON_DISABLE_SANDBOX from the caller's shell never leak into the app.
 */
export function smokeEnv(base,root,platform=process.platform,extra={}){
  if(platform==='win32')return {...base,LOCALAPPDATA:root,...extra};
  const dirs=fakeLinuxDirs(root);
  const env={...base,HOME:dirs.home,XDG_CONFIG_HOME:dirs.config,XDG_DATA_HOME:dirs.data,XDG_STATE_HOME:dirs.state,XDG_CACHE_HOME:dirs.cache,...extra};
  for(const name of LINUX_UNSET_ENV)delete env[name];
  return env;
}

/** The app's startup.log for a launch environment (same rule as the app: platform-paths diagnosticsDir). */
export function startupLog(env,platform=process.platform){
  const plat=platform==='win32'?'win32':'posix';
  const dir=diagnosticsDir(env,plat,()=>'');
  return dir?(plat==='win32'?path.win32:path.posix).join(dir,'startup.log'):'';
}

/** Why a Linux smoke cannot run here ('' when it can). Windows: always ''. */
export function linuxLaunchProblem(platform=process.platform,env=process.env,uid=typeof process.getuid==='function'?process.getuid():-1){
  if(platform!=='linux')return '';
  if(uid===0)return 'Run the Linux smoke as a normal account: Chromium refuses root without --no-sandbox, and the smoke never disables the sandbox.';
  if(!env.DISPLAY)return 'No X display: run the Linux smoke under Xvfb (xvfb-run -a node scripts/<smoke>.mjs).';
  return '';
}

/** CPU seconds (utime + stime) from /proc/<pid>/stat. The comm field may contain spaces and parentheses. */
export function parseProcStatCpuSeconds(stat,clockTicks=100){
  const text=String(stat);
  const end=text.lastIndexOf(')');
  if(end<0)throw Error('Unreadable /proc stat line');
  // After "pid (comm) " the fields start at state (field 3); utime and stime are fields 14 and 15.
  const fields=text.slice(end+2).trim().split(/\s+/);
  const utime=Number(fields[11]),stime=Number(fields[12]);
  if(!Number.isFinite(utime)||!Number.isFinite(stime)||!(clockTicks>0))throw Error('Unreadable /proc CPU times');
  return (utime+stime)/clockTicks;
}

/** Resident set size in bytes from /proc/<pid>/status (VmRSS is reported in kB). */
export function parseVmRssBytes(status){
  const match=/^VmRSS:\s*(\d+)\s*kB\s*$/m.exec(String(status));
  if(!match)throw Error('No VmRSS in /proc status');
  return Number(match[1])*1024;
}

/** Clock ticks per second for /proc CPU times (getconf CLK_TCK; 100 on every mainstream Linux). */
export function clockTicks(run=()=>execFileSync('getconf',['CLK_TCK'],{encoding:'utf8'})){
  try{const value=Number(String(run()).trim());return Number.isSafeInteger(value)&&value>0?value:100;}catch{return 100;}
}

/**
 * {CPU, WorkingSet64} of the app process: the same keys Get-Process gave the Windows smoke.
 * Windows: PowerShell Get-Process (unchanged). Linux: /proc/<pid>/stat and /proc/<pid>/status.
 */
export function processUsage(pid,{platform=process.platform,readFile=f=>readFileSync(f,'utf8'),ticks=clockTicks,
  powershell=()=>execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    `Get-Process -Id ${pid} | Select-Object CPU,WorkingSet64 | ConvertTo-Json -Compress`],{windowsHide:true,encoding:'utf8'})}={}){
  if(platform==='win32')return JSON.parse(powershell());
  if(platform!=='linux')throw Error('processUsage supports Windows and Linux only');
  return {CPU:parseProcStatCpuSeconds(readFile('/proc/'+pid+'/stat'),typeof ticks==='function'?ticks():ticks),
    WorkingSet64:parseVmRssBytes(readFile('/proc/'+pid+'/status'))};
}

/** Parent pid from a /proc/<pid>/stat line (field 4), or null. */
export function parseParentPid(stat){
  const text=String(stat),end=text.lastIndexOf(')');
  if(end<0)return null;
  const ppid=Number(text.slice(end+2).trim().split(/\s+/)[1]);
  return Number.isSafeInteger(ppid)?ppid:null;
}

/** Every descendant pid of root, given [pid, ppid] pairs (order: breadth first). */
export function descendants(root,pairs){
  const children=new Map();
  for(const [pid,ppid] of pairs){if(!children.has(ppid))children.set(ppid,[]);children.get(ppid).push(pid);}
  const out=[],queue=[root],seen=new Set([root]);
  while(queue.length){
    for(const child of children.get(queue.shift())||[]){if(seen.has(child))continue;seen.add(child);out.push(child);queue.push(child);}
  }
  return out;
}

// Zygote-forked renderers rewrite their title (setproctitle), so /proc/<pid>/cmdline can be ONE space-joined
// string ending in a single NUL; split on spaces too, as psutil does. Splitting an exe path with spaces is
// harmless because only switches are matched.
const cmdlineArgs=raw=>String(raw).split('\0').filter(Boolean).flatMap(a=>a.includes(' ')?a.split(/ +/):[a]).filter(Boolean);
// Chromium's HasSwitch accepts both --name and --name=<value>.
const hasSwitch=(args,name)=>args.some(a=>a==='--'+name||a.startsWith('--'+name+'='));

/**
 * Linux sandbox evidence for a running app (critic C2 / build M12): the browser process was not started with
 * a sandbox-off switch, and every renderer of it runs under seccomp-bpf (Seccomp 2) in its own PID namespace.
 * Renderers are found three ways, so the SUID chrome-sandbox layout (the helper clones the zygote into a new
 * PID namespace and is reaped, leaving the zygote and its renderers reparented to init or a subreaper) is
 * still covered: the renderer pids the browser itself reports (options.rendererPids, from the CDP browser
 * target's SystemInfo.getProcessInfo), every --type=renderer process whose /proc/<pid>/exe resolves to the
 * browser's executable, and the browser's ppid descendants. Every listed rendererPid must be checkable.
 * proc: {list(): pids, readFile(path), readlink(path)}; returns {renderers, problems} (problems empty = pass).
 */
export function linuxSandboxReport(browserPid,proc,{rendererPids=[]}={}){
  const problems=[];
  let browserArgs=[];
  try{browserArgs=cmdlineArgs(proc.readFile('/proc/'+browserPid+'/cmdline'));}catch{problems.push('browser cmdline unreadable');}
  for(const name of SANDBOX_OFF_SWITCHES)if(hasSwitch(browserArgs,name))problems.push('browser started with --'+name);
  let browserExe=null;
  try{browserExe=proc.readlink?proc.readlink('/proc/'+browserPid+'/exe'):null;}catch{}
  const pairs=[],sameExe=[];
  for(const pid of proc.list()){
    try{const ppid=parseParentPid(proc.readFile('/proc/'+pid+'/stat'));if(ppid!==null)pairs.push([pid,ppid]);}catch{}
    // A sandboxed (non-dumpable) renderer may refuse the exe link; the CDP pids and the tree walk still cover it.
    if(browserExe&&pid!==browserPid){try{if(proc.readlink('/proc/'+pid+'/exe')===browserExe)sameExe.push(pid);}catch{}}
  }
  let selfDepth=null;
  try{selfDepth=nsPidDepth(proc.readFile('/proc/'+browserPid+'/status'));}catch{}
  const required=new Set(rendererPids.map(Number).filter(pid=>Number.isSafeInteger(pid)&&pid>0));
  const candidates=[...new Set([...required,...sameExe,...descendants(browserPid,pairs)])];
  const renderers=[];
  for(const pid of candidates){
    let args;
    try{args=cmdlineArgs(proc.readFile('/proc/'+pid+'/cmdline'));}catch{if(required.has(pid))problems.push('renderer '+pid+' cmdline unreadable');continue;}
    if(!args.includes('--type=renderer')){if(required.has(pid))problems.push('reported renderer '+pid+' is not a --type=renderer process');continue;}
    for(const name of SANDBOX_OFF_SWITCHES)if(hasSwitch(args,name))problems.push('renderer '+pid+' started with --'+name);
    let status='';
    try{status=proc.readFile('/proc/'+pid+'/status');}catch{problems.push('renderer '+pid+' status unreadable');continue;}
    const seccomp=parseSeccompMode(status),depth=nsPidDepth(status);
    renderers.push({pid,seccomp,nsDepth:depth});
    if(seccomp!==2)problems.push('renderer '+pid+' Seccomp '+(seccomp===null?'unknown':seccomp)+' (expected 2)');
    if(depth!==null&&selfDepth!==null&&depth<=selfDepth)problems.push('renderer '+pid+' shares the browser PID namespace');
  }
  if(!renderers.length)problems.push('no renderer process found for the browser process');
  return {renderers,problems};
}

/** Renderer pids the browser reports through its CDP browser target (SystemInfo.getProcessInfo). */
export function rendererPidsFromProcessInfo(reply){
  const list=reply?.result?.processInfo;
  if(!Array.isArray(list))return [];
  return list.filter(p=>p&&p.type==='renderer'&&Number.isSafeInteger(p.id)&&p.id>0).map(p=>p.id);
}

/**
 * Asks the browser target behind a --remote-debugging-port for its renderer pids. Resolves [] (the /proc scan
 * then stands alone) when the endpoint or the method is unavailable.
 */
export async function cdpRendererPids(port,{timeout=3000}={}){
  try{
    const version=await (await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(timeout)})).json();
    const ws=new WebSocket(version.webSocketDebuggerUrl);
    try{
      await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true});setTimeout(()=>reject(Error('timeout')),timeout);});
      const reply=await new Promise((resolve,reject)=>{
        ws.addEventListener('message',event=>{const m=JSON.parse(event.data);if(m.id===1)resolve(m);});
        ws.send(JSON.stringify({id:1,method:'SystemInfo.getProcessInfo'}));
        setTimeout(()=>reject(Error('timeout')),timeout);
      });
      return rendererPidsFromProcessInfo(reply);
    }finally{ws.close();}
  }catch{return [];}
}

/** The real /proc reader for linuxSandboxReport. */
export const realProc={
  list:()=>readdirSync('/proc').filter(name=>/^\d+$/.test(name)).map(Number),
  readFile:file=>readFileSync(file,'utf8'),
  readlink:file=>readlinkSync(file),
};
