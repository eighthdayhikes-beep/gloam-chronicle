import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {readSpeakerMap,setSpeakerMap,removeSpeakerMap} from '../src/desktop/speaker-map.ts';

function fixture(){
  const root=mkdtempSync(path.join(tmpdir(),'bardbot-speaker-'));
  mkdirSync(path.join(root,'voice'));
  return path.join(root,'voice','speaker-map.json');
}
test('Speaker mapping is explicitly GM-curated and keyed by stable Discord ID',()=>{
  const file=fixture(),user='444444444444444444';
  assert.deepEqual(readSpeakerMap(file),{});
  assert.deepEqual(setSpeakerMap(file,user,"Thessa"),{[user]:"Thessa"});
  assert.deepEqual(setSpeakerMap(file,user,'Elric'),{[user]:'Elric'});
  assert.deepEqual(removeSpeakerMap(file,user),{});
});
test('Speaker mappings reject untrusted or non-Discord identity data',()=>{
  const file=fixture();
  for(const [id,name] of [['not-a-snowflake','Mira'],['123','Elric'],['444444444444444444','<script>'],['444444444444444444','bad;name']]){
    assert.throws(()=>setSpeakerMap(file,id,name));
  }
  writeFileSync(file,JSON.stringify({speakers:{'bad':'Good'}}));
  assert.throws(()=>readSpeakerMap(file));
});
