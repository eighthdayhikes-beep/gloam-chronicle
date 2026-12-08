// electron-builder afterPack hook.
// Linux builds only: turn on Chromium cookie encryption (EnableCookieEncryption fuse) so saved Roll20 /
// D&D Beyond sign-ins are encrypted with the desktop keyring. The app additionally forces "sign out when I
// quit" when no keyring backs it (basic_text/unknown, see src/desktop/platform-security.ts).
// Windows packaging is untouched: the fuse is one-way, and turning it on would make the cookies of
// existing Windows sign-ins unreadable. Nothing else is flipped (RunAsNode stays as Electron ships it).
'use strict';
const path=require('node:path');

/** The fuse changes for a target platform, or null when the build must stay exactly as Electron ships. */
function fusesFor(platformName){
  if(platformName!=='linux')return null;
  const {FuseVersion,FuseV1Options}=require('@electron/fuses');
  return {version:FuseVersion.V1,[FuseV1Options.EnableCookieEncryption]:true};
}

async function afterPack(context){
  const config=fusesFor(context.electronPlatformName);
  if(!config)return;
  const executable=path.join(context.appOutDir,context.packager.executableName);
  const {flipFuses}=require('@electron/fuses');
  await flipFuses(executable,config);
}

module.exports=afterPack;
module.exports.default=afterPack;
module.exports.fusesFor=fusesFor;
