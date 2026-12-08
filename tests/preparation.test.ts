import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CaptureStore} from '../src/desktop/store.ts';
import type {SessionPlan} from '../src/desktop/preparation.ts';

test('Session preparation preserves ordered scenes, the current scene and references through backup',t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'ravenloft-prep-'));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const data=path.join(directory,'campaign.sqlite');
  const copy=path.join(directory,'backup.sqlite');
  const store=new CaptureStore(data);
  const plan:SessionPlan={title:'  Lantern Road  ',outline:'Begin at the crossroads',currentScene:'road',scenes:[
    {id:'gate',title:'At the gates',notes:'Resolve the conversation',done:true,references:[]},
    {id:'road',title:'Down the road',notes:'Read the clue',done:false,references:['indexed-npc']}
  ]};
  const known=(id:string)=>id==='indexed-npc';
  assert.equal(store.preparation.read().revision,0);
  const saved=store.preparation.save(0,plan,known);
  assert.equal(saved.plan.title,'Lantern Road');
  assert.throws(()=>store.preparation.save(0,{...plan,outline:'Stale edit'},known),/newer draft/);
  store.backup(copy);
  store.close();
  const restored=new CaptureStore(copy);
  try{assert.deepEqual(restored.preparation.read(),saved);}
  finally{restored.close();}
});

test('A malformed plan or a missing Codex entry cannot overwrite a saved plan',()=>{
  const store=new CaptureStore(':memory:');
  try{
    const scene={id:'one',title:'Test scene',notes:'',done:false,references:['known']};
    const plan={title:'Next session',outline:'',currentScene:'one',scenes:[scene]};
    const known=(id:string)=>id==='known';
    assert.throws(()=>store.preparation.save(0,{...plan,currentScene:'missing'},known),/current scene/);
    assert.throws(()=>store.preparation.save(0,{...plan,scenes:[scene,scene]},known),/Invalid planned scene/);
    assert.throws(()=>store.preparation.save(0,{...plan,scenes:[{...scene,references:['unknown']}]},known),/invalid Codex reference/);
    assert.equal(store.preparation.read().revision,0);
    assert.equal(store.preparation.save(0,plan,known).revision,1);
  }finally{store.close();}
});
