// .deb gate (Linux port task 5). Run on the Linux build host / CI after `npm run package:linux`:
//   node scripts/check-deb.mjs "release/<name>.deb"
// It only READS the package (dpkg-deb -c / -e / -x into a throwaway os.tmpdir() folder): it never installs
// or runs it. Refuses when any entry is group- or world-writable (a build from a drvfs/0777 checkout would
// let any local user change app.asar or the bot and steal the token), is not root-owned, carries a
// SUID/SGID bit (only chrome-sandbox may, the post-install script decides its mode), when chrome-sandbox or
// the post-install user-namespace / SUID fallback is missing, when the .desktop entry disables the sandbox,
// when app.asar carries node_modules (critic X1) or when credentials / databases / Windows binaries ship.
// The pure checks below are unit-tested on Windows with synthetic listings (tests/v5-linux-packaging.test.ts).
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const LINE=/^([-dlhcbps])([-rwxsStT]{9})\s+([^/\s]+)\/(\S+)\s+(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}(?::\d{2})?)\s+(.+)$/;

/** Entries of a `dpkg-deb -c` (tar -tv) listing. Unparsable lines are returned in `unparsed`. */
export function parseDebListing(text){
  const entries=[],unparsed=[];
  for(const raw of String(text).split(/\r?\n/)){
    const line=raw.trimEnd();
    if(!line)continue;
    const m=LINE.exec(line);
    if(!m){unparsed.push(line);continue;}
    let name=m[8],target=null;
    if(m[1]==='l'||m[1]==='h'){const at=name.indexOf(m[1]==='l'?' -> ':' link to ');if(at>=0){target=name.slice(at+(m[1]==='l'?4:9));name=name.slice(0,at);}}
    entries.push({type:m[1],perms:m[2],owner:m[3],group:m[4],size:Number(m[5]),path:normalizeEntry(name),target});
  }
  return {entries,unparsed};
}

const normalizeEntry=p=>'/'+p.replace(/^\.?\/+/,'').replace(/\/+$/,'');
const isRoot=v=>v==='root'||v==='0';

/** The paths the package must contain, from package.json's build config. */
export function expectedLayout(pkg){
  const product=pkg.build.productName,exe=pkg.build.linux.executableName;
  const desktop=String(pkg.desktopName).replace(/\.desktop$/,'');
  const opt='/opt/'+product;
  return {
    product,exe,desktop,opt,
    executable:opt+'/'+exe,
    sandbox:opt+'/chrome-sandbox',
    asar:opt+'/resources/app.asar',
    bot:opt+'/resources/voice/discord-bard.cjs',
    voiceSetup:opt+'/resources/voice/setup-linux.sh',
    voiceRequirements:opt+'/resources/voice/requirements.txt',
    desktopFile:'/usr/share/applications/'+desktop+'.desktop',
    icon:'/usr/share/icons/hicolor/256x256/apps/'+exe+'.png'
  };
}

// Never in the package: credentials, databases, voice clips, Windows binaries, other-platform DAVE builds.
const FORBIDDEN=[
  [/\/\.env(\.|$)/i,'a .env file (bot token)'],
  [/\.(sqlite|sqlite-wal|sqlite-shm|db)$/i,'a database file'],
  [/^(?!.*\/resources\/voice\/vendor\/).*\.(wav|raw|ogg|opus)$/i,'an audio file (player audio)'],
  [/\.(exe|dll|ico)$/i,'a Windows binary or icon'],
  [/davey-(win32|darwin|linux-arm|linux-x64-musl|android|freebsd)/i,'an other-platform DAVE package'],
  [/\/app\.asar\.unpacked\/node_modules(\/|$)/,'unpacked node_modules (runtime deps must not ship in the app, critic X1)']
];

/** Problems with the data archive listing (empty = clean). */
export function checkDebEntries(listing,layout){
  const problems=[];
  for(const line of listing.unparsed)problems.push('Unrecognised listing line: '+line);
  const byPath=new Map(listing.entries.map(e=>[e.path,e]));
  for(const e of listing.entries){
    if(e.type!=='l'){
      if(e.perms[4]==='w')problems.push('Group-writable: '+e.path+' ('+e.type+e.perms+')');
      if(e.perms[7]==='w')problems.push('World-writable: '+e.path+' ('+e.type+e.perms+')');
    }
    if(e.path===layout.opt||e.path.startsWith(layout.opt+'/')){
      if(e.type==='-'&&e.perms[6]!=='r')problems.push('Not readable by the desktop user: '+e.path+' ('+e.perms+')');
      if(e.type==='d'&&e.perms[8]!=='x')problems.push('Not traversable by the desktop user: '+e.path+' ('+e.perms+')');
    }
    if(!isRoot(e.owner)||!isRoot(e.group))problems.push('Not owned by root:root: '+e.path+' ('+e.owner+'/'+e.group+')');
    const special=/[sS]/.test(e.perms[2])||/[sS]/.test(e.perms[5]);
    if(special&&e.path!==layout.sandbox)problems.push('SUID/SGID bit on '+e.path+' ('+e.perms+')');
    for(const [pattern,what] of FORBIDDEN)if(pattern.test(e.path))problems.push('Ships '+what+': '+e.path);
    if(e.type==='l'&&e.path.startsWith(layout.opt+'/')&&e.target&&path.posix.isAbsolute(e.target)&&!e.target.startsWith(layout.opt+'/'))problems.push('Symlink leaves the install folder: '+e.path+' -> '+e.target);
  }
  for(const [what,p] of [['executable',layout.executable],['chrome-sandbox',layout.sandbox],['app.asar',layout.asar],['the Bard',layout.bot],['the Whisper setup script',layout.voiceSetup],['the Whisper requirements',layout.voiceRequirements],['.desktop entry',layout.desktopFile],['256 px icon',layout.icon]]){
    const e=byPath.get(p);
    if(!e)problems.push('Missing '+what+': '+p);
    else if(e.type!=='-')problems.push(what+' is not a regular file: '+p);
  }
  const exe=byPath.get(layout.executable);
  if(exe&&exe.perms[2]!=='x')problems.push('Executable is not executable: '+exe.perms);
  // Testers run the installed setup script directly: exactly 0755 (root-owned, executable, writable by root only).
  const setup=byPath.get(layout.voiceSetup);
  if(setup&&setup.type==='-'&&setup.perms!=='rwxr-xr-x')problems.push('Whisper setup script must be mode 0755 (rwxr-xr-x): '+setup.perms);
  return problems;
}

/** Problems with the post-install script's chrome-sandbox handling (empty = clean). */
export function checkPostinst(text,layout){
  const problems=[],s=String(text||'');
  if(!s.trim())return ['No postinst script: chrome-sandbox would never get its SUID fallback'];
  const sandbox=layout.sandbox.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  if(!/unshare\s+--user/.test(s))problems.push('postinst does not test user namespaces before choosing the sandbox mode');
  if(!new RegExp("chmod\\s+4755\\s+['\"]?"+sandbox).test(s))problems.push('postinst has no SUID chrome-sandbox fallback for '+layout.sandbox);
  if(!new RegExp("chmod\\s+0755\\s+['\"]?"+sandbox).test(s))problems.push('postinst does not reset chrome-sandbox to 0755 when user namespaces work');
  if(/--no-sandbox/.test(s))problems.push('postinst mentions --no-sandbox');
  return problems;
}

/** Problems with the installed .desktop entry (empty = clean). */
export function checkDesktopEntry(text,layout){
  const problems=[],fields=new Map();
  for(const line of String(text||'').split(/\r?\n/)){const at=line.indexOf('=');if(at>0&&!fields.has(line.slice(0,at)))fields.set(line.slice(0,at),line.slice(at+1));}
  const exec=fields.get('Exec')||'';
  if(!exec)problems.push('.desktop entry has no Exec line');
  if(/--no-sandbox|--disable-gpu-sandbox|--disable-seccomp/.test(exec))problems.push('.desktop Exec disables the sandbox: '+exec);
  if(!exec.includes(layout.executable))problems.push('.desktop Exec does not start '+layout.executable+': '+exec);
  if(fields.get('Icon')!==layout.exe)problems.push('.desktop Icon is '+fields.get('Icon')+', expected '+layout.exe);
  if(fields.get('StartupWMClass')!==layout.desktop)problems.push('.desktop StartupWMClass is '+fields.get('StartupWMClass')+', expected '+layout.desktop+' (desktopName)');
  if(fields.get('Name')!==layout.product)problems.push('.desktop Name is '+fields.get('Name')+', expected '+layout.product);
  return problems;
}

/** Problems with the control file (empty = clean). */
export function checkControl(text){
  const problems=[],s=String(text||'');
  const field=name=>{const m=new RegExp('^'+name+':\\s*(.*)$','mi').exec(s);return m?m[1].trim():'';};
  const maintainer=field('Maintainer');
  if(!maintainer)problems.push('control has no Maintainer');
  else if(/@/.test(maintainer)&&!/@[^>\s]+\.invalid>?$/i.test(maintainer))problems.push('Maintainer carries a real e-mail address: '+maintainer);
  if(field('Architecture')!=='amd64')problems.push('Architecture is '+field('Architecture')+', expected amd64');
  if(!/\blibsecret-1-0\b/.test(field('Depends')))problems.push('Depends lacks libsecret-1-0 (keyring for the saved bot token / cookie encryption)');
  const depends=field('Depends');
  if(!/\blibgbm1\b/.test(depends))problems.push('Depends lacks libgbm1 (Chromium graphics runtime)');
  if(!/\blibasound2t64\s*\|\s*libasound2\b/.test(depends))
    problems.push('Depends lacks libasound2t64 | libasound2 (Chromium audio runtime)');
  return problems;
}

/** Problems with the files inside app.asar (empty = clean). */
export function checkAsarFiles(files){
  const problems=[];
  for(const f of files){
    const p='/'+String(f).replace(/\\/g,'/').replace(/^\/+/,'');
    if(/^\/node_modules(\/|$)/.test(p)){problems.push('app.asar ships node_modules (runtime deps must be devDependencies, critic X1): '+p);break;}
  }
  for(const required of ['/package.json','/dist/desktop/bootstrap.mjs','/dist/desktop/main.mjs','/dist/ui/index.html'])
    if(!files.some(f=>'/'+String(f).replace(/\\/g,'/').replace(/^\/+/,'')===required))problems.push('app.asar lacks '+required);
  return problems;
}

function run(cmd,args){return execFileSync(cmd,args,{encoding:'utf8',maxBuffer:256*1024*1024});}

export function checkDebFile(debPath,root){
  if(process.platform!=='linux')throw Error('check-deb runs on the Linux build host only (needs dpkg-deb)');
  const pkg=JSON.parse(readFileSync(path.join(root,'package.json'),'utf8'));
  const layout=expectedLayout(pkg);
  const work=mkdtempSync(path.join(tmpdir(),'ravenloft-deb-check-'));
  try{
    const problems=checkDebEntries(parseDebListing(run('dpkg-deb',['-c',debPath])),layout);
    const control=path.join(work,'control'),data=path.join(work,'data');
    run('dpkg-deb',['-e',debPath,control]);
    problems.push(...checkControl(readFileSync(path.join(control,'control'),'utf8')));
    problems.push(...checkPostinst(existsSync(path.join(control,'postinst'))?readFileSync(path.join(control,'postinst'),'utf8'):'',layout));
    run('dpkg-deb',['-x',debPath,data]);
    const desktopFile=path.join(data,layout.desktopFile);
    problems.push(...(existsSync(desktopFile)?checkDesktopEntry(readFileSync(desktopFile,'utf8'),layout):[]));
    for(const [name,marker] of [['Gloam-Chronicle-MIT.txt','MIT License'],['Cinzel-OFL.txt','SIL OPEN FONT LICENSE']]){
      const file=path.join(data,layout.opt,'resources','licenses',name);
      if(!existsSync(file)||!readFileSync(file,'utf8').includes(marker))
        problems.push('Missing or invalid bundled license: '+name);
    }
    const asarFile=path.join(data,layout.asar);
    if(existsSync(asarFile)){
      const asar=createRequire(path.join(root,'package.json'))('@electron/asar');
      problems.push(...checkAsarFiles(asar.listPackage(asarFile,{isPack:false})));
    }
    return problems;
  }finally{rmSync(work,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const debPath=process.argv[2];
  if(!debPath){console.error('Usage: node scripts/check-deb.mjs <package.deb>');process.exit(2);}
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  const problems=checkDebFile(path.resolve(debPath),root);
  if(problems.length){console.error('The .deb FAILED its checks:\n- '+problems.join('\n- '));process.exit(1);}
  console.log('The .deb passed: root-owned, no group/world-writable entries, chrome-sandbox handled by postinst, sandbox kept in the .desktop entry, no node_modules in app.asar.');
}
