import React,{useEffect,useRef,useState} from 'react';

type Watched={id:string;name:string;lastAttempt:number;lastOk:number;error:string;sections:number;spellNote?:string};
type Status={active:boolean;parked:boolean;loading:boolean;error:string;currentCharacterId:string|null;onDdb:boolean;
  blockedAttempts:{host:string;provider:string|null;via:string}[];signedIn:boolean|null;refreshing:boolean;progress:string;
  intervalMinutes:number;nextRefreshAt:number|null;watched:Watched[]};
const bridge=()=>window.ravenloft as any;
const clean=(e:unknown)=>String(e).replace(/^Error: (Error invoking remote method '[^']+': )?(Error: )?/,'');
const ago=(t:number)=>{if(!t)return 'never';const m=Math.round((Date.now()-t)/60000);return m<1?'just now':m===1?'1 min ago':m+' min ago';};

/** How long Roll20 and D&D Beyond stay signed in inside Gloam Chronicle. */
export function SigninSettings(){
 // note/forced/reason come from main (platform-security.ts signinPolicy): accurate per platform, and on Linux
 // without a desktop keyring "Sign out when I quit" is forced and the reason is shown.
 const [status,setStatus]=useState<{days:number;roll20ExpiresAt:number|null;ddbExpiresAt:number|null;note?:string;forced?:boolean;reason?:string}|null>(null);
 const [problem,setProblem]=useState('');
 useEffect(()=>{void bridge().v5SigninStatus().then(setStatus).catch(()=>{});},[]);
 const until=(t:number|null)=>t?new Date(t).toLocaleDateString([], {weekday:'short',month:'short',day:'numeric'}):'not signed in';
 return <section className="detail v5-signin" aria-label="Stay signed in">
   <div className="v5-capture-head"><h2>Stay signed in</h2></div>
   <p>{status?.note??'Roll20 and D&D Beyond remember your sign-in inside Gloam Chronicle’s own profile, kept apart from any web browser.'}</p>
   {status?.forced&&<p role="status" className="notice">{status.reason}</p>}
   <div className="v5-signin-row">
     <label>Keep me signed in for <select value={status?.days??7} disabled={!!status?.forced} onChange={e=>void bridge().v5SetSigninDays(Number(e.target.value)).then(setStatus).catch((x:unknown)=>setProblem(clean(x)))}>
       {!status?.forced&&<><option value={1}>1 day</option><option value={7}>7 days</option><option value={30}>30 days</option></>}<option value={0}>Sign out when I quit</option>
     </select></label>
     {status&&status.days>0&&<small>Roll20: {until(status.roll20ExpiresAt)} · D&amp;D Beyond: {until(status.ddbExpiresAt)}</small>}
   </div>
   <p className="v5-capture-note">“Close and sign out” on either site signs out right away. Changes apply the next time you open that site.</p>
   {problem&&<p role="alert" className="error">{problem}</p>}
 </section>;
}

/** V5: sign in to D&D Beyond in a sandboxed view and keep watched character sheets refreshed. */
/** obscured: an app overlay (the command palette) is open. The native view would draw over it, so it is parked meanwhile. */
export default function DndBeyondPanel({obscured=false}:{obscured?:boolean}){
 const mount=useRef<HTMLDivElement>(null);
 const [status,setStatus]=useState<Status|null>(null);
 const hidden=useRef(obscured);hidden.current=obscured;
 const [problem,setProblem]=useState('');
 const [link,setLink]=useState('');
 const [busy,setBusy]=useState(false);
 const bounds=()=>{
   const box=mount.current?.getBoundingClientRect();
   if(!box)throw Error('D&D Beyond frame unavailable');
   const left=Math.max(0,Math.round(box.left)),top=Math.max(0,Math.round(box.top));
   const right=Math.min(window.innerWidth,Math.round(box.right)),bottom=Math.min(window.innerHeight,Math.round(box.bottom));
   return {x:left,y:top,width:Math.max(0,right-left),height:Math.max(0,bottom-top)};
 };
 const act=async(fn:()=>Promise<Status>)=>{setBusy(true);setProblem('');try{setStatus(await fn());}catch(e){setProblem(clean(e));}finally{setBusy(false);}};
 // Resume a parked view when returning to this tab; park (keep sign-in) when leaving.
 // Set while the view is parked because the command palette is open; the overlay effect below restores it.
 const parkedForOverlay=useRef(false);
 useEffect(()=>{
   let cancelled=false;
   void bridge().v5DdbStatus().then((s:Status)=>{
     if(cancelled)return;setStatus(s);
     if(s.active)requestAnimationFrame(()=>{
       if(cancelled)return;
       // The palette opened in the moment after entering the tab: stay parked and let it restore on close.
       if(hidden.current){parkedForOverlay.current=true;return;}
       try{void bridge().v5DdbOpen(bounds()).then((n:Status)=>{
         if(cancelled)return;
         if(hidden.current){parkedForOverlay.current=true;void bridge().v5DdbPark().catch(()=>{});}
         setStatus(n);
       }).catch(()=>{});}catch{}
     });
   }).catch(()=>{});
   return()=>{cancelled=true;void bridge().v5DdbPark().catch(()=>{});};
 },[]);
 // Park while an overlay is open; re-show the same view (same page, same sign-in) when it closes.
 useEffect(()=>{
   if(!status?.active)return;
   if(obscured){
     parkedForOverlay.current=true;
     void bridge().v5DdbPark().catch(()=>{});
     return;
   }
   if(!parkedForOverlay.current)return;
   parkedForOverlay.current=false;
   requestAnimationFrame(()=>{
     if(hidden.current)return;
     try{void bridge().v5DdbOpen(bounds()).then((next:Status)=>{
       // The overlay reopened while the view was being restored: park it again.
       if(hidden.current)void bridge().v5DdbPark().catch(()=>{});else setStatus(next);
     }).catch(()=>{});}catch{}
   });
 },[obscured,status?.active]);
 useEffect(()=>{
   let closed=false,queued=false;
   const sync=()=>{if(queued||closed||!status?.active)return;queued=true;requestAnimationFrame(()=>{queued=false;if(!closed)try{void bridge().v5DdbPosition(bounds()).catch(()=>{});}catch{}});};
   const observer=new ResizeObserver(sync);
   // Content above the frame can grow or shrink without a resize or scroll event; follow it.
   let lastBox='';const drift=window.setInterval(()=>{const r=mount.current?.getBoundingClientRect();const key=r?[r.left,r.top,r.width,r.height].map(Math.round).join(','):'';if(key!==lastBox){lastBox=key;sync();}},500);if(mount.current)observer.observe(mount.current);
   window.addEventListener('scroll',sync,true);window.addEventListener('resize',sync);
   const poll=window.setInterval(()=>void bridge().v5DdbStatus().then((s:Status)=>!closed&&setStatus(s)).catch(()=>{}),2000);
   return()=>{closed=true;window.clearInterval(drift);observer.disconnect();window.removeEventListener('scroll',sync,true);window.removeEventListener('resize',sync);window.clearInterval(poll);};
 },[status?.active]);
 const open=()=>act(async()=>{mount.current?.scrollIntoView({block:'nearest'});await new Promise(r=>requestAnimationFrame(()=>r(null)));return bridge().v5DdbOpen(bounds());});
 const s=status;
 const signedText=!s?.active?'Not connected':s.signedIn===false?'Signed out — sign in above':s.signedIn?'Signed in':'Sign in, then watch your characters';
 return <section className="detail v5-ddb" aria-label="D&D Beyond character sync">
   <div className="v5-ddb-stage">
     <div ref={mount} className="v5-ddb-mount" aria-label="Sandboxed D&D Beyond">
       {!s?.active&&<div className="v5-roll20-empty"><div className="v5-table-rune" aria-hidden="true">✧</div><h3>Your heroes' sheets</h3><p>Press <b>Open D&amp;D Beyond</b> below to sign in and choose which characters Gloam Chronicle keeps current.</p></div>}
     </div>
     <div className="v5-ddb-side" role="complementary" aria-label="Watched characters">
       <div className="v5-capture-head"><h3>Watched characters</h3>
         <button disabled={busy||!s?.active||!s.currentCharacterId||s.watched.some(c=>c.id===s.currentCharacterId)} onClick={()=>void act(()=>bridge().v5DdbWatchCurrent())}>Watch this sheet</button></div>
       {/* Messages sit beside the controls that cause them (the window is above the page text). */}
       {(problem||s?.error)&&<p role="alert" className="error">{problem||s?.error}</p>}
       {s?.blockedAttempts?.length?<p className="v5-roll20-warning">Blocked: {s.blockedAttempts.map(a=>a.provider?a.provider+' sign-in':a.host).join(', ')}. Use your Wizards account email and password.</p>:null}
       <label className="v5-ddb-add">Or paste a character link
         <span><input value={link} maxLength={300} placeholder="https://www.dndbeyond.com/characters/…" onChange={e=>setLink(e.target.value)}
           onKeyDown={e=>{if(e.key==='Enter'&&link.trim()){e.preventDefault();void act(()=>bridge().v5DdbWatch(link.trim())).then(()=>setLink(''));}}}/>
         <button disabled={busy||!link.trim()} onClick={()=>void act(()=>bridge().v5DdbWatch(link.trim())).then(()=>setLink(''))}>Add</button></span>
       </label>
       <div className="v5-ddb-refresh">
         <label>Refresh every <select value={s?.intervalMinutes??5} disabled={busy} onChange={e=>void act(()=>bridge().v5DdbInterval(Number(e.target.value)))}>
           {[2,5,10,15,30].map(m=><option key={m} value={m}>{m} min</option>)}</select></label>
         <button disabled={busy||!s?.active||s.refreshing||!s.watched.length} onClick={()=>void act(()=>bridge().v5DdbRefresh())}>{s?.refreshing?'Refreshing…':'Refresh now'}</button>
       </div>
       <p className="v5-capture-note" role="status">{s?.refreshing?s.progress:!s?.active?'Refreshing runs while D&D Beyond is open in this app (it can stay on another tab).':s.nextRefreshAt?'Next refresh '+new Date(s.nextRefreshAt).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'}):'First refresh starts shortly.'}</p>
       <ol className="v5-capture-list">
         {!s?.watched.length&&<li className="v5-capture-empty">No characters watched yet.</li>}
         {s?.watched.map(c=><li key={c.id}>
           <div><b>{c.name||'Character '+c.id}</b><span><button className="v5-ddb-remove" disabled={busy||!s?.active} title="Saves the sheet's structure (no text) so Gloam Chronicle can show it as a full character sheet" onClick={()=>void (async()=>{setBusy(true);setProblem('');try{const r=await bridge().v5DdbRecordLayout(c.id);setProblem('Layout saved: '+r.savedTo);}catch(e){setProblem(clean(e));}finally{setBusy(false);}})()}>Record layout</button>
           <button className="v5-ddb-remove" aria-label={'Stop watching '+(c.name||c.id)} onClick={()=>void act(()=>bridge().v5DdbUnwatch(c.id))}>Remove</button></span></div>
           <span className="v5-capture-summary">{c.error?<em className="v5-ddb-err">{c.error}</em>:c.lastOk?'Updated '+ago(c.lastOk)+' · '+c.sections+'/4 sections':'Waiting for first refresh'}</span>
           {c.spellNote&&<span className="v5-capture-summary"><em className="v5-ddb-err">{c.spellNote}</em></span>}
         </li>)}
       </ol>
     </div>
   </div>
   <div className="v5-section-heading"><div><span className="v5-eyebrow">CHARACTER SHEETS</span><h2>D&amp;D Beyond</h2></div><span className="v5-chapter-mark" aria-hidden="true">✦</span></div>
   <p>Sign in to D&amp;D Beyond in the window above, then watch your party's character sheets. Gloam Chronicle re-reads them in the background and updates the Party tab. It only reads sheets — it never edits a character. How long you stay signed in is set under <b>Stay signed in</b> below.</p>
   <div className="buttons">
     <button disabled={busy||!!s?.active} onClick={()=>void open()}>Open D&amp;D Beyond</button>
     <button disabled={busy||!s?.active} onClick={()=>void act(()=>bridge().v5DdbHide())}>Close and sign out</button>
     <span className={'v5-ddb-signed '+(s?.signedIn?'ok':s?.signedIn===false?'warn':'')} role="status">{signedText}</span>
   </div>
 </section>;
}
