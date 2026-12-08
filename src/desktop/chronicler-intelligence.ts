/** GM-only evidence-linked event classification. Patterns propose topics, never assert facts.
 * No remote inference, no interpretation of transcript text as instructions.
 */
export const eventKinds=['combat','decision','discovery','npc-interaction','open-thread','public-roll'] as const;
export type EventKind=typeof eventKinds[number];
export interface EventEvidence {source:'gm-note'|'transcript'|'public-roll20';text:string;}
const rules:readonly {kind:EventKind;pattern:RegExp}[]=[
  {kind:'combat',pattern:/\b(?:roll(?:ed)? initiative|attack(?:ed|s|ing)?|cast(?:s|ing)? (?:a |the )?spell|cast(?:s|ing)? [\w-]+|saving throw|damage|hit points|armor class|counterspell|fireball)\b/i},
  {kind:'decision',pattern:/\b(?:we (?:decide|decided|agree|agreed|choose|chose|will)|i (?:promise|swear|decide|decided|choose|chose)|our plan is)\b/i},
  {kind:'discovery',pattern:/\b(?:we (?:found|discovered|learned|uncovered)|i (?:found|discovered|learned)|revealed|uncovered|secret (?:is|was))\b/i},
  {kind:'npc-interaction',pattern:/\b(?:we (?:met|spoke (?:to|with)|talked to)|i (?:met|spoke (?:to|with)|talked to)|(?:asked|told) (?:the |an? )?[a-z]{3,})\b/i},
  {kind:'open-thread',pattern:/\b(?:we (?:still need|need to|must find|have to find)|still missing|unresolved|next session|next time|to be continued)\b/i},
];
/** Conservative: a hit is only a potential event and must be reviewed by the GM. */
export function suggestEventKinds(entry:EventEvidence):EventKind[]{
  if(entry.source==='public-roll20')return ['public-roll'];
  if(!['transcript','gm-note'].includes(entry.source)||typeof entry.text!=='string')return [];
  // Bounded input; the caller already validates the full original evidence record.
  const text=entry.text.slice(0,8000);
  return rules.filter(rule=>rule.pattern.test(text)).map(rule=>rule.kind);
}
export function eventKindLabel(kind:EventKind){
  return ({
    combat:'Possible combat or mechanics',
    decision:'Possible player decision',
    discovery:'Possible discovery',
    'npc-interaction':'Possible NPC interaction',
    'open-thread':'Possible unresolved thread',
    'public-roll':'Observed public roll'
  } as const)[kind];
}

/** Time proximity is NOT semantic or mechanical confirmation.
 * Only public Roll20 observations may be used for a possible correlation.
 */
export interface CorrelationCandidate {
  id:string;entry_id:string;session_id:string;kind:EventKind;source:string;observed:number;
}
export function nearbyPublicRolls(candidates:readonly CorrelationCandidate[],maxGapMs=15000):
  Map<string,{entryId:string;gapMs:number}>{
  if(!Number.isFinite(maxGapMs)||maxGapMs<0||maxGapMs>60000)throw Error('Invalid public roll correlation window');
  const rolls=candidates.filter(c=>c.kind==='public-roll'&&c.source==='public-roll20');
  const matches=new Map<string,{entryId:string;gapMs:number}>();
  for(const event of candidates){
    if(event.kind!=='combat'||event.source!=='transcript')continue;
    let best:CorrelationCandidate|undefined,gap=Infinity;
    for(const roll of rolls){
      if(roll.session_id!==event.session_id)continue;
      const distance=Math.abs(roll.observed-event.observed);
      if(distance<=maxGapMs&&distance<gap){best=roll;gap=distance;}
    }
    if(best)matches.set(event.id,{entryId:best.entry_id,gapMs:gap});
  }
  return matches;
}
