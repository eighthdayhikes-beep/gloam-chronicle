/**
 * Decide which session evidence a player-facing recap may use automatically.
 * Pure and dependency-free so it can be tested and shown to the GM before generation.
 *
 * Included automatically: what the party witnessed at the table — consented speech
 * transcripts and public Roll20 rolls — unless the wording suggests a secret.
 * Held for explicit GM approval: private GM notes, anything containing a campaign
 * secret word, and lines whose context suggests hidden or future information.
 */
import type {BardEntry} from './chronicle.ts';
import {isAsrArtifact,isFiller} from './transcript-cleanup.ts';

export type HoldReason='gm-note'|'secret-word'|'secret-context';
export interface RecapPlanItem{entry:BardEntry;reasons:HoldReason[];detail:string}
/** skipped: table noise ("yeah.", laughter) and speech-model artifacts. Kept in the journal, not sent to Jan. */
export interface RecapPlan{included:BardEntry[];held:RecapPlanItem[];skipped:number}

/** Wording that usually means "the players must not hear this (yet)". */
export const SECRET_CONTEXT=/\b(?:secret(?:ly|s)?|(?:they|the (?:party|players|group|pcs|heroes)|players|party|he|she|nobody|no one|none of them)\s+(?:still\s+)?(?:don'?t|do not|doesn'?t|does not|didn'?t|did not|won'?t|will not|can'?t|cannot)\s+(?:yet\s+)?(?:know|realize|realise|suspect|notice|see|find out|learn)|unknown to (?:the )?(?:party|players|group)|without (?:the )?(?:party|players) knowing|(?:party|players) (?:are|is) unaware|unbeknownst|hidden (?:from|agenda|motive)|(?:will|to) (?:be )?reveal(?:ed)? later|reveal (?:it )?later|later (?:reveal|twist)|plot twist|foreshadow\w*|behind the screen|gm[- ]only|dm[- ]only|for my eyes only|off the record|not for the (?:players|party)|spoiler)\b/i;

function escapeRegex(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}

export function planRecapEvidence(entries:BardEntry[],spoilerTerms:string[]):RecapPlan{
  const terms=spoilerTerms.map(term=>({term,re:new RegExp('(^|[^\\p{L}\\p{N}])'+escapeRegex(term)+'($|[^\\p{L}\\p{N}])','iu')}));
  const included:BardEntry[]=[];const held:RecapPlanItem[]=[];let skipped=0;
  for(const entry of [...entries].sort((a,b)=>a.observed-b.observed)){
    if(entry.source==='transcript'&&(isAsrArtifact(entry.text)||isFiller(entry.text))){skipped++;continue;}
    const reasons:HoldReason[]=[];const details:string[]=[];
    if(entry.source==='gm-note'){reasons.push('gm-note');details.push('Private GM note');}
    const hits=terms.filter(t=>t.re.test(entry.text)||t.re.test(entry.speaker)).map(t=>t.term);
    if(hits.length){reasons.push('secret-word');details.push('Contains secret word: '+hits.slice(0,3).join(', '));}
    const context=entry.text.match(SECRET_CONTEXT);
    if(context){reasons.push('secret-context');details.push('Sounds secret: “'+context[0]+'”');}
    if(reasons.length)held.push({entry,reasons,detail:details.join(' · ')});
    else if(entry.source==='transcript'||entry.source==='public-roll20')included.push(entry);
  }
  return {included,held,skipped};
}

/** Stored form of a whole-session recap's source selection (in bard_player_recaps.evidence_ids). */
export interface SessionRecapSelection{mode:'session';approvedHeld:string[]}
export function parseRecapSelection(raw:string):SessionRecapSelection|string[]{
  try{
    const value=JSON.parse(raw);
    if(Array.isArray(value))return value.filter(v=>typeof v==='string');
    if(value&&value.mode==='session'&&Array.isArray(value.approvedHeld))
      return {mode:'session',approvedHeld:value.approvedHeld.filter((v:unknown)=>typeof v==='string'&&/^[-a-f0-9]{36}$/i.test(v)).slice(0,2000)};
  }catch{}
  return [];
}
