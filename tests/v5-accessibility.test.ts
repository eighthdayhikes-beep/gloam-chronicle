import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildSync} from 'esbuild';
import {EFFECTS_KEY,readEffectsLevel,resolveEffectsLevel} from '../src/ui/effects.ts';

// Accessibility of the shell (live region, focus after a palette jump, focus rings,
// reduced motion, contrast). The TSX is bundled with esbuild and rendered to static markup.

const STYLES='src/ui/styles';
const stripComments=(css:string)=>css.replace(/\/\*[\s\S]*?\*\//g,'');
const read=(file:string)=>readFileSync(file,'utf8');

// ----- Effects default: Full whatever the OS reports -----
test('the default effects level is Full whatever the OS reports; an explicit saved choice wins',()=>{
  assert.equal(resolveEffectsLevel(null),'full');
  assert.equal(resolveEffectsLevel('banana'),'full');
  assert.equal(readEffectsLevel(null),'full');
  for(const level of ['off','subtle','full'] as const)assert.equal(readEffectsLevel({getItem:k=>k===EFFECTS_KEY?level:null}),level);
  const effects=read('src/ui/effects.ts');
  assert.equal(/reduced-motion|matchMedia/.test(effects),false,'effects.ts does not consult the OS');
});
test('app.tsx reads the level without the OS and saves only the GM\'s own choice',()=>{
  const app=read('src/ui/app.tsx');
  assert.match(app,/useState<EffectsLevel>\(\(\)=>readEffectsLevel\(window\.localStorage\)\)/);
  assert.match(app,/const setEffects=\(level:EffectsLevel\)=>\{writeEffectsLevel\(window\.localStorage,level\);setEffectsLevel\(level\);\};/);
  assert.match(app,/useEffect\(\(\)=>\{document\.documentElement\.dataset\.effects=effects;\},\[effects\]\);/,'the level effect only reflects the level');
  assert.equal((app.match(/writeEffectsLevel\(/g)||[]).length,1,'the level is written only by setEffects');
  assert.equal(/reduced-motion|REDUCED_MOTION/.test(app),false);
});

// ----- Reduced motion: at Subtle, moving moments become instant -----
type Rule={selectors:string[];body:string;atRules:string[]};
function leafRules(css:string):Rule[]{
  const rules:Rule[]=[];const stack:string[]=[];let buffer='';
  for(const char of css){
    if(char==='{'){stack.push(buffer.trim());buffer='';continue;}
    if(char==='}'){
      const prelude=stack.pop()??'';const parents=stack.slice();
      if(!prelude.startsWith('@')&&!parents.some(parent=>/^@keyframes/.test(parent)))rules.push({selectors:split(prelude),body:buffer.trim(),atRules:parents});
      buffer='';continue;
    }
    if(char===';'&&stack.length===0){buffer='';continue;}
    buffer+=char;
  }
  return rules;
}
function split(prelude:string){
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
const MOTION='html:is([data-effects="subtle"],[data-effects="full"]) ';
const SUBTLE='html[data-effects="subtle"] ';
const REDUCE='@media(prefers-reduced-motion:reduce)';
test('under reduced motion every moving Subtle animation and transform becomes instant; opacity fades stay',()=>{
  const css=stripComments(read(path.join(STYLES,'effects.css')));
  const moving=new Set<string>();
  for(const match of css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^}]*\})*)\s*\}/g))if(/transform\s*:/.test(match[2]))moving.add(match[1]);
  assert.ok(moving.has('v5Enter')&&moving.has('v5HpJolt')&&!moving.has('v5ReaderIn')&&!moving.has('v5Heartbeat'));
  const rules=leafRules(css);
  const reduced=rules.filter(rule=>rule.atRules.includes(REDUCE));
  assert.ok(reduced.length>0,'effects.css has a reduced-motion block');
  for(const rule of reduced)for(const selector of rule.selectors)assert.ok(selector.startsWith(SUBTLE),'reduced-motion rule is scoped to Subtle: '+selector);
  const overrides=(target:string,declaration:RegExp)=>reduced.some(rule=>rule.selectors.includes(SUBTLE+target)&&declaration.test(rule.body));
  let checked=0;
  for(const rule of rules.filter(rule=>!rule.atRules.includes(REDUCE)))for(const selector of rule.selectors){
    if(!selector.startsWith(MOTION))continue;
    const target=selector.slice(MOTION.length);
    const animation=/(?:^|;)\s*animation\s*:\s*([\w-]+)/.exec(rule.body);
    if(animation&&moving.has(animation[1])){checked++;assert.ok(overrides(target,/animation\s*:\s*none/),'reduced motion keeps the moving '+animation[1]+' on '+target);}
    if(/(?:^|;)\s*transform\s*:/.test(rule.body)){checked++;assert.ok(overrides(target,/transform\s*:\s*none/),'reduced motion keeps the transform on '+target);}
  }
  assert.ok(checked>=12,'expected to check the moving Subtle moments ('+checked+')');
  // Full (the default) is not touched: it stays Full whatever the OS reports.
  for(const rule of reduced)for(const selector of rule.selectors)assert.equal(selector.includes('data-effects="full"'),false);
});

// ----- Focus rings -----
test('every focusable element has a visible focus ring and no sheet removes one without a :focus-visible replacement',()=>{
  const base=stripComments(read(path.join(STYLES,'base.css')));
  for(const element of ['button','input','select','textarea','a','summary','[tabindex="-1"]'])
    assert.ok(new RegExp('(^|[,}\\s])'+element.replace(/[[\]"-]/g,'\\$&')+':focus-visible[,{]').test(base),element+' has a focus ring in base.css');
  assert.match(base,/:focus-visible\{outline:2px solid var\(--rl-focus\);outline-offset:3px\}/);
  const files=['base.css','components.css','shell.css','effects.css','tabs/bard.css','tabs/reader.css','tabs/party.css','tabs/dashboard.css',
    'tabs/campaign.css','tabs/prep.css','tabs/tabletop.css','tabs/activity.css','tabs/connection.css'];
  const all=files.flatMap(file=>leafRules(stripComments(read(path.join(STYLES,file)))));
  for(const rule of all)if(/outline\s*:\s*(none|0)\b/.test(rule.body))for(const selector of rule.selectors){
    if(selector.includes(':focus:not(:focus-visible)'))continue;
    const root=selector.replace(/:focus(-visible)?$/,'');
    assert.ok(all.some(other=>other.selectors.includes(root+':focus-visible')&&/outline\s*:\s*2px/.test(other.body)),'outline removed without a :focus-visible ring: '+selector);
  }
  // Every element made focusable with tabIndex={0} has its own ring.
  for(const [file,klass] of [['bard.tsx','bard-entries'],['player-recap.tsx','v5-reading-body'],['recap-evidence.tsx','v5-evidence-page']] as const){
    assert.match(read('src/ui/'+file),new RegExp('className="[^"]*'+klass+'[^"]*"[^>]*tabIndex=\\{0\\}|tabIndex=\\{0\\}[^>]*className="[^"]*'+klass));
    assert.ok(all.some(rule=>rule.selectors.some(selector=>selector.endsWith('.'+klass+':focus-visible'))),klass+' has a :focus-visible ring');
  }
});

// ----- Rendered header: persistent live region and a focusable heading -----
async function loadShell(){
  const dir=mkdtempSync(path.join(os.tmpdir(),'v5-a11y-'));
  const out=path.join(dir,'shell.mjs');
  const result=buildSync({stdin:{contents:"export * from './src/ui/shell.tsx';export {renderToStaticMarkup} from 'react-dom/server';export {createElement} from 'react';",
    resolveDir:process.cwd(),loader:'tsx'},bundle:true,format:'esm',platform:'node',write:false,logLevel:'silent',jsx:'transform',
    banner:{js:"import {createRequire as __v5Require} from 'node:module';const require=__v5Require(import.meta.url);"}});
  writeFileSync(out,result.outputFiles[0].text);
  try{return await import(pathToFileURL(out).href);}finally{rmSync(dir,{recursive:true,force:true});}
}
test('the header keeps one persistent status live region and a programmatically focusable h1',async()=>{
  const shell=await loadShell();
  const render=(notice:string)=>shell.renderToStaticMarkup(shell.createElement(shell.WorkspaceHeader,{view:'Bard',loaded:true,problem:'',receiverError:'',
    partyCount:7,totalEvents:3,effects:'subtle',setEffects(){},backup:async()=>{},notice}));
  const empty=render('');
  const saved=render('Backup saved');
  assert.match(empty,/<p role="status" aria-live="polite" class="notice notice-idle"><\/p>/,'the live region is mounted while empty');
  assert.match(saved,/<p role="status" aria-live="polite" class="notice">Backup saved<\/p>/);
  assert.equal((saved.match(/role="status"/g)||[]).length,1);
  assert.match(empty,/<h1 tabindex="-1">Bard<\/h1>/,'h1 text is exactly the view name and focusable by script only');
  assert.match(empty,/<button data-level="subtle" aria-pressed="true">Subtle<\/button>/,'the header shows the current level');
  assert.match(empty,/<button data-level="full" aria-pressed="false">Full<\/button>/);
  const css=stripComments(read(path.join(STYLES,'components.css')));
  assert.match(css,/\.notice\.notice-idle\{padding:0;margin:0;border:0;background:none\}/,'an empty live region takes no space');
});
test('a palette jump focuses the new heading after the palette returns focus to its opener',()=>{
  const app=read('src/ui/app.tsx');
  assert.match(app,/openView:name=>\{openView\(name\);setHeadingFocus\(n=>n\+1\);\}/);
  assert.match(app,/openCharacter:id=>\{setSelected\(id\);openView\('Party'\);setHeadingFocus\(n=>n\+1\);\}/);
  assert.match(app,/useEffect\(\(\)=>\{if\(headingFocus\)heading\.current\?\.focus\(\{preventScroll:true\}\);\},\[headingFocus\]\);/);
  assert.match(app,/headingRef=\{heading\}/);
  assert.match(read('src/ui/shell.tsx'),/<h1 ref=\{props\.headingRef\} tabIndex=\{-1\}>\{props\.view\}<\/h1>/);
  // The palette closes before it runs a command, so close and the jump land in one commit (cleanup, then the focus effect).
  assert.match(read('src/ui/command-palette.tsx'),/close\(\);\s*command\.run\(\);/);
  assert.match(app,/setNotice\(''\);\/\/ a repeated message/);
});

// ----- 200% text scaling: the shell reflows instead of clipping -----
test('the sticky header and its controls wrap rather than clip at large text sizes',()=>{
  const shell=stripComments(read(path.join(STYLES,'shell.css')));
  const rule=(selector:string)=>leafRules(shell).filter(r=>r.selectors.includes(selector)&&!r.atRules.length).map(r=>r.body).join(';');
  assert.match(rule('.workspace-header'),/flex-wrap:wrap/);
  assert.match(rule('.workspace-header'),/min-height:57px/);
  assert.doesNotMatch(rule('.workspace-header'),/(^|;)\s*(height|max-height)\s*:/,'header height is never fixed');
  assert.match(rule('.status-strip'),/flex-wrap:wrap/);
  assert.match(rule('.v5-header-actions'),/flex-wrap:wrap/);
  assert.doesNotMatch(rule('.v5-header-actions>button'),/(^|;)\s*(height|max-height)\s*:/);
  assert.match(rule('aside'),/overflow-y:auto/,'the sidebar scrolls when its content outgrows the window');
});
