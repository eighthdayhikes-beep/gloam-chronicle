import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,readdirSync,statSync} from 'node:fs';
import path from 'node:path';

// V5 design system: one token palette, shared component rules, a bundled display font.
const STYLES='src/ui/styles';
const stripComments=(css:string)=>css.replace(/\/\*[\s\S]*?\*\//g,'');
function cssFiles(dir:string):string[]{
  if(!existsSync(dir))return [];
  return readdirSync(dir).flatMap(name=>{
    const full=path.join(dir,name);
    return statSync(full).isDirectory()?cssFiles(full):name.endsWith('.css')?[full]:[];
  });
}
const rel=(file:string)=>path.relative(STYLES,file).split(path.sep).join('/');
const sheets=()=>cssFiles(STYLES).map(file=>({name:rel(file),css:stripComments(readFileSync(file,'utf8'))}));
const HEX=/#[0-9a-f]{3,8}\b/gi;
const TAB_SHEETS=['tabs/dashboard.css','tabs/prep.css','tabs/party.css','tabs/campaign.css','tabs/tabletop.css','tabs/bard.css',
  'tabs/activity.css','tabs/connection.css','tabs/reader.css'];
const indexImports=()=>[...stripComments(readFileSync(path.join(STYLES,'index.css'),'utf8')).matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)]
  .map(match=>match[1].replace(/^\.\//,''));

test('the old monolithic style.css is gone and app.tsx imports the style index',()=>{
  assert.equal(existsSync('src/ui/style.css'),false);
  assert.ok(existsSync(path.join(STYLES,'index.css')),'src/ui/styles/index.css exists');
  assert.match(readFileSync('src/ui/app.tsx','utf8'),/import '\.\/styles\/index\.css';/);
});

test('hex colours live only in tokens.css, which keeps the palette to at most 60 values',()=>{
  const all=sheets();
  assert.ok(all.length>=9,'expected the split style sheets');
  for(const {name,css} of all){
    if(name==='tokens.css')continue;
    assert.deepEqual(css.match(HEX)||[],[],name+' must use tokens instead of hex literals');
  }
  const tokens=all.find(sheet=>sheet.name==='tokens.css');
  assert.ok(tokens,'tokens.css exists');
  const distinct=new Set((tokens.css.match(HEX)||[]).map(hex=>hex.toLowerCase()));
  assert.ok(distinct.size>0&&distinct.size<=60,'tokens.css declares '+distinct.size+' distinct hex values');
});

test('!important is reserved for effects.css',()=>{
  assert.ok(sheets().length>=9,'expected the split style sheets');
  for(const {name,css} of sheets()){
    if(name==='effects.css')continue;
    assert.equal(/!\s*important/i.test(css),false,name+' uses !important');
  }
});

test('no style sheet reaches a remote host',()=>{
  assert.ok(sheets().length>=9,'expected the split style sheets');
  for(const {name,css} of sheets()){
    assert.equal(/url\(\s*['"]?\s*(https?:)?\/\//i.test(css),false,name+' references a remote url()');
    assert.equal(/@import\s+url\(/i.test(css),false,name+' uses @import url(');
    assert.equal(/@import\s+['"]\s*(https?:)?\/\//i.test(css),false,name+' imports a remote sheet');
  }
});

test('index.css only imports, in cascade order: tokens, base, components, shell, effects, then tabs',()=>{
  const css=stripComments(readFileSync(path.join(STYLES,'index.css'),'utf8'));
  const imports=[...css.matchAll(/@import\s+['"]([^'"]+)['"]\s*;/g)].map(match=>match[1].replace(/^\.\//,''));
  assert.equal(css.replace(/@import\s+['"][^'"]+['"]\s*;/g,'').trim(),'','index.css contains only @import statements');
  assert.deepEqual(imports.slice(0,5),['tokens.css','base.css','components.css','shell.css','effects.css']);
  const tabs=imports.slice(5);
  assert.ok(tabs.length>=4,'tab sheets are imported');
  for(const tab of tabs)assert.match(tab,/^tabs\/[a-z0-9-]+\.css$/);
  for(const tab of TAB_SHEETS)assert.ok(tabs.includes(tab),tab+' imported');
  for(const file of imports)assert.ok(existsSync(path.join(STYLES,file)),file+' exists');
});

test('tokens.css defines the shared token set with Cinzel as the display face',()=>{
  const css=stripComments(readFileSync(path.join(STYLES,'tokens.css'),'utf8'));
  const names=['canvas','surface','surface-raised','surface-sunken','ink','ink-muted','ink-faint','blood','blood-bright','gold','gold-dim',
    'success','caution','danger','border','border-strong','radius-s','radius-m','radius-l','space-1','space-2','space-3','space-4','space-5',
    'space-6','space-7','space-8','shadow-1','shadow-2','focus','font-display','font-body','font-read','text-xs','text-s','text-m','text-l',
    'text-xl','text-2xl','text-3xl'];
  for(const name of names)assert.match(css,new RegExp('--rl-'+name+'\\s*:'),'--rl-'+name+' defined');
  assert.match(css,/--rl-font-display\s*:[^;]*Cinzel/);
  assert.match(css,/--rl-radius-m\s*:\s*8px/);
  assert.match(css,/--rl-text-m\s*:\s*15px/);
  for(const {name,css:sheet} of sheets())
    assert.equal(/var\(--(surface|surface-deep|canvas|border|ink|muted|brass|v5-[a-z-]+)\b/.test(sheet),false,name+' still uses a pre-token variable');
});

test('components.css carries the shared selector lists and display headings',()=>{
  const css=stripComments(readFileSync(path.join(STYLES,'components.css'),'utf8')).replace(/\s+/g,'');
  const panel='.detail,.empty,.dashboard-panel,.metric,.codex-results,.codex-detail,.party-roster,.sheet-placeholder,.v5-capture-log,.v5-ddb-side,.event';
  const primary='.primary-action,.dashboard-actions button:first-child,.v5-recap-panel .buttons>button:first-child,.v5-ddb .buttons>button:first-child,.v5-table-intro .buttons>button:first-child';
  for(const list of [panel,primary,'.v5-danger-outline','input:not([type=checkbox]):not([type=radio]),select,textarea'])
    assert.ok(css.includes(list.replace(/\s+/g,'')),'components.css includes '+list);
  assert.ok(/h1,h2,\.brand\{[^}]*font-family:var\(--rl-font-display\)/.test(css),'h1,h2,.brand use --rl-font-display');
});

test('the build bundles Cinzel locally into dist/ui',t=>{
  if(!existsSync('dist/ui/app.css')){t.skip('dist/ui/app.css absent: run npm run build');return;}
  const files=readdirSync('dist/ui');
  assert.ok(files.some(name=>name.endsWith('.woff2')),'a .woff2 font file is emitted');
  const css=readFileSync('dist/ui/app.css','utf8');
  assert.match(css,/font-family:\s?"Cinzel"/);
  assert.equal(css.includes('https://'),false,'bundled CSS has no https:// reference');
});

test('legacy.css is gone and every tab sheet listed in index.css exists',()=>{
  assert.equal(existsSync(path.join(STYLES,'tabs/legacy.css')),false,'tabs/legacy.css must be deleted');
  const imports=indexImports();
  assert.equal(imports.includes('tabs/legacy.css'),false,'index.css must not import tabs/legacy.css');
  for(const tab of TAB_SHEETS)assert.ok(imports.includes(tab),tab+' imported by index.css');
  for(const file of imports.filter(file=>file.startsWith('tabs/')))assert.ok(existsSync(path.join(STYLES,file)),file+' exists');
  // Bard's generic rules (labels, textareas, .buttons) must precede the recap/reader rules that refine them.
  assert.ok(imports.indexOf('tabs/bard.css')<imports.indexOf('tabs/reader.css'),'bard.css is imported before reader.css');
});

test('no specificity stopgaps remain: #rl-legacy is gone from every sheet',()=>{
  for(const file of cssFiles(STYLES))assert.equal(readFileSync(file,'utf8').includes('rl-legacy'),false,rel(file)+' still uses #rl-legacy');
});

test('every sheet uses tokens instead of rgba() literals',()=>{
  for(const {name,css} of sheets()){
    assert.equal(/rgba\(/i.test(css),false,name+' uses an rgba() literal');
  }
});

test('the player reader honours prefers-reduced-motion inside the quiet room only',()=>{
  const css=stripComments(readFileSync(path.join(STYLES,'tabs/reader.css'),'utf8')).replace(/\s+/g,'');
  const block=css.match(/@media\(prefers-reduced-motion:reduce\)\{((?:[^{}]*\{[^}]*\})*)\}/);
  assert.ok(block,'reader.css has a prefers-reduced-motion: reduce block');
  const rules=[...block[1].matchAll(/([^{}]+)\{([^}]*)\}/g)].map(match=>({selectors:match[1].split(','),body:match[2]}));
  assert.ok(rules.length>0);
  for(const {selectors} of rules)for(const selector of selectors)
    assert.match(selector,/^(body\.v5-reader-open|\.v5-reading-)/,'reduced-motion rule is scoped to the reader: '+selector);
  const has=(selector:string,declaration:RegExp)=>rules.some(rule=>rule.selectors.includes(selector)&&declaration.test(rule.body));
  assert.ok(has('body.v5-reader-open',/scroll-behavior:auto/),'body.v5-reader-open gets scroll-behavior:auto');
  assert.ok(has('.v5-reading-bodyp',/opacity:1/)&&has('.v5-reading-bodyp',/transition:none/),'.v5-reading-body p gets opacity:1;transition:none');
});

test('.sheet-reference is a shared panel and party.css no longer restyles it',()=>{
  const components=stripComments(readFileSync(path.join(STYLES,'components.css'),'utf8')).replace(/\s+/g,'');
  const panel=components.match(/(\.detail,\.empty,[^{]*)\{/);
  assert.ok(panel&&panel[1].split(',').includes('.sheet-reference'),'.sheet-reference is in the panel selector list');
  const party=stripComments(readFileSync(path.join(STYLES,'tabs/party.css'),'utf8')).replace(/\s+/g,'');
  const own=[...party.matchAll(/(?:^|\})\.sheet-reference\{([^}]*)\}/g)].map(match=>match[1]).join(';');
  for(const property of ['background','border','border-radius','box-shadow'])
    assert.equal(new RegExp('(^|;)'+property+':').test(own),false,'party.css .sheet-reference still sets '+property);
});

test('Cinzel is declared woff2-only from the local Fontsource files',()=>{
  const css=stripComments(readFileSync(path.join(STYLES,'tokens.css'),'utf8'));
  assert.equal(/@import\s+['"]@fontsource/.test(css),false,'Fontsource CSS entry points pull in .woff fallbacks');
  const faces=[...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(match=>match[1]);
  assert.ok(faces.length>=2,'@font-face rules for Cinzel 400 and 700');
  for(const face of faces){
    assert.match(face,/font-family:\s*['"]Cinzel['"]/);
    assert.match(face,/unicode-range:/);
    const urls=[...face.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map(match=>match[1]);
    assert.ok(urls.length>0);
    for(const url of urls)assert.match(url,/^@fontsource\/cinzel\/files\/cinzel-latin(-ext)?-(400|700)-normal\.woff2$/);
    assert.equal(/\.woff['")]/.test(face),false,'no .woff fallback');
  }
  for(const weight of ['400','700'])
    assert.ok(faces.some(face=>new RegExp('font-weight:\s*'+weight).test(face)&&face.includes('cinzel-latin-'+weight+'-normal.woff2')),'latin '+weight+' face');
});

test('the build ships no .woff fallbacks in dist/ui',t=>{
  if(!existsSync('dist/ui/app.css')){t.skip('dist/ui/app.css absent: run npm run build');return;}
  assert.deepEqual(readdirSync('dist/ui').filter(name=>name.endsWith('.woff')),[]);
  assert.equal(/\.woff['")]/.test(readFileSync('dist/ui/app.css','utf8')),false,'bundled CSS references a .woff file');
});

// ----- Effects gating: the selector forms effects.css promises are checked here. -----
type Rule={selectors:string[];body:string;atRules:string[];file:string};
/** Leaf style rules with their enclosing at-rule preludes; @keyframes bodies are skipped. */
function leafRules(file:string,css:string):Rule[]{
  const rules:Rule[]=[];
  const stack:string[]=[];
  let buffer='';
  for(const char of css){
    if(char==='{'){stack.push(buffer.trim());buffer='';continue;}
    if(char==='}'){
      const prelude=stack.pop()??'';
      const parents=stack.slice();
      if(!prelude.startsWith('@')&&!parents.some(parent=>/^@(-webkit-)?keyframes/.test(parent)))
        rules.push({selectors:splitSelectors(prelude),body:buffer.trim(),atRules:parents,file});
      buffer='';continue;
    }
    if(char===';'&&stack.length===0){buffer='';continue;}
    buffer+=char;
  }
  return rules;
}
/** Split a selector list on commas outside parentheses and brackets. */
function splitSelectors(prelude:string):string[]{
  const out:string[]=[];let depth=0,current='';
  for(const char of prelude){
    if(char==='('||char==='[')depth++;
    if(char===')'||char===']')depth--;
    if(char===','&&depth===0){out.push(current.trim());current='';continue;}
    current+=char;
  }
  if(current.trim())out.push(current.trim());
  return out.map(selector=>selector.replace(/\s+/g,' '));
}
const allRules=()=>sheets().flatMap(({name,css})=>leafRules(name,css));
const declarations=(body:string)=>body.split(';').map(part=>part.trim()).filter(Boolean).map(part=>{
  const at=part.indexOf(':');return {property:part.slice(0,at).trim().toLowerCase(),value:part.slice(at+1).trim().toLowerCase()};
});
const AMBIENT='html[data-effects="full"]';
const MOTION='html:is([data-effects="subtle"],[data-effects="full"])';

test('the leaf-rule parser sees nested @media rules and skips @keyframes steps',()=>{
  const rules=leafRules('x.css','a,b:is(.c,.d){color:red}@media(max-width:9px){e{animation:x 1s}}@keyframes k{from{opacity:0}to{opacity:1}}');
  assert.deepEqual(rules.map(rule=>rule.selectors),[['a','b:is(.c,.d)'],['e']]);
  assert.deepEqual(rules[1].atRules,['@media(max-width:9px)']);
});

test('every animation is gated by an effects level: ambient at Full, transitions and reactive moments at Subtle and Full',()=>{
  const animated=allRules().filter(rule=>declarations(rule.body).some(({property,value})=>
    (property==='animation'||property==='animation-name')&&!/^none\s*(!\s*important)?$/.test(value)));
  assert.ok(animated.length>=20,'expected the effects layer to animate ('+animated.length+' rules)');
  for(const rule of animated)for(const selector of rule.selectors)
    assert.ok(selector.startsWith(AMBIENT+' ')||selector.startsWith(AMBIENT+':')||selector.startsWith(MOTION+' ')||selector.startsWith(MOTION+':'),
      rule.file+': animated selector is not gated by an effects level: '+selector);
});

test('animations move only transform and opacity',()=>{
  let seen=0;
  for(const {name,css} of sheets()){
    for(const match of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)){
      for(const step of match[2].matchAll(/\{([^}]*)\}/g))for(const {property} of declarations(step[1]))
        assert.ok(['transform','opacity'].includes(property),name+' @keyframes '+match[1]+' animates '+property);
      seen++;
    }
  }
  assert.ok(seen>=10,'expected to inspect the effects keyframes ('+seen+')');
});

test('effects.css pauses every element and pseudo-element while idle',()=>{
  const rules=leafRules('effects.css',stripComments(readFileSync(path.join(STYLES,'effects.css'),'utf8')));
  const idle=rules.filter(rule=>/animation-play-state:\s*paused\s*!\s*important/.test(rule.body));
  const selectors=idle.flatMap(rule=>rule.selectors);
  for(const wanted of ['html[data-idle] *','html[data-idle] *::before','html[data-idle] *::after'])
    assert.ok(selectors.includes(wanted),'idle pause covers '+wanted);
  // Only one-shot content entrances may keep running while idle; nothing continuous.
  const running=rules.filter(rule=>/animation-play-state:\s*running/.test(rule.body)).flatMap(rule=>rule.selectors).join(' ');
  for(const entrance of ['.v5-reading-room','.v5-content.v5-page-enter','.dashboard-feed article','.v5-capture-list li'])
    assert.ok(running.includes(entrance),'content entrance '+entrance+' finishes while idle');
  for(const continuous of ['v5-atmosphere','v5-ember','v5-fog','status-dot','main::','data-recording','brand','nav','dashboard-hero','body::before'])
    assert.equal(running.includes(continuous),false,'continuous effect '+continuous+' must stay paused while idle');
  // Finite reactive moments (<=1.8s) and their pseudo-elements finish while idle too: data-idle is set whenever
  // the window is unfocused, which is normal at the table.
  const runningSelectors=rules.filter(rule=>/animation-play-state:\s*running/.test(rule.body)).flatMap(rule=>rule.selectors);
  for(const reactive of ['.v5-capture-log.v5-roll-flash::before','.hp-track:has(>.hp-fill.hp-hit)','.v5-sheet-hpbar.hp-hit','.party-overview-bar.hp-hit',
    '.hp-track:has(>.hp-fill.hp-hit)::after','.v5-sheet-hpbar.hp-hit::after','.party-overview-bar.hp-hit::after',
    '.dashboard-feed article::before','.v5-capture-list li:not(.v5-capture-empty)::before','.palette-backdrop::before'])
    assert.ok(runningSelectors.includes('html[data-idle] '+reactive),'reactive moment '+reactive+' finishes while idle');
  // Every exempted animation is finite.
  for(const selector of runningSelectors){
    const base=selector.replace(/^html\[data-idle\] /,'');
    for(const rule of rules)if(/animation:[^;]*infinite/.test(rule.body)&&rule.selectors.some(s=>s.endsWith(' '+base)))
      assert.fail('idle exemption '+selector+' covers an infinite animation');
  }
});

test('effects.css pauses everything behind the reader but not the reader itself',()=>{
  const rules=leafRules('effects.css',stripComments(readFileSync(path.join(STYLES,'effects.css'),'utf8')));
  const paused=rules.filter(rule=>/animation-play-state:\s*paused\s*!\s*important/.test(rule.body)).flatMap(rule=>rule.selectors);
  const behind='body.v5-reader-open :is(aside,main) :not(.v5-reading-room,.v5-reading-room *,:has(.v5-reading-room))';
  const layers='body.v5-reader-open :is(aside,main) :not(.v5-reading-room,.v5-reading-room *)';
  for(const wanted of [behind,layers+'::before',layers+'::after'])assert.ok(paused.includes(wanted),'reader pauses '+wanted);
});

test('effects.css keeps the reader a quiet room and the embedded views free of the front atmosphere',()=>{
  const rules=leafRules('effects.css',stripComments(readFileSync(path.join(STYLES,'effects.css'),'utf8')));
  const hides=(selector:string)=>rules.some(rule=>rule.selectors.includes(selector)&&/display:\s*none/.test(rule.body));
  assert.ok(hides('body.v5-reader-open .v5-atmosphere'),'reader hides the atmosphere');
  assert.ok(hides('body.v5-reader-open main::before')&&hides('body.v5-reader-open main::after'),'reader hides the tab scene');
  for(const view of ['Tabletop','Connection'])
    assert.ok(hides('html:has(main[data-view="'+view+'"]) .v5-atmosphere.front'),view+' hides .v5-atmosphere.front');
});

test('per-tab scenes, the page veil and the reactive moments are all present',()=>{
  const rules=allRules();
  const selectors=rules.flatMap(rule=>rule.selectors);
  const has=(fragment:string)=>selectors.some(selector=>selector.includes(fragment));
  for(const view of ['Bard','Tabletop','Prep','Campaign','Party'])assert.ok(has('main[data-view="'+view+'"]'),view+' scene');
  for(const fragment of ['.v5-content.v5-page-enter::before','.bard-workspace[data-recording="1"]','.v5-roll-flash','.hp-hit',
    '.dashboard-feed article','.v5-capture-list li','.status-dot.status-active::after','.party-overview-card','.palette-backdrop'])
    assert.ok(has(fragment),'flair rule for '+fragment);
  const palette=rules.find(rule=>rule.selectors.some(selector=>selector.endsWith(' .palette-backdrop'))&&/animation:/.test(rule.body));
  assert.ok(palette&&!/v5ReaderIn/.test(palette.body),'the palette has its own open-bloom keyframe');
  assert.match(readFileSync(path.join(STYLES,'effects.css'),'utf8'),/@keyframes v5ReaderIn\{from\{opacity:0\}to\{opacity:1\}\}/,'reader keyframe unchanged');
  // The Subtle level allows exactly one continuous animation: the status heartbeat.
  const infinite=rules.filter(rule=>/animation:[^;]*infinite/.test(rule.body));
  for(const rule of infinite)for(const selector of rule.selectors)
    if(selector.startsWith(MOTION))assert.match(selector,/\.status-dot\.status-active::after$/,'continuous animation at Subtle: '+selector);
});
