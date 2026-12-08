/**
 * Pure, dependency-free audit of player-facing narration. Shared by the main
 * process (approval gate) and the renderer (live warnings while editing).
 *
 * It cannot prove a narration is true. It flags two concrete risks:
 *  - spoilerHits: GM-defined secret terms that appear in the text (blocks approval);
 *  - unsupportedNames: capitalized names/places that never appear in the
 *    GM-approved sources (requires explicit GM acknowledgement before approval).
 */
export interface NarrationAudit {
  spoilerHits:string[];
  unsupportedNames:string[];
  formattingIssues:string[];
  /** Capitalised names that are not party characters or campaign names: real people, films, TV (e.g. a player's real first name, a celebrity). */
  offCampaignNames:string[];
  /** Out-of-character table talk or dice mechanics that do not belong in read-aloud narration. */
  tableTalk:string[];
  blocking:boolean;
  needsAcknowledgement:boolean;
}

const COMMON=new Set(`a about above after again against all almost alone along already also although always am among an and another any anyone anything are around as at away back be because been before behind being below beneath beside besides between beyond both but by can cannot could dark darkness dawn day days did do does down during each either else even ever every far few for from further had has have having he her here hers herself him himself his how however i if in inside into is it its itself just last least less let like little long many may me meanwhile might mine more most much must my myself near neither never next night no none nor not nothing now of off often on once one only onto or other others our ours ourselves out outside over own perhaps previously rather same she should since so some something soon still such than that the their theirs them themselves then there these they this those though through thus to together too toward towards under until up upon us very was we were what whatever when whenever where whether which while who whoever whom whose why will with within without would yet you your yours yourself yourselves
heroes hero party friends companions adventurers travelers travellers now tonight today tomorrow yesterday morning evening midnight noon
and so thus there here at last finally first second third suddenly soon later together now meanwhile still yet
mist mists fog shadow shadows land lands road roads village town castle tower church forest woods river bridge gate gates door doors
north south east west sir lady lord mister madam`.split(/\s+/).filter(Boolean));

/** Words a narrator may always use even if no source mentions them. */
const ALWAYS=new Set(['previously','story','chapter','session','gm','dm']);

function words(text:string):Set<string>{
  return new Set((text.toLowerCase().match(/[\p{L}][\p{L}'’-]*/gu)||[]).map(w=>w.replace(/['’]s$/,'')));
}

/** Parse a GM list of secret terms (comma or newline separated). */
export function parseSpoilerTerms(raw:string):string[]{
  if(typeof raw!=='string')return [];
  return [...new Set(raw.split(/[\n,;]+/).map(t=>t.trim()).filter(t=>t.length>=2&&t.length<=80))].slice(0,200);
}

function escapeRegex(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}

/** Capitalised words a narrator uses for story, not names. */
const NARRATIVE=new Set(['count','witch','dragon','house','heart','celestial','gorilla','raven','vampire','devil','hells','hell','god','gods','lord']);

/**
 * Phrases a GM would not read aloud in a recap: scheduling,
 * absent players, dice and damage mechanics, crude jokes, the table itself.
 */
const NUMBER_WORD='(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?';
const TABLE_TALK:Array<[RegExp,string]>=[
  [/\b(?:next (?:session|game|week)|schedul\w*|(?:mon|tues|wednes|thurs|fri|satur|sun)day the \w+)\b/i,'scheduling'],
  [/\b(?:absent players?|the players|player characters?|dungeon master|the DM|the GM|Discord|Roll20)\b/i,'the table itself'],
  [/\b(?:(?:end|ended|ending|close|closed|wrap(?:ped)? up) (?:the|this|our) (?:session|game)|(?:session|game) (?:ended|early)|the absence of|playing the wrong character)\b/i,'the table itself'],
  [/\b(?:natural (?:twenty|20|one|1)|nat (?:20|1)|rolled (?:a|an|for)|saving throws?|(?:wisdom|dexterity|constitution|strength|intelligence|charisma) save|hit points?|armor class|spell slots?|perception checks?|level(?:ed|ing)? up|with advantage|with disadvantage)\b/i,'dice or rules mechanics'],
  [new RegExp('\\b'+NUMBER_WORD+' (?:points of )?(?:[a-z]+ )?(?:damage|hit points)\\b','i'),'damage numbers'],
  [/\b(?:pants|bathroom|toilet|lol|lmao|vibrators?|dildos?|penis|dick|horny|boobs?|butt|farts?|farting|poop|masturbat\w*|sex(?:ual|y)?)\b/i,'crude or out-of-character joke'],
  [/\b(?:inspiration point|critical hit|crit(?:ted|s)?|ability check|attack roll|d20|bonus action|reaction|cantrip)\b/i,'dice or rules mechanics']
];

/** Table-talk phrases in a draft, for a targeted rewrite before the GM sees it. */
export function tableTalkHits(draft:string):string[]{
  const hits:string[]=[];
  for(const [pattern,kind] of TABLE_TALK){
    const global=new RegExp(pattern.source,pattern.flags.includes('g')?pattern.flags:pattern.flags+'g');
    for(const match of draft.matchAll(global))if(hits.length<20)hits.push(kind+': "'+match[0]+'"');
  }
  return hits;
}

/** Single capitalised words used as names (not merely sentence openers). */
function nameTokens(text:string,sentenceStart:(index:number)=>boolean,midSentence:Set<string>):string[]{
  const out:string[]=[];
  for(const m of text.matchAll(/(?<![\p{L}'’-])[\p{Lu}][\p{L}'’-]+/gu)){
    const key=m[0].toLowerCase().replace(/['’]s$/,'');
    if(sentenceStart(m.index!)&&!midSentence.has(key))continue;
    out.push(m[0]);
  }
  return out;
}

export function auditNarration(draft:string,sources:string[],spoilerTerms:string[],campaignNames:string[]=[]):NarrationAudit{
  const text=typeof draft==='string'?draft:'';
  const known=words(sources.join('\n'));
  const spoilerHits=spoilerTerms.filter(term=>{
    const pattern=new RegExp('(^|[^\\p{L}\\p{N}])'+escapeRegex(term)+'($|[^\\p{L}\\p{N}])','iu');
    return pattern.test(text);
  });
  const unsupported=new Set<string>();
  const sentenceStart=(index:number)=>/(^|[.!?…:;"“”—]\s*|\n\s*)$/u.test(text.slice(Math.max(0,index-4),index))||index===0;
  // Words seen capitalized somewhere other than the start of a sentence are treated as names.
  const midSentence=new Set<string>();
  for(const m of text.matchAll(/[\p{Lu}][\p{L}'’-]+/gu))if(!sentenceStart(m.index!))midSentence.add(m[0].toLowerCase().replace(/['’]s$/,''));
  // Capitalized tokens, optionally multi-word ("Old Mother Grell"), anywhere in the text.
  for(const match of text.matchAll(/(?<![\p{L}'’-])[\p{Lu}][\p{L}'’-]+(?:\s+[\p{Lu}][\p{L}'’-]+)*/gu)){
    const parts=match[0].split(/\s+/);
    // A lone capitalized word at a sentence start is ordinary prose unless it is also used as a name elsewhere.
    if(parts.length===1&&sentenceStart(match.index!)&&!midSentence.has(parts[0].toLowerCase().replace(/['’]s$/,'')))continue;
    for(const part of parts){
      const key=part.toLowerCase().replace(/['’]s$/,'');
      if(key.length<3||COMMON.has(key)||ALWAYS.has(key)||known.has(key))continue;
      unsupported.add(part.replace(/['’]s$/,''));
    }
  }
  const formattingIssues:string[]=[];
  if(/\[E-[A-Z0-9]{6,}\]/i.test(text))formattingIssues.push('Contains evidence citations that should not be read aloud');
  if(/^\s*(#|[-*•]\s)/m.test(text))formattingIssues.push('Contains headings or bullet points');
  if(/\b(as an ai|language model|i cannot|gm note|dm note|secret:)/i.test(text))formattingIssues.push('Contains out-of-character or GM-only wording');
  const unsupportedNames=[...unsupported].slice(0,40);
  // Names the narration uses that are neither party characters nor campaign names.
  const offCampaign=new Set<string>();
  if(campaignNames.length){
    const campaign=words(campaignNames.join('\n'));
    for(const name of nameTokens(text,sentenceStart,midSentence)){
      const key=name.toLowerCase().replace(/['’]s$/,'');
      if(key.length<3||COMMON.has(key)||ALWAYS.has(key)||campaign.has(key)||NARRATIVE.has(key))continue;
      offCampaign.add(name.replace(/['’]s$/,''));
    }
  }
  const tableTalk:string[]=[];
  for(const sentence of text.split(/(?<=[.!?…])\s+/)){
    for(const [pattern,kind] of TABLE_TALK){
      const hit=sentence.match(pattern);
      if(hit&&tableTalk.length<12)tableTalk.push(kind+': “'+hit[0]+'”');
    }
  }
  const offCampaignNames=[...offCampaign].slice(0,40);
  return {spoilerHits,unsupportedNames,formattingIssues,offCampaignNames,tableTalk,blocking:spoilerHits.length>0||!text.trim(),
    needsAcknowledgement:unsupportedNames.length>0||formattingIssues.length>0||offCampaignNames.length>0||tableTalk.length>0};
}
