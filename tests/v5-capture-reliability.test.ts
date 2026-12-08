import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {BardBotController} from '../src/desktop/bardbot-control.ts';
const require=createRequire(import.meta.url);

// Synthetic only: temp folders, a fake bot script, no Discord and no real data.
test('Voice diagnostics record a fixed stop reason and never free text',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'rl5-diag-'));
  process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR=dir;
  try{
    const {event,cause}=require('../voice/diagnostics.cjs');
    event('VOICE_STOPPED',undefined,'roster-changed');
    event('VOICE_STOPPED',undefined,'Player Bob said something private');
    event('JOIN_COMMAND_FAILED',Object.assign(Error('Capture stopped')),cause(Error('Capture stopped')));
    const lines=readFileSync(path.join(dir,'bardbot-events.log'),'utf8').trim().split('\n');
    assert.match(lines[0],/ VOICE_STOPPED reason=roster-changed$/);
    assert.match(lines[1],/ VOICE_STOPPED$/,'unknown reasons are dropped');
    assert.match(lines[2],/ JOIN_COMMAND_FAILED Error UNKNOWN reason=capture-stopped$/);
    assert.equal(cause(Error('some unexpected library message')),'unspecified');
    assert.equal(cause(Object.assign(Error('x'),{name:'AbortError'})),'aborted');
  }finally{delete process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR;rmSync(dir,{recursive:true,force:true});}
});

// gap: ms between status lines. Tests that look between two lines need a wide gap on slow CI hosts.
function fakeBot(lines:object[],gap=30){
  const dir=mkdtempSync(path.join(tmpdir(),'rl5-bard-'));
  // Synthetic IDs only; the public build also needs the Discord application ID before it starts.
  writeFileSync(path.join(dir,'config.json'),JSON.stringify({guildId:'222222222222222222',gmUserId:'111111111111111111',botTokenEncrypted:'eA==',applicationId:'333333333333333333'}));
  const script=path.join(dir,'bot.cjs');
  writeFileSync(script,`const out=${JSON.stringify(lines.map(l=>JSON.stringify(l)))};
let i=0;const next=()=>{if(i<out.length){process.stdout.write(out[i++]+'\\n');setTimeout(next,${gap});}};next();
process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`);
  const crypt={getSelectedStorageBackend:()=>'gnome_libsecret' as const,isEncryptionAvailable:()=>true,encryptString:(v:string)=>Buffer.from(v),decryptString:()=>'t'.repeat(40)};
  return {dir,controller:new BardBotController(dir,script,crypt,process.execPath,()=>{},()=>({endpoint:'http://127.0.0.1:1',diagnosticsDir:dir}))};
}
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

test('A stop while recording stays visible with its time and reason after later idle updates',async()=>{
  const {dir,controller}=fakeBot([
    {type:'bardbot-status',state:'idle',issue:''},
    {type:'bardbot-status',state:'recording',issue:''},
    {type:'bardbot-status',state:'idle',issue:'roster-changed'},
    {type:'bardbot-status',state:'idle',issue:''}
  ]);
  try{
    controller.start();
    await wait(600);
    const status=controller.status();
    assert.equal(status.state,'idle');
    assert.equal(status.lastStop?.issue,'roster-changed');
    assert.match(status.lastStop!.message,/joined or left the voice channel/);
    assert.ok(Date.now()-status.lastStop!.at<5000);
  }finally{controller.stop();await wait(200);rmSync(dir,{recursive:true,force:true});}
});

test('Recording again clears the stop notice; an idle bot that never recorded shows none',async()=>{
  const {dir,controller}=fakeBot([
    {type:'bardbot-status',state:'idle',issue:'gm-not-in-voice'},
    {type:'bardbot-status',state:'connecting',issue:''},
    {type:'bardbot-status',state:'idle',issue:'join-failed'},
    {type:'bardbot-status',state:'connecting',issue:''},
    {type:'bardbot-status',state:'recording',issue:''}
  ],400);
  try{
    controller.start();
    await wait(200);// at most the first line (a pre-join hint) can have arrived
    assert.equal(controller.status().lastStop,null,'a pre-join hint is not a capture stop');
    for(let i=0;i<60&&controller.status().state!=='recording';i++)await wait(100);
    assert.equal(controller.status().state,'recording');
    assert.equal(controller.status().lastStop,null);
  }finally{controller.stop();await wait(200);rmSync(dir,{recursive:true,force:true});}
});

test('Speech-model artifacts are dropped: echoed vocabulary and CJK filler',(t)=>{
  // Windows: 'python' as before. posix: stock Debian/Ubuntu/Fedora ship only python3, so try it first.
  const python=(process.platform==='win32'?['python']:['python3','python']).find(cmd=>spawnSync(cmd,['-c','print(1)'],{encoding:'utf8'}).status===0);
  if(!python){t.skip('python unavailable');return;}
  const worker=path.resolve(import.meta.dirname,'../voice/asr-qwen.py');
  const code=`import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('asr',sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
cases=["Vocabulary (proper nouns): Thessa Brightwater, Old Mother Grell.","嗯。","嗯嗯。","Okay.","I cast Guiding Bolt on Old Mother Grell."]
print(json.dumps([m.clean_output(c) for c in cases]))`;
  const run=spawnSync(python,['-I','-c',code,worker],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  assert.deepEqual(JSON.parse(run.stdout.trim().split('\n').at(-1)!),['','','','Okay.','I cast Guiding Bolt on Old Mother Grell.']);
});
