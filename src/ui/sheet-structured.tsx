import React,{useState} from 'react';
import {cleanRowName,isContainerRow,spellKey,spellDetailText,type SpellText} from '../capture/sheet-names.ts';

/** Row-level views of a D&D Beyond section, read by the structured reader (read-only). */
export type Detail={section:string;title:string;text:string};
export type SpellDescriptions=Record<string,SpellText|undefined>;
type Slots={total:number;used:number}|null;
const has=(q:string,...parts:unknown[])=>!q||parts.some(p=>String(p??'').toLowerCase().includes(q));

function SlotPips({slots,label}:{slots:Slots;label:string}){
  if(!slots||!slots.total)return null;
  return <span className="v5-pips" aria-label={label+': '+(slots.total-slots.used)+' of '+slots.total+' left'}>
    {Array.from({length:slots.total},(_,i)=><i key={i} className={i<slots.total-slots.used?'free':'used'}/>)}
  </span>;
}
function Table({head,rows}:{head:string[];rows:React.ReactNode[]}){
  return <div className="v5-rows" role="table">
    <div className="v5-row v5-row-head" role="row">{head.map(h=><span key={h} role="columnheader">{h}</span>)}</div>
    {rows}
  </div>;
}

function Actions({d,q,open}:{d:any;q:string;open:(x:Detail)=>void}){
  const [filter,setFilter]=useState('All');
  const attacks=(d.attacks||[]).map((a:any)=>({...a,name:cleanRowName(a.name,a.meta)})).filter((a:any)=>has(q,a.name,a.notes,a.damage));
  const features=(d.features||[]).map((f:any)=>({...f,name:cleanRowName(f.name)})).filter((f:any)=>has(q,f.name,f.text));
  const groups=['All',...new Set<string>(features.map((f:any)=>f.group).filter(Boolean))];
  return <>
    <div className="v5-subtabs" role="group" aria-label="Action type">{groups.map(g=><button key={g} aria-pressed={filter===g} onClick={()=>setFilter(g)}>{g}</button>)}</div>
    {filter==='All'&&attacks.length>0&&<>
      <h4 className="v5-rows-title">Attacks {d.perAction&&<small>{d.perAction}</small>}</h4>
      <Table head={['Attack','Range','Hit / DC','Damage','Notes']} rows={attacks.map((a:any,i:number)=>
        <button key={a.name+i} className="v5-row" role="row" onClick={()=>open({section:'Attack',title:a.name,text:[a.meta?.join(' · '),a.range&&'Range: '+a.range,a.hit&&'Hit/DC: '+a.hit,a.damage&&'Damage: '+a.damage,a.notes].filter(Boolean).join('\n')})}>
          <span><b>{a.name}</b><small>{a.meta?.join(' · ')}</small></span><span>{a.range||'—'}</span><span className="v5-num">{a.hit||'—'}</span><span>{a.damage||'—'}</span><span className="v5-muted">{a.notes}</span>
        </button>)}/>
    </>}
    <div className="sheet-cards">{features.filter((f:any)=>filter==='All'||f.group===filter).map((f:any,i:number)=>
      <button key={f.name+i} className="sheet-card" onClick={()=>open({section:f.group||'Action',title:f.name,text:f.text})}>
        <strong>{f.name}</strong>
        {(f.uses||f.slots)&&<span className="v5-uses">{f.slots?<SlotPips slots={f.slots} label="Uses"/>:null} {f.uses} {f.reset&&<small>{f.reset}</small>}</span>}
        <span>{f.text.length>160?f.text.slice(0,160)+'…':f.text}</span>
      </button>)}</div>
    {filter==='All'&&d.basic?.length>0&&<p className="v5-basic"><b>Basic actions:</b> {d.basic.join(' · ')}</p>}
  </>;
}

function Spells({d,q,open,descriptions}:{d:any;q:string;open:(x:Detail)=>void;descriptions:SpellDescriptions}){
  const [conc,setConc]=useState(false);
  return <>
    {d.casting?.length>0&&<div className="v5-casting">{d.casting.map((c:string)=><span key={c}>{c}</span>)}</div>}
    <label className="v5-toggle"><input type="checkbox" checked={conc} onChange={e=>setConc(e.target.checked)}/> Concentration only</label>
    {(d.levels||[]).map((lvl:any)=>{
      const spells=(lvl.spells||[]).map((s:any)=>({...s,name:cleanRowName(s.name,s.meta)}))
        .filter((s:any)=>has(q,s.name,s.notes,s.effect,descriptions[spellKey(s.name)]?.text)&&(!conc||s.concentration));
      if(!spells.length)return null;
      return <section key={lvl.name} className="v5-level">
        <h4 className="v5-rows-title">{lvl.name}<SlotPips slots={lvl.slots} label={lvl.name+' slots'}/></h4>
        <Table head={['Spell','Time','Range','Hit / DC','Effect','Notes']} rows={spells.map((s:any,i:number)=>
          <button key={s.name+i} className="v5-row" role="row" onClick={()=>open({section:lvl.name,title:s.name,text:spellDetailText(s,descriptions[spellKey(s.name)])})}>
            <span><b>{s.name}</b>{s.concentration&&<em className="v5-tag">C</em>}{s.ritual&&<em className="v5-tag">R</em>}<small>{s.meta}</small></span>
            <span>{s.time||'—'}</span><span>{s.range||'—'}</span><span className="v5-num">{s.hit||'—'}</span><span>{s.effect||'—'}</span><span className="v5-muted">{s.notes}</span>
          </button>)}/>
      </section>;
    })}
  </>;
}

function Inventory({d,q,open}:{d:any;q:string;open:(x:Detail)=>void}){
  return <>
    {(d.currency?.length>0||d.attuned?.length>0)&&<div className="v5-casting">
      {d.currency?.map((c:string)=><span key={c}>{c}</span>)}
      {d.attuned?.length>0&&<span>Attuned: {d.attuned.join(', ')}</span>}
    </div>}
    {(d.groups||[]).map((g:any)=>{
      const items=(g.items||[]).filter((i:any)=>!isContainerRow(i)).map((i:any)=>({...i,name:cleanRowName(i.name,i.meta)})).filter((i:any)=>has(q,i.name,i.notes));
      if(!items.length)return null;
      return <section key={g.name} className="v5-level">
        <h4 className="v5-rows-title">{g.name}<small>{items.length} items</small></h4>
        <Table head={['Item','Qty','Weight','Cost','Notes']} rows={items.map((i:any,n:number)=>
          <button key={i.name+n} className="v5-row v5-row-inv" role="row" onClick={()=>open({section:g.name,title:i.name,text:[i.meta?.join(' · '),i.qty&&'Quantity: '+i.qty,i.weight&&'Weight: '+i.weight,i.cost&&'Cost: '+i.cost,i.notes].filter(Boolean).join('\n')})}>
            <span><b>{i.name}</b><small>{i.meta?.join(' · ')}</small></span><span className="v5-num">{i.qty||'—'}</span><span>{i.weight||'—'}</span><span>{i.cost||'—'}</span><span className="v5-muted">{i.notes}</span>
          </button>)}/>
      </section>;
    })}
  </>;
}

function Features({d,q,open}:{d:any;q:string;open:(x:Detail)=>void}){
  const features=(d.features||[]).map((f:any)=>({...f,name:cleanRowName(f.name)})).filter((f:any)=>has(q,f.name,f.text));
  const groups=[...new Set<string>(features.map((f:any)=>f.group||'Features'))];
  return <>{groups.map(g=><section key={g} className="v5-level">
    <h4 className="v5-rows-title">{g}</h4>
    <div className="sheet-cards">{features.filter((f:any)=>(f.group||'Features')===g).map((f:any,i:number)=>
      <button key={f.name+i} className="sheet-card" onClick={()=>open({section:g,title:f.name,text:[f.text,f.choices?.length?'Choices: '+f.choices.join('; '):''].filter(Boolean).join('\n\n')})}>
        <strong>{f.name}</strong>
        {(f.uses||f.slots)&&<span className="v5-uses">{f.slots?<SlotPips slots={f.slots} label="Uses"/>:null} {f.uses} {f.reset&&<small>{f.reset}</small>}</span>}
        <span>{f.text.length>160?f.text.slice(0,160)+'…':f.text}</span>
      </button>)}</div>
  </section>)}</>;
}

/** Does the structured reading have anything to show for this query? */
export function structuredMatches(section:string,d:any,q:string,descriptions:SpellDescriptions={}){
  if(!d)return false;
  if(section==='SPELLS'&&q&&Object.values(descriptions).some(x=>has(q,x?.text)))return true;
  const all=section==='SPELLS'?(d.levels||[]).flatMap((l:any)=>l.spells||[]):section==='INVENTORY'?(d.groups||[]).flatMap((g:any)=>g.items||[]):[...(d.attacks||[]),...(d.features||[])];
  return all.some((x:any)=>has(q,x.name,x.text,x.notes,x.effect,x.damage));
}
export default function StructuredSection({section,data,query,open,descriptions={}}:{section:string;data:any;query:string;open:(x:Detail)=>void;descriptions?:SpellDescriptions}){
  const q=query.trim().toLowerCase();
  if(section==='ACTIONS')return <Actions d={data} q={q} open={open}/>;
  if(section==='SPELLS')return <Spells d={data} q={q} open={open} descriptions={descriptions}/>;
  if(section==='INVENTORY')return <Inventory d={data} q={q} open={open}/>;
  return <Features d={data} q={q} open={open}/>;
}
