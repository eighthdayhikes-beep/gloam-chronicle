import test from 'node:test';
import assert from 'node:assert/strict';
import {referenceGroups,sheetOverview} from '../src/capture/sheet-reference.ts';
import {CaptureStore} from '../src/desktop/store.ts';

const navigation='ACTIONS SPELLS INVENTORY FEATURES & TRAITS BACKGROUND NOTES EXTRAS';
const header='Fixture MANAGE Level 5 Ability Scores STRENGTH + 2 14 14 PASSIVE PERCEPTION 11 PASSIVE INVESTIGATION 12 PASSIVE INSIGHT Skills PROF MOD SKILL BONUS STR Athletics + 5 WIS Animal Handling − 1 DEX Stealth + 0';

test('Legacy snapshots expose skills and passive checks and remove repeated navigation from references',()=>{
  const text=header+' '+navigation+' Spells CANTRIP Ember 1 action 1ST LEVEL Veil 1 action';
  assert.deepEqual(sheetOverview(text),{
    skills:[{name:'Animal Handling',ability:'WIS',bonus:-1},{name:'Athletics',ability:'STR',bonus:5},{name:'Stealth',ability:'DEX',bonus:0}],
    passives:[{name:'Perception',score:14},{name:'Investigation',score:11},{name:'Insight',score:12}]
  });
  assert.deepEqual(referenceGroups('SPELLS',text),[
    {title:'CANTRIP',text:'Ember 1 action'},{title:'1ST LEVEL',text:'Veil 1 action'}
  ]);
});

test('Reference groups preserve new line breaks and unmatched evidence',()=>{
  const text=navigation.replaceAll(' ','\n')+'\nFeatures & Traits\nALL\nCLASS FEATURES\nSPECIES TRAITS\nFEATS\nCLASS FEATURES\nRally\nOnce a day.\nFEATS\nAlert';
  assert.deepEqual(referenceGroups('FEATURES & TRAITS',text),[
    {title:'CLASS FEATURES',text:'Rally\nOnce a day.'},{title:'FEATS',text:'Alert'}
  ]);
  assert.deepEqual(referenceGroups('INVENTORY','Traveler’s pack with a map'),[{title:'',text:'Traveler’s pack with a map'}]);
  assert.deepEqual(sheetOverview('Skills not available'),{skills:[],passives:[]});
});

test('Preserving capture line breaks does not create a duplicate observation',()=>{
  const store=new CaptureStore(':memory:');
  try{
    const capture={url:'https://www.dndbeyond.com/characters/1732',section:'SPELLS',observedAt:Date.now()};
    const text=header+' '+navigation+' Spells CANTRIP Ember';
    store.ingest({...capture,text});
    store.ingest({...capture,observedAt:capture.observedAt+1,text:text.replace('CANTRIP Ember','CANTRIP\nEmber')});
    assert.equal(store.workspace('summary').totalEvents,1);
    assert.match(store.workspace('party','1732').character!.sections.SPELLS.text,/CANTRIP\nEmber/);
  }finally{store.close();}
});
