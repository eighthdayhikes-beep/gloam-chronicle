import test from 'node:test';
import assert from 'node:assert/strict';
import {roll20Activity,parseCapturedRoll20} from '../src/capture/roll20-activity.ts';
import {CaptureStore} from '../src/desktop/store.ts';

const oldBurst="Thessa SourceEvocation Cantrip Range120ft. Components:V, S Sorcerous Burst{9} Roll DamagesClick";

test('Attack, base damage, critical damage, and combined damage remain separate',()=>{
  const summary='Ember Bolt (Fixture Hero) Source1st Level Evocation Range60ft. Components:V, S Ember Bolt{19}{24} Fire Damage12 Fire (Bonus) Damage4 Fire Critical Damage8 TotalsTotal Damage16 Total Critical Damage8 Total Combined24';
  const card=roll20Activity({summary},'spell',[])!;
  assert.equal(card.title,'Ember Bolt');
  assert.deepEqual(card.results.map(({label,values})=>[label,values]),[
    ['Attack rolls',[19,24]],['Total damage',[16]],['Critical damage',[8]],['Combined damage',[24]]
  ]);
  assert.deepEqual(card.damage.map(({type,amount,critical})=>[type,amount,critical]),[
    ['fire',12,false],['fire',4,false],['fire',8,true]
  ]);
});

test('Only labeled or positionally unambiguous roll numbers become results',()=>{
  const card=(summary:string)=>roll20Activity({summary},'roll',['Fixture Hero'])!;
  assert.deepEqual(card('Fixture Hero Longsword Attack Roll: {18} Slashing Damage: {7} Fire Damage {3}').results.map(result=>result.values),[[18]]);
  assert.deepEqual(card('Fixture Hero Longsword Attack Roll: 18 Slashing Damage: 7').results.map(result=>result.values),[[18],[7]]);
  assert.deepEqual(card('Fixture Hero Longsword Attack Roll: {18} Slashing Damage: {7} Fire Damage {3}').damage.map(part=>part.amount),[7,3]);
  assert.deepEqual(card('Fixture Hero Longsword {20} Roll Damage Click').results[0].values,[20]);
  assert.deepEqual(card('Ember Bolt (Fixture Hero) Source 1st Level Evocation Description The target takes Fire Damage 2d6.').results,[]);
  assert.deepEqual(card('Ember Bolt (Fixture Hero) Source 1st Level Evocation Description The target takes Fire Damage 2d6.').damage,[]);
  assert.deepEqual(card('Ember Bolt (Fixture Hero) Fire Damage 2d6').damage,[]);
  assert.deepEqual(card('Fixture Hero Fire Damage 0').results.map(result=>result.values),[[0]]);
  assert.deepEqual(card('Fixture Hero 7 Fire damage').results.map(result=>result.values),[[7]]);
  assert.deepEqual(card('Fixture Hero Fire Damage: 7.').results.map(result=>result.values),[[7]]);
  assert.deepEqual(card('Fixture Hero Fire Damage7Cold Damage3Total Damage10').damage.map(part=>part.amount),[7,3]);
  assert.deepEqual(card('Fixture Hero Fire Damage: 7.5').results,[]);
});

test('Spell upcast metadata stays out of titles, and long new captures keep their totals',()=>{
  const cast='Fixture Hero Source1st Level Evocation (Cast at 2nd Level) Range60ft. Cast at2nd Level Components:V, S, M (a gem worth 50+ gp) Ember Bolt{24} Roll Damage Click';
  const legacy={summary:cast,actor:'Fixture Hero',action:'spell',details:{spell:'Fixture Hero Source 1st Level Evocation'}};
  assert.equal(roll20Activity(legacy,'spell',[])?.title,'Ember Bolt');
  const raw='Ember Bolt (Fixture Hero) Source 1st Level Evocation '+('metadata '.repeat(100))+'Fire Damage 7 Total Damage 7';
  const captured=parseCapturedRoll20(raw)!;
  assert.equal(captured.summary,raw);
  assert.deepEqual(roll20Activity(captured,captured.action,[])?.results.map(result=>result.values),[[7]]);
});

test('The saved compact Sorcerous Burst card recovers its title, actor and attack roll',()=>{
  const stored={action:'roll',total:null,actor:'',summary:oldBurst};
  const card=roll20Activity(stored,'roll',[])!;
  assert.deepEqual([card.title,card.actor,card.label,card.results[0]?.label,card.results[0]?.values],
    ['Sorcerous Burst',"Thessa",'Spell','Attack roll',[9]]);
  assert.equal(card.capturedText,oldBurst);
  assert.equal(stored.action,'roll','A formatting read does not rewrite historical data');
});

test('Formatted cards cover the distinct Roll20 action types without inventing outcomes',()=>{
  const known=['Fixture Hero'];
  const cases=[
    ['Fixture Hero Longsword{12}{19} Roll DamagesClick','attack','Longsword',[12,19]],
    ['Fixture Hero Perception (+ 3){16}','check','Perception',16],
    ['Fixture Hero Dexterity Saving Throw (+4){4}','save','Dexterity Saving Throw',4],
    ['Fixture Hero Initiative (+0){0}','initiative','Initiative',0],
    ['Bane (Fixture Hero) Source1st Level Enchantment SaveCharisma DC13','spell','Bane',13],
    ['Cure Wounds (Fixture Hero) Source1st Level Abjuration Healing12','healing','Cure Wounds',12],
    ['Chromatic Orb (Fixture Hero) Source1st Level Evocation Fire Damage17 TotalsTotal Damage17','damage','Chromatic Orb',17],
    ['Channel Divinity (Fixture Hero) Sourceaction DescriptionA fictional feature mentions an effect.','feature','Channel Divinity',null],
    ['rolling 1d20(16)=16','roll','1d20',16]
  ] as const;
  for(const [summary,kind,title,result] of cases){
    const card=roll20Activity({summary},'roll',known)!;
    assert.deepEqual([card.action,card.title,card.results[0]?.values??null],[kind,title,typeof result==='number'?[result]:result],summary);
  }
  const lacking=roll20Activity({summary:'Rolling 2d6 + 3'},'roll',known)!;
  assert.equal(lacking.actor,'Actor not captured');
  assert.deepEqual(lacking.results,[]);
  assert.equal(lacking.description,'');
});

test('Compacted private text stays out of activity and the actual database read formats old rows',()=>{
  assert.equal(parseCapturedRoll20('PrivateRoll: Attack Total: 19'),null);
  assert.equal(parseCapturedRoll20('Attack Total: 19 '+ 'x'.repeat(820)+' GMOnly'),null);
  const store=new CaptureStore(':memory:');
  try{
    const insert=store.db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?)');
    insert.run('old-roll','roll20','https://app.roll20.net/editor/?viewas=','roll',JSON.stringify({summary:oldBurst,action:'roll'}),101,102);
    insert.run('old-private','roll20','https://app.roll20.net/editor/?viewas=','roll',JSON.stringify({summary:'PrivateRoll: Attack Total: 19'}),103,104);
    const activity=store.workspace('activity');
    assert.equal(activity.events.length,1);
    assert.equal(activity.events[0].activity?.title,'Sorcerous Burst');
    assert.equal(activity.events[0].observed,101);
    assert.deepEqual(store.dashboard().latestRolls[0].results[0]?.values,[9]);
    assert.equal(store.db.prepare('SELECT kind FROM events WHERE id=?').get('old-roll')?.kind,'roll');
  }finally{store.close();}
});

test('Activity sorts by when events happened, including a roll delivered late',()=>{
  const store=new CaptureStore(':memory:');
  try{
    const insert=store.db.prepare('INSERT INTO events VALUES (?,?,?,?,?,?,?)');
    insert.run('late-roll','roll20','fixture','roll',JSON.stringify({summary:'rolling 1d20(9)=9'}),100,500);
    insert.run('recent-roll','roll20','fixture','roll',JSON.stringify({summary:'rolling 1d20(16)=16'}),200,300);
    insert.run('recent-sheet','dndbeyond','fixture','sheet',JSON.stringify({section:'ACTIONS'}),250,270);
    assert.deepEqual(store.workspace('activity').events.map(e=>e.id),['recent-sheet','recent-roll','late-roll']);
    assert.deepEqual(store.dashboard().latestRolls.map(e=>e.id),['recent-roll','late-roll']);
  }finally{store.close();}
});
