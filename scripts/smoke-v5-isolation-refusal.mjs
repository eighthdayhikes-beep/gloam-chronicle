// Packaged V5 must refuse protected profile/data overrides BEFORE creating anything.
// Windows: uses a FABRICATED %APPDATA%/%LOCALAPPDATA% in a temp folder (unchanged cases).
// Linux: fakes HOME and XDG_CONFIG/STATE/DATA/CACHE_HOME in a temp folder, with the stand-in V4
// profile at $XDG_CONFIG_HOME/ravenloft-gm-desktop; run it under `xvfb-run -a` as a normal account. Launch switches, the
// executable path and the log location come from scripts/smoke-platform.mjs. Never points at real V4.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,rm,readdir,symlink} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {packagedExecutable,smokeArgs,smokeEnv,startupLog,linuxLaunchProblem,fakeLinuxDirs,LINUX_UNSET_ENV} from './smoke-platform.mjs';
const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
const linux=process.platform==='linux';
const launchProblem=linuxLaunchProblem();
if(launchProblem){console.error(launchProblem);process.exit(1);}
const exe=packagedExecutable(pkg);
console.log('Smoke executable: '+exe);
const root=await mkdtemp(path.join(tmpdir(),'ravenloft-v5-refusal-'));
const results=[];
try{
  let cases,fakeV4,baseEnv,logFor,untouched;
  if(!linux){
    const appData=path.join(root,'Roaming'),local=path.join(root,'Local');
    fakeV4=path.join(appData,'ravenloft-gm-desktop');
    await mkdir(fakeV4,{recursive:true});await mkdir(local,{recursive:true});
    const junction=path.join(root,'alias');await symlink(fakeV4,junction,'junction');
    cases=[
      {name:'exact V4 profile',env:{RAVENLOFT_V5_PROFILE:fakeV4}},
      {name:'nested V4 profile, upper case',env:{RAVENLOFT_V5_PROFILE:path.join(fakeV4,'NESTED').toUpperCase()}},
      {name:'junction alias to V4',env:{RAVENLOFT_V5_PROFILE:path.join(junction,'p')}},
      {name:'safe profile, V4 data',env:{RAVENLOFT_V5_PROFILE:path.join(root,'v5'),RAVENLOFT_V5_DATA:path.join(fakeV4,'campaign')}},
      {name:'safe profile, exact V4 data folder',env:{RAVENLOFT_V5_PROFILE:path.join(root,'v5b'),RAVENLOFT_V5_DATA:fakeV4}},
    ];
    baseEnv=async n=>{const l=path.join(root,'Local'+n);await mkdir(l,{recursive:true});return {APPDATA:appData,LOCALAPPDATA:l};};
    logFor=env=>startupLog(env,'win32');
    untouched=()=>!existsSync(path.join(fakeV4,'NESTED'))&&!existsSync(path.join(root,'v5','campaign'));
  }else{
    // Linux: case-sensitive guard (no upper-case case: the guard compares by identity, never by case folding).
    const {home,config}=fakeLinuxDirs(root);
    fakeV4=path.join(config,'ravenloft-gm-desktop');
    const fakeBrave=path.join(config,'BraveSoftware');
    await mkdir(fakeV4,{recursive:true});await mkdir(fakeBrave,{recursive:true});
    const link=path.join(root,'alias');await symlink(fakeV4,link);
    const chain=path.join(root,'chain');await symlink(link,chain);
    const parent=path.join(root,'parent');await symlink(config,parent);
    const brave=path.join(root,'brave');await symlink(fakeBrave,brave);
    const dangling=path.join(root,'dangling');await symlink(path.join(root,'nowhere'),dangling);
    cases=[
      {name:'exact V4 profile',env:{RAVENLOFT_V5_PROFILE:fakeV4}},
      {name:'nested V4 profile, // and dot segments',env:{RAVENLOFT_V5_PROFILE:config+'//./ravenloft-gm-desktop/NESTED/..'}},
      {name:'symlink alias to V4',env:{RAVENLOFT_V5_PROFILE:path.join(link,'p')}},
      {name:'symlink chain to V4',env:{RAVENLOFT_V5_PROFILE:path.join(chain,'p')}},
      {name:'symlink to the parent folder',env:{RAVENLOFT_V5_PROFILE:path.join(parent,'ravenloft-gm-desktop')}},
      {name:'/proc/self/root alias',env:{RAVENLOFT_V5_PROFILE:'/proc/self/root'+path.join(fakeV4,'p')}},
      {name:'symlink to the fake BraveSoftware',env:{RAVENLOFT_V5_PROFILE:path.join(brave,'p')}},
      {name:'profile equal to $XDG_CONFIG_HOME',env:{RAVENLOFT_V5_PROFILE:config}},
      {name:'dangling symlink',env:{RAVENLOFT_V5_PROFILE:dangling}},
      {name:'safe profile, V4 data',env:{RAVENLOFT_V5_PROFILE:path.join(root,'v5'),RAVENLOFT_V5_DATA:path.join(fakeV4,'campaign')}},
      {name:'safe profile, exact V4 data folder',env:{RAVENLOFT_V5_PROFILE:path.join(root,'v5b'),RAVENLOFT_V5_DATA:fakeV4}},
    ];
    baseEnv=async n=>{
      const s=path.join(root,'state'+n);await mkdir(s,{recursive:true});
      // Same fake HOME/XDG tree as the packaged smoke (WAYLAND_DISPLAY and sandbox-off variables removed), own state per case.
      return smokeEnv({},root,'linux',{XDG_STATE_HOME:s});
    };
    logFor=env=>startupLog(env,'linux');
    untouched=async()=>!existsSync(path.join(fakeV4,'NESTED'))&&!existsSync(path.join(root,'v5','campaign'))&&
      !existsSync(path.join(root,'nowhere'))&&(await readdir(fakeBrave)).length===0&&
      !existsSync(path.join(config,pkg.build.productName))&&!existsSync(path.join(config,'ravenloft-living-chronicle'));
  }
  // Windows: --headless --mute-audio as before. Linux: --ravenloft-smoke, X11, basic password store.
  const args=smokeArgs();
  let n=0;
  for(const c of cases){
    const env={...process.env,...await baseEnv(n++),...c.env};
    if(linux)for(const name of LINUX_UNSET_ENV)delete env[name];
    const child=spawn(exe,args,{env,windowsHide:true,stdio:'ignore'});
    const timer=setTimeout(()=>child.kill(),20000);
    const [code]=await once(child,'exit');clearTimeout(timer);
    const v4Contents=await readdir(fakeV4);
    const logPath=logFor(env);
    const log=existsSync(logPath)?await readFile(logPath,'utf8'):'';
    const refused=/ISOLATION_REFUSED/.test(log);
    const pass=code===78&&v4Contents.length===0&&refused&&await untouched();
    results.push({case:c.name,exitCode:code,fakeV4Untouched:v4Contents.length===0,refusalLogged:refused,pass});
  }
}finally{await rm(root,{recursive:true,force:true}).catch(()=>{});}
console.log(JSON.stringify(results,null,1));
if(results.some(r=>!r.pass)){console.error('ISOLATION REFUSAL SMOKE FAILED');process.exit(1);}
console.log('ISOLATION REFUSAL SMOKE PASSED ('+results.length+' cases)');
