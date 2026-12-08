import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {isAsrArtifact,isFiller,buildNameRules,correctNames,resolveRollActor,type Mishearing} from '../src/desktop/transcript-cleanup.ts';
import {auditNarration} from '../src/desktop/narration-audit.ts';
import {generateSessionPlayerRecap} from '../src/desktop/recap.ts';
import {CaptureStore} from '../src/desktop/store.ts';

// Lines below are shaped like real speech-recognition problems at a table; all data here
// is synthetic and every name is invented.
const PARTY=['Thessa Brightwater','Oren Ashdown','Elric Vane','Garrick','Dawne',"Tal'mar The Wanderer","Ses'rin"];
/** Mis-hearings a GM might supply. Nothing like this is built into the app. */
const MISHEARD:Mishearing[]=[
  {heard:['Sesrin','Sezrin','Sessrin','Ses rin'],correct:"Ses'rin"},
  {heard:['Mother Gruel','Mother Growl'],correct:'Mother Grell'},
  {heard:['Tesa','Tessa'],correct:'Thessa'},
  {heard:['Elrik','Elrick'],correct:'Elric'},
  // Case-sensitive: "dawn" is an ordinary word.
  {heard:['Dawn'],correct:'Dawne',caseSensitive:true}
];

test('Speech-model artifacts: the echoed vocabulary prompt and CJK filler',()=>{
  assert.equal(isAsrArtifact('Vocabulary (proper nouns): Old Mother Grell, Thessa Brightwater, Ses\'rin.'),true);
  assert.equal(isAsrArtifact('嗯。'),true);
  assert.equal(isAsrArtifact('嗯哼。'),true);
  assert.equal(isAsrArtifact('   '),true);
  assert.equal(isAsrArtifact('I cast fire shield.'),false);
  assert.equal(isAsrArtifact('We talk about vocabulary later.'),false);
});

test('Table noise is recognised; short meaningful lines and numbers are kept',()=>{
  for(const noise of ['yeah.','Okay.','okay. okay.','hahaha.','heh heh heh heh.','ha ha ha ha.','mm-hmm.','uh huh.','Thank you.','Oh no!','um.'])
    assert.equal(isFiller(noise),true,noise);
  for(const keep of ['fourteen.','19','I attack the witch.','Do it.','Cowboy.','The heart is beating.','Run!'])
    assert.equal(isFiller(keep),false,keep);
});

test('No campaign is built in: without GM-supplied mis-hearings there are no fixed replacement rules',()=>{
  assert.deepEqual(buildNameRules(PARTY),[]);
  assert.deepEqual(buildNameRules([],[{heard:['x',''],correct:'Y'},{heard:['Ok'],correct:''}]),[],'blank or one-letter entries are ignored');
});

test('Misheard names become campaign spellings; ordinary words and possessives are untouched',()=>{
  const rules=buildNameRules(PARTY,MISHEARD);
  const fix=(text:string)=>correctNames(text,rules,PARTY).text;
  assert.equal(fix('Sesrin casts fire shield and Sezrin laughs.'),"Ses'rin casts fire shield and Ses'rin laughs.");
  assert.equal(fix('Mother Gruel bursts out of the house.'),'Mother Grell bursts out of the house.');
  assert.equal(fix('Tessa strikes the witch.'),'Thessa strikes the witch.');
  assert.equal(fix('Elrik attacks twice.'),'Elric attacks twice.');
  assert.equal(fix('Dawn wakes with spotty memories.'),'Dawne wakes with spotty memories.');
  // One edit away from a long party name is corrected from the party list alone.
  assert.equal(fix('Garick casts Wind Wall.'),'Garrick casts Wind Wall.');
  assert.equal(fix("Garrick's rope holds."),"Garrick's rope holds.");
  assert.equal(fix('Dawning light finds us resting.'),'Dawning light finds us resting.');
  assert.equal(fix('The dawn is grey.'),'The dawn is grey.');
  const result=correctNames('Mother Gruel attacks Sezrin.',rules,PARTY);
  assert.equal(result.changed,true);
  assert.ok(result.applied.length>=2);
});

test('A spelling the GM uses on purpose is never "corrected"',()=>{
  const names=[...PARTY,'Elrik the Bard'];
  assert.equal(correctNames('Elrik sings.',buildNameRules(names,MISHEARD),names).text,'Elrik sings.');
});

test('Roll20 speaker: the character, not the weapon or feature name',()=>{
  assert.equal(resolveRollActor('Dagger','damage: Thorn Dagger (Elric Vane) Mastery Nick (Dagger) Piercing Damage 9',PARTY),'Elric Vane');
  assert.equal(resolveRollActor('Rapier',"damage: Grandsire's Blade (Silvered) (Elric Vane) Mastery Vex (Rapier) Piercing Damage 7",PARTY),'Elric Vane');
  assert.equal(resolveRollActor('Oren Ashdown Effects Reliable Talent','check: Oren Ashdown Effects Reliable Talent Stealth (+11) { 21 }',PARTY),'Oren Ashdown');
  assert.equal(resolveRollActor('Thessa','roll: rolling 1d20 ( 2 ) = 2',PARTY),'Thessa Brightwater');
  assert.equal(resolveRollActor('','roll: (Elric Vane) Source action Description',PARTY),'Elric Vane');
  assert.equal(resolveRollActor("Ses'rin",'spell: Fire Shield',PARTY),"Ses'rin");
  assert.equal(resolveRollActor('Mother Grell','attack: Mother Grell bites',PARTY),'Mother Grell','non-party speakers are left alone');
});

const fixture=()=>{const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-clean-'));const store=new CaptureStore(path.join(dir,'c.sqlite'));return {store,done(){store.close();try{rmSync(dir,{recursive:true,force:true});}catch{}}};};

test('Stored speech is corrected on arrival from the GM vocabulary, with the words-as-heard kept, and deletion removes both',()=>{
  const f=fixture();
  try{
    const c=f.store.chronicle;
    c.extraNames=()=>["Ses'rin",'Garrick Stone'];
    const s=c.start('Synthetic Night');
    c.setRecordingArmed(s.id,true,true,false);
    const heard=c.add(s.id,'transcript','Player','Garick dominates Sezrin.',{consentAcknowledged:true});
    const plain=c.add(s.id,'transcript','Player','We loot the house.',{consentAcknowledged:true});
    const rows=c.entries(s.id);
    const fixed=rows.find(e=>e.id===heard.id)!;
    assert.equal(fixed.text,"Garrick dominates Ses'rin.");
    assert.equal(fixed.original,'Garick dominates Sezrin.');
    assert.equal(rows.find(e=>e.id===plain.id)!.original,null);
    // Search finds the corrected spelling.
    assert.equal(c.searchEntries(s.id,'Garrick').length,1);
    c.deleteEntry(s.id,heard.id);
    assert.equal((f.store.db.prepare('SELECT COUNT(*) AS n FROM bard_entry_originals').get() as {n:number}).n,0);
    c.add(s.id,'transcript','Player','Sesrin waves.',{consentAcknowledged:true});
    c.end(s.id);
    c.deleteSession(s.id,'Synthetic Night');
    assert.equal((f.store.db.prepare('SELECT COUNT(*) AS n FROM bard_entry_originals').get() as {n:number}).n,0);
  }finally{f.done();}
});

test('Repairing an old session: dry run changes nothing; applying keeps originals and clears stale recaps',()=>{
  const f=fixture();
  try{
    const c=f.store.chronicle;
    const s=c.start('Old Night');
    c.setRecordingArmed(s.id,true,true,false);
    // Simulate rows stored before cleanup existed.
    const insert=f.store.db.prepare('INSERT INTO bard_entries VALUES (?,?,?,?,?,?,?)');
    insert.run('00000000-0000-4000-8000-000000000001',s.id,'transcript','Player','Sezrin casts fire shield.',1,1);
    insert.run('00000000-0000-4000-8000-000000000002',s.id,'public-roll20','Dagger','damage: Thorn Dagger (Elric Vane) Piercing Damage 9',2,2);
    insert.run('00000000-0000-4000-8000-000000000003',s.id,'transcript','Player','We rest.',3,3);
    f.store.db.prepare("INSERT INTO characters VALUES ('c1','Elric Vane','{}','{}',1)").run();
    f.store.db.prepare("INSERT INTO characters VALUES ('c2',?,'{}','{}',1)").run("Ses'rin");
    c.end(s.id);
    c.saveRecap(s.id,'old draft','m');
    const preview=c.repairSessionNames(s.id,true);
    assert.deepEqual([preview.textFixed,preview.speakersFixed],[1,1]);
    assert.equal(c.entries(s.id)[0].text,'Sezrin casts fire shield.','dry run writes nothing');
    assert.ok(c.recap(s.id));
    c.repairSessionNames(s.id,false);
    const rows=c.entries(s.id);
    assert.equal(rows[0].text,"Ses'rin casts fire shield.");
    assert.equal(rows[0].original,'Sezrin casts fire shield.');
    assert.equal(rows[1].speaker,'Elric Vane');
    assert.equal(c.recap(s.id),null,'recaps built on the old text are cleared');
    assert.deepEqual([c.repairSessionNames(s.id,true).textFixed,c.repairSessionNames(s.id,true).speakersFixed],[0,0],'idempotent');
  }finally{f.done();}
});

test('Recap plan leaves table noise out but keeps it in the journal',()=>{
  const f=fixture();
  try{
    const c=f.store.chronicle;
    const s=c.start('Noise Night');
    c.setRecordingArmed(s.id,true,true,false);
    for(const text of ['yeah.','okay.','hahaha.','We break the heart of the house.'])c.add(s.id,'transcript','Player',text,{consentAcknowledged:true});
    c.end(s.id);
    const plan=c.recapPlan(s.id);
    assert.equal(plan.included.length,1);
    assert.equal(plan.skipped,3);
    assert.equal(c.entries(s.id).length,4);
  }finally{f.done();}
});

test('Audit flags real-world names and table talk in a recap; clean prose passes',()=>{
  const campaign=[...PARTY,'Mother Grell','Vorlag the Grey','Elowen','Brother Caddock','Greymoor','Mournvale'];
  const bad='The session ended as the Dungeon Master checked in with absent players Bob and Dawne. They planned their next game for Friday the ninth. '+
    "A disembodied voice of Dana Whitlock placed the blame on Ses'rin. Thessa rolled a natural twenty for twenty-eight radiant damage.";
  const audit=auditNarration(bad,[bad],[],campaign);
  assert.ok(audit.offCampaignNames.includes('Bob'),audit.offCampaignNames.join(','));
  assert.ok(audit.offCampaignNames.some(n=>/Dana|Whitlock/.test(n)));
  const kinds=audit.tableTalk.join(' | ');
  for(const kind of ['scheduling','the table itself','dice or rules mechanics','damage numbers'])assert.match(kinds,new RegExp(kind));
  assert.equal(audit.needsAcknowledgement,true);
  const second=auditNarration('They chose to end the session early so Bob could rest. For an hour he was playing the wrong character.',[],[],campaign);
  // One flag per kind per sentence: both sentences are caught.
  assert.equal(second.tableTalk.length,2,second.tableTalk.join(' | '));
  assert.match(second.tableTalk.join(' | '),/end the session.*wrong character/);
  assert.ok(second.offCampaignNames.includes('Bob'));
  const good="Last time, Ses'rin bargained with Vorlag the Grey while Mother Grell's house stalked the woods. Thessa's radiant light finally burned the witch away, and the house fell still.";
  const clean=auditNarration(good,[good],[],campaign);
  assert.deepEqual(clean.offCampaignNames,[]);
  assert.deepEqual(clean.tableTalk,[]);
});

test('An over-long script is tightened once and names are fixed in the final draft',async()=>{
  const f=fixture();
  try{
    const c=f.store.chronicle;
    const s=c.start('Long Night');
    c.setRecordingArmed(s.id,true,true,false);
    c.add(s.id,'transcript','Player',"Ses'rin and I fight Mother Grell.",{consentAcknowledged:true});
    c.end(s.id);
    const session=c.sessions().find(x=>x.id===s.id)!;
    const prompts:string[]=[];
    const long=Array(400).fill('Sezrin fought on.').join(' ');
    const fetchImpl=(async(_u:unknown,o:any)=>{
      const user=JSON.parse(o.body).messages[1].content as string;prompts.push(user);
      const content=/^Rewrite it to at most|words; the limit is/m.test(user)?'Sezrin and the party broke the witch. The house fell still.':user.startsWith('Write a player-facing')?long:'- The party fought Mother Grell.';
      return {ok:true,json:async()=>({choices:[{message:{content}}]})};
    }) as unknown as typeof fetch;
    const out=await generateSessionPlayerRecap(session,c.wholeSessionEvidence(s.id,[]),'',90,{connection:{url:'http://127.0.0.1:1337',key:'k',model:'m'},fetchImpl,names:[...PARTY,'Mother Grell','Old Mill','Vorlag Keep']});
    assert.equal(out.draft,"Ses'rin and the party broke the witch. The house fell still.");
    assert.equal(prompts.filter(p=>/the limit is/.test(p)).length,1,'exactly one tightening pass');
    const narration=prompts.find(p=>p.startsWith('Write a player-facing'))!;
    assert.match(narration,/^Write a player-facing "The Story So Far" recap/);
    assert.match(narration,/at most 185 words/);
    assert.match(narration,/Spell these names exactly: .*Ses'rin/);
    assert.doesNotMatch(narration,/Old Mill|Vorlag Keep/,'unmentioned places are not suggested to the narrator');
    assert.doesNotMatch(narration,/evocative invitation/);
  }finally{f.done();}
});

test('Table talk in a fresh draft triggers one story-terms rewrite even when the length is fine',async()=>{
  const f=fixture();
  try{
    const c=f.store.chronicle;
    const s=c.start('Talk Night');
    c.setRecordingArmed(s.id,true,true,false);
    c.add(s.id,'transcript','Player','Thessa burns the witch.',{consentAcknowledged:true});
    c.end(s.id);
    const session=c.sessions().find(x=>x.id===s.id)!;
    const polish:string[]=[];
    const fetchImpl=(async(_u:unknown,o:any)=>{
      const user=JSON.parse(o.body).messages[1].content as string;
      if(user.startsWith('Rewrite it to at most'))polish.push(user);
      const content=user.startsWith('Rewrite it to at most')?'Thessa\'s light burned the witch away.':user.startsWith('Write a player-facing')?'Thessa rolled a natural twenty for twenty-eight radiant damage.':'- Thessa burned the witch.';
      return {ok:true,json:async()=>({choices:[{message:{content}}]})};
    }) as unknown as typeof fetch;
    const out=await generateSessionPlayerRecap(session,c.wholeSessionEvidence(s.id,[]),'',90,{connection:{url:'http://127.0.0.1:1337',key:'k',model:'m'},fetchImpl,names:PARTY});
    assert.equal(out.draft,"Thessa's light burned the witch away.");
    assert.equal(polish.length,1);
    assert.match(polish[0],/natural twenty/);
  }finally{f.done();}
});
