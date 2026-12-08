// Linux port task 5: .deb packaging. Static checks of the packaging config (the installer is never built
// or run here), the PNG icon set rendered from the CC0 crest, the Linux-only package script, and the
// pure .deb gate used on the Linux CI (scripts/check-deb.mjs) driven with synthetic dpkg-deb listings.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync,readdirSync} from 'node:fs';
import path from 'node:path';
// @ts-ignore plain ESM helper without type declarations
import {renderSvg,parseSvg,parsePath,encodePng,decodeSimplePng,pngInfo,isPng,linuxIconSet,LINUX_ICON_SIZES,ICON_SOURCE,ICON_DIR} from '../scripts/linux-icons.mjs';
// @ts-ignore plain ESM helper without type declarations
import {parseDebListing,expectedLayout,checkDebEntries,checkPostinst,checkDesktopEntry,checkControl,checkAsarFiles} from '../scripts/check-deb.mjs';
// @ts-ignore plain ESM helper without type declarations
import {assertLinuxBuildHost,linuxBuilderArgs,markVoiceExecutables,EXECUTABLE_VOICE_FILES} from '../scripts/package-linux.mjs';

const root=path.resolve(import.meta.dirname,'..');
const read=(rel:string)=>readFileSync(path.join(root,rel));
const pkg=JSON.parse(read('package.json').toString('utf8'));

// ---------- Windows packaging is unchanged ----------
test('Windows build configuration stays isolated and uses the new branding',()=>{
  const b=pkg.build;
  assert.deepEqual(b.win,{target:'nsis',signExecutable:false});
  assert.deepEqual(b.nsis,{oneClick:false,shortcutName:'Gloam Chronicle',createDesktopShortcut:false,allowToChangeInstallationDirectory:true,runAfterFinish:false});
  assert.equal(pkg.scripts.package,'npm run build && node scripts/stage-voice-runtime.mjs && electron-builder --win nsis --x64 --publish never');
  assert.equal(b.appId,'community.gloamchronicle.app');
  assert.equal(b.productName,'Gloam Chronicle');
  assert.equal(b.directories.output,'release');
  assert.deepEqual(b.files,['dist/desktop/**/*','dist/ui/**/*','package.json']);
  // NSIS copies a top-level homepage into the Windows uninstall entry (URLInfoAbout etc.), so none is set;
  // the .deb takes its project URL from the GitHub repository field.
  assert.equal(pkg.homepage,undefined);
  assert.equal(b.extraMetadata,undefined);
  assert.match(pkg.repository.url,/^https:\/\/github\.com\/[^/]+\/[^/]+\.git$/,'fpm derives the .deb homepage from a GitHub repository');
  assert.equal(pkg.author,'Gloam Chronicle contributors','author stays without an e-mail address');
  // No platform-wide target or icon that would leak into the Windows build.
  assert.equal(b.icon,undefined);
  assert.equal(b.target,undefined);
});

test('Window icon: Windows keeps Electron\'s default; other platforms use the PNG rendered from the crest',()=>{
  const main=read('src/desktop/main.ts').toString('utf8');
  assert.match(main,/\.\.\.\(process\.platform==='win32'\?\{\}:\{icon:path\.join\(here,'\.\.\/ui\/ravenloft\.png'\)\}\)/);
  const build=read('scripts/build.mjs').toString('utf8');
  assert.doesNotMatch(build,/\.ico'/,'no Windows .ico is shipped (public Windows icon config is unchanged)');
  assert.match(build,/copyFile\('branding\/linux-icons\/256x256\.png','dist\/ui\/ravenloft\.png'\)/);
});

// ---------- Linux .deb config ----------
test('Linux build: .deb only (x64), lowercase executable, desktop identity, generic maintainer, PNG icons',()=>{
  const l=pkg.build.linux;
  assert.deepEqual(l.target,[{target:'deb',arch:['x64']}],'deb only: no AppImage/snap/flatpak (sandbox stays on)');
  assert.match(l.executableName,/^[a-z0-9][a-z0-9-]*$/,'executable name is lowercase without spaces');
  assert.equal(l.executableName,'gloam-chronicle');
  assert.equal(pkg.desktopName,l.executableName+'.desktop','desktopName (Electron app_id / WM_CLASS) matches the .desktop file');
  assert.equal(l.syncDesktopName,true);
  assert.equal(l.category,'Game');
  assert.ok(l.synopsis&&l.synopsis.length<=80);
  assert.ok(l.description&&l.description.length>20);
  assert.equal(l.icon,ICON_DIR);
  assert.deepEqual(l.extraResources,[
    {from:'LICENSE',to:'licenses/Gloam-Chronicle-MIT.txt'},
    {from:'dist/ui/cinzel-OFL.txt',to:'licenses/Cinzel-OFL.txt'}
  ]);
  assert.match(l.maintainer,/^[^<>@]+ <[^@<>\s]+@gloam-chronicle\.invalid>$/,'maintainer is generic (reserved .invalid domain, no personal e-mail)');
  assert.doesNotMatch(l.synopsis+' '+l.description,/private|preview|campaign companion for/i,'generic package text only');
  assert.equal(l.executableArgs,undefined,'no extra launch flags (never --no-sandbox)');
  assert.equal(JSON.stringify(pkg).includes('no-sandbox'),false);
  assert.equal(pkg.build.appImage,undefined);
  assert.equal(pkg.build.snap,undefined);
  const d=pkg.build.deb;
  for(const dep of ['libgtk-3-0','libnotify4','libnss3','libxss1','libxtst6','xdg-utils','libatspi2.0-0','libuuid1','libsecret-1-0','libgbm1','libasound2t64 | libasound2'])
    assert.ok(pkg.build.deb.depends.includes(dep),'Explicit Debian runtime dependencies must include '+dep);
  assert.equal(d.afterInstall,undefined,'the stock postinst (userns test, SUID chrome-sandbox fallback, AppArmor) stays');
  assert.equal(d.packageCategory,'games');
  assert.deepEqual(d.recommends,['python3','python3-venv','gnome-keyring | kwalletmanager']);
  // The afterPack hook (task 3) flips cookie encryption for Linux builds only.
  assert.equal(pkg.build.afterPack,'scripts/after-pack-fuses.cjs');
});

test('Runtime dependencies are devDependencies so app.asar carries no node_modules (critic X1)',()=>{
  assert.equal(pkg.dependencies,undefined);
  for(const name of ['@discordjs/voice','discord.js','dotenv','opusscript','prism-media','react','react-dom'])
    assert.ok(pkg.devDependencies[name],name+' stays installed for the build and tests');
  const lock=JSON.parse(read('package-lock.json').toString('utf8'));
  assert.equal(lock.packages[''].dependencies,undefined,'package-lock.json agrees');
  // The main process, preload and UI are bundled; only electron is external.
  const build=read('scripts/build.mjs').toString('utf8');
  for(const m of build.matchAll(/external:\[([^\]]*)\]/g))
    assert.ok(m[1].split(',').every(x=>/^'(electron|\.\/main\.mjs)'$/.test(x.trim())),'unexpected external: '+m[1]);
  // The bot ships through extraResources (voice/vendor), not node_modules.
  assert.ok(JSON.stringify(pkg.build.extraResources).includes('vendor/**/*'));
});

test('package:linux refuses off Linux x64 and builds a deb without publishing or injecting metadata',()=>{
  assert.equal(pkg.scripts['package:linux'],'node scripts/package-linux.mjs');
  assert.equal(pkg.scripts['deb:check'],'node scripts/check-deb.mjs');
  assert.throws(()=>assertLinuxBuildHost('win32','x64'),/Linux x64 host only.*win32/);
  assert.throws(()=>assertLinuxBuildHost('darwin','arm64'),/Linux/);
  assert.throws(()=>assertLinuxBuildHost('linux','arm64'),/x64 only/);
  assert.doesNotThrow(()=>assertLinuxBuildHost('linux','x64'));
  const args=linuxBuilderArgs();
  assert.deepEqual(args,['--linux','deb','--x64','--publish','never']);
  assert.ok(!args.some((a:string)=>/win|nsis|AppImage|always|onTag|extraMetadata/.test(a)));
  const src=read('scripts/package-linux.mjs').toString('utf8');
  assert.match(src,/assertLinuxBuildHost\(\)/);
  assert.ok(src.indexOf('assertLinuxBuildHost();')<src.indexOf('stage-voice-runtime'),'host check runs before voice staging');
});

// ---------- icon set ----------
test('PNG icon set is rendered from the public CC0 crest only and matches the decoded pixels of the committed files',()=>{
  assert.equal(ICON_SOURCE,'branding/gloam-crest.svg','the only art source is the CC0 crest');
  const svg=read(ICON_SOURCE).toString('utf8');
  assert.match(svg,/CC0/);
  const committed=readdirSync(path.join(root,ICON_DIR)).sort();
  assert.deepEqual(committed,LINUX_ICON_SIZES.map((s:number)=>s+'x'+s+'.png').sort(),'no other (stale or foreign) files in the icon folder');
  assert.deepEqual(LINUX_ICON_SIZES,[16,24,32,48,64,96,128,256,512]);
  for(const icon of linuxIconSet(svg)){
    const file=read(path.join(ICON_DIR,icon.file));
    assert.ok(isPng(file),icon.file);
    const info=pngInfo(file);
    assert.equal(info.width,icon.size);assert.equal(info.height,icon.size);
    // Compatible zlib implementations need not emit identical compressed bytes.
    assert.ok(decodeSimplePng(file).rgba.equals(decodeSimplePng(icon.png).rgba),
      icon.file+' pixels must match the crest render (regenerate after editing the crest)');
  }
  assert.ok(existsSync(path.join(root,ICON_DIR,'256x256.png')));
});

test('icon renderer: corners stay transparent, the shield is opaque, the gradient runs top to bottom; PNG round-trips',()=>{
  const svg=read(ICON_SOURCE).toString('utf8');
  const size=64,rgba=renderSvg(svg,size);
  const px=(x:number,y:number)=>[...rgba.subarray((y*size+x)*4,(y*size+x)*4+4)];
  assert.equal(px(0,0)[3],0,'top-left corner is transparent');
  assert.equal(px(size-1,size-1)[3],0,'bottom-right corner is transparent');
  assert.equal(px(14,40)[3],255,'shield body is opaque');
  // The castle (url(#g), vertical gradient) is lighter at its top than at its bottom.
  const top=px(32,20),bottom=px(26,45);
  assert.ok(top[0]>bottom[0]&&top[3]>0&&bottom[3]>0,'gradient goes light (top) to dark (bottom)');
  const png=encodePng(size,size,rgba);
  assert.deepEqual(pngInfo(png),{width:size,height:size,bitDepth:8,colorType:6});
  assert.ok(Buffer.compare(decodeSimplePng(png).rgba,rgba)===0);
  assert.equal(parsePath('M0 0 L10 0 L10 10 Z').length,1);
  assert.deepEqual(parsePath('M0 0 h10 v10 H0 z')[0],[[0,0],[10,0],[10,10],[0,10]]);
  assert.throws(()=>parsePath('M0 0 A5 5 0 0 1 10 10'),/Unsupported path command/);
  assert.throws(()=>parseSvg('<svg viewBox="0 0 10 10"><image href="x.png"/></svg>'),/Unsupported SVG element/);
  assert.throws(()=>parseSvg('<svg viewBox="0 0 10 20"></svg>'),/square viewBox/);
  assert.throws(()=>parseSvg('not svg'),/Not an SVG/);
});

// ---------- .deb gate (pure; the CI runs it on the real package) ----------
const layout=expectedLayout(pkg);
const opt='./opt/Gloam Chronicle';
function listing(extra:string[]=[],replace:Record<string,string>={}){
  const lines=[
    'drwxr-xr-x root/root         0 2026-11-25 10:00 ./',
    'drwxr-xr-x root/root         0 2026-11-25 10:00 '+opt+'/',
    '-rwxr-xr-x root/root 190000000 2026-11-25 10:00 '+opt+'/gloam-chronicle',
    '-rwxr-xr-x root/root     14000 2026-11-25 10:00 '+opt+'/chrome-sandbox',
    '-rw-r--r-- root/root    800000 2026-11-25 10:00 '+opt+'/resources/app.asar',
    '-rw-r--r-- root/root     30000 2026-11-25 10:00 '+opt+'/resources/voice/discord-bard.cjs',
    '-rwxr-xr-x root/root      6000 2026-11-25 10:00 '+opt+'/resources/voice/setup-linux.sh',
    '-rw-r--r-- root/root       100 2026-11-25 10:00 '+opt+'/resources/voice/requirements.txt',
    '-rw-r--r-- root/root      9000 2026-11-25 10:00 '+opt+'/resources/voice/vendor/@snazzah/davey-linux-x64-gnu/davey.linux-x64-gnu.node',
    '-rw-r--r-- root/root       300 2026-11-25 10:00 ./usr/share/applications/gloam-chronicle.desktop',
    '-rw-r--r-- root/root      7503 2026-11-25 10:00 ./usr/share/icons/hicolor/256x256/apps/gloam-chronicle.png',
    'lrwxrwxrwx root/root         0 2026-11-25 10:00 '+opt+'/libfoo.so -> libfoo.so.1',
    ...extra
  ];
  return lines.map(l=>{for(const [k,v] of Object.entries(replace))if(l.endsWith(k))return v;return l;}).join('\n');
}

test('deb gate: expected layout comes from package.json',()=>{
  assert.equal(layout.executable,'/opt/Gloam Chronicle/gloam-chronicle');
  assert.equal(layout.sandbox,'/opt/Gloam Chronicle/chrome-sandbox');
  assert.equal(layout.desktopFile,'/usr/share/applications/gloam-chronicle.desktop');
  assert.equal(layout.icon,'/usr/share/icons/hicolor/256x256/apps/gloam-chronicle.png');
  assert.equal(layout.desktop,'gloam-chronicle');
  assert.equal(layout.voiceSetup,'/opt/Gloam Chronicle/resources/voice/setup-linux.sh');
  assert.equal(layout.voiceRequirements,'/opt/Gloam Chronicle/resources/voice/requirements.txt');
});

test('deb gate: a clean listing passes; symlinks may be lrwxrwxrwx; numeric root owner accepted',()=>{
  const parsed=parseDebListing(listing(['-rw-r--r-- 0/0 10 2026-11-25 10:00 '+opt+'/LICENSE']));
  assert.equal(parsed.unparsed.length,0);
  assert.ok(parsed.entries.some((e:any)=>e.path==='/opt/Gloam Chronicle/libfoo.so'&&e.target==='libfoo.so.1'));
  assert.deepEqual(checkDebEntries(parsed,layout),[]);
});

test('deb gate: group/world-writable, non-root, SUID and forbidden files are refused',()=>{
  const bad=parseDebListing(listing([
    '-rw-rw-r-- root/root 10 2026-11-25 10:00 '+opt+'/resources/voice/safety.cjs',
    'drwxrwxrwx root/root 0 2026-11-25 10:00 '+opt+'/resources/voice/',
    '-rw-r--r-- builder/builder 10 2026-11-25 10:00 '+opt+'/resources/x.pak',
    '-rwsr-xr-x root/root 10 2026-11-25 10:00 '+opt+'/helper',
    '-rw-r--r-- root/root 10 2026-11-25 10:00 '+opt+'/resources/voice/.env',
    '-rw-r--r-- root/root 10 2026-11-25 10:00 '+opt+'/resources/campaign.sqlite',
    '-rw-r--r-- root/root 10 2026-11-25 10:00 '+opt+'/resources/session-1.wav',
    '-rw-r--r-- root/root 10 2026-11-25 10:00 '+opt+'/resources/voice/vendor/@snazzah/davey-win32-x64-msvc/davey.win32-x64-msvc.node',
    '-rw-r--r-- root/root 10 2026-11-25 10:00 '+opt+'/resources/app.asar.unpacked/node_modules/@snazzah/x.node',
    'lrwxrwxrwx root/root 0 2026-11-25 10:00 '+opt+'/escape -> /home/someone/.config'
  ]));
  const problems=checkDebEntries(bad,layout).join('\n');
  for(const expected of [/Group-writable: .*safety\.cjs/,/World-writable: .*\/resources\/voice/,/Not owned by root:root: .*x\.pak/,/SUID\/SGID bit on .*helper/,
    /\.env file/,/database file/,/audio file/,/other-platform DAVE/,/unpacked node_modules/,/Symlink leaves the install folder/])
    assert.match(problems,expected);
  // chrome-sandbox may carry SUID in the archive (the postinst sets its final mode) but never be writable.
  assert.deepEqual(checkDebEntries(parseDebListing(listing([],{'/chrome-sandbox':'-rwsr-xr-x root/root 14000 2026-11-25 10:00 '+opt+'/chrome-sandbox'})),layout),[]);
  assert.match(checkDebEntries(parseDebListing(listing([],{'/chrome-sandbox':'-rwxrwxrwx root/root 14000 2026-11-25 10:00 '+opt+'/chrome-sandbox'})),layout).join('\n'),/World-writable: .*chrome-sandbox/);
});

test('deb gate: detects a root-only app archive and directory from a private build umask',()=>{
  const unreadable=parseDebListing(listing(['drwx------ root/root 0 2026-11-25 10:00 '+opt+'/resources/'],{
    '/app.asar':'-rw------- root/root 64000 2026-11-25 10:00 '+opt+'/resources/app.asar'
  }));
  const issues=checkDebEntries(unreadable,layout).join('\n');
  assert.match(issues,/Not readable by the desktop user: .*app\.asar/);
  assert.match(issues,/Not traversable by the desktop user: .*resources/);
});

test('deb gate: missing chrome-sandbox, executable or desktop entry and unparsable lines are refused',()=>{
  const text=listing().split('\n').filter(l=>!l.endsWith('/chrome-sandbox')&&!l.endsWith('.desktop')).join('\n')+'\ngarbage line';
  const problems=checkDebEntries(parseDebListing(text),layout).join('\n');
  assert.match(problems,/Missing chrome-sandbox/);
  assert.match(problems,/Missing \.desktop entry/);
  assert.match(problems,/Unrecognised listing line: garbage line/);
  const noexec=checkDebEntries(parseDebListing(listing([],{'/gloam-chronicle':'-rw-r--r-- root/root 1 2026-11-25 10:00 '+opt+'/gloam-chronicle'})),layout);
  assert.match(noexec.join('\n'),/not executable/);
});

test('deb gate: electron-builder\'s stock postinst passes; a postinst without the SUID fallback fails',()=>{
  const tpl=readFileSync(path.join(root,'node_modules/app-builder-lib/templates/linux/after-install.tpl'),'utf8')
    .replaceAll('${sanitizedProductName}','Gloam Chronicle').replaceAll('${executable}','gloam-chronicle');
  assert.deepEqual(checkPostinst(tpl,layout),[]);
  assert.match(checkPostinst('',layout).join(),/No postinst/);
  assert.match(checkPostinst(tpl.replace(/chmod 4755[^\n]*/,'true'),layout).join(),/SUID chrome-sandbox fallback/);
  assert.match(checkPostinst(tpl.replace(/unshare --user/,'true'),layout).join(),/user namespaces/);
});

test('deb gate: .desktop entry keeps the sandbox and matches desktopName; control has a generic maintainer',()=>{
  const good=['[Desktop Entry]','Name=Gloam Chronicle','Exec="/opt/Gloam Chronicle/gloam-chronicle" %U','Terminal=false','Type=Application','Icon=gloam-chronicle','StartupWMClass=gloam-chronicle','Categories=Game;'].join('\n');
  assert.deepEqual(checkDesktopEntry(good,layout),[]);
  assert.match(checkDesktopEntry(good.replace('%U','--no-sandbox %U'),layout).join(),/disables the sandbox/);
  assert.match(checkDesktopEntry(good.replace('StartupWMClass=gloam-chronicle','StartupWMClass=Gloam Chronicle'),layout).join(),/StartupWMClass/);
  const control=['Package: gloam-chronicle','Version: 0.1.0~alpha.3','Architecture: amd64','Maintainer: Gloam Chronicle contributors <noreply@gloam-chronicle.invalid>','Depends: libgtk-3-0, libnotify4, libnss3, libxss1, libxtst6, xdg-utils, libatspi2.0-0, libuuid1, libsecret-1-0, libgbm1, libasound2t64 | libasound2'].join('\n');
  assert.deepEqual(checkControl(control),[]);
  assert.match(checkControl(control.replace('noreply@gloam-chronicle.invalid','someone@gmail.com')).join(),/real e-mail/);
  assert.match(checkControl(control.replace(', libsecret-1-0','')).join(),/libsecret-1-0/);
  assert.match(checkControl(control.replace('amd64','arm64')).join(),/amd64/);
  assert.match(checkControl(control.replace(', libgbm1','')).join(),/libgbm1/);
  assert.match(checkControl(control.replace('libasound2t64 | libasound2','libasound2')).join(),/libasound2t64/);
});

test('deb gate: app.asar must hold the bundled app and no node_modules',()=>{
  const ok=['/package.json','/dist','/dist/desktop/bootstrap.mjs','/dist/desktop/main.mjs','/dist/desktop/preload.cjs','/dist/ui/index.html','/dist/ui/ravenloft.png'];
  assert.deepEqual(checkAsarFiles(ok),[]);
  assert.match(checkAsarFiles([...ok,'/node_modules/discord.js/package.json']).join(),/node_modules/);
  assert.match(checkAsarFiles(['\\package.json']).join(),/lacks \/dist\/desktop\/main\.mjs/);
});

test('deb gate: the Whisper setup script ships root-owned 0755 next to requirements.txt',()=>{
  const setupLine=(perms:string,owner='root/root')=>perms+' '+owner+' 6000 2026-11-25 10:00 '+opt+'/resources/voice/setup-linux.sh';
  const check=(line:string)=>checkDebEntries(parseDebListing(listing([],{'/setup-linux.sh':line})),layout).join('\n');
  assert.equal(check(setupLine('-rwxr-xr-x')),'');
  assert.match(check(setupLine('-rw-r--r--')),/Whisper setup script must be mode 0755/,'a 0644 script (Windows checkout) is refused');
  assert.match(check(setupLine('-rwx------')),/mode 0755/);
  assert.match(check(setupLine('-rwxrwxr-x')),/Group-writable: .*setup-linux\.sh/);
  assert.match(check(setupLine('-rwxr-xrwx')),/World-writable: .*setup-linux\.sh/);
  assert.match(check(setupLine('-rwxr-xr-x','builder/builder')),/Not owned by root:root: .*setup-linux\.sh/);
  assert.match(check(setupLine('-rwsr-xr-x')),/SUID\/SGID bit on .*setup-linux\.sh/);
  const without=(suffix:string)=>listing().split('\n').filter(l=>!l.endsWith(suffix)).join('\n');
  assert.match(checkDebEntries(parseDebListing(without('/setup-linux.sh')),layout).join(),/Missing the Whisper setup script/);
  assert.match(checkDebEntries(parseDebListing(without('/requirements.txt')),layout).join(),/Missing the Whisper requirements/);
});

test('package:linux marks voice/setup-linux.sh 0755 before electron-builder runs',()=>{
  assert.deepEqual(EXECUTABLE_VOICE_FILES,['setup-linux.sh']);
  const calls:Array<[string,number]>=[];
  markVoiceExecutables('/work/repo',(file:string,mode:number)=>{calls.push([file,mode]);});
  assert.deepEqual(calls,[[path.join('/work/repo','voice','setup-linux.sh'),0o755]]);
  const src=read('scripts/package-linux.mjs').toString('utf8');
  const main=src.slice(src.indexOf('if(process.argv[1]'));
  const at=main.indexOf('markVoiceExecutables(root);');
  assert.ok(at>main.indexOf('stage-voice-runtime')&&at<main.indexOf('electron-builder'),'after staging, before electron-builder');
});
