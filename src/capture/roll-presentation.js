const actionLabels={attack:'Attack',damage:'Damage',spell:'Spell',save:'Saving throw',check:'Ability check',initiative:'Initiative',healing:'Healing',feature:'Class feature',roll:'Dice roll'};
const number=value=>Number.isSafeInteger(value)?value:null;
const integerMatch=match=>match?Number(match[1]):null;
const titleCase=value=>value.charAt(0).toUpperCase()+value.slice(1);
const rolledActions=new Set(['save','check','initiative']);
const damageTypes='acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder';
const damagePattern=new RegExp('\\b('+damageTypes+')\\s*(?:\\(([^()]{1,48})\\)\\s*)?(Critical\\s+)?Damage\\s*[:=]?\\s*(\\d{1,6})(?!\\d)','gi');

function damageFacts(summary,details){
 const parts=details.damageComponents?.length?details.damageComponents:[...summary.matchAll(damagePattern)].slice(0,8).map(match=>({type:match[1].toLowerCase(),amount:Number(match[4]),label:match[2],critical:!!match[3]}));
 return parts.filter(part=>Number.isSafeInteger(part.amount)).map(part=>[
  part.amount+' '+part.type+(part.critical?' critical':''),
  part.label
 ].filter(Boolean).join(' · '));
}

export function describeRoll(event){
 const summary=(event.summary||'').trim();
 const actor=event.actor?.trim()||'';
 const details=event.details||{};
 const featureCard=/\bSource\s+(?:action|class feature)\b.*\bDescription\b/i.test(summary);
 const action=featureCard&&!event.corrected?'feature':event.action;
 const label=actionLabels[action]||'Roll';
 const manual=event.source==='Explicit DM entry';
 const rawHeading=actor&&summary.toLowerCase().startsWith(actor.toLowerCase()+' ')?summary.slice(actor.length+1):summary;
 const titledCard=rawHeading.match(/^(.{2,95}?)\s+\([^()]{2,100}\)\s+(?:Source\b|(?:\w+\s+)?(?:Critical\s+)?Damage\b|Healing\b)/i);
 const resultCard=rawHeading.match(/^(.*?)\s+((?:\{\s*-?\d{1,6}\s*\}\s*)+)(?:Roll Damages?(?:\s+Click)?)?$/i);
 const cardRolls=resultCard?[...resultCard[2].matchAll(/\{\s*(-?\d+)\s*\}/g)].map(match=>Number(match[1])):[];
 const modifier=resultCard?.[1].match(/\(([+-]\d{1,3})\)\s*$/)?.[1];
 const descriptionText=titledCard&&summary.match(/\bDescription\s+(.+)$/i)?.[1];
 const sourceSpell=rawHeading.match(/\bComponents?\s*:?\s*(?:V|S|M)(?:\s*,\s*(?:V|S|M)){0,2}\s*(?:\([^)]{1,100}\)\s*)?([\p{L}][\p{L}\p{M} '’:-]{1,75}?)\s+\{/iu)?.[1];
 const save=!descriptionText&&summary.match(/\bSave\s+(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\s+DC\s*(\d{1,2})(?!\d)/i);
 const saveAbility=details.saveAbility||save?.[1]||'';
 const saveDC=number(details.saveDC)??(save?Number(save[2]):null);
 const castLevel=number(details.castLevel)??integerMatch(summary.match(/\bCast at ([1-9])(?:st|nd|rd|th) Level\b/i));
 const dice=event.action==='roll'&&summary.match(/^rolling\s+(\d{1,2}d\d{1,3}(?:\s*[+-]\s*\d+)?).*?=\s*(-?\d{1,6})\s*$/i);
 const facts=[];
 let title=details.spell||titledCard?.[1]||sourceSpell||label;
 if(action==='feature'&&!titledCard)title=rawHeading.match(/^uses?\s+(.{1,75})$/i)?.[1]||title;
 let total=number(event.total);
 let resultLabel=({attack:'Attack roll',damage:'Damage',healing:'Healing',save:'Save roll',check:'Check roll',initiative:'Initiative',spell:'Reported roll'})[action]||'Roll total';

 if(action==='attack'){
  const heading=resultCard?.[1]||rawHeading.replace(/\s+(?:Roll\s+)?Total\s*[:=]\s*-?\d+.*$/i,'');
  const mastery=resultCard&&heading.match(/^(.*?)\bMastery\s+([\p{L}'’-]+)\s+\(([^()]+)\)\s*(.*)$/iu);
  title=details.spell||(mastery?(mastery[4].trim()||mastery[3]):heading)||label;
  if(mastery){
   facts.push('Mastery: '+mastery[2]);
   const effect=mastery[1].trim().replace(/^Effects\s+/i,'');
   if(effect)facts.push(effect);
  }
 }else if(rolledActions.has(action)){
  const heading=(resultCard?.[1]||rawHeading).replace(/\s*\([+-]\d{1,3}\)\s*$/,'').split(/\s+(?:Roll\s+)?Total\s*[:=]/i)[0];
  if(!titledCard&&action!=='initiative'&&(resultCard||/\b(?:check|sav(?:e|ing throw))\b/i.test(heading)))title=heading||label;
  if(modifier)facts.push('Modifier '+modifier);
  if(total===null&&cardRolls.length===1)total=cardRolls[0];
 }else if(dice){
  title=dice[1];
  total??=Number(dice[2]);
 }

 if(action==='damage'){
  const combined=number(details.combinedDamage)??integerMatch(summary.match(/\bTotal Combined\s*[:=]?\s+(\d{1,6})(?!\d)/i));
  if(combined!==null)facts.push('Combined damage '+combined);
  const parts=damageFacts(summary,details);
  if(title===label&&details.damageType)title=titleCase(details.damageType)+' damage';
  if(parts.length)facts.push(...parts);
  else if(details.damageType)facts.push(titleCase(details.damageType)+' damage');
  total??=integerMatch(summary.match(/\bTotal Damage\s*[:=]?\s+(\d{1,6})(?!\d)/i));
 }
 if(castLevel!==null&&/\bSource\b/i.test(summary))facts.push('Cast at level '+castLevel);
 const mode=details.rollMode;
 if(mode==='advantage'||mode==='disadvantage')facts.push(titleCase(mode));

 const possibleAttacks=details.attackRolls?.filter(Number.isSafeInteger)||[];
 const attackPrompt=/\bRoll Damages?(?:\s+Click)?$/i.test(summary);
 const attacks=possibleAttacks.length?possibleAttacks:attackPrompt?cardRolls:[];
 let result=total;
 if(attacks.length&&(action==='attack'||action==='spell'&&total===null)){
  result=attacks.join(' / ');
  resultLabel=attacks.length===1?'Attack roll':'Attack rolls';
 }else if(attacks.length&&action==='damage')facts.push('Attack '+attacks.join(' / '));
 if(saveDC!==null&&saveAbility){
  if(result===null&&(action==='spell'||action==='feature')){
   result=saveDC;resultLabel=titleCase(saveAbility)+' save DC';
  }else facts.push(titleCase(saveAbility)+' save DC '+saveDC);
 }
 const description=descriptionText?(descriptionText.length>150?descriptionText.slice(0,147)+'…':descriptionText):
  manual||title===label&&action!=='initiative'&&result===null?summary:'';
 return {action,title,actor:actor||(manual?'GM entry':'Actor not captured'),label,result,resultLabel,facts:[...new Set(facts)],description};
}
