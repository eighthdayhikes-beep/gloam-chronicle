import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,readFileSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
const require=createRequire(import.meta.url);
const {acknowledgeJoin,respond}=require('../voice/interaction-response.cjs');

test('Discord /bard-join acknowledges immediately then edits success',async()=>{
  const actions:string[]=[];
  const interaction={
    deferred:false,replied:false,
    deferReply:async()=>{actions.push('defer');interaction.deferred=true;},
    editReply:async(x:any)=>{actions.push('edit:'+x.content);},
    reply:async()=>{throw Error('Should never issue reply after defer');},
    followUp:async()=>{throw Error('Should not follow up')},
  };
  await acknowledgeJoin(interaction);
  assert.deepEqual(actions,['defer']);
  await respond(interaction,'Connected to consented channel');
  assert.deepEqual(actions,['defer','edit:Connected to consented channel']);
  await respond(interaction,'Voice connection failed');
  assert.equal(actions.at(-1),'edit:Voice connection failed');
  await assert.rejects(()=>acknowledgeJoin(interaction),/already acknowledged/);
});

test('Discord command responses before deferral and after reply do not double reply',async()=>{
  const actions:string[]=[];
  const interaction={
    deferred:false,replied:false,
    deferReply:async()=>{actions.push('defer')},
    editReply:async()=>{actions.push('edit')},
    reply:async({content}:any)=>{actions.push('reply:'+content);interaction.replied=true;},
    followUp:async({content}:any)=>{actions.push('followUp:'+content)}
  };
  await respond(interaction,'Consent accepted',true);
  await respond(interaction,'Follow-up',true);
  assert.deepEqual(actions,['reply:Consent accepted','followUp:Follow-up']);
});

test('Local diagnostic journal bounds file size and rejects arbitrary stages, error labels and codes',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'bardbot-diagnostics-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  // Platform-neutral (Linux port): point the journal at the temp folder the way the app does,
  // with an absolute RAVENLOFT_BARD_DIAGNOSTICS_DIR. The fallbacks are covered in v5-platform-paths.
  const prior=process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR;
  process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR=dir;
  const {event,logfile}=require('../voice/diagnostics.cjs');
  if(prior===undefined)delete process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR;
  else process.env.RAVENLOFT_BARD_DIAGNOSTICS_DIR=prior;
  assert.equal(logfile,path.join(dir,'bardbot-events.log'));
  const token='CONFIDENTIAL_DISCORD_TOKEN_SHOULD_NOT_APPEAR';
  const id='987654321098765432';
  const raw=new Error('HTTP error token='+token+' user='+id) as any;
  raw.name=token;
  raw.code=id;
  event('VOICE_CONNECTION_ERROR',raw);
  event(token,raw);
  event('BOT_STARTUP_FAILED',{name:'DiscordAPIError',code:'4009'});
  const lines=readFileSync(logfile,'utf8').trim().split(/\r?\n/);
  assert.equal(lines.length,2);
  assert.match(lines[0],/VOICE_CONNECTION_ERROR UNKNOWN UNKNOWN$/);
  assert.match(lines[1],/BOT_STARTUP_FAILED DiscordAPIError 4009$/);
  assert.doesNotMatch(lines.join('\n'),new RegExp(`${token}|${id}`));
  writeFileSync(logfile,Buffer.alloc(256*1024));
  event('PROCESS_START');
  assert.equal(statSync(logfile+'.previous').size,256*1024);
  assert.match(readFileSync(logfile,'utf8'),/PROCESS_START/);
});
