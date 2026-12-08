import fs from 'node:fs';
// Bundled by scripts/build.mjs (main.mjs and electron stay external) so it shares the
// platform-paths helper. Windows: %LOCALAPPDATA%\Ravenloft-diagnostics as before.
// Linux: <XDG state>/ravenloft-living-chronicle/diagnostics (0700), never the working directory.
import {diagnosticsDir,diagnosticsLogFile} from './platform-paths.ts';
import {startShowAfterReady} from './startup-failure.ts';
// Linux: first statement. Every file and folder the app, Chromium, the bot and Python create from here on is
// private to this account (0600/0700) unless code tightens or loosens it deliberately. Windows: unchanged.
if(process.platform!=='win32')process.umask(0o077);
const root=diagnosticsDir();
// Linux: '' when the folder is missing or refused (symlink, another account's), so log() never writes there.
const logfile=diagnosticsLogFile(root,'bootstrap.log');
function log(event,error){
  try{
    if(!logfile)return;
    const details=error instanceof Error ? (error.stack||error.message).slice(0,4000):String(error||'').slice(0,2000);
    fs.appendFileSync(logfile,new Date().toISOString()+' '+event+' '+details+'\n','utf8');
  }catch{}
}
log('BOOTSTRAP_STARTED','Gloam Chronicle startup');
process.on('uncaughtException',e=>log('UNCAUGHT_EXCEPTION',e));
process.on('unhandledRejection',e=>log('UNHANDLED_REJECTION',e));
try{
  await import('./main.mjs');
  log('MAIN_MODULE_EVALUATED','main import successful');
}catch(e){
  log('MAIN_MODULE_FAILED',e);
  if(e&&e.v5IsolationRefusal){
    process.exitCode=78;
    // Linux: main parked userData in a throwaway folder; the dialog is only visible once Electron is ready.
    // Never awaited: Electron emits 'ready' only after this entry module settles (awaiting here deadlocks).
    if(e.v5RefusalDialog&&e.v5TemporaryUserData)startShowAfterReady(e.v5RefusalDialog.title,e.v5RefusalDialog.text,78,e.v5TemporaryUserData||'',linuxDialogDeps);
  }
  else if(process.platform!=='win32')startShowAfterReady('Gloam Chronicle startup failed',
    'Startup failed. Diagnostic log: '+(logfile||'(no diagnostics folder: HOME is not set or the folder was refused)')+'\n\n'+String(e).slice(0,400),1,'',linuxDialogDeps);
  else
  try{
    const electron=await import('electron');
    electron.dialog?.showErrorBox?.('Gloam Chronicle startup failed','Startup failed. Diagnostic log: '+logfile+'\n\n'+String(e).slice(0,400));
    electron.app?.quit?.();
  }catch{}
}
/** Linux only: the real Electron and fs hooks for startup-failure.ts (loaded lazily, after main failed). */
async function linuxDialogDeps(){
  const [{app,dialog},os]=await Promise.all([import('electron'),import('node:os')]);
  return {app,dialog,tmpdir:()=>os.tmpdir(),mkdtemp:prefix=>fs.mkdtempSync(prefix),
    remove:dir=>fs.rmSync(dir,{recursive:true,force:true}),onExit:fn=>{process.once('exit',fn);},processExit:code=>process.exit(code)};
}
