import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {VIEWS,NAV_GROUPS,RAIL_KEY,isView,readRail,writeRail} from '../src/ui/navigation.ts';

// The new frame: grouped navigation over the same eight views, glyphs that never add text.
test('NAV_GROUPS lists every view exactly once',()=>{
  const grouped=NAV_GROUPS.flatMap(group=>[...group.views]);
  assert.equal(grouped.length,8);
  assert.equal(new Set(grouped).size,8);
  assert.deepEqual([...grouped].sort(),[...VIEWS].sort());
  assert.deepEqual([...VIEWS],['Dashboard','Prep','Party','Campaign','Tabletop','Bard','Activity','Connection']);
});

test('navigation groups keep their labels and order',()=>{
  assert.deepEqual(NAV_GROUPS.map(group=>group.label),['At the table','Between sessions','Setup']);
  assert.deepEqual(NAV_GROUPS.map(group=>[...group.views]),[['Dashboard','Tabletop','Bard','Party'],['Prep','Campaign','Activity'],['Connection']]);
  assert.equal(RAIL_KEY,'ravenloft-v5-rail');
});

test('isView accepts exact view names only',()=>{
  assert.equal(isView('Bard'),true);
  assert.equal(isView('Connection'),true);
  assert.equal(isView('bard'),false);
  assert.equal(isView('__proto__'),false);
  assert.equal(isView('constructor'),false);
  assert.equal(isView(''),false);
});

test('rail preference persists under RAIL_KEY and survives storage failures',()=>{
  assert.equal(readRail({getItem:key=>key===RAIL_KEY?'1':null}),true);
  assert.equal(readRail({getItem:()=>'0'}),false);
  assert.equal(readRail({getItem:()=>null}),false);
  assert.equal(readRail({getItem:()=>{throw new Error('denied');}}),false);
  assert.equal(readRail(null),false);
  const calls:string[][]=[];
  writeRail({setItem:(key,value)=>{calls.push([key,value]);}},true);
  writeRail({setItem:(key,value)=>{calls.push([key,value]);}},false);
  assert.deepEqual(calls,[[RAIL_KEY,'1'],[RAIL_KEY,'0']]);
  assert.doesNotThrow(()=>writeRail({setItem:()=>{throw new Error('quota');}},true));
  assert.doesNotThrow(()=>writeRail(null,true));
});

test('nav glyphs are decorative SVGs with no text',()=>{
  const src=readFileSync('src/ui/shell.tsx','utf8');
  const svgs=[...src.matchAll(/<svg\b[^>]*>/g)].map(match=>match[0]);
  assert.ok(svgs.length>0,'shell.tsx draws inline SVG glyphs');
  for(const svg of svgs)assert.match(svg,/aria-hidden="true"/,'glyph svg is aria-hidden: '+svg);
  assert.equal(/<title/i.test(src),false,'glyphs must not carry <title>');
  assert.equal(/<text\b/i.test(src),false,'glyphs must not carry <text>');
  assert.match(src,/<nav aria-label="Campaign workspace">/);
});

test('app.tsx takes its views from navigation.ts and adds no Ctrl+K listener yet',()=>{
  const src=readFileSync('src/ui/app.tsx','utf8');
  assert.match(src,/from '\.\/navigation\.ts'/);
  assert.equal(/const views\s*=/.test(src),false,'views moved to navigation.ts');
  assert.match(src,/<main data-view=\{view\}/);
});

// P3: the stacked (<=760px) layout must not be undone by a later unconditional rule.
test('shell.css: the <=760px stacked layout is the last word on the sidebar position',()=>{
  const css=readFileSync('src/ui/styles/shell.css','utf8').replace(/\/\*[\s\S]*?\*\//g,'');
  // Walk top-level blocks in order, recording each rule that positions the sidebar.
  const hits:{media:string;value:string}[]=[];
  let i=0;
  while(i<css.length){
    const open=css.indexOf('{',i);if(open<0)break;
    const prelude=css.slice(i,open).trim();
    let depth=1,j=open+1;
    while(j<css.length&&depth){if(css[j]==='{')depth++;else if(css[j]==='}')depth--;j++;}
    const body=css.slice(open+1,j-1);
    const rules=prelude.startsWith('@media')?[...body.matchAll(/([^{}]+)\{([^}]*)\}/g)].map(m=>[m[1].trim(),m[2]]):[[prelude,body]];
    for(const [selector,declarations] of rules){
      // Only rules whose subject is the sidebar itself (aside, aside.rail, …), not its descendants.
      if(!selector.split(',').some(part=>/(^|[\s>])aside(\.[\w-]+|\[[^\]]+\])*$/.test(part.trim())))continue;
      const position=declarations.match(/(?:^|;)\s*position\s*:\s*([a-z]+)/);
      if(position)hits.push({media:prelude.startsWith('@media')?prelude.replace(/\s+/g,''):'',value:position[1]});
    }
    i=j;
  }
  assert.ok(hits.some(hit=>hit.value==='fixed'||hit.value==='sticky'),'the sidebar is pinned on wide windows');
  const last=hits.at(-1)!;
  assert.match(last.media,/max-width:760px/,'the last sidebar position rule is inside the <=760px query');
  assert.equal(last.value,'relative','stacked sidebar flows with the page (relative keeps its glow inside it)');
});

test('shell.css: forced icon rail below 1100px',()=>{
  const css=readFileSync('src/ui/styles/shell.css','utf8').replace(/\s+/g,'');
  assert.match(css,/@media\(max-width:1099px\)/);
});

test('receiverStatus is tri-state: checking, unavailable or ready',async()=>{
  const {receiverStatus}=await import('../src/ui/navigation.ts');
  assert.deepEqual(receiverStatus({loaded:false,problem:'',receiverError:''}),{tone:'checking',label:'Checking receiver…'});
  assert.deepEqual(receiverStatus({loaded:false,problem:'Local workspace status is unavailable.',receiverError:''}),{tone:'caution',label:'Receiver status unavailable'});
  assert.deepEqual(receiverStatus({loaded:true,problem:'Local workspace status is unavailable.',receiverError:''}),{tone:'caution',label:'Receiver status unavailable'});
  assert.deepEqual(receiverStatus({loaded:true,problem:'',receiverError:'ECONNREFUSED'}),{tone:'caution',label:'Bard receiver unavailable'});
  assert.deepEqual(receiverStatus({loaded:true,problem:'',receiverError:''}),{tone:'active',label:'Bard receiver ready'});
});

test('bard.css gives the session library its padding with enough specificity to win',()=>{
  const css=readFileSync('src/ui/styles/tabs/bard.css','utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\s+/g,'');
  const base=css.indexOf('.bard-workspace>.detail,.bard-controls>.detail{min-width:0;padding:20px}');
  const library=css.indexOf('.bard-workspace>.v5-session-library{padding:12px20px}');
  assert.ok(base>=0&&library>base,'.bard-workspace>.v5-session-library{padding:12px 20px} follows the generic .detail padding rule');
});
