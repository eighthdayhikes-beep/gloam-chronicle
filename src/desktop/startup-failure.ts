/**
 * Linux startup refusal/failure dialog (bundled into bootstrap.mjs). posix only; the Windows failure path
 * in bootstrap.mjs is unchanged.
 *
 * dialog.showErrorBox before 'ready' writes only to stderr, so wait for ready (with a throwaway userData
 * folder when main did not get as far as choosing one, so Chromium never creates the default
 * ~/.config/Gloam Chronicle), show the dialog, then exit with the given code. Smoke runs: no dialog.
 *
 * Electron emits 'ready' only after the ESM entry module has settled, so bootstrap must NEVER await this
 * during module evaluation (that deadlocks): it starts it with startShowAfterReady and returns.
 */
import nodePath from 'node:path';
import {removeThrowawayProfile,isSmokeRun} from './platform-paths.ts';

export interface StartupFailureDeps{
  app:{isReady():boolean;setPath(name:string,value:string):void;whenReady():Promise<unknown>;exit(code:number):void;
    commandLine:{hasSwitch(name:string):boolean}};
  dialog:{showErrorBox(title:string,text:string):void};
  tmpdir():string;
  mkdtemp(prefix:string):string;
  remove(dir:string):void;
  /** Register a callback for process 'exit' (Chromium may write late). */
  onExit(fn:()=>void):void;
  /** Last-resort exit when Electron itself failed. */
  processExit(code:number):void;
}

export async function showAfterReady(title:string,text:string,code:number,parked:string,deps:StartupFailureDeps):Promise<void>{
  const tmp=deps.tmpdir();
  // The throwaway userData folder is removed before exit (and again on 'exit' in case Chromium wrote late).
  const cleanup=()=>{if(parked)removeThrowawayProfile(parked,tmp,deps.remove,'posix');};
  deps.onExit(cleanup);
  try{
    const {app,dialog}=deps;
    if(!isSmokeRun(name=>app.commandLine.hasSwitch(name),'linux')){
      if(!app.isReady()&&code!==78){
        try{
          parked=deps.mkdtemp(nodePath.posix.join(tmp,'ravenloft-v5-failed-'));
          app.setPath('userData',parked);
        }catch{}
      }
      await app.whenReady();
      try{dialog.showErrorBox(title,text);}catch{}
    }
    cleanup();
    app.exit(code);
  }catch{cleanup();deps.processExit(code);}
}

/** Start showAfterReady without awaiting it (see the module comment); any failure exits with code. */
export function startShowAfterReady(title:string,text:string,code:number,parked:string,loadDeps:()=>Promise<StartupFailureDeps>,
  processExit:(code:number)=>void=c=>process.exit(c)):void{
  void loadDeps().then(deps=>showAfterReady(title,text,code,parked,deps)).catch(()=>processExit(code));
}
