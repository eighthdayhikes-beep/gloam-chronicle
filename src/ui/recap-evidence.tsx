import React,{useEffect,useRef,useState} from 'react';

export interface RecapEvidence {id:string;session_id?:string;source:string;speaker:string;text:string;observed:number}
interface EvidencePage {entries:RecapEvidence[];nextOffset:number|null}
interface Props {
 sessionId:string;
 selected:string[];
 disabled:boolean;
 onToggle:(id:string,checked:boolean)=>void;
 onClear:()=>void;
}

/** The GM must choose evidence deliberately. This component never auto-approves
 * observations, never accesses another session, and only requests bounded pages.
 */
export default function RecapEvidenceBrowser({sessionId,selected,disabled,onToggle,onClear}:Props){
 const [query,setQuery]=useState('');
 const [applied,setApplied]=useState('');
 const [rows,setRows]=useState<RecapEvidence[]>([]);
 const [pageOffset,setPageOffset]=useState(0);
 const [nextOffset,setNextOffset]=useState<number|null>(null);
 const [selectedDetails,setSelectedDetails]=useState<Record<string,RecapEvidence>>({});
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const generation=useRef(0);
 const selectedSet=new Set(selected);
 async function load(needle:string,offset:number){
   const request=++generation.current;
   setBusy(true);setError('');
   try{
     const page:EvidencePage=await (window.ravenloft as any).bardEvidencePage(sessionId,needle,offset);
     if(request!==generation.current)return;
     if(!Array.isArray(page.entries)||page.entries.length>60)throw Error('Unexpected evidence page');
     setRows(page.entries);
     setNextOffset(page.nextOffset);
     setPageOffset(offset);
     setApplied(needle);
   }catch(e){
     if(request===generation.current){
       setError('Cannot load session evidence: '+String(e));
       setRows([]);
       setNextOffset(null);
     }
   }finally{if(request===generation.current)setBusy(false);}
 }
 useEffect(()=>{
   setQuery('');setApplied('');setSelectedDetails({});setRows([]);setPageOffset(0);
   void load('',0);
   return()=>{generation.current++;};
 },[sessionId]);
 function search(){
   const needle=query.trim();
   if(needle.length>120)return;
   void load(needle,0);
 }
 function toggle(row:RecapEvidence,checked:boolean){
   if(checked&&!selectedSet.has(row.id)&&selected.length>=100){setError('Choose no more than 100 source entries.');return;}
   setError('');
   if(checked)setSelectedDetails(old=>({...old,[row.id]:row}));
   else setSelectedDetails(old=>{const next={...old};delete next[row.id];return next;});
   onToggle(row.id,checked);
 }
 return <details className="v5-facts-picker" aria-label="Full-session player-safe evidence browser">
   <summary>Choose safe journal evidence ({selected.length} selected)</summary>
   <p><strong>No entries are automatically approved.</strong> Search the entire session or browse backward through all entries. A checked item contributes its <em>complete</em> text to the local model, so read it fully and exclude GM secrets.</p>
   <div className="v5-evidence-search">
     <label>Find evidence across the complete session
       <input value={query} maxLength={120} disabled={disabled||busy} aria-label="Find player-safe evidence"
         placeholder="Search names, events, speakers…" onChange={e=>setQuery(e.target.value)}
         onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();search();}}}/>
     </label>
     <button disabled={disabled||busy} onClick={search}>Find evidence</button>
     <button disabled={disabled||busy||(!query&&pageOffset===0)} onClick={()=>{setQuery('');void load('',0);}}>Browse latest</button>
   </div>
   <p role="status" className="v5-evidence-page-status">
     {busy?'Searching session…':rows.length?
       `${applied?'Matches':'Journal entries'} ${pageOffset+1}–${pageOffset+rows.length}${nextOffset!==null?' · More available':''}`
       :applied?'No matching entries.':'No journal entries on this page.'}
   </p>
   {error&&<p role="alert" className="error">{error}</p>}
   <div className="v5-evidence-page" role="region" aria-label="Player recap source entries" tabIndex={0}>
     {rows.map(e=><label key={e.id} className="v5-fact-row">
       <input type="checkbox" disabled={disabled||busy} checked={selectedSet.has(e.id)} onChange={v=>toggle(e,v.target.checked)}/>
       <span>
         <b>{e.speaker} · {e.source} · {new Date(e.observed).toLocaleTimeString()}</b>
         <span className="v5-evidence-full-text">{e.text}</span>
       </span>
     </label>)}
   </div>
   <div className="buttons v5-evidence-pagination">
     <button disabled={disabled||busy||pageOffset===0} onClick={()=>void load(applied,Math.max(0,pageOffset-60))}>Newer entries</button>
     <button disabled={disabled||busy||nextOffset===null} onClick={()=>void load(applied,nextOffset!)}>Older entries</button>
     <span>{selected.length} of 100 possible selections</span>
     <button disabled={disabled||!selected.length} onClick={()=>{setSelectedDetails({});onClear();}}>Clear all selections</button>
   </div>
   {selected.length>0&&<details className="v5-selected-evidence">
     <summary>Review all {selected.length} selected facts before generating</summary>
     <p>Selections persist when you browse pages or search. These entries are not yet authorized for the party until you check the review box below.</p>
     {selected.map(id=><div className="v5-selected-evidence-row" key={id}>
       <div><b>{selectedDetails[id]?.speaker||'Selected earlier entry'}</b>
         <p>{selectedDetails[id]?.text||'Reload this entry to inspect its entire text before approval.'}</p>
       </div>
       <button disabled={disabled} onClick={()=>{setSelectedDetails(old=>{const next={...old};delete next[id];return next;});onToggle(id,false);}}>Remove</button>
     </div>)}
   </details>}
 </details>;
}
