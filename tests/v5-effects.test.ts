import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolveEffectsLevel,readEffectsLevel,writeEffectsLevel,EFFECTS_KEY,EFFECTS_LEVELS,EFFECTS_LABELS} from '../src/ui/effects.ts';
test('resolveEffectsLevel defaults to full and accepts the three levels',()=>{
  assert.equal(resolveEffectsLevel(null),'full');
  assert.equal(resolveEffectsLevel(undefined),'full');
  assert.equal(resolveEffectsLevel('subtle'),'subtle');
  assert.equal(resolveEffectsLevel('off'),'off');
  assert.equal(resolveEffectsLevel('FULL'),'full');
  assert.equal(resolveEffectsLevel('on'),'full');
  assert.equal(resolveEffectsLevel('banana'),'full');
  assert.deepEqual([...EFFECTS_LEVELS],['off','subtle','full']);
  assert.deepEqual(EFFECTS_LABELS,{off:'Off',subtle:'Subtle',full:'Full'});
});
test('readEffectsLevel ignores the legacy motion key and survives storage failures',()=>{
  assert.equal(readEffectsLevel({getItem:k=>k==='ravenloft-v5-motion'?'off':null}),'full');
  assert.equal(readEffectsLevel({getItem:k=>k===EFFECTS_KEY?'subtle':null}),'subtle');
  assert.equal(readEffectsLevel({getItem:()=>{throw new Error('denied');}}),'full');
  assert.equal(readEffectsLevel(null),'full');
});
test('writeEffectsLevel stores the level and swallows errors',()=>{
  assert.doesNotThrow(()=>writeEffectsLevel({setItem:()=>{throw new Error('quota');}},'off'));
  assert.doesNotThrow(()=>writeEffectsLevel(null,'off'));
  const calls:string[][]=[];
  writeEffectsLevel({setItem:(k,v)=>{calls.push([k,v]);}},'off');
  assert.deepEqual(calls,[[EFFECTS_KEY,'off']]);
});
test('app.tsx no longer keys effects off the OS reduced-motion setting or legacy key',()=>{
  const src=readFileSync('src/ui/app.tsx','utf8');
  assert.ok(!src.includes('prefers-reduced-motion'));
  assert.ok(!src.includes('ravenloft-v5-motion'));
});
