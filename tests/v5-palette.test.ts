import test from 'node:test';
import assert from 'node:assert/strict';
import {buildCommands,filterCommands,type PaletteContext} from '../src/ui/palette-commands.ts';

function stub(characters:{id:string;name:string}[]=[]){
  const calls:string[]=[];
  const ctx:PaletteContext={
    openView:view=>calls.push('view:'+view),
    characters,
    openCharacter:id=>calls.push('char:'+id),
    backup:()=>calls.push('backup'),
    openRoll20:()=>calls.push('roll20'),
    setEffects:level=>calls.push('effects:'+level)
  };
  return {ctx,calls};
}

test('buildCommands offers every view, backup, Roll20 and the three effects levels',()=>{
  const ids=buildCommands(stub().ctx).map(c=>c.id);
  for(const view of ['Dashboard','Prep','Party','Campaign','Tabletop','Bard','Activity','Connection'])assert.ok(ids.includes('go:'+view),view);
  for(const id of ['action:backup','action:roll20','effects:off','effects:subtle','effects:full'])assert.ok(ids.includes(id),id);
  assert.equal(ids.filter(id=>id.startsWith('go:')).length,8);
});

test('labels follow the contract and never offer risky actions',()=>{
  const commands=buildCommands(stub([{id:'c1',name:'Ada'}]).ctx);
  assert.equal(commands.find(c=>c.id==='go:Bard')?.label,'Go to Bard');
  assert.equal(commands.find(c=>c.id==='action:backup')?.label,'Save backup');
  assert.equal(commands.find(c=>c.id==='action:roll20')?.label,'Open Roll20 in your browser');
  assert.equal(commands.find(c=>c.id==='effects:subtle')?.label,'Effects: Subtle');
  for(const command of commands)assert.doesNotMatch(command.label,/record|arm|consent|archive|delete|post|send|publish|brave/i,command.label);
});

test('party commands come from the supplied characters only',()=>{
  assert.equal(buildCommands(stub([]).ctx).some(c=>c.group==='Party'),false);
  const {ctx,calls}=stub([{id:'c1',name:"O'Brien 🦇"}]);
  const party=buildCommands(ctx).filter(c=>c.group==='Party');
  assert.equal(party.length,1);
  assert.equal(party[0].label,"O'Brien 🦇");
  assert.equal(party[0].id,'party:c1');
  party[0].run();
  assert.deepEqual(calls,['char:c1']);
});

test('commands run their context callbacks',()=>{
  const {ctx,calls}=stub();
  const commands=buildCommands(ctx);
  commands.find(c=>c.id==='go:Prep')!.run();
  commands.find(c=>c.id==='effects:subtle')!.run();
  commands.find(c=>c.id==='action:backup')!.run();
  commands.find(c=>c.id==='action:roll20')!.run();
  assert.deepEqual(calls,['view:Prep','effects:subtle','backup','roll20']);
});

test('filterCommands trims, lowercases, ranks and treats the query literally',()=>{
  const commands=buildCommands(stub([{id:'c1',name:'Bardo'}]).ctx);
  assert.equal(filterCommands(commands,'').length,commands.length);
  assert.deepEqual(filterCommands(commands,'   ').map(c=>c.id),commands.map(c=>c.id));
  assert.equal(filterCommands(commands,'bard')[0].id,'party:c1','label starting with the query ranks first');
  assert.equal(filterCommands(buildCommands(stub().ctx),'bard')[0].id,'go:Bard');
  assert.deepEqual(filterCommands(commands,'zzzz'),[]);
  assert.deepEqual(filterCommands(commands,'(.*'),[]);
  assert.equal(filterCommands(commands,'  BACKUP ')[0].id,'action:backup');
  assert.equal(filterCommands(commands,'sbkp')[0].id,'action:backup','subsequence match');
});

// Wiring in the shell (static: the TSX itself is exercised by the packaged smoke).
test('the shell handles a failed Roll20 browser launch with a notice',async()=>{
  const {readFileSync}=await import('node:fs');
  const app=readFileSync(new URL('../src/ui/app.tsx',import.meta.url),'utf8');
  assert.match(app,/openRoll20:\(\)=>\{void window\.ravenloft\.openRoll20\(\)\.catch\(\(\)=>setNotice\('Could not open Roll20\.'\)\);\}/);
});
test('the palette keeps keyboard focus in its input and parks the embedded views while open',async()=>{
  const {readFileSync}=await import('node:fs');
  const read=(file:string)=>readFileSync(new URL('../src/ui/'+file,import.meta.url),'utf8');
  const palette=read('command-palette.tsx');
  assert.match(palette,/onMouseDown=\{event=>\{if\(event\.target!==input\.current\)event\.preventDefault\(\);\}\}/,'non-input clicks keep focus in the input');
  assert.match(palette,/window\.addEventListener\('keydown',onEscape\)/,'window-level Escape while open');
  const app=read('app.tsx');
  assert.match(app,/<TabletopV5 obscured=\{paletteOpen\}\/>/);
  assert.match(app,/<DndBeyondPanel obscured=\{paletteOpen\}\/>/);
  assert.match(read('tabletop-v5.tsx'),/v5Roll20Park\(\)/);
  assert.match(read('dndbeyond-v5.tsx'),/obscured/);
});
