// Linux port task 3: credentials, permissions, sandbox and visible refusals.
// Pure policies with injected backends/fakes run everywhere; real-permission checks run only on Linux.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync,writeFileSync,existsSync,readdirSync,statSync,mkdirSync,readlinkSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {ensurePrivateDir,tightenPrivateFile,writePrivateFile,writePrivateFileAtomic,assertOwnedDirectory,PrivateFolderError,type PrivateFs,type PrivateStat} from '../src/desktop/private-files.ts';
import {secretStorePolicy,signinPolicy,signinPolicyStatus,effectiveSigninDays,checkSigninChoice,weakSecretBackend,sandboxSwitchProblem,parseSeccompMode,
  rendererSandboxProblem,nsPidDepth,embedSandboxGuard,SANDBOX_OFF_SWITCHES,WINDOWS_TOKEN_NOTE,type ProcReader} from '../src/desktop/platform-security.ts';
import {ensureDiagnosticsDir,diagnosticsLogFile,removeThrowawayProfile} from '../src/desktop/platform-paths.ts';
import {refuseUnsandboxedOpen,enforceRendererSandbox} from '../src/desktop/embed-sandbox-check.ts';
import {BardBotController} from '../src/desktop/bardbot-control.ts';

const src=(rel:string)=>readFileSync(new URL('../'+rel,import.meta.url),'utf8');

// ---------- fake posix filesystem ----------
interface Node{kind:'dir'|'file'|'link';uid:number;mode:number;text?:string}
function fakeFs(initial:Record<string,Node>={},uid=1000){
  const nodes=new Map(Object.entries(initial));
  const calls:string[]=[];
  const stat=(p:string):PrivateStat=>{
    const n=nodes.get(p);
    if(!n)throw Object.assign(Error('ENOENT '+p),{code:'ENOENT'});
    return {uid:n.uid,mode:n.mode,isDirectory:()=>n.kind==='dir',isSymbolicLink:()=>n.kind==='link'};
  };
  const fs:PrivateFs={
    mkdirSync:(p,o)=>{calls.push('mkdir '+p+' '+(o.mode??'-').toString(8));if(!nodes.has(p))nodes.set(p,{kind:'dir',uid,mode:o.mode??0o755});},
    chmodSync:(p,m)=>{calls.push('chmod '+p+' '+m.toString(8));const n=nodes.get(p);if(!n)throw Error('ENOENT');if(n.uid!==uid)throw Error('EPERM');n.mode=m;},
    lstatSync:stat,
    existsSync:p=>nodes.has(p),
    writeFileSync:(p,d,o)=>{
      calls.push('write '+p+' '+o.flag+' '+(o.mode??'-').toString(8));
      if(o.flag==='wx'&&nodes.has(p))throw Object.assign(Error('EEXIST'),{code:'EEXIST'});
      const old=nodes.get(p);
      nodes.set(p,{kind:'file',uid:old?.uid??uid,mode:old?old.mode:(o.mode??0o644),text:String(d)});
    },
    renameSync:(a,b)=>{calls.push('rename '+a+' '+b);const n=nodes.get(a);if(!n)throw Error('ENOENT');nodes.delete(a);nodes.set(b,n);},
    unlinkSync:p=>{calls.push('unlink '+p);nodes.delete(p);},
    getuid:()=>uid
  };
  return {fs,nodes,calls};
}

test('ensurePrivateDir: Windows is a plain recursive mkdir (unchanged); posix creates 0700, checks the owner and chmods',()=>{
  const win=fakeFs();
  assert.equal(ensurePrivateDir('C:\\V5\\campaign','win32',win.fs),'C:\\V5\\campaign');
  assert.deepEqual(win.calls,['mkdir C:\\V5\\campaign -']);
  const posix=fakeFs({'/home/gm/.config/ravenloft-living-chronicle':{kind:'dir',uid:1000,mode:0o755}});
  assert.equal(ensurePrivateDir('/home/gm/.config/ravenloft-living-chronicle','posix',posix.fs),'/home/gm/.config/ravenloft-living-chronicle');
  assert.equal(posix.nodes.get('/home/gm/.config/ravenloft-living-chronicle')!.mode,0o700,'an existing 0755 folder is tightened');
  assert.deepEqual(posix.calls,['mkdir /home/gm/.config/ravenloft-living-chronicle 700','chmod /home/gm/.config/ravenloft-living-chronicle 700']);
  const fresh=fakeFs();
  ensurePrivateDir('/srv/qa/v5',  'posix',fresh.fs);
  assert.equal(fresh.nodes.get('/srv/qa/v5')!.mode,0o700);
});
test('ensurePrivateDir refuses another account\'s folder, symlinks, files and relative paths on posix',()=>{
  const {fs}=fakeFs({'/tmp/x':{kind:'dir',uid:0,mode:0o777},'/tmp/link':{kind:'link',uid:1000,mode:0o777},'/tmp/file':{kind:'file',uid:1000,mode:0o600}});
  assert.throws(()=>ensurePrivateDir('/tmp/x','posix',fs),(e:unknown)=>e instanceof PrivateFolderError&&/another account \(uid 0\)/.test((e as Error).message));
  assert.throws(()=>ensurePrivateDir('/tmp/link','posix',fs),/not a real folder/);
  assert.throws(()=>ensurePrivateDir('/tmp/file','posix',fs),/not a real folder/);
  assert.throws(()=>ensurePrivateDir('relative/v5','posix',fs),/absolute/);
  assert.throws(()=>ensurePrivateDir('','posix',fs),/absolute/);
  const noUid=fakeFs({'/srv/v5':{kind:'dir',uid:1000,mode:0o700}});
  noUid.fs.getuid=()=>undefined;
  assert.throws(()=>assertOwnedDirectory('/srv/v5',noUid.fs),/Cannot determine/);
});
test('ensurePrivateDir fails when group/other bits survive chmod (e.g. a filesystem that ignores modes)',()=>{
  const {fs}=fakeFs({'/mnt/odd':{kind:'dir',uid:1000,mode:0o777}});
  fs.chmodSync=()=>{};
  assert.throws(()=>ensurePrivateDir('/mnt/odd','posix',fs),/still accessible to other accounts/);
});
test('Private files: posix exports/backups are 0600 (also when the file already existed); Windows writes exactly as before',()=>{
  const win=fakeFs();
  writePrivateFile('C:\\out\\recap.md','secret','win32',win.fs);
  assert.deepEqual(win.calls,['write C:\\out\\recap.md w -']);
  tightenPrivateFile('C:\\out\\recap.md','win32',win.fs);
  assert.equal(win.calls.length,1,'no chmod on Windows');
  const posix=fakeFs({'/home/gm/old.md':{kind:'file',uid:1000,mode:0o644,text:'x'}});
  writePrivateFile('/home/gm/new.md','secret','posix',posix.fs);
  writePrivateFile('/home/gm/old.md','secret','posix',posix.fs);
  assert.equal(posix.nodes.get('/home/gm/new.md')!.mode,0o600);
  assert.equal(posix.nodes.get('/home/gm/old.md')!.mode,0o600,'an existing 0644 file is tightened');
  assert.equal(posix.nodes.get('/home/gm/old.md')!.text,'secret');
  // fix 2: the content never lands in the old 0644 inode: a fresh 0600 wx sibling is renamed over it.
  const over=fakeFs({'/home/gm/gm.md':{kind:'file',uid:1000,mode:0o644,text:'old'}});
  writePrivateFile('/home/gm/gm.md','GM secrets','posix',over.fs,()=>'r1');
  assert.deepEqual(over.calls,['write /home/gm/gm.md.r1.pending wx 600','rename /home/gm/gm.md.r1.pending /home/gm/gm.md']);
  assert.equal(over.nodes.get('/home/gm/gm.md')!.mode,0o600);
  assert.equal(over.nodes.get('/home/gm/gm.md')!.text,'GM secrets');
  // A symlink at the chosen path is replaced, not followed.
  const link=fakeFs({'/home/gm/l.md':{kind:'link',uid:1000,mode:0o777}});
  writePrivateFile('/home/gm/l.md','x','posix',link.fs,()=>'r2');
  assert.equal(link.nodes.get('/home/gm/l.md')!.kind,'file');
  posix.nodes.set('/v5/backups/1.sqlite',{kind:'file',uid:1000,mode:0o644});
  tightenPrivateFile('/v5/backups/1.sqlite','posix',posix.fs);
  tightenPrivateFile('/v5/backups/missing.sqlite','posix',posix.fs);
  assert.equal(posix.nodes.get('/v5/backups/1.sqlite')!.mode,0o600);
});
test('Atomic private writes use a fresh random wx temporary, never a stale/planted .pending, and clean up on failure',()=>{
  const {fs,nodes,calls}=fakeFs({'/v5/bardbot/config.json.pending':{kind:'file',uid:0,mode:0o666,text:'planted'}});
  writePrivateFileAtomic('/v5/bardbot/config.json','{"a":1}',fs,()=>'abc');
  assert.deepEqual(calls,['write /v5/bardbot/config.json.abc.pending wx 600','rename /v5/bardbot/config.json.abc.pending /v5/bardbot/config.json']);
  assert.equal(nodes.get('/v5/bardbot/config.json')!.mode,0o600);
  assert.equal(nodes.get('/v5/bardbot/config.json.pending')!.text,'planted','the planted file is never written through');
  const failing=fakeFs();
  failing.fs.renameSync=()=>{throw Error('EXDEV');};
  assert.throws(()=>writePrivateFileAtomic('/v5/c.json','x',failing.fs,()=>'t1'),/EXDEV/);
  assert.equal(failing.nodes.has('/v5/c.json.t1.pending'),false,'temporary removed after a failed rename');
  const collide=fakeFs({'/v5/c.json.same.pending':{kind:'file',uid:1000,mode:0o600}});
  assert.throws(()=>writePrivateFileAtomic('/v5/c.json','x',collide.fs,()=>'same'),/EEXIST/);
});
test('Diagnostics folder on posix: refuses a symlink or another account\'s folder when an lstat is available',()=>{
  const {fs}=fakeFs({'/s/link':{kind:'link',uid:1000,mode:0o777},'/s/root':{kind:'dir',uid:0,mode:0o700},'/s/mine':{kind:'dir',uid:1000,mode:0o755}});
  assert.throws(()=>ensureDiagnosticsDir('/s/link','posix',fs),/not a real folder/);
  assert.throws(()=>ensureDiagnosticsDir('/s/root','posix',fs),/another account/);
  assert.equal(ensureDiagnosticsDir('/s/mine','posix',fs),'/s/mine');
  // The original two-function fake (no lstat) keeps working.
  const calls:string[]=[];
  ensureDiagnosticsDir('/s/old','posix',{mkdirSync:p=>{calls.push('mkdir '+p);},chmodSync:p=>{calls.push('chmod '+p);}});
  assert.deepEqual(calls,['mkdir /s/old','chmod /s/old']);
});

// ---------- secret storage policy ----------
test('Bot-token policy: Windows unchanged; Linux refuses basic_text/unknown/missing backends with keyring guidance',()=>{
  assert.deepEqual(secretStorePolicy('win32',undefined,true),{ok:true,reason:'',note:WINDOWS_TOKEN_NOTE});
  assert.equal(secretStorePolicy('win32','basic_text',true).ok,true,'Windows never consults the Linux backend');
  assert.equal(secretStorePolicy('win32',undefined,false).reason,'Windows account encryption is unavailable; refusing to store a bot token');
  for(const backend of ['basic_text','unknown','',undefined,null]){
    const p=secretStorePolicy('linux',backend,true);
    assert.equal(p.ok,false,String(backend));
    assert.match(p.reason,/no desktop keyring/);
    assert.match(p.reason,/GNOME Keyring/);
    assert.match(p.reason,/--password-store=gnome-libsecret/);
    assert.doesNotMatch(p.note+p.reason,/Windows/);
  }
  const locked=secretStorePolicy('linux','gnome_libsecret',false);
  assert.equal(locked.ok,false);assert.match(locked.reason,/locked or unavailable/);
  for(const [backend,label] of [['gnome_libsecret','GNOME Keyring'],['kwallet5','KWallet'],['kwallet6','KWallet']] as const){
    const p=secretStorePolicy('linux',backend,true);
    assert.equal(p.ok,true);assert.equal(p.reason,'');assert.match(p.note,new RegExp(label));
  }
  assert.equal(weakSecretBackend('kwallet'),false);
  assert.equal(weakSecretBackend('basic_text'),true);
});
test('Stay signed in: Windows keeps every choice with accurate copy; Linux without a keyring forces sign-out on quit',()=>{
  const win=signinPolicy('win32',undefined);
  assert.equal(win.forcedDays,null);
  assert.doesNotMatch(win.note,/encrypted/,'the Windows build has no cookie-encryption fuse, so the copy must not claim encryption');
  assert.match(win.note,/Windows account/);
  assert.equal(effectiveSigninDays(30,win),30);
  assert.equal(checkSigninChoice(7,win),7);
  for(const backend of ['basic_text','unknown',undefined]){
    const weak=signinPolicy('linux',backend);
    assert.equal(weak.forcedDays,0);
    assert.match(weak.reason,/signs out of Roll20 and D&D Beyond when it quits/);
    assert.equal(effectiveSigninDays(30,weak),0,'a stored 30-day choice is ignored');
    assert.throws(()=>checkSigninChoice(7,weak),/no desktop keyring|No desktop keyring/);
    assert.equal(checkSigninChoice(0,weak),0);
  }
  // fix 2: a keyring backend that is locked/unavailable also forces sign-out on quit; Windows ignores the flag.
  for(const backend of ['gnome_libsecret','kwallet6'] as const){
    const locked=signinPolicy('linux',backend,false);
    assert.equal(locked.forcedDays,0);
    assert.match(locked.reason,/locked or unavailable/);
    assert.doesNotMatch(locked.note,/encrypted/);
    assert.equal(effectiveSigninDays(30,locked),0);
    assert.throws(()=>checkSigninChoice(7,locked),/locked or unavailable/);
  }
  assert.deepEqual(signinPolicy('win32',undefined,false),win);
  assert.equal(signinPolicy('linux','gnome_libsecret',true).forcedDays,null);
  const keyring=signinPolicy('linux','kwallet6');
  assert.equal(keyring.forcedDays,null);
  assert.match(keyring.note,/desktop keyring \(KWallet\)/);
  assert.doesNotMatch(keyring.note,/Windows/);
});
test('Bard bot controller: Linux refuses to store a token on basic_text and explains why; Windows status copy unchanged',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-secret-'));
  try{
    const crypt=(backend:string)=>({isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from(v),decryptString:(b:Buffer)=>b.toString(),getSelectedStorageBackend:()=>backend});
    const linux=new BardBotController(path.join(dir,'bardbot'),path.join(dir,'missing.cjs'),crypt('basic_text'),'node',()=>{},()=>null,'linux');
    assert.throws(()=>linux.save('111111111111111','222222222222222','x'.repeat(40)),/no desktop keyring/);
    assert.equal(existsSync(path.join(dir,'bardbot')),false,'nothing is written when refused');
    const status=linux.status();
    assert.match(status.secretProblem,/GNOME Keyring/);
    assert.doesNotMatch(status.secretNote,/Windows/);
    // A token saved earlier (another session/backend) is not used on a weak backend either.
    mkdirSync(path.join(dir,'bardbot'));
    writeFileSync(path.join(dir,'bardbot','config.json'),JSON.stringify({guildId:'111111111111111',gmUserId:'222222222222222',botTokenEncrypted:'eA==',applicationId:'333333333333333'}));
    writeFileSync(path.join(dir,'missing.cjs'),'');
    assert.throws(()=>linux.start(),/no desktop keyring/);
    const broken=new BardBotController(path.join(dir,'bardbot'),path.join(dir,'missing.cjs'),
      {...crypt('gnome_libsecret'),decryptString:()=>{throw Error('bad key');}},'node',()=>{},()=>null,'linux');
    assert.throws(()=>broken.start(),/Re-enter the token/);
    const win=new BardBotController(path.join(dir,'w'),path.join(dir,'missing.cjs'),crypt('basic_text'),'node',()=>{},()=>null,'win32');
    assert.equal(win.status().secretNote,WINDOWS_TOKEN_NOTE);
    assert.equal(win.status().secretProblem,'');
    const winBroken=new BardBotController(path.join(dir,'bardbot'),path.join(dir,'missing.cjs'),
      {...crypt('basic_text'),decryptString:()=>{throw Error('bad key');}},'node',()=>{},()=>null,'win32');
    assert.throws(()=>winBroken.start(),/^Error: Could not unlock the stored Discord token for this Windows account$/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('Bard bot controller asks isEncryptionAvailable() before the backend, which reads unknown until then',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-secret-order-'));
  try{
    let initialised=false;const calls:string[]=[];
    const crypt={isEncryptionAvailable:()=>{calls.push('available');initialised=true;return true;},
      encryptString:(v:string)=>Buffer.from(v),decryptString:(b:Buffer)=>b.toString(),
      getSelectedStorageBackend:()=>{calls.push('backend');return (initialised?'gnome_libsecret':'unknown') as 'gnome_libsecret'|'unknown';}};
    const linux=new BardBotController(path.join(dir,'bardbot'),path.join(dir,'missing.cjs'),crypt,'node',()=>{},()=>null,'linux');
    assert.equal(linux.status().secretProblem,'','a real keyring is not misread as unknown');
    assert.deepEqual(calls.slice(0,2),['available','backend']);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
test('Bard bot config is written through a random wx temporary: a stale config.json.pending is never reused',{skip:process.platform!=='win32'&&process.platform!=='linux'},()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-config-'));
  try{
    const folder=path.join(dir,'bardbot');
    mkdirSync(folder);
    writeFileSync(path.join(folder,'config.json.pending'),'stale');
    const crypt={isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from('C:'+v),decryptString:(b:Buffer)=>b.toString().slice(2),getSelectedStorageBackend:()=>'gnome_libsecret'};
    const c=new BardBotController(folder,path.join(dir,'missing.cjs'),crypt);
    c.save('111111111111111','222222222222222','t'.repeat(40));
    assert.equal(readFileSync(path.join(folder,'config.json.pending'),'utf8'),'stale');
    assert.deepEqual(readdirSync(folder).sort(),['config.json','config.json.pending']);
    if(process.platform==='linux'){
      assert.equal(statSync(path.join(folder,'config.json')).mode&0o777,0o600);
      assert.equal(statSync(folder).mode&0o777,0o700);
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
});

// ---------- sandbox guard ----------
test('Sandbox switches: any sandbox-off switch or ELECTRON_DISABLE_SANDBOX refuses embeds on Linux; Windows never refuses',()=>{
  assert.equal(sandboxSwitchProblem('win32',()=>true,{ELECTRON_DISABLE_SANDBOX:'1'}),'');
  assert.equal(sandboxSwitchProblem('linux',()=>false,{}),'');
  for(const name of SANDBOX_OFF_SWITCHES){
    const why=sandboxSwitchProblem('linux',s=>s===name,{});
    assert.match(why,new RegExp('--'+name));
    assert.match(why,/web browser/);
  }
  assert.match(sandboxSwitchProblem('linux',()=>false,{ELECTRON_DISABLE_SANDBOX:''}),/ELECTRON_DISABLE_SANDBOX/);
});
test('Renderer sandbox from /proc: Seccomp filter mode 2 and a separate PID namespace are required; unreadable fails closed',()=>{
  assert.equal(parseSeccompMode('Name:\tchrome\nSeccomp:\t2\nSeccomp_filters:\t1\n'),2);
  assert.equal(parseSeccompMode('Seccomp:\t0\n'),0);
  assert.equal(parseSeccompMode('Name:\tx\n'),null);
  const proc=(status:string|null,ns:string|null,self='pid:[4026531836]'):ProcReader=>({
    readFile:p=>{if(status===null||p!=='/proc/4242/status')throw Error('ENOENT');return status;},
    readlink:p=>{if(p==='/proc/self/ns/pid')return self;if(ns===null)throw Error('EACCES');return ns;}
  });
  assert.equal(rendererSandboxProblem(4242,'linux',proc('Seccomp:\t2\n','pid:[4026532999]')),'');
  assert.match(rendererSandboxProblem(4242,'linux',proc('Seccomp:\t0\n','pid:[4026532999]')),/no seccomp sandbox \(Seccomp mode 0\)/);
  assert.match(rendererSandboxProblem(4242,'linux',proc('Name:\tx\n','pid:[4026532999]')),/Seccomp mode unknown/);
  assert.match(rendererSandboxProblem(4242,'linux',proc('Seccomp:\t2\n','pid:[4026531836]')),/shares Gloam Chronicle/);
  assert.match(rendererSandboxProblem(4242,'linux',proc(null,'x')),/\/proc unavailable/);
  assert.match(rendererSandboxProblem(4242,'linux',proc('Seccomp:\t2\n',null)),/PID namespace unreadable/);
  assert.match(rendererSandboxProblem(0,'linux',proc('Seccomp:\t2\n','y')),/no renderer process/);
  assert.equal(rendererSandboxProblem(0,'win32',proc(null,null)),'');
  // NSpid (world-readable) decides when both status files have it: works for non-dumpable setuid-sandbox renderers.
  assert.equal(nsPidDepth('Name:\tx\nNSpid:\t812\t1\nNSpgid:\t1\n'),2);
  assert.equal(nsPidDepth('NSpid:\t812\n'),1);
  assert.equal(nsPidDepth('Name:\tx\n'),null);
  const ns=(renderer:string,self:string):ProcReader=>({
    readFile:p=>p==='/proc/4242/status'?renderer:p==='/proc/self/status'?self:(()=>{throw Error('ENOENT');})(),
    readlink:()=>{throw Error('EACCES: non-dumpable');}
  });
  assert.equal(rendererSandboxProblem(4242,'linux',ns('Seccomp:\t2\nNSpid:\t4242\t2\n','NSpid:\t4000\n')),'');
  assert.match(rendererSandboxProblem(4242,'linux',ns('Seccomp:\t2\nNSpid:\t4242\n','NSpid:\t4000\n')),/shares Gloam Chronicle/);
  assert.match(rendererSandboxProblem(4242,'linux',ns('Seccomp:\t2\nNSpid:\t4242\t7\n','NSpid:\t4000\t9\n')),/shares Gloam Chronicle/,'Gloam Chronicle itself in a container: depth must exceed its own');
  assert.equal(rendererSandboxProblem(4242,'linux',ns('Seccomp:\t2\nNSpid:\t4242\t7\t2\n','NSpid:\t4000\t9\n')),'');
  const guard=embedSandboxGuard('linux',()=>false,{},proc('Seccomp:\t2\n','pid:[4026532999]'));
  assert.equal(guard.preflight({webContents:{getOSProcessId:()=>4242}}),'');
  assert.equal(guard.renderer({getOSProcessId:()=>4242}),'');
  const off=embedSandboxGuard('linux',s=>s==='no-sandbox',{},proc('Seccomp:\t2\n','pid:[4026532999]'));
  assert.match(off.preflight({webContents:{getOSProcessId:()=>4242}}),/--no-sandbox/);
});
test('Linux: this very test process is not a sandboxed renderer, so the /proc check refuses it',{skip:process.platform!=='linux'},()=>{
  const real:ProcReader={readFile:p=>readFileSync(p,'utf8'),readlink:p=>readlinkSync(p)};
  assert.notEqual(rendererSandboxProblem(process.pid,'linux',real),'');
});

// ---------- wiring (source text; Windows code paths must stay as they were) ----------
test('bootstrap: umask 077 is the first statement on Linux; refusals and failures wait for ready before the dialog',()=>{
  const boot=src('src/desktop/bootstrap.mjs');
  const firstStatement=boot.indexOf("if(process.platform!=='win32')process.umask(0o077);");
  assert.ok(firstStatement>0&&firstStatement<boot.indexOf('const root=diagnosticsDir()'));
  // Started, never awaited, during module evaluation (Electron's 'ready' waits for the entry module).
  assert.match(boot,/e\.v5RefusalDialog&&e\.v5TemporaryUserData\)startShowAfterReady\(e\.v5RefusalDialog\.title,e\.v5RefusalDialog\.text,78,e\.v5TemporaryUserData\|\|'',linuxDialogDeps\)/);
  assert.doesNotMatch(boot,/await (start)?showAfterReady/i);
  const failure=src('src/desktop/startup-failure.ts');
  assert.match(failure,/await app\.whenReady\(\);\s*try\{dialog\.showErrorBox\(title,text\);\}catch\{\}/);
  assert.match(failure,/app\.exit\(code\)/);
  // Windows failure dialog unchanged.
  assert.match(boot,/electron\.dialog\?\.showErrorBox\?\.\('Gloam Chronicle startup failed','Startup failed\. Diagnostic log: '\+logfile\+'\\n\\n'\+String\(e\)\.slice\(0,400\)\);\s*electron\.app\?\.quit\?\.\(\);/);
});
test('main: Linux refusal parks userData in a temporary folder before ready; private folders, files and embeds are wired posix-only',()=>{
  const main=src('src/desktop/main.ts');
  const refuse=main.slice(main.indexOf('function refuseIsolation'),main.indexOf('function finalizeOrRefuse'));
  // Task 6 (intended change): the smoke switch goes through isSmokeRun (--ravenloft-smoke; --headless on win32 only).
  assert.match(refuse,/process\.platform!=='win32'&&!offlineSmoke&&!app\.isReady\(\)/);
  assert.ok(main.indexOf('const offlineSmoke=isSmokeRun(')<main.indexOf('function refuseIsolation'),'defined before the first refusal can run');
  assert.match(refuse,/parked=mkdtempSync\(path\.join\(tmpdir\(\),'ravenloft-v5-refused-'\)\);app\.setPath\('userData',parked\);/);
  assert.match(refuse,/v5TemporaryUserData:parked/,'bootstrap is told which throwaway folder to remove');
  assert.match(main,/\.\.\.signinPolicyStatus\(signinRules\)\}\);/);
  assert.match(main,/const encryptionAvailable=process\.platform==='win32'\?true:/);
  assert.match(main,/signinPolicy\(process\.platform,secretBackend,encryptionAvailable\)/);
  assert.match(refuse,/if\(parked\)throw Object\.assign/,'no ready-wait (default profile) when parking failed');
  assert.ok(refuse.indexOf('mkdtempSync')<refuse.indexOf('app.exit(78)'));
  assert.match(main,/if\(process\.platform==='win32'\)mkdirSync\(profile,\{recursive:true\}\);/);
  assert.match(main,/if\(process\.platform!=='win32'\)profile=privateOrRefuse\(profile\);/);
  assert.ok(main.indexOf('profile=privateOrRefuse(profile)')<main.indexOf("app.setPath('userData',profile)"));
  assert.match(main,/if\(process\.platform!=='win32'\)privateOrRefuse\(folder\);/);
  assert.match(main,/const embedSandbox=process\.platform==='win32'\?undefined:embedSandboxGuard\(/);
  assert.match(main,/new Roll20Preview\([^;]*signinHooks\('roll20'\),embedSandbox\)/);
  assert.match(main,/\},signinHooks\('ddb'\),embedSandbox\);/);
  assert.match(main,/checkSigninChoice\(validSigninDays\(days\),signinRules\)/);
  assert.match(main,/const secretBackend:SecretBackend\|undefined=process\.platform==='win32'\?undefined:/);
  assert.equal((main.match(/writeFileSync\(result\.filePath/g)||[]).length,0,'exports go through writePrivateFile');
  assert.match(main,/error as \{v5IsolationRefusal\?:boolean\}\)\.v5IsolationRefusal\)return;/);
});
test('Embeds: open() refuses before creating any view when the sandbox preflight fails, and re-checks each renderer',()=>{
  for(const file of ['src/desktop/roll20-preview.ts','src/desktop/dndbeyond-sync.ts']){
    const text=src(file);
    assert.match(text,/refuseUnsandboxedOpen\(this\.sandbox,!!this\.view,window,problem=>\{this\.error=problem;\}\);/,file);
    const open=text.indexOf('refuseUnsandboxedOpen(this.sandbox');
    assert.ok(open>0&&open<text.indexOf('this.lifecycle.run(()=>ticket===this.generation'),file);
    assert.match(text,/this\.checkRenderer\(view\)/,file);
    assert.match(text,/enforceRendererSandbox\(this\.sandbox,/,file);
  }
  // Roll20: one view; D&D Beyond: the visible view AND the hidden worker, both closed together.
  assert.match(src('src/desktop/roll20-preview.ts'),/enforceRendererSandbox\(this\.sandbox,this\.view===view,view\.webContents,\(\)=>this\.detach\(\),problem=>\{this\.error=problem;\}\);/);
  assert.match(src('src/desktop/dndbeyond-sync.ts'),/enforceRendererSandbox\(this\.sandbox,this\.view===view\|\|this\.worker===view,view\.webContents,\s*\(\)=>\{this\.generation\+\+;this\.detachAll\(\);\},problem=>\{this\.error=problem;\}\);/);
});
test('UI copy is platform-accurate: no unconditional Windows encryption claim for saved sign-ins',()=>{
  const ddb=src('src/ui/dndbeyond-v5.tsx');
  assert.doesNotMatch(ddb,/encrypted with your Windows account/);
  assert.match(ddb,/status\?\.forced&&<p role="status" className="notice">\{status\.reason\}<\/p>/);
  const bardbot=src('src/ui/bardbot-setup.tsx');
  assert.match(bardbot,/status\.secretNote\|\|/);
  assert.match(bardbot,/status\.secretProblem&&<p role="alert" className="error">/);
  assert.doesNotMatch(src('src/desktop/signin-policy.ts'),/encrypts its cookies with Windows DPAPI/);
});

// ---------- packaging hook ----------
test('afterPack fuses hook: Linux turns on cookie encryption only; Windows packaging is untouched',async()=>{
  const require=createRequire(import.meta.url);
  const hook=require('../scripts/after-pack-fuses.cjs');
  const {FuseV1Options,FuseVersion}=require('@electron/fuses');
  assert.equal(hook.fusesFor('win32'),null);
  assert.equal(hook.fusesFor('darwin'),null);
  assert.deepEqual(hook.fusesFor('linux'),{version:FuseVersion.V1,[FuseV1Options.EnableCookieEncryption]:true});
  // A Windows build context returns before resolving any executable.
  await hook.default({electronPlatformName:'win32',appOutDir:'C:\\nowhere',get packager(){throw Error('must not be touched');}});
  const pkg=JSON.parse(src('package.json'));
  assert.equal(pkg.build.afterPack,'scripts/after-pack-fuses.cjs');
  assert.equal(pkg.build.electronFuses,undefined,'no platform-wide fuse config (it would change Windows)');
});

// ---------- real permissions (Linux only) ----------
test('Linux real filesystem: private folders are 0700 and owned; exports are 0600 even over an existing 0644 file',{skip:process.platform!=='linux'},()=>{
  const base=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-perm-'));
  try{
    const dir=path.join(base,'a','b');
    ensurePrivateDir(dir);
    assert.equal(statSync(dir).mode&0o777,0o700);
    const out=path.join(base,'recap.md');
    writeFileSync(out,'old',{mode:0o644});
    writePrivateFile(out,'GM secrets');
    assert.equal(statSync(out).mode&0o777,0o600);
  }finally{rmSync(base,{recursive:true,force:true});}
});

// ---------- fix 1: enforcement wiring, bootstrap log refusal, sign-in status, throwaway profiles ----------
function fakeGuard(preflight:string,renderer:string){
  const calls:string[]=[];
  return {calls,guard:{preflight:(w:{webContents:{getOSProcessId():number}})=>{calls.push('preflight '+w.webContents.getOSProcessId());return preflight;},
    renderer:(c:{getOSProcessId():number})=>{calls.push('renderer '+c.getOSProcessId());return renderer;}}};
}
const fakeWindow={webContents:{getOSProcessId:()=>41}};
test('Embed open: a failing sandbox preflight records the error and throws, so the view factory never runs',()=>{
  const {guard,calls}=fakeGuard('Renderer sandbox is off','');
  let error='';let views=0;
  const open=(hasView:boolean)=>{refuseUnsandboxedOpen(guard,hasView,fakeWindow,p=>{error=p;});views++;};
  assert.throws(()=>open(false),/Renderer sandbox is off/);
  assert.equal(error,'Renderer sandbox is off');
  assert.equal(views,0,'no WebContentsView is created');
  assert.deepEqual(calls,['preflight 41']);
  // A view that already passed is resumed without a new preflight; a passing guard creates the view.
  open(true);assert.equal(views,1);assert.equal(calls.length,1);
  const ok=fakeGuard('','');error='';
  refuseUnsandboxedOpen(ok.guard,false,fakeWindow,p=>{error=p;});
  assert.equal(error,'');
  // Windows: no guard, never refuses.
  refuseUnsandboxedOpen(undefined,false,fakeWindow,()=>{throw Error('unreachable');});
});
test('Embed renderer check: an unsandboxed renderer closes every view of the embed, then the error stays set',()=>{
  // Model of DdbSync: closing both views resets error (as detachAll does) before the problem is recorded.
  const state={view:'visible' as string|null,worker:'worker' as string|null,error:'old',generation:0};
  const closeAll=()=>{state.generation++;state.view=null;state.worker=null;state.error='';};
  const {guard,calls}=fakeGuard('','Embedded renderer 77 is not sandboxed');
  const contents=(pid:number,destroyed=false)=>({getOSProcessId:()=>pid,isDestroyed:()=>destroyed});
  assert.equal(enforceRendererSandbox(guard,true,contents(77),closeAll,p=>{state.error=p;}),true);
  assert.deepEqual(state,{view:null,worker:null,error:'Embedded renderer 77 is not sandboxed',generation:1});
  assert.deepEqual(calls,['renderer 77']);
  // A stale view (no longer current), a destroyed renderer, a sandboxed renderer and Windows (no guard) change nothing.
  let closed=0;
  assert.equal(enforceRendererSandbox(guard,false,contents(78),()=>{closed++;},()=>{closed++;}),false);
  assert.equal(enforceRendererSandbox(guard,true,contents(79,true),()=>{closed++;},()=>{closed++;}),false);
  assert.equal(enforceRendererSandbox(fakeGuard('','').guard,true,contents(80),()=>{closed++;},()=>{closed++;}),false);
  assert.equal(enforceRendererSandbox(undefined,true,contents(81),()=>{closed++;},()=>{closed++;}),false);
  assert.equal(closed,0);
  assert.deepEqual(calls,['renderer 77'],'stale and destroyed renderers are not even queried');
});
test('Sign-in status reports forced, reason and note from the policy',()=>{
  assert.deepEqual(signinPolicyStatus(signinPolicy('win32',undefined)),{note:signinPolicy('win32',undefined).note,forced:false,reason:''});
  const weak=signinPolicyStatus(signinPolicy('linux','basic_text'));
  assert.equal(weak.forced,true);
  assert.match(weak.reason,/No desktop keyring is available \(secret storage: basic_text\)/);
  assert.match(weak.note,/kept in memory only/);
  const keyring=signinPolicyStatus(signinPolicy('linux','gnome_libsecret'));
  assert.equal(keyring.forced,false);assert.equal(keyring.reason,'');
});
test('Bootstrap log: posix never names or writes a log file in a missing or refused diagnostics folder; Windows unchanged',()=>{
  const refuse=()=>{throw Error('Diagnostics folder is not a real folder');};
  assert.equal(diagnosticsLogFile('/home/gm/.local/state/ravenloft-living-chronicle/diagnostics','bootstrap.log','posix',refuse),'');
  assert.equal(diagnosticsLogFile('','bootstrap.log','posix',d=>d),'');
  assert.equal(diagnosticsLogFile('/s/mine','bootstrap.log','posix',d=>d),'/s/mine/bootstrap.log');
  // The real check against a planted symlink and another account's folder: refused, so no log path.
  const {fs}=fakeFs({'/s/link':{kind:'link',uid:1000,mode:0o777},'/s/theirs':{kind:'dir',uid:0,mode:0o700}});
  assert.equal(diagnosticsLogFile('/s/link','bootstrap.log','posix',(d,p)=>ensureDiagnosticsDir(d,p,fs)),'');
  assert.equal(diagnosticsLogFile('/s/theirs','bootstrap.log','posix',(d,p)=>ensureDiagnosticsDir(d,p,fs)),'');
  assert.equal(diagnosticsLogFile('C:\\L\\Ravenloft-diagnostics','bootstrap.log','win32',refuse),'C:\\L\\Ravenloft-diagnostics\\bootstrap.log');
  const boot=src('src/desktop/bootstrap.mjs');
  assert.match(boot,/const logfile=diagnosticsLogFile\(root,'bootstrap\.log'\);/);
  assert.doesNotMatch(boot,/ensureDiagnosticsDir\(root\);\}catch\{\}/,'the old ignore-the-refusal pattern is gone');
  assert.match(boot,/if\(!logfile\)return;/);
});
test('Throwaway refusal/failure profiles are removed, and nothing else ever is',()=>{
  const removed:string[]=[];const rm=(d:string)=>{removed.push(d);};
  assert.equal(removeThrowawayProfile('/tmp/ravenloft-v5-refused-Ab12','/tmp',rm,'posix'),true);
  assert.equal(removeThrowawayProfile('/tmp/ravenloft-v5-failed-Zz9','/tmp/',rm,'posix'),true);
  for(const dir of ['','/tmp','/tmp/ravenloft-v5-refused-','/tmp/other-Ab12','/home/gm/.config/ravenloft-living-chronicle',
    '/tmp/x/ravenloft-v5-refused-Ab12','/tmp/ravenloft-v5-refused-Ab12/../../home/gm'])
    assert.equal(removeThrowawayProfile(dir,'/tmp',rm,'posix'),false,dir);
  assert.equal(removeThrowawayProfile('/tmp/ravenloft-v5-refused-Ab12','',rm,'posix'),false);
  assert.deepEqual(removed,['/tmp/ravenloft-v5-refused-Ab12','/tmp/ravenloft-v5-failed-Zz9']);
  assert.equal(removeThrowawayProfile('/tmp/ravenloft-v5-refused-Q','/tmp',()=>{throw Error('EBUSY');},'posix'),false);
  const boot=src('src/desktop/bootstrap.mjs');
  assert.match(boot,/startShowAfterReady\(e\.v5RefusalDialog\.title,e\.v5RefusalDialog\.text,78,e\.v5TemporaryUserData\|\|'',linuxDialogDeps\)/);
  const failure=src('src/desktop/startup-failure.ts');
  assert.match(failure,/parked=deps\.mkdtemp\(nodePath\.posix\.join\(tmp,'ravenloft-v5-failed-'\)\);/);
  assert.match(failure,/deps\.onExit\(cleanup\);/);
  assert.match(failure,/cleanup\(\);\s*app\.exit\(code\);/);
  assert.match(boot,/onExit:fn=>\{process\.once\('exit',fn\);\}/);
});
