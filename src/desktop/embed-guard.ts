import type {WebContents,Session} from 'electron';
import type {BlockedVia} from './roll20-security.ts';

/**
 * Shared hardening for the embedded Roll20 and D&D Beyond views. Takes the Electron objects
 * as parameters (never imports Electron at runtime) so tests can drive it with fakes.
 *
 * Measured on Electron 45 with these handlers (synthetic local page):
 * camera, microphone, screen capture, clipboard read/write, notifications, geolocation,
 * MIDI sysex, fullscreen, HID, serial, USB and Bluetooth requests are all refused, and a
 * download navigation is cancelled without writing a file.
 */
export function hardenEmbedSession(session:Session){
  session.setPermissionRequestHandler((_webContents,_permission,callback)=>callback(false));
  session.setPermissionCheckHandler(()=>false);
  session.setDevicePermissionHandler(()=>false);
  session.setDisplayMediaRequestHandler((_request,callback)=>callback({}));
  // An embedded page must never write files to the GM's disk.
  session.on('will-download',event=>event.preventDefault());
}

export interface EmbedGuardOptions{
  /** Top-level destinations this view may show (parsed-host allow-list). */
  approved(url:string):boolean;
  /** Approved pop-ups/new-tab links load in this same view (visible views); otherwise they are dropped. */
  sameViewPopups:boolean;
  /** Told about every blocked attempt (record hostname only). */
  onBlocked?(url:string,via:BlockedVia):void;
}

/**
 * Never open a second window; never leave the allow-list by link, script or server redirect;
 * never attach a <webview>. The returned window-open decision is always 'deny'.
 */
export function guardEmbedContents(contents:WebContents,options:EmbedGuardOptions){
  contents.setWindowOpenHandler(({url})=>{
    if(options.approved(url)){if(options.sameViewPopups)void contents.loadURL(url).catch(()=>{});}
    else options.onBlocked?.(url,'pop-up');
    return {action:'deny'};
  });
  contents.on('will-navigate',(event,url)=>{
    if(!options.approved(url)){event.preventDefault();options.onBlocked?.(url,'link');}
  });
  // A server-side redirect is not covered by will-navigate. Never follow an OAuth,
  // file://, http:// or arbitrary external redirect in the main frame.
  contents.on('will-redirect',(event,url,_inPlace,isMainFrame)=>{
    if(isMainFrame&&!options.approved(url)){event.preventDefault();options.onBlocked?.(url,'redirect');}
  });
  contents.on('will-attach-webview',event=>event.preventDefault());
}
