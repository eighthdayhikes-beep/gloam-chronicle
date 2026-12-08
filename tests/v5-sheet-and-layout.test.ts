import test from 'node:test';
import assert from 'node:assert/strict';
import {proficiencyBonus,proficiencyMark} from '../src/capture/sheet-reference.ts';
import {sanitizeLayout,layoutProbeSource} from '../src/desktop/dndbeyond-security.ts';

test('Proficiency bonus by level',()=>{
  assert.deepEqual([1,4,5,8,9,13,17,20].map(proficiencyBonus),[2,2,3,3,4,5,6,6]);
  assert.equal(proficiencyBonus(null),null);
});
test('Proficiency marks inferred from bonus vs ability modifier',()=>{
  assert.equal(proficiencyMark(5,3,2),'proficient');
  assert.equal(proficiencyMark(7,3,2),'expertise');
  assert.equal(proficiencyMark(4,3,2),'half');      // Jack of All Trades (+1 at level 1-4)
  assert.equal(proficiencyMark(2,3,2),'none');
  assert.equal(proficiencyMark(null,3,2),'none');
  assert.equal(proficiencyMark(5,null,2),'none');
});
test('Recorded layouts keep only structure: tags, classes, roles, attribute names and text SHAPE',()=>{
  const out=sanitizeLayout({tag:'div',cls:['ct-skills','bad class!','<x>'],role:'grid',attrs:['data-testid','onclick','aria-label'],
    text:{len:5,kind:'words',words:1,raw:'Vorlath'},secret:'Lisette',kids:[{tag:'span',text:{len:2,kind:'number',words:1}},{tag:'SCRIPT>'},'string-child']}) as any;
  assert.deepEqual(out.cls,['ct-skills']);
  assert.deepEqual(out.attrs,['data-testid','aria-label']);
  assert.deepEqual(out.text,{len:5,kind:'words',words:1});
  assert.equal(JSON.stringify(out).includes('Vorlath'),false);
  assert.equal(JSON.stringify(out).includes('Lisette'),false);
  assert.equal(out.kids.length,2);
  assert.equal(out.kids[1].tag,undefined);
});
test('Layout probe script never reads attribute values or text content into the result',()=>{
  const src=layoutProbeSource();
  assert.match(src,/\.map\(a=>a\.name\)/);
  assert.equal(/\.value\b|innerHTML|outerHTML|getAttribute\('(?:title|alt|href|src)'\)/.test(src),false);
  assert.equal(/\.click\(|dispatchEvent|fetch\(/.test(src),false);
});

import path from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {sanitizeStructured,structuredProbeSource} from '../src/desktop/dndbeyond-security.ts';
test('Structured rows are sanitized, stored with their section, and survive a later text refresh',()=>{
  assert.equal(sanitizeStructured({section:'INVENTORY'},'SPELLS'),null,'section must match');
  const clean=sanitizeStructured({section:'SPELLS',levels:[{name:'Cantrip\u0000',spells:[{name:'Ember',bad_key:1,concentration:true}]}],'evil key':1},'SPELLS') as any;
  assert.equal(clean.levels[0].name,'Cantrip');
  assert.equal('bad_key' in clean.levels[0].spells[0],false);
  assert.equal('evil key' in clean,false);
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-struct-'));
  try{
    const store=new CaptureStore(path.join(dir,'c.sqlite'));
    const text='Fixture MANAGE Level 3 Ability Scores 15 PASSIVE PERCEPTION 11 PASSIVE INVESTIGATION 12 PASSIVE INSIGHT Skills STR Athletics + 5 ACTIONS SPELLS INVENTORY FEATURES & TRAITS BACKGROUND NOTES EXTRAS Spells CANTRIP Ember';
    const url='https://www.dndbeyond.com/characters/4242';
    store.ingest({url,text,section:'SPELLS',observedAt:Date.now()-1000});
    assert.equal(store.setStructuredSection('4242','SPELLS',clean),true);
    store.ingest({url,text:text+' 1st',section:'SPELLS',observedAt:Date.now()});
    const sections=JSON.parse((store.db.prepare('SELECT sections FROM characters WHERE id=?').get('4242') as any).sections);
    assert.equal(sections.SPELLS.structured.levels[0].spells[0].name,'Ember','rows kept until the next structured read');
    assert.equal(store.setStructuredSection('9999','SPELLS',clean),false,'unknown character');
    assert.throws(()=>store.setStructuredSection('x','SPELLS',clean));
    store.close();
  }finally{try{rmSync(dir,{recursive:true,force:true});}catch{}}
});
test('Structured reader is read-only',()=>{
  for(const s of ['ACTIONS','SPELLS','INVENTORY','FEATURES & TRAITS']){
    const src=structuredProbeSource(s);
    assert.equal(/\.click\(|dispatchEvent|\.value\s*=|fetch\(|localStorage|document\.cookie/.test(src),false,s);
  }
  assert.match(structuredProbeSource('"; alert(1); "'),/const which="";/);
});
