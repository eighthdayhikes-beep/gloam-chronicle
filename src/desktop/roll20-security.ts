/** Security boundary for Roll20 remote preview, tested independently of Electron.
 * Never allow local files, arbitrary origins, JavaScript URLs or user preloads.
 */
export type RemoteBounds={x:number;y:number;width:number;height:number};
/** The embed may display Roll20's own registrable domain only: roll20.net and its
 * subdomains (Roll20 sign-in hops between app., auth. and accounts.roll20.net).
 * Matching is on the parsed hostname, so look-alikes such as roll20.net.evil.example
 * or evilroll20.net never match. Other domains (including identity providers) stay blocked. */
export function isRoll20Host(hostname:string):boolean{
  const host=hostname.toLowerCase();
  if(host==='roll20.net')return true;
  if(!host.endsWith('.roll20.net'))return false;
  const label=host.slice(0,-'.roll20.net'.length);
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(label);
}
export function approvedRoll20Navigation(raw:string):boolean{
  if(typeof raw!=='string'||raw.length>2048)return false;
  try{
    const url=new URL(raw);
    if(url.protocol!=='https:'||url.username||url.password||url.port)return false;
    return isRoll20Host(url.hostname);
  }catch{return false;}
}
/** Keep a remote view entirely within the app's current content bounds. */
export function safeRoll20ViewportBounds(input:unknown,viewport:{width:number;height:number}):RemoteBounds{
  const bounds=safeRoll20Bounds(input);
  if(!Number.isSafeInteger(viewport.width)||!Number.isSafeInteger(viewport.height)||
    viewport.width<320||viewport.height<240||bounds.x+bounds.width>viewport.width||
    bounds.y+bounds.height>viewport.height)
    throw Error('Roll20 frame must remain inside the Gloam Chronicle window');
  return bounds;
}
export function safeRoll20Bounds(input:unknown):RemoteBounds{
  if(!input||typeof input!=='object')throw Error('Invalid Roll20 frame bounds');
  const p=input as Partial<RemoteBounds>;
  const fields=[p.x,p.y,p.width,p.height];
  if(fields.some(v=>typeof v!=='number'||!Number.isFinite(v)||!Number.isSafeInteger(v)))throw Error('Invalid Roll20 frame bounds');
  const {x,y,width,height}=p as RemoteBounds;
  if(x<0||y<0||x>5000||y>4000||width<320||height<240||width>4200||height>2600)throw Error('Roll20 bounds outside preview viewport');
  return {x,y,width,height};
}

/** Only start a sandboxed preview on Roll20's official home or editor route.
 * This never asks for/uses Brave cookies and cannot bootstrap an arbitrary URL.
 */
export function approvedRoll20LaunchUrl(value:unknown):string{
  if(value===undefined||value===null||value==='')return 'https://app.roll20.net/';
  if(typeof value!=='string'||value.length>2048)throw Error('Enter a valid Roll20 table link');
  const trimmed=value.trim();
  let url:URL;
  try{url=new URL(trimmed);}catch{throw Error('Enter an absolute HTTPS Roll20 URL');}
  if(url.protocol!=='https:'||url.hostname!=='app.roll20.net'||url.username||url.password||url.port||
    !(url.pathname==='/'||url.pathname==='/editor'||url.pathname.startsWith('/editor/')))
    throw Error('Only the official Roll20 homepage or app.roll20.net/editor game links are allowed');
  return url.toString();
}

/** Third-party sign-in hosts Roll20 may hand off to. Recognized ONLY to explain a block;
 * the embedded view never loads them (that would put real account credentials in V5). */
const identityProviders:Record<string,string>={
  'accounts.google.com':'Google','appleid.apple.com':'Apple','discord.com':'Discord',
  'www.facebook.com':'Facebook','facebook.com':'Facebook','m.facebook.com':'Facebook',
  'steamcommunity.com':'Steam','id.twitch.tv':'Twitch','login.microsoftonline.com':'Microsoft',
  'login.live.com':'Microsoft','challenges.cloudflare.com':'Cloudflare verification'
};
export type BlockedVia='pop-up'|'link'|'redirect';
export interface BlockedAttempt {host:string;provider:string|null;via:BlockedVia;at:number}
/** Decide what to do with a window.open / target=_blank request from the embed.
 * Approved Roll20 pages load in the SAME sandboxed view; nothing else ever opens.
 * Only the hostname is retained — never paths or query strings (OAuth state, tokens). */
export function classifyRoll20Popup(raw:string):{action:'same-view';url:string}|{action:'block';host:string;provider:string|null}{
  if(approvedRoll20Navigation(raw))return {action:'same-view',url:new URL(raw).toString()};
  return {action:'block',...describeBlockedHost(raw)};
}
export function describeBlockedHost(raw:string):{host:string;provider:string|null}{
  let host='unknown';
  try{const url=new URL(raw);host=url.protocol==='https:'||url.protocol==='http:'?url.hostname.toLowerCase():url.protocol.replace(':','')+' link';}catch{}
  return {host:host.slice(0,120),provider:identityProviders[host]??null};
}
