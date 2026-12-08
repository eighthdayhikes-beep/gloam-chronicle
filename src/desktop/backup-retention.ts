import {readdirSync,statSync,unlinkSync} from 'node:fs';
import path from 'node:path';

/**
 * Startup backups: one full copy per launch, which grows to gigabytes over a campaign
 * when every copy is kept. Keep the newest few plus the last backup taken on each
 * day a session was played, so every game night has a restore point.
 */
export const KEEP_RECENT=5;
export const MAX_SESSION_DAYS=20;
const BACKUP_NAME=/^(\d{13})\.sqlite$/;

/** Local calendar day, e.g. "2026-03-14". */
export function localDay(ms:number){
  const d=new Date(ms);
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}

/** Pure: which backup files to delete. Unrecognised file names are never touched. */
export function backupsToPrune(files:string[],sessionDays:Iterable<string>,keepRecent=KEEP_RECENT,maxDays=MAX_SESSION_DAYS):string[]{
  const backups=files.map(name=>({name,at:Number(BACKUP_NAME.exec(name)?.[1])})).filter(item=>Number.isSafeInteger(item.at)&&item.at>0)
    .sort((a,b)=>b.at-a.at);
  const keep=new Set(backups.slice(0,keepRecent).map(item=>item.name));
  const days=[...new Set(sessionDays)].sort().reverse().slice(0,maxDays);
  for(const day of days){
    // The newest backup from that day was taken after (or during) the session that night.
    const last=backups.find(item=>localDay(item.at)===day);
    if(last)keep.add(last.name);
  }
  return backups.filter(item=>!keep.has(item.name)).map(item=>item.name);
}

export interface BackupStatus {count:number;bytes:number;newest:number|null}
export function backupStatus(folder:string):BackupStatus{
  let count=0,bytes=0,newest:number|null=null;
  try{
    for(const name of readdirSync(folder)){
      const match=BACKUP_NAME.exec(name);if(!match)continue;
      count++;bytes+=statSync(path.join(folder,name)).size;
      newest=Math.max(newest??0,Number(match[1]));
    }
  }catch{}
  return {count,bytes,newest};
}

/** Delete pruned startup backups inside `folder` only. Returns the names removed. */
export function pruneBackups(folder:string,sessionDays:Iterable<string>):string[]{
  const removed:string[]=[];
  for(const name of backupsToPrune(readdirSync(folder),sessionDays)){
    const target=path.join(folder,name);
    if(path.dirname(target)!==path.resolve(folder))continue;
    try{unlinkSync(target);removed.push(name);}catch{}
  }
  return removed;
}
