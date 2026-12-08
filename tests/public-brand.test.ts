import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {defaultProfilePath} from '../src/desktop/platform-paths.ts';

const pkg=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
const text=(file:string)=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
test('public Linux brand shows consistently in package metadata and the UI',()=>{
  assert.equal(pkg.name,'gloam-chronicle');
  assert.equal(pkg.build.productName,'Gloam Chronicle');
  assert.equal(pkg.build.linux.executableName,'gloam-chronicle');
  assert.equal(pkg.desktopName,'gloam-chronicle.desktop');
  assert.match(text('src/ui/index.html'),/<title>Gloam Chronicle<\/title>/);
  assert.match(text('src/ui/shell.tsx'),/brand-text">Gloam Chronicle/);
  assert.match(text('resources/sample-codex.json'),/Gloam Chronicle sample codex/);
});
test('public brand preserves the current Linux profile path without migrating any data',()=>{
  assert.equal(defaultProfilePath('posix',{config:'/home/fixture/.config'}),'/home/fixture/.config/ravenloft-living-chronicle');
});
