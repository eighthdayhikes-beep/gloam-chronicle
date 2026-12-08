// Linux port task 1: platform folder helper. Synthetic env objects and fake filesystems only;
// nothing here reads or writes a real profile, Jan folder or diagnostics folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {posixDirs,windowsDirs,defaultProfilePath,diagnosticsDir,ensureDiagnosticsDir,janSettingsCandidates,type DirFs} from '../src/desktop/platform-paths.ts';
import {contextFromEnv,resolveV5Profile,IsolationError} from '../src/desktop/v5-isolation.ts';
import {readJanSettings,janFromLocalSettings} from '../src/desktop/recap.ts';

const require=createRequire(import.meta.url);
const voiceDirs=require('../voice/platform-dirs.cjs') as {
  diagnosticsFallback:(env:Record<string,string|undefined>,platform:string,homedir?:()=>string)=>string;
  profileFallback:(env:Record<string,string|undefined>,platform:string,homedir?:()=>string)=>string;
};

// Windows-shaped variables that must be ignored on posix (e.g. leaked through WSLENV).
const winLeak={APPDATA:'/mnt/c/Users/fixture/AppData/Roaming',LOCALAPPDATA:'/mnt/c/Users/fixture/AppData/Local',USERPROFILE:'/mnt/c/Users/fixture',TEMP:'/tmp'};
const pwHome=()=>'/home/pw';
const noHome=()=>'';
const winEnv={APPDATA:'C:\\Users\\Fixture\\AppData\\Roaming',LOCALAPPDATA:'C:\\Users\\Fixture\\AppData\\Local',USERPROFILE:'C:\\Users\\Fixture',HOME:'C:\\Other',TEMP:'C:\\Temp'};

test('posix dirs: HOME when absolute, XDG defaults, Windows variables ignored',()=>{
  assert.deepEqual(posixDirs({...winLeak,HOME:'/home/gm'},pwHome),{
    home:'/home/gm',config:'/home/gm/.config',data:'/home/gm/.local/share',state:'/home/gm/.local/state',cache:'/home/gm/.cache'});
});
test('posix dirs: absolute XDG values win, relative XDG values are ignored',()=>{
  const d=posixDirs({HOME:'/home/gm',XDG_CONFIG_HOME:'/x/cfg/',XDG_DATA_HOME:'rel/data',XDG_STATE_HOME:'/x/state',XDG_CACHE_HOME:'./cache'},pwHome);
  assert.equal(d.config,'/x/cfg/');
  assert.equal(d.data,'/home/gm/.local/share');
  assert.equal(d.state,'/x/state');
  assert.equal(d.cache,'/home/gm/.cache');
});
test('posix dirs: relative or empty HOME falls back to the account home, else everything is empty',()=>{
  for(const HOME of [undefined,'','relative/home','~'])assert.equal(posixDirs({HOME},pwHome).home,'/home/pw');
  assert.deepEqual(posixDirs({HOME:'rel'},noHome),{home:'',config:'',data:'',state:'',cache:''});
  // XDG values still apply without a home.
  assert.equal(posixDirs({XDG_CONFIG_HOME:'/c'},noHome).config,'/c');
});
test('windows dirs keep the pre-port rules (USERPROFILE before HOME, AppData fallbacks)',()=>{
  assert.deepEqual(windowsDirs(winEnv),{userProfile:'C:\\Users\\Fixture',appData:winEnv.APPDATA,localAppData:winEnv.LOCALAPPDATA});
  assert.deepEqual(windowsDirs({HOME:'C:\\H'}),{userProfile:'C:\\H',appData:'C:\\H\\AppData\\Roaming',localAppData:'C:\\H\\AppData\\Local'});
  assert.deepEqual(windowsDirs({}),{userProfile:'',appData:'',localAppData:''});
});

test('default profile: Windows unchanged, posix under XDG config, relative (refused) without a home',()=>{
  assert.equal(defaultProfilePath('win32',{appData:winEnv.APPDATA}),'C:\\Users\\Fixture\\AppData\\Roaming\\ravenloft-living-chronicle');
  assert.equal(defaultProfilePath('win32',{userProfile:'C:\\U'}),'C:\\U\\AppData\\Roaming\\ravenloft-living-chronicle');
  assert.equal(defaultProfilePath('win32',{}),'AppData\\Roaming\\ravenloft-living-chronicle');
  assert.equal(defaultProfilePath('posix',{config:'/home/gm/.config'}),'/home/gm/.config/ravenloft-living-chronicle');
  assert.equal(path.posix.isAbsolute(defaultProfilePath('posix',{config:''})),false);
});

test('isolation context and default profile on posix ignore APPDATA/USERPROFILE (WSL leak cannot reach the Windows profile)',()=>{
  const ctx={...contextFromEnv({...winLeak,HOME:'/home/gm'},'posix',pwHome),realpath:()=>null,mountinfo:()=>'1 0 8:1 / / rw - ext4 /dev/fixture rw'};
  assert.equal(ctx.userProfile,'/home/gm');
  assert.equal(ctx.appData,'/home/gm/.config');
  assert.equal(ctx.localAppData,'/home/gm/.local/share');
  assert.equal(ctx.state,'/home/gm/.local/state');
  assert.equal(resolveV5Profile({},ctx),'/home/gm/.config/ravenloft-living-chronicle');
  const xdg={...contextFromEnv({HOME:'/home/gm',XDG_CONFIG_HOME:'/srv/cfg'},'posix',pwHome),realpath:()=>null,mountinfo:()=>'1 0 8:1 / / rw - ext4 /dev/fixture rw'};
  assert.equal(resolveV5Profile({},xdg),'/srv/cfg/ravenloft-living-chronicle');
});
test('posix without any absolute home fails closed: the default profile is refused',()=>{
  const ctx={...contextFromEnv({HOME:''},'posix',noHome),realpath:()=>null};
  assert.throws(()=>resolveV5Profile({},ctx),IsolationError);
});
test('isolation context on win32 is exactly the pre-port shape',()=>{
  const ctx=contextFromEnv(winEnv,'win32');
  assert.deepEqual(Object.keys(ctx).sort(),['appData','localAppData','platform','realpath','userProfile']);
  assert.equal(ctx.userProfile,'C:\\Users\\Fixture');
  assert.equal(resolveV5Profile({},{...ctx,realpath:()=>null}),'C:\\Users\\Fixture\\AppData\\Roaming\\ravenloft-living-chronicle');
});

test('diagnostics folder: Windows unchanged, posix under XDG state, never the working directory or TEMP',()=>{
  assert.equal(diagnosticsDir(winEnv,'win32'),'C:\\Users\\Fixture\\AppData\\Local\\Ravenloft-diagnostics');
  assert.equal(diagnosticsDir({TEMP:'C:\\Temp'},'win32'),'C:\\Temp\\Ravenloft-diagnostics');
  assert.equal(diagnosticsDir({...winLeak,HOME:'/home/gm'},'posix',pwHome),'/home/gm/.local/state/ravenloft-living-chronicle/diagnostics');
  assert.equal(diagnosticsDir({HOME:'/home/gm',XDG_STATE_HOME:'/var/st'},'posix',pwHome),'/var/st/ravenloft-living-chronicle/diagnostics');
  assert.equal(diagnosticsDir({HOME:'/home/gm',XDG_STATE_HOME:'st'},'posix',pwHome),'/home/gm/.local/state/ravenloft-living-chronicle/diagnostics');
  assert.equal(diagnosticsDir({TMPDIR:'/tmp',TEMP:'/tmp'},'posix',noHome),'');
});
test('ensureDiagnosticsDir creates 0700 on posix, refuses relative/empty, plain mkdir on win32',()=>{
  const calls:unknown[]=[];
  const fs:DirFs={mkdirSync:(p,o)=>{calls.push(['mkdir',p,o]);},chmodSync:(p,m)=>{calls.push(['chmod',p,m]);}};
  assert.equal(ensureDiagnosticsDir('/s/ravenloft-living-chronicle/diagnostics','posix',fs),'/s/ravenloft-living-chronicle/diagnostics');
  assert.deepEqual(calls,[['mkdir','/s/ravenloft-living-chronicle/diagnostics',{recursive:true,mode:0o700}],['chmod','/s/ravenloft-living-chronicle/diagnostics',0o700]]);
  calls.length=0;
  for(const bad of ['','diag','./diag'])assert.throws(()=>ensureDiagnosticsDir(bad,'posix',fs));
  assert.equal(calls.length,0);
  ensureDiagnosticsDir('C:\\L\\Ravenloft-diagnostics','win32',fs);
  assert.deepEqual(calls,[['mkdir','C:\\L\\Ravenloft-diagnostics',{recursive:true}]]);
});
test('bot fallbacks (voice/platform-dirs.cjs) match the app helper on both platforms',()=>{
  const fixtures:[Record<string,string|undefined>,()=>string][]=[
    [{...winLeak,HOME:'/home/gm'},pwHome],[{HOME:'rel',XDG_STATE_HOME:'/st',XDG_CONFIG_HOME:'/cf'},pwHome],
    [{HOME:'',XDG_STATE_HOME:'x'},noHome],[{HOME:'/h',XDG_CONFIG_HOME:'c'},pwHome]];
  for(const [env,home] of fixtures){
    assert.equal(voiceDirs.diagnosticsFallback(env,'linux',home),diagnosticsDir(env,'posix',home));
    const cfg=posixDirs(env,home).config;
    assert.equal(voiceDirs.profileFallback(env,'linux',home),cfg?cfg+'/ravenloft-living-chronicle/bardbot':'');
  }
  assert.equal(voiceDirs.diagnosticsFallback(winEnv,'win32'),diagnosticsDir(winEnv,'win32'));
  assert.equal(voiceDirs.profileFallback(winEnv,'win32'),'C:\\Users\\Fixture\\AppData\\Roaming\\ravenloft-living-chronicle\\bardbot');
  assert.equal(voiceDirs.profileFallback({USERPROFILE:'C:\\U'},'win32'),'C:\\U\\AppData\\Roaming\\ravenloft-living-chronicle\\bardbot');
  assert.equal(voiceDirs.profileFallback({...winLeak,HOME:'/home/gm'},'linux',pwHome),'/home/gm/.config/ravenloft-living-chronicle/bardbot');
});

test('Jan settings candidates: Windows unchanged; posix env override, then XDG data, then XDG config; never relative',()=>{
  assert.deepEqual(janSettingsCandidates(winEnv,'win32'),['C:\\Users\\Fixture\\AppData\\Roaming\\Jan\\data\\settings.json']);
  assert.deepEqual(janSettingsCandidates({...winLeak,HOME:'/home/gm'},'posix',pwHome),[
    '/home/gm/.local/share/Jan/data/settings.json','/home/gm/.config/Jan/data/settings.json']);
  assert.deepEqual(janSettingsCandidates({HOME:'/home/gm',RAVENLOFT_JAN_SETTINGS:'/opt/jan/data/settings.json',XDG_DATA_HOME:'/d',XDG_CONFIG_HOME:'/c'},'posix',pwHome),[
    '/opt/jan/data/settings.json','/d/Jan/data/settings.json','/c/Jan/data/settings.json']);
  for(const bad of ['Jan/data/settings.json','/opt/jan/other.json','./settings.json'])
    assert.throws(()=>janSettingsCandidates({HOME:'/home/gm',RAVENLOFT_JAN_SETTINGS:bad},'posix',pwHome),/RAVENLOFT_JAN_SETTINGS/);
  assert.deepEqual(janSettingsCandidates({HOME:''},'posix',noHome),[]);
  for(const c of janSettingsCandidates({HOME:'/h',XDG_DATA_HOME:'rel'},'posix',pwHome))assert.ok(path.posix.isAbsolute(c),c);
});

const janText=(model?:Record<string,string>)=>JSON.stringify({'setting-local-api-server':JSON.stringify({state:{
  serverHost:'127.0.0.1',serverPort:1337,apiKey:'synthetic-test-key',defaultModelLocalApiServer:{provider:'llamacpp',...model}}})});
test('Jan settings on posix: first readable candidate wins; the error lists every path tried',()=>{
  const files:Record<string,string>={'/home/gm/.config/Jan/data/settings.json':janText()};
  const readFile=(p:string)=>{if(p in files)return files[p];throw Object.assign(Error('ENOENT'),{code:'ENOENT'});};
  const env={HOME:'/home/gm'};
  assert.equal(readJanSettings({env,platform:'posix',homedir:pwHome,readFile}).path,'/home/gm/.config/Jan/data/settings.json');
  files['/home/gm/.local/share/Jan/data/settings.json']=janText();
  assert.equal(readJanSettings({env,platform:'posix',homedir:pwHome,readFile}).path,'/home/gm/.local/share/Jan/data/settings.json');
  assert.throws(()=>readJanSettings({env:{HOME:'/nobody'},platform:'posix',homedir:pwHome,readFile}),
    (e:Error)=>e.message.includes('/nobody/.local/share/Jan/data/settings.json')&&e.message.includes('/nobody/.config/Jan/data/settings.json'));
  assert.throws(()=>readJanSettings({env:{},platform:'posix',homedir:noHome,readFile}),/no absolute home/);
});
test('Jan settings on posix: RAVENLOFT_JAN_SETTINGS is authoritative (only it is read; unreadable is a clear error)',()=>{
  const files:Record<string,string>={'/home/gm/.local/share/Jan/data/settings.json':janText(),'/opt/jan/data/settings.json':janText()};
  const reads:string[]=[];
  const readFile=(p:string)=>{reads.push(p);if(p in files)return files[p];throw Object.assign(Error('ENOENT'),{code:'ENOENT'});};
  const env={HOME:'/home/gm',RAVENLOFT_JAN_SETTINGS:'/opt/jan/data/settings.json'};
  assert.equal(readJanSettings({env,platform:'posix',homedir:pwHome,readFile}).path,'/opt/jan/data/settings.json');
  assert.deepEqual(reads,['/opt/jan/data/settings.json']);
  reads.length=0;
  const missing={HOME:'/home/gm',RAVENLOFT_JAN_SETTINGS:'/srv/missing/settings.json'};
  assert.throws(()=>readJanSettings({env:missing,platform:'posix',homedir:pwHome,readFile}),
    /RAVENLOFT_JAN_SETTINGS points to \/srv\/missing\/settings\.json, which cannot be read \(ENOENT\)/);
  assert.deepEqual(reads,['/srv/missing/settings.json'],'the default locations are never tried while the override is set');
  // An empty override is the same as unset.
  assert.equal(readJanSettings({env:{HOME:'/home/gm',RAVENLOFT_JAN_SETTINGS:''},platform:'posix',homedir:pwHome,readFile}).path,'/home/gm/.local/share/Jan/data/settings.json');
});
test('Jan model: RAVENLOFT_JAN_MODEL first, then Jan\'s served model, else a clear error (every platform)',()=>{
  const at=(text:string)=>(()=>text);
  const win=janFromLocalSettings({env:{APPDATA:'C:\\A'},platform:'win32',readFile:at(janText({model:'other'}))});
  assert.deepEqual(win,{url:'http://127.0.0.1:1337',key:'synthetic-test-key',model:'other'});
  assert.equal(janFromLocalSettings({env:{APPDATA:'C:\\A',RAVENLOFT_JAN_MODEL:'mine'},platform:'win32',readFile:at(janText({model:'other'}))}).model,'mine');
  const lx=(env:Record<string,string>,model?:Record<string,string>)=>janFromLocalSettings({env:{HOME:'/h',...env},platform:'posix',homedir:pwHome,readFile:at(janText(model))}).model;
  assert.equal(lx({RAVENLOFT_JAN_MODEL:'my-model'},{model:'served'}),'my-model');
  assert.equal(lx({},{model:'served'}),'served');
  assert.equal(lx({},{id:'served-id'}),'served-id');
  assert.throws(()=>lx({}),/RAVENLOFT_JAN_MODEL/);
  // The loopback/provider checks still apply on posix.
  const remote=JSON.stringify({'setting-local-api-server':JSON.stringify({state:{serverHost:'0.0.0.0',serverPort:1337,apiKey:'k',defaultModelLocalApiServer:{provider:'llamacpp'}}})});
  assert.throws(()=>janFromLocalSettings({env:{HOME:'/h'},platform:'posix',homedir:pwHome,readFile:at(remote)}),/loopback/);
});

test('No startup or bot path falls back to LOCALAPPDATA/TEMP/cwd outside the helpers; bootstrap is bundled with them',()=>{
  const src=(f:string)=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
  for(const f of ['src/desktop/main.ts','src/desktop/bootstrap.mjs','src/desktop/recap.ts','voice/diagnostics.cjs','voice/discord-bard.cjs'])
    assert.equal(/process\.env\.(LOCALAPPDATA|APPDATA)|cfg\.APPDATA/.test(src(f)),false,f);
  assert.match(src('src/desktop/bootstrap.mjs'),/from '\.\/platform-paths\.ts'/);
  assert.match(src('scripts/build.mjs'),/entryPoints:\['src\/desktop\/bootstrap\.mjs'\],bundle:true,outfile:'dist\/desktop\/bootstrap\.mjs'[^\n]*external:\['electron','\.\/main\.mjs'\]/);
  assert.ok(JSON.parse(src('package.json')).build.extraResources.some((r:{filter?:string[]})=>r.filter?.includes('platform-dirs.cjs')),'bot helper must ship');
  const asr=src('voice/asr-qwen.py');
  assert.match(asr,/if os\.name == "nt":\r?\n\s+return Path\(os\.environ\.get\("APPDATA"\) or Path\.home\(\) \/ "AppData" \/ "Roaming"\)/);
  assert.match(asr,/XDG_CONFIG_HOME/);
});
