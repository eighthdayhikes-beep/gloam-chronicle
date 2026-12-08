import React,{useEffect,useState} from 'react';

interface CodexSummary{id:string;name:string;kind:'npc'|'creature';location:string;role:string;statStatus:string;sourceBook:string}
interface CodexMeta{total:number;npcs:number;creatures:number;statuses:Record<string,number>;status:string;policy:string}
interface CodexRecord{
  id:string;name:string;kind:string;role?:string;location?:string;aliases?:string[];
  source?:{book?:string;pdfPage?:number;printedPage?:number;sourceStatus?:string;review?:string};
  stat?:{ac?:number|string;hp?:number|string;cr?:number|string;edition?:string;status?:string;actionText?:string};
  mechanics?:Record<string,unknown>;
  homebrew?:Array<{label?:string;sourceKind?:string;proposal?:string}>;
}
interface Relation{label:string;otherName:string;source?:string}
interface Result{entry:CodexRecord;relationships:Relation[]}
const api=()=>window.ravenloft as any;
const statusLabel=(status?:string)=>{
  switch(status){
    case 'official-source':return 'Source-grounded mechanics';
    case 'official-modified-revenant':return 'Modified published stat block — verify';
    case 'reference-archetype':return 'Reference archetype, not a verified NPC stat block';
    default:return 'Mechanical statistics not verified';
  }
};
function mechanicsFor(record:CodexRecord){
  const mechanics=record.mechanics||{};
  const items:{label:string;detail:string}[]=[];
  for(const [category,value] of Object.entries(mechanics)){
    if(!Array.isArray(value))continue;
    for(const item of value){
      if(!item||typeof item!=='object'||Array.isArray(item))continue;
      const name=String((item as any).name||(item as any).label||'').trim();
      const detail=String((item as any).detail||(item as any).description||(item as any).text||'').trim();
      if(name||detail)items.push({label:(name||category).slice(0,100),detail:detail.slice(0,420)});
      if(items.length>=24)return items;
    }
  }
  return items;
}
export default function CampaignPanel({requestedId=''}:{requestedId?:string}){
  const [meta,setMeta]=useState<CodexMeta|null>(null);
  const [query,setQuery]=useState('');
  const [kind,setKind]=useState<'all'|'npc'|'creature'>('all');
  const [rows,setRows]=useState<CodexSummary[]>([]);
  const [total,setTotal]=useState(0);
  const [selected,setSelected]=useState(requestedId);
  const [linked,setLinked]=useState(!!requestedId);
  const [detail,setDetail]=useState<Result|null>(null);
  const [error,setError]=useState('');
  useEffect(()=>{let alive=true;void api().codexMeta().then((value:CodexMeta)=>{if(alive)setMeta(value);}).catch((e:unknown)=>{if(alive)setError('Reference index unavailable: '+String(e));});return()=>{alive=false;};},[]);
  useEffect(()=>{
    let alive=true;
    const t=setTimeout(async()=>{
      try{
        const data=await api().codexSearch(query,kind);
        if(!alive)return;
        setRows(data.entries);setTotal(data.total);setError('');
        if(!linked)setSelected(previous=>data.entries.some((row:CodexSummary)=>row.id===previous)?previous:(data.entries[0]?.id||''));
      }catch(e){if(alive)setError('Search failed: '+String(e));}
    },140);
    return()=>{alive=false;clearTimeout(t);};
  },[query,kind,linked]);
  useEffect(()=>{
    let alive=true;
    if(!selected){setDetail(null);return()=>{alive=false;};}
    void api().codexEntry(selected).then((result:Result|null)=>{if(alive)setDetail(result);}).catch((e:unknown)=>{if(alive)setError('Entry unavailable: '+String(e));});
    return()=>{alive=false;};
  },[selected]);
  const item=detail?.entry;
  const valid=item?.id===selected;
  const mechanics=valid&&item?mechanicsFor(item):[];
  return <div className="codex-view">
    <section className="codex-intro">
      <p className="eyebrow">PRIVATE GM REFERENCE LIBRARY</p>
      <h2>Campaign Codex</h2>
      <p>Read-only reference library for your campaign. This is <strong>not</strong> your campaign's current timeline, character state, or a complete rules reference.</p>
      <div className="codex-counts">
        <span>{meta?.total??'—'} indexed entries</span>
        <span>{meta?.npcs??'—'} NPCs</span>
        <span>{meta?.creatures??'—'} creatures</span>
        <span>{meta?.statuses?.['official-source']??0} source-grounded stat entries</span>
      </div>
      <p className="codex-caution">{meta?.policy||'The index is partial and mechanical completeness is not guaranteed.'}</p>
    </section>
    {error&&<p className="error" role="alert">{error}</p>}
    <div className="codex-layout">
      <section className="codex-results" aria-label="Search references">
        <label>Search NPCs, creatures, aliases and locations
          <input value={query} onChange={e=>{setLinked(false);setQuery(e.target.value);}} maxLength={140} placeholder="Search the codex…"/>
        </label>
        <div className="codex-tabs" role="group" aria-label="Reference filter">
          {(['all','npc','creature'] as const).map(filter=><button key={filter} className={filter===kind?'selected':''} aria-pressed={filter===kind} onClick={()=>{setLinked(false);setKind(filter);}}>{filter==='all'?'All':filter==='npc'?'NPCs':'Creatures'}</button>)}
        </div>
        <p className="codex-result-count">{rows.length} of {total} matching entries shown. Search to refine the partial index.</p>
        <div className="codex-list">
          {rows.map(row=><button key={row.id} className={'codex-result '+(row.id===selected?'selected':'')} onClick={()=>setSelected(row.id)}>
            <strong>{row.name}</strong><span>{row.kind} · {row.location||'Location unassigned'}</span><small>{statusLabel(row.statStatus)}</small>
          </button>)}
          {!rows.length&&<p>No indexed references match that search. This does not mean the character is absent from the sourcebook.</p>}
        </div>
      </section>
      <section className="codex-detail" aria-label="Selected reference detail">
        {!valid||!item?<p>Choose a reference to view its source and verification notes.</p>:<>
          <p className="eyebrow">{item.kind} · GM-ONLY REFERENCE</p>
          <h2>{item.name}</h2>
          {item.role&&<p>{item.role}</p>}
          <div className="codex-labels">
            <span>Location: {item.location||'Unassigned'}</span>
            {item.aliases?.length?<span>Aliases: {item.aliases.join(', ')}</span>:null}
          </div>
          <div className="codex-source">
            <strong>{statusLabel(item.stat?.status)}</strong>
            <p>Source: {item.source?.book||'Unassigned'}{item.source?.pdfPage?' · PDF page '+item.source.pdfPage:''}{item.source?.printedPage?' · printed page '+item.source.printedPage:''}</p>
            <p>Reference review: {item.source?.review||item.source?.sourceStatus||'Not confirmed'}</p>
            {item.stat?.edition&&<p>Rules edition: {item.stat.edition}</p>}
          </div>
          {item.stat?.status==='official-source'?<div className="codex-stat-grid">
            <div><small>Armor Class</small><strong>{item.stat.ac??'—'}</strong></div>
            <div><small>Hit Points</small><strong>{item.stat.hp??'—'}</strong></div>
            <div><small>Challenge</small><strong>{item.stat.cr??'—'}</strong></div>
          </div>:<p className="codex-warning">The named entry does not have a fully verified original stat block. Reference archetypes, adaptations and community homebrew must be reviewed separately before gameplay.</p>}
          {mechanics.length>0&&<section className="codex-mechanics"><h3>Indexed mechanical notes</h3>
            <p className="eyebrow">Summaries only — consult the cited source for full actions, conditions, spells and exceptions.</p>
            {mechanics.map((m,i)=><div key={i}><strong>{m.label}</strong><p>{m.detail}</p></div>)}
          </section>}
          {detail?.relationships?.length>0&&<section className="codex-mechanics"><h3>Indexed relationships</h3>
            {detail.relationships.map((r,i)=><div key={i}><strong>{r.otherName}</strong><p>{r.label}{r.source?' · '+r.source:''}</p></div>)}
          </section>}
          {(item.homebrew?.length??0)>0&&<section className="codex-mechanics"><h3>Unverified community alternatives</h3>
            {item.homebrew?.map((h,i)=><div key={i}><strong>{h.label||'Alternative proposal'}</strong><p>{h.sourceKind||'Community reference'}: {h.proposal||'GM verification required'}</p></div>)}
          </section>}
          <p className="codex-footnote">Source index only. No selection updates campaign canon, Roll20 tokens, HP, encounters, or session notes.</p>
        </>}
      </section>
    </div>
  </div>;
}
