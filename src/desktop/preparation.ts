import type { DatabaseSync } from 'node:sqlite';

export const sceneLimit=40;
export const referenceLimit=12;
export interface PlannedScene {
  id:string;
  title:string;
  notes:string;
  done:boolean;
  references:string[];
}
export interface SessionPlan {
  title:string;
  outline:string;
  currentScene:string|null;
  scenes:PlannedScene[];
}
export interface SavedPlan {revision:number;plan:SessionPlan}

const blankPlan:SessionPlan={title:'Next session',outline:'',currentScene:null,scenes:[]};
function record(value:unknown):value is Record<string,unknown>{
  return !!value&&typeof value==='object'&&!Array.isArray(value);
}
function bounded(value:unknown,length:number):value is string{
  return typeof value==='string'&&value.length<=length;
}
function validate(value:unknown,hasReference:(id:string)=>boolean):SessionPlan{
  if(!record(value)||!bounded(value.title,120)||!value.title.trim()||!bounded(value.outline,12000)||
    !Array.isArray(value.scenes)||value.scenes.length>sceneLimit)throw Error('Invalid session plan');
  const ids=new Set<string>();
  const scenes:PlannedScene[]=value.scenes.map(scene=>{
    if(!record(scene)||!bounded(scene.id,80)||!scene.id||ids.has(scene.id)||!bounded(scene.title,120)||
      !scene.title.trim()||!bounded(scene.notes,4000)||typeof scene.done!=='boolean'||
      !Array.isArray(scene.references)||scene.references.length>referenceLimit)throw Error('Invalid planned scene');
    const references=scene.references as unknown[];
    if(new Set(references).size!==references.length||!references.every((id):id is string=>bounded(id,160)&&hasReference(id))){
      throw Error('A scene contains an invalid Codex reference');
    }
    ids.add(scene.id);
    return {id:scene.id,title:scene.title.trim(),notes:scene.notes,done:scene.done,references};
  });
  const currentScene=value.currentScene;
  if(currentScene!==null&&(typeof currentScene!=='string'||!ids.has(currentScene)))throw Error('The current scene is unavailable');
  return {title:value.title.trim(),outline:value.outline,currentScene,scenes};
}

export class SessionPreparation {
  private readonly db:DatabaseSync;
  constructor(db:DatabaseSync){
    this.db=db;
    db.exec('CREATE TABLE IF NOT EXISTS session_preparation (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, body TEXT NOT NULL)');
    db.prepare('INSERT OR IGNORE INTO session_preparation VALUES (1,0,?)').run(JSON.stringify(blankPlan));
  }
  read():SavedPlan{
    const row=this.db.prepare('SELECT revision,body FROM session_preparation WHERE id=1').get() as {revision:number;body:string};
    return {revision:row.revision,plan:JSON.parse(row.body)};
  }
  save(revision:unknown,value:unknown,hasReference:(id:string)=>boolean):SavedPlan{
    if(typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0)throw Error('Invalid session plan revision');
    const plan=validate(value,hasReference);
    const result=this.db.prepare('UPDATE session_preparation SET revision=revision+1,body=? WHERE id=1 AND revision=?').run(JSON.stringify(plan),revision);
    if(!result.changes)throw Error('A newer draft was saved. Your edits are still here. Reload the saved plan when ready.');
    return {revision:revision+1,plan};
  }
}
