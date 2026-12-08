// Linux port task 4: the Bard on Linux (Whisper only). Pure runtime selection, a fake child process
// for the controller's spawn/stop/quit rules, the bot's DAVE refusal, and the voice staging helpers.
// Everything runs on Windows with injected platforms; nothing spawns a real bot or touches a profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createRequire} from 'node:module';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {runInNewContext} from 'node:vm';
import {botRuntime,whisperPythonPath,speechEngineNote,DAVE_UNAVAILABLE_EXIT,DAVE_UNAVAILABLE_MESSAGE} from '../src/desktop/voice-runtime.ts';
import {BardBotController} from '../src/desktop/bardbot-control.ts';
// @ts-ignore plain ESM helper without type declarations
import {stagingTarget,isElf,isElf64X86,foreignPackage,dropForeignPackages,assertDaveBinary,stageVoiceRuntime,LINUX_X64,LINUX_INSTALL_ARGS} from '../scripts/voice-staging.mjs';

const require=createRequire(import.meta.url);
const {whisperPython}=require('../voice/platform-dirs.cjs');
const src=(rel:string)=>readFileSync(new URL('../'+rel,import.meta.url),'utf8');
const noHome=()=>'';

// ---------- runtime selection ----------
test('Whisper setup keeps PyAV compatible with the released decoder',()=>{
  assert.match(src('voice/requirements.txt'),/^av>=11,<19\s*$/m);
});

test('win32 bot runtime is exactly the pre-port node.exe / node choice with no extra environment',()=>{
  const seen:string[]=[];
  const present=botRuntime('win32','C:\\Program Files\\Ravenloft\\Ravenloft.exe',{env:{ProgramFiles:'D:\\Apps'},exists:f=>{seen.push(f);return true;}});
  assert.deepEqual(present,{command:'D:\\Apps\\nodejs\\node.exe',env:{}});
  assert.deepEqual(seen,['D:\\Apps\\nodejs\\node.exe']);
  assert.deepEqual(botRuntime('win32','C:\\x.exe',{env:{},exists:()=>false}),{command:'node',env:{}});
  assert.deepEqual(botRuntime('win32','C:\\x.exe',{env:{},exists:f=>f==='C:\\Program Files\\nodejs\\node.exe'}),{command:'C:\\Program Files\\nodejs\\node.exe',env:{}});
  // WHISPER_PYTHON is never injected on Windows (the bot keeps its own default there).
  assert.deepEqual(botRuntime('win32','C:\\x.exe',{env:{WHISPER_PYTHON:'C:\\py.exe'},exists:()=>false}).env,{});
});
test('posix bot runtime: this app binary as Node plus an absolute WHISPER_PYTHON',()=>{
  const exe='/opt/Gloam Chronicle/gloam-chronicle';
  assert.deepEqual(botRuntime('linux',exe,{env:{HOME:'/home/gm'}}),
    {command:exe,env:{ELECTRON_RUN_AS_NODE:'1',WHISPER_PYTHON:'/home/gm/.local/share/Ravenloft/voice-python/bin/python3'}});
  assert.deepEqual(botRuntime('linux',exe,{env:{HOME:'/home/gm',XDG_DATA_HOME:'/data/gm'}}).env.WHISPER_PYTHON,'/data/gm/Ravenloft/voice-python/bin/python3');
  assert.equal(botRuntime('linux',exe,{env:{HOME:'/home/gm',WHISPER_PYTHON:'/srv/venv/bin/python3'}}).env.WHISPER_PYTHON,'/srv/venv/bin/python3');
  // A relative WHISPER_PYTHON is refused on posix (no fallback to the default either: the GM set something wrong);
  // it reaches the bot unchanged, which stops the join with asr-runtime-missing.
  assert.deepEqual(botRuntime('linux',exe,{env:{HOME:'/home/gm',WHISPER_PYTHON:'venv/bin/python3'}}).env,{ELECTRON_RUN_AS_NODE:'1'});
  // No absolute home: no Python is passed (the bot then refuses with asr-runtime-missing).
  assert.deepEqual(botRuntime('linux',exe,{env:{HOME:'relative'},homedir:noHome}).env,{ELECTRON_RUN_AS_NODE:'1'});
  assert.throws(()=>botRuntime('linux','relative/app',{env:{HOME:'/home/gm'}}),/must be absolute/);
  assert.throws(()=>botRuntime('darwin','',{env:{HOME:'/Users/gm'}}),/must be absolute/);
});
test('whisperPythonPath (TS) and voice/platform-dirs.cjs whisperPython agree on every fixture',()=>{
  const cases:[Record<string,string>,string][]=[
    [{LOCALAPPDATA:'C:\\Users\\gm\\AppData\\Local'},'win32'],[{LOCALAPPDATA:'C:\\Users\\gm\\AppData\\Local',WHISPER_PYTHON:'D:\\py\\python.exe'},'win32'],[{},'win32'],
    [{HOME:'/home/gm'},'linux'],[{HOME:'/home/gm',XDG_DATA_HOME:'/x'},'linux'],[{HOME:'/home/gm',XDG_DATA_HOME:'rel'},'linux'],
    [{HOME:'/home/gm',WHISPER_PYTHON:'/a/../b/python3'},'linux'],[{HOME:'/home/gm',WHISPER_PYTHON:'b/python3'},'linux'],[{HOME:''},'linux'],
    [{HOME:'/Users/gm',USERPROFILE:'C:\\ignored',APPDATA:'C:\\ignored'},'darwin']
  ] as never;
  for(const [env,platform] of cases){
    const ts=whisperPythonPath(env,platform==='win32'?'win32':'posix',noHome);
    assert.equal(whisperPython(env,platform,noHome),ts,JSON.stringify([env,platform]));
  }
  assert.equal(whisperPythonPath({LOCALAPPDATA:'C:\\Users\\gm\\AppData\\Local'},'win32'),'C:\\Users\\gm\\AppData\\Local\\Ravenloft\\voice-python\\Scripts\\python.exe');
  assert.equal(whisperPythonPath({HOME:'/home/gm',USERPROFILE:'C:\\Users\\gm'},'posix'),'/home/gm/.local/share/Ravenloft/voice-python/bin/python3');
  assert.equal(whisperPythonPath({HOME:'/home/gm',WHISPER_PYTHON:'/a/../b/python3'},'posix'),'/b/python3');
  assert.equal(whisperPythonPath({HOME:''},'posix',noHome),'');
});
test('speech engine note: Whisper-only copy on posix, nothing on Windows',()=>{
  assert.equal(speechEngineNote('win32'),'');
  assert.match(speechEngineNote('linux'),/Whisper model only; Qwen .*Windows-only/);
  assert.doesNotMatch(DAVE_UNAVAILABLE_MESSAGE,/Windows|Linux|\.exe/);
});
test('main.ts uses botRuntime and the bot, check-setup and Whisper smoke share one Python resolver',()=>{
  const main=src('src/desktop/main.ts');
  assert.match(main,/botRuntime\(process\.platform,process\.execPath,\{env:process\.env,exists:existsSync\}\)/);
  assert.doesNotMatch(main,/nodejs','node\.exe'/,'the node.exe lookup moved to voice-runtime.ts unchanged');
  assert.match(src('voice/discord-bard.cjs'),/whisperPython\(cfg,process\.platform\)/);
  assert.match(src('voice/check-setup.cjs'),/whisperPython\(process\.env,process\.platform\)/);
  assert.match(src('scripts/smoke-whisper.mjs'),/whisperPython\(process\.env,process\.platform\)/);
  assert.match(src('voice/discord-bard.cjs'),/\^ELECTRON_RUN_AS_NODE\$/);
  assert.match(src('voice/discord-bard.cjs'),new RegExp('process\\.exit\\('+DAVE_UNAVAILABLE_EXIT+'\\)'));
  assert.match(src('src/ui/bardbot-setup.tsx'),/status\.speechNote&&/);
});

// ---------- controller with a fake child process ----------
interface FakeChild extends EventEmitter{stdin:PassThrough;stdout:PassThrough;stderr:PassThrough;exitCode:number|null;signalCode:string|null;signals:string[];kill(sig?:string):boolean;stdinEnded:boolean}
function fakeChild(onSignal:(child:FakeChild,sig:string)=>void=()=>{}):FakeChild{
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),
    exitCode:null,signalCode:null,signals:[] as string[],stdinEnded:false,
    kill(sig='SIGTERM'){child.signals.push(sig);onSignal(child,sig);return true;}}) as FakeChild;
  child.stdin.on('finish',()=>{child.stdinEnded=true;});
  return child;
}
function exit(child:FakeChild,code:number|null,signal:string|null=null){child.exitCode=code;child.signalCode=signal;child.emit('exit',code,signal);child.emit('close',code,signal);}
const wait=(ms:number)=>new Promise(r=>setTimeout(r,ms));
function controllerFor(platform:string,runtime:string|{command:string;env:Record<string,string>}){
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-voice-'));
  const script=path.join(dir,'discord-bard.cjs');
  writeFileSync(script,'// not run: the spawner is a fake\n');
  const crypt={isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from(v),decryptString:(b:Buffer)=>b.toString(),getSelectedStorageBackend:()=>'gnome_libsecret' as const};
  // The config is written by a win32 controller (posix save needs an absolute posix folder); start() only reads it.
  new BardBotController(path.join(dir,'bardbot'),script,crypt,'node',()=>{},()=>null,'win32')
    .save('111111111111111111','222222222222222222','synthetic-test-token-0123456789ABCDEF',undefined,'333333333333333333');
  const controller=new BardBotController(path.join(dir,'bardbot'),script,crypt,runtime as never,()=>{},()=>null,platform);
  const spawned:{command:string;args:string[];env:Record<string,string|undefined>;child:FakeChild}[]=[];
  return {dir,controller,spawned,cleanup:()=>{controller.stop();rmSync(dir,{recursive:true,force:true});},
    use(make:()=>FakeChild){
      controller.spawnProcess=((command:string,args:string[],options:{env:Record<string,string|undefined>})=>{
        const child=make();spawned.push({command,args,env:options.env,child});return child as never;
      }) as never;
    }};
}

test('posix controller spawns the Electron binary as Node with ELECTRON_RUN_AS_NODE and the absolute Python',t=>{
  const c=controllerFor('linux',{command:'/opt/Gloam Chronicle/gloam-chronicle',env:{ELECTRON_RUN_AS_NODE:'1',WHISPER_PYTHON:'/home/gm/.local/share/Ravenloft/voice-python/bin/python3'}});
  t.after(c.cleanup);
  c.use(()=>fakeChild());
  c.controller.start();
  assert.equal(c.spawned.length,1);
  assert.equal(c.spawned[0].command,'/opt/Gloam Chronicle/gloam-chronicle');
  assert.equal(c.spawned[0].args.length,1);
  assert.match(c.spawned[0].args[0],/discord-bard\.cjs$/);
  assert.equal(c.spawned[0].env.ELECTRON_RUN_AS_NODE,'1');
  assert.equal(c.spawned[0].env.WHISPER_PYTHON,'/home/gm/.local/share/Ravenloft/voice-python/bin/python3');
  assert.equal(c.spawned[0].env.DISCORD_TOKEN,'synthetic-test-token-0123456789ABCDEF');
  assert.equal(c.controller.status().speechNote,speechEngineNote('linux'));
});
test('win32 controller with a plain command keeps the pre-port environment (no ELECTRON_RUN_AS_NODE added)',t=>{
  const c=controllerFor('win32','C:\\Program Files\\nodejs\\node.exe');
  t.after(c.cleanup);
  c.use(()=>fakeChild());
  c.controller.start();
  assert.equal(c.spawned[0].command,'C:\\Program Files\\nodejs\\node.exe');
  assert.equal(c.spawned[0].env.ELECTRON_RUN_AS_NODE,process.env.ELECTRON_RUN_AS_NODE);
  assert.equal(c.controller.status().speechNote,'');
});
test('posix stop escalates EOF -> SIGTERM -> SIGKILL against a bot that ignores SIGTERM',async t=>{
  const c=controllerFor('linux',{command:'/opt/app',env:{ELECTRON_RUN_AS_NODE:'1'}});
  t.after(c.cleanup);
  c.use(()=>fakeChild((child,sig)=>{if(sig==='SIGKILL')setImmediate(()=>exit(child,null,'SIGKILL'));}));
  c.controller.stopTimeouts={graceMs:30,killMs:30};
  c.controller.start();
  const child=c.spawned[0].child;
  // Observe transition boundaries without racing a busy CI runner's wall clock.
  t.mock.timers.enable({apis:['setTimeout']});
  const eof=new Promise<void>(resolve=>child.stdin.once('finish',resolve));
  assert.equal(c.controller.stop().stopping,true);
  await eof;
  assert.equal(child.stdinEnded,true,'EOF first');
  t.mock.timers.tick(29);
  assert.deepEqual(child.signals,[]);
  const waited=c.controller.waitForExit(2000);
  t.mock.timers.tick(1);
  assert.deepEqual(child.signals,['SIGTERM']);
  t.mock.timers.tick(29);
  assert.deepEqual(child.signals,['SIGTERM'],'do not send SIGKILL before the kill timeout');
  t.mock.timers.tick(1);
  await waited;
  assert.deepEqual(child.signals,['SIGTERM','SIGKILL']);
  assert.equal(c.controller.status().botRunning,false);
  assert.equal(c.controller.status().stopping,false);
  assert.match(c.controller.status().lastError,/did not shut down cleanly/);
});
test('posix stop does not SIGKILL a bot that exits on SIGTERM; win32 never sends SIGKILL',async t=>{
  for(const platform of ['linux','win32']){
    const c=controllerFor(platform,platform==='win32'?'node':{command:'/opt/app',env:{}});
    t.after(c.cleanup);
    // win32: kill() is a forced termination; here the fake only records it and never exits, so no escalation must follow.
    c.use(()=>fakeChild((child,sig)=>{if(platform==='linux'&&sig==='SIGTERM')setImmediate(()=>exit(child,0));}));
    c.controller.stopTimeouts={graceMs:20,killMs:20};
    c.controller.start();
    const child=c.spawned[0].child;
    c.controller.stop();
    await wait(90);
    assert.deepEqual(child.signals,['SIGTERM'],platform);
    if(platform==='win32')exit(child,1);
  }
});
test('waitForExit resolves at once without a bot, on close, or after its timeout',async t=>{
  const c=controllerFor('linux',{command:'/opt/app',env:{}});
  t.after(c.cleanup);
  await c.controller.waitForExit(10_000);
  c.use(()=>fakeChild());
  c.controller.start();
  const child=c.spawned[0].child;
  const started=Date.now();
  await c.controller.waitForExit(30);
  assert.ok(Date.now()-started>=25,'timed out while the bot is still alive');
  const closing=c.controller.waitForExit(10_000);
  c.controller.stop();
  exit(child,0);
  await closing;
  assert.equal(c.controller.status().botRunning,false);
});
test('DAVE_UNAVAILABLE exit code: clear message and no restart loop; any other crash still restarts',async t=>{
  const c=controllerFor('linux',{command:'/opt/app',env:{}});
  t.after(c.cleanup);
  c.use(()=>fakeChild());
  c.controller.start();
  exit(c.spawned[0].child,DAVE_UNAVAILABLE_EXIT);
  const status=c.controller.status();
  assert.equal(status.lastError,DAVE_UNAVAILABLE_MESSAGE);
  assert.equal(status.retrying,false);
  assert.equal(status.botRunning,false);
  c.controller.start();
  exit(c.spawned[1].child,1);
  assert.equal(c.controller.status().retrying,true,'an ordinary crash keeps the existing backoff restart');
  assert.match(c.controller.status().lastError,/exited unexpectedly/);
});
test('win32 controller is unchanged: exit code 3 is an ordinary crash (generic message, backoff restart)',async t=>{
  const c=controllerFor('win32','node');
  t.after(c.cleanup);
  c.use(()=>fakeChild());
  c.controller.start();
  exit(c.spawned[0].child,DAVE_UNAVAILABLE_EXIT);
  const status=c.controller.status();
  assert.notEqual(status.lastError,DAVE_UNAVAILABLE_MESSAGE);
  assert.match(status.lastError,/exited unexpectedly/);
  assert.equal(status.retrying,true);
});

test('main.ts holds the quit only on posix with a running bot, hides windows and closes the store after the bounded wait',()=>{
  const main=src('src/desktop/main.ts');
  assert.match(main,/const holdForBot=process\.platform!=='win32'&&bardbot\.status\(\)\.botRunning;/);
  assert.match(main,/if\(quitHeld\)\{event\.preventDefault\(\);return;\}/);
  assert.match(main,/for\(const open of BrowserWindow\.getAllWindows\(\)\)open\.hide\(\);/);
  assert.match(main,/if\(!holdForBot\)store\.close\(\);/);
  assert.match(main,/bardbot\.waitForExit\(bardbot\.stopTimeouts\.graceMs\+bardbot\.stopTimeouts\.killMs\+2000\)\.finally\(\(\)=>\{\s*quitHeld=false;\s*try\{store\.close\(\);\}finally\{app\.quit\(\);\}/);
});

// ---------- the bot refuses to run without DAVE ----------
test('bot: a DAVE module that cannot load logs DAVE_UNAVAILABLE first and exits with code 3 before Discord loads',()=>{
  const source=src('voice/discord-bard.cjs');
  const stages:string[]=[];
  const loaded:string[]=[];
  class Exit extends Error{code:number;constructor(code:number){super('exit '+code);this.code=code;}}
  const fakeProcess=Object.assign(new EventEmitter(),{platform:'linux',env:{},exit:(code:number)=>{throw new Exit(code);}});
  const realRequire=(id:string)=>require(id.startsWith('.')?'../voice/'+id.slice(2):id);
  const requireFake=(id:string)=>{
    loaded.push(id);
    if(id==='./diagnostics.cjs')return {event:(stage:string)=>stages.push(stage),cause:()=>'unspecified'};
    if(id==='dotenv')return {config:()=>{}};
    if(id==='discord.js')return {};
    if(id==='@snazzah/davey')throw Object.assign(Error('Cannot find native binding'),{code:'MODULE_NOT_FOUND'});
    if(id==='@discordjs/voice')throw Error('must not be reached');
    return realRequire(id);
  };
  assert.throws(()=>runInNewContext(source,{require:requireFake,process:fakeProcess,__dirname:path.resolve(import.meta.dirname,'../voice'),
    console:{error(){},log(){}},setTimeout,clearTimeout,Buffer,AbortController,AbortSignal}),(e:unknown)=>e instanceof Exit&&e.code===3);
  assert.deepEqual(stages,['PROCESS_START','DAVE_UNAVAILABLE']);
  assert.ok(loaded.indexOf('dotenv')<loaded.indexOf('./diagnostics.cjs'),'voice/.env loads before diagnostics read their folder');
  assert.ok(loaded.indexOf('./diagnostics.cjs')<loaded.indexOf('@snazzah/davey'),'diagnostics load before DAVE');
  assert.ok(!loaded.includes('@discordjs/voice'));
  const diagnostics=src('voice/diagnostics.cjs');
  for(const name of ['DAVE_UNAVAILABLE','ASR_QWEN_UNSUPPORTED','asr-runtime-missing'])assert.match(diagnostics,new RegExp("'"+name+"'"));
});
test('bot on win32 keeps its pre-port load order: no DAVE probe, Discord and voice modules before diagnostics',()=>{
  const source=src('voice/discord-bard.cjs');
  const loaded:string[]=[];
  class Stop extends Error{}
  const fakeProcess=Object.assign(new EventEmitter(),{platform:'win32',env:{},exit:(code:number)=>{throw new Error('unexpected exit '+code);}});
  const requireFake=(id:string)=>{
    if(id.startsWith('node:'))return require(id);
    loaded.push(id);
    if(id==='./diagnostics.cjs')return {event:()=>{},cause:()=>'unspecified'};
    if(id==='dotenv')return {config:()=>{}};
    if(id==='discord.js')return {};
    if(id==='@snazzah/davey')throw Object.assign(Error('Cannot find native binding'),{code:'MODULE_NOT_FOUND'});
    if(id==='./interaction-response.cjs')throw new Stop('stop after the pre-port require block');
    return {};
  };
  assert.throws(()=>runInNewContext(source,{require:requireFake,process:fakeProcess,__dirname:path.resolve(import.meta.dirname,'../voice'),
    console:{error(){},log(){}},setTimeout,clearTimeout,Buffer,AbortController,AbortSignal}),(e:unknown)=>e instanceof Stop);
  assert.deepEqual(loaded,['dotenv','discord.js','@discordjs/voice','prism-media','./audio.cjs','./safety.cjs','./interaction-response.cjs']);
});
test('diagnostics: asr-runtime-missing, DAVE/Qwen stages and extra names/codes are posix-only; win32 slugs are the pre-port set',()=>{
  const source=src('voice/diagnostics.cjs');
  const load=(platform:string)=>{
    const module={exports:{} as {cause:(e:unknown)=>string;reasons:Set<string>}};
    runInNewContext(source,{module,exports:module.exports,require:(id:string)=>require(id.startsWith('.')?'../voice/'+id.slice(2):id),
      process:{platform,env:{RAVENLOFT_BARD_DIAGNOSTICS_DIR:'/nonexistent-ravenloft-test'}},Buffer});
    return module.exports;
  };
  const win=load('win32'),linux=load('linux');
  const missing=Error('Local offline faster-whisper runtime missing');
  assert.equal(win.cause(missing),'unspecified');
  assert.equal(linux.cause(missing),'asr-runtime-missing');
  assert.equal(win.reasons.has('asr-runtime-missing'),false);
  assert.equal(linux.reasons.has('asr-runtime-missing'),true);
  assert.deepEqual([...win.reasons],['roster-changed','consent-withdrawn','consent-expired','prompt-failed','join-failed','voice-lost',
    'receiver-disarmed','receiver-unavailable','gm-stopped','app-stopped','discord-disconnected',
    'discord-error','asr-stopped','asr-timeout','asr-failed','asr-offline','asr-errors','audio-decoder',
    'async-failure','shutdown','conditions-changed','capture-stopped','aborted','unspecified']);
  assert.match(source,/\.\.\.\(posix\?\['DAVE_UNAVAILABLE','ASR_QWEN_UNSUPPORTED'\]:\[\]\)/);
  assert.match(source,/\.\.\.\(posix\?\['MODULE_NOT_FOUND'\]:\[\]\)/);
  assert.match(source,/\.\.\.\(posix\?\['SIGSEGV','SIGBUS','SIGABRT','SIGILL'\]:\[\]\)/);
  // The controller's DAVE handling is gated the same way.
  assert.match(src('src/desktop/bardbot-control.ts'),/if\(!this\.stopping&&this\.platform!=='win32'&&code===DAVE_UNAVAILABLE_EXIT\)/);
});

// ---------- voice staging ----------
test('staging target: Linux x64 only; Windows and other hosts keep the pre-port copy',()=>{
  assert.equal(stagingTarget('win32','x64'),null);
  assert.equal(stagingTarget('darwin','arm64'),null);
  assert.deepEqual(stagingTarget('linux','x64'),LINUX_X64);
  assert.throws(()=>stagingTarget('linux','arm64'),/x64 only/);
  assert.equal(isElf(Buffer.from([0x7f,0x45,0x4c,0x46,2,1])),true);
  assert.equal(isElf(Buffer.from('MZ\x90\x00')),false);
  assert.equal(isElf(Buffer.from([0x7f,0x45])),false);
});
test('foreign packages: os/cpu/libc fields decide, unrestricted packages stay',()=>{
  assert.equal(foreignPackage({},LINUX_X64),false);
  assert.equal(foreignPackage({os:['win32'],cpu:['x64']},LINUX_X64),true);
  assert.equal(foreignPackage({os:['linux'],cpu:['x64'],libc:['glibc']},LINUX_X64),false);
  assert.equal(foreignPackage({os:['linux'],cpu:['x64'],libc:['musl']},LINUX_X64),true);
  assert.equal(foreignPackage({os:['linux'],cpu:['arm64']},LINUX_X64),true);
  assert.equal(foreignPackage({os:['!win32']},LINUX_X64),false);
  assert.equal(foreignPackage({os:['!linux']},LINUX_X64),true);
});
function fakeVoiceTree(davey:Record<string,{manifest:object;file?:[string,Buffer]}>){
  const root=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-stage-'));
  const nm=path.join(root,'voice','node_modules');
  const pkg=(name:string,manifest:object={},file?:[string,Buffer])=>{
    const dir=path.join(nm,...name.split('/'));
    mkdirSync(dir,{recursive:true});
    writeFileSync(path.join(dir,'package.json'),JSON.stringify({name,...manifest}));
    if(file)writeFileSync(path.join(dir,file[0]),file[1]);
  };
  for(const name of ['discord.js','@discordjs/voice','@snazzah/davey','prism-media','opusscript'])pkg(name);
  // A foreign package nested under a scoped dependency's own node_modules must be found too.
  pkg('@discordjs/voice/node_modules/@snazzah/davey-win32-x64-msvc',{os:['win32'],cpu:['x64']},['davey.win32-x64-msvc.node',Buffer.from('MZ')]);
  for(const [name,spec] of Object.entries(davey))pkg(name,spec.manifest,spec.file);
  mkdirSync(path.join(nm,'.bin'),{recursive:true});
  writeFileSync(path.join(nm,'.bin','tool'),'x');
  return root;
}
/** A minimal ELF header: magic, class, data (LE), e_type, then e_machine at bytes 18-19. */
const elfHeader=(elfClass:number,machine:number)=>{const b=Buffer.alloc(64);b.set([0x7f,0x45,0x4c,0x46,elfClass,1,1,0]);b.writeUInt16LE(3,16);b.writeUInt16LE(machine,18);return b;};
const ELF_BYTES=elfHeader(2,0x3e);
test('Linux staging installs first, drops other-platform packages and requires the linux-x64-gnu ELF binary',async t=>{
  const root=fakeVoiceTree({
    '@snazzah/davey-linux-x64-gnu':{manifest:{os:['linux'],cpu:['x64'],libc:['glibc']},file:['davey.linux-x64-gnu.node',ELF_BYTES]},
    '@snazzah/davey-linux-x64-musl':{manifest:{os:['linux'],cpu:['x64'],libc:['musl']},file:['davey.linux-x64-musl.node',ELF_BYTES]},
    '@snazzah/davey-win32-x64-msvc':{manifest:{os:['win32'],cpu:['x64']},file:['davey.win32-x64-msvc.node',Buffer.from('MZ')]}
  });
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const installs:string[]=[];
  const result=await stageVoiceRuntime({root,platform:'linux',arch:'x64',install:(dir:string)=>installs.push(dir)});
  assert.deepEqual(installs,[path.join(root,'voice')]);
  assert.deepEqual(result,{target:'linux-x64',removed:['@discordjs/voice/node_modules/@snazzah/davey-win32-x64-msvc','@snazzah/davey-linux-x64-musl','@snazzah/davey-win32-x64-msvc']});
  assert.equal(existsSync(path.join(root,'voice','vendor','@discordjs','voice','node_modules','@snazzah','davey-win32-x64-msvc')),false);
  assert.equal(existsSync(path.join(root,'voice','vendor','@discordjs','voice','package.json')),true);
  const vendor=path.join(root,'voice','vendor');
  assert.equal(existsSync(path.join(vendor,'@snazzah','davey-linux-x64-gnu','davey.linux-x64-gnu.node')),true);
  assert.equal(existsSync(path.join(vendor,'@snazzah','davey-win32-x64-msvc')),false);
  assert.equal(existsSync(path.join(vendor,'.bin')),false);
  assert.equal(existsSync(path.join(root,'voice','node_modules','@snazzah','davey-win32-x64-msvc')),true,'the source tree is not modified');
});
test('Linux staging refuses a missing or non-ELF DAVE binary',async t=>{
  const missing=fakeVoiceTree({'@snazzah/davey-win32-x64-msvc':{manifest:{os:['win32'],cpu:['x64']},file:['davey.win32-x64-msvc.node',Buffer.from('MZ')]}});
  const notElf=fakeVoiceTree({'@snazzah/davey-linux-x64-gnu':{manifest:{os:['linux'],cpu:['x64']},file:['davey.linux-x64-gnu.node',Buffer.from('MZ\x90\x00')]}});
  t.after(()=>{rmSync(missing,{recursive:true,force:true});rmSync(notElf,{recursive:true,force:true});});
  await assert.rejects(stageVoiceRuntime({root:missing,platform:'linux',arch:'x64',install:()=>{}}),/Missing staged DAVE binary/);
  await assert.rejects(stageVoiceRuntime({root:notElf,platform:'linux',arch:'x64',install:()=>{}}),/not an ELF file/);
  await assert.rejects(assertDaveBinary(path.join(notElf,'nowhere'),LINUX_X64),/Missing staged DAVE binary/);
  assert.deepEqual(await dropForeignPackages(path.join(notElf,'nowhere'),LINUX_X64),[]);
});
test('Linux staging refuses a non-x86-64 or 32-bit ELF DAVE binary, and npm ci runs no install scripts',async t=>{
  assert.equal(isElf64X86(elfHeader(2,0x3e)),true);
  assert.equal(isElf64X86(elfHeader(2,0xb7)),false,'aarch64');
  assert.equal(isElf64X86(elfHeader(1,0x3e)),false,'ELFCLASS32');
  assert.equal(isElf64X86(elfHeader(1,0x03)),false,'i386');
  assert.equal(isElf64X86(Buffer.from([0x7f,0x45,0x4c,0x46,2,1,1,0])),false,'truncated header');
  for(const [name,bytes] of [['aarch64',elfHeader(2,0xb7)],['32-bit',elfHeader(1,0x3e)]] as const){
    const root=fakeVoiceTree({'@snazzah/davey-linux-x64-gnu':{manifest:{os:['linux'],cpu:['x64'],libc:['glibc']},file:['davey.linux-x64-gnu.node',bytes]}});
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    await assert.rejects(stageVoiceRuntime({root,platform:'linux',arch:'x64',install:()=>{}}),/not a 64-bit x86-64 ELF file/,name);
  }
  assert.ok(LINUX_INSTALL_ARGS.includes('--ignore-scripts'));
  assert.deepEqual(LINUX_INSTALL_ARGS.slice(0,2),['ci','--omit=dev']);
  assert.match(src('scripts/voice-staging.mjs'),/execFileSync\('npm',LINUX_INSTALL_ARGS,/);
});
test('Windows staging is the pre-port copy: no install, nothing removed, no DAVE platform check',async t=>{
  const root=fakeVoiceTree({'@snazzah/davey-win32-x64-msvc':{manifest:{os:['win32'],cpu:['x64']},file:['davey.win32-x64-msvc.node',Buffer.from('MZ')]}});
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  let installed=false;
  const result=await stageVoiceRuntime({root,platform:'win32',arch:'x64',install:()=>{installed=true;}});
  assert.equal(installed,false);
  assert.deepEqual(result,{target:null,removed:[]});
  assert.equal(existsSync(path.join(root,'voice','vendor','@snazzah','davey-win32-x64-msvc','davey.win32-x64-msvc.node')),true);
  assert.equal(existsSync(path.join(root,'voice','vendor','.bin')),false);
  rmSync(path.join(root,'voice','node_modules','@discordjs'),{recursive:true,force:true});
  await assert.rejects(stageVoiceRuntime({root,platform:'win32',arch:'x64'}),/Voice dependencies must be installed before packaging/);
  assert.match(src('scripts/stage-voice-runtime.mjs'),/Bard isolated vendor runtime staged, no credentials copied\./);
});

// ---------- Linux kernel only: a real child that traps SIGTERM ----------
test('Linux only: a real bot process that ignores SIGTERM is SIGKILLed by stop()',{skip:process.platform!=='linux'&&'needs posix signals (SIGTERM is a forced kill on Windows)'},async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-sigterm-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=path.join(dir,'stubborn.cjs');
  writeFileSync(script,"process.on('SIGTERM',()=>{});process.stdin.on('end',()=>{});process.stdin.resume();setInterval(()=>{},1000);\n");
  const crypt={isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from(v),decryptString:(b:Buffer)=>b.toString(),getSelectedStorageBackend:()=>'gnome_libsecret' as const};
  const folder=path.join(dir,'bardbot');
  const controller=new BardBotController(folder,script,crypt,{command:process.execPath,env:{}},()=>{},()=>null,'linux');
  controller.save('111111111111111111','222222222222222222','synthetic-test-token-0123456789ABCDEF',undefined,'333333333333333333');
  controller.stopTimeouts={graceMs:200,killMs:200};
  controller.start();
  await wait(200);
  controller.stop();
  await controller.waitForExit(5000);
  assert.equal(controller.status().botRunning,false);
  assert.match(controller.status().lastError,/did not shut down cleanly/);
});
