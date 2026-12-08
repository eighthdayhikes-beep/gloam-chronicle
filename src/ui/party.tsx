import React,{useMemo,useState} from 'react';
import type {CapturedField} from '../capture/character.ts';
import {referenceGroups,referenceSections,sheetOverview,proficiencyBonus,proficiencyMark} from '../capture/sheet-reference.ts';
import type {ReferenceSection,SheetSection} from '../capture/sheet-reference.ts';
import StructuredSection,{structuredMatches} from './sheet-structured.tsx';
import {useHpHits} from './use-flash.ts';

type Fields=Record<string,CapturedField>;
interface PartyMember {id:string;name:string;updated:number;fields:Fields}
interface SheetDetail {id:string;fields:Fields;sections:Record<string,SheetSection>}
interface PartyProps {
  characters:PartyMember[];
  character:SheetDetail|null;
  selected:string;
  select:(id:string)=>void;
  openConnection:()=>void;
  loaded:boolean;
}
const abilities=[
  ['Strength','STR'],['Dexterity','DEX'],['Constitution','CON'],
  ['Intelligence','INT'],['Wisdom','WIS'],['Charisma','CHA']
] as const;
const labels:Record<ReferenceSection,string>={ACTIONS:'Actions',SPELLS:'Spells',INVENTORY:'Inventory','FEATURES & TRAITS':'Features & traits'};
const number=(fields:Fields,key:string)=>{
  const value=fields[key]?.value;
  return typeof value==='number'&&Number.isFinite(value)?value:null;
};
const modifier=(value:number|null)=>value===null?'—':value>=0?'+'+value:'−'+Math.abs(value);
const timestamp=(updated:number)=>new Date(updated).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});

const skillAbility:Record<string,string>={STR:'Strength',DEX:'Dexterity',CON:'Constitution',INT:'Intelligence',WIS:'Wisdom',CHA:'Charisma'};
const ago=(t:number)=>{const m=Math.round((Date.now()-t)/60000);return m<1?'just now':m<60?m+' min ago':Math.round(m/60)+' h ago';};
type Detail={section:string;title:string;text:string};
function DetailDrawer({detail,close}:{detail:Detail;close:()=>void}){
  const closeRef=React.useRef<HTMLButtonElement>(null);
  React.useEffect(()=>{
    const opener=document.activeElement as HTMLElement|null;closeRef.current?.focus();
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();close();}};
    window.addEventListener('keydown',key);
    return()=>{window.removeEventListener('keydown',key);opener?.focus?.();};
  },[close]);
  return <div className="sheet-drawer" role="dialog" aria-modal="false" aria-label={detail.title||detail.section}>
    <div className="sheet-drawer-head"><span>{detail.section}</span><button ref={closeRef} onClick={close} aria-label="Close details">✕</button></div>
    <h3>{detail.title||detail.section}</h3>
    <p>{detail.text}</p>
  </div>;
}
function ReferencePane({sections,open}:{sections:Record<string,SheetSection>;open:(d:Detail)=>void}){
  const [tab,setTab]=useState<ReferenceSection>('ACTIONS');
  const [query,setQuery]=useState('');
  const filter=query.trim().toLowerCase();
  const references=useMemo(()=>referenceSections.map(key=>({
    key,snapshot:sections[key],groups:sections[key]?referenceGroups(key,sections[key].text):[]
  })),[sections]);
  const visible=references.filter(r=>filter?(structuredMatches(r.key,(r.snapshot as any)?.structured,filter,(r.snapshot as any)?.descriptions)||r.groups.some(g=>(g.title+' '+g.text).toLowerCase().includes(filter))):r.key===tab);
  return <section className="sheet-reference" aria-label="Actions, spells, inventory and features">
    <div className="sheet-reference-controls">
      <div className="sheet-tabs" role="tablist" aria-label="Sheet section">
        {referenceSections.map(key=><button key={key} role="tab" aria-selected={!filter&&tab===key} aria-pressed={!filter&&tab===key} onClick={()=>{setTab(key);setQuery('');}}>
          {labels[key]}<small>{references.find(r=>r.key===key)?.groups.length||''}</small></button>)}
      </div>
      <label className="sheet-filter"><span>Search the sheet</span>
        <input type="search" value={query} maxLength={100} placeholder="Spell, item, feature…" onChange={e=>setQuery(e.target.value)}/>
      </label>
    </div>
    {filter&&!visible.length&&<p className="sheet-quiet" role="status">Nothing on this sheet matches “{query.trim()}”.</p>}
    {visible.map(({key,snapshot,groups})=>{
      const matches=filter?groups.filter(g=>(g.title+' '+g.text).toLowerCase().includes(filter)):groups;
      return <div className="sheet-reference-body" key={key}>
        <div className="sheet-section-heading"><h3>{labels[key]}</h3>{snapshot&&<span>Updated {ago(snapshot.observedAt)}</span>}</div>
        {!snapshot?<p className="sheet-quiet">{labels[key]} has not been read from D&amp;D Beyond yet.</p>:
          (snapshot as any).structured?<StructuredSection section={key} data={(snapshot as any).structured} query={query} open={open} descriptions={(snapshot as any).descriptions}/>:
          matches.length?<div className="sheet-cards">{matches.map((g,i)=>
            <button key={g.title+i} className="sheet-card" onClick={()=>open({section:labels[key],title:g.title,text:g.text})}>
              <strong>{g.title||labels[key]}</strong>
              <span>{g.text.length>180?g.text.slice(0,180)+'…':g.text}</span>
              <em>Open details</em>
            </button>)}</div>
          :<p className="sheet-quiet">Nothing to show in this section yet.</p>}
      </div>;
    })}
  </section>;
}

function CharacterSheet({member,character,hpHit}:{member:PartyMember;character:SheetDetail;hpHit:boolean}){
  const fields=character.fields;
  const level=number(fields,'level');
  const prof=proficiencyBonus(level);
  const current=number(fields,'hpCurrent'),max=number(fields,'hpMaximum'),temp=number(fields,'hpTemporary');
  const pct=current!==null&&max?Math.max(0,Math.min(100,Math.round(current/max*100))):0;
  const [detail,setDetail]=useState<Detail|null>(null);
  const sources=referenceSections.flatMap(section=>character.sections[section]?[character.sections[section]]:[]);
  const overview=useMemo(()=>sheetOverview(sources.reduce((latest,source)=>source.observedAt>latest.observedAt?source:latest,{text:'',observedAt:0}).text),[character.sections]);
  const passive=(name:string)=>overview.passives.find(p=>p.name===name)?.score??null;
  return <section className="character-sheet v5-sheet" aria-label={member.name+' character sheet'}>
    <header className="v5-sheet-header">
      <div className="v5-sheet-identity">
        <h2>{member.name}</h2>
        <p>{level!==null?'Level '+level:'Level —'} · Updated {ago(member.updated)}</p>
      </div>
      <div className={'v5-sheet-hp'+(pct<=25?' low':pct<=50?' mid':'')} aria-label="Hit points">
        <span className="v5-sheet-label">Hit points</span>
        <strong>{current??'—'}<small> / {max??'—'}</small>{temp?<em> +{temp} temp</em>:null}</strong>
        <span className={'v5-sheet-hpbar'+(hpHit?' hp-hit':'')} aria-hidden="true"><i style={{width:pct+'%'}}/></span>
      </div>
      <dl className="v5-sheet-vitals">
        <div className="v5-shield"><dt>Armor class</dt><dd>{number(fields,'armorClass')??'—'}</dd></div>
        <div><dt>Initiative</dt><dd>{modifier(number(fields,'initiative'))}</dd></div>
        <div><dt>Proficiency</dt><dd>{prof?'+'+prof:'—'}</dd></div>
        <div><dt>Passive perception</dt><dd>{passive('Perception')??'—'}</dd></div>
      </dl>
    </header>
    <div className="v5-sheet-body">
      <div className="v5-sheet-left">
        <section className="v5-sheet-abilities" aria-label="Ability scores">
          {abilities.map(([ability,abbreviation])=><article key={ability} className="v5-ability">
            <h4><abbr title={ability}>{abbreviation}</abbr></h4>
            <strong>{modifier(number(fields,'modifier.'+ability))}</strong>
            <span>{number(fields,'ability.'+ability)??'—'}</span>
          </article>)}
        </section>
        <section className="v5-sheet-box" aria-label="Saving throws">
          <h3>Saving throws</h3>
          <ul className="v5-check-list">{abilities.map(([ability,abbreviation])=>{
            const save=number(fields,'save.'+ability),mark=proficiencyMark(save,number(fields,'modifier.'+ability),prof);
            return <li key={ability}><i className={'v5-dot '+mark} title={mark==='none'?'Not proficient':'Proficient'}/><span>{abbreviation}</span><b>{modifier(save)}</b></li>;})}</ul>
        </section>
        <section className="v5-sheet-box" aria-label="Skills">
          <h3>Skills</h3>
          {overview.skills.length?<ul className="v5-check-list v5-skills">{overview.skills.map(skill=>{
            const mark=proficiencyMark(skill.bonus,number(fields,'modifier.'+skillAbility[skill.ability]),prof);
            return <li key={skill.name}><i className={'v5-dot '+mark} title={{none:'Not proficient',half:'Half proficiency',proficient:'Proficient',expertise:'Expertise'}[mark]}/><small>{skill.ability}</small><span>{skill.name}</span><b>{modifier(skill.bonus)}</b></li>;})}</ul>
          :<p className="sheet-quiet">Skills appear after the next sheet refresh.</p>}
        </section>
        {overview.passives.length>0&&<section className="v5-sheet-box" aria-label="Passive senses">
          <h3>Passive senses</h3>
          <dl className="v5-passives">{overview.passives.map(p=><div key={p.name}><dt>{p.name}</dt><dd>{p.score}</dd></div>)}</dl>
        </section>}
      </div>
      <div className="v5-sheet-main">
        <ReferencePane sections={character.sections} open={setDetail}/>
      </div>
      {detail&&<DetailDrawer detail={detail} close={()=>setDetail(null)}/>}
    </div>
  </section>;
}

export default function PartyPanel({characters,character,selected,select,openConnection,loaded}:PartyProps){
  const hits=useHpHits(characters.map(item=>[item.id,number(item.fields,'hpCurrent')] as const));
  if(!characters.length)return loaded?<section className="empty"><h2>Connect your character sheets</h2>
    <p>Sign in to D&amp;D Beyond on the Connection tab and watch your party's sheets.</p><button onClick={openConnection}>Set up sheet sync</button></section>:null;
  const member=characters.find(item=>item.id===selected);
  return <div className="party-sheet-layout">
    <section className="party-roster" aria-label="Party roster">
      <h2>Characters</h2>
      <div className="party-roster-list">{characters.map(item=>{
        const level=number(item.fields,'level');
        return <button className="character" key={item.id} aria-pressed={selected===item.id} onClick={()=>select(item.id)}>
          <strong>{item.name}</strong>
          <span>{level===null?'':'Level '+level+' · '}{number(item.fields,'hpCurrent')??'—'} / {number(item.fields,'hpMaximum')??'—'} HP</span>
        </button>;
      })}</div>
    </section>
    {character&&member?<CharacterSheet key={member.id} member={member} character={character} hpHit={hits.has(member.id)}/>:
      member?<div className="sheet-placeholder" role="status">Loading character sheet…</div>:
      <section className="party-overview" aria-label="Party overview">
        <p className="party-overview-hint" role="status">Choose a character to open their full sheet.</p>
        <div className="party-overview-grid">{characters.map(item=>{
          const hp=number(item.fields,'hpCurrent'),max=number(item.fields,'hpMaximum'),temp=number(item.fields,'hpTemporary');
          const pct=hp!==null&&max?Math.max(0,Math.min(100,Math.round(hp/max*100))):0;
          return <button className="party-overview-card" key={item.id} onClick={()=>select(item.id)} aria-label={'Open '+item.name}>
            <span className="party-overview-top"><strong>{item.name}</strong><small>{number(item.fields,'level')===null?'':'Level '+number(item.fields,'level')}</small></span>
            <span className="party-overview-hp"><b>{hp??'—'}</b> / {max??'—'} HP{temp?<em> +{temp} temp</em>:null}</span>
            <span className={'party-overview-bar'+(pct<=25?' low':pct<=50?' mid':'')+(hits.has(item.id)?' hp-hit':'')} aria-hidden="true"><i style={{width:pct+'%'}}/></span>
            <span className="party-overview-stats"><span>AC <b>{number(item.fields,'armorClass')??'—'}</b></span><span>Init <b>{modifier(number(item.fields,'initiative'))}</b></span><span>Seen {timestamp(item.updated)}</span></span>
            <span className="party-overview-abilities">{abilities.map(([ability,abbreviation])=><span key={ability}><small>{abbreviation}</small><b>{number(item.fields,'ability.'+ability)??'—'}</b><em>{modifier(number(item.fields,'modifier.'+ability))}</em></span>)}</span>
          </button>;
        })}</div>
      </section>}
  </div>;
}
