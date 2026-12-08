import React,{useEffect,useState} from 'react';
import {referenceLimit,sceneLimit} from '../desktop/preparation.ts';
import type {PlannedScene,SavedPlan,SessionPlan} from '../desktop/preparation.ts';

interface PlanResult extends SavedPlan {referenceNames:Record<string,string>}
interface Reference {id:string;name:string;location:string}
const api=()=>window.ravenloft as unknown as {
  prepRead():Promise<PlanResult>;
  prepSave(revision:number,plan:SessionPlan):Promise<PlanResult>;
  codexSearch(query:string,kind:'all'):Promise<{entries:Reference[]}>;
};

export default function PreparationPanel({openReference}:{openReference:(id:string)=>void}){
  const [saved,setSaved]=useState<PlanResult|null>(null);
  const [plan,setPlan]=useState<SessionPlan|null>(null);
  const [names,setNames]=useState<Record<string,string>>({});
  const [selected,setSelected]=useState('');
  const [query,setQuery]=useState('');
  const [results,setResults]=useState<Reference[]>([]);
  const [searchFailed,setSearchFailed]=useState(false);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [confirmRemove,setConfirmRemove]=useState(false);
  const dirty=!!plan&&plan!==saved?.plan;
  const scene=plan?.scenes.find(item=>item.id===selected);
  const index=scene&&plan?plan.scenes.indexOf(scene):-1;

  function accept(result:PlanResult){
    setSaved(result);setPlan(result.plan);setNames(result.referenceNames);
    setSelected(previous=>result.plan.scenes.some(scene=>scene.id===previous)?previous:
      result.plan.currentScene??result.plan.scenes[0]?.id??'');
  }
  useEffect(()=>{
    let active=true;
    void api().prepRead().then(result=>{if(active)accept(result);}).catch(()=>{
      if(active)setError('The saved session plan could not be loaded.');
    });
    return()=>{active=false;};
  },[]);
  useEffect(()=>{
    setResults([]);setSearchFailed(false);
    if(!query.trim()||!selected)return;
    let active=true;
    const timer=setTimeout(()=>{
      void api().codexSearch(query,'all').then(result=>{if(active)setResults(result.entries.slice(0,6));})
        .catch(()=>{if(active)setSearchFailed(true);});
    },150);
    return()=>{active=false;clearTimeout(timer);};
  },[query,selected]);
  async function persist(action:'save'|'reload'){
    if(busy||(!plan&&action==='save'))return;
    setBusy(true);setError('');setConfirmRemove(false);
    try{accept(action==='save'?await api().prepSave(saved!.revision,plan!):await api().prepRead());}
    catch(problem){setError(problem instanceof Error?problem.message:'The session plan could not be saved.');}
    finally{setBusy(false);}
  }
  function select(id:string){setSelected(id);setQuery('');setConfirmRemove(false);}
  function changeScene(update:Partial<PlannedScene>){
    setPlan(previous=>previous?{...previous,scenes:previous.scenes.map(item=>item.id===selected?{...item,...update}:item)}:previous);
  }
  function move(offset:number){
    if(!plan||index<0||!plan.scenes[index+offset])return;
    const scenes=[...plan.scenes];
    [scenes[index],scenes[index+offset]]=[scenes[index+offset],scenes[index]];
    setPlan({...plan,scenes});
  }
  function add(){
    if(!plan||plan.scenes.length>=sceneLimit)return;
    const id=crypto.randomUUID();
    setPlan({...plan,scenes:[...plan.scenes,{id,title:'Untitled scene',notes:'',done:false,references:[]}]});
    select(id);
  }
  function remove(){
    if(!plan||!scene)return;
    const scenes=plan.scenes.filter(item=>item.id!==scene.id);
    setPlan({...plan,scenes,currentScene:plan.currentScene===scene.id?null:plan.currentScene});
    select(scenes[Math.min(index,scenes.length-1)]?.id??'');
  }
  if(!plan)return <section className="detail">{error?<><p role="alert">{error}</p><button disabled={busy} onClick={()=>void persist('reload')}>Retry</button></>:<p role="status">Loading session plan…</p>}</section>;
  return <div className="preparation">
    <section className="detail prep-overview">
      <div className="panel-heading"><h2>Next session plan</h2><p role="status">{busy?'Working…':dirty?'Unsaved changes':'Saved on this PC'}</p></div>
      {error&&<p role="alert" className="error">{error}</p>}
      <fieldset disabled={busy}>
        <label>Session name<input value={plan.title} maxLength={120} onChange={event=>setPlan({...plan,title:event.target.value})}/></label>
        <label>Session outline<textarea rows={4} value={plan.outline} maxLength={12000} placeholder="Opening, likely turns, and reminders" onChange={event=>setPlan({...plan,outline:event.target.value})}/></label>
      </fieldset>
      <div className="buttons">
        <button className="primary-action" disabled={busy||!dirty||!plan.title.trim()||plan.scenes.some(item=>!item.title.trim())} onClick={()=>void persist('save')}>Save plan</button>
        {dirty&&<button disabled={busy} onClick={()=>void persist('reload')}>Discard draft and reload</button>}
      </div>
    </section>
    <div className="prep-layout">
      <section className="detail prep-list">
        <div className="panel-heading"><h2>Scenes</h2><button disabled={busy||plan.scenes.length>=sceneLimit} onClick={add}>Add scene</button></div>
        {!plan.scenes.length&&<p>Add a scene to outline its beats and link Codex references.</p>}
        <ol>{plan.scenes.map(item=><li key={item.id}>
          <button aria-pressed={item.id===selected} onClick={()=>select(item.id)}>
            <strong>{item.title||'Untitled scene'}</strong>
            {(item.id===plan.currentScene||item.done)&&<small>{item.id===plan.currentScene?'Current scene':''}{item.id===plan.currentScene&&item.done?' · ':''}{item.done?'Played':''}</small>}
          </button>
        </li>)}</ol>
      </section>
      {scene&&<section className="detail prep-editor">
        <fieldset disabled={busy}>
          <label>Scene title<input value={scene.title} maxLength={120} onChange={event=>changeScene({title:event.target.value})}/></label>
          <label>Beats, clues and branches<textarea rows={6} value={scene.notes} maxLength={4000} onChange={event=>changeScene({notes:event.target.value})}/></label>
          <label className="prep-check"><input type="checkbox" checked={scene.done} onChange={event=>changeScene({done:event.target.checked})}/> Played</label>
          <div className="buttons">
            <button aria-pressed={plan.currentScene===scene.id} onClick={()=>setPlan({...plan,currentScene:plan.currentScene===scene.id?null:scene.id})}>Current scene</button>
            <button disabled={index<=0} onClick={()=>move(-1)}>Move earlier</button>
            <button disabled={index>=plan.scenes.length-1} onClick={()=>move(1)}>Move later</button>
            {confirmRemove?<><button onClick={remove}>Confirm remove</button><button onClick={()=>setConfirmRemove(false)}>Cancel</button></>:<button onClick={()=>setConfirmRemove(true)}>Remove scene</button>}
          </div>
          <h3>Codex references</h3>
          <ul className="prep-references">{scene.references.map(id=><li key={id}>
            <button onClick={()=>openReference(id)}>{names[id]??'Open reference'}</button>
            <button aria-label={'Unlink '+(names[id]??'reference')} onClick={()=>changeScene({references:scene.references.filter(value=>value!==id)})}>Unlink</button>
          </li>)}</ul>
          {scene.references.length<referenceLimit&&<label>Find a Codex reference
            <input value={query} maxLength={140} placeholder="NPC, creature or location" onChange={event=>setQuery(event.target.value)}/>
          </label>}
          {searchFailed&&<p role="alert">Codex search is unavailable.</p>}
          <ul className="prep-references">{results.filter(item=>!scene.references.includes(item.id)).map(item=><li key={item.id}>
            <button onClick={()=>{
              setNames(previous=>({...previous,[item.id]:item.name}));
              changeScene({references:[...scene.references,item.id]});
              setQuery('');
            }}>Link {item.name}{item.location?' · '+item.location:''}</button>
          </li>)}</ul>
        </fieldset>
      </section>}
    </div>
  </div>;
}
