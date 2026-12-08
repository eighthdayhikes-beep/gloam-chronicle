/**
 * Linux port task 3: the check-and-close wiring that Roll20Preview and DdbSync use to enforce
 * EmbedSandboxGuard. No Electron import, so the enforcement itself is unit-tested with fakes.
 * Windows passes no guard, so both functions do nothing there (unchanged behaviour).
 */
import type {EmbedSandboxGuard} from './platform-security.ts';

type ProcessContents={getOSProcessId():number;isDestroyed():boolean};

/**
 * Before a NEW embed view is created: when the guard reports a problem, record it as the embed's
 * error and throw, so no WebContentsView (and no remote page) is ever created. A parked view that
 * already passed is resumed without a new preflight.
 */
export function refuseUnsandboxedOpen(guard:EmbedSandboxGuard|undefined,hasView:boolean,
  window:{webContents:{getOSProcessId():number}},setError:(problem:string)=>void):void{
  if(hasView||!guard)return;
  const problem=guard.preflight(window);
  if(!problem)return;
  setError(problem);
  throw Error(problem);
}

/**
 * After an embed renderer navigates: when it is not sandboxed, close every view of that embed
 * FIRST (closing resets the error), then record the problem so the GM sees why. Returns true
 * when the views were closed.
 */
export function enforceRendererSandbox(guard:EmbedSandboxGuard|undefined,current:boolean,contents:ProcessContents,
  closeAll:()=>void,setError:(problem:string)=>void):boolean{
  if(!guard||!current||contents.isDestroyed())return false;
  const problem=guard.renderer(contents);
  if(!problem)return false;
  closeAll();
  setError(problem);
  return true;
}
