// Project Gloam Chronicle: conservative public Roll20/Beyond20 text interpretation.
// A roll never establishes a hit, target, HP change, spell-slot use, or campaign canon.
const clean = x => String(x ?? '').replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim();
const damageTypes = 'acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder';
const skillNames='perception|investigation|stealth|insight|arcana|athletics|acrobatics|survival|persuasion|deception|intimidation|medicine|history|religion|nature|performance|animal handling|sleight of hand';
const labeledCheck=new RegExp('\\b(?:ability check|skill check|(?:'+skillNames+')\\s+check)\\b','i');
const skillCard=new RegExp('^(.{1,100}?)\\s+('+skillNames+')(?:\\s+Check)?\\s*\\([+-]\\d{1,3}\\)\\s*\\{\\s*-?\\d{1,6}\\s*\\}$','i');
const weaponCard=/\{\s*-?\d+\s*\}\s+Roll Damages?(?:\s+Click)?$/i;
const forbidden = /\b(?:whispers?|whispered|whispering|private message|private roll|gm[- ]only|only to gm|to the gm|to dungeon master|gm whisper|secret roll)\b/i;
export const isPrivateRollText=text=>forbidden.test(clean(text));
function name(value) {
  const s=clean(value).replace(/[()[\]{}]+/g,'').slice(0,100);
  return /^[\p{L}][\p{L}\p{M}\s'’.-]{0,99}$/u.test(s) &&
    !/^(?:source|roll|damage|attack|the|spell|components|level|beyond20|system|unknown adventurer|unknown actor|actor not captured|anonymous)$/i.test(s)?s:'';
}
const spellTitle=x=>{
 const v=clean(x).replace(/(?:\s+(?:at higher levels|spell attack|roll damages|click))$/i,'').slice(0,80);
 return /^[\p{L}][\p{L}\p{M}\d\s'’:-]{1,79}$/u.test(v)?v:'';
};
function cardData(raw){
  let actor='',spell='';
  // Visible Beyond20 card: "Guiding Bolt (Mira Ashgrove) Source 1st Level..."
  const titleFirst=raw.match(/^(.{2,80}?)\s+\(([^()]{2,100})\)\s+(?:Source\b|(?:\d(?:st|nd|rd|th)\s+Level\b)|Cantrip\b|Components?\b|Range\b|(?:acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)\s+Damage\b)/i);
  if(titleFirst){
    actor=name(titleFirst[2]);
    if(actor)spell=spellTitle(titleFirst[1]);
  }
  // Visible Beyond20 card: "Mira Ashgrove Source 1st Level ... Guiding Bolt { 12 } Roll Damages Click"
  if(!actor){
    const a=raw.match(/^([\p{L}][\p{L}\p{M}\s'’.-]{0,90}?)\s+Source\s+(?:Legacy\s*•\s*)?(?:(?:\d(?:st|nd|rd|th)\s+Level)|(?:[A-Za-z]+\s+)?Cantrip\b)/iu);
    if(a)actor=name(a[1]);
  }
  if(!spell&&/\b(?:Source|Components|Casting Time)\b/i.test(raw)){
    const c=raw.match(/\bComponents?\s*:?\s*(?:V|S|M)(?:\s*,\s*(?:V|S|M)){0,2}(?:\s*\([^)]{1,100}\))?\s+(.{2,75}?)\s+\{\s*[\d+-]+\s*\}(?:\s+Roll|\s+Damage|$)/i);
    if(c)spell=spellTitle(c[1]);
  }
  if(!spell){
    const c=raw.match(/\b(?:casts?|spell\s*[:=-])\s+([\p{L}][\p{L}\p{M}'’:-]*(?:\s+[\p{L}][\p{L}\p{M}'’:-]*){0,3})/iu);
    if(c)spell=spellTitle(c[1]);
  }
  return {actor,spell};
}
function numericResult(raw,action){
  const explicitDamage=action==='damage'&&raw.match(/\bTotal Damage\s*[:=]?\s+(\d{1,6})(?!\d)/i);
  if(explicitDamage)return {total:Number(explicitDamage[1]),damageType:''};
  const explicit=raw.match(/\b(?:roll\s*)?total\s*[:=]\s*(-?\d{1,6})(?!\d)/i);
  if(explicit)return {total:Number(explicit[1]),damageType:''};
  if(action==='damage'){
    const prefix=new RegExp('\\b('+damageTypes+')\\s+damage\\s*[:=]?\\s*(\\d{1,6})(?!\\d)','gi');
    const suffix=new RegExp('\\bdamage\\s*[:=]?\\s*(\\d{1,6})(?!\\d)\\s*('+damageTypes+')\\b','gi');
    const reversed=new RegExp('\\b(\\d{1,6})(?!\\d)\\s+('+damageTypes+')\\s+damage\\b','gi');
    const seen=[];
    for(const m of raw.matchAll(prefix))seen.push({total:+m[2],damageType:m[1].toLowerCase()});
    for(const m of raw.matchAll(suffix))seen.push({total:+m[1],damageType:m[2].toLowerCase()});
    for(const m of raw.matchAll(reversed))seen.push({total:+m[1],damageType:m[2].toLowerCase()});
    if(seen.length===1)return seen[0];
    if(seen.length>1)return {total:null,damageType:''}; // multiple damage components are not one confirmed total
    const simple=raw.match(/\bdamage\s*(?:total)?\s*[:=]\s*(\d{1,6})(?!\d)/i);
    if(simple)return {total:+simple[1],damageType:''};
  }
  if(action==='healing'){
    const m=raw.match(/\b(?:healing|heals?|hit\s*points?\s*restored)\s*(?:total)?\s*[:=]?\s*(\d{1,6})(?!\d)/i);
    if(m)return {total:+m[1],damageType:''};
  }
  return {total:null,damageType:''};
}
// Roll20 presents author labels with a trailing colon. Weapon cards without a
// byline need a known character name to separate the actor from the weapon.
export function rollActor(text,author='',knownActors=[]){
 const raw=clean(text).slice(0,800);
 if(!raw||forbidden.test(raw))return '';
 return actorFromCard(raw,cardData(raw),author,knownActors);
}
function actorFromCard(raw,card,author,knownActors){
 const labeled=raw.match(/^(.{1,100}?)\s+(?:Initiative|(?:Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\s+Save|(?:Perception|Stealth|Insight|Arcana)\s+Check)\s*\(/i);
 const lead=raw.match(/^([\p{L}][\p{L}\p{M}'’.-]*(?:\s+[\p{L}][\p{L}\p{M}'’.-]*){0,2})\s+(?:rolls?|makes?|casts?|uses?|heals?)\b/iu);
 const byline=name(clean(author).replace(/:\s*$/,''));
 const explicit=card.actor||name(labeled?.[1])||name(raw.match(skillCard)?.[1]);
 if(explicit)return explicit;
 if(weaponCard.test(raw)){
  const lower=raw.toLowerCase();
  const candidate=knownActors.map(name).filter(Boolean).sort((a,b)=>b.length-a.length)
   .find(actor=>lower.startsWith(actor.toLowerCase()+' '));
  const heading=name(raw.match(/^(.{1,100}?)\s+(?:Effects|Mastery)\s/i)?.[1]);
  if(candidate)return heading||candidate;
  if(heading&&/\bMastery\s+\w+\s+\([^()]+\)/i.test(raw))return heading;
  const unarmed=name(raw.match(/^(.{1,100}?)\s+Unarmed Strike\s+\{/i)?.[1]);
  if(unarmed)return unarmed;
 }
 return byline||name(lead?.[1]);
}
export function parseRoll20Message(text,author='',knownActors=[],maxLength=800){
  const raw=clean(text).slice(0,maxLength);
  if(!raw||forbidden.test(raw))return null;
  const card=cardData(raw);
  const actor=actorFromCard(raw,card,author,knownActors);
  const featureCard=/^(?:Channel Divinity|Wild Shape|Action Surge|Second Wind|Lay on Hands|Bardic Inspiration|Rage|Sneak Attack)(?:\s*:\s*[\p{L}\p{M}\s'’.-]{2,55})?\s+(?:\([^()]{2,100}\)\s+)?(?:Source|Class Feature|Description|Uses?)\b/iu.test(raw);
  const featureUse=/^[\p{L}][\p{L}\p{M}'’.-]*(?:\s+[\p{L}][\p{L}\p{M}'’.-]*){0,2}\s+uses?\s+(?:Channel Divinity|Wild Shape|Action Surge|Second Wind|Lay on Hands|Bardic Inspiration|Rage|Sneak Attack)\b/iu.test(raw);
  const feature=featureCard||featureUse;
  let action='';
  const descriptionCard=/\bSource\b.*\bDescription\b/i.test(raw);
  if(feature)action='feature';
  else if(descriptionCard)action=/\b(?:Level|Cantrip)\b/i.test(raw)?'spell':'roll';
  else if(/\binitiative\b/i.test(raw))action='initiative';
  else if(/\bdamage\b/i.test(raw)&&!weaponCard.test(raw))action='damage';
  else if(weaponCard.test(raw)||/\b(?:attack|to hit|attack roll)\b/i.test(raw))action=card.spell?'spell':'attack';
  else if(/\b(?:saving throw|saving throws|save vs|(?:dexterity|constitution|wisdom|strength|charisma|intelligence)\s+save)\b/i.test(raw))action='save';
  else if(labeledCheck.test(raw)||skillCard.test(raw))action='check';
  else if(/\b(?:healing|heals?|hit\s*points?\s*restored)\b/i.test(raw))action='healing';
  else if(card.spell)action='spell';
  else if(/\b(?:rolling|rolls?|roll\b|\d{1,2}d\d{1,3})\b/i.test(raw))action='roll';
  if(!action)return null;
  let {total,damageType}=numericResult(raw,action);
  const braces=[...raw.matchAll(/\{\s*(-?\d{1,6})\s*\}/g)];
  if(total===null&&!descriptionCard&&braces.length===1&&['initiative','save','check'].includes(action))total=Number(braces[0][1]);
  const details={};
  if(!descriptionCard){
    const save=raw.match(/\bSave\s+(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\s+DC\s*(\d{1,2})(?!\d)/i);
    if(save){details.saveAbility=save[1].toLowerCase();details.saveDC=Number(save[2]);}
    if(braces.length&&(weaponCard.test(raw)||(action==='damage'&&/\bSource\b/i.test(raw)))){
      details.attackRolls=braces.map(match=>Number(match[1])).slice(0,4);
      if(action==='attack'&&braces.length===1&&total===null)total=details.attackRolls[0];
    }
    if(action==='damage'){
      const components=new RegExp('\\b('+damageTypes+')\\s*(?:\\(([^()]{1,48})\\)\\s*)?(Critical\\s+)?Damage\\s*[:=]?\\s*(\\d{1,6})(?!\\d)','gi');
      const parts=[...raw.matchAll(components)].slice(0,8).map(match=>({type:match[1].toLowerCase(),amount:Number(match[4]),...(match[2]?{label:match[2]}:{}),...(match[3]?{critical:true}:{})}));
      const critical=raw.match(/\bTotal Critical Damage\s*[:=]?\s+(\d{1,6})(?!\d)/i);
      const combined=raw.match(/\bTotal Combined\s*[:=]?\s+(\d{1,6})(?!\d)/i);
      if(critical)details.criticalDamage=Number(critical[1]);
      if(combined)details.combinedDamage=Number(combined[1]);
      if(parts.length)details.damageComponents=parts;
    }
  }
  const upcast=raw.match(/\bCast at (\d)(?:st|nd|rd|th) Level\b/i);
  if(upcast&&/\bSource\b/i.test(raw))details.castLevel=Number(upcast[1]);
  if(card.spell&&!feature)details.spell=card.spell;
  if(damageType)details.damageType=damageType;
  const mode=raw.match(/\b(?:with\s+)?(advantage|disadvantage)\b/i);
  if(mode)details.rollMode=mode[1].toLowerCase();
  return {action,actor,summary:raw,total,confidence:'heuristic',details};
}
