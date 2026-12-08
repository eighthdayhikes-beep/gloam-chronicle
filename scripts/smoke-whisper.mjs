import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {createRequire} from 'node:module';
// Python resolver shared with the bot (Linux port task 4): win32 unchanged; posix absolute WHISPER_PYTHON
// or <XDG data>/Ravenloft/voice-python/bin/python3.
const {whisperPython}=createRequire(import.meta.url)('../voice/platform-dirs.cjs');
const transcriber=path.resolve(import.meta.dirname,'../voice/transcriber.py');

const root=await mkdtemp(path.join(tmpdir(),'ravenloft-synthetic-whisper-'));
let child;
let exited;
const timeout=AbortSignal.timeout(90000);
try{
  const wave=path.join(root,'synthetic.wav');
  // Synthesize a known phrase directly to a temporary WAV without using a microphone.
  if(process.platform==='win32')execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',[
    'Add-Type -AssemblyName System.Speech',
    '$voice=[System.Speech.Synthesis.SpeechSynthesizer]::new()',
    'try {$voice.SetOutputToWaveFile($env:RAVENLOFT_SMOKE_WAVE); $voice.Speak("The village lantern shines tonight.")} finally {$voice.Dispose()}'
  ].join('; ')],{windowsHide:true,env:{...process.env,RAVENLOFT_SMOKE_WAVE:wave},stdio:'ignore',timeout:20000});
  // Linux/macOS: espeak-ng writes the same phrase to a RIFF WAV (transcriber.py accepts any RIFF WAV).
  else execFileSync('espeak-ng',['-v','en-us','-s','145','-w',wave,'The village lantern shines tonight.'],{stdio:'ignore',timeout:20000});
  const payload=await readFile(wave);
  const python=whisperPython(process.env,process.platform);
  if(!python)throw Error('No Whisper Python found: set WHISPER_PYTHON to an absolute path (voice/README.md)');
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^DISCORD_|^RAVENLOFT_BARD_|^ELECTRON_RUN_AS_NODE$/i.test(key)));
  const started=performance.now();
  child=spawn(python,['-u',transcriber],{stdio:['pipe','pipe','ignore'],windowsHide:true,env});
  exited=once(child,'exit');
  exited.catch(()=>{});
  const reader=createInterface({input:child.stdout});
  const frames=reader[Symbol.asyncIterator]();
  const aborted=new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(Error('Offline Whisper smoke timed out')),{once:true}));
  const next=async()=>{
    const frame=await Promise.race([frames.next(),aborted]);
    assert.equal(frame.done,false,'Whisper exited before returning a protocol frame');
    return JSON.parse(frame.value);
  };
  assert.equal((await next()).ready,true,'Offline model did not initialize');
  const startupMs=Math.round(performance.now()-started);
  child.stdin.end(JSON.stringify({kind:'wav',id:'synthetic',data:payload.toString('base64')})+'\n');
  const result=await next();
  assert.equal(result.id,'synthetic');
  assert.equal(result.error,undefined,'Offline Whisper decode failed: '+(result.error||''));
  assert.equal(typeof result.text==='string'&&/village.*lantern/i.test(result.text),true,'Synthetic phrase was not recognized');
  assert.deepEqual(await Promise.race([exited,aborted]),[0,null]);
  console.log(JSON.stringify({offlineModelReady:true,syntheticPhraseRecognized:true,workerExited:true,startupMs}));
}finally{
  if(child?.exitCode===null&&child.signalCode===null)child.kill();
  await exited?.catch(()=>{});
  await rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:100});
}
