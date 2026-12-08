/**
 * "Stay signed in" for the embedded Roll20 and D&D Beyond views.
 * Pure rules (tested without Electron). Sign-in data lives only in V5's own profile,
 * in one Chromium partition per site. Encryption differs per platform (see platform-security.ts
 * signinPolicy): the Windows build does not turn on Chromium's cookie-encryption fuse, so saved cookies
 * are protected by the profile folder's Windows account permissions only; the Linux package turns the
 * fuse on (scripts/after-pack-fuses.cjs) and Gloam Chronicle forces "sign out when I quit" when no desktop keyring
 * backs it (basic_text/unknown).
 */
export type EmbedSite='roll20'|'ddb';
export const SIGNIN_CHOICES=[0,1,7,30] as const; // 0 = sign out when Gloam Chronicle quits
export const DEFAULT_SIGNIN_DAYS=7;
const DAY=86_400_000;

/** Partition for a site: persistent (saved sign-in) or in-memory (gone on quit). */
export function embedPartition(site:EmbedSite,persistent:boolean):string{
  return (persistent?'persist:':'')+'v5-'+(site==='roll20'?'roll20':'ddb')+(persistent?'-signin':'-unpersisted');
}
export function allPartitions(site:EmbedSite){return [embedPartition(site,true),embedPartition(site,false)];}

export function validSigninDays(value:unknown):number{
  if(!(SIGNIN_CHOICES as readonly number[]).includes(value as number))throw Error('Choose 1, 7 or 30 days, or sign out when Gloam Chronicle quits');
  return value as number;
}
export function parseSigninDays(raw:string|null):number{
  const n=Number(raw);
  return raw!==null&&(SIGNIN_CHOICES as readonly number[]).includes(n)?n:DEFAULT_SIGNIN_DAYS;
}
/** Should the saved sign-in be erased at startup? */
export function signinExpired(days:number,startedAt:number|null,now=Date.now()):boolean{
  if(days===0)return true;                 // never keep between launches
  if(!startedAt)return false;             // nothing saved yet
  if(startedAt>now+DAY)return true;       // clock moved backwards / tampered value
  return now-startedAt>=days*DAY;
}
export function signinExpiresAt(days:number,startedAt:number|null):number|null{
  return days>0&&startedAt?startedAt+days*DAY:null;
}

/** Is this the site's saved (on-disk) sign-in partition? */
export function isSavedPartition(name:string){return name.startsWith('persist:');}

/**
 * Expired or previously uncleared credentials remain unreachable while Chromium clears the
 * saved partition. Record that fail-closed state before starting the asynchronous operation;
 * a rejected/hung operation or shutdown must never make those credentials eligible again.
 */
export async function beginStartupSigninCleanup(o:{
  expired:boolean;
  pending:()=>boolean;
  setPending:(value:boolean)=>void;
  clearSaved:()=>Promise<void>;
  clearTimestamp:()=>void;
}):Promise<boolean>{
  if(!o.expired&&!o.pending())return false;
  o.setPending(true);
  try{
    await o.clearSaved();
    o.clearTimestamp();
    o.setPending(false);
    return true;
  }catch{return false;}
}

/** Never reopen a retired memory-only session, even when Chromium stalls clearing it. */
export class TemporaryEmbedPartition {
  private epoch=0;
  private readonly site:EmbedSite;
  constructor(site:EmbedSite){this.site=site;}
  get current(){return embedPartition(this.site,false)+'-g'+this.epoch;}
  retire(){const partition=this.current;this.epoch++;return partition;}
}
