import React,{useCallback,useEffect,useRef,useState} from 'react';
import RecapEvidenceBrowser from './recap-evidence.tsx';

export interface ReadableSession {id:string;title:string;status:'active'|'ended'}
export interface RecapEvidence {id:string;source:string;speaker:string;text:string;observed:number}
export interface SavedPlayerRecap {
 draft:string;model:string;duration:number;evidence_ids:string;safe_notes:string;created:number;reviewed:number
}
interface HeldItem {id:string;source:string;speaker:string;text:string;observed:number;reasons:string[];detail:string}
interface RecapPlanView {included:number;skipped?:number;bySource:{transcript:number;roll:number};held:HeldItem[]}
interface NarrationAudit {spoilerHits:string[];unsupportedNames:string[];formattingIssues:string[];offCampaignNames?:string[];tableTalk?:string[];blocking:boolean;needsAcknowledgement:boolean}
/** Read-aloud pace the length presets are built on (610 words ≈ 5 minutes). */
const WORDS_PER_MINUTE=122;
function readTime(text:string){
 const words=(text.match(/\S+/g)||[]).length;
 const seconds=Math.round(words/WORDS_PER_MINUTE*60);
 return {words,seconds,label:Math.floor(seconds/60)+' min '+String(seconds%60).padStart(2,'0')+' s'};
}
const lengths=[{seconds:90,label:'90 seconds'},{seconds:180,label:'3 minutes'},{seconds:300,label:'5 minutes'}] as const;
const bridge=()=>window.ravenloft as any;
const FONT_KEY='v5-reader-font';
const readFont=()=>{try{const v=Number(localStorage.getItem(FONT_KEY));return v>=18&&v<=48?v:26;}catch{return 26;}};
const saveFont=(v:number)=>{try{localStorage.setItem(FONT_KEY,String(v));}catch{}};

/** Split narration into readable paragraphs (blank lines, otherwise sentences grouped ~3 per paragraph). */
export function narrationParagraphs(text:string):string[]{
 const normalized=text.replace(/\r/g,'').trim();
 if(!normalized)return [];
 const blocks=normalized.split(/\n\s*\n/).map(s=>s.replace(/\s*\n\s*/g,' ').trim()).filter(Boolean);
 if(blocks.length>1)return blocks;
 const sentences=normalized.match(/[^.!?…]+[.!?…]+["”’)]*\s*|[^.!?…]+$/g)||[normalized];
 const out:string[]=[];
 for(let i=0;i<sentences.length;i+=3)out.push(sentences.slice(i,i+3).join('').trim());
 return out.filter(Boolean);
}

function ReadingRoom({text,session,exit}:{text:string;session:string;exit:()=>void}){
 const [fontSize,setFontSize]=useState(readFont);
 const [scrolling,setScrolling]=useState(false);
 const [speed,setSpeed]=useState(2);
 const [progress,setProgress]=useState(0);
 const [current,setCurrent]=useState(0);
 const motionOff=window.matchMedia('(prefers-reduced-motion: reduce)').matches||
   document.documentElement.dataset.effects==='off';
 const dialog=useRef<HTMLDivElement>(null);
 const body=useRef<HTMLDivElement>(null);
 const paragraphRefs=useRef<Array<HTMLParagraphElement|null>>([]);
 const paragraphs=narrationParagraphs(text);
 // Focus moves into the reader, is trapped there, and returns to the opener on exit.
 useEffect(()=>{
   const opener=document.activeElement as HTMLElement|null;
   body.current?.focus({preventScroll:true});
   document.body.classList.add('v5-reader-open');
   return()=>{document.body.classList.remove('v5-reader-open');opener?.focus?.({preventScroll:true});};
 },[]);
 useEffect(()=>{saveFont(fontSize);},[fontSize]);
 useEffect(()=>{
   if(!scrolling||motionOff)return;
   let frame=0,last=performance.now();
   const step=(now:number)=>{
     const area=body.current;
     if(!area)return;
     if(area.scrollTop+area.clientHeight>=area.scrollHeight-3){setScrolling(false);return;}
     // ~speed*10 px per second; rAF pauses automatically when the window is hidden.
     area.scrollTop+=Math.min(64,(now-last))*speed/100;
     last=now;frame=requestAnimationFrame(step);
   };
   frame=requestAnimationFrame(step);
   return()=>cancelAnimationFrame(frame);
 },[scrolling,speed,motionOff]);
 const goTo=useCallback((index:number)=>{
   const area=body.current;const target=paragraphRefs.current[index];
   if(!area||!target)return;
   setScrolling(false);setCurrent(index);
   area.scrollTo({top:Math.max(0,target.offsetTop-area.offsetTop-24),behavior:motionOff?'instant':'smooth'});
 },[motionOff]);
 const move=useCallback((direction:1|-1)=>goTo(Math.max(0,Math.min(paragraphs.length-1,current+direction))),[current,goTo,paragraphs.length]);
 useEffect(()=>{
   const listener=(e:KeyboardEvent)=>{
     if(e.key==='Escape'){e.preventDefault();exit();return;}
     if(e.key==='Tab'&&dialog.current){
       const focusable=[...dialog.current.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),[tabindex="0"]')];
       if(!focusable.length)return;
       const first=focusable[0],last=focusable[focusable.length-1];
       if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
       else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
       return;
     }
     if((e.target as HTMLElement)?.tagName==='INPUT')return;
     if(e.key==='ArrowRight'||e.key==='PageDown'||e.key==='ArrowDown'&&e.altKey){e.preventDefault();move(1);}
     else if(e.key==='ArrowLeft'||e.key==='PageUp'){e.preventDefault();move(-1);}
     else if(e.key==='Home'){e.preventDefault();goTo(0);}
     else if(e.key==='End'){e.preventDefault();goTo(paragraphs.length-1);}
     else if(e.key===' '&&!motionOff&&(e.target as HTMLElement)?.tagName!=='BUTTON'){e.preventDefault();setScrolling(v=>!v);}
     else if(e.key==='+'||e.key==='='){e.preventDefault();setFontSize(v=>Math.min(48,v+2));}
     else if(e.key==='-'){e.preventDefault();setFontSize(v=>Math.max(18,v-2));}
   };
   window.addEventListener('keydown',listener);
   return()=>window.removeEventListener('keydown',listener);
 },[exit,move,goTo,paragraphs.length,motionOff]);
 return <div ref={dialog} className="v5-reading-room" role="dialog" aria-modal="true" aria-labelledby="v5-reader-title">
   <div className="v5-reading-top">
     <span className="v5-reader-mark" aria-hidden="true">✦</span>
     <div><h2 id="v5-reader-title">The Story So Far</h2><small>{session} · GM-approved party narration</small></div>
     <button onClick={exit} aria-label="Exit reading room (Escape)">Exit reader</button>
   </div>
   <div className="v5-reading-body" ref={body} tabIndex={0} style={{fontSize}} aria-label="Narration text"
     onWheel={()=>setScrolling(false)} onTouchStart={()=>setScrolling(false)}
     onScroll={e=>{
       const el=e.currentTarget;
       const total=el.scrollHeight-el.clientHeight;
       setProgress(total>0?Math.round(el.scrollTop/total*100):100);
       const top=el.scrollTop+el.clientHeight*0.3;
       let index=0;paragraphRefs.current.forEach((p,i)=>{if(p&&p.offsetTop-el.offsetTop<=top)index=i;});
       setCurrent(index);
     }}>
     <div className="v5-reading-ornament" aria-hidden="true">❦</div>
     {paragraphs.map((paragraph,i)=><p key={i} ref={el=>{paragraphRefs.current[i]=el;}} className={i===current?'v5-reading-current':undefined}>{paragraph}</p>)}
     <div className="v5-reading-ornament v5-reading-end" aria-hidden="true">❦</div>
   </div>
   <div className="v5-reading-toolbar">
     <button onClick={()=>setFontSize(v=>Math.max(18,v-2))} aria-label="Smaller text (minus key)">A−</button>
     <button onClick={()=>setFontSize(v=>Math.min(48,v+2))} aria-label="Larger text (plus key)">A+</button>
     <button onClick={()=>move(-1)} disabled={current<=0} aria-label="Previous paragraph (Page Up)">Previous</button>
     <span className="v5-reader-count" aria-live="polite">{paragraphs.length?current+1:0} / {paragraphs.length}</span>
     <button onClick={()=>move(1)} disabled={current>=paragraphs.length-1} aria-label="Next paragraph (Page Down)">Next</button>
     <button disabled={motionOff} aria-pressed={scrolling} onClick={()=>setScrolling(v=>!v)}>{scrolling?'Pause scrolling':'Auto scroll'}</button>
     <label>Pace <input type="range" min="1" max="6" disabled={motionOff} value={speed} onChange={e=>setSpeed(Number(e.target.value))} aria-label="Auto scroll pace"/></label>
     <div className="v5-reader-progress" role="progressbar" aria-label="Reading progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
       <span style={{width:progress+'%'}}/>
     </div>
     <small>Esc exits · PgUp/PgDn paragraph · Home/End · +/− size{motionOff?' · Reduced motion: no auto scroll':' · Space scrolls'}</small>
   </div>
 </div>;
}

function AuditNotice({audit}:{audit:NarrationAudit|null}){
 if(!audit)return null;
 if(!audit.spoilerHits.length&&!audit.needsAcknowledgement)return <p className="v5-audit v5-audit-clear" role="status">Spoiler check: no listed secrets, and every name appears in your approved facts.</p>;
 return <div className={'v5-audit '+(audit.spoilerHits.length?'v5-audit-block':'v5-audit-warn')} role="status">
   {audit.spoilerHits.length>0&&<p><strong>Blocked — GM secret terms present:</strong> {audit.spoilerHits.join(', ')}. Remove them to approve.</p>}
   {audit.unsupportedNames.length>0&&<p><strong>Not found in your approved facts:</strong> {audit.unsupportedNames.join(', ')}. The narrator may have invented these.</p>}
   {!!audit.offCampaignNames?.length&&<p><strong>Not a character or campaign name:</strong> {audit.offCampaignNames.join(', ')}. Real people, players' real names, films or TV usually come from table talk.</p>}
   {!!audit.tableTalk?.length&&<p><strong>Sounds like table talk, not story:</strong> {audit.tableTalk.join(' · ')}.</p>}
   {audit.formattingIssues.map(issue=><p key={issue}>{issue}.</p>)}
 </div>;
}

function SpoilerList(){
 const [raw,setRaw]=useState('');
 const [saved,setSaved]=useState<string[]>([]);
 const [note,setNote]=useState('');
 useEffect(()=>{void bridge().bardSpoilerTerms().then((terms:string[])=>{setSaved(terms);setRaw(terms.join('\n'));}).catch(()=>{});},[]);
 return <details className="v5-spoiler-list">
   <summary>GM secret words ({saved.length}) — never allowed in party narration</summary>
   <p>One term per line, for example a hidden villain, a secret location or a twist. These terms stay local, are <strong>never sent to Jan</strong>, and block approval and export when they appear in a script.</p>
   <textarea rows={4} maxLength={12000} value={raw} onChange={e=>{setRaw(e.target.value);setNote('');}} aria-label="GM secret terms, one per line"/>
   <div className="buttons"><button onClick={()=>void bridge().bardSetSpoilerTerms(raw).then((terms:string[])=>{setSaved(terms);setNote('Saved '+terms.length+' secret terms.');}).catch((e:unknown)=>setNote(String(e)))}>Save secret words</button>{note&&<small role="status">{note}</small>}</div>
 </details>;
}

export default function PlayerRecapPanel({session,entries,saved,onChanged}:{
 session:ReadableSession;entries:RecapEvidence[];saved:SavedPlayerRecap|null;onChanged:()=>Promise<unknown>
}){
 const [selected,setSelected]=useState<string[]>([]);
 const [safeNotes,setSafeNotes]=useState('');
 const [duration,setDuration]=useState<90|180|300>(180);
 const [allowed,setAllowed]=useState(false);
 const [draft,setDraft]=useState('');
 const [readThrough,setReadThrough]=useState(false);
 const [acknowledged,setAcknowledged]=useState(false);
 const [audit,setAudit]=useState<NarrationAudit|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [reader,setReader]=useState(false);
 const [mode,setMode]=useState<'session'|'picked'>('session');
 const [plan,setPlan]=useState<RecapPlanView|null>(null);
 const [approvedHeld,setApprovedHeld]=useState<string[]>([]);
 const [changeRequest,setChangeRequest]=useState('');
 useEffect(()=>{setSelected([]);setSafeNotes('');setAllowed(false);setReader(false);setApprovedHeld([]);setChangeRequest('');},[session.id]);
 useEffect(()=>{
   if(mode!=='session'){return;}
   let cancelled=false;
   void bridge().bardRecapPlan(session.id).then((p:RecapPlanView)=>{if(!cancelled)setPlan(p);}).catch((e:unknown)=>{if(!cancelled)setError(String(e));});
   return()=>{cancelled=true;};
 },[session.id,mode,saved?.created]);
 useEffect(()=>{setDraft(saved?.draft||'');},[session.id,saved?.created,saved?.reviewed]);
 // Any edit invalidates the GM's read-through and acknowledgement.
 useEffect(()=>{setReadThrough(false);setAcknowledged(false);},[draft,saved?.created]);
 useEffect(()=>{
   if(!saved||!draft.trim()){setAudit(null);return;}
   const timer=window.setTimeout(()=>{void bridge().bardAuditPlayer(session.id,draft).then(setAudit).catch(()=>setAudit(null));},350);
   return()=>window.clearTimeout(timer);
 },[draft,session.id,saved?.created]);
 const reviewed=!!saved?.reviewed&&draft===saved.draft;
 const spoilerBlocked=!!audit?.spoilerHits.length;
 async function act(fn:()=>Promise<any>){
  setBusy(true);setError('');
  try{const result=await fn();await onChanged();return result;}
  catch(e){setError(e instanceof Error?e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/,''):String(e));}
  finally{setBusy(false);}
 }
 const toggle=(id:string,checked:boolean)=>{
   setSelected(existing=>checked?[...new Set([...existing,id])]:existing.filter(x=>x!==id));setAllowed(false);
 };
 const canApprove=!busy&&!!draft.trim()&&readThrough&&!spoilerBlocked&&(!audit?.needsAcknowledgement||acknowledged);
 return <section className="detail v5-recap-panel" aria-label="Player-facing session recap">
   <div className="v5-section-heading"><div><span className="v5-eyebrow">READ ALOUD</span><h2>The Story So Far</h2></div><span className="v5-chapter-mark" aria-hidden="true">✦</span></div>
   <ol className="v5-recap-steps" aria-label="Recap steps">
     <li className={selected.length||safeNotes.trim()?'done':''}>Choose player-known facts</li>
     <li className={saved?'done':''}>Generate a draft</li>
     <li className={reviewed?'done':''}>Read, correct and approve</li>
     <li>Read aloud</li>
   </ol>
   <p>The Bard reads everything the party witnessed this session — spoken lines and public rolls — and writes a script for you to read aloud. GM notes and anything that sounds secret are <strong>held back</strong> unless you allow them. Your private recap, secret words, other sessions and archived sessions are <strong>never</strong> sent to Jan.</p>
   <SpoilerList/>
   <div className="v5-mode-switch" role="radiogroup" aria-label="What the recap draws from">
     <button role="radio" aria-checked={mode==='session'} className={mode==='session'?'v5-choice-active':''} disabled={busy} onClick={()=>{setMode('session');setAllowed(false);}}>Whole session <small>recommended</small></button>
     <button role="radio" aria-checked={mode==='picked'} className={mode==='picked'?'v5-choice-active':''} disabled={busy} onClick={()=>{setMode('picked');setAllowed(false);}}>Hand-picked entries</button>
   </div>
   <div className="v5-timing" role="group" aria-label="Spoken recap length">
     {lengths.map(item=><button key={item.seconds} aria-pressed={duration===item.seconds} className={duration===item.seconds?'v5-choice-active':''} disabled={busy} onClick={()=>setDuration(item.seconds)}>{item.label}</button>)}
   </div>
   {mode==='picked'?<RecapEvidenceBrowser key={session.id} sessionId={session.id} selected={selected} disabled={busy}
     onToggle={toggle} onClear={()=>{setSelected([]);setAllowed(false);}}/>:
   <div className="v5-recap-plan" aria-label="Whole-session sources">
     <p className="v5-plan-summary"><b>{plan?plan.included:'…'}</b> table moments will be used automatically{plan?' ('+plan.bySource.transcript+' spoken lines, '+plan.bySource.roll+' public rolls)':''}.{plan?.skipped?' '+plan.skipped+' short table-noise lines ("yeah", laughter) are left out.':''}</p>
     {plan&&plan.held.length>0?<details className="v5-held" open>
       <summary><b>{plan.held.length}</b> held back as possible secrets · {approvedHeld.length} allowed</summary>
       <p className="v5-capture-note">GM notes and anything that sounds secret stay out unless you allow them. Tick only what the players actually know.</p>
       <div className="v5-held-actions"><button disabled={busy} onClick={()=>{setApprovedHeld([]);setAllowed(false);}}>Allow none</button></div>
       <ol className="v5-held-list">{plan.held.map(item=><li key={item.id}>
         <label><input type="checkbox" checked={approvedHeld.includes(item.id)} disabled={busy}
           onChange={e=>{setApprovedHeld(list=>e.target.checked?[...list,item.id]:list.filter(x=>x!==item.id));setAllowed(false);}}/>
           <span><b>{item.speaker}</b> <small>{item.detail}</small><em>{item.text}</em></span></label>
       </li>)}</ol>
     </details>:plan?<p className="v5-capture-note">Nothing in this session looks secret.</p>:null}
   </div>}
   <label>Player-known events and details
     <textarea rows={5} maxLength={5000} value={safeNotes}
       disabled={busy} onChange={e=>{setSafeNotes(e.target.value);setAllowed(false);}}
       placeholder="Describe only what your players may hear: where the party traveled, what they decided, whom they met, and the cliffhanger they actually know…"/>
   </label>
   <label className="consent-line v5-review-gate">
     <input type="checkbox" checked={allowed} disabled={busy} onChange={e=>setAllowed(e.target.checked)}/>
     {mode==='session'?'I reviewed the held-back items; only what I allowed may be shared with the party.':<>I have verified these {selected.length?selected.length+' selected entries and ':''}facts are safe for the party.</>}
   </label>
   <div className="buttons">
     <button disabled={busy||!allowed||(mode==='picked'?(!selected.length&&!safeNotes.trim()):(!plan||(!plan.included&&!approvedHeld.length&&!safeNotes.trim())))}
       onClick={()=>void act(async()=>{
         const result=mode==='session'
           ?await bridge().bardGenerateSessionRecap(session.id,duration,approvedHeld,safeNotes,allowed)
           :await bridge().bardGeneratePlayer(session.id,duration,selected,safeNotes,allowed);
         setDraft(result.draft);if(result.audit)setAudit(result.audit);
       })}>{busy?'Writing with local Jan… (long sessions take a few minutes)':saved?'Regenerate script':'Write the read-aloud script'}</button>
     {saved&&<span className={reviewed?'v5-approved':'v5-await-review'}>{reviewed?'GM approved':'GM REVIEW REQUIRED'}</span>}
   </div>
   {(saved||draft)&&<>
     <label>Editable narration — check every line for spoilers and inventions
       <textarea className="v5-narration-editor" rows={13} value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy}/>
     </label>
     {(()=>{const time=readTime(draft);const target=saved?.duration||duration;const over=time.seconds>target*1.15;
       return <p className={over?'v5-audit v5-audit-warn':'v5-capture-note'} role="status">About {time.label} to read aloud ({time.words} words){over?' — longer than the '+Math.round(target/60*10)/10+'-minute target. Ask for a shorter version below.':'.'}</p>;})()}
     <AuditNotice audit={audit}/>
     <div className="v5-revise">
       <label>Ask for changes before you read it
         <textarea rows={3} maxLength={2000} value={changeRequest} disabled={busy} onChange={e=>setChangeRequest(e.target.value)}
           placeholder="e.g. Make it shorter and spookier. Don't mention the coffin. Open with the storm at the gates."/>
       </label>
       <div className="buttons"><button disabled={busy||!saved||!changeRequest.trim()||!draft.trim()} onClick={()=>void act(async()=>{
         const result=await bridge().bardRevisePlayer(session.id,changeRequest,draft);
         setDraft(result.draft);if(result.audit)setAudit(result.audit);setChangeRequest('');
       })}>{busy?'Revising…':'Revise script'}</button><small className="v5-capture-note">Uses only approved facts plus anything you state here. The revision needs your approval again.</small></div>
     </div>
     {!reviewed&&<>
       <label className="consent-line v5-review-gate">
         <input type="checkbox" checked={readThrough} disabled={busy} onChange={e=>setReadThrough(e.target.checked)}/>
         I read the entire narration. It contains only events my players witnessed and no invented scenes.
       </label>
       {audit?.needsAcknowledgement&&!spoilerBlocked&&<label className="consent-line v5-review-gate">
         <input type="checkbox" checked={acknowledged} disabled={busy} onChange={e=>setAcknowledged(e.target.checked)}/>
         I checked the flagged items above and they are accurate and safe to share.
       </label>}
     </>}
     <div className="buttons">
       <button disabled={!canApprove||reviewed} onClick={()=>void act(()=>bridge().bardApprovePlayer(session.id,draft,acknowledged))}>{reviewed?'Approved':'Approve narration'}</button>
       <button disabled={busy||!reviewed||spoilerBlocked} onClick={()=>setReader(true)}>Open reading room</button>
       <button disabled={busy||!reviewed||spoilerBlocked} onClick={()=>void act(()=>bridge().bardExportPlayer(session.id))}>Export player script</button>
     </div>
     <p className="v5-read-hint">The reading room and export open only for the exact approved text. Any edit requires a fresh read-through and approval.</p>
   </>}
   {error&&<p role="alert" className="error">{error}</p>}
   {reader&&reviewed&&!spoilerBlocked&&<ReadingRoom text={saved!.draft} session={session.title} exit={()=>setReader(false)}/>}
 </section>;
}
