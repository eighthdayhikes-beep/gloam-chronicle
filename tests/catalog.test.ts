import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CampaignCodex} from '../src/desktop/catalog.ts';

const filename=path.join(import.meta.dirname,'../resources/sample-codex.json');

test('Sample codex loads, stays explicitly partial, and reports stat review status',()=>{
  const codex=new CampaignCodex(filename);
  const meta=codex.metadata();
  assert.equal(meta.status,'partial-index-not-exhaustive');
  assert.equal(meta.total,7);
  assert.equal(meta.npcs,5);
  assert.equal(meta.creatures,2);
  assert.equal(meta.statuses['sample-homebrew'],3);
  assert.equal(meta.statuses['not-verified'],3);
  assert.equal(meta.statuses['reference-archetype'],1);
  assert.match(meta.policy,/original fiction/);
  assert.equal(codex.search('never-indexed-name-000000').total,0);
  assert.equal(codex.get('not-existing'),null);
});
test('Entries, aliases and relationships are searchable; unverified NPCs carry no invented stats',()=>{
  const codex=new CampaignCodex(filename);
  const count=codex.get('count-vorlath');
  assert.ok(count);
  assert.equal(count.entry.name,'Count Vorlath');
  assert.ok(count.relationships.length>0);
  const lisette=codex.get('lisette-marrow');
  assert.equal(lisette?.entry.stat?.status,'not-verified');
  assert.equal(lisette?.entry.stat?.hp,undefined);
  assert.ok(codex.search('Pale Count').entries.some(e=>e.id==='count-vorlath'));
  assert.ok(codex.search('castle duskmere').total>0);
  assert.equal(codex.search('','creature',60).entries.every(e=>e.kind==='creature'),true);
});
test('Malformed or duplicate codex files are refused',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-codex-'));
  try{
    const bad=path.join(dir,'bad.json');
    writeFileSync(bad,JSON.stringify({status:'complete',entries:[{id:'a',name:'A',kind:'npc'}]}));
    assert.throws(()=>new CampaignCodex(bad),/Unexpected reference index status/);
    writeFileSync(bad,JSON.stringify({status:'partial-index-not-exhaustive',entries:[{id:'a',name:'A',kind:'npc'},{id:'a',name:'B',kind:'npc'}]}));
    assert.throws(()=>new CampaignCodex(bad),/Duplicate/);
    writeFileSync(bad,JSON.stringify({status:'partial-index-not-exhaustive',entries:[{id:'a',name:'A',kind:'dragon'}]}));
    assert.throws(()=>new CampaignCodex(bad),/Invalid/);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
