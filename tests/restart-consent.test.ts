import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {CaptureStore} from '../src/desktop/store.ts';
import {BardBotController} from '../src/desktop/bardbot-control.ts';

test('Crash/restart or restored backup never resumes previously armed voice capture',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-restart-consent-'));
  const filename=path.join(dir,'session.sqlite');
  const first=new CaptureStore(filename);
  let session;
  try{
    session=first.chronicle.start('Fictional interrupted session');
    first.chronicle.setRecordingArmed(session.id,true,true,true);
    assert.equal(first.chronicle.recordingArmed(session.id),true);
    const entry=first.chronicle.add(session.id,'transcript','Synthetic speaker','One verified simulated line',{consentAcknowledged:true,wav:new Uint8Array([1,2,3])});
    assert.equal(entry.hasAudio,true);
    first.backup(path.join(dir,'interrupted-backup.sqlite'));
  }finally{first.close();}
  const restarted=new CaptureStore(filename);
  try{
    assert.equal(restarted.chronicle.active()?.id,session.id);
    assert.equal(restarted.chronicle.recordingArmed(session.id),false);
    assert.equal(restarted.chronicle.recordingWithAudio(session.id),false);
    assert.throws(()=>restarted.chronicle.add(session.id,'transcript','Synthetic speaker','Should fail',{consentAcknowledged:true}));
    // GM may deliberately rearm only after confirming fresh consent.
    assert.throws(()=>restarted.chronicle.setRecordingArmed(session.id,true,false));
    restarted.chronicle.setRecordingArmed(session.id,true,true);
    assert.equal(restarted.chronicle.recordingArmed(session.id),true);
    restarted.chronicle.end(session.id);
  }finally{restarted.close();}
  const backup=new CaptureStore(path.join(dir,'interrupted-backup.sqlite'));
  try{
    assert.equal(backup.chronicle.recordingArmed(session.id),false,'Restored backups are disarmed');
    assert.equal(backup.chronicle.recordingWithAudio(session.id),false);
    const [entry]=backup.chronicle.entries(session.id);
    assert.deepEqual(backup.chronicle.readClip(session.id,entry.id),new Uint8Array([1,2,3]));
  }finally{backup.close();rmSync(dir,{recursive:true,force:true});}
});
test('Existing journals keep their entries and migrate to disarmed audio capture',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-legacy-journal-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const filename=path.join(dir,'session.sqlite');
  const original=new CaptureStore(filename);
  const session=original.chronicle.start('Existing journal');
  const entry=original.chronicle.add(session.id,'gm-note','GM','Legacy note');
  original.chronicle.setRecordingArmed(session.id,true,true);
  original.close();
  const legacy=new DatabaseSync(filename);
  legacy.exec('DROP TABLE bard_audio_clips; ALTER TABLE bard_recording DROP COLUMN save_audio');
  legacy.close();
  const store=new CaptureStore(filename);
  try{
    assert.equal(store.chronicle.entries(session.id)[0].text,'Legacy note');
    assert.equal(store.chronicle.readClip(session.id,entry.id),null);
    assert.equal(store.chronicle.recordingArmed(session.id),false);
    store.chronicle.setRecordingArmed(session.id,true,true,true);
    assert.equal(store.chronicle.recordingWithAudio(session.id),true);
  }finally{store.close();}
});
test('Bard status includes non-secret IDs for the GM interface but never the encrypted token',()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'bardbot-status-'));
  const key='fake-token-for-unit-test-0123456789ABCDEF';
  const crypt={getSelectedStorageBackend:()=>'gnome_libsecret' as const,isEncryptionAvailable:()=>true,
    encryptString:(v:string)=>Buffer.from('CIPHER:'+v).reverse(),
    decryptString:(b:Buffer)=>Buffer.from(b).reverse().toString().replace('CIPHER:','')};
  const controller=new BardBotController(dir,path.join(dir,'not-installed.cjs'),crypt);
  controller.save('111111111111111111','222222222222222222',key);
  const view=controller.status();
  assert.equal(view.configured,true);
  assert.equal(view.guildId,'111111111111111111');
  assert.equal(view.gmUserId,'222222222222222222');
  assert.equal(JSON.stringify(view).includes(key),false);
  assert.equal(JSON.stringify(view).includes('CIPHER'),false);
});

test('Desktop sends EOF to a managed gateway and waits for it to exit before allowing another start',async t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'bardbot-shutdown-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const script=path.join(dir,'gateway-fixture.cjs');
  writeFileSync(script,`
    if(process.env.RAVENLOFT_BARD_MANAGED!=='1')process.exit(3);
    if(process.env.RAVENLOFT_BARD_SESSION_ID||process.env.RAVENLOFT_BARD_VOICE_TOKEN)process.exit(4);
    process.stdin.once('end',()=>process.exit(0));
    process.stdin.resume();
  `);
  const crypt={getSelectedStorageBackend:()=>'gnome_libsecret' as const,isEncryptionAvailable:()=>true,
    encryptString:(value:string)=>Buffer.from(value),
    decryptString:(value:Buffer)=>value.toString()};
  const controller=new BardBotController(dir,script,crypt,process.execPath);
  controller.save('111111111111111111','222222222222222222','synthetic-test-token-0123456789ABCDEF','','333333333333333333');
  const start=()=>controller.start();
  try{
    assert.equal(start().botRunning,true);
    assert.equal(controller.stop().stopping,true);
    assert.throws(start,/already running/);
    const deadline=Date.now()+3000;
    while(controller.status().botRunning&&Date.now()<deadline)await wait(20);
    assert.equal(controller.status().botRunning,false);
    assert.equal(controller.status().stopping,false);
    assert.equal(controller.status().lastError,'');
  }finally{controller.stop();}
});
