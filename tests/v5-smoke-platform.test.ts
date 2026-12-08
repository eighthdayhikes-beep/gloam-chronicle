// Linux port task 6: the packaged smokes' platform layer (scripts/smoke-platform.mjs), the app's smoke switch
// and the Linux CI workflow. Pure checks with synthetic package configs, environments and /proc text; nothing
// here launches the packaged app, reads a real profile or touches a keyring.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFileSync} from 'node:fs';
// @ts-ignore plain ESM helper without type declarations
import * as smoke from '../scripts/smoke-platform.mjs';
import {isSmokeRun,SMOKE_SWITCH} from '../src/desktop/platform-paths.ts';
import {SANDBOX_OFF_SWITCHES} from '../src/desktop/platform-security.ts';

const root=path.resolve(import.meta.dirname,'..');
const src=(rel:string)=>readFileSync(path.join(root,rel),'utf8');
const pkg=JSON.parse(src('package.json'));
const switches=(list:string[])=>(name:string)=>list.includes(name);

// ---------- the app's smoke switch ----------
test('isSmokeRun: --ravenloft-smoke everywhere; --headless only on win32 (Chromium Ozone reads it on Linux)',()=>{
  assert.equal(SMOKE_SWITCH,'ravenloft-smoke');
  assert.equal(isSmokeRun(switches(['headless']),'win32'),true,'Windows keeps the pre-port switch');
  assert.equal(isSmokeRun(switches(['ravenloft-smoke']),'win32'),true);
  assert.equal(isSmokeRun(switches([]),'win32'),false);
  assert.equal(isSmokeRun(switches(['headless']),'linux'),false,'Linux never treats --headless as a smoke run');
  assert.equal(isSmokeRun(switches(['ravenloft-smoke']),'linux'),true);
  assert.equal(isSmokeRun(switches([]),'linux'),false);
});
test('main and bootstrap read the smoke switch only through isSmokeRun',()=>{
  const main=src('src/desktop/main.ts'),boot=src('src/desktop/bootstrap.mjs'),failure=src('src/desktop/startup-failure.ts');
  for(const text of [main,boot,failure])assert.doesNotMatch(text,/hasSwitch\('headless'\)/);
  assert.match(main,/const offlineSmoke=isSmokeRun\(name=>app\.commandLine\.hasSwitch\(name\)\);/);
  assert.match(failure,/if\(!isSmokeRun\(name=>app\.commandLine\.hasSwitch\(name\),'linux'\)\)\{/);
});

// ---------- executable path ----------
test('packagedExecutable: Windows is exactly the pre-port win-unpacked exe; Linux the linux-unpacked binary',()=>{
  assert.equal(smoke.packagedExecutable(pkg,{platform:'win32',env:{},cwd:'C:\\repo'}),'C:\\repo\\release\\win-unpacked\\Gloam Chronicle.exe');
  if(process.platform==='win32')
    assert.equal(smoke.packagedExecutable(pkg,{env:{}}),path.resolve(pkg.build.directories.output,'win-unpacked/'+pkg.build.productName+'.exe'));
  assert.equal(smoke.packagedExecutable(pkg,{platform:'win32',env:{RAVENLOFT_RELEASE_OUTPUT:'D:\\out'},cwd:'C:\\repo'}),'D:\\out\\win-unpacked\\Gloam Chronicle.exe');
  assert.equal(smoke.packagedExecutable(pkg,{platform:'linux',env:{},cwd:'/work/repo'}),'/work/repo/release/linux-unpacked/gloam-chronicle');
  assert.equal(smoke.packagedExecutable(pkg,{platform:'linux',env:{RAVENLOFT_RELEASE_OUTPUT:'/tmp/out'},cwd:'/work/repo'}),'/tmp/out/linux-unpacked/gloam-chronicle');
  // An installed .deb can be smoked in place.
  assert.equal(smoke.packagedExecutable(pkg,{platform:'linux',env:{RAVENLOFT_PACKAGED_EXE:'/opt/Gloam Chronicle/gloam-chronicle'},cwd:'/w'}),'/opt/Gloam Chronicle/gloam-chronicle');
  // Windows ignores RAVENLOFT_PACKAGED_EXE: the smoke always targets the freshly built win-unpacked exe.
  assert.equal(smoke.packagedExecutable(pkg,{platform:'win32',env:{RAVENLOFT_PACKAGED_EXE:'C:\\Program Files\\Gloam Chronicle\\Gloam Chronicle.exe'},cwd:'C:\\repo'}),
    'C:\\repo\\release\\win-unpacked\\Gloam Chronicle.exe');
  // No executableName: electron-builder's default (lower-cased package name).
  const bare={...pkg,build:{...pkg.build,linux:{}}};
  assert.equal(smoke.packagedExecutable(bare,{platform:'linux',env:{},cwd:'/w'}),'/w/release/linux-unpacked/gloam-chronicle');
  assert.throws(()=>smoke.packagedExecutable(pkg,{platform:'darwin',env:{},cwd:'/w'}),/Windows and Linux only/);
});

// ---------- launch switches and environment ----------
test('smokeArgs: Windows unchanged; Linux uses --ravenloft-smoke, X11 and the basic password store, never a sandbox-off switch',()=>{
  assert.deepEqual(smoke.smokeArgs('win32'),['--headless','--mute-audio']);
  const linux:string[]=smoke.smokeArgs('linux');
  assert.deepEqual(linux,['--ravenloft-smoke','--mute-audio','--ozone-platform=x11','--password-store=basic']);
  assert.equal(linux.includes('--headless'),false);
  for(const name of SANDBOX_OFF_SWITCHES)assert.equal(linux.includes('--'+name),false,name);
});
test('smokeEnv: Windows only redirects LOCALAPPDATA; Linux fakes HOME and every XDG folder and drops Wayland/sandbox-off variables',()=>{
  const base={PATH:'/usr/bin',DISPLAY:':99',WAYLAND_DISPLAY:'wayland-0',ELECTRON_OZONE_PLATFORM_HINT:'wayland',ELECTRON_RUN_AS_NODE:'1',
    ELECTRON_DISABLE_SANDBOX:'1',HOME:'/home/real',XDG_CONFIG_HOME:'/home/real/.config',LOCALAPPDATA:'C:\\real'};
  const extra={RAVENLOFT_V5_PROFILE:'/tmp/s/profile'};
  assert.deepEqual(smoke.smokeEnv(base,'C:\\T\\smoke','win32',extra),{...base,LOCALAPPDATA:'C:\\T\\smoke',...extra});
  const env=smoke.smokeEnv(base,'/tmp/s','linux',extra);
  assert.equal(env.HOME,'/tmp/s/home');
  assert.equal(env.XDG_CONFIG_HOME,'/tmp/s/home/.config');
  assert.equal(env.XDG_DATA_HOME,'/tmp/s/home/.local/share');
  assert.equal(env.XDG_STATE_HOME,'/tmp/s/home/.local/state');
  assert.equal(env.XDG_CACHE_HOME,'/tmp/s/home/.cache');
  assert.equal(env.DISPLAY,':99','the Xvfb display is kept');
  assert.equal(env.RAVENLOFT_V5_PROFILE,'/tmp/s/profile');
  for(const name of smoke.LINUX_UNSET_ENV)assert.equal(name in env,false,name);
  assert.equal(JSON.stringify(env).includes('/home/real'),false,'nothing points at the real home');
  assert.equal(base.WAYLAND_DISPLAY,'wayland-0','the caller environment is not modified');
  assert.deepEqual(Object.values(smoke.fakeLinuxDirs('/tmp/s')),['/tmp/s/home','/tmp/s/home/.config','/tmp/s/home/.local/share','/tmp/s/home/.local/state','/tmp/s/home/.cache']);
});
test('startupLog follows the app diagnostics rule on both platforms',()=>{
  assert.equal(smoke.startupLog({LOCALAPPDATA:'C:\\T\\smoke'},'win32'),'C:\\T\\smoke\\Ravenloft-diagnostics\\startup.log');
  assert.equal(smoke.startupLog(smoke.smokeEnv({},'/tmp/s','linux'),'linux'),'/tmp/s/home/.local/state/ravenloft-living-chronicle/diagnostics/startup.log');
  assert.equal(smoke.startupLog({HOME:'/h',XDG_STATE_HOME:'/tmp/s/state3'},'linux'),'/tmp/s/state3/ravenloft-living-chronicle/diagnostics/startup.log');
  assert.equal(smoke.startupLog({},'linux'),'','no home: no log path (never the working directory)');
});
test('linuxLaunchProblem: refuses root and a missing X display on Linux only',()=>{
  assert.equal(smoke.linuxLaunchProblem('win32',{},0),'');
  assert.match(smoke.linuxLaunchProblem('linux',{DISPLAY:':99'},0),/normal account/);
  assert.match(smoke.linuxLaunchProblem('linux',{},1000),/xvfb-run -a/);
  assert.equal(smoke.linuxLaunchProblem('linux',{DISPLAY:':99'},1000),'');
});

// ---------- /proc metrics (replace PowerShell Get-Process on Linux) ----------
const statLine=(pid:number,comm:string,ppid:number,utime:number,stime:number)=>
  `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 -1 4194560 1200 0 3 0 ${utime} ${stime} 0 0 20 0 30 0 5000 1000000 2500 18446744073709551615`;
test('/proc parsers: CPU seconds survive spaces and parentheses in the process name; VmRSS is kB',()=>{
  assert.equal(smoke.parseProcStatCpuSeconds(statLine(42,'Gloam Chronicle (x) ) y',1,250,150),100),4);
  assert.equal(smoke.parseProcStatCpuSeconds(statLine(42,'electron',1,3,1),250),0.016);
  assert.throws(()=>smoke.parseProcStatCpuSeconds('garbage'),/Unreadable/);
  assert.equal(smoke.parseVmRssBytes('Name:\tx\nVmRSS:\t  204800 kB\nThreads:\t9\n'),204800*1024);
  assert.throws(()=>smoke.parseVmRssBytes('Name:\tx\n'),/VmRSS/);
  assert.equal(smoke.parseParentPid(statLine(42,'a b) c',7,0,0)),7);
  assert.equal(smoke.clockTicks(()=>'250\n'),250);
  assert.equal(smoke.clockTicks(()=>{throw Error('no getconf');}),100);
  assert.equal(smoke.clockTicks(()=>'nonsense'),100);
});
test('processUsage returns the Get-Process keys: PowerShell on Windows, /proc on Linux',()=>{
  const files:Record<string,string>={'/proc/42/stat':statLine(42,'ravenloft-living-chronicle',1,500,100),'/proc/42/status':'VmRSS:\t1024 kB\n'};
  assert.deepEqual(smoke.processUsage(42,{platform:'linux',readFile:(f:string)=>files[f],ticks:100}),{CPU:6,WorkingSet64:1024*1024});
  let asked='';
  assert.deepEqual(smoke.processUsage(42,{platform:'win32',powershell:()=>{asked='ps';return '{"CPU":1.5,"WorkingSet64":2048}';}}),{CPU:1.5,WorkingSet64:2048});
  assert.equal(asked,'ps');
  const packaged=src('scripts/smoke-v5-packaged.mjs');
  assert.doesNotMatch(packaged,/powershell\.exe/,'the packaged smoke no longer calls PowerShell itself');
  assert.match(src('scripts/smoke-platform.mjs'),/Get-Process -Id \$\{pid\} \| Select-Object CPU,WorkingSet64 \| ConvertTo-Json -Compress/);
});

// ---------- Linux renderer sandbox evidence ----------
function fakeProc(procs:Record<number,{ppid:number,args:string[],status?:string,exe?:string}>){
  return {
    list:()=>Object.keys(procs).map(Number),
    readlink:(file:string)=>{
      const [, pid]=/^\/proc\/(\d+)\/exe$/.exec(file)!;const exe=procs[Number(pid)]?.exe;
      if(exe===undefined)throw Object.assign(Error('EACCES'),{code:'EACCES'});
      return exe;
    },
    readFile:(file:string)=>{
      const [, pid, kind]=/^\/proc\/(\d+)\/(\w+)$/.exec(file)!;const p=procs[Number(pid)];
      if(!p)throw Object.assign(Error('ENOENT'),{code:'ENOENT'});
      if(kind==='cmdline')return p.args.join('\0')+'\0';
      if(kind==='stat')return statLine(Number(pid),'x y',p.ppid,0,0);
      if(kind==='status'&&p.status!==undefined)return p.status;
      throw Object.assign(Error('EACCES'),{code:'EACCES'});
    },
  };
}
const sandboxed='Seccomp:\t2\nNSpid:\t900\t3\n',browserStatus='Seccomp:\t0\nNSpid:\t100\n';
test('linuxSandboxReport: passes only when every renderer below the browser has Seccomp 2 in its own PID namespace',()=>{
  const tree={100:{ppid:1,args:['/opt/x/app','--ravenloft-smoke'],status:browserStatus},
    110:{ppid:100,args:['/opt/x/app','--type=zygote'],status:browserStatus},
    900:{ppid:110,args:['/opt/x/app','--type=renderer'],status:sandboxed},
    901:{ppid:110,args:['/opt/x/app','--type=renderer'],status:sandboxed},
    950:{ppid:100,args:['/opt/x/app','--type=gpu-process'],status:browserStatus},
    // An unrelated process elsewhere on the host is ignored even if it calls itself a renderer.
    5000:{ppid:1,args:['/other','--type=renderer'],status:'Seccomp:\t0\n'}};
  const ok=smoke.linuxSandboxReport(100,fakeProc(tree));
  assert.deepEqual(ok.problems,[]);
  assert.deepEqual(ok.renderers.map((r:{pid:number})=>r.pid),[900,901]);
  const off=smoke.linuxSandboxReport(100,fakeProc({...tree,901:{ppid:110,args:['/opt/x/app','--type=renderer'],status:'Seccomp:\t0\nNSpid:\t901\n'}}));
  assert.deepEqual(off.problems,['renderer 901 Seccomp 0 (expected 2)','renderer 901 shares the browser PID namespace']);
  const flag=smoke.linuxSandboxReport(100,fakeProc({...tree,100:{...tree[100],args:['/opt/x/app','--no-sandbox']}}));
  assert.deepEqual(flag.problems,['browser started with --no-sandbox']);
  const none=smoke.linuxSandboxReport(100,fakeProc({100:tree[100]}));
  assert.deepEqual(none.problems,['no renderer process found for the browser process']);
  const hidden=smoke.linuxSandboxReport(100,fakeProc({...tree,901:{ppid:110,args:['/opt/x/app','--type=renderer']}}));
  assert.deepEqual(hidden.problems,['renderer 901 status unreadable']);
  assert.deepEqual(smoke.descendants(1,[[2,1],[3,2],[4,3],[3,4]]),[2,3,4],'cycles terminate');
});
test('linuxSandboxReport: SUID chrome-sandbox layout (zygote reparented to init) is still found and checked',()=>{
  // The setuid helper cloned the zygote into a new PID namespace and was reaped: zygote and renderers hang off pid 1.
  const exe='/opt/x/app',suid=(pid:number)=>'Seccomp:\t2\nNSpid:\t'+pid+'\t3\n',unsandboxed901='Seccomp:\t0\nNSpid:\t901\n';
  const tree={100:{ppid:1,args:[exe,'--ravenloft-smoke'],status:browserStatus,exe},
    110:{ppid:1,args:[exe,'--type=zygote'],status:'Seccomp:\t0\nNSpid:\t110\t1\n',exe},
    900:{ppid:110,args:[exe,'--type=renderer'],status:suid(900),exe},
    901:{ppid:110,args:[exe,'--type=renderer'],status:suid(901),exe},
    5000:{ppid:1,args:['/other','--type=renderer'],status:'Seccomp:\t0\n',exe:'/other'}};
  const ok=smoke.linuxSandboxReport(100,fakeProc(tree));
  assert.deepEqual(ok.problems,[]);
  assert.deepEqual(ok.renderers.map((r:{pid:number})=>r.pid).sort(),[900,901]);
  const off=smoke.linuxSandboxReport(100,fakeProc({...tree,901:{...tree[901],status:unsandboxed901}}));
  assert.deepEqual(off.problems,['renderer 901 Seccomp 0 (expected 2)','renderer 901 shares the browser PID namespace']);
  // Non-dumpable renderers refuse the exe link and sit outside the tree: the pids the browser reports (CDP) cover them.
  const hiddenExe={...tree,900:{...tree[900],exe:undefined},901:{...tree[901],exe:undefined}};
  assert.deepEqual(smoke.linuxSandboxReport(100,fakeProc(hiddenExe)).problems,['no renderer process found for the browser process']);
  const viaCdp=smoke.linuxSandboxReport(100,fakeProc(hiddenExe),{rendererPids:[900,901]});
  assert.deepEqual(viaCdp.problems,[]);
  assert.deepEqual(viaCdp.renderers.map((r:{pid:number})=>r.pid),[900,901]);
  // A reported renderer that cannot be checked, or is not a renderer, fails closed.
  assert.deepEqual(smoke.linuxSandboxReport(100,fakeProc(tree),{rendererPids:[900,901,777]}).problems,['renderer 777 cmdline unreadable']);
  assert.deepEqual(smoke.linuxSandboxReport(100,fakeProc(tree),{rendererPids:[900,110]}).problems,['reported renderer 110 is not a --type=renderer process']);
  const cdpBad=smoke.linuxSandboxReport(100,fakeProc({...hiddenExe,901:{...hiddenExe[901],status:unsandboxed901}}),{rendererPids:[900,901]});
  assert.match(cdpBad.problems.join(),/renderer 901 Seccomp 0/);
});
test('linuxSandboxReport: zygote-forked renderers with a setproctitle (space-joined) cmdline and --switch=value forms',()=>{
  // After the zygote fork Chromium rewrites the title: /proc/<pid>/cmdline is ONE space-joined string plus one NUL.
  const titled=(...args:string[])=>[args.join(' ')];
  const tree={100:{ppid:1,args:['/opt/My App/app','--ravenloft-smoke'],status:browserStatus},
    110:{ppid:100,args:titled('/opt/My App/app','--type=zygote'),status:browserStatus},
    900:{ppid:110,args:titled('/opt/My App/app','--type=renderer','--lang=en-US'),status:sandboxed},
    901:{ppid:110,args:titled('/opt/My App/app','--type=renderer'),status:sandboxed}};
  const ok=smoke.linuxSandboxReport(100,fakeProc(tree));
  assert.deepEqual(ok.problems,[]);
  assert.deepEqual(ok.renderers.map((r:{pid:number})=>r.pid),[900,901]);
  const off=smoke.linuxSandboxReport(100,fakeProc({...tree,901:{...tree[901],args:titled('/opt/My App/app','--type=renderer','--no-sandbox')}}));
  assert.deepEqual(off.problems,['renderer 901 started with --no-sandbox']);
  const valued=smoke.linuxSandboxReport(100,fakeProc({...tree,100:{...tree[100],args:['/opt/My App/app','--no-sandbox=1']}}));
  assert.deepEqual(valued.problems,['browser started with --no-sandbox']);
  const rendValued=smoke.linuxSandboxReport(100,fakeProc({...tree,900:{...tree[900],args:titled('/opt/My App/app','--type=renderer','--no-sandbox=1')}}));
  assert.deepEqual(rendValued.problems,['renderer 900 started with --no-sandbox']);
  // A similarly named switch is not a sandbox-off switch.
  const similar=smoke.linuxSandboxReport(100,fakeProc({...tree,100:{...tree[100],args:['/opt/My App/app','--no-sandboxed-thing']}}));
  assert.deepEqual(similar.problems,[]);
  // SUID / CDP layout: zygote reparented to init, non-dumpable renderers found only through the reported pids.
  const suid={100:tree[100],110:{...tree[110],ppid:1},
    900:{...tree[900],ppid:110,status:'Seccomp:\t2\nNSpid:\t900\t3\n'},901:{...tree[901],ppid:110,status:'Seccomp:\t2\nNSpid:\t901\t3\n'}};
  assert.deepEqual(smoke.linuxSandboxReport(100,fakeProc(suid)).problems,['no renderer process found for the browser process']);
  const viaCdp=smoke.linuxSandboxReport(100,fakeProc(suid),{rendererPids:[900,901]});
  assert.deepEqual(viaCdp.problems,[]);
  assert.deepEqual(viaCdp.renderers.map((r:{pid:number})=>r.pid),[900,901]);
  assert.deepEqual(smoke.linuxSandboxReport(100,fakeProc(suid),{rendererPids:[900,110]}).problems,['reported renderer 110 is not a --type=renderer process']);
});
test('Packaged smoke: Stay signed in check follows the platform policy (forced sign-out keeps a session cookie)',()=>{
  const packaged=src('scripts/smoke-v5-packaged.mjs');
  assert.match(packaged,/const signin=await evaluate\('window\.ravenloft\.v5SigninStatus\(\)'\)/);
  assert.match(packaged,/if\(signin\.forced\)\{\s*assert\.equal\(signin\.days,0[^\n]*\n\s*assert\.equal\(smokeCookie\.session,true/);
  assert.match(packaged,/Signin-forced-signout pass/);
  assert.match(packaged,/\}else\{[\s\S]*?assert\.equal\(smokeCookie\.session,false,'session cookie was not converted'\)[\s\S]*?Signin-cookie-keep pass/);
  assert.match(packaged,/if\(linux\)await until\(async\(\)=>\{linuxSandbox=await linuxSandboxNow\(\);/,'first Linux sandbox check is retried');
});
test('rendererPidsFromProcessInfo keeps only renderer pids from SystemInfo.getProcessInfo',()=>{
  assert.deepEqual(smoke.rendererPidsFromProcessInfo({id:1,result:{processInfo:[{type:'browser',id:100},{type:'renderer',id:900},
    {type:'GPU',id:950},{type:'renderer',id:901},{type:'renderer',id:-1},{type:'renderer',id:'902'}]}}),[900,901]);
  assert.deepEqual(smoke.rendererPidsFromProcessInfo({id:1,error:{message:'not found'}}),[]);
  assert.deepEqual(smoke.rendererPidsFromProcessInfo(undefined),[]);
});
test('Linux only: this test process has no sandboxed renderer and its /proc metrics are readable',{skip:process.platform!=='linux'&&'reads the real /proc of this test process'},()=>{
  const usage=smoke.processUsage(process.pid);
  assert.ok(usage.CPU>=0&&usage.WorkingSet64>0);
  assert.deepEqual(smoke.linuxSandboxReport(process.pid,smoke.realProc).problems,['no renderer process found for the browser process']);
});

// ---------- smokes are wired through the helper ----------
test('Both packaged smokes use the shared helper (no hard-coded win-unpacked, LOCALAPPDATA root or --headless)',()=>{
  const packaged=src('scripts/smoke-v5-packaged.mjs'),refusal=src('scripts/smoke-v5-isolation-refusal.mjs');
  for(const text of [packaged,refusal]){
    assert.match(text,/from '\.\/smoke-platform\.mjs'/);
    assert.match(text,/packagedExecutable\(/);
    assert.match(text,/console\.log\('Smoke executable: '\+(exe|executable)\);/);
    assert.ok(text.indexOf("console.log('Smoke executable: '")<text.indexOf('spawn('),'printed before any launch');
    assert.match(text,/smokeArgs\(\)/);
    assert.match(text,/linuxLaunchProblem\(\)/);
    assert.doesNotMatch(text,/win-unpacked/);
    assert.doesNotMatch(text,/'--headless'/);
    assert.doesNotMatch(text,/--no-sandbox/);
  }
  assert.match(packaged,/env:smokeEnv\(process\.env,root,process\.platform,\{RAVENLOFT_V5_PROFILE:profile,RAVENLOFT_V5_DATA:campaign,RAVENLOFT_V5_RECEIVER_PORT:'0'\}\)/);
  assert.match(packaged,/const logFile=startupLog\(launchOptions\.env\);/);
  assert.match(packaged,/linuxSandboxReport\(child\.pid,realProc,\{rendererPids:await cdpRendererPids\(port\)\}\)/);
  // The embed renderers (remote content) are checked after each view opens, not only the app's own renderer.
  const roll20Open=packaged.indexOf("'Roll20 sandbox failed to attach'"),ddbOpen=packaged.indexOf("'D&D Beyond view failed to attach'");
  assert.ok(packaged.indexOf("linuxEmbedSandbox('Roll20 view',linuxRenderers)")>roll20Open&&roll20Open>0);
  assert.ok(packaged.indexOf("linuxEmbedSandbox('D&D Beyond view',linuxRenderers)")>ddbOpen&&ddbOpen>0);
  assert.match(refusal,/logFor=env=>startupLog\(env,'win32'\);/);
  assert.match(refusal,/logFor=env=>startupLog\(env,'linux'\);/);
  // The refusal smoke has no upper-case case on Linux: the posix guard compares by identity, not by case.
  const linuxCases=refusal.slice(refusal.indexOf('}else{'));
  assert.doesNotMatch(linuxCases.slice(0,linuxCases.indexOf('baseEnv=')),/toUpperCase/);
});

// ---------- Linux CI workflow (linux.yml calls the reusable linux-package.yml) ----------
const ciYml=()=>src('.github/workflows/linux.yml');
const packageYml=()=>src('.github/workflows/linux-package.yml');
/** The text of the top-level job `name` (two-space indented key) up to the next job or the end. */
function jobBlock(yml:string,name:string){
  const start=yml.indexOf('\n  '+name+':\n');
  assert.ok(start>=0,'missing job '+name);
  const rest=yml.slice(start+1),next=rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
  return next<0?rest:rest.slice(0,next+2);
}
/** The YAML list item of the step named `name`, up to the next step. */
function stepBlock(yml:string,name:string){
  const start=yml.indexOf('      - name: '+name);
  assert.ok(start>=0,'missing step '+name);
  const next=yml.indexOf('\n      - ',start+1);
  return next<0?yml.slice(start):yml.slice(start,next);
}
const RELEASE_STEP='Draft Linux test-kit release';

test('Linux CI workflow: ubuntu-24.04, build before test, deb gate, SUID helper, Xvfb smokes, never uploads installers',()=>{
  const ci=ciYml(),yml=packageYml();
  assert.match(ci,/runs-on: ubuntu-24\.04/);
  assert.match(yml,/runs-on: ubuntu-24\.04/);
  const testJob=jobBlock(ci,'test');
  assert.ok(testJob.indexOf('npm run build')>0&&testJob.indexOf('npm run build')<testJob.indexOf('npm test'),'build before test');
  const steps=['npm ci','npm run check','npm run build','npm test','npm run package:linux','node scripts/check-deb.mjs',
    'sudo chmod 4755','xvfb-run -a -s "-screen 0 1920x1080x24" node scripts/smoke-v5-packaged.mjs','xvfb-run -a node scripts/smoke-v5-isolation-refusal.mjs',
    'sudo apt-get install -y "./$deb"','RAVENLOFT_PACKAGED_EXE=','- name: '+RELEASE_STEP];
  let at=0;
  for(const step of steps){const i=yml.indexOf(step,at);assert.ok(i>=0,'missing or out of order: '+step);at=i;}
  for(const text of [ci,yml]){
    assert.doesNotMatch(text,/upload-artifact/,'never uploads installers or packages');
    assert.doesNotMatch(text,/--no-sandbox|ELECTRON_DISABLE_SANDBOX|disable-setuid-sandbox/);
    assert.doesNotMatch(text,/secrets\./,'no repository secret (bot token, Discord secret) is used');
    assert.doesNotMatch(text,/sudo node|sudo xvfb-run|sudo -E/,'smokes never run as root');
    assert.doesNotMatch(text,/pull_request_target/);
    assert.equal((text.match(/actions\/checkout@/g)||[]).length,(text.match(/\n {10}persist-credentials: false\n/g)||[]).length,'every checkout drops git credentials');
  }
  // The only token anywhere is the workflow's own GITHUB_TOKEN, and only in the release step's environment.
  assert.doesNotMatch(ci.replace(/^#.*$/gm,''),/TOKEN|github\.token/);
  const code=yml.replace(/^\s*#.*$/gm,'');
  const release=code.indexOf('- name: '+RELEASE_STEP);
  const tokens=[...code.matchAll(/TOKEN|github\.token/g)].map(m=>m.index!);
  assert.ok(tokens.length>0&&tokens.every(i=>i>release),'token used outside the test-kit step');
  assert.match(stepBlock(yml,RELEASE_STEP),/\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n/);
  assert.equal((yml.match(/GH_TOKEN/g)||[]).length,1);
});

test('Linux CI: packaging runs on push or by hand; contents: write only for the workflow_dispatch caller',()=>{
  const ci=ciYml(),yml=packageYml();
  assert.match(ci,/\non:\n {2}push:\n {4}branches: \[main, "qa\/linux-release-\*"\]\n {2}pull_request:\n {2}workflow_dispatch:\n/);
  assert.match(ci,/\npermissions:\n {2}contents: read\n/,'workflow default is read-only');
  const push=jobBlock(ci,'package-and-smoke'),kit=jobBlock(ci,'test-kit');
  assert.match(push,/\n {4}if: github\.event_name == 'push'\n/);
  assert.match(push,/\n {4}permissions:\n {6}contents: read\n/);
  assert.match(push,/\n {4}uses: \.\/\.github\/workflows\/linux-package\.yml\n {4}with:\n {6}test-kit: false\n/);
  assert.match(kit,/\n {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/main'\n/,'test kit only from main');
  assert.match(kit,/\n {4}concurrency:\n {6}group: linux-test-kit\n {6}cancel-in-progress: false\n/,'one test-kit run at a time, never cancelled midway');
  assert.match(kit,/\n {4}permissions:\n {6}contents: write\n/);
  assert.match(kit,/\n {4}uses: \.\/\.github\/workflows\/linux-package\.yml\n {4}with:\n {6}test-kit: true\n/);
  for(const job of [push,kit])assert.match(job,/\n {4}needs: test\n/);
  assert.equal((ci.replace(/^#.*$/gm,'').match(/contents: write/g)||[]).length,1,'write is granted to the test-kit caller only');
  assert.doesNotMatch(jobBlock(ci,'test'),/permissions:/,'the test job keeps the read-only default');
  // The reusable workflow is callable only from a workflow and never sets permissions (so it cannot raise them).
  assert.match(yml,/\non:\n {2}workflow_call:\n/);
  assert.doesNotMatch(yml,/\n {2}(push|pull_request|workflow_dispatch|schedule|release):/);
  assert.doesNotMatch(yml,/^\s*permissions:/m);
});

test('Linux CI: the test kit is a DRAFT release, made only on workflow_dispatch, after every smoke, from the tested .deb',()=>{
  const yml=packageYml(),step=stepBlock(yml,RELEASE_STEP),at=yml.indexOf('- name: '+RELEASE_STEP);
  assert.match(step,/\n {8}if: inputs\.test-kit && github\.event_name == 'workflow_dispatch'\n/);
  // It is the job's final step, after the deb gate and all three smokes, and nothing lets it run after a failure.
  assert.equal(yml.indexOf('\n      - ',at),-1,'release step is the last step');
  for(const earlier of ['node scripts/check-deb.mjs','smoke-v5-isolation-refusal.mjs','RAVENLOFT_PACKAGED_EXE='])
    assert.ok(yml.lastIndexOf(earlier)<at,earlier+' runs before the release');
  assert.doesNotMatch(yml,/continue-on-error|always\(\)|failure\(\)/);
  // Draft only: the single gh release call creates a draft; nothing publishes, edits or uploads to a release.
  const creates=[...step.matchAll(/gh release create(?:[^\n]*\\\n)*[^\n]*/g)].map(m=>m[0]);
  assert.equal(creates.length,1);
  assert.match(creates[0],/ --draft /);
  assert.doesNotMatch(step,/gh release (edit|delete|upload)|--draft=false|draft.?:.?false|make_latest|--latest/);
  assert.doesNotMatch(yml.replace(step,''),/gh (release|api)/,'gh is used only by the release step');
  // Only DRAFT releases are deleted; any non-draft release with the same tag stops the step first.
  assert.match(step,/select\(\.tag_name == env\.TAG\)/);
  assert.match(step,/if \[ "\$draft" != "true" \]; then echo "::error::[^"]*"; exit 1; fi/);
  assert.ok(step.indexOf('exit 1; fi\n          done')<step.indexOf('-X DELETE'),'non-draft check runs before any delete');
  assert.equal((step.match(/-X DELETE/g)||[]).length,1);
  assert.match(step,/gh api -X DELETE "repos\/\$GITHUB_REPOSITORY\/releases\/\$id"/);
  // Right before each DELETE the release is fetched again and must still be a draft, or the step fails.
  assert.match(step,/\n {12}still_draft=\$\(gh api "repos\/\$GITHUB_REPOSITORY\/releases\/\$id" --jq \.draft\)\n {12}if \[ "\$still_draft" != "true" \]; then echo "::error::[^"]*"; exit 1; fi\n {12}echo "Deleting[^\n]*\n {12}gh api -X DELETE /);
  // --paginate runs --jq per page: one .draft per line, and exactly one line, equal to true.
  assert.match(step,/created=\$\(TAG="\$tag" gh api --paginate "repos\/\$GITHUB_REPOSITORY\/releases\?per_page=100" \\\n\s*--jq '\.\[\] \| select\(\.tag_name == env\.TAG\) \| \.draft'\)/);
  assert.doesNotMatch(step,/tostring|map\(\.draft\)/,'no per-page array that pagination would split');
  assert.match(step,/if \[ "\$created" != "true" \]/,'afterwards exactly one draft carries the tag');
  // Named for the package.json version; ships the tested .deb (no rebuild), SHA256SUMS, the guide and the script.
  assert.match(step,/version=\$\(node -p "require\('\.\/package\.json'\)\.version"\)\n\s*tag="linux-test-v\$version"/);
  assert.doesNotMatch(step,/npm run (package|build)|electron-builder/,'no rebuild in the release step');
  assert.match(step,/debs=\("\$RELEASE_DIR"\/\*\.deb\)/);
  assert.match(step,/RELEASE_DIR: \$\{\{ steps\.out\.outputs\.dir \}\}/,'the same release folder the smokes used');
  assert.match(step,/sha256sum -- \*\.deb LINUX-TESTING\.md setup-linux\.sh requirements\.txt > SHA256SUMS && sha256sum -c SHA256SUMS/);
  for(const asset of ['"$kit"/*.deb','"$kit/SHA256SUMS"','"$kit/LINUX-TESTING.md"','"$kit/setup-linux.sh"','"$kit/requirements.txt"'])assert.ok(step.includes(asset),asset);
  assert.match(step,/install -m 0755 -- voice\/setup-linux\.sh/);
  assert.match(step,/--target "\$GITHUB_SHA"/);
});
