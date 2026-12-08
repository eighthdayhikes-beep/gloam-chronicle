// `npm run package:linux`: build, stage the linux-x64 voice runtime, then build the .deb with
// electron-builder. Refuses on any host that is not Linux x64: staging on Windows would put the win32 DAVE
// binary into a Linux package, and electron-builder's deb target needs fpm on Linux.
// No homepage is injected: electron-builder derives the package URL from package.json's GitHub
// "repository" field, and a top-level homepage would also land in the Windows uninstall registry entry.
// Never publishes. Run `node scripts/check-deb.mjs <deb>` afterwards (the Linux CI does).
import {execFileSync} from 'node:child_process';
import {chmodSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

export function assertLinuxBuildHost(platform=process.platform,arch=process.arch){
  if(platform!=='linux')throw Error('package:linux builds the .deb on a Linux x64 host only (this host is '+platform+'). Windows uses `npm run package`.');
  if(arch!=='x64')throw Error('package:linux supports x64 only (this host is '+arch+').');
}

/** Files under voice/ that ship executable (0755). A Windows checkout (core.filemode=false) or a git index
 * without the executable bit would otherwise put them into the .deb as 0644; scripts/check-deb.mjs requires 0755. */
export const EXECUTABLE_VOICE_FILES=['setup-linux.sh'];

export function markVoiceExecutables(root,chmod=chmodSync){
  for(const name of EXECUTABLE_VOICE_FILES)chmod(path.join(root,'voice',name),0o755);
}

/** electron-builder arguments for the Linux build: deb, x64, no publishing. */
export function linuxBuilderArgs(){
  return ['--linux','deb','--x64','--publish','never'];
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  try{assertLinuxBuildHost();}catch(error){console.error(String(error instanceof Error?error.message:error));process.exit(1);}
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  const node=process.execPath,opts={cwd:root,stdio:'inherit'};
  // The final .deb is root-owned, but its app and resources are read by desktop users.
  // A private build workspace may inherit umask 077; don't let that leak into package modes.
  const previousUmask=process.umask(0o022);
  try{
    execFileSync(node,['scripts/build.mjs'],opts);
    execFileSync(node,['scripts/stage-voice-runtime.mjs'],opts);
    markVoiceExecutables(root);
    execFileSync(node,[path.join(root,'node_modules','electron-builder','cli.js'),...linuxBuilderArgs()],opts);
  }finally{process.umask(previousUmask);}
}
