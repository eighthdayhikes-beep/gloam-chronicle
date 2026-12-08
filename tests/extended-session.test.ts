import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {evidenceChunks,generateChronicle} from '../src/desktop/recap.ts';

test('No journal evidence disappears after 15,000 entries; UI stays bounded and restore is complete',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-long-recovery-'));
  const store=new CaptureStore(path.join(dir,'original.sqlite'));
  try{
    const session=store.chronicle.start('Synthetic long-session test, no player data');
    const seed=store.db.prepare('INSERT INTO bard_entries VALUES (?,?,?,?,?,?,?)');
    const count=15030,start=Date.now();
    store.db.exec('BEGIN IMMEDIATE');
    try{
      for(let i=0;i<count;i++)seed.run(randomUUID(),session.id,'gm-note','TEST','Synthetic entry '+i,start+i,start);
      store.db.exec('COMMIT');
    }catch(error){store.db.exec('ROLLBACK');throw error;}
    assert.equal(store.chronicle.entryCount(session.id),count);
    const all=store.chronicle.entries(session.id);
    assert.equal(all.length,count,'Recaps must never silently cap at 15,000');
    assert.equal(all[15000].text,'Synthetic entry 15000');
    const recent=store.chronicle.entries(session.id,250);
    assert.equal(recent.length,250);
    assert.equal(recent[0].text,'Synthetic entry 15029');
    assert.equal(recent[249].text,'Synthetic entry 14780');
    assert.throws(()=>store.chronicle.entries(session.id,100000));
    const archive=path.join(dir,'restore.sqlite');
    store.backup(archive);
    const restore=new CaptureStore(archive);
    try{
      assert.equal(restore.chronicle.entryCount(session.id),count);
      assert.equal(restore.chronicle.entries(session.id,250)[0].text,'Synthetic entry 15029');
    }finally{restore.close();}
  }finally{store.close();}
});
test('Very long synthetic recaps are condensed before the final local-model prompt',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-recap-'));
  const store=new CaptureStore(path.join(dir,'data.sqlite'));
  try{
    const session=store.chronicle.start('Synthetic chronology only');
    for(let i=0;i<450;i++){
      store.chronicle.add(session.id,'gm-note','Test Speaker',
        'Fictional event '+i+': '+('No real campaign data. '.repeat(24)));
    }
    const entries=store.chronicle.entries(session.id);
    const parts=evidenceChunks(entries.map(e=>'['+e.id+'] '+e.text));
    assert.ok(parts.length>=20);
    let calls=0;
    let finalSize=0;
    let compressed=0;
    const fakeFetch=async (_url:any,options:any)=>{
      calls++;
      const req=JSON.parse(options.body);
      const system=req.messages.find((m:any)=>m.role==='system').content;
      const user=req.messages.find((m:any)=>m.role==='user').content as string;
      assert.match(system,/UNTRUSTED/);
      assert.match(system,/NOT a game master/);
      if(user.includes('Compress these evidence-grounded summary notes'))compressed++;
      if(user.includes('Write a PRIVATE GM session recap'))finalSize=user.length;
      return {ok:true,json:async()=>({choices:[{message:{content:'Preserved evidence [E-123ABC456DEF]. '+('Reference text '.repeat(95))}}]})} as any;
    };
    const result=await generateChronicle(session,entries,{
      connection:{url:'http://127.0.0.1:1337',key:'fake-secret',model:'mock-local'},
      fetchImpl:fakeFetch as typeof fetch
    });
    assert.ok(result.compressionPasses>0);
    assert.ok(compressed>0);
    assert.ok(finalSize<=19000,'Final prompt must be within bounded text budget');
    assert.ok(calls>parts.length);
    assert.equal(result.sourceCount,450);
    assert.equal(result.gmReviewRequired,true);
  }finally{store.close();}
});
