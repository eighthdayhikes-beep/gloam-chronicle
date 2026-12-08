import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {isPaletteShortcut,PALETTE_SHORTCUT_CHANNEL} from '../src/desktop/embed-shortcut.ts';

const key=(over:Record<string,unknown>)=>({type:'keyDown',key:'k',control:true,meta:false,alt:false,shift:false,isAutoRepeat:false,...over});

test('Ctrl+K (or Cmd+K) inside an embedded page is the palette shortcut',()=>{
  assert.equal(isPaletteShortcut(key({})),true);
  assert.equal(isPaletteShortcut(key({key:'K'})),true);
  assert.equal(isPaletteShortcut(key({control:false,meta:true})),true);
});
test('everything else typed into Roll20 or D&D Beyond passes through untouched',()=>{
  assert.equal(isPaletteShortcut(key({type:'keyUp'})),false,'only key-down');
  assert.equal(isPaletteShortcut(key({control:false})),false,'plain k is typing');
  assert.equal(isPaletteShortcut(key({key:'j'})),false);
  assert.equal(isPaletteShortcut(key({shift:true})),false,'Ctrl+Shift+K stays the page\'s');
  assert.equal(isPaletteShortcut(key({alt:true})),false);
  assert.equal(isPaletteShortcut(key({isAutoRepeat:true})),false,'holding the keys does not flicker the palette');
  assert.equal(isPaletteShortcut(null),false);
  assert.equal(isPaletteShortcut({}),false);
});
test('the shortcut is forwarded only to Gloam Chronicle\'s own window, never into the embedded page',()=>{
  for(const file of ['roll20-preview.ts','dndbeyond-sync.ts']){
    const src=readFileSync(new URL('../src/desktop/'+file,import.meta.url),'utf8');
    assert.match(src,/forwardPaletteShortcut\(/,file+' must forward the shortcut');
  }
  const helper=readFileSync(new URL('../src/desktop/embed-shortcut.ts',import.meta.url),'utf8');
  assert.match(helper,/const target=window\(\);[\s\S]*target\.webContents\.send\(PALETTE_SHORTCUT_CHANNEL\)/,'sent to the Gloam Chronicle window');
  assert.equal(/contents\.send\(|executeJavaScript|insertText|sendInputEvent/.test(helper),false,'nothing is sent or typed into the remote page');
  const preload=readFileSync(new URL('../src/desktop/preload.ts',import.meta.url),'utf8');
  assert.ok(preload.includes(`'${PALETTE_SHORTCUT_CHANNEL}'`),'preload listens on the same channel');
});
