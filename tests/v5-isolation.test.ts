import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,mkdirSync,symlinkSync,rmSync,readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {assertIsolatedPath,resolveV5Profile,resolveV5Data,pathsOverlap,canonicalize,protectedRoots,V5_PROFILE_NAME,type IsolationContext} from '../src/desktop/v5-isolation.ts';

// Fabricated Windows layout: nothing here touches the real V4 folders.
const fake:IsolationContext={platform:'win32',appData:'C:\\Users\\Fixture\\AppData\\Roaming',localAppData:'C:\\Users\\Fixture\\AppData\\Local',userProfile:'C:\\Users\\Fixture'};
const v4=fake.appData+'\\ravenloft-gm-desktop';

test('V5 isolation refuses the V4 profile exactly, nested, by case, by slashes, trailing separators and \\\\?\\ prefixes',()=>{
  for(const bad of [
    v4, v4+'\\', v4+'\\campaign', v4.toUpperCase(), v4.replace(/\\/g,'/'), v4+'\\.\\campaign\\..',
    'C:\\Users\\Fixture\\AppData\\Roaming\\RAVENLOFT-GM-DESKTOP\\bardbot',
    fake.appData+'\\x\\..\\ravenloft-gm-desktop',
    '\\\\?\\'+v4, '\\\\?\\UNC\\server\\share\\x', '\\\\server\\share\\ravenloft',
    'C:\\Users\\Fixture\\AppData\\Local\\Programs\\Ravenloft GM\\resources',
    'C:\\Users\\Fixture\\AppData\\Local\\Ravenloft-v4-diagnostics',
    'C:\\Users\\Fixture\\AppData\\Local\\BraveSoftware\\Brave-Browser\\User Data',
    'C:\\Users\\Fixture\\AppData\\Roaming\\Jan\\data',
    // Broad parents would contain V4.
    fake.appData, fake.appData+'\\', fake.localAppData, fake.userProfile, 'C:\\Users', 'C:\\', 'c:/',
    // Malformed
    '', '   ', 'relative\\v5', '.\\v5', 'C:v5', 'C:\\v5\\x:stream', 'C:\\v5\u0000x'
  ]){
    assert.throws(()=>assertIsolatedPath('RAVENLOFT_V5_PROFILE',bad,fake),undefined,'should refuse '+JSON.stringify(bad));
  }
});
test('V5 isolation accepts its own profile and QA folders',()=>{
  assert.equal(assertIsolatedPath('p',fake.appData+'\\ravenloft-living-chronicle',fake),fake.appData+'\\ravenloft-living-chronicle');
  // A sibling that only shares a prefix is NOT nested.
  assert.ok(assertIsolatedPath('p',fake.appData+'\\ravenloft-gm-desktop-v5-copy',fake));
  assert.ok(assertIsolatedPath('p','D:\\qa\\ravenloft-v5',fake));
  assert.equal(pathsOverlap('C:\\a\\b','C:\\a\\bc','win32'),false);
  assert.equal(pathsOverlap('C:\\a\\B\\c','c:\\A\\b','win32'),true);
});
test('V5 isolation follows junction/symlink aliases of the candidate and of protected roots (injected realpath)',()=>{
  // D:\alias is a junction to the V4 profile.
  const aliased:IsolationContext={...fake,realpath:p=>{
    const k=p.toLowerCase();
    if(k==='d:\\alias')return v4;
    if(k==='d:\\')return 'D:\\';
    return null;
  }};
  assert.throws(()=>assertIsolatedPath('p','D:\\alias',aliased),/protected/);
  assert.throws(()=>assertIsolatedPath('p','D:\\alias\\campaign\\new',aliased),/protected/);
  // Protected root itself is a junction elsewhere (e.g. V4 profile relocated to E:\v4data).
  const moved:IsolationContext={...fake,realpath:p=>p.toLowerCase()===v4.toLowerCase()?'E:\\v4data':null};
  assert.throws(()=>assertIsolatedPath('p','E:\\v4data\\campaign',moved),/protected/);
  // 8.3 short-name alias resolves to the long V4 path.
  const shortName:IsolationContext={...fake,realpath:p=>p.toLowerCase()==='c:\\users\\fixture\\appdata\\roaming\\ravenl~1'?v4:null};
  assert.throws(()=>assertIsolatedPath('p',fake.appData+'\\RAVENL~1\\campaign',shortName),/protected/);
  assert.equal(canonicalize('D:\\alias\\x\\y',aliased),v4+'\\x\\y');
});
test('Profile and data overrides are both validated, with safe defaults',()=>{
  assert.equal(resolveV5Profile({},fake),fake.appData+'\\ravenloft-living-chronicle');
  assert.equal(resolveV5Profile({RAVENLOFT_V5_PROFILE:''},fake),fake.appData+'\\ravenloft-living-chronicle');
  assert.throws(()=>resolveV5Profile({RAVENLOFT_V5_PROFILE:v4},fake),/protected/);
  const profile=resolveV5Profile({RAVENLOFT_V5_PROFILE:'D:\\qa\\profile'},fake);
  assert.equal(resolveV5Data({},profile,fake),'D:\\qa\\profile\\campaign');
  assert.throws(()=>resolveV5Data({RAVENLOFT_V5_DATA:v4+'\\campaign'},profile,fake),/protected/);
  assert.throws(()=>resolveV5Data({RAVENLOFT_V5_DATA:v4},profile,fake),/protected/,'the exact V4 folder was previously accepted');
  assert.ok(protectedRoots(fake).length>=7);
});
test('Real filesystem junction to a fabricated protected root is refused (disposable temp dirs only)',{skip:process.platform!=='win32'&&'NTFS junctions and win32 case folding; the Linux real-filesystem test below covers posix symlinks'},()=>{
  const base=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-iso-'));
  try{
    const appData=path.join(base,'Roaming');
    const fakeV4=path.join(appData,'ravenloft-gm-desktop');
    mkdirSync(fakeV4,{recursive:true});
    const link=path.join(base,'innocent-looking');
    symlinkSync(fakeV4,link,'junction');
    const ctx:IsolationContext={platform:'win32',appData,localAppData:path.join(base,'Local'),userProfile:path.join(base,'User'),
      realpath:p=>{try{return realpathSync.native(p);}catch{return null;}}};
    assert.throws(()=>assertIsolatedPath('p',link,ctx),/protected/);
    assert.throws(()=>assertIsolatedPath('p',path.join(link,'campaign','deeper'),ctx),/protected/);
    assert.ok(assertIsolatedPath('p',path.join(base,'v5-profile'),ctx));
  }finally{rmSync(base,{recursive:true,force:true});}
});
test('main.ts validates overrides before app.setPath and never registers V4 host, receiver or login item',()=>{
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  const guard=main.indexOf('resolveV5Profile(');
  // The real profile setPath (task 3: a Linux refusal may first park userData in a throwaway temp folder).
  const setPath=main.indexOf("app.setPath('userData',profile)");
  assert.ok(guard>0&&setPath>guard,'isolation guard must run before setPath');
  assert.ok(main.indexOf('resolveV5Data(')<setPath,'data override must also be validated before setPath');
  assert.equal(/registerBrowserHost\(|startBrowserPairing\(/.test(main),false);
  assert.match(main,/startReceiver\(store,receiverPort,\(\)=>false\)/);
  assert.match(main,/const loginAvailable=false;/);
  assert.equal(main.includes("path.join(process.env.APPDATA||'', 'ravenloft-gm-desktop')"),false);
  const boot=readFileSync(new URL('../src/desktop/bootstrap.mjs',import.meta.url),'utf8');
  assert.equal(boot.includes('Ravenloft-v4-diagnostics'),false,'V5 must not append to V4 diagnostics');
  // Every live Discord entry point is blocked first.
  // Live voice requires the V5 receiver; arming still requires consent (chronicle.setRecordingArmed).
  const idle=main.indexOf('const startIdle=');assert.ok(main.slice(idle,idle+140).includes('if(!receiver)throw'));
  const arm=main.indexOf("'bard-arm'");assert.ok(main.slice(arm,arm+400).includes('if(enabled&&!receiver)throw'));
});

import {v5ReceiverPort} from '../src/desktop/v5-isolation.ts';
test('V5 receiver port defaults to 38791 and can never be V4\'s 38790',()=>{
  assert.equal(v5ReceiverPort(undefined),38791);
  assert.equal(v5ReceiverPort(''),38791);
  assert.equal(v5ReceiverPort('0'),0);
  assert.equal(v5ReceiverPort('40000'),40000);
  for(const bad of ['38790','80','70000','abc','-1','38791 '])assert.throws(()=>v5ReceiverPort(bad),undefined,bad);
});
test('Bot script takes its receiver and settings folder from the app, and never defaults to the legacy V4 folder',()=>{
  const bot=readFileSync(new URL('../voice/discord-bard.cjs',import.meta.url),'utf8');
  assert.match(bot,/cfg\.RAVENLOFT_BARD_ENDPOINT/);
  assert.match(bot,/cfg\.RAVENLOFT_BARD_PROFILE_DIR/);
  assert.equal(bot.includes('ravenloft-gm-desktop'),false,'the bot must never name the legacy V4 folder, not even as a standalone default');
  assert.equal(bot.includes('38790'),false,'the bot never defaults to the legacy V4 receiver port');
  // Standalone fallback (Linux port): voice/platform-dirs.cjs, shared with the app's platform-paths.ts.
  assert.match(bot,/profileFallback\(cfg\)/);
  const dirs=readFileSync(new URL('../voice/platform-dirs.cjs',import.meta.url),'utf8');
  assert.match(dirs,/'ravenloft-living-chronicle','bardbot'/);
  assert.equal(dirs.includes('ravenloft-gm-desktop'),false);
  const asr=readFileSync(new URL('../voice/asr-qwen.py',import.meta.url),'utf8');
  assert.equal(asr.includes('ravenloft-gm-desktop'),false,'the speech worker never reads legacy V4 spellings');
  assert.match(bot,/path\.join\(bardBotDir,'speaker-map\.json'\)/);
  assert.match(bot,/path\.join\(bardBotDir,'asr-profile\.json'\)/);
  const control=readFileSync(new URL('../src/desktop/bardbot-control.ts',import.meta.url),'utf8');
  assert.match(control,/\n\s*RAVENLOFT_BARD_PROFILE_DIR:this\.folder,\n/,'the settings folder is passed even without a voice bridge');
  assert.match(control,/RAVENLOFT_BARD_ENDPOINT:b\.endpoint/);
  const diag=readFileSync(new URL('../voice/diagnostics.cjs',import.meta.url),'utf8');
  assert.match(diag,/RAVENLOFT_BARD_DIAGNOSTICS_DIR/);
  assert.equal(diag.includes('Ravenloft-v4-diagnostics'),false,'V5 never appends to V4 diagnostics');
  assert.equal(control.includes('Ravenloft-v4-diagnostics'),false);
});

import {execFileSync} from 'node:child_process';
// Re-verification with real aliases inside a disposable temp folder pointing at a
// synthetic stand-in for the V4 profile. The real V4 path is never touched.
test('Real junction aliases are refused by alternate case, trailing separators, slashes, dot segments, chains and parent links',{skip:process.platform!=='win32'&&'NTFS junctions and win32 case folding; the Linux real-filesystem test below covers posix symlinks'},()=>{
  const base=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-iso-alias-'));
  try{
    const appData=path.join(base,'Roaming');
    const fakeV4=path.join(appData,'ravenloft-gm-desktop');
    mkdirSync(path.join(fakeV4,'campaign'),{recursive:true});
    const ctx:IsolationContext={platform:'win32',appData,localAppData:path.join(base,'Local'),userProfile:path.join(base,'User'),
      realpath:p=>{try{return realpathSync.native(p);}catch{return null;}}};
    const link=path.join(base,'Harmless');
    symlinkSync(fakeV4,link,'junction');
    const chain=path.join(base,'chain');// junction -> junction -> stand-in
    symlinkSync(link,chain,'junction');
    const parent=path.join(base,'roaming-alias');// junction to the folder CONTAINING the stand-in
    symlinkSync(appData,parent,'junction');
    for(const bad of [
      link.toUpperCase(),link.toLowerCase(),link+'\\',link+'\\\\',link.replace(/\\/g,'/'),link.replace(/\\/g,'/')+'/',
      path.join(link,'campaign'),link+'\\campaign\\..\\campaign\\.',link+'\\not-yet\\created\\deep',
      chain,path.join(chain,'campaign'),
      parent,path.join(parent,'ravenloft-gm-desktop'),path.join(parent,'RAVENLOFT-GM-DESKTOP','campaign'),
      '\\\\?\\'+link,'\\\\localhost\\'+link.replace(':','$')
    ]){
      assert.throws(()=>assertIsolatedPath('p',bad,ctx),undefined,'should refuse '+bad);
    }
    // A sibling folder of the stand-in that is not an alias (this app's own profile) stays usable.
    mkdirSync(path.join(appData,V5_PROFILE_NAME),{recursive:true});
    assert.ok(assertIsolatedPath('p',path.join(appData,V5_PROFILE_NAME),ctx));
    assert.ok(assertIsolatedPath('p',path.join(base,'qa-profile','campaign'),ctx));
  }finally{rmSync(base,{recursive:true,force:true});}
});
test('Real directory symlink to the stand-in V4 profile is refused (skipped without symlink privilege)',{skip:process.platform!=='win32'&&'Windows directory symlink with a win32 context; the Linux real-filesystem test below covers posix symlinks'},t=>{
  const base=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-iso-symlink-'));
  try{
    const appData=path.join(base,'Roaming');
    const fakeV4=path.join(appData,'ravenloft-gm-desktop');
    mkdirSync(fakeV4,{recursive:true});
    const link=path.join(base,'dir-symlink');
    try{symlinkSync(fakeV4,link,'dir');}catch(error){t.skip('directory symlinks need Developer Mode or elevation: '+(error as NodeJS.ErrnoException).code);return;}
    const ctx:IsolationContext={platform:'win32',appData,localAppData:path.join(base,'Local'),userProfile:path.join(base,'User'),
      realpath:p=>{try{return realpathSync.native(p);}catch{return null;}}};
    assert.throws(()=>assertIsolatedPath('p',link,ctx),/protected/);
    assert.throws(()=>assertIsolatedPath('p',path.join(link.toUpperCase(),'x'),ctx),/protected/);
  }finally{rmSync(base,{recursive:true,force:true});}
});
test('Real 8.3 short name of the stand-in V4 profile is refused (skipped when the volume has no short names)',{skip:process.platform!=='win32'&&'8.3 short names exist only on Windows volumes (needs cmd.exe)'},t=>{
  const base=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-iso-short-'));
  try{
    const appData=path.join(base,'Roaming');
    const fakeV4=path.join(appData,'ravenloft-gm-desktop');
    mkdirSync(fakeV4,{recursive:true});
    const short=execFileSync('cmd.exe',['/d','/c','for %I in ("'+fakeV4+'") do @echo %~sI'],{encoding:'utf8',windowsHide:true,windowsVerbatimArguments:true}).trim();
    if(!short||path.basename(short).toLowerCase()==='ravenloft-gm-desktop'){t.skip('8.3 names are disabled on this volume');return;}
    const ctx:IsolationContext={platform:'win32',appData,localAppData:path.join(base,'Local'),userProfile:path.join(base,'User'),
      realpath:p=>{try{return realpathSync.native(p);}catch{return null;}}};
    assert.throws(()=>assertIsolatedPath('p',short,ctx),/protected/,'short form '+short);
    assert.throws(()=>assertIsolatedPath('p',path.join(short,'campaign'),ctx),/protected/);
  }finally{rmSync(base,{recursive:true,force:true});}
});

// ---------------------------------------------------------------------------------------------
// Linux port task 2: posix branch. Pure fixtures with a fabricated filesystem (path.posix), so
// they run on Windows too. Nothing here touches a real home folder.
import {posixProtectedRoots,posixBroadParents,parseMountinfo,mountFor,refusedFsType,finalizeIsolatedDir,contextFromEnv,detectWsl,IsolationError} from '../src/desktop/v5-isolation.ts';

const P=path.posix;
const H='/home/fx',C=H+'/.config',D=H+'/.local/share',S=H+'/.local/state',K=H+'/.cache';
type FakeNode={kind:'dir'}|{kind:'link',to:string};
interface FakeOptions{binds?:Record<string,string>;mountinfo?:string|null;deny?:string[];wsl?:boolean;requireMountinfo?:boolean;}
const errno=(code:string)=>Object.assign(new Error(code),{code});
/** A tiny fake posix filesystem: dirs (parents implied) and symlinks; binds alias identities. */
function fakeCtx(entries:Record<string,FakeNode>,opts:FakeOptions={}):IsolationContext{
  const nodes=new Map<string,FakeNode>();
  for(const [p,n] of Object.entries(entries)){
    nodes.set(p,n);
    for(let a=P.dirname(p);a!=='/';a=P.dirname(a))if(!nodes.has(a))nodes.set(a,{kind:'dir'});
  }
  const resolve=(p:string,depth=0):string|null=>{
    if(depth>40)throw errno('ELOOP');
    let cur='/';
    for(const part of p.split('/').filter(Boolean)){
      const next=P.join(cur,part);
      if(opts.deny?.includes(next))throw errno('EACCES');
      const n=nodes.get(next);
      if(!n)return null;
      if(n.kind==='link'){const r=resolve(P.resolve(cur,n.to),depth+1);if(r===null)return null;cur=r;}
      else cur=next;
    }
    return cur;
  };
  const bindOf=(r:string)=>{for(const [from,to] of Object.entries(opts.binds??{}))if(r===from||r.startsWith(from+'/'))return to+r.slice(from.length);return r;};
  return {platform:'posix',home:H,config:C,data:D,state:S,cache:K,userProfile:H,appData:C,localAppData:D,
    homes:[{home:H,config:C,data:D,state:S,cache:K}],wsl:opts.wsl,requireMountinfo:opts.requireMountinfo,
    realpath:p=>resolve(p),
    lstatKind:p=>{const parent=resolve(P.dirname(p));if(parent===null)return null;const n=nodes.get(P.join(parent,P.basename(p)));return n?(n.kind==='link'?'symlink':'other'):null;},
    identity:p=>{const r=resolve(p);return r===null?null:'id:'+bindOf(r);},
    mountinfo:()=>opts.mountinfo===undefined?'22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw\n':opts.mountinfo};
}
const baseFs:Record<string,FakeNode>={
  [C+'/BraveSoftware/Brave-Browser/Default']:{kind:'dir'},[C+'/ravenloft-gm-desktop/campaign']:{kind:'dir'},
  [H+'/.var/app/com.brave.Browser/config']:{kind:'dir'},[H+'/snap/brave/current']:{kind:'dir'},
  [K+'/huggingface/hub']:{kind:'dir'},[D+'/keyrings']:{kind:'dir'},[S+'/x']:{kind:'dir'},'/tmp/qa-1':{kind:'dir'}
};

test('posix isolation refuses browsers, V4, Jan, HF, keyrings, broad parents, system folders and malformed paths',()=>{
  const ctx=fakeCtx(baseFs);
  for(const bad of [
    C+'/BraveSoftware/Brave-Browser/Default',C,C+'/',C+'/./BraveSoftware/..',C+'/x/../BraveSoftware','//home/fx/.config/BraveSoftware',
    C+'/ravenloft-gm-desktop/campaign',C+'/ravenloft-v5-preview',D+'/ravenloft-v5-preview',S+'/ravenloft-v5-preview/diagnostics',S+'/ravenloft',
    H+'/.var/app/com.brave.Browser/config',H+'/snap/brave/current',K+'/huggingface/hub',D+'/keyrings',
    C+'/google-chrome/Default',C+'/chromium',K+'/mozilla',H+'/.mozilla/firefox',C+'/Jan/data',D+'/Jan',H+'/.pki/nssdb',
    '/','/.','//','/tmp','/tmp/','/var/tmp','/home','/mnt','/media','/opt','/usr','/etc','/var',H,H+'/',D,S,K,H+'/.local',H+'/.var',H+'/.var/app',H+'/snap',
    '/proc/self/cwd/x','/proc','/sys/fs/x','/dev/shm/v5','/run/user/1000/v5','/run/media/fx/usb/v5',
    'v5','./v5','~/v5','/tmp/v5\u0000x','',' '
  ]){
    assert.throws(()=>assertIsolatedPath('RAVENLOFT_V5_PROFILE',bad,ctx),IsolationError,'should refuse '+JSON.stringify(bad));
  }
});
test('posix isolation accepts its own profile, prefix-only siblings, a case variant on ext4 and mkdtemp folders',()=>{
  const ctx=fakeCtx(baseFs);
  assert.equal(assertIsolatedPath('p',C+'/ravenloft-living-chronicle',ctx),C+'/ravenloft-living-chronicle');
  assert.equal(assertIsolatedPath('p',C+'/ravenloft-living-chronicle/campaign/',ctx),C+'/ravenloft-living-chronicle/campaign');
  assert.ok(assertIsolatedPath('p',C+'/ravenloft-gm-desktop-v5-copy',ctx));
  assert.ok(assertIsolatedPath('p',C+'/bravesoftware',ctx),'case-sensitive filesystem: a different folder');
  assert.ok(assertIsolatedPath('p','/tmp/qa-1',ctx));
  assert.ok(assertIsolatedPath('p','/tmp/qa-1/profile/campaign',ctx));
  assert.ok(assertIsolatedPath('p',S+'/ravenloft-living-chronicle/diagnostics',ctx));
  assert.equal(pathsOverlap('/a/b','/a/bc','posix'),false);
  assert.equal(pathsOverlap('/a/B','/a/b','posix'),false,'posix comparison is never case-folded');
});
test('posix isolation follows a ~/.config symlink to dotfiles without refusing the V5 profile, and refuses its targets',()=>{
  const ctx=fakeCtx({[H+'/dotfiles/config/BraveSoftware']:{kind:'dir'},[C]:{kind:'link',to:H+'/dotfiles/config'}});
  assert.ok(assertIsolatedPath('p',C+'/ravenloft-living-chronicle',ctx));
  assert.throws(()=>assertIsolatedPath('p',H+'/dotfiles/config',ctx),/shared profile or system folder/);
  assert.throws(()=>assertIsolatedPath('p',H+'/dotfiles/config/BraveSoftware/x',ctx),/protected/);
});
test('posix isolation follows symlinks, chains, relative links and parent links to protected roots',()=>{
  const ctx=fakeCtx({...baseFs,
    '/tmp/link':{kind:'link',to:C+'/BraveSoftware'},'/tmp/chain':{kind:'link',to:'/tmp/link'},
    '/tmp/rel':{kind:'link',to:'../home/fx/.config/ravenloft-gm-desktop'},'/tmp/parent':{kind:'link',to:C},
    '/srv/qa/alias':{kind:'link',to:'/proc/self/cwd'}});
  for(const bad of ['/tmp/link','/tmp/link/Default','/tmp/chain/x/y','/tmp/rel/campaign','/tmp/parent/ravenloft-gm-desktop','/tmp/parent','/srv/qa/alias/x'])
    assert.throws(()=>assertIsolatedPath('p',bad,ctx),IsolationError,'should refuse '+bad);
  assert.ok(assertIsolatedPath('p','/tmp/parent-not/x',ctx));
});
test('posix isolation refuses dangling symlinks and raises on resolution errors other than ENOENT',()=>{
  const ctx=fakeCtx({...baseFs,'/tmp/dangling':{kind:'link',to:C+'/ravenloft-gm-desktop/not-yet'},'/tmp/elsewhere':{kind:'link',to:'/tmp/missing-target'},
    '/tmp/loop-a':{kind:'link',to:'/tmp/loop-b'},'/tmp/loop-b':{kind:'link',to:'/tmp/loop-a'},'/tmp/locked/inner':{kind:'dir'}},{deny:['/tmp/locked']});
  assert.throws(()=>assertIsolatedPath('p','/tmp/dangling',ctx),/dangling symlink|protected/);
  assert.throws(()=>assertIsolatedPath('p','/tmp/elsewhere/profile',ctx),/dangling symlink/,'even when the target looks harmless');
  assert.throws(()=>assertIsolatedPath('p','/tmp/loop-a/x',ctx),/ELOOP/);
  assert.throws(()=>assertIsolatedPath('p','/tmp/locked/inner/v5',ctx),/EACCES/);
});
test('posix isolation compares (dev, ino) identity: bind mounts of protected roots and of their parents are refused',()=>{
  // /srv/brave is a bind mount of ~/.config/BraveSoftware; /srv/cfg of ~/.config. realpath cannot see either.
  const ctx=fakeCtx({...baseFs,'/srv/brave/Default':{kind:'dir'},'/srv/cfg':{kind:'dir'},'/srv/ok':{kind:'dir'}},
    {binds:{'/srv/brave':C+'/BraveSoftware','/srv/cfg':C}});
  assert.throws(()=>assertIsolatedPath('p','/srv/brave',ctx),/same folder/);
  assert.throws(()=>assertIsolatedPath('p','/srv/brave/Default/new',ctx),/same folder/);
  assert.throws(()=>assertIsolatedPath('p','/srv/cfg',ctx),/same folder as a parent|shared profile/);
  assert.ok(assertIsolatedPath('p','/srv/ok/v5',ctx));
  // A case-variant name on a case-insensitive disk resolves to the same inode.
  const folded=fakeCtx({...baseFs,[C+'/BRAVESOFTWARE']:{kind:'dir'}},{binds:{[C+'/BRAVESOFTWARE']:C+'/BraveSoftware'}});
  assert.throws(()=>assertIsolatedPath('p',C+'/BRAVESOFTWARE/x',folded),/same folder/);
});
test('posix isolation refuses a bind mount of a protected root SUBFOLDER by mount source on the same device',()=>{
  // mount --bind ~/.config/BraveSoftware/Brave-Browser /srv/b: (dev, ino) of /srv/b matches Brave-Browser, not the
  // protected BraveSoftware root, so only the mount source (field 4) on the same major:minor reveals it.
  const table=['22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw',
    '40 22 8:1 /home/fx/.config/BraveSoftware/Brave-Browser /srv/b rw,relatime shared:1 - ext4 /dev/sda1 rw',
    '41 22 8:1 /home/fx/projects/shared /srv/ok rw,relatime shared:1 - ext4 /dev/sda1 rw',
    '42 22 8:2 /home/fx/.config/BraveSoftware /srv/other-disk rw,relatime - ext4 /dev/sdb1 rw'].join('\n');
  const ctx=fakeCtx({...baseFs,'/srv/b/Default':{kind:'dir'},'/srv/ok':{kind:'dir'},'/srv/other-disk':{kind:'dir'}},
    {binds:{'/srv/b':C+'/BraveSoftware/Brave-Browser'},mountinfo:table});
  assert.throws(()=>assertIsolatedPath('RAVENLOFT_V5_PROFILE','/srv/b/p',ctx),/bind-mounted view of a protected location/);
  assert.throws(()=>assertIsolatedPath('RAVENLOFT_V5_PROFILE','/srv/b',ctx),/bind-mounted view/);
  // Negative: an unrelated bind on the same device, and a same-named folder on a different device, are accepted.
  assert.equal(assertIsolatedPath('p','/srv/ok/v5',ctx),'/srv/ok/v5');
  assert.equal(assertIsolatedPath('p','/srv/other-disk/v5',ctx),'/srv/other-disk/v5');
  assert.equal(assertIsolatedPath('p',C+'/ravenloft-living-chronicle',ctx),C+'/ravenloft-living-chronicle');
  const parsed=parseMountinfo(table);
  assert.deepEqual([parsed[1].device,parsed[1].root,parsed[1].mountPoint],['8:1',C+'/BraveSoftware/Brave-Browser','/srv/b']);
});
const mi=(...rows:[string,string][])=>rows.map(([mp,fs],i)=>(30+i)+' 1 0:'+i+' / '+mp+' rw,relatime shared:'+i+' - '+fs+' src rw').join('\n');
test('posix isolation refuses network, removable and Windows-side filesystems by mountinfo type',()=>{
  const table=mi(['/','ext4'],['/srv/nfs','nfs4'],['/srv/smb','cifs'],['/mnt/c','9p'],['/media/fx/USB\\040STICK','vfat'],
    ['/srv/ntfs','fuseblk'],['/srv/ssh','fuse.sshfs'],['/srv/crypt','fuse.gocryptfs'],['/tmp','tmpfs'],['/srv/exfat','exfat'],
    ['/srv/bindfs-brave','fuse.bindfs'],['/srv/merged','fuse.mergerfs'],['/srv/union','fuse.unionfs'],['/srv/oldfuse','fuse']);
  const ctx=fakeCtx({...baseFs,'/srv/nfs/x':{kind:'dir'},'/srv/crypt/x':{kind:'dir'}},{mountinfo:table});
  for(const [bad,type] of [['/srv/nfs/x/v5','nfs4'],['/srv/smb/v5','cifs'],['/mnt/c/Users/x/AppData/Roaming/RAVENLOFT-GM-DESKTOP','9p'],
    ['/media/fx/USB STICK/v5','vfat'],['/srv/ntfs/v5','fuseblk'],['/srv/ssh/v5','fuse.sshfs'],['/srv/exfat/V5','exfat'],
    // A FUSE mirror of a protected folder has its own st_dev and realpath, so only the fs type can catch it.
    ['/srv/bindfs-brave/p','fuse.bindfs'],['/srv/merged/v5','fuse.mergerfs'],['/srv/union/v5','fuse.unionfs'],
    ['/srv/oldfuse/v5','fuse'],['/srv/crypt/x/v5','fuse.gocryptfs']])
    assert.throws(()=>assertIsolatedPath('p',bad,ctx),new RegExp(type.replace('.','\\.')+' filesystem'),bad);
  assert.ok(assertIsolatedPath('p','/tmp/qa-1',ctx),'tmpfs is allowed for an explicit override (QA)');
  assert.ok(assertIsolatedPath('p',C+'/ravenloft-living-chronicle',ctx));
  // Refusal follows the canonical path: a link on ext4 into an NFS mount is refused too.
  const linked=fakeCtx({...baseFs,'/srv/nfs/x':{kind:'dir'},'/tmp/to-nfs':{kind:'link',to:'/srv/nfs/x'}},{mountinfo:table});
  assert.throws(()=>assertIsolatedPath('p','/tmp/to-nfs/v5',linked),/nfs4 filesystem/);
  // Linux without a readable mountinfo fails closed; other posix systems skip the check.
  assert.throws(()=>assertIsolatedPath('p','/tmp/qa-1',fakeCtx(baseFs,{mountinfo:null,requireMountinfo:true})),/cannot be verified/);
  assert.ok(assertIsolatedPath('p','/tmp/qa-1',fakeCtx(baseFs,{mountinfo:null})));
});
test('posix isolation refuses a RAM-backed (tmpfs/ramfs) DEFAULT profile or campaign folder but allows explicit overrides',()=>{
  // A live session: / is overlay, the home folder is tmpfs (lost at reboot).
  for(const ram of ['tmpfs','ramfs']){
    const ctx=fakeCtx(baseFs,{mountinfo:mi(['/','overlay'],[H,ram],['/srv','ext4'])});
    assert.throws(()=>resolveV5Profile({},ctx),new RegExp('RAVENLOFT_V5_PROFILE default location is on a '+ram));
    assert.throws(()=>resolveV5Profile({RAVENLOFT_V5_PROFILE:''},ctx),/RAM-backed/);
    assert.throws(()=>resolveV5Data({},C+'/ravenloft-living-chronicle',ctx),/RAVENLOFT_V5_DATA default location is on a/);
    assert.throws(()=>finalizeIsolatedDir('p',C+'/ravenloft-living-chronicle',ctx,{defaultLocation:true}),/RAM-backed/);
    // Explicit overrides (QA) may use tmpfs; a default campaign inside an overridden profile counts as explicit.
    assert.equal(resolveV5Profile({RAVENLOFT_V5_PROFILE:H+'/qa/profile'},ctx),H+'/qa/profile');
    assert.equal(resolveV5Data({RAVENLOFT_V5_PROFILE:H+'/qa/profile'},H+'/qa/profile',ctx),H+'/qa/profile/campaign');
    assert.equal(resolveV5Data({RAVENLOFT_V5_DATA:H+'/qa/data'},C+'/ravenloft-living-chronicle',ctx),H+'/qa/data');
    assert.ok(assertIsolatedPath('p',C+'/ravenloft-living-chronicle',ctx),'no defaultLocation flag: accepted');
    // The default on a disk is fine.
    const disk=fakeCtx(baseFs,{mountinfo:mi(['/','ext4'],['/tmp',ram])});
    assert.equal(resolveV5Profile({},disk),C+'/ravenloft-living-chronicle');
    assert.equal(resolveV5Data({},C+'/ravenloft-living-chronicle',disk),C+'/ravenloft-living-chronicle/campaign');
  }
});
test('mountinfo parsing, longest-prefix lookup and fs type list',()=>{
  const mounts=parseMountinfo('36 35 98:0 /mnt1 /mnt/parent rw,noatime master:1 - ext3 /dev/root rw,errors=continue\n'+
    '37 36 0:5 / /mnt/parent/with\\040space rw opt1 opt2 - nfs srv:/x rw\n\ngarbage line\n'+'38 1 0:6 / /mnt/parent rw - cifs //s/x rw');
  assert.deepEqual(mounts.map(m=>[m.mountPoint,m.fstype]),[['/mnt/parent','ext3'],['/mnt/parent/with space','nfs'],['/mnt/parent','cifs']]);
  assert.equal(mountFor('/mnt/parent/with space/a',mounts)?.fstype,'cifs','the later cifs over-mount of /mnt/parent hides the earlier nfs submount');
  assert.equal(mountFor('/mnt/parent/a',mounts)?.fstype,'cifs','the later over-mount wins');
  assert.equal(mountFor('/mnt/parentx',mounts),null);
  // Shadowing: ext4 at /a/b, then cifs over-mounted at /a hides /a/b; a later deeper mount stays visible.
  const shadow=parseMountinfo(mi(['/','ext4'],['/a/b','ext4'],['/a','cifs'],['/a/c','ext4']));
  assert.equal(mountFor('/a/b/x',shadow)?.fstype,'cifs','the hidden earlier submount is ignored');
  assert.equal(mountFor('/a/c/x',shadow)?.fstype,'ext4','a submount made after the over-mount is visible');
  assert.equal(mountFor('/other',shadow)?.fstype,'ext4');
  for(const t of ['nfs','nfs4','cifs','smb3','9p','drvfs','virtiofs','fuse','fuse.sshfs','fuseblk','ntfs','ntfs3','vfat','exfat',
    'vboxsf','vmhgfs','fuse.vmhgfs-fuse','hfs','hfsplus','fuse.bindfs','fuse.mergerfs','fuse.unionfs','fuse.ciopfs',
    'fuse.gocryptfs','fuse.encfs','fuse.cryfs','fuse.rclone','fuse.portal'])assert.ok(refusedFsType(t),t);
  for(const t of ['ext4','btrfs','xfs','tmpfs','ramfs','overlay','zfs','ecryptfs','fusectl'])assert.equal(refusedFsType(t),false,t);
});
test('posix isolation refuses /mnt/<letter> under WSL only',()=>{
  assert.throws(()=>assertIsolatedPath('p','/mnt/d/v5',fakeCtx(baseFs,{wsl:true})),/WSL/);
  assert.throws(()=>assertIsolatedPath('p','/mnt/c',fakeCtx(baseFs,{wsl:true})),/WSL|shared/);
  assert.ok(assertIsolatedPath('p','/mnt/data/v5',fakeCtx(baseFs,{wsl:true})));
  assert.ok(assertIsolatedPath('p','/mnt/d/v5',fakeCtx(baseFs)));
  assert.equal(detectWsl({WSL_DISTRO_NAME:'Ubuntu'},()=>false),true);
  assert.equal(detectWsl({},p=>p==='/proc/sys/fs/binfmt_misc/WSLInterop'),true);
  assert.equal(detectWsl({},()=>false),false);
});
test('posix roots and broad parents come from the environment AND the real account home (faked HOME/XDG cannot hide Brave)',()=>{
  const ctx=contextFromEnv({HOME:'/tmp/fake-home',XDG_CONFIG_HOME:'/tmp/fake-cfg',HF_HOME:'/data/hf',APPDATA:'/mnt/c/Users/x/AppData/Roaming'},'posix',()=>'/home/real');
  const roots=posixProtectedRoots(ctx);
  for(const r of ['/tmp/fake-cfg/BraveSoftware','/home/real/.config/BraveSoftware','/home/real/.config/ravenloft-gm-desktop',
    '/tmp/fake-home/.cache/huggingface','/home/real/.local/share/keyrings','/data/hf','/home/real/snap/brave','/home/real/.var/app/com.brave.Browser'])
    assert.ok(roots.includes(r),'missing root '+r);
  assert.equal(roots.some(r=>r.startsWith('/mnt/c')),false,'APPDATA is ignored on posix');
  const broad=posixBroadParents(ctx);
  for(const b of ['/','/tmp','/tmp/fake-home','/tmp/fake-cfg','/home/real','/home/real/.config','/home/real/.local','/home/real/snap'])assert.ok(broad.includes(b),'missing broad '+b);
  const pure:IsolationContext={...ctx,realpath:()=>null,identity:()=>null,mountinfo:()=>null,lstatKind:()=>null,requireMountinfo:false};
  assert.throws(()=>assertIsolatedPath('p','/home/real/.config/BraveSoftware/Default',pure),/protected/);
  assert.throws(()=>assertIsolatedPath('p','/home/real/.config',pure),/shared/);
  assert.equal(resolveV5Profile({},pure),'/tmp/fake-cfg/ravenloft-living-chronicle');
  // Same home twice is not duplicated.
  assert.equal(contextFromEnv({HOME:'/home/real'},'posix',()=>'/home/real').homes?.length,1);
});
test('posix isolation fails closed when no absolute home folder is known (HOME unset, no passwd entry)',()=>{
  const noHome=()=>'';
  for(const env of [{},{HOME:''},{HOME:'relative/home'},{XDG_CONFIG_HOME:'/x/cfg',XDG_DATA_HOME:'/x/data',XDG_STATE_HOME:'/x/state',XDG_CACHE_HOME:'/x/cache'}]){
    const ctx:IsolationContext={...contextFromEnv(env,'posix',noHome),realpath:()=>null,identity:()=>null,mountinfo:()=>null,lstatKind:()=>null,requireMountinfo:false};
    for(const p of ['/home/u/.config/BraveSoftware/x','/tmp/qa-v5/profile'])
      assert.throws(()=>assertIsolatedPath('RAVENLOFT_V5_PROFILE',p,ctx),/no absolute home folder is known/,JSON.stringify(env)+' '+p);
  }
  const partial=fakeCtx(baseFs);
  assert.throws(()=>assertIsolatedPath('p','/tmp/qa-1',{...partial,homes:[{home:H,config:C,data:D,state:'',cache:K}]}),/no absolute home/);
  assert.ok(assertIsolatedPath('p','/tmp/qa-1',partial));
});
test('finalizeIsolatedDir: Windows returns the validated path unchanged, posix returns the re-validated realpath',()=>{
  assert.equal(finalizeIsolatedDir('p','D:\\qa\\profile',{...fake,realpath:p=>p.toLowerCase()==='d:\\qa\\profile'?'E:\\elsewhere':null}),'D:\\qa\\profile');
  const ctx=fakeCtx({...baseFs,'/srv/v5-real':{kind:'dir'},'/tmp/v5-link':{kind:'link',to:'/srv/v5-real'},'/tmp/bad-link':{kind:'link',to:C+'/BraveSoftware'}});
  assert.equal(finalizeIsolatedDir('p','/tmp/v5-link',ctx),'/srv/v5-real');
  assert.throws(()=>finalizeIsolatedDir('p','/tmp/not-created',ctx),/does not exist/);
  assert.throws(()=>finalizeIsolatedDir('p','/tmp/bad-link',ctx),/protected/);
});
test('main.ts hands the finalized (realpath on Linux) profile and data folders to setPath and the database',()=>{
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  const fin=main.indexOf("profile=finalizeOrRefuse('RAVENLOFT_V5_PROFILE',profile,isDefaultProfile(process.env))");
  assert.ok(fin>0&&fin<main.indexOf("app.setPath('userData',profile)"));
  const data=main.indexOf("const folder=finalizeOrRefuse('RAVENLOFT_V5_DATA',campaignFolder,isDefaultData(process.env))");
  assert.ok(data>0&&data<main.indexOf("new CaptureStore(path.join(folder,'ravenloft.sqlite'))"));
  // Linux re-check refusals go through the same ISOLATION_REFUSED/exit 78 handler; Windows path unchanged.
  const at=main.indexOf('function finalizeOrRefuse');
  const helper=main.slice(at,at+400);
  assert.match(helper,/process\.platform==='win32'\)return finalizeIsolatedDir\(label,dir,isolation\)/);
  assert.match(helper,/catch\(error\)\{return refuseIsolation\(error\);\}/);
  assert.match(main.slice(main.indexOf('function refuseIsolation')),/ISOLATION_REFUSED[\s\S]*app\.exit\(78\)[\s\S]*v5IsolationRefusal:true/);
});

// Linux-only: real symlinks, loops and /proc aliases in disposable mkdtemp folders (symlinks need no privilege there).
test('Linux real filesystem: symlinks, chains, parent links, loops, dangling links, /proc aliases and dot segments',{skip:process.platform!=='linux'},()=>{
  const base=realpathSync(mkdtempSync(path.join(tmpdir(),'ravenloft-v5-iso-linux-')));
  const cwd=process.cwd();
  try{
    const home=path.join(base,'home');
    const cfg=path.join(home,'.config');
    mkdirSync(path.join(cfg,'BraveSoftware','Brave-Browser'),{recursive:true});
    mkdirSync(path.join(cfg,'ravenloft-gm-desktop'),{recursive:true});
    const ctx=contextFromEnv({HOME:home},'posix',()=>home);
    symlinkSync(path.join(cfg,'BraveSoftware'),path.join(base,'link'));
    symlinkSync(path.join(base,'link'),path.join(base,'chain'));
    symlinkSync('home/.config/ravenloft-gm-desktop',path.join(base,'rel'));
    symlinkSync(cfg,path.join(base,'parent'));
    symlinkSync(path.join(base,'loop-b'),path.join(base,'loop-a'));
    symlinkSync(path.join(base,'loop-a'),path.join(base,'loop-b'));
    symlinkSync(path.join(base,'nowhere'),path.join(base,'dangling'));
    process.chdir(path.join(cfg,'ravenloft-gm-desktop'));
    for(const bad of [
      path.join(base,'link'),path.join(base,'link')+'/',path.join(base,'link')+'//Brave-Browser',path.join(base,'chain','x'),
      path.join(base,'rel','campaign'),path.join(base,'parent'),path.join(base,'parent','ravenloft-gm-desktop'),
      path.join(base,'loop-a','x'),path.join(base,'dangling'),path.join(base,'dangling','x'),
      '/proc/self/cwd','/proc/self/cwd/x','/proc/self/root'+cfg,'/','/./','//',base+'/x/../link',cfg,home
    ])assert.throws(()=>assertIsolatedPath('p',bad,ctx),IsolationError,'should refuse '+bad);
    process.chdir(cwd);
    mkdirSync(path.join(base,'qa','Profile'),{recursive:true});
    assert.ok(assertIsolatedPath('p',path.join(base,'qa','Profile'),ctx));
    assert.ok(assertIsolatedPath('p',path.join(base,'qa','profile','new'),ctx),'ext4/tmpfs are case-sensitive: a different folder');
    assert.ok(assertIsolatedPath('p',path.join(cfg,'ravenloft-living-chronicle'),ctx));
    symlinkSync(path.join(base,'qa','Profile'),path.join(base,'qa-link'));
    assert.equal(finalizeIsolatedDir('p',path.join(base,'qa-link'),ctx),path.join(base,'qa','Profile'));
  }finally{process.chdir(cwd);rmSync(base,{recursive:true,force:true});}
});
