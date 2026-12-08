import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {runInNewContext} from 'node:vm';
const require=createRequire(import.meta.url);
const {acknowledgeJoin,respond}=require('../voice/interaction-response.cjs');

test('Bard acknowledges a slow join before waiting on model or voice startup',async()=>{
  const calls:string[]=[];
  const interaction:any={
    replied:false,deferred:false,
    deferReply:async()=>{calls.push('defer');interaction.deferred=true;},
    editReply:async({content}:any)=>{calls.push('edit:'+content);},
    reply:async()=>{throw Error('Second initial response invalid after defer');}
  };
  await acknowledgeJoin(interaction);
  calls.push('loading-whisper');
  await Promise.resolve();
  await respond(interaction,'Joined successfully');
  assert.deepEqual(calls,['defer','loading-whisper','edit:Joined successfully']);
  await assert.rejects(()=>acknowledgeJoin(interaction),/already acknowledged/);
});
test('Deferred failures edit existing Discord response rather than replying twice',async()=>{
  const calls:string[]=[];
  const interaction:any={
    deferred:true,replied:false,
    editReply:async({content}:any)=>calls.push('edited:'+content),
    reply:async()=>{throw Error('Duplicate Discord response');}
  };
  await respond(interaction,'Could not join: consent changed',true);
  assert.deepEqual(calls,['edited:Could not join: consent changed']);
});
test('Fast commands still use a single initial response and preserve visibility',async()=>{
  const seen:any[]=[];
  const interaction:any={
    deferred:false,replied:false,
    reply:async(content:any)=>{seen.push(content);interaction.replied=true;},
    followUp:async(content:any)=>seen.push(content)
  };
  await respond(interaction,'Your consent is registered',true);
  await respond(interaction,'Subsequent update',true);
  assert.deepEqual(seen,[{content:'Your consent is registered',ephemeral:true},{content:'Subsequent update',ephemeral:true}]);
});
const source=readFileSync(new URL('../voice/discord-bard.cjs',import.meta.url),'utf8');
// voice/diagnostics.cjs evaluated for a given platform (it reads process.platform at load). Never logs here:
// only cause() and reasons are used, and the folder override points nowhere writable by these tests.
const diagnosticsSource=readFileSync(new URL('../voice/diagnostics.cjs',import.meta.url),'utf8');
function diagnosticsFor(platform:string):{cause:(e:unknown)=>string;reasons:Set<string>}{
  const module={exports:{} as any};
  runInNewContext(diagnosticsSource,{module,exports:module.exports,require:(id:string)=>require(id.startsWith('.')?'../voice/'+id.slice(2):id),
    process:{platform,env:{RAVENLOFT_BARD_DIAGNOSTICS_DIR:'/nonexistent-ravenloft-test'}},Buffer});
  return module.exports;
}


function loadGateway(managed=false,simulateAudio=false,slowRegistration=false,asrProfile?:{engine:string},extraPlayers=0,platform='win32',pythonPresent=true,python='mock'){
  const gm='111111111111111111',guildId='222222222222222222',bot='333333333333333333';
  const player='444444444444444444',destinationId='555555555555555555',outsider='666666666666666666';
  const guild={id:guildId,voiceStates:{cache:new Map([[gm,{id:gm,channelId:'voice'}]])},members:{cache:new Map([[player,{displayName:'Fixture player'}]])}};
  const extraUserCache=new Map<string,object>();
  if(managed)guild.voiceStates.cache.set(player,{id:player,channelId:'voice'});
  if(extraPlayers<0||extraPlayers>12)throw Error('Invalid synthetic roster');
  for(let i=0;i<extraPlayers;i++){
    const id=String(777777777777777777n+BigInt(i));
    guild.voiceStates.cache.set(id,{id,channelId:'voice'});
    guild.members.cache.set(id,{displayName:'Fixture player '+(i+2)});
    extraUserCache.set(id,{});
  }
  const channel={id:'voice',guild,type:2};
  const messages:any[]=[];
  const destination={guildId,type:0,send:async(body:any)=>{
    const message={id:'message-'+messages.length,body,closed:false,async edit(){this.closed=true;}};
    messages.push(message);
    return message;
  }};
  const client=Object.assign(new EventEmitter(),{
    // A destroy() that never settles: shutdown must not depend on it.
    destroy:()=>new Promise<void>(()=>{}),
    login:async()=>{client.emit('clientReady');},user:{id:bot},users:{cache:new Map([[gm,{}],[player,{}],...extraUserCache])},
    guilds:{cache:new Map([[guildId,guild]])},
    channels:{cache:new Map([['voice',channel]]),fetch:async(id:string)=>id===destinationId?destination:null}
  });
  const stages:string[]=[];
  const reasons:string[]=[];
  const workers:any[]=[];
  const connections:any[]=[];
  const reads:string[]=[];
  const submissions:any[]=[];
  const speech=new Map<string,PassThrough>();
  const statuses:any[]=[];
  const timers=new Map<number,()=>void>();
  const exits:number[]=[];
  const fakeProcess=Object.assign(new EventEmitter(),{platform,exit:(code:number)=>{exits.push(code);},stdin:new PassThrough(),stdout:{write:(data:string)=>statuses.push(JSON.parse(data))},env:{
    DISCORD_TOKEN:'synthetic',DISCORD_CLIENT_ID:bot,DISCORD_GUILD_ID:guildId,DISCORD_GM_USER_ID:gm,
    DISCORD_CONSENT_CHANNEL_ID:destinationId,WHISPER_PYTHON:python,ELECTRON_RUN_AS_NODE:'1',
    ...(managed?{RAVENLOFT_BARD_MANAGED:'1'}:{RAVENLOFT_BARD_SESSION_ID:'synthetic-session',RAVENLOFT_BARD_VOICE_TOKEN:'synthetic'})
  }});
  const mocks=new Map<string,unknown>([
    ['node:fs',{existsSync:()=>pythonPresent,...(asrProfile?{readFileSync:()=>JSON.stringify(asrProfile)}:{})}],
    ['node:child_process',{spawn:(_program:unknown,_args:unknown,options:any)=>{
      const child=Object.assign(new EventEmitter(),{
        stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),killed:false,
        kill(){this.killed=true;this.stdout.end();},
        env:options.env,argv:_args
      });
      workers.push(child);
      return child;
    }}],
    ['discord.js',{
      Client:class {constructor(){return client;}},
      GatewayIntentBits:{},
      ChannelType:{GuildText:0,GuildVoice:2},
      SlashCommandBuilder:class {setName(){return this;}setDescription(){return this;}toJSON(){return {};}},
      REST:class {setToken(){return this;}async get(){if(slowRegistration)await new Promise(()=>{});return [];}async post(){}},
      Routes:{applicationGuildCommands:()=>''}
    }],
    ['@discordjs/voice',{
      VoiceConnectionStatus:{Ready:'ready',Destroyed:'destroyed',Disconnected:'disconnected'},
      EndBehaviorType:{AfterSilence:1},
      joinVoiceChannel:()=>{
        const connection=Object.assign(new EventEmitter(),{
          state:{status:'connecting'},receiver:{speaking:new EventEmitter(),subscribe(user:string){
            const stream=new PassThrough();
            speech.set(user,stream);
            return stream;
          }},
          destroy(){this.state.status='destroyed';this.emit('stateChange',null,this.state);}
        });
        connections.push(connection);
        return connection;
      },
      entersState:async(connection:any,_status:string,signal:AbortSignal)=>{
        await new Promise<void>((resolve,reject)=>{
          connection.once('ready',resolve);
          signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
        });
      }
    }],
    ['dotenv',{config:()=>{}}],
    ['@snazzah/davey',{}],
    ['prism-media',{opus:{Decoder:simulateAudio?PassThrough:class {constructor(){throw Error('Missing Opus');}}}}],
    ['./diagnostics.cjs',{event:(stage:string,_error?:unknown,reason?:string)=>{stages.push(stage);if(reason)reasons.push(stage+':'+reason);},cause:diagnosticsFor(platform).cause}]
  ]);
  runInNewContext(source,{
    require:(id:string)=>mocks.get(id)??require(id.startsWith('.')?'../voice/'+id.slice(2):id),
    process:fakeProcess,__dirname:import.meta.dirname,AbortController,AbortSignal,Buffer,
    console:{error(){},log(){}},
    setTimeout:(fn:()=>void,ms:number)=>{timers.set(ms,fn);return {ms,unref(){}};},
    clearTimeout:(timer:{ms:number})=>{timers.delete(timer.ms);},
    fetch:async(url:string,options:RequestInit)=>{
      reads.push(url);
      if(url.endsWith('/bard/transcript'))submissions.push(JSON.parse(options.body as string));
      return {ok:true,json:async()=>({ready:true,ok:true})};
    }
  });
  function command(name:string,onDefer=async()=>{}){
    const messages:string[]=[];
    const interaction={
      commandName:name,guildId,isChatInputCommand:()=>true,user:{id:gm},guild,channel:destination,member:{voice:{channel}},
      replied:false,deferred:false,
      async deferReply(){messages.push('deferred');this.deferred=true;await onDefer();},
      async reply({content}:{content:string}){messages.push(content);},
      async editReply({content}:{content:string}){messages.push(content);}
    };
    return {messages,done:client.listeners('interactionCreate')[0](interaction) as Promise<void>};
  }
  const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
  const modelReady=(worker:any)=>worker.stdout.write('{"ready":true}\n');
  function voiceReady(connection:any){connection.state.status='ready';connection.emit('ready');}
  const send=(type:string,saveAudio=false)=>fakeProcess.stdin.write(JSON.stringify({
    type,sessionId:'00000000-0000-4000-8000-000000000000',armId:'11111111-1111-4111-8111-111111111111',token:'x'.repeat(43),saveAudio
  })+'\n');
  function click(message:any,action:'Consent'|'Withdraw',user:string){
    const replies:string[]=[];
    const interaction={customId:message.body.components[0].components.find((item:any)=>item.label===action).custom_id,
      isButton:()=>true,guildId,channelId:destinationId,message,user:{id:user},
      async reply({content}:{content:string}){replies.push(content);}
    };
    return {replies,done:client.listeners('interactionCreate')[0](interaction) as Promise<void>};
  }
  return {command,tick,modelReady,voiceReady,workers,connections,reads,stages,reasons,timers,client,destination,gm,player,outsider,send,click,messages,statuses,speech,submissions,process:fakeProcess,exits};
}

test('A pending join acknowledges first and rejects parallel joins without spawning a second model',async()=>{
  const g=loadGateway();
  await g.command('bard-consent').done;
  const ack=Promise.withResolvers<void>();
  const join=g.command('bard-join',()=>ack.promise);
  assert.deepEqual(join.messages,['deferred']);
  assert.equal(g.reads.filter(url=>url.includes('/status')).length,0);
  const duplicate=g.command('bard-join');
  await duplicate.done;
  assert.match(duplicate.messages[0],/connecting or connected/);
  ack.resolve();
  await g.tick();
  assert.equal(g.workers.length,1);
  assert.equal(g.workers[0].env.DISCORD_TOKEN,undefined);
  assert.equal(g.workers[0].env.RAVENLOFT_BARD_VOICE_TOKEN,undefined);
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await join.done;
  assert.match(join.messages.at(-1)!,/joined visibly/);
  assert.ok(g.stages.indexOf('JOIN_COMMAND_ACKNOWLEDGED')<g.stages.indexOf('WHISPER_LOADING'));
  // Reusing the bot for a second capture requires new consent and a new model worker.
  await g.command('bard-leave').done;
  const refused=g.command('bard-join');
  await refused.done;
  assert.match(refused.messages.at(-1)!,/individually/);
  await g.command('bard-consent').done;
  const second=g.command('bard-join');
  await g.tick();
  g.modelReady(g.workers[1]);
  await g.tick();
  g.voiceReady(g.connections[1]);
  await second.done;
  assert.match(second.messages.at(-1)!,/joined visibly/);
  await g.command('bard-leave').done;
});

test('Withdrawal during model load cancels the join and allows a later consented attempt',async()=>{
  const g=loadGateway();
  await g.command('bard-consent').done;
  const cancelled=g.command('bard-join');
  await g.tick();
  await g.command('bard-withdraw').done;
  await cancelled.done;
  assert.match(cancelled.messages.at(-1)!,/cancelled/);
  assert.equal(g.workers[0].killed,true);
  assert.equal(g.connections.length,0);
  await g.command('bard-consent').done;
  const next=g.command('bard-join');
  await g.tick();
  assert.equal(g.workers.length,2);
  g.timers.get(60000)!();
  await g.tick();await g.tick();
  // A load timeout is retried exactly once with a fresh worker, then gives up.
  assert.equal(g.workers.length,3);
  g.timers.get(60000)!();
  await next.done;
  assert.equal(g.workers[1].killed,true);
  assert.equal(g.workers[2].killed,true);
  assert.ok(g.stages.includes('WHISPER_LOAD_TIMEOUT'));
  assert.ok(g.stages.includes('ASR_LOAD_RETRY'));
});

test('Roster changes during voice negotiation stop capture and old voice errors cannot stop a new join',async()=>{
  const g=loadGateway();
  await g.command('bard-consent').done;
  const first=g.command('bard-join');
  await g.tick();
  g.modelReady(g.workers[0]);
  await g.tick();
  const old=g.connections[0];
  g.client.emit('voiceStateUpdate',{id:g.gm,channelId:'voice'},{id:g.gm,channelId:'other'});
  await first.done;
  assert.equal(old.state.status,'destroyed');
  await g.command('bard-consent').done;
  const second=g.command('bard-join');
  await g.tick();
  old.emit('error',Error('Late DAVE failure'));
  g.modelReady(g.workers[1]);
  await g.tick();
  const current=g.connections[1];
  g.voiceReady(current);
  await second.done;
  current.receiver.speaking.emit('start',g.gm);
  assert.ok(g.stages.includes('AUDIO_SUBSCRIPTION_FAILED'));
  assert.equal(current.state.status,'destroyed');
  assert.equal(g.workers[1].killed,true);
});

test('A Whisper stdin error fails closed when capture is active',async()=>{
  const g=loadGateway();
  await g.command('bard-consent').done;
  const join=g.command('bard-join');
  await g.tick();
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await join.done;
  g.workers[0].stdin.emit('error',Object.assign(Error('Synthetic pipe closure'),{code:'EPIPE'}));
  assert.ok(g.stages.includes('WHISPER_PIPE_ERROR'));
  assert.equal(g.connections[0].state.status,'destroyed');
  assert.equal(g.workers[0].killed,true);
});

test('Managed idle gateway waits for its private arm request and all roster members’ Discord buttons',async()=>{
  const g=loadGateway(true);
  await g.tick();
  assert.equal(g.statuses.at(-1).state,'idle');
  assert.deepEqual(g.reads,[]);
  g.send('join');
  await g.tick();
  assert.equal(g.messages.length,0);
  g.send('arm');
  g.send('join');
  g.send('join');
  await g.tick();
  assert.equal(g.statuses.at(-1).state,'waiting');
  assert.equal(g.messages.length,1);
  const message=g.messages[0];
  const outside=g.click(message,'Consent',g.outsider);
  await outside.done;
  assert.match(outside.replies[0],/unavailable/);
  await g.click(message,'Consent',g.gm).done;
  assert.equal(g.statuses.at(-1).consented,1);
  assert.equal(g.workers.length,0);
  const last=g.click(message,'Consent',g.player);
  await g.tick();
  assert.equal(g.workers.length,1);
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await last.done;
  assert.equal(g.statuses.at(-1).state,'recording');
  assert.equal(g.statuses.at(-1).consented,2);
  await g.click(message,'Withdraw',g.player).done;
  assert.equal(g.statuses.at(-1).revoked,true);
  assert.equal(g.statuses.at(-1).issue,'consent-withdrawn');
  assert.equal(g.connections[0].state.status,'destroyed');
  assert.equal(g.workers[0].killed,true);
  assert.equal(message.closed,true);
});

test('Managed gateway submits the same speech that Whisper transcribed only in audio mode',async()=>{
  const g=loadGateway(true,true);
  await g.tick();
  for(const saveAudio of [true,false]){
    g.send('arm',saveAudio);
    await g.tick();
    if(saveAudio){
      const consent=g.command('bard-consent'),join=g.command('bard-join');
      await Promise.all([consent.done,join.done]);
      assert.match(consent.messages[0],/consent buttons/);
      assert.match(join.messages[0],/Join my voice channel/);
      assert.equal(g.workers.length,0);
    }
    g.send('join');
    await g.tick();
    const message=g.messages.at(-1);
    assert.equal(message.body.content.includes('saved audio clips'),saveAudio);
    await g.click(message,'Consent',g.gm).done;
    assert.equal(g.workers.length,saveAudio?0:1);
    const last=g.click(message,'Consent',g.player);
    await g.tick();
    const worker=g.workers.at(-1);
    g.modelReady(worker);
    await g.tick();
    const conn=g.connections.at(-1);
    g.voiceReady(conn);
    await last.done;
    const transcribed=Promise.withResolvers<{data:string;id:string}>();
    worker.stdin.once('data',(chunk:Buffer)=>transcribed.resolve(JSON.parse(chunk.toString())));
    conn.receiver.speaking.emit('start',g.player);
    g.speech.get(g.player)!.end(Buffer.alloc(48000*4,1));
    const {data,id}=await transcribed.promise;
    worker.stdout.write(JSON.stringify({id,text:'Synthetic speech'})+'\n');
    await g.tick();
    assert.equal(g.submissions.length,saveAudio?1:2);
    const submission=g.submissions.at(-1);
    assert.equal(submission.speaker,'Fixture player');
    assert.equal(submission.text,'Synthetic speech');
    assert.equal(submission.audioWav,saveAudio?data:undefined);
    assert.equal(submission.audioConsentAcknowledged,saveAudio?true:undefined);
    await g.click(message,'Withdraw',g.player).done;
    assert.equal(conn.state.status,'destroyed');
  }
});

test('Managed gateway invalidates old buttons when disarmed or reconnected and renews the roster',async()=>{
  const g=loadGateway(true);
  await g.tick();
  g.send('arm');
  g.send('join');
  await g.tick();
  const original=g.messages[0];
  await g.click(original,'Consent',g.gm).done;
  g.client.emit('shardReconnecting');
  assert.equal(g.statuses.at(-1).state,'offline');
  assert.equal(original.closed,true);
  g.client.emit('shardResume');
  g.send('join');
  await g.tick();
  assert.equal(g.messages.length,1,'Reconnection requires a fresh arm');
  g.send('arm');
  g.send('join');
  await g.tick();
  assert.equal(g.messages.length,2);
  const stale=g.click(original,'Consent',g.player);
  await stale.done;
  assert.match(stale.replies[0],/unavailable/);
  assert.equal(g.statuses.at(-1).consented,0);
  g.client.emit('voiceStateUpdate',{id:g.player,channelId:'voice'},{id:g.player,channelId:'other'});
  assert.equal(g.statuses.at(-1).issue,'roster-changed');
  assert.equal(g.messages[1].closed,true);
  g.send('arm');
  g.send('join');
  await g.tick();
  g.send('disarm');
  assert.equal(g.messages[2].closed,true);
  assert.equal(g.workers.length,0);
});

test('Prior-agreement start posts a visible notice and needs no individual Discord clicks',async()=>{
  const g=loadGateway(true);
  await g.tick();
  const before=g.command('bard-start');
  await before.done;
  assert.match(before.messages[0],/arm the receiver/i);
  assert.equal(g.workers.length,0);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  assert.equal(g.messages.length,1);
  assert.match(g.messages[0].body.content,/starting local voice transcription/i);
  assert.equal(g.workers.length,1);
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
  assert.match(start.messages.at(-1)!,/joined and announced/);
  assert.equal(g.statuses.at(-1).state,'recording');
  // Individual prior agreement is affirmed by the GM, not falsely counted as button clicks.
  assert.equal(g.statuses.at(-1).consented,0);
  const stop=g.command('bard-withdraw');
  await stop.done;
  assert.equal(g.connections[0].state.status,'destroyed');
  assert.equal(g.messages[0].closed,true);
});

test('Prior-agreement capture stops on a new voice participant and never auto-rearms',async()=>{
  const g=loadGateway(true);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
  g.client.emit('voiceStateUpdate',{id:g.player,channelId:null},{id:g.player,channelId:'voice'});
  assert.equal(g.connections[0].state.status,'destroyed');
  assert.equal(g.statuses.at(-1).issue,'roster-changed');
  assert.equal(g.workers[0].killed,true);
});

test('No public notice means no capture under prior-agreement mode',async()=>{
  const g=loadGateway(true);
  g.send('arm');
  await g.tick();
  g.destination.send=async()=>{throw Error('No message permission')};
  const attempt=g.command('bard-start');
  await attempt.done;
  assert.match(attempt.messages.at(-1)!,/could not start|cancelled/i);
  assert.equal(g.workers.length,0);
  assert.equal(g.connections.length,0);
});

test('Bard answers a slash command even if Discord command updates never finish',async()=>{
  const g=loadGateway(true,false,true);
  await g.tick();
  assert.ok(g.stages.includes('DISCORD_IDLE_CONNECTED'));
  const status=g.command('bard-status');
  await status.done;
  assert.match(status.messages[0],/connected/i);
});

test('Qwen profile selects isolated Qwen worker and reports its identity',async()=>{
  const g=loadGateway(true,false,false,{engine:'qwen3-asr-1.7b-q8_0'});
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  assert.equal(g.workers.length,1);
  assert.match(String(g.workers[0].argv[1]),/asr-qwen\.py$/);
  g.workers[0].stdout.write('{"ready":true,"engine":"qwen3-asr-1.7b-q8_0"}\n');
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
  const status=g.command('bard-status');
  await status.done;
  assert.match(status.messages[0],/qwen3-asr-1\.7b-q8_0/);
  assert.ok(g.stages.includes('ASR_QWEN_READY'));
});
test('Unknown ASR profile fails safely to legacy Whisper',async()=>{
  const g=loadGateway(true,false,false,{engine:'unverified-engine'});
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  assert.equal(g.workers.length,1);
  assert.match(String(g.workers[0].argv[1]),/transcriber\.py$/);
  g.workers[0].stdout.write('{"ready":true,"engine":"faster-whisper"}\n');
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
});

test('V2 captures a short spoken action below the former 500 ms discard threshold',async()=>{
  const g=loadGateway(true,true);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
  const worker=g.workers[0],output=Promise.withResolvers<any>();
  worker.stdin.once('data',(bytes:Buffer)=>output.resolve(JSON.parse(bytes.toString())));
  g.connections[0].receiver.speaking.emit('start',g.player);
  g.speech.get(g.player)!.end(Buffer.alloc(64000,1)); // ~333 ms
  const request=await output.promise;
  worker.stdout.write(JSON.stringify({id:request.id,text:'Yes, attack!'})+'\n');
  await g.tick();
  assert.equal(g.submissions.length,1);
  assert.equal(g.submissions[0].text,'Yes, attack!');
  assert.equal(g.submissions[0].speaker,'Fixture player');
  await g.command('bard-leave').done;
});

test('V2 recovers valid decoded PCM before a broken Discord stream without double submission',async()=>{
  const g=loadGateway(true,true);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
  const worker=g.workers[0],output=Promise.withResolvers<any>();
  worker.stdin.once('data',(bytes:Buffer)=>output.resolve(JSON.parse(bytes.toString())));
  g.connections[0].receiver.speaking.emit('start',g.player);
  const stream=g.speech.get(g.player)!;
  stream.write(Buffer.alloc(48000*4,1));
  stream.emit('error',Error('Synthetic Discord packet interruption'));
  const request=await output.promise;
  worker.stdout.write(JSON.stringify({id:request.id,text:'We found the gate.'})+'\n');
  await g.tick();
  assert.equal(g.submissions.length,1);
  assert.ok(g.stages.includes('AUDIO_FRAGMENT_RECOVERED'));
  assert.ok(g.stages.includes('AUDIO_STREAM_ERROR'));
  await g.command('bard-leave').done;
});

test('V2 bounded overlap of seven simulated players preserves distinct Discord identities and stops cleanly',async()=>{
  const g=loadGateway(true,true,false,undefined,6); // GM + seven players = eight human participants
  g.send('arm');
  await g.tick();
  const join=g.command('bard-start');
  await g.tick();
  assert.equal(g.workers.length,1);
  g.modelReady(g.workers[0]);
  await g.tick();
  const conn=g.connections[0];
  g.voiceReady(conn);
  await join.done;
  assert.equal(g.statuses.at(-1).participants,8);
  const players=[...g.client.guilds.cache.values()][0].voiceStates.cache.keys();
  const speakers=[...players].filter(id=>id!==g.gm);
  assert.equal(speakers.length,7);
  const worker=g.workers[0];
  worker.stdin.on('data',(chunk:Buffer)=>{
    const req=JSON.parse(chunk.toString());
    worker.stdout.write(JSON.stringify({id:req.id,text:'Synthetic player action'})+'\n');
  });
  for(const id of speakers)conn.receiver.speaking.emit('start',id);
  for(const id of speakers)g.speech.get(id)!.end(Buffer.alloc(48000*4,1));
  for(let i=0;i<100&&g.submissions.length<7;i++)await g.tick();
  assert.equal(g.submissions.length,7,'All seven speech streams must reach the private receiver');
  assert.equal(new Set(g.submissions.map((entry:any)=>entry.speaker)).size,7,'No loss of speaker identity');
  assert.ok(g.submissions.every((entry:any)=>entry.audioWav===undefined),'Audio clips must not be saved without separate opt-in');
  assert.equal(g.stages.filter(stage=>stage==='AUDIO_FRAGMENT_DISCARDED'||stage==='AUDIO_SEGMENT_LIMIT').length,0);
  const withdrawal=g.command('bard-withdraw');
  await withdrawal.done;
  assert.equal(conn.state.status,'destroyed');
  assert.equal(worker.killed,true);
  assert.equal(g.submissions.length,7,'No late transcript on stop');
});

test('A roster change during recording logs WHY capture stopped (a silent gap with no reason cannot be diagnosed)',async()=>{
  const g=loadGateway(true);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  g.modelReady(g.workers[0]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
  g.client.emit('voiceStateUpdate',{id:g.player,channelId:'voice'},{id:g.player,channelId:null});
  assert.ok(g.reasons.includes('VOICE_STOPPED:roster-changed'),g.reasons.join(','));
});
test('A player joining while the speech model loads fails the join with a named cause',async()=>{
  const g=loadGateway(true);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  // Someone enters voice before the model is ready (a real failure pattern).
  g.client.emit('voiceStateUpdate',{id:g.outsider,channelId:null},{id:g.outsider,channelId:'voice'});
  await start.done;
  assert.ok(g.reasons.includes('VOICE_STOPPED:roster-changed'),g.reasons.join(','));
  assert.ok(g.reasons.some(item=>item.startsWith('JOIN_COMMAND_FAILED:')),g.reasons.join(','));
  assert.equal(g.reasons.includes('JOIN_COMMAND_FAILED:unspecified'),false);
});
test('A speech model that fails to load is retried once, then capture starts',async()=>{
  const g=loadGateway(true);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  g.workers[0].stdout.write('{"ready":false}\n');
  await g.tick();await g.tick();
  assert.ok(g.reasons.includes('ASR_LOAD_RETRY:asr-failed'),g.reasons.join(','));
  assert.equal(g.workers.length,2);
  assert.equal(g.workers[0].killed,true);
  g.modelReady(g.workers[1]);
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
  assert.equal(g.statuses.at(-1).state,'recording');
});
test('A speech model that fails twice stops with a logged cause and no third attempt',async()=>{
  const g=loadGateway(true);
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  g.workers[0].stdout.write('{"ready":false}\n');
  await g.tick();await g.tick();
  g.workers[1].stdout.write('{"ready":false}\n');
  await start.done;
  assert.equal(g.workers.length,2);
  assert.ok(g.reasons.includes('JOIN_COMMAND_FAILED:asr-failed'),g.reasons.join(','));
  assert.notEqual(g.statuses.at(-1).state,'recording');
});
test('The speech worker is told to read the GM spellings from the managed settings folder',async()=>{
  const g=loadGateway(true);
  g.send('arm');
  await g.tick();
  g.command('bard-start');
  await g.tick();
  assert.match(String(g.workers[0].env.RAVENLOFT_ASR_VOCABULARY),/ravenloft-living-chronicle[\\/]bardbot[\\/]asr-vocabulary\.json$/);
  assert.equal(Object.keys(g.workers[0].env).some((key:string)=>/^DISCORD_|^RAVENLOFT_BARD_/.test(key)),false);
});

// Linux port task 4: posix-only rules in the bot (Whisper only, absolute Python, clean Python env).
test('posix: a Qwen profile is ignored and Whisper starts instead, with a fixed stage',async()=>{
  const g=loadGateway(true,false,false,{engine:'qwen3-asr-1.7b-q8_0'},0,'linux',true,'/opt/voice-python/bin/python3');
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  assert.equal(g.workers.length,1);
  assert.match(String(g.workers[0].argv[1]),/transcriber\.py$/);
  assert.ok(g.stages.includes('ASR_QWEN_UNSUPPORTED'));
  g.workers[0].stdout.write('{"ready":true,"engine":"faster-whisper"}\n');
  await g.tick();
  g.voiceReady(g.connections[0]);
  await start.done;
});
test('win32: the Qwen profile still selects the Qwen worker (unchanged)',async()=>{
  const g=loadGateway(true,false,false,{engine:'qwen3-asr-1.7b-q8_0'},0,'win32');
  g.send('arm');
  await g.tick();
  g.command('bard-start');
  await g.tick();
  assert.match(String(g.workers[0].argv[1]),/asr-qwen\.py$/);
  assert.ok(!g.stages.includes('ASR_QWEN_UNSUPPORTED'));
});
test('ELECTRON_RUN_AS_NODE never reaches the Python worker (both platforms)',async()=>{
  for(const platform of ['linux','win32']){
    const g=loadGateway(true,false,false,undefined,0,platform,true,platform==='linux'?'/opt/voice-python/bin/python3':'mock');
    g.send('arm');
    await g.tick();
    g.command('bard-start');
    await g.tick();
    assert.equal(g.workers.length,1,platform);
    assert.equal(g.workers[0].env.ELECTRON_RUN_AS_NODE,undefined,platform);
    assert.equal(g.workers[0].env.DISCORD_TOKEN,undefined,platform);
  }
});
test('posix: a relative WHISPER_PYTHON or a missing interpreter stops with asr-runtime-missing, no worker spawned',async()=>{
  for(const [python,present] of [['relative/python3',true],['/opt/voice-python/bin/python3',false]] as const){
    const g=loadGateway(true,false,false,undefined,0,'linux',present,python);
    g.send('arm');
    await g.tick();
    const start=g.command('bard-start');
    await g.tick();
    await start.done;
    assert.equal(g.workers.length,0,python);
    assert.equal(g.statuses.at(-1).issue,'asr-runtime-missing',python);
  }
});
test('win32: a missing Whisper interpreter still stops with the pre-port join-failed issue',async()=>{
  const g=loadGateway(true,false,false,undefined,0,'win32',false,'C:/missing/python.exe');
  g.send('arm');
  await g.tick();
  const start=g.command('bard-start');
  await g.tick();
  await start.done;
  assert.equal(g.workers.length,0);
  assert.equal(g.statuses.at(-1).issue,'join-failed');
});
test('posix: SIGTERM with a hung client.destroy() exits once through the 3 s hard-exit timer; win32 keeps the old path',async()=>{
  const linux=loadGateway(true,false,false,undefined,0,'linux',true,'/opt/voice-python/bin/python3');
  await linux.tick();
  linux.process.emit('SIGTERM');
  linux.process.emit('SIGTERM');
  await linux.tick();
  assert.equal(linux.stages.filter(stage=>stage==='PROCESS_SIGTERM').length,1,'second SIGTERM is ignored while shutting down');
  assert.deepEqual(linux.exits,[],'destroy() never settled, so nothing exited yet');
  const hardExit=linux.timers.get(3000);
  assert.ok(hardExit,'hard-exit timer armed');
  hardExit!();
  assert.deepEqual(linux.exits,[0]);
  const win=loadGateway(true,false,false,undefined,0,'win32');
  await win.tick();
  win.process.emit('SIGTERM');
  win.process.emit('SIGTERM');
  await win.tick();
  assert.equal(win.stages.filter(stage=>stage==='PROCESS_SIGTERM').length,2,'win32 shutdown stays re-entrant as before the port');
  assert.equal(win.timers.has(3000),false,'no hard-exit timer on win32');
  assert.deepEqual(win.exits,[]);
});
