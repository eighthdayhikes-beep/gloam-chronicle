/**
 * Keep a site's sign-in across restarts when the GM chose "Stay signed in".
 * Roll20 and D&D Beyond/Wizards issue their sign-in as SESSION cookies (no expiry)
 * unless "remember me" is ticked, and Chromium drops session cookies on shutdown.
 * While stay-signed-in is on, V5 re-issues those cookies — for the site's own
 * domains only — with an expiry equal to the end of the chosen sign-in period.
 * Pure helpers here; Electron wiring lives in the embed classes.
 */
export interface CookieLike{
  name:string;value:string;domain?:string;hostOnly?:boolean;path?:string;secure?:boolean;httpOnly?:boolean;
  session?:boolean;expirationDate?:number;sameSite?:'unspecified'|'no_restriction'|'lax'|'strict';
}
export interface CookieSetDetails{
  url:string;name:string;value:string;domain?:string;path?:string;secure?:boolean;httpOnly?:boolean;
  expirationDate:number;sameSite?:'unspecified'|'no_restriction'|'lax'|'strict';
}
export const SITE_DOMAINS:Record<'roll20'|'ddb',readonly string[]>={roll20:['roll20.net'],ddb:['dndbeyond.com','wizards.com']};

export function cookieBelongsTo(domain:string|undefined,registrable:readonly string[]):boolean{
  if(!domain)return false;
  const host=domain.replace(/^\./,'').toLowerCase();
  return registrable.some(d=>host===d||host.endsWith('.'+d));
}
/** Session cookie of the site that should be kept until expiresAtMs; null when nothing should change. */
export function persistentCopy(cookie:CookieLike,registrable:readonly string[],expiresAtMs:number|null,nowMs=Date.now()):CookieSetDetails|null{
  if(!expiresAtMs||expiresAtMs<=nowMs)return null;
  if(!cookie.session&&cookie.expirationDate!==undefined)return null;     // already persistent
  if(!cookieBelongsTo(cookie.domain,registrable))return null;            // never other sites' cookies
  if(typeof cookie.name!=='string'||!cookie.name||cookie.name.length>256)return null;
  const host=String(cookie.domain).replace(/^\./,'');
  const path=cookie.path&&cookie.path.startsWith('/')?cookie.path:'/';
  const details:CookieSetDetails={url:'https://'+host+path,name:cookie.name,value:cookie.value,path,
    secure:cookie.secure??true,httpOnly:!!cookie.httpOnly,expirationDate:Math.floor(expiresAtMs/1000),sameSite:cookie.sameSite};
  if(!cookie.hostOnly)details.domain=cookie.domain;                     // host-only cookies stay host-only
  return details;
}
