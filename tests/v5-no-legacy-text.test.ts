import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';

// Gloam Chronicle V5 is the app now: no on-screen text about V4, Brave, previews or experiments.
const legacy=/\bV4\b|\bBrave\b|\bpreview\b|\bexperiment(?:al)?\b|\bBeyond20\b|\bv3\.9\b|\bprototype\b/i;
test('UI text never mentions V4, Brave, preview or experiment',()=>{
  const dir=new URL('../src/ui/',import.meta.url);
  const offenders:string[]=[];
  for(const file of readdirSync(dir).filter(f=>/\.(tsx|html)$/.test(f))){
    const source=readFileSync(new URL(file,dir),'utf8')
      .replace(/className=(?:"[^"]*"|\{[^}]*\})/g,'')   // CSS class names are not shown
      .replace(/^import .*$/gm,'')
      .replace(/\/\/.*$/gm,'').replace(/\/\*[\s\S]*?\*\//g,'');
    source.split('\n').forEach((line,i)=>{if(legacy.test(line))offenders.push(file+':'+(i+1)+': '+line.trim().slice(0,120));});
  }
  assert.deepEqual(offenders,[],'legacy wording found:\n'+offenders.join('\n'));
});
test('Brave pairing hooks and extension packaging are gone',()=>{
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  const preload=readFileSync(new URL('../src/desktop/preload.ts',import.meta.url),'utf8');
  assert.equal(/copy-pairing|extension-folder/.test(main+preload),false);
  const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
  assert.equal(JSON.stringify(pkg.build.extraResources).includes('extension'),false);
  assert.equal(pkg.scripts.package.includes('build-browser-host'),false);
});
