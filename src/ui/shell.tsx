import React,{useEffect,useState} from 'react';
import {EFFECTS_LABELS,EFFECTS_LEVELS,type EffectsLevel} from './effects.ts';
import {NAV_GROUPS,receiverStatus,type View} from './navigation.ts';

// The app frame: grouped sidebar (collapsible to an icon rail) and the slim sticky header.
// Glyphs are decorative strokes only, so every nav button's textContent is exactly its view name.

const GLYPHS:Record<View,string>={
  // A keep with battlements and an arched door
  Dashboard:'M3.5 20.5h17M5 20.5V9.5h2.5V7h2v2.5h5V7h2v2.5H19v11M10 20.5v-4a2 2 0 0 1 4 0v4',
  // A d20
  Tabletop:'M12 3l8 4.6v8.8L12 21l-8-4.6V7.6zM12 3v4.6M7.6 15.4L12 7.6l4.4 7.8zM4 7.6l3.6 7.8M20 7.6l-3.6 7.8M7.6 15.4L12 21l4.4-5.6',
  // A quill
  Bard:'M19.5 4.5C13 5 8.5 9.5 7 16l-1.5 3.5M19.5 4.5C19 11 14.5 15 8.5 16M11 12.5h4',
  // Two companions
  Party:'M8.5 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3.3 2.5-6 5.5-6s5.5 2.7 5.5 6M15.5 10.5a2.6 2.6 0 1 0 0-5.2M16 14c2.8.2 5 2.8 5 6',
  // A rolled scroll
  Prep:'M7 4.5h11a2 2 0 0 1 0 4h-1.5M7 4.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-9M7 4.5a2 2 0 0 1 2 2v1M9.5 12h5M9.5 15h4',
  // An open book
  Campaign:'M12 6.5C10 5 7 4.6 3.5 5v13.5c3.5-.4 6.5 0 8.5 1.5 2-1.5 5-1.9 8.5-1.5V5C17 4.6 14 5 12 6.5zM12 6.5V20',
  // A watchful eye
  Activity:'M2.5 12S6 6 12 6s9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  // Two linked rings
  Connection:'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'
};
const RAIL_GLYPH='M14.5 6.5L9 12l5.5 5.5';

function Glyph({d,className}:{d:string;className:string}){
  return <svg className={className} viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={d}/></svg>;
}

// The rail is forced below 1100px by CSS; this mirrors that so rail buttons always get a tooltip.
const FORCED_RAIL='(max-width:1099px)';
function useForcedRail(){
  const [forced,setForced]=useState(()=>typeof window.matchMedia==='function'&&window.matchMedia(FORCED_RAIL).matches);
  useEffect(()=>{
    if(typeof window.matchMedia!=='function')return;
    const query=window.matchMedia(FORCED_RAIL);
    const update=()=>setForced(query.matches);
    update();
    query.addEventListener('change',update);
    return()=>query.removeEventListener('change',update);
  },[]);
  return forced;
}

export function Sidebar(props:{view:View;open(view:View):void;loaded:boolean;partyCount:number;totalEvents:number;rail:boolean;toggleRail():void}){
  const forced=useForcedRail();
  const railed=props.rail||forced;
  return <aside className={props.rail?'rail':undefined}>
    <div className="brand"><img src="gloam-crest.svg" alt=""/><span className="brand-text">Gloam Chronicle<small className="v5-brand-note">Game Master companion</small></span></div>
    <nav aria-label="Campaign workspace">
      {NAV_GROUPS.map((group,index)=><div className="nav-group" role="group" aria-labelledby={'nav-group-'+index} key={group.label}>
        <p className="nav-group-label" id={'nav-group-'+index}>{group.label}</p>
        {group.views.map(item=><button key={item} className={props.view===item?'active':undefined} aria-current={props.view===item?'page':undefined}
          title={railed?item:undefined} onClick={()=>props.open(item)}><Glyph className="nav-glyph" d={GLYPHS[item]}/><span className="nav-label">{item}</span></button>)}
      </div>)}
    </nav>
    <button className="rail-toggle" aria-pressed={props.rail} aria-label="Icon rail" title={props.rail?'Show labels':'Collapse to icons'}
      onClick={props.toggleRail}><Glyph className="rail-glyph" d={RAIL_GLYPH}/></button>
    <div className="aside-bottom">{props.loaded?props.partyCount:'–'} characters captured<br/>{props.loaded?props.totalEvents:'–'} observations stored</div>
  </aside>;
}

export function WorkspaceHeader(props:{view:View;loaded:boolean;problem:string;receiverError:string;partyCount:number;totalEvents:number;effects:EffectsLevel;
  setEffects(level:EffectsLevel):void;openPalette?():void;backup():Promise<void>;notice:string;headingRef?:React.Ref<HTMLHeadingElement>}){
  const receiver=receiverStatus(props);
  const count=(value:number)=>props.loaded?String(value):'–';
  return <><header className="workspace-header">
    <div className="workspace-title"><span className="title-ornament" aria-hidden="true"/><h1 ref={props.headingRef} tabIndex={-1}>{props.view}</h1></div>
    <ul className="status-strip" aria-label="Workspace status">
      <li className={'status-chip status-'+receiver.tone}>{receiver.label}</li>
      <li className="status-chip">{count(props.partyCount)} characters</li>
      <li className="status-chip">{count(props.totalEvents)} observations</li>
    </ul>
    <div className="v5-header-actions">
      {props.openPalette&&<button className="palette-button" onClick={props.openPalette}>Search or jump · Ctrl+K</button>}
      <div className="v5-effects-control" role="group" aria-label="Screen effects">{EFFECTS_LEVELS.map(level=><button key={level} data-level={level}
        aria-pressed={props.effects===level} onClick={()=>props.setEffects(level)}>{EFFECTS_LABELS[level]}</button>)}</div>
      <button onClick={()=>void props.backup()}>Save backup</button>
    </div>
  </header>
  {/* Always mounted, so screen readers announce a new message (a live region that mounts with its text may stay silent). */}
  <p role="status" aria-live="polite" className={props.notice?'notice':'notice notice-idle'}>{props.notice}</p></>;
}
