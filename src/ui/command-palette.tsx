import React,{useEffect,useId,useMemo,useRef,useState} from 'react';
import {filterCommands,type PaletteCommand} from './palette-commands.ts';

const GROUP_ORDER:PaletteCommand['group'][]=['Go to','Party','Actions','Effects'];

/** Ctrl+K dialog: type to narrow, arrows to move, Enter to run, Escape to leave. Focus returns to where it was. */
export function CommandPalette(props:{open:boolean;close():void;commands:PaletteCommand[]}){
  const {open,close,commands}=props;
  const [query,setQuery]=useState('');
  const [active,setActive]=useState(0);
  const input=useRef<HTMLInputElement>(null);
  const list=useRef<HTMLDivElement>(null);
  const uid=useId();
  const listId=uid+'-list';
  const optionId=(id:string)=>uid+'-opt-'+id.replace(/[^A-Za-z0-9_-]/g,'_');

  const ordered=useMemo(()=>{
    const found=filterCommands(commands,query);
    return GROUP_ORDER.map(group=>({group,items:found.filter(command=>command.group===group)})).filter(section=>section.items.length>0);
  },[commands,query]);
  const flat=useMemo(()=>ordered.flatMap(section=>section.items),[ordered]);

  useEffect(()=>{
    if(!open)return;
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    setQuery('');setActive(0);
    input.current?.focus();
    return()=>{if(opener?.isConnected)opener.focus({preventScroll:true});};
  },[open]);
  // Fallback: Escape still closes if focus somehow left the palette (keys inside the dialog stop at its own handler).
  useEffect(()=>{
    if(!open)return;
    const onEscape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();close();}};
    window.addEventListener('keydown',onEscape);
    return()=>window.removeEventListener('keydown',onEscape);
  },[open,close]);
  useEffect(()=>{setActive(0);},[query]);
  useEffect(()=>{
    const current=flat[active];
    if(open&&current)list.current?.querySelector(`[id="${optionId(current.id)}"]`)?.scrollIntoView?.({block:'nearest'});
  },[active,open,flat]);

  if(!open)return null;
  const current=flat[active];
  function run(command:PaletteCommand|undefined){
    if(!command)return;
    close();
    command.run();
  }
  function onKeyDown(event:React.KeyboardEvent){
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}
    else if(event.key==='ArrowDown'){event.preventDefault();if(flat.length)setActive(index=>(index+1)%flat.length);}
    else if(event.key==='ArrowUp'){event.preventDefault();if(flat.length)setActive(index=>(index-1+flat.length)%flat.length);}
    else if(event.key==='Enter'){event.preventDefault();run(current);}
    else if(event.key==='Tab'){event.preventDefault();input.current?.focus();}
  }
  return <div className="palette-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget)close();}}>
    <div className="palette" role="dialog" aria-modal="true" aria-label="Search or jump" onKeyDown={onKeyDown}
      onMouseDown={event=>{if(event.target!==input.current)event.preventDefault();}}>
      <input ref={input} className="palette-input" type="text" role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
        aria-activedescendant={current?optionId(current.id):undefined} aria-label="Search commands" placeholder="Search or jump…"
        autoComplete="off" spellCheck={false} value={query} onChange={event=>setQuery(event.target.value)}/>
      <div ref={list} id={listId} className="palette-list" role="listbox" aria-label="Commands">
        {ordered.map(section=><div key={section.group} role="group" aria-label={section.group}>
          <div className="palette-group" aria-hidden="true">{section.group}</div>
          {section.items.map(command=><div key={command.id} id={optionId(command.id)} role="option" aria-selected={command===current}
            className={'palette-option'+(command===current?' active':'')} onMouseMove={()=>setActive(flat.indexOf(command))} onClick={()=>run(command)}>{command.label}</div>)}
        </div>)}
        {flat.length===0&&<p className="palette-empty" role="status">No matches</p>}
      </div>
    </div>
  </div>;
}
