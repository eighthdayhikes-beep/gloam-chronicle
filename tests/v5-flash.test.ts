import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {hpDropped,newestChanged} from '../src/ui/use-flash.ts';

// Reactive moments fire on change only: never on first load, never on healing or a repeat of the same roll.
test('hpDropped is true only when a known HP value falls',()=>{
  assert.equal(hpDropped(undefined,10),false);
  assert.equal(hpDropped(10,10),false);
  assert.equal(hpDropped(10,4),true);
  assert.equal(hpDropped(4,10),false);
  assert.equal(hpDropped(1,0),true);
  assert.equal(hpDropped(Number.NaN,3),false);
  assert.equal(hpDropped(3,Number.NaN),false);
});

test('newestChanged ignores the first load and repeats',()=>{
  assert.equal(newestChanged(undefined,'a'),false);
  assert.equal(newestChanged('a','a'),false);
  assert.equal(newestChanged('a','b'),true);
  assert.equal(newestChanged('a',undefined),false);
  assert.equal(newestChanged('','a'),true,'an empty but loaded log flashes on its first roll');
});

test('the reactive hooks are wired into Bard, Tabletop, Dashboard and Party',()=>{
  const bard=readFileSync('src/ui/bard.tsx','utf8');
  assert.match(bard,/<div className="bard-workspace" data-recording=\{managed\?\.state==='recording'\?'1':undefined\}>/);
  const tabletop=readFileSync('src/ui/tabletop-v5.tsx','utf8');
  assert.match(tabletop,/newestChanged\(/);
  assert.match(tabletop,/v5-roll-flash/);
  for(const file of ['src/ui/dashboard.tsx','src/ui/party.tsx']){
    const source=readFileSync(file,'utf8');
    assert.match(source,/useHpHits\(/,file+' tracks HP drops');
    assert.match(source,/hp-hit/,file+' marks the bar that took damage');
  }
});
