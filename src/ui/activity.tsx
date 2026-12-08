import React from 'react';
import type {CaptureStore} from '../desktop/store.ts';

type Workspace=ReturnType<CaptureStore['workspace']>;
const sections:Record<string,string>={ACTIONS:'Actions',SPELLS:'Spells',INVENTORY:'Inventory','FEATURES & TRAITS':'Features & traits'};
const timeLabel=(time:Date)=>time.toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});

export default function ActivityPanel({data,query,search}:{data:Workspace|null;query:string;search:(value:string)=>void}){
  const names=new Map(data?.characters.map(character=>[character.id,character.name]));
  const filter=query.trim().toLowerCase();
  const events=(data?.events??[]).filter(event=>{
    if(!filter)return true;
    const roll=event.activity;
    const searchable=roll
      ?[roll.actor,roll.label,roll.title,...roll.results.flatMap(result=>[result.label,...result.values]),
        ...roll.damage.flatMap(part=>[part.type,part.label,part.amount]),...roll.facts,roll.capturedText]
      :[names.get(event.source_id),sections[event.payload?.section],'D&D Beyond character sheet'];
    return searchable.some(value=>String(value??'').toLowerCase().includes(filter));
  });
  return <section className="activity-view" aria-label="Activity log">
    <label className="activity-filter">Filter activity<input type="search" value={query} onChange={event=>search(event.target.value)} placeholder="Character, spell, or action"/></label>
    {data&&!events.length&&<p className="activity-empty" role="status">{filter?'No activity matches your search.':'Roll20 rolls and D&D Beyond sheet updates will appear here.'}</p>}
    {events.map(event=>{
      const time=new Date(event.observed);
      const roll=event.activity;
      return <article className={`activity-card${roll?' activity-roll':''}`} key={event.id}>
        <div className="activity-line">
          <span className="activity-source">{roll?'Roll20':'D&D Beyond'}</span>
          <span className="activity-kind">{roll?.label??'Sheet update'}</span>
          <time dateTime={time.toISOString()}>{timeLabel(time)}</time>
        </div>
        <div className="activity-main">
          <h2>{roll?.title??sections[event.payload?.section]??'Character sheet'}</h2>
          <p className="activity-actor">{roll?.actor??names.get(event.source_id)??'Character not captured'}</p>
        </div>
        {!!roll?.results.length&&<dl className="activity-results" aria-label="Roll results">
          {roll.results.map(result=><div className={`activity-result result-${result.kind}`} key={result.kind}>
            <dt>{result.label}</dt>
            <dd>{result.values.map((value,index)=><React.Fragment key={index}>
              {index>0&&<span className="activity-roll-separator"> / </span>}<strong>{value}</strong>
            </React.Fragment>)}</dd>
          </div>)}
        </dl>}
        {!!roll?.damage.length&&<ul className="activity-damage" aria-label="Damage breakdown">
          {roll.damage.map((part,index)=><li key={index}>
            <strong>{part.amount}</strong> {part.type||'damage'}{part.critical?' critical':''}{part.label&&<small> · {part.label}</small>}
          </li>)}
        </ul>}
        {!!roll?.facts.length&&<ul className="activity-facts">{roll.facts.map(fact=><li key={fact}>{fact}</li>)}</ul>}
        {roll?.description&&<p className="activity-description">{roll.description}</p>}
        {roll?.capturedText&&<details className="activity-evidence">
          <summary>Captured text</summary><p>{roll.capturedText}</p>
        </details>}
      </article>;
    })}
  </section>;
}
