import {useEffect,useRef,useState} from 'react';

/** True only when a known, finite HP value falls. First sightings and healing never flash. */
export function hpDropped(previous:number|undefined,current:number):boolean{
  return typeof previous==='number'&&Number.isFinite(previous)&&Number.isFinite(current)&&current<previous;
}

/** True when the newest entry's key changes after the first load. `undefined` means "not loaded yet". */
export function newestChanged(previous:string|undefined,current:string|undefined):boolean{
  return previous!==undefined&&current!==undefined&&current!==previous;
}

/** Returns true for `ms` after `trigger` turns true; a fresh trigger restarts the window. */
export function useFlash(trigger:boolean,ms=1200):boolean{
  const [on,setOn]=useState(false);
  const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  useEffect(()=>{
    if(!trigger)return;
    setOn(true);
    clearTimeout(timer.current);
    timer.current=setTimeout(()=>setOn(false),ms);
  },[trigger,ms]);
  useEffect(()=>()=>clearTimeout(timer.current),[]);
  return on;
}

/** Ids whose HP fell within the last `ms`. Previous HP is kept per character id. */
export function useHpHits(entries:readonly (readonly [string,number|null|undefined])[],ms=1200):ReadonlySet<string>{
  const previous=useRef(new Map<string,number>());
  const timers=useRef(new Map<string,ReturnType<typeof setTimeout>>());
  const [hits,setHits]=useState<ReadonlySet<string>>(()=>new Set());
  const signature=entries.map(([id,hp])=>id+':'+(hp??'')).join('|');
  useEffect(()=>{
    const dropped:string[]=[];
    for(const [id,hp] of entries){
      if(typeof hp!=='number'||!Number.isFinite(hp))continue;
      if(hpDropped(previous.current.get(id),hp))dropped.push(id);
      previous.current.set(id,hp);
    }
    if(dropped.length===0)return;
    setHits(current=>new Set([...current,...dropped]));
    for(const id of dropped){
      clearTimeout(timers.current.get(id));
      timers.current.set(id,setTimeout(()=>{
        timers.current.delete(id);
        setHits(current=>{const next=new Set(current);next.delete(id);return next;});
      },ms));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature captures every id/HP pair
  },[signature,ms]);
  useEffect(()=>()=>{for(const timer of timers.current.values())clearTimeout(timer);},[]);
  return hits;
}
