import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {CaptureStore} from '../src/desktop/store.ts';
import {auditRecapCitations,evidenceId,generateChronicle} from '../src/desktop/recap.ts';

test('Recap citations are checked against real journal entry IDs',()=>{
  const store=new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'ravenloft-citations-')),'source.sqlite'));
  try{
    const s=store.chronicle.start('Purely fictional citation exercise');
    const e1=store.chronicle.add(s.id,'gm-note','GM','Mira walked toward a fictional door.');
    const e2=store.chronicle.add(s.id,'gm-note','GM','Tobin found a fictional key.');
    const evidence=store.chronicle.entries(s.id);
    const trusted=auditRecapCitations('Found a key ['+evidenceId(e2)+'].',evidence);
    assert.equal(trusted.validReferences,1);
    assert.equal(trusted.needsReview,false);
    const invalid=auditRecapCitations('Invented claim [E-DEADBEEFDEAD].',evidence);
    assert.equal(invalid.needsReview,true);
    assert.deepEqual(invalid.unknownReferences,['E-DEADBEEFDEAD']);
    assert.equal(auditRecapCitations('No references at all',evidence).needsReview,true);
    assert.equal(auditRecapCitations('[E0001] missing stable reference',evidence).needsReview,true);
    assert.equal(auditRecapCitations('Correct ['+evidenceId(e1)+'] plus fake [E-DEADBEEFDEAD]',evidence).needsReview,true);
  }finally{store.close();}
});
test('Mock local recap adds an explicit warning when the model invents a source ID',async()=>{
  const store=new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'ravenloft-citations-fake-')),'source.sqlite'));
  try{
    const s=store.chronicle.start('Fictional evidence warning');
    const e=store.chronicle.add(s.id,'gm-note','GM','Synthetic note for safety audit.');
    let calls=0;
    const faux=async (url:any,options:any)=>{
      calls++;
      assert.equal(url,'http://127.0.0.1:1337/v1/chat/completions');
      assert.equal(JSON.parse(options.body).model,'mock-model');
      return {ok:true,json:async()=>({choices:[{message:{content:calls===1?'Synthetic summary ['+evidenceId(e)+']':'Invented result [E-DEADBEEFDEAD].'}}]})} as any;
    };
    const result=await generateChronicle(s,store.chronicle.entries(s.id),{
      connection:{url:'http://127.0.0.1:1337',key:'fixture',model:'mock-model'},fetchImpl:faux as typeof fetch
    });
    assert.equal(result.citationAudit.needsReview,true);
    assert.deepEqual(result.citationAudit.unknownReferences,['E-DEADBEEFDEAD']);
    assert.match(result.draft,/EVIDENCE AUDIT WARNING/);
    assert.match(result.draft,/PRIVATE GM DRAFT/);
    assert.equal(result.gmReviewRequired,true);
    assert.equal(calls,2);
  }finally{store.close();}
});

test('Only GM-confirmed event labels with authentic evidence IDs enter private Jan recap context',async()=>{
  const store=new CaptureStore(path.join(mkdtempSync(path.join(tmpdir(),'ravenloft-v2-recap-')),'source.sqlite'));
  try{
    const session=store.chronicle.start('Fictional event review');
    const a=store.chronicle.add(session.id,'gm-note','GM','We decided to visit Saltmere.');
    const b=store.chronicle.add(session.id,'gm-note','GM','I found a letter.');
    const candidates=store.chronicle.eventCandidates(session.id);
    const decision=candidates.find(c=>c.entry_id===a.id)!;
    store.chronicle.reviewEventCandidate(session.id,decision.id,'confirmed');
    const labels=store.chronicle.eventCandidates(session.id);
    let finalPrompt='';
    let requests=0;
    const mock=async(_url:any,options:any)=>{
      requests++;
      const body=JSON.parse(options.body);
      if(requests===2)finalPrompt=body.messages[1].content;
      return {ok:true,json:async()=>({choices:[{message:{content:'Draft ['+evidenceId(a)+']'}}]})} as any;
    };
    const generated=await generateChronicle(session,store.chronicle.entries(session.id),{
      connection:{url:'http://127.0.0.1:1337',key:'fixture',model:'fixture'},
      confirmedEvents:labels,
      fetchImpl:mock as typeof fetch
    });
    assert.equal(requests,2);
    assert.match(finalPrompt,/GM-reviewed categories/);
    assert.match(finalPrompt,new RegExp(evidenceId(a)));
    assert.doesNotMatch(finalPrompt,new RegExp(evidenceId(b)));
    assert.equal(generated.gmReviewRequired,true);
  }finally{store.close();}
});
