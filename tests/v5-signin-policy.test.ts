import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {embedPartition,allPartitions,validSigninDays,parseSigninDays,signinExpired,signinExpiresAt,DEFAULT_SIGNIN_DAYS} from '../src/desktop/signin-policy.ts';

const DAY=86_400_000,now=Date.UTC(2026,10,18,12);
test('Each site has its own saved and in-memory partition, never shared',()=>{
  assert.equal(embedPartition('roll20',true),'persist:v5-roll20-signin');
  assert.equal(embedPartition('roll20',false),'v5-roll20-unpersisted');
  assert.equal(embedPartition('ddb',true),'persist:v5-ddb-signin');
  assert.deepEqual(allPartitions('ddb'),['persist:v5-ddb-signin','v5-ddb-unpersisted']);
  assert.equal(new Set([...allPartitions('roll20'),...allPartitions('ddb')]).size,4);
});
test('Sign-in period choices and defaults',()=>{
  for(const d of [0,1,7,30])assert.equal(validSigninDays(d),d);
  for(const bad of [2,14,-1,'7',null])assert.throws(()=>validSigninDays(bad));
  assert.equal(parseSigninDays(null),DEFAULT_SIGNIN_DAYS);
  assert.equal(parseSigninDays('junk'),7);
  assert.equal(parseSigninDays('30'),30);
  assert.equal(parseSigninDays('0'),0);
});
test('Expiry: saved sign-ins are erased after the chosen period, or every launch when set to sign out on quit',()=>{
  assert.equal(signinExpired(7,now-6*DAY,now),false);
  assert.equal(signinExpired(7,now-7*DAY,now),true);
  assert.equal(signinExpired(1,now-25*3600_000,now),true);
  assert.equal(signinExpired(30,now-29*DAY,now),false);
  assert.equal(signinExpired(0,now-1000,now),true,'sign out when Gloam Chronicle quits');
  assert.equal(signinExpired(7,null,now),false,'nothing saved yet');
  assert.equal(signinExpired(7,now+3*DAY,now),true,'future timestamp is treated as tampered');
  assert.equal(signinExpiresAt(7,now),now+7*DAY);
  assert.equal(signinExpiresAt(0,now),null);
});
test('Embeds choose the partition from the setting and sign-out wipes both partitions',()=>{
  for(const [file,site] of [['roll20-preview.ts','roll20'],['dndbeyond-sync.ts','ddb']]){
    const src=readFileSync(new URL('../src/desktop/'+file,import.meta.url),'utf8');
    assert.ok(src.includes("embedPartition('"+site+"',!!this.signin?.persistent())"),file+' must pick the partition from the setting');
    assert.ok(src.includes("allPartitions('"+site+"')"),file+' must wipe both partitions');
    assert.match(src,/this\.signin\?\.signedOut\(\)/);
    assert.equal(/'persist:/.test(src),false,'no hard-coded persistent partition');
  }
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  assert.match(main,/if\(signinExpired\(signinDays\(\),signinAt\(site\)\)\)/,'expiry is enforced at startup');
});

test('Quitting or closing the window never erases a saved sign-in; only Close and sign out does',()=>{
  for(const file of ['roll20-preview.ts','dndbeyond-sync.ts']){
    const src=readFileSync(new URL('../src/desktop/'+file,import.meta.url),'utf8');
    const release=src.slice(src.indexOf('  release(){'),src.indexOf('  hide(){'));
    assert.ok(release.length>50,file+' must have release()');
    assert.equal(/allPartitions|signedOut|true\)\)\.clear|clearStorageData\(\);[^}]*true/.test(release),false,file+': release must not clear the saved partition');
    assert.match(release,/embedPartition\('(?:roll20|ddb)',false\)\);await \w+\.clearStorageData/,file+': release clears only the in-memory partition');
    const hide=src.slice(src.indexOf('  hide(){'),src.indexOf('  hide(){')+700);
    assert.match(hide,/allPartitions\(/,file+': sign-out wipes both partitions');
  }
  const main=readFileSync(new URL('../src/desktop/main.ts',import.meta.url),'utf8');
  assert.equal(/roll20Preview\.hide\(\)|ddb\.hide\(\)/.test(main.replace(/ipcMain\.handle\('v5-(?:ddb|roll20)-hide'[^\n]*/g,'')),false,'only the explicit sign-out IPC may call hide()');
});

import {persistentCopy,cookieBelongsTo,SITE_DOMAINS} from '../src/desktop/signin-cookies.ts';
test('Session sign-in cookies of the site itself are kept until the sign-in period ends; nothing else is touched',()=>{
  const now=Date.UTC(2026,10,18,12),until=now+7*86_400_000;
  const session={name:'rack.session',value:'x',domain:'.roll20.net',hostOnly:false,path:'/',secure:true,httpOnly:true,session:true,sameSite:'lax' as const};
  const kept=persistentCopy(session,SITE_DOMAINS.roll20,until,now)!;
  assert.equal(kept.expirationDate,Math.floor(until/1000));
  assert.equal(kept.url,'https://roll20.net/');
  assert.equal(kept.domain,'.roll20.net');
  assert.equal(kept.httpOnly,true);
  const hostOnly=persistentCopy({...session,domain:'app.roll20.net',hostOnly:true},SITE_DOMAINS.roll20,until,now)!;
  assert.equal(hostOnly.domain,undefined,'host-only cookies stay host-only');
  assert.equal(hostOnly.url,'https://app.roll20.net/');
  assert.equal(persistentCopy({...session,domain:'.google.com'},SITE_DOMAINS.roll20,until,now),null,'other sites untouched');
  assert.equal(persistentCopy({...session,domain:'roll20.net.evil.example'},SITE_DOMAINS.roll20,until,now),null);
  assert.equal(persistentCopy({...session,session:false,expirationDate:123},SITE_DOMAINS.roll20,until,now),null,'already persistent');
  assert.equal(persistentCopy(session,SITE_DOMAINS.roll20,null,now),null,'sign out when I quit: never persisted');
  assert.equal(persistentCopy(session,SITE_DOMAINS.roll20,now-1,now),null,'expired period');
  assert.ok(persistentCopy({...session,domain:'.dndbeyond.com'},SITE_DOMAINS.ddb,until,now));
  assert.ok(persistentCopy({...session,domain:'auth.wizards.com',hostOnly:true},SITE_DOMAINS.ddb,until,now));
  assert.equal(cookieBelongsTo('.dndbeyond.com',SITE_DOMAINS.roll20),false);
});
test('Both embeds keep sign-in cookies only on the saved partition, and flush them before closing',()=>{
  for(const [file,site] of [['roll20-preview.ts','roll20'],['dndbeyond-sync.ts','ddb']]){
    const src=readFileSync(new URL('../src/desktop/'+file,import.meta.url),'utf8');
    assert.ok(src.includes("isSavedPartition(this.partition)&&this.signin)keepSigninCookies("),file);
    assert.ok(src.includes("fromPartition(embedPartition('"+site+"',true)).cookies.flushStore()"),file);
  }
});
