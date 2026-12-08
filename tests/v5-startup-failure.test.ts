// Linux startup refusal/failure dialog (src/desktop/startup-failure.ts), with fake Electron and fs hooks.
// Nothing here starts Electron or touches a real profile.
import test from 'node:test';
import assert from 'node:assert/strict';
import {showAfterReady,startShowAfterReady,type StartupFailureDeps} from '../src/desktop/startup-failure.ts';

function fakeDeps(opts:{ready?:boolean;smoke?:boolean;whenReadyFails?:boolean}={}){
  const events:string[]=[];
  let resolveReady!:()=>void;
  const readyPromise=new Promise<void>(r=>{resolveReady=r;});
  let ready=!!opts.ready;
  const exitHooks:(()=>void)[]=[];
  const deps:StartupFailureDeps={
    app:{isReady:()=>ready,setPath:(n,v)=>events.push('setPath '+n+' '+v),
      whenReady:()=>{events.push('whenReady');if(opts.whenReadyFails)return Promise.reject(new Error('boom'));return ready?Promise.resolve():readyPromise;},
      exit:c=>events.push('app.exit '+c),commandLine:{hasSwitch:n=>!!opts.smoke&&n==='ravenloft-smoke'}},
    dialog:{showErrorBox:(t)=>events.push('dialog '+t)},
    tmpdir:()=>'/tmp',
    mkdtemp:prefix=>{events.push('mkdtemp '+prefix);return prefix+'Ab12';},
    remove:dir=>events.push('remove '+dir),
    onExit:fn=>{exitHooks.push(fn);},
    processExit:c=>events.push('process.exit '+c)};
  return {deps,events,exitHooks,fireReady:()=>{ready=true;resolveReady();}};
}

test('startup failure: throwaway userData is set BEFORE ready, the dialog only after ready, the folder removed, the code passed',async()=>{
  const f=fakeDeps();
  const done=showAfterReady('Startup failed','text',1,'',f.deps);
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(f.events,['mkdtemp /tmp/ravenloft-v5-failed-','setPath userData /tmp/ravenloft-v5-failed-Ab12','whenReady'],'waits for ready, no dialog yet');
  f.fireReady();
  await done;
  assert.deepEqual(f.events.slice(3),['dialog Startup failed','remove /tmp/ravenloft-v5-failed-Ab12','app.exit 1']);
  assert.equal(f.exitHooks.length,1,'cleanup also runs on process exit');
});
test('startup refusal (78): main already parked userData, so no new folder; its folder is removed and 78 passed',async()=>{
  const f=fakeDeps({ready:true});
  await showAfterReady('Refused','text',78,'/tmp/ravenloft-v5-refused-Q1',f.deps);
  assert.deepEqual(f.events,['whenReady','dialog Refused','remove /tmp/ravenloft-v5-refused-Q1','app.exit 78']);
  // Only throwaway folders under tmpdir are ever removed.
  const g=fakeDeps({ready:true});
  await showAfterReady('Refused','text',78,'/home/gm/.config/ravenloft-living-chronicle',g.deps);
  assert.equal(g.events.some(e=>e.startsWith('remove')),false);
});
test('startup failure: smoke runs show no dialog; an Electron failure falls back to process.exit(code)',async()=>{
  const smoke=fakeDeps({smoke:true});
  await showAfterReady('x','t',1,'',smoke.deps);
  assert.deepEqual(smoke.events,['app.exit 1']);
  const broken=fakeDeps({whenReadyFails:true});
  await showAfterReady('x','t',1,'',broken.deps);
  assert.equal(broken.events.at(-1),'process.exit 1');
});
test('startShowAfterReady returns synchronously (no await at module evaluation) and exits with the code when loading fails',async()=>{
  const f=fakeDeps();
  let loaded=false;
  const result=startShowAfterReady('x','t',1,'',async()=>{loaded=true;return f.deps;});
  assert.equal(result,undefined);
  await new Promise(r=>setImmediate(r));
  assert.ok(loaded);
  assert.ok(f.events.includes('whenReady'));
  assert.equal(f.events.includes('app.exit 1'),false,'still waiting for ready');
  f.fireReady();
  await new Promise(r=>setImmediate(r));
  assert.equal(f.events.at(-1),'app.exit 1');
  const exits:number[]=[];
  startShowAfterReady('x','t',78,'',async()=>{throw new Error('no electron');},c=>exits.push(c));
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(exits,[78]);
});
