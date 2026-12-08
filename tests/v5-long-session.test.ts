import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import vm from 'node:vm';
import {spawn} from 'node:child_process';
import {mkdtempSync,rmSync,statSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {CaptureStore} from '../src/desktop/store.ts';
import {ingestEmbeddedChat,scannerSource,markerSource,sanitizeScan,MAX_BATCH} from '../src/desktop/roll20-embed-capture.ts';
import {SHEET_SECTIONS} from '../src/desktop/dndbeyond-security.ts';

// Long-session and crash recovery. Synthetic data only, in disposable
// os.tmpdir() databases. The default run streams 15 minutes of play so the suite stays fast;
// RAVENLOFT_LONG=1 streams a full 4-hour session (and more crash cycles) for measurement.
const FULL=process.env.RAVENLOFT_LONG==='1';
const MINUTES=FULL?240:15;
const CRASH_CYCLES=FULL?8:3;
const GAME='https://app.roll20.net/editor/';
const PARTY=['Tobin Hale','Mira Ashgrove','Brother Vasken','Ilsa Dravenmoor','Thorne Kettleby','Mirela Voss','Oskar Brandt'];
const SKILLS=['Perception (+4)','Deception (+9)','Athletics (+5)','Stealth (+7)','Insight (+3)','Arcana (+6)'];
// Realistic table rates: someone speaks every 4 s, a public roll every 20 s, a GM note every
// 5 min, D&D Beyond refresh at the most frequent choice (2 min x 7 sheets x 4 sections), the
// GM dashboard polled every 10 s, and Roll20 reloading its chat (last 300 messages) every 30 min.
const RATE={speechS:4,rollS:20,noteS:300,sheetS:120,dashboardS:10,reloadS:1800};
const CLIP_BYTES=44+3*16000*2; // a 3-second 16 kHz mono clip, as Bard sends

const fixture=(prefix:string)=>{const dir=mkdtempSync(path.join(tmpdir(),prefix));return {dir,file:path.join(dir,'db','campaign.sqlite'),done:()=>{try{rmSync(dir,{recursive:true,force:true});}catch{}}};};
const size=(file:string)=>existsSync(file)?statSync(file).size:0;
const mb=(n:number)=>Math.round(n/1048576*10)/10;
const sheetUrl=(i:number)=>'https://www.dndbeyond.com/characters/'+(900100+i);
const sheetText=(i:number,hp:number,section:string)=>PARTY[i]+' MANAGE Level 9 Ability Scores CURRENT '+hp+' / MAX Max hit points 57 TEMP 0 ARMOR CLASS ARMOR '+(13+i%4)+
  ' CLASS INITIATIVE INITIATIVE + '+(i%5)+' '+section+' '+('Synthetic '+section.toLowerCase()+' row text for fixture sheet. ').repeat(60);
const rollText=(n:number)=>PARTY[n%7]+' '+SKILLS[n%SKILLS.length]+' { '+(1+(n*7)%20+(n%9))+' }';
let seed=12345;const random=()=>(seed=(seed*1103515245+12345)%2147483648)/2147483648;

function wav(n:number){
  const b=Buffer.alloc(CLIP_BYTES);
  b.write('RIFF',0);b.writeUInt32LE(CLIP_BYTES-8,4);b.writeUInt32LE(n,40);
  for(let i=44;i<CLIP_BYTES;i+=97)b[i]=(n+i)%251;
  return new Uint8Array(b);
}

test('Long session: a synthetic '+MINUTES+'-minute stream stays bounded in memory, WAL and query time, with no duplicates',t=>{
  const f=fixture('ravenloft-v5-long-');
  const store=new CaptureStore(f.file);
  const wal=f.file+'-wal';
  try{
    const session=store.chronicle.start('Synthetic long session');
    store.chronicle.setRecordingArmed(session.id,true,true,true);
    const T0=Date.now()-MINUTES*60000-60000;
    store.db.prepare('UPDATE bard_sessions SET started=? WHERE id=?').run(T0,session.id);
    const hp=PARTY.map(()=>57);
    let speech=0,rolls=0,notes=0,sheetIngests=0,reloads=0;
    const samples:Record<string,number>[]=[];
    const dashboardMs:number[]=[];
    const sample=(minute:number,startedAt:bigint)=>{
      const m=process.memoryUsage();
      samples.push({minute,heapMB:mb(m.heapUsed),rssMB:mb(m.rss),dbMB:mb(size(f.file)),walMB:mb(size(wal)),
        entries:store.chronicle.entryCount(session.id),events:(store.db.prepare('SELECT COUNT(*) n FROM events').get() as {n:number}).n,
        elapsedS:Math.round(Number(process.hrtime.bigint()-startedAt)/1e7)/100});
    };
    const started=process.hrtime.bigint();
    sample(0,started);
    for(let s=1;s<=MINUTES*60;s++){
      const at=T0+s*1000;
      if(s%RATE.speechS===0){
        // The receiver path: consented transcript with its voice clip (save-audio mode).
        store.chronicle.add(session.id,'transcript','Fixture player '+(speech%7),'we search the old chapel near the gate for the '+speech+'th time',
          {consentAcknowledged:true,observedAt:at,wav:wav(speech)});
        speech++;
      }
      if(s%RATE.rollS===0){
        const outcome=ingestEmbeddedChat(store,GAME,[{token:'t1',messageId:'-Nlong'+rolls,author:PARTY[rolls%7],text:rollText(rolls)}],()=>'unused');
        assert.deepEqual(outcome,['captured']);
        rolls++;
      }
      if(s%RATE.noteS===0){store.chronicle.add(session.id,'gm-note','GM','Synthetic GM note '+notes,{observedAt:at});notes++;}
      if(s%RATE.sheetS===0){
        for(let i=0;i<PARTY.length;i++){
          if(random()<0.4)hp[i]=Math.max(0,Math.min(57,hp[i]+Math.round((random()-0.6)*12)));
          for(const section of SHEET_SECTIONS){
            store.ingest({url:sheetUrl(i),text:sheetText(i,hp[i],section),section,observedAt:at});
            store.setStructuredSection(String(900100+i),section,{rows:[{name:'Fixture row',detail:'hp '+hp[i]}]},at);
            sheetIngests++;
          }
        }
      }
      if(s%RATE.reloadS===0){
        // Roll20 page reload: the last 300 chat messages are seen again with their message ids.
        const from=Math.max(0,rolls-300);
        const again=Array.from({length:rolls-from},(_,k)=>({token:'t'+(k+1),messageId:'-Nlong'+(from+k),author:PARTY[(from+k)%7],text:rollText(from+k)}));
        for(let k=0;k<again.length;k+=MAX_BATCH)ingestEmbeddedChat(store,GAME,again.slice(k,k+MAX_BATCH),()=>'unused');
        reloads++;
      }
      if(s%RATE.dashboardS===0){
        const t1=process.hrtime.bigint();
        store.dashboard();store.recentRolls(60);
        dashboardMs.push(Number(process.hrtime.bigint()-t1)/1e6);
      }
      if(s%3600===0||(!FULL&&s%300===0))sample(s/60,started);
    }
    const entries=store.chronicle.entries(session.id);
    const bySource=(source:string)=>entries.filter(e=>e.source===source).length;
    assert.equal(bySource('transcript'),speech);
    assert.equal(bySource('gm-note'),notes);
    assert.equal(bySource('public-roll20'),rolls,'Roll20 reloads must not duplicate journal notes');
    assert.equal((store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='roll20'").get() as {n:number}).n,rolls,'Roll20 reloads must not duplicate events');
    assert.equal((store.db.prepare('SELECT COUNT(*) n FROM bard_audio_clips').get() as {n:number}).n,speech);
    assert.equal(store.state().characters.length,PARTY.length);
    const sheetEvents=(store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='dndbeyond'").get() as {n:number}).n;
    assert.ok(sheetEvents<=sheetIngests,'unchanged sheets are deduplicated');
    assert.equal((store.db.prepare('PRAGMA integrity_check').get() as {integrity_check:string}).integrity_check,'ok');
    // Bounded: the WAL is checkpointed (it is not the database's size), the heap does not grow
    // with the stream, and the polled dashboard stays fast at the end of the night.
    const last=samples.at(-1)!,first=samples[1]||samples[0];
    assert.ok(last.walMB<32,'WAL stays bounded: '+last.walMB+' MB');
    assert.ok(last.heapMB-first.heapMB<64,'heap stays bounded: '+first.heapMB+' -> '+last.heapMB+' MB');
    const tail=dashboardMs.slice(-30).sort((a,b)=>a-b);
    const p50=tail[Math.floor(tail.length/2)];
    assert.ok(p50<250,'dashboard poll stays fast: '+p50.toFixed(1)+' ms');
    const result={minutes:MINUTES,speech,rolls,notes,sheetIngests,sheetEvents,reloads,
      dashboardMs:{first:Math.round(dashboardMs[0]*10)/10,lastP50:Math.round(p50*10)/10,max:Math.round(Math.max(...dashboardMs)*10)/10},samples};
    t.diagnostic(JSON.stringify(result));
    if(FULL){
      const out=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','v5-preservation','long-session');
      mkdirSync(out,{recursive:true});
      writeFileSync(path.join(out,'long-session-'+Date.now()+'.json'),JSON.stringify(result,null,2));
    }
  }finally{store.close();f.done();}
});

// ---------------------------------------------------------------- crash recovery
const CHILD=String.raw`
import {appendFileSync} from 'node:fs';
const [storeUrl,file,ack,startAt,clipBytes]=process.argv.slice(2);
const {CaptureStore}=await import(storeUrl);
const store=new CaptureStore(file);
let session=store.chronicle.active();
if(!session)session=store.chronicle.start('Synthetic crash session');
// Every restart starts disarmed; the GM re-arms after consent.
store.chronicle.setRecordingArmed(session.id,true,true,true);
const party=['Tobin Hale','Mira Ashgrove','Brother Vasken'];
const clip=Buffer.alloc(Number(clipBytes));
let n=Number(startAt);
// After a restart Roll20 re-renders recent chat: the last 20 rolls arrive again first.
for(let k=Math.max(0,n-20);k<n;k++)store.ingest({kind:'roll20-event',visibility:'public',url:'https://app.roll20.net/editor/',id:'v5msg_-Ncrash'+k,
  author:party[k%3],text:party[k%3]+' Perception (+4) { '+(1+k%20)+' }',observedAt:Date.now()});
appendFileSync(ack,'ready\n');
for(;;n++){
  store.ingest({kind:'roll20-event',visibility:'public',url:'https://app.roll20.net/editor/',id:'v5msg_-Ncrash'+n,
    author:party[n%3],text:party[n%3]+' Perception (+4) { '+(1+n%20)+' }',observedAt:Date.now()});
  clip.writeUInt32LE(n,0);
  store.chronicle.add(session.id,'transcript','Fixture player '+(n%7),'crash fixture line '+n,{consentAcknowledged:true,wav:new Uint8Array(clip)});
  store.ingest({url:'https://www.dndbeyond.com/characters/900200',section:'ACTIONS',observedAt:Date.now(),
    text:'Tobin Hale MANAGE Level 9 Ability Scores CURRENT '+(n%57)+' / MAX Max hit points 57 TEMP 0 ARMOR CLASS ARMOR 14 CLASS INITIATIVE INITIATIVE + 3'});
  // Written only after all three commits of iteration n returned.
  appendFileSync(ack,n+'\n');
}
`;

function runUntilKilled(childFile:string,file:string,ack:string,startAt:number,killAfter:number){
  return new Promise<{acked:number[];code:number|null;signal:string|null;stderr:string}>((resolve,reject)=>{
    writeFileSync(ack,'');
    const storeUrl=pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)),'..','src','desktop','store.ts')).href;
    const child=spawn(process.execPath,[childFile,storeUrl,file,ack,String(startAt),String(CLIP_BYTES)],{stdio:['ignore','ignore','pipe']});
    let stderr='';child.stderr.on('data',d=>{stderr+=String(d);});
    const lines=()=>readFileSync(ack,'utf8').split('\n').filter(Boolean);
    const deadline=Date.now()+60000;
    const poll=setInterval(()=>{
      const got=lines().filter(l=>l!=='ready').length;
      // Kill only this child, hard (TerminateProcess on Windows), while it is mid-stream.
      if(got>=killAfter){clearInterval(poll);child.kill('SIGKILL');}
      else if(Date.now()>deadline||child.exitCode!==null){clearInterval(poll);child.kill('SIGKILL');reject(Error('crash child did not stream: '+stderr.slice(0,400)));}
    },5);
    child.on('exit',(code,signal)=>{clearInterval(poll);resolve({acked:lines().filter(l=>l!=='ready').map(Number),code,signal,stderr});});
  });
}

test('Crash recovery: a hard-killed writer leaves an intact database with every committed event and no duplicates',async t=>{
  const f=fixture('ravenloft-v5-crash-');
  const childFile=path.join(f.dir,'crash-child.mjs');
  writeFileSync(childFile,CHILD);
  mkdirSync(path.dirname(f.file),{recursive:true});
  const ack=path.join(f.dir,'ack.log');
  try{
    let next=0;const acked:number[]=[];const cycles:Record<string,number|string|null>[]=[];
    for(let cycle=0;cycle<CRASH_CYCLES;cycle++){
      const run=await runUntilKilled(childFile,f.file,ack,next,15+cycle*7);
      assert.notEqual(run.code,0,'child was killed, it did not exit cleanly');
      acked.push(...run.acked);
      // Reopen exactly as the app does after a crash.
      const store=new CaptureStore(f.file);
      try{
        assert.equal((store.db.prepare('PRAGMA integrity_check').get() as {integrity_check:string}).integrity_check,'ok');
        assert.equal((store.db.prepare('PRAGMA foreign_key_check').all()).length,0);
        const session=store.chronicle.active()!;
        assert.ok(session,'the interrupted session is still active and can continue');
        assert.equal(store.chronicle.recordingArmed(session.id),false,'a restart never inherits armed capture');
        const ids=new Set((store.db.prepare("SELECT id,source_id FROM events WHERE source='roll20'").all() as {id:string}[]).map(r=>r.id));
        const rollCount=(store.db.prepare("SELECT COUNT(*) n FROM events WHERE source='roll20'").get() as {n:number}).n;
        const notes=store.db.prepare("SELECT text FROM bard_entries WHERE session_id=? AND source='public-roll20'").all(session.id) as {text:string}[];
        const lines=store.db.prepare("SELECT e.text,c.entry_id FROM bard_entries e LEFT JOIN bard_audio_clips c ON c.entry_id=e.id WHERE e.session_id=? AND e.source='transcript'").all(session.id) as {text:string;entry_id:string|null}[];
        // No lost committed work: every acknowledged iteration is present.
        const transcriptTexts=new Set(lines.map(l=>l.text));
        for(const n of acked)assert.ok(transcriptTexts.has('crash fixture line '+n),'committed transcript '+n+' survived');
        assert.equal(transcriptTexts.size,lines.length,'no duplicate transcript lines');
        assert.equal(lines.filter(l=>!l.entry_id).length,0,'every transcript kept its voice clip (atomic add)');
        assert.equal((store.db.prepare('SELECT COUNT(*) n FROM bard_audio_clips WHERE entry_id NOT IN (SELECT id FROM bard_entries)').get() as {n:number}).n,0,'no orphan clips');
        // Each roll event has exactly one journal note (event and note commit together).
        assert.equal(notes.length,rollCount,'one journal note per stored roll, none lost or duplicated');
        assert.equal(ids.size,rollCount);
        const maxAck=acked.length?Math.max(...acked):-1;
        // The kill can land after iteration maxAck+1's commits but before its ack line.
        assert.ok(lines.length>=maxAck+1&&lines.length<=maxAck+2,'transcripts '+lines.length+' vs acked '+(maxAck+1));
        assert.ok(rollCount>=maxAck+1&&rollCount<=maxAck+2,'rolls '+rollCount+' vs acked '+(maxAck+1));
        const sheet=store.state().characters[0];
        assert.ok(sheet&&typeof sheet.fields.hpCurrent.value==='number','sheet row is whole');
        cycles.push({cycle,acked:run.acked.length,rolls:rollCount,transcripts:lines.length,signal:run.signal,code:run.code,
          walKB:Math.round(size(f.file+'-wal')/1024)});
        // Continue after the highest committed iteration (the child re-sends the last 20 rolls).
        next=lines.length;
      }finally{store.close();}
    }
    t.diagnostic(JSON.stringify({cycles}));
  }finally{f.done();}
});

test('Crash recovery: a WAL left by a killed writer is replayed by a read-only open as well',async()=>{
  const f=fixture('ravenloft-v5-crash-ro-');
  const childFile=path.join(f.dir,'crash-child.mjs');
  writeFileSync(childFile,CHILD);
  mkdirSync(path.dirname(f.file),{recursive:true});
  const ack=path.join(f.dir,'ack.log');
  try{
    const run=await runUntilKilled(childFile,f.file,ack,0,10);
    assert.ok(size(f.file+'-wal')>0,'the killed writer left a WAL behind');
    const db=new DatabaseSync(f.file,{readOnly:true});
    try{
      assert.equal((db.prepare('PRAGMA quick_check').get() as {quick_check:string}).quick_check,'ok');
      const n=(db.prepare("SELECT COUNT(*) n FROM bard_entries WHERE source='transcript'").get() as {n:number}).n;
      assert.ok(n>=run.acked.length,'committed rows visible from the WAL: '+n);
    }finally{db.close();}
  }finally{f.done();}
});

// ---------------------------------------------------------------- in-page scanner caps
/** Minimal DOM stand-in for the isolated-world scanner: chat messages under one container. */
function fakeChat(){
  const container:any={parentElement:null,hidden:false,getAttribute:()=>null,style:{},closest:()=>null,matches:()=>false};
  let nodes:any[]=[];
  const message=(id:number,text:string)=>{
    const node:any={parentElement:container,hidden:false,style:{},textContent:text,
      getAttribute:(name:string)=>name==='data-messageid'?'-Nscan'+id:null,
      closest:()=>null,matches:()=>false,querySelector:()=>null};
    node.text={parentElement:node,textContent:text};
    return node;
  };
  const document={
    querySelector:()=>container,
    querySelectorAll:()=>nodes,
    createTreeWalker:(node:any)=>{let done=false;return {nextNode:()=>done?null:(done=true,node.text)};}
  };
  const context=vm.createContext({document,location:{href:GAME},NodeFilter:{SHOW_TEXT:4},getComputedStyle:()=>({display:'block'})});
  return {
    scan:()=>sanitizeScan(vm.runInContext(scannerSource,context)),
    mark:(captured:string[],ignored:string[])=>vm.runInContext(markerSource(captured,ignored),context),
    state:()=>vm.runInContext('globalThis.__ravenloftV5Capture',context),
    set:(list:any[])=>{nodes=list;},message
  };
}

test('Embedded chat scanner: its token map stays bounded over a long night even when markers fail',()=>{
  const chat=fakeChat();
  const all:any[]=[];
  for(let i=0;i<20;i++)all.push(chat.message(i,'old history '+i));
  chat.set(all.slice());
  for(let i=0;i<4;i++)chat.scan(); // history settles and is baselined, never imported
  assert.equal(chat.scan().candidates.length,0);
  // 4 hours at one message every 20 s; Roll20 keeps only the newest 100 nodes in the DOM.
  // The marker never runs (e.g. the page was navigating), the worst case for the token map.
  let maxTokens=0;
  for(let i=20;i<20+720;i++){
    all.push(chat.message(i,rollText(i)));
    chat.set(all.slice(-100));
    const result=chat.scan();
    assert.ok(result.candidates.length<=MAX_BATCH);
    maxTokens=Math.max(maxTokens,chat.state().tokens.size);
  }
  assert.ok(maxTokens<=MAX_BATCH,'token map capped at one batch, was '+maxTokens);
  // Capture behaviour is unchanged: captured messages are never re-sent; ignored ones are
  // re-sent only if their text changes.
  const fresh=fakeChat();
  const m=[fresh.message(1,'Tobin Hale Perception (+4) { 12 }'),fresh.message(2,'brb snacks')];
  fresh.set([]);for(let i=0;i<4;i++)fresh.scan();
  fresh.set(m);
  const first=fresh.scan();
  assert.equal(first.candidates.length,2);
  fresh.mark([first.candidates[0].token],[first.candidates[1].token]);
  assert.equal(fresh.scan().candidates.length,0);
  m[1].text.textContent='brb snacks (edited)';
  const again=fresh.scan();
  assert.deepEqual(again.candidates.map(c=>c.messageId),['-Nscan2']);
});
