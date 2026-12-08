import test from 'node:test';
import assert from 'node:assert/strict';
import {beginStartupSigninCleanup,TemporaryEmbedPartition,isSavedPartition} from '../src/desktop/signin-policy.ts';

test('an unresolved Chromium storage operation cannot block startup or expose a saved sign-in',async()=>{
  let pending=false, confirmed=0;
  const held=Promise.withResolvers<void>();
  const job=beginStartupSigninCleanup({
    expired:true, pending:()=>pending, setPending:v=>{pending=v},
    clearSaved:()=>held.promise, clearTimestamp:()=>{confirmed++}
  });
  assert.equal(pending,true,'durable flag is set before Chromium starts');
  assert.equal(confirmed,0);
  held.resolve();
  await job;
  assert.equal(confirmed,1);
  assert.equal(pending,false);
});
test('skips unnecessary clear, retries incomplete clearance after restart, and keeps the flag after error',async()=>{
  let pending=false, invoked=0;
  const opts={expired:false,pending:()=>pending,setPending:(v:boolean)=>{pending=v},
    clearSaved:async()=>{invoked++;throw new Error('storage service unavailable')},clearTimestamp:()=>assert.fail('failed cleanup cannot clear timestamp')};
  assert.equal(await beginStartupSigninCleanup(opts),false);
  assert.equal(invoked,0);
  pending=true;
  assert.equal(await beginStartupSigninCleanup(opts),false);
  assert.equal(invoked,1);
  assert.equal(pending,true);
});

test('each retired Linux temporary partition is replaced and cannot be selected on reopen',()=>{
  const roll20=new TemporaryEmbedPartition('roll20');
  const ddb=new TemporaryEmbedPartition('ddb');
  const first=roll20.current;
  assert.equal(roll20.retire(),first);
  assert.notEqual(roll20.current,first);
  assert.notEqual(roll20.current,ddb.current);
  assert.equal(isSavedPartition(roll20.current),false);
  const second=roll20.current;
  assert.equal(roll20.retire(),second);
  assert.notEqual(roll20.current,second);
});
