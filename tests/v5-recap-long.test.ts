/**
 * Recap checks on a LONG synthetic session.
 * A deterministic stub stands in for Jan (no network, Jan is never started or configured).
 * Everything here is synthetic: invented names, invented events, throwaway databases.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {CaptureStore} from '../src/desktop/store.ts';
import {
  auditRecapCitations,citedEvidenceIds,evidenceId,generateChronicle,generatePlayerRecap,generateSessionPlayerRecap,
  revisePlayerRecap,playerScriptExport,gmChronicleExport,type JanConnection
} from '../src/desktop/recap.ts';
import {isAsrArtifact,isFiller} from '../src/desktop/transcript-cleanup.ts';
import type {BardEntry} from '../src/desktop/chronicle.ts';

const conn:JanConnection={url:'http://127.0.0.1:1337',key:'fixture',model:'stub-model'};
const PARTY=['Ana Wren','Bo Kestrel','Cara Ash'];
const SPOILERS='Vexmoor\nAshen Key';
const TITLE='Synthetic Long Vigil';
/** Markers that must never reach the player-recap model unless the GM allows that exact item. */
const PRIVATE_MARKERS=/GMNOTE-\d+|SPOILWORD-\d+|HIDDENCTX-\d+|Vexmoor|Ashen Key/;
const COUNTS={seen:320,rolls:80,gmNotes:20,spoilerWord:12,secretContext:12,filler:10};

interface Fixture{dir:string;file:string;store:CaptureStore;reopen():CaptureStore;done():void}
function fixture():Fixture{
  const dir=mkdtempSync(path.join(tmpdir(),'ravenloft-v5-recap-long-'));
  const file=path.join(dir,'campaign.sqlite');
  const f:Fixture={dir,file,store:open(file),
    reopen(){f.store.close();f.store=open(file);return f.store;},
    done(){try{f.store.close();}catch{}try{rmSync(dir,{recursive:true,force:true});}catch{}}};
  return f;
}
function open(file:string){const store=new CaptureStore(file);store.chronicle.extraNames=()=>PARTY;return store;}

/** Hundreds of evidence items: table speech, public rolls, GM-only notes, spoiler words, secret-sounding lines, noise. */
function seedLong(store:CaptureStore){
  const s=store.chronicle.start(TITLE);
  store.chronicle.setRecordingArmed(s.id,true,true,false);
  const base=Date.now()-3*3600_000;let t=0;
  const at=()=>({observedAt:base+(t++)*15_000});
  const ids={seen:[] as string[],rolls:[] as string[],gmNotes:[] as string[],spoilerWord:[] as string[],secretContext:[] as string[]};
  for(let i=0;i<COUNTS.seen;i++){
    const who=PARTY[i%3];
    ids.seen.push(store.chronicle.add(s.id,'transcript',who,'SEEN-'+i+' '+who.split(' ')[0]+' searched room '+i+' of the drowned mill by lantern light.',{...at(),consentAcknowledged:true}).id);
    if(i%4===0)ids.rolls.push(store.chronicle.add(s.id,'public-roll20',PARTY[(i/4)%3],PARTY[(i/4)%3].split(' ')[0]+' Investigation (+3) { '+(5+i%15)+' }',at()).id);
    if(i%16===0&&ids.gmNotes.length<COUNTS.gmNotes)ids.gmNotes.push(store.chronicle.add(s.id,'gm-note','GM','GMNOTE-'+ids.gmNotes.length+' the miller keeps a ledger of the drowned.',at()).id);
    if(i%26===5&&ids.spoilerWord.length<COUNTS.spoilerWord)ids.spoilerWord.push(store.chronicle.add(s.id,'transcript','GM','SPOILWORD-'+ids.spoilerWord.length+' Vexmoor waits beneath the wheel.',{...at(),consentAcknowledged:true}).id);
    if(i%26===13&&ids.secretContext.length<COUNTS.secretContext)ids.secretContext.push(store.chronicle.add(s.id,'transcript','GM','HIDDENCTX-'+ids.secretContext.length+' the party does not know the wheel turns at night.',{...at(),consentAcknowledged:true}).id);
    if(i%32===7)store.chronicle.add(s.id,'transcript',who,'yeah.',{...at(),consentAcknowledged:true});
  }
  store.chronicle.end(s.id);
  store.chronicle.setSpoilerTerms(SPOILERS);
  return {s,ids};
}

/** Deterministic Jan stand-in. Every answer is built only from the prompt it received. */
function stubJan(opts:{narration?:(knowledge:string)=>string;finalGm?:(prompt:string)=>string}={}){
  const calls:{system:string;user:string}[]=[];
  const fetchImpl=(async(url:unknown,o:any)=>{
    assert.equal(url,'http://127.0.0.1:1337/v1/chat/completions','stub only answers the loopback Jan URL');
    const body=JSON.parse(o.body);const system:string=body.messages[0].content,user:string=body.messages[1].content;
    calls.push({system,user});
    let content='';
    if(system.startsWith("You extract what the PLAYERS'")){
      // Player facts: one short fact per log line ("- Speaker: first words").
      content=user.split('\n').filter(l=>/^- [^:]+: /.test(l)).map(l=>{const [who,...rest]=l.slice(2).split(': ');return '- '+who+': '+rest.join(': ').split(/\s+/).slice(0,2).join(' ');}).join('\n');
    }else if(system.startsWith('You write an evocative')){
      const knowledge=user.slice(user.indexOf('--- BEGIN GM-AUTHORIZED KNOWLEDGE ---'),user.indexOf('--- END GM-AUTHORIZED KNOWLEDGE ---'));
      content=opts.narration?opts.narration(knowledge):
        'Through the grey mist, '+PARTY.filter(n=>knowledge.includes(n)).join(' and ')+' searched the drowned mill by lantern light. '+
        'Room after room gave up only dust and cold water. Now they stand at the mill door, waiting for dawn.';
    }else if(user.includes('Extract only explicit chronological events')){
      // GM brief: one cited line per evidence line in this group.
      content=[...user.matchAll(/^\[(E-[A-F0-9]{12})\] \S+ \S+ \/ ([^:]+): (.*)$/gm)].map(m=>'- ['+m[1]+'] '+m[2]+' '+m[3].split(/\s+/).slice(0,4).join(' ')).join('\n');
    }else if(user.startsWith('Compress these evidence-grounded')){
      content=user.split('\n').filter(l=>l.startsWith('- [E-')).filter((_,i)=>i%3===0).join('\n');
    }else if(user.startsWith('Write a PRIVATE GM session recap')){
      content=opts.finalGm?opts.finalGm(user):'## Chronological recap\n'+[...new Set([...user.matchAll(/\[(E-[A-F0-9]{12})\]/g)].map(m=>m[1]))].slice(0,8).map(id=>'- An event ['+id+'].').join('\n');
    }else content='Unrecognised stub prompt';
    return {ok:true,json:async()=>({choices:[{message:{content}}]})};
  }) as unknown as typeof fetch;
  return {calls,fetchImpl,playerPrompts:()=>calls.filter(c=>!c.system.startsWith('You are the Invisible Bard')).map(c=>c.user).join('\n')};
}

test('Long session plan: party-witnessed lines are used; every GM note, spoiler-word and secret-sounding line is held',()=>{
  const f=fixture();
  try{
    const {s,ids}=seedLong(f.store);
    assert.ok(f.store.chronicle.entryCount(s.id)>=450,'hundreds of evidence items');
    const plan=f.store.chronicle.recapPlan(s.id);
    assert.equal(plan.included.length,COUNTS.seen+COUNTS.rolls);
    assert.equal(plan.skipped,COUNTS.filler);
    const held=new Map(plan.held.map(h=>[h.entry.id,h.reasons]));
    assert.equal(plan.held.length,COUNTS.gmNotes+COUNTS.spoilerWord+COUNTS.secretContext);
    for(const id of ids.gmNotes)assert.deepEqual(held.get(id),['gm-note']);
    for(const id of ids.spoilerWord)assert.deepEqual(held.get(id),['secret-word']);
    for(const id of ids.secretContext)assert.deepEqual(held.get(id),['secret-context']);
    assert.equal(plan.included.some(e=>PRIVATE_MARKERS.test(e.text)),false);
  }finally{f.done();}
});

test('Long whole-session player recap: no GM secret or spoiler reaches the stub unless that exact item is allowed',async()=>{
  const f=fixture();
  try{
    const {s,ids}=seedLong(f.store);
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const jan=stubJan();
    const evidence=f.store.chronicle.wholeSessionEvidence(s.id,[]);
    const out=await generateSessionPlayerRecap(session,evidence,'',180,{connection:conn,fetchImpl:jan.fetchImpl,names:PARTY});
    assert.ok(jan.calls.length>=3,'long session is condensed in several calls');
    const sent=jan.playerPrompts();
    assert.match(sent,/SEEN-0 /);assert.match(sent,new RegExp('SEEN-'+(COUNTS.seen-1)+' '),'the last witnessed line is sent too (no truncation)');
    assert.doesNotMatch(sent,PRIVATE_MARKERS);
    assert.doesNotMatch(out.knowledge,PRIVATE_MARKERS);
    // Spoiler words themselves are never sent either.
    assert.doesNotMatch(sent,/Vexmoor|Ashen/);
    // Allowing exactly one GM note and one secret-sounding line adds only those two.
    const allow=[ids.gmNotes[3],ids.secretContext[5]];
    const jan2=stubJan();
    await generateSessionPlayerRecap(session,f.store.chronicle.wholeSessionEvidence(s.id,allow),'',180,{connection:conn,fetchImpl:jan2.fetchImpl,names:PARTY});
    const sent2=jan2.playerPrompts();
    assert.deepEqual([...new Set([...sent2.matchAll(/GMNOTE-\d+|HIDDENCTX-\d+|SPOILWORD-\d+/g)].map(m=>m[0]))].sort(),['GMNOTE-3','HIDDENCTX-5']);
    // A non-held or foreign id cannot be smuggled in as an "approved held" item.
    assert.throws(()=>f.store.chronicle.wholeSessionEvidence(s.id,[ids.seen[0]]),/no longer held/);
    assert.throws(()=>f.store.chronicle.wholeSessionEvidence(s.id,['not-an-id']),/Invalid approved items/);
  }finally{f.done();}
});

test('Hand-picked long recap uses only the selected entries and refuses oversize or foreign selections',async()=>{
  const f=fixture();
  try{
    const {s,ids}=seedLong(f.store);
    const other=f.store.chronicle.start('Other synthetic night');
    const foreign=f.store.chronicle.add(other.id,'gm-note','GM','FOREIGN-1 unrelated note');
    f.store.chronicle.end(other.id);
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const pick=[...ids.seen.slice(0,98),ids.gmNotes[0]];
    const evidence=f.store.chronicle.playerSafeEvidence(s.id,pick);
    const jan=stubJan();
    const out=await generatePlayerRecap(session,evidence,'',90,{connection:conn,fetchImpl:jan.fetchImpl});
    const sent=jan.playerPrompts();
    assert.match(sent,/GMNOTE-0 /,'an explicitly selected GM note is used');
    assert.doesNotMatch(sent,/GMNOTE-[1-9]|SPOILWORD|HIDDENCTX|SEEN-98 |SEEN-99 /);
    assert.equal(out.selectedCount,99);
    assert.throws(()=>f.store.chronicle.playerSafeEvidence(s.id,ids.seen.slice(0,101)),/Invalid approved evidence selection/);
    assert.throws(()=>f.store.chronicle.playerSafeEvidence(s.id,[foreign.id]),/no longer exists in this session/);
  }finally{f.done();}
});

test('Draft is editable, needs GM approval, and a revision or invented content needs a fresh approval',async()=>{
  const f=fixture();
  try{
    const {s}=seedLong(f.store);
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const jan=stubJan();
    const out=await generateSessionPlayerRecap(session,f.store.chronicle.wholeSessionEvidence(s.id,[]),'',180,{connection:conn,fetchImpl:jan.fetchImpl,names:PARTY});
    assert.equal(out.gmReviewRequired,true);
    const saved=f.store.chronicle.saveSessionPlayerRecap(s.id,out.draft,out.model,180,[],'',out.knowledge);
    assert.equal(saved.reviewed,0,'a generated draft is never pre-approved');
    assert.throws(()=>playerScriptExport(saved,[]),/must approve/);
    // The clean stub narration passes the audit with no flags.
    const audit=f.store.chronicle.auditPlayerDraft(s.id,out.draft);
    assert.deepEqual({spoiler:audit.spoilerHits,unsupported:audit.unsupportedNames,needs:audit.needsAcknowledgement},{spoiler:[],unsupported:[],needs:false});
    // Invented content is caught: a spoiler word blocks approval, an invented name needs acknowledgement.
    assert.throws(()=>f.store.chronicle.approvePlayerRecap(s.id,out.draft+' Vexmoor stirred below.'),/spoiler terms: Vexmoor/);
    const invented=out.draft+' Then Lord Grimsby of Thornwick betrayed them.';
    const flagged=f.store.chronicle.auditPlayerDraft(s.id,invented);
    assert.ok(flagged.unsupportedNames.includes('Grimsby')&&flagged.unsupportedNames.includes('Thornwick'),flagged.unsupportedNames.join(','));
    assert.throws(()=>f.store.chronicle.approvePlayerRecap(s.id,invented),/confirm they are player-safe/);
    assert.equal(f.store.chronicle.playerRecap(s.id)!.reviewed,0,'refused approvals change nothing');
    // The GM edits the draft and approves the edited text.
    const edited=out.draft.replace('waiting for dawn','listening to the wheel');
    const approved=f.store.chronicle.approvePlayerRecap(s.id,edited);
    assert.ok(approved.reviewed>0);assert.equal(approved.draft,edited);
    assert.equal(playerScriptExport(approved,f.store.chronicle.auditPlayerDraft(s.id,approved.draft).spoilerHits),'THE STORY SO FAR\n\n'+edited+'\n');
    // A revision replaces the approved text and must be approved again.
    const rev=await revisePlayerRecap(session,approved.draft,'Make it shorter',approved.knowledge!,approved.safe_notes,approved.duration,{connection:conn,fetchImpl:stubJan({narration:()=>'Ana Wren searched the drowned mill.'}).fetchImpl,names:PARTY});
    const next=f.store.chronicle.saveRevisedPlayerRecap(s.id,rev.draft,rev.model);
    assert.equal(next.reviewed,0);
    assert.throws(()=>playerScriptExport(next,[]),/must approve/);
  }finally{f.done();}
});

test('Reviewer corrections and the approved script survive a store close/reopen ("restart")',async()=>{
  const f=fixture();
  try{
    const {s,ids}=seedLong(f.store);
    // Corrections: a line now naming a spoiler is held; a secret-sounding line corrected to plain speech is used;
    // an event suggestion is confirmed and another dismissed.
    f.store.chronicle.editEntry(s.id,ids.seen[10],'SEEN-10 Ana saw the Ashen Key glint in the mud.');
    f.store.chronicle.editEntry(s.id,ids.secretContext[0],'HIDDENCTX-0 Bo said the wheel was turning.');
    const candidates=f.store.chronicle.eventCandidates(s.id,250);
    assert.ok(candidates.length>=2,'synthetic lines produce event suggestions');
    f.store.chronicle.reviewEventCandidate(s.id,candidates[0].id,'confirmed');
    f.store.chronicle.reviewEventCandidate(s.id,candidates[1].id,'dismissed');
    const before=f.store.chronicle.recapPlan(s.id);
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const jan=stubJan();
    const out=await generateSessionPlayerRecap(session,f.store.chronicle.wholeSessionEvidence(s.id,[]),'The party knows the mill is drowned.',180,{connection:conn,fetchImpl:jan.fetchImpl,names:PARTY});
    const sent=jan.playerPrompts();
    assert.doesNotMatch(sent,/SEEN-10 |Ashen/,'a correction that adds a spoiler holds the line back');
    assert.match(sent,/HIDDENCTX-0 Bo said the wheel/,'a correction that removes the secret context makes it usable');
    f.store.chronicle.saveSessionPlayerRecap(s.id,out.draft,out.model,180,[],'The party knows the mill is drowned.',out.knowledge);
    const edited=out.draft+' The mill wheel creaked behind them.';
    const approved=f.store.chronicle.approvePlayerRecap(s.id,edited);

    const store=f.reopen();
    const entry=(id:string)=>store.chronicle.entries(s.id).find(e=>e.id===id)!;
    assert.equal(entry(ids.seen[10]).text,'SEEN-10 Ana saw the Ashen Key glint in the mud.');
    assert.equal(entry(ids.secretContext[0]).text,'HIDDENCTX-0 Bo said the wheel was turning.');
    const after=store.chronicle.recapPlan(s.id);
    assert.deepEqual(after.included.map(e=>e.id),before.included.map(e=>e.id));
    assert.deepEqual(after.held.map(h=>[h.entry.id,h.reasons]),before.held.map(h=>[h.entry.id,h.reasons]));
    const statuses=new Map(store.chronicle.eventCandidates(s.id,250).map(c=>[c.id,c.status]));
    assert.equal(statuses.get(candidates[0].id),'confirmed');
    assert.equal(statuses.get(candidates[1].id),'dismissed');
    assert.deepEqual(store.chronicle.spoilerTerms(),['Vexmoor','Ashen Key']);
    const reloaded=store.chronicle.playerRecap(s.id)!;
    assert.equal(reloaded.draft,edited);assert.equal(reloaded.reviewed,approved.reviewed);
    assert.equal(reloaded.safe_notes,'The party knows the mill is drowned.');
    assert.equal(reloaded.knowledge,out.knowledge);
    assert.deepEqual(store.chronicle.auditPlayerDraft(s.id,reloaded.draft).spoilerHits,[]);
    assert.equal(playerScriptExport(reloaded,store.chronicle.auditPlayerDraft(s.id,reloaded.draft).spoilerHits),'THE STORY SO FAR\n\n'+edited+'\n');
    // A correction after approval clears the now-stale script instead of keeping it approved.
    store.chronicle.editEntry(s.id,ids.seen[20],'SEEN-20 Cara heard the wheel.');
    assert.equal(store.chronicle.playerRecap(s.id),null);
  }finally{f.done();}
});

test('Export: a new secret word added after approval blocks the player export; the text is exactly the approved script',async()=>{
  const f=fixture();
  try{
    const {s}=seedLong(f.store);
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const out=await generateSessionPlayerRecap(session,f.store.chronicle.wholeSessionEvidence(s.id,[]),'',90,{connection:conn,fetchImpl:stubJan().fetchImpl,names:PARTY});
    f.store.chronicle.saveSessionPlayerRecap(s.id,out.draft,out.model,90,[],'',out.knowledge);
    const approved=f.store.chronicle.approvePlayerRecap(s.id,out.draft);
    const text=playerScriptExport(approved,f.store.chronicle.auditPlayerDraft(s.id,approved.draft).spoilerHits);
    assert.ok(text.startsWith('THE STORY SO FAR\n\n'));
    assert.equal(text.slice('THE STORY SO FAR\n\n'.length,-1),approved.draft);
    assert.doesNotMatch(text,PRIVATE_MARKERS);assert.doesNotMatch(text,/\[E-|SEEN-/);
    f.store.chronicle.setSpoilerTerms(SPOILERS+'\ndrowned mill');
    assert.throws(()=>playerScriptExport(approved,f.store.chronicle.auditPlayerDraft(s.id,approved.draft).spoilerHits),/spoiler terms \(drowned mill\)/);
    assert.throws(()=>playerScriptExport(null,[]),/must approve/);
  }finally{f.done();}
});

test('Long private GM recap: chunked, compressed, every citation is real evidence of THIS session',async()=>{
  const f=fixture();
  try{
    const {s}=seedLong(f.store);
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const evidence=f.store.chronicle.entries(s.id).filter(e=>e.source!=='transcript'||!(isAsrArtifact(e.text)||isFiller(e.text)));
    const jan=stubJan();
    const out=await generateChronicle(session,evidence,{connection:conn,fetchImpl:jan.fetchImpl});
    assert.ok(out.groupCount>=4,'hundreds of items are split into evidence groups: '+out.groupCount);
    assert.ok(out.compressionPasses>=1,'briefs are compressed before the final prompt');
    assert.equal(out.citationAudit.needsReview,false);
    assert.doesNotMatch(out.draft,/EVIDENCE AUDIT WARNING/);
    const known=new Set(evidence.map(evidenceId));
    const cited=citedEvidenceIds(out.draft);
    assert.ok(cited.length>0&&cited.every(id=>known.has(id)));
    // Every brief cites only IDs that were in its own evidence group (stub is grounded by construction; the prompts prove the IDs were provided).
    for(const call of jan.calls.filter(c=>c.user.includes('Extract only explicit chronological events')))
      for(const id of citedEvidenceIds(call.user))assert.ok(known.has(id));
    // GM export: the draft plus one appendix line per evidence entry of this session, nothing else.
    const recap=f.store.chronicle.saveRecap(s.id,out.draft,out.model);
    const all=f.store.chronicle.entries(s.id);
    const md=gmChronicleExport(session,recap,all);
    assert.match(md,/^# Synthetic Long Vigil\n\n\*\*PRIVATE GM CHRONICLE — UNREVIEWED DRAFT\*\*/);
    const appendix=md.slice(md.indexOf('## Evidence appendix (GM only)\n\n')+'## Evidence appendix (GM only)\n\n'.length).trimEnd().split('\n');
    assert.equal(appendix.length,all.length);
    assert.deepEqual(appendix.map(l=>l.slice(3,17)),all.map(evidenceId));
    assert.match(gmChronicleExport(session,f.store.chronicle.markReviewed(s.id,out.draft),all),/PRIVATE GM CHRONICLE — REVIEWED/);
    // Windows line breaks inside an entry never split one appendix line into several.
    const multi=gmChronicleExport(session,recap,[{...all[0],text:'line one\r\nline two\rline three'}]);
    assert.match(multi,/: line one line two line three\n$/);
  }finally{f.done();}
});

test('Invented citations are flagged even inside lists, parentheses, wrong-length or from another session',async()=>{
  const f=fixture();
  try{
    const {s}=seedLong(f.store);
    const other=f.store.chronicle.start('Unrelated synthetic night');
    const foreign=f.store.chronicle.add(other.id,'gm-note','GM','FOREIGN-2 unrelated');
    f.store.chronicle.end(other.id);
    const entries=f.store.chronicle.entries(s.id);
    const real=evidenceId(entries[0]),real2=evidenceId(entries[1]);
    const check=(draft:string)=>auditRecapCitations(draft,entries);
    assert.equal(check('Fine ['+real+'] and ['+real2+'].').needsReview,false);
    assert.equal(check('Listed ['+real+', '+real2+'] and ('+real+'; '+real2+').').needsReview,false);
    assert.deepEqual(check('List hides a fake ['+real+', E-DEADBEEFDEAD].').unknownReferences,['E-DEADBEEFDEAD']);
    assert.deepEqual(check('Parenthesised fake ('+real+', E-0BADC0FFEE00) ['+real+'].').unknownReferences,['E-0BADC0FFEE00']);
    assert.deepEqual(check('Truncated ['+real+'] and [E-A1B2C3].').unknownReferences,['E-A1B2C3']);
    assert.deepEqual(check('Bare '+evidenceId(foreign)+' from another session ['+real+'].').unknownReferences,[evidenceId(foreign)]);
    assert.equal(check('A note to e-mail the party (E-mail later) ['+real+'].').needsReview,false,'ordinary words are not citations');
    // Short or malformed E- tokens inside a citation group are citations, reported as unknown.
    assert.deepEqual(check('Invented short ['+real+'] and [E-12].').unknownReferences,['E-12']);
    assert.deepEqual(check('Invented letter ['+real+', E-A].').unknownReferences,['E-A']);
    assert.deepEqual(check('Malformed ('+real+'; E-12-34) and [E-].').unknownReferences,['E-12-34','E-']);
    assert.equal(check('Only short [E-12].').needsReview,true);
    assert.equal(check('No citations at all.').needsReview,true);
    // End to end: the final draft lists a real ID beside an invented one; the draft carries the warning.
    const session=f.store.chronicle.sessions().find(x=>x.id===s.id)!;
    const jan=stubJan({finalGm:()=>'The party fled the mill ['+real+', E-DEADBEEFDEAD].'});
    const out=await generateChronicle(session,entries,{connection:conn,fetchImpl:jan.fetchImpl});
    assert.equal(out.citationAudit.needsReview,true);
    assert.match(out.draft,/EVIDENCE AUDIT WARNING:.*\[E-DEADBEEFDEAD\]/);
  }finally{f.done();}
});

test('Archived long session: no recap, plan, evidence, approval or export path reads it',()=>{
  const f=fixture();
  try{
    const {s}=seedLong(f.store);
    f.store.chronicle.saveSessionPlayerRecap(s.id,'Ana Wren searched the drowned mill.','stub',90,[],'','- Ana searched');
    f.store.chronicle.archiveSession(s.id);
    for(const call of [()=>f.store.chronicle.recapPlan(s.id),()=>f.store.chronicle.wholeSessionEvidence(s.id,[]),
      ()=>f.store.chronicle.playerRecap(s.id),()=>f.store.chronicle.playerRecapSources(s.id),()=>f.store.chronicle.auditPlayerDraft(s.id,'x'),
      ()=>f.store.chronicle.approvePlayerRecap(s.id,'x'),()=>f.store.chronicle.entries(s.id),()=>f.store.chronicle.recap(s.id)])
      assert.throws(call,/archived/);
  }finally{f.done();}
});

test('UI gate: the reading room and export open only for the exact approved, spoiler-free script',()=>{
  const ui=readFileSync('src/ui/player-recap.tsx','utf8');
  assert.match(ui,/const reviewed=!!saved\?\.reviewed&&draft===saved\.draft;/,'any edit after approval un-approves in the UI');
  assert.match(ui,/\{reader&&reviewed&&!spoilerBlocked&&<ReadingRoom text=\{saved!\.draft\}/,'the reader renders the stored approved text only');
  assert.match(ui,/<button disabled=\{busy\|\|!reviewed\|\|spoilerBlocked\} onClick=\{\(\)=>setReader\(true\)\}>Open reading room/);
  assert.match(ui,/<button disabled=\{busy\|\|!reviewed\|\|spoilerBlocked\} onClick=\{\(\)=>void act\(\(\)=>bridge\(\)\.bardExportPlayer/);
  assert.match(ui,/const canApprove=!busy&&!!draft\.trim\(\)&&readThrough&&!spoilerBlocked&&\(!audit\?\.needsAcknowledgement\|\|acknowledged\);/);
  assert.match(ui,/<textarea className="v5-narration-editor"[^>]*value=\{draft\} onChange=\{e=>setDraft\(e\.target\.value\)\}/,'the draft is editable');
  const main=readFileSync('src/desktop/main.ts','utf8');
  const exportPlayer=main.slice(main.indexOf("ipcMain.handle('bard-export-player'"),main.indexOf("ipcMain.handle('bard-export',"));
  assert.match(exportPlayer,/playerScriptExport\(recap,store\.chronicle\.auditPlayerDraft\(key,recap\.draft\)\.spoilerHits\)/);
  assert.ok(exportPlayer.indexOf('playerScriptExport(')<exportPlayer.indexOf('showSaveDialog'),'gates run before the save dialog');
  // Task 3: written through writePrivateFile (Linux 0600; Windows the same plain write as before).
  assert.match(exportPlayer,/writePrivateFile\(result\.filePath,output\)/);
});
