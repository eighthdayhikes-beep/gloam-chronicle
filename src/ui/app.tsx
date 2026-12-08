import DndBeyondPanel,{SigninSettings} from './dndbeyond-v5.tsx';
import React, {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import './styles/index.css';
import {readEffectsLevel,writeEffectsLevel,type EffectsLevel} from './effects.ts';
import {isView,readRail,writeRail,type View} from './navigation.ts';
import {Sidebar,WorkspaceHeader} from './shell.tsx';
import {CommandPalette} from './command-palette.tsx';
import {buildCommands} from './palette-commands.ts';
import BardPanel from './bard.tsx';
import TabletopV5 from './tabletop-v5.tsx';
import DashboardPanel from './dashboard.tsx';
import CampaignPanel from './campaign.tsx';
import PreparationPanel from './preparation.tsx';
import PartyPanel from './party.tsx';
import ActivityPanel from './activity.tsx';
import type {CaptureStore} from '../desktop/store.ts';

type WorkspaceMode='summary'|'party'|'activity';
type WorkspaceState=ReturnType<CaptureStore['workspace']>&{connectionError:string};
declare global { interface Window {ravenloft:{
 workspace(view:WorkspaceMode,character?:string):Promise<WorkspaceState>;
 openRoll20():Promise<void>;
 backup():Promise<boolean>;
}} }
function App(){
 const [snapshot,setSnapshot]=useState<{mode:WorkspaceMode;data:WorkspaceState}|null>(null);
 const [selected,setSelected]=useState('');
 const [view,setView]=useState<View>('Dashboard');
 const [activityQuery,setActivityQuery]=useState('');
 const [notice,setNotice]=useState('');
 const [problem,setProblem]=useState('');
 const [prepOpened,setPrepOpened]=useState(false);
 const [reference,setReference]=useState('');
 const content=useRef<HTMLDivElement>(null);
 // Full by default whatever the OS reports; an explicit saved choice wins.
 const [effects,setEffectsLevel]=useState<EffectsLevel>(()=>readEffectsLevel(window.localStorage));
 // Only a choice the GM makes is saved; the unsaved default is Full.
 const setEffects=(level:EffectsLevel)=>{writeEffectsLevel(window.localStorage,level);setEffectsLevel(level);};
 const heading=useRef<HTMLHeadingElement>(null);
 const [headingFocus,setHeadingFocus]=useState(0);
 const [rail,setRail]=useState(()=>readRail(window.localStorage));
 const [paletteOpen,setPaletteOpen]=useState(false);
 const [paletteCharacters,setPaletteCharacters]=useState<{id:string;name:string}[]>([]);
 const railChanged=useRef(false);
 // Save only after the GM toggles the rail; the first render just reads the saved choice.
 useEffect(()=>{if(!railChanged.current){railChanged.current=true;return;}writeRail(window.localStorage,rail);},[rail]);
 useEffect(()=>{document.documentElement.dataset.effects=effects;},[effects]);
 // After a jump from the command palette, focus lands on the new view's heading. This runs after the
 // palette's own close cleanup (which returns focus to its opener) because both happen in the same commit.
 useEffect(()=>{if(headingFocus)heading.current?.focus({preventScroll:true});},[headingFocus]);
 // GPU/OLED care: freeze ambient effects whenever the window is hidden, unfocused
 // or the GM has been idle for two minutes. Resume on any interaction.
 useEffect(()=>{
   const root=document.documentElement;
   let timer=0;
   const idle=(value:boolean)=>{if(value)root.dataset.idle='1';else delete root.dataset.idle;};
   const wake=()=>{
     if(document.hidden||!document.hasFocus()){idle(true);return;}
     idle(false);window.clearTimeout(timer);timer=window.setTimeout(()=>idle(true),120000);
   };
   const events=['pointerdown','keydown','wheel','focus','blur','visibilitychange'];
   events.forEach(name=>window.addEventListener(name,wake,{passive:true}));
   document.addEventListener('visibilitychange',wake);
   wake();
   return()=>{window.clearTimeout(timer);events.forEach(name=>window.removeEventListener(name,wake));document.removeEventListener('visibilitychange',wake);};
 },[]);
 // Ctrl+K toggles the command palette, even from inside a field. It stays shut over the player reader.
 useEffect(()=>{
   const onKey=(event:KeyboardEvent)=>{
     if(!(event.ctrlKey||event.metaKey)||event.key.toLowerCase()!=='k')return;
     if(event.repeat||event.shiftKey||event.altKey)return;// same rule as inside the embedded pages
     event.preventDefault();
     if(document.body.classList.contains('v5-reader-open'))return;
     setPaletteOpen(value=>!value);
   };
   window.addEventListener('keydown',onKey);
   // The same shortcut pressed inside the embedded Roll20 / D&D Beyond page (keys go to that page, so main forwards it).
   const offEmbed=(window.ravenloft as {onPaletteShortcut?(listener:()=>void):()=>void}).onPaletteShortcut?.(()=>{
     if(document.body.classList.contains('v5-reader-open'))return;
     setPaletteOpen(true);
   });
   return()=>{window.removeEventListener('keydown',onKey);offEmbed?.();};
 },[]);
 // Names and ids only, fetched when the palette opens; on failure the palette simply has no Party group.
 useEffect(()=>{
   if(!paletteOpen)return;
   let active=true;
   setPaletteCharacters([]);// never show the previous open's names while this fetch runs
   window.ravenloft.workspace('activity').then(data=>{
     if(active)setPaletteCharacters(data.characters.map(c=>({id:c.id,name:c.name})));
   }).catch(()=>{if(active)setPaletteCharacters([]);});
   return()=>{active=false;};
 },[paletteOpen]);
 useEffect(()=>{
   const root=content.current;
   if(!root)return;
   root.classList.remove('v5-page-enter');
   void root.offsetWidth;
   root.classList.add('v5-page-enter');
 },[view]);
 const mode:WorkspaceMode=view==='Party'?'party':view==='Activity'?'activity':'summary';
 const inspected=mode==='party'?selected||undefined:undefined;
 useEffect(()=>{
  let active=true;
  let timer:ReturnType<typeof setTimeout>;
  const refresh=async()=>{
   try{
    const data=await window.ravenloft.workspace(mode,inspected);
    if(active){setSnapshot({mode,data});setProblem('');}
   }catch{if(active)setProblem('Local workspace status is unavailable.');}
   if(active)timer=setTimeout(refresh,mode==='summary'?3500:1500);
  };
  void refresh();
  return()=>{active=false;clearTimeout(timer);};
 },[mode,inspected]);
 function openView(name:string){
  if(!isView(name))return;
  const next:View=name;
  if(next==='Prep')setPrepOpened(true);
  if(next==='Campaign')setReference('');
  if(next==='Activity'||next==='Bard')window.scrollTo(0,0);
  setView(next);
 }
 function openReference(id:string){setReference(id);setView('Campaign');}
 const state=snapshot?.mode===mode?snapshot.data:null;
 const character=state?.character?.id===selected?state.character:null;
 const characters=state?.characters??[];
 const partyCount=snapshot?.data.partyCount??0;
 const totalEvents=snapshot?.data.totalEvents??0;
 async function backup(){
   setNotice('');// a repeated message is announced again by the persistent live region
   try{setNotice(await window.ravenloft.backup()?'Backup saved':'Backup cancelled');}
   catch{setNotice('Backup could not be saved.');}
 }
 return <><div className="v5-atmosphere back" aria-hidden="true"><div className="v5-fog a"/><div className="v5-fog b"/></div>
 <div className="v5-atmosphere front" aria-hidden="true">
   {[...Array(12)].map((_,i)=><span key={i} className="v5-ember" style={{left:(6+i*8)+'%',['--d' as any]:(11+(i*7)%9)+'s',['--delay' as any]:(i*1.7)+'s',['--x' as any]:((i%2?1:-1)*(20+i*4))+'px'}}/>)}
   <svg className="v5-bat" viewBox="0 0 64 30" fill="currentColor"><path d="M32 12c2-4 4-6 6-6-1 3 0 5 2 6 3-6 9-9 16-8-4 2-6 6-6 10-3-2-6-1-8 2-2-2-5-2-7 0-1-2-2-3-3-3s-2 1-3 3c-2-2-5-2-7 0-2-3-5-4-8-2 0-4-2-8-6-10 7-1 13 2 16 8 2-1 3-3 2-6 2 0 4 2 6 6z"/></svg>
 </div><Sidebar view={view} open={openView} loaded={!!snapshot} partyCount={partyCount} totalEvents={totalEvents} rail={rail} toggleRail={()=>setRail(value=>!value)}/>
 <main data-view={view}><WorkspaceHeader view={view} loaded={!!snapshot} problem={problem} receiverError={snapshot?.data.connectionError??''} partyCount={partyCount} totalEvents={totalEvents}
   effects={effects} setEffects={setEffects} backup={backup} notice={notice} openPalette={()=>setPaletteOpen(true)} headingRef={heading}/>
 <div ref={content} className="v5-content">
 {problem&&<p role="alert" className="error">{problem}</p>}
 {snapshot?.data.connectionError&&<p role="alert" className="error">Bard receiver unavailable. {snapshot.data.connectionError}</p>}
 {view==='Dashboard'&&<DashboardPanel openView={openView}/>}
 {prepOpened&&<div hidden={view!=='Prep'}><PreparationPanel openReference={openReference}/></div>}
 {view==='Campaign'&&<CampaignPanel key={reference} requestedId={reference}/>}
 {view==='Party'&&<PartyPanel characters={characters} character={character} selected={selected} select={setSelected} openConnection={()=>openView('Connection')} loaded={!!state}/>}
 {view==='Activity'&&<ActivityPanel data={state} query={activityQuery} search={setActivityQuery}/>}
 {(view==='Party'||view==='Activity')&&!state&&!problem&&<p role="status">Loading observations…</p>}
 {view==='Bard'&&<BardPanel/>}
 {view==='Tabletop'&&<TabletopV5 obscured={paletteOpen}/>}
 {view==='Connection'&&<DndBeyondPanel obscured={paletteOpen}/>}
 {view==='Connection'&&<SigninSettings/>}
 {view==='Connection'&&<section className="detail v5-capture-sources" aria-label="How Gloam Chronicle captures">
   <h2>How Gloam Chronicle captures your table</h2>
   <div className="v5-source-grid">
     <div><h3>Roll20 rolls</h3><p>Captured from the embedded table on the <b>Tabletop</b> tab. Public rolls only; whispers and GM rolls are skipped.</p></div>
     <div><h3>Character sheets</h3><p>Refreshed from D&amp;D Beyond above while it is open in Gloam Chronicle, on the interval you choose.</p></div>
     <div><h3>Voice</h3><p>The Bard records your Discord table on the <b>Bard</b> tab after everyone agrees.</p></div>
   </div>
 </section>}
 </div></main>
 <CommandPalette open={paletteOpen} close={()=>setPaletteOpen(false)} commands={paletteOpen?buildCommands({
   openView:name=>{openView(name);setHeadingFocus(n=>n+1);},characters:paletteCharacters,
   openCharacter:id=>{setSelected(id);openView('Party');setHeadingFocus(n=>n+1);},
   backup:()=>{void backup();},openRoll20:()=>{void window.ravenloft.openRoll20().catch(()=>setNotice('Could not open Roll20.'));},setEffects
 }):[]}/></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
