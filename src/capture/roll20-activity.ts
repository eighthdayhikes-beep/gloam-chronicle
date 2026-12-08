import {parseRoll20Message,isPrivateRollText} from './roll20-parser.mjs';
import {describeRoll} from './roll-presentation.js';
import {readRollResults} from './roll20-results.ts';

export interface RollPayload {
  action?:string;
  actor?:string;
  summary?:string;
  total?:number|null;
  details?:Record<string,unknown>;
}
export function normalizeRoll20Text(text:string){
  return text
    .replace(/\bSource(?=(?:Legacy|Evocation|Abjuration|Conjuration|Divination|Enchantment|Illusion|Necromancy|Transmutation|Cantrip|Class Feature|Action|Feature|action|\d))/g,'Source ')
    .replace(/\b(Range)(?=\d|Self\b|Touch\b)/g,'$1 ')
    .replace(/\b(Description|Mastery|Effects)(?=[A-Z])/g,'$1 ')
    .replace(/\b(Save)(?=Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)/g,'$1 ')
    .replace(/(\d)(?=Totals?(?:\s|Total|[A-Z])|(?:Acid|Bludgeoning|Cold|Fire|Force|Lightning|Necrotic|Piercing|Poison|Psychic|Radiant|Slashing|Thunder)(?:\s*(?:\(|Critical|Damage)))/g,'$1 ')
    .replace(/\b(Damage|Healing|Combined|DC|Level)(?=\d)/gi,'$1 ')
    .replace(/\b(Cast at)\s*(?=\d)/gi,'$1 ')
    .replace(/\bTotals(?=Total)/g,'Totals ')
    .replace(/(\S)(?=\{\s*-?\d+\s*\})/g,'$1 ')
    .replace(/(\})(?=[\p{L}])/gu,'$1 ')
    .replace(/\(\s*([+-])\s*(\d{1,3})\s*\)/g,'($1$2)')
    .replace(/\b(\d{1,2})\s*d\s*(\d{1,3})\b/gi,'$1d$2')
    .replace(/\b(Roll Damages?)\s*Click\b/gi,'$1')
    .replace(/\b(GM|Dungeon Master)(?=Only\b)/gi,'$1 ')
    .replace(/\bPrivate(?=Roll\b|Message\b)/gi,'Private ')
    .replace(/\bSecret(?=Roll\b)/gi,'Secret ')
    .replace(/\s+/g,' ').trim();
}

export function parseCapturedRoll20(text:string,author='',knownActors:string[]=[]){
  const normalized=normalizeRoll20Text(text);
  if(isPrivateRollText(normalized))return null;
  const parsed=parseRoll20Message(normalized,author,knownActors,6000) as (RollPayload&{action:string;actor:string;summary:string})|null;
  if(!parsed||parsed.actor||parsed.action==='roll')return parsed;
  const lower=normalized.toLowerCase();
  const match=knownActors.filter(name=>name.trim()&&lower.startsWith(name.toLowerCase()+' '))
    .sort((a,b)=>b.length-a.length)[0];
  return match?{...parsed,actor:match}:parsed;
}

export function roll20Activity(payload:RollPayload,kind:string,knownActors:string[]){
  const capturedText=typeof payload.summary==='string'?payload.summary:'';
  const summary=normalizeRoll20Text(capturedText);
  if(isPrivateRollText(summary))return null;
  const reparsed=summary?parseCapturedRoll20(summary,payload.actor,knownActors):null;
  const action=reparsed?.action??payload.action??kind;
  const resolved={action,actor:reparsed?.actor||payload.actor||'',summary,
    total:reparsed?.total??payload.total??null,details:{...payload.details,...reparsed?.details}};
  const card=describeRoll(resolved);
  const {results,damage,nativeTitle,attackHeading}=readRollResults(summary,card);
  const heading=attackHeading&&resolved.actor&&attackHeading.toLowerCase().startsWith(resolved.actor.toLowerCase()+' ')
    ?attackHeading.slice(resolved.actor.length+1):attackHeading;
  const title=nativeTitle||(heading&&!resolved.details.spell&&(card.action==='attack'||card.title===card.label)?heading:card.title);
  const facts=card.facts.filter((fact:string)=>!/^\d+\s|^(?:Combined damage \d|Attack -?\d)/i.test(fact)
    && !/^(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder) damage$/i.test(fact));
  return {
    action:card.action,title,actor:card.actor,label:card.label,results,damage,facts,
    // Long or unrecognized source text remains reviewable without taking over the feed.
    description:card.description===summary?'':card.description,
    capturedText
  };
}
