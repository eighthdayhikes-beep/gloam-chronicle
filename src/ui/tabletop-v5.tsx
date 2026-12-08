import React,{useEffect,useRef,useState} from 'react';
import {newestChanged,useFlash} from './use-flash.ts';

type Status={active:boolean;parked?:boolean;loading:boolean;error:string;url:string;isolated:boolean;extensionsSupported:boolean;blockedNavigations?:number;blockedAttempts?:{host:string;provider:string|null;via:string;at:number}[]};
const EMPTY:Status={active:false,loading:false,error:'',url:'https://app.roll20.net/',isolated:true,extensionsSupported:false};
const bridge=()=>window.ravenloft as any;
type CaptureStatus={enabled:boolean;available:boolean;chatFound:boolean;gamePage:boolean;messagesOnPage:number;captured:number;lastScanAt:number;lastCapturedAt:number;error:string};
type LoggedRoll={id:string;kind:string;actor:string;summary:string;results:{kind:string;label:string;values:(string|number)[]}[];damage:{amount:number;type?:string;critical?:boolean}[];observed:number};

/** Live list of PUBLIC rolls captured from the embedded table, newest first. */
function CaptureLog({active}:{active:boolean}){
 const [status,setStatus]=useState<CaptureStatus|null>(null);
 const [entries,setEntries]=useState<LoggedRoll[]>([]);
 useEffect(()=>{
   let stopped=false;
   const load=()=>void bridge().v5Roll20CaptureLog().then((next:{status:CaptureStatus;entries:LoggedRoll[]})=>{if(!stopped){setStatus(next.status);setEntries(next.entries);}}).catch(()=>{});
   load();const timer=window.setInterval(load,1500);
   return()=>{stopped=true;window.clearInterval(timer);};
 },[]);
 // A newly captured roll briefly lights the dice rune; the first load (and an empty log) never flashes.
 const newest=status?entries[0]?.id??'':undefined;
 const seen=useRef<string|undefined>(undefined);
 const flash=useFlash(newestChanged(seen.current,newest),1400);
 useEffect(()=>{seen.current=newest;},[newest]);
 const state=!active?{tone:'idle',text:'Open the embedded table to start capturing.'}
   :!status?.enabled?{tone:'warn',text:'Capture paused.'}
   :status.error?{tone:'warn',text:status.error}
   :!status.gamePage?{tone:'idle',text:'Join a game (app.roll20.net/editor) to capture its chat.'}
   :!status.chatFound?{tone:'warn',text:'Game open, but Roll20 chat was not found yet.'}
   :{tone:'live',text:'Watching public chat · '+status.messagesOnPage+' messages on the page · '+status.captured+' captured this visit'};
 return <div className={'v5-capture-log'+(flash?' v5-roll-flash':'')} role="complementary" aria-label="Captured Roll20 rolls">
   <div className="v5-capture-head">
     <h3>Captured rolls</h3>
     <label className="v5-capture-toggle"><input type="checkbox" checked={!!status?.enabled} disabled={!status}
       onChange={e=>void bridge().v5Roll20SetCapture(e.target.checked).then(setStatus).catch(()=>{})}/> Capture</label>
   </div>
   <p className={'v5-capture-state v5-capture-'+state.tone} role="status"><span aria-hidden="true">●</span> {state.text}</p>
   <p className="v5-capture-note">Public rolls only; whispers and GM rolls are skipped. You can collapse Roll20's chat sidebar.</p>
   <ol className="v5-capture-list" aria-live="polite">
     {entries.length===0&&<li className="v5-capture-empty">No public rolls captured yet.</li>}
     {entries.map(roll=><li key={roll.id}>
       <div><b>{roll.actor||'Roll20'}</b><time>{new Date(roll.observed).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})}</time></div>
       <span className="v5-capture-summary">{roll.summary}</span>
       {(roll.results.length>0||roll.damage.length>0)&&<p>{roll.results.map(r=><span key={r.kind}>{r.label} <b>{r.values.join(' / ')}</b></span>)}
         {!roll.results.some(r=>['damage','critical','combined'].includes(r.kind))&&roll.damage.map((d,i)=><span key={i}><b>{d.amount}</b> {d.type||'damage'}{d.critical?' crit':''}</span>)}</p>}
     </li>)}
   </ol>
 </div>;
}

/** obscured: an app overlay (the command palette) is open. The native view would draw over it, so it is parked meanwhile. */
export default function TabletopV5({obscured=false}:{obscured?:boolean}){
 const mount=useRef<HTMLDivElement>(null);
 const [status,setStatus]=useState<Status>(EMPTY);
 const hidden=useRef(obscured);hidden.current=obscured;
 const [problem,setProblem]=useState('');
 const [launchUrl,setLaunchUrl]=useState('');
 const [busy,setBusy]=useState(false);
 function bounds(){
   const box=mount.current?.getBoundingClientRect();
   if(!box)throw Error('Roll20 frame unavailable');
   // Clip to the visible viewport so the native view never extends past the window.
   const left=Math.max(0,Math.round(box.left)),top=Math.max(0,Math.round(box.top));
   const right=Math.min(window.innerWidth,Math.round(box.right)),bottom=Math.min(window.innerHeight,Math.round(box.bottom));
   return {x:left,y:top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)};
 }
 useEffect(()=>{
   if(!status.active)return;
   let closed=false,queued=false;
   const sync=()=>{
     if(queued||closed)return;queued=true;
     requestAnimationFrame(()=>{
       queued=false;if(closed)return;
       try{void bridge().v5Roll20Position(bounds()).catch(()=>{});}catch{}
     });
   };
   const observer=new ResizeObserver(sync);
   // Content above the frame can grow or shrink without a resize or scroll event; follow it.
   let lastBox='';const drift=window.setInterval(()=>{const r=mount.current?.getBoundingClientRect();const key=r?[r.left,r.top,r.width,r.height].map(Math.round).join(','):'';if(key!==lastBox){lastBox=key;sync();}},500);
   if(mount.current)observer.observe(mount.current);
   window.addEventListener('scroll',sync,true);
   window.addEventListener('resize',sync);
   const poll=window.setInterval(()=>{void bridge().v5Roll20Status().then((next:Status)=>{if(!closed)setStatus(next);}).catch(()=>{});},2200);
   return()=>{closed=true;window.clearInterval(drift);observer.disconnect();window.removeEventListener('scroll',sync,true);window.removeEventListener('resize',sync);window.clearInterval(poll);};
 },[status.active]);
 // Switching Gloam Chronicle tabs only parks the embed so the Roll20 sign-in survives.
 // Returning re-shows the same view; "Close embedded view" or quitting wipes it.
 // Set while the view is parked because the command palette is open; the overlay effect below restores it.
 const parkedForOverlay=useRef(false);
 useEffect(()=>{
   let cancelled=false;
   void bridge().v5Roll20Status().then((current:Status)=>{
     if(cancelled||!current.active)return;
     requestAnimationFrame(()=>{
       if(cancelled)return;
       // The palette opened in the moment after entering the tab: stay parked and let it restore on close.
       if(hidden.current){parkedForOverlay.current=true;setStatus(current);return;}
       try{void bridge().v5Roll20Open(bounds()).then((next:Status)=>{
         if(cancelled)return;
         if(hidden.current){parkedForOverlay.current=true;void bridge().v5Roll20Park().catch(()=>{});}
         setStatus(next);
       }).catch((e:unknown)=>setProblem(String(e)));}
       catch(e){setProblem(String(e));}
     });
   }).catch(()=>{});
   return()=>{cancelled=true;void bridge().v5Roll20Park().catch(()=>{});};
 },[]);
 // Park while an overlay is open; re-show the same view (same page, same sign-in) when it closes.
 useEffect(()=>{
   if(!status.active)return;
   if(obscured){
     parkedForOverlay.current=true;
     void bridge().v5Roll20Park().catch(()=>{});
     return;
   }
   if(!parkedForOverlay.current)return;
   parkedForOverlay.current=false;
   requestAnimationFrame(()=>{
     if(hidden.current)return;
     try{void bridge().v5Roll20Open(bounds()).then((next:Status)=>{
       // The overlay reopened while the view was being restored: park it again.
       if(hidden.current)void bridge().v5Roll20Park().catch(()=>{});else setStatus(next);
     }).catch(()=>{});}catch{}
   });
 },[obscured,status.active]);
 async function open(){
   setBusy(true);setProblem('');
   try{
     mount.current?.scrollIntoView({block:'nearest'});
     await new Promise(r=>requestAnimationFrame(()=>r(null)));
     const state=await bridge().v5Roll20Open(bounds(),launchUrl.trim()) as Status;
     setStatus(state);
   }catch(error){setProblem(String(error).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/,''));}
   finally{setBusy(false);}
 }
 async function close(){
   setBusy(true);
   try{setStatus(await bridge().v5Roll20Hide());}
   catch(error){setProblem(String(error));}
   finally{setBusy(false);}
 }
 return <div className="v5-tabletop-workspace">
  <section className="detail v5-roll20-canvas" aria-label="Roll20 table">
    <div className="v5-roll20-topline"><span>THE TABLE</span><span>{status.active?'OPEN':'CLOSED'}</span></div>
    <div className="v5-roll20-stage">
      <div ref={mount} className="v5-roll20-mount" aria-label="Roll20 tabletop">
        {!status.active&&<div className="v5-roll20-empty"><div className="v5-table-rune" aria-hidden="true">✧</div>
          <h3>The table awaits</h3><p>Open the table below to play and capture rolls.</p></div>}
      </div>
      <CaptureLog active={status.active}/>
    </div>
  </section>
  <section className="detail v5-table-intro">
    <div className="v5-section-heading"><div><span className="v5-eyebrow">YOUR WINDOW INTO THE MISTS</span><h2>The Roll20 Table</h2></div><span className="v5-chapter-mark" aria-hidden="true">✦</span></div>
    <p>Your Roll20 game, right here in Gloam Chronicle. Public rolls are captured into the journal automatically while the table is open.</p>
    <label className="v5-roll20-link">Roll20 game link (optional)
      <input aria-label="Roll20 game URL" value={launchUrl} maxLength={2048} disabled={busy||status.active}
        placeholder="https://app.roll20.net/editor/…" onChange={e=>setLaunchUrl(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(!busy&&!status.active)void open();}}}/>
    </label>
    <div className="buttons">
      <button disabled={busy||status.active} onClick={()=>void open()}>{busy?'Opening…':'Open the table'}</button>
      <button disabled={busy||!status.active} onClick={()=>void close()}>Close and sign out</button>
          </div>
    <p className="v5-roll20-warning">Paste your game's app.roll20.net/editor link, or leave it empty to start at Roll20's home page.</p>
    {problem&&<p role="alert" className="error">{problem}</p>}
    {status.error&&<p role="alert" className="error">{status.error}</p>}
    <p role="status" className="v5-table-status">{status.active?(status.loading?'Connecting to Roll20…':'Table open'):'Table closed'}{status.blockedNavigations?' · '+status.blockedNavigations+' outside navigation(s) blocked':''}</p>
    {status.active&&status.blockedAttempts?.length?<div className="v5-roll20-blocked" role="status">
      <p><strong>Blocked to protect your accounts:</strong></p>
      <ul>{status.blockedAttempts.map(a=><li key={a.host+a.via}>{a.provider?a.provider+' sign-in':a.host} <small>({a.via}{a.provider?' · '+a.host:''})</small></li>)}</ul>
      <p>{status.blockedAttempts.some(a=>a.provider&&a.provider!=='Cloudflare verification')
        ?'Sign in with your Roll20 email and password. Google, Apple and Discord sign-in are not available inside Gloam Chronicle.'
        :'Pages outside Roll20 never open inside Gloam Chronicle.'} <button className="v5-link-button" onClick={()=>void bridge().openRoll20()}>Open Roll20 in a browser instead</button></p>
    </div>:null}
  </section>
   </div>;
}
