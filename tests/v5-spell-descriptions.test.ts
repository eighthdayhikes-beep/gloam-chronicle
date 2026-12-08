import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {cleanRowName,isContainerRow,spellKey} from '../src/capture/sheet-names.ts';
import {spellOpenProbeSource,spellPaneProbeSource,sanitizeSpellPane,spellsNeedingDescriptions,spellPaneLayoutProbeSource,
  structuredProbeSource,SPELL_DESCRIPTION_MAX_AGE} from '../src/desktop/dndbeyond-security.ts';
import {spellDetailText} from '../src/capture/sheet-names.ts';

test('Glued source text is removed from spell, attack, item and feature names',()=>{
  assert.equal(cleanRowName('Ember Bolt Oath of Ash Spells','Oath of Ash Spells'),'Ember Bolt');
  assert.equal(cleanRowName('Iron Coat Heavy ArmorIron Coat',['Heavy Armor','Iron Coat']),'Iron Coat');
  assert.equal(cleanRowName('Long Blade Melee Weapon Mastery',['Melee Weapon','Mastery']),'Long Blade');
  assert.equal(cleanRowName('Rope Kit LegacyGearAdventuring Gear',['Legacy','Gear','Adventuring Gear']),'Rope Kit');
  assert.equal(cleanRowName('Steady Warriorbr-2024110'),'Steady Warrior');
  assert.equal(cleanRowName('Ember Bolt','Oath of Ash Spells'),'Ember Bolt','an already clean name is unchanged');
  assert.equal(cleanRowName('Faithful Steed','Faithful Steed'),'Faithful Steed','never reduces a name to nothing');
  assert.equal(cleanRowName('  Ember   Bolt '),'Ember Bolt');
  assert.equal(cleanRowName(undefined),'');
});
test('Container headings are not items; spell keys ignore case, quotes, spacing and trailing marks',()=>{
  assert.equal(isContainerRow({name:'EQUIPMENT (10)',meta:[]}),true);
  assert.equal(isContainerRow({name:'BAG OF HOLDING (3)'}),true);
  assert.equal(isContainerRow({name:'Arrows (20)',meta:['Ammunition']}),false);
  assert.equal(isContainerRow({name:'Rope Kit',meta:[]}),false);
  assert.equal(spellKey("Hunter’s  Mark "),spellKey("hunter's mark"));
  assert.equal(spellKey('Pony*'),'pony');
});

/** A tiny fake page: just enough DOM for the in-page scripts, recording every click. */
function fakePage(rows:{name:string;labelHasButton?:boolean;labelInAction?:boolean;ancestors?:string[]}[]){
  const clicks:string[]=[];
  const el=(cls:string,text='',kids:any[]=[],parentCls:string[]=[],id='')=>{
    const node:any={className:cls,innerText:text,textContent:text,kids,
      closest:(sel:string)=>parentCls.some(p=>sel.split(',').some(s=>s.trim()==='.'+p||s.trim()===p))?{}:null,
      querySelector:(sel:string)=>{for(const k of kids){if(sel.split(',').some(s=>s.trim()==='.'+k.className||s.trim()===k.tag))return k;}return null;},
      querySelectorAll:(sel:string)=>kids.filter((k:any)=>sel==='.'+k.className),
      click:()=>clicks.push(cls+':'+text+id)};
    return node;
  };
  const rowEls=rows.map((r,i)=>{
    const inner=r.labelHasButton?[{tag:'button',className:'x'}]:[];
    const label=el('ct-spells-spell__label',r.name,inner,[...(r.labelInAction?['ct-spells-spell__action']:[]),...(r.ancestors||[])],'#'+i);
    const action=el('ct-spells-spell__action','CAST');
    return el('ct-spells-spell','',[action,label]);
  });
  const root=el('root','',rowEls);
  root.querySelectorAll=(sel:string)=>sel==='.ct-spells-spell'?rowEls:[];
  const document={getElementById:(id:string)=>id==='character-tools-target'?root:null};
  const context=vm.createContext({document});
  // JSON round trip: results come from another realm, so compare them as plain data.
  return {clicks,context,run:(code:string)=>JSON.parse(JSON.stringify(vm.runInContext(code,context)))};
}
test('Opening a spell clicks only its name label: never Cast/Use, a control, or a different spell',()=>{
  const page=fakePage([{name:'Ember Bolt'},{name:'Hunter’s Mark'},{name:'Ember Bolt'}]);
  assert.deepEqual(page.run(spellOpenProbeSource("hunter's mark")),{clicked:true});
  assert.deepEqual(page.clicks,['ct-spells-spell__label:Hunter’s Mark#1']);
  assert.deepEqual(page.run(spellOpenProbeSource('Ember Bolt')),{clicked:true});
  assert.deepEqual(page.clicks,['ct-spells-spell__label:Hunter’s Mark#1','ct-spells-spell__label:Ember Bolt#0'],'only the first matching row is clicked');
  assert.deepEqual(page.run(spellOpenProbeSource('Nonexistent')),{clicked:false,reason:'not-found'});
  assert.deepEqual(page.run(spellOpenProbeSource('')),{clicked:false,reason:'no-name'});
  assert.equal(page.clicks.length,2);
  const unsafe=fakePage([{name:'Ember Bolt',labelHasButton:true}]);
  assert.deepEqual(unsafe.run(spellOpenProbeSource('Ember Bolt')),{clicked:false,reason:'unsafe'});
  const inAction=fakePage([{name:'Ember Bolt',labelInAction:true}]);
  assert.deepEqual(inAction.run(spellOpenProbeSource('Ember Bolt')),{clicked:false,reason:'unsafe'});
  assert.deepEqual([...unsafe.clicks,...inAction.clicks],[]);
  for(const wrapper of ['a','button','[role=button]','label','[contenteditable]']){
    const wrapped=fakePage([{name:'Ember Bolt',ancestors:[wrapper]}]);
    assert.deepEqual(wrapped.run(spellOpenProbeSource('Ember Bolt')),{clicked:false,reason:'unsafe'},wrapper);
    assert.deepEqual(wrapped.clicks,[],wrapper);
  }
  assert.deepEqual(fakePage([]).run(spellOpenProbeSource('x')),{clicked:false,reason:'not-found'});
});
test('Spell names are passed to the page as data, never as code',()=>{
  const page=fakePage([{name:'Ember Bolt'}]);
  for(const evil of ['"); globalThis.pwned=1; ("','`${globalThis.pwned=1}`',"'); globalThis.pwned=1; ('",' x</script>'])
    assert.deepEqual(page.run(spellOpenProbeSource(evil)),{clicked:false,reason:'not-found'},evil);
  assert.equal(page.clicks.length,0);
  assert.equal((page.context as any).pwned,undefined,'nothing in a name ever runs');
  assert.equal(spellOpenProbeSource(42 as any).includes('const want=key("")'),true);
});
test('Spell scripts are read-only apart from the one name click',()=>{
  const open=spellOpenProbeSource('Ember Bolt');
  assert.equal((open.match(/\.click\(\)/g)||[]).length,1);
  assert.match(open,/label\.click\(\)/);
  for(const src of [open,spellPaneProbeSource(),spellPaneLayoutProbeSource()])
    assert.equal(/\.value\s*=|submit\(|dispatchEvent|fetch\(|XMLHttpRequest|localStorage|document\.cookie|postMessage|sendInputEvent|insertText|execCommand/.test(src),false);
  for(const src of [spellPaneProbeSource(),spellPaneLayoutProbeSource()])assert.equal(/\.click\(/.test(src),false);
  const layout=spellPaneLayoutProbeSource();
  assert.equal(layout.includes("getElementById('character-tools-target')"),false,'records the spell panel, not the sheet');
  assert.equal(/innerText|textContent\b(?!\))/.test(layout.replace(/n\.textContent/g,'')),false,'structure only, never text');
  assert.equal(/\.click\(/.test(structuredProbeSource('SPELLS')),false,'the row reader still never clicks');
  const sync=readFileSync(new URL('../src/desktop/dndbeyond-sync.ts',import.meta.url),'utf8');
  assert.equal(/\.click\(|sendInputEvent|insertText/.test(sync),false,'main process never clicks or types itself');
});
test('A spell panel is accepted only when it shows the spell that was clicked',()=>{
  const panel={open:true,heading:'Ember Bolt',school:'1st Level Evocation',props:[['Casting Time','1 Action'],['Range/Area','60 ft.'],['bad']],
    description:'A mote of synthetic flame streaks toward a creature.\u0000',full:'Ember Bolt\n1st Level Evocation\nCasting Time\n1 Action'};
  const read=sanitizeSpellPane(panel,'Ember Bolt',1000)!;
  assert.equal(read.text,'A mote of synthetic flame streaks toward a creature.');
  assert.deepEqual(read.props,[['Casting Time','1 Action'],['Range/Area','60 ft.']]);
  assert.equal(read.school,'1st Level Evocation');
  assert.equal(read.at,1000);
  assert.equal(sanitizeSpellPane({...panel,heading:'Frost Mote',full:'Frost Mote\n…'},'Ember Bolt'),null,'stale panel for another spell');
  assert.equal(sanitizeSpellPane({open:false},'Ember Bolt'),null);
  assert.equal(sanitizeSpellPane(null,'Ember Bolt'),null);
  assert.equal(sanitizeSpellPane({...panel,description:'',full:'Ember Bolt'},'Ember Bolt'),null,'no description text');
  const fallback=sanitizeSpellPane({open:true,heading:'',props:[['Range/Area','60 ft.']],description:'',
    full:'Ember Bolt\nRange/Area\n60 ft.\nA mote of synthetic flame streaks toward a creature.\nAt Higher Levels. More motes.'},'Ember Bolt')!;
  assert.equal(fallback.text,'A mote of synthetic flame streaks toward a creature.\nAt Higher Levels. More motes.','heading and properties are not repeated');
  assert.equal(sanitizeSpellPane({...panel,heading:'Hunter’s Mark'},"Hunter's Mark")?.name,"Hunter's Mark");
  assert.equal(sanitizeSpellPane({...panel,description:'x'.repeat(20000)},'Ember Bolt')!.text.length,8000);
});
test('Only unique spells without a fresh description are opened, at most the limit',()=>{
  const now=10*SPELL_DESCRIPTION_MAX_AGE;
  const names=['Ember Bolt','ember bolt','Frost Mote','Old Ward','Hunter’s Mark',"Hunter's Mark",''];
  const cached={'frost mote':{at:now-1000},'old ward':{at:now-SPELL_DESCRIPTION_MAX_AGE-1}};
  assert.deepEqual(spellsNeedingDescriptions(names,cached,now),['Ember Bolt','Old Ward','Hunter’s Mark']);
  assert.deepEqual(spellsNeedingDescriptions(names,cached,now,1),['Ember Bolt']);
  assert.deepEqual(spellsNeedingDescriptions([],{},now),[]);
});
test('Spell descriptions are stored per character, merged, bounded and kept across sheet refreshes',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-spelldesc-'));
  try{
    const store=new CaptureStore(path.join(dir,'c.sqlite'));
    const text='Fixture MANAGE Level 3 Ability Scores 15 PASSIVE PERCEPTION 11 PASSIVE INVESTIGATION 12 PASSIVE INSIGHT Skills STR Athletics + 5 ACTIONS SPELLS INVENTORY FEATURES & TRAITS BACKGROUND NOTES EXTRAS Spells CANTRIP Ember';
    const url='https://www.dndbeyond.com/characters/4242';
    assert.deepEqual(store.spellDescriptions('4242'),{});
    store.ingest({url,text,section:'SPELLS',observedAt:Date.now()-5000});
    const entry=(name:string,at=1)=>({name,school:'Cantrip',props:[['Range','60 ft.']] as [string,string][],text:'Synthetic text for '+name,at});
    assert.equal(store.setSpellDescriptions('4242',[entry('Ember Bolt'),entry(''),{...entry('Blank'),text:''}]),true);
    assert.equal(store.setSpellDescriptions('4242',[entry('Hunter’s Mark')]),true);
    let saved=store.spellDescriptions('4242');
    assert.deepEqual(Object.keys(saved).sort(),["ember bolt","hunter's mark"]);
    assert.equal(saved['ember bolt'].text,'Synthetic text for Ember Bolt');
    store.setStructuredSection('4242','SPELLS',{section:'SPELLS',levels:[]});
    store.ingest({url,text:text+' 1st',section:'SPELLS',observedAt:Date.now()});
    assert.equal(Object.keys(store.spellDescriptions('4242')).length,2,'kept across a text and a structured refresh');
    store.setSpellDescriptions('4242',Array.from({length:320},(_,i)=>entry('Spell '+i,100+i)));
    saved=store.spellDescriptions('4242');
    assert.equal(Object.keys(saved).length,300);
    assert.equal('ember bolt' in saved,false,'oldest dropped first');
    assert.equal(store.setSpellDescriptions('9999',[entry('X')]),false);
    assert.throws(()=>store.setSpellDescriptions('x',[]));
    assert.deepEqual(store.spellDescriptions('nope'),{});
    store.close();
  }finally{try{rmSync(dir,{recursive:true,force:true});}catch{}}
});
test('The spell drawer shows the description, the panel properties and the source',()=>{
  const row={name:'Ember Bolt',meta:'Oath of Ash Spells',time:'1A',range:'60ft.',hit:'',effect:'1d6',notes:'V/S'};
  const withText=spellDetailText(row,{school:'Cantrip Evocation',props:[['Casting Time','1 Action'],['Range/Area','60 ft.']],text:'A mote of synthetic flame.'});
  assert.equal(withText,'Oath of Ash Spells · Cantrip Evocation\nCasting Time: 1 Action\nRange/Area: 60 ft.\n\nA mote of synthetic flame.');
  const without=spellDetailText(row,undefined);
  assert.match(without,/^Oath of Ash Spells\nCasting time: 1A\nRange: 60ft\.\nEffect: 1d6\nV\/S\n\nNo description yet\./);
});
