export interface RollResult {
  kind:'attack'|'damage'|'critical'|'combined'|'save'|'healing'|'total';
  label:string;
  values:number[];
}
export interface DamagePart {type:string;amount:number;label?:string;critical:boolean}

const types='acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder';
const numberEnd='(?!\\d|[./]\\d|d\\d)';
const amount=`(?:\\{\\s*\\d{1,6}\\s*\\}|\\d{1,6}${numberEnd})`;
const separator='\\s*[:=]?\\s*';
const attackField=/\b(?:attack (?:roll|total)|to hit)\s*[:=]\s*/i;
const braced=/\{\s*(-?\d{1,6})\s*\}/g;
const attackBraces=/(?:\{\s*-?\d{1,6}\s*\}\s*)+/;
const damageFields=new RegExp(
  `\\b(?:(?<total>Total\\s+(?:Critical\\s+Damage|Combined(?:\\s+Damage)?|Damage)|Damage Total)${separator}(?<totalAmount>${amount})`
  +`|(?<type>${types})\\s*(?:\\((?<label>[^()]{1,48})\\)\\s*)?(?<critical>Critical\\s+)?Damage${separator}(?<typedAmount>${amount})`
  +`|(?<plainCritical>Critical\\s+)?Damage${separator}(?<plainAmount>${amount})(?:\\s+(?<suffix>${types})\\b(?!\\s+(?:Critical\\s+)?Damage\\b))?`
  +`|(?<reverseAmount>${amount})\\s+(?<reverseType>${types})\\s+damage\\b(?!${separator}[\\d{]))`,'gi'
);
const numeric=(value:string)=>Number(value.replace(/[{}]/g,''));
const capitalize=(value:string)=>value.charAt(0).toUpperCase()+value.slice(1);
const braces=(value:string)=>[...value.matchAll(braced)].map(match=>Number(match[1]));

export function readRollResults(summary:string,card:{action:string;result:unknown;resultLabel:string}){
  const results:RollResult[]=[];
  const damage:DamagePart[]=[];
  // Description text can contain examples, dice formulas and statblock hit entries.
  const description=summary.search(/\bDescription\b/i);
  const text=description<0?summary:summary.slice(0,description);
  const fields=[...text.matchAll(damageFields)];
  const totals=new Map<string,number>();
  for(const {groups} of fields){
    if(!groups)continue;
    if(groups.total){
      const key=groups.total.toLowerCase().replace(/^total combined damage$/,'total combined').replace(/^damage total$/,'total damage');
      totals.set(key,numeric(groups.totalAmount));
    }else{
      damage.push({type:(groups.type||groups.suffix||groups.reverseType||'').toLowerCase(),amount:numeric(groups.typedAmount||groups.plainAmount||groups.reverseAmount),
        label:groups.label,critical:!!(groups.critical||groups.plainCritical)});
    }
  }
  let attacks:number[]=[];
  const attack=text.match(attackField);
  if(attack){
    const rest=text.slice(attack.index!+attack[0].length);
    const values=rest.match(new RegExp(`^${attackBraces.source}|^-?\\d{1,6}${numberEnd}`,'i'))?.[0];
    if(values)attacks=values.includes('{')?braces(values):[Number(values)];
  }else{
    const firstDamage=fields[0]?.index;
    const heading=firstDamage===undefined?text:text.slice(0,firstDamage);
    const prompt=heading.match(/\s+Roll Damages?(?:\s+Click)?\s*$/i);
    const candidates=(prompt?heading.slice(0,prompt.index):heading).match(new RegExp(`\\s+(${attackBraces.source})$`));
    if(candidates&&(prompt||firstDamage!==undefined)&&!/(?:Damage|Healing)\s*[:=]?\s*$/i.test(heading.slice(0,candidates.index))){
      attacks=braces(candidates[1]);
    }
    // A stored attack card can have a labeled total without Roll20's damage button.
    if(!attacks.length&&firstDamage===undefined&&description<0&&card.action==='attack'&&typeof card.result==='number'){
      attacks=[card.result];
    }
  }
  if(attacks.length)results.push({kind:'attack',label:attacks.length===1?'Attack roll':'Attack rolls',values:attacks});

  const damageTotals=[
    ['damage','Total damage','total damage'],
    ['critical','Critical damage','total critical damage'],
    ['combined','Combined damage','total combined']
  ] as const;
  for(const [kind,label,key] of damageTotals){
    const value=totals.get(key);
    if(value!==undefined)results.push({kind,label,values:[value]});
  }
  if(!totals.size&&damage.length===1){
    const part=damage.pop()!;
    const label=[capitalize(part.type),part.critical?'critical':'',part.type||part.critical?'damage':'Damage'].filter(Boolean).join(' ');
    results.push({kind:part.critical?'critical':'damage',label,values:[part.amount]});
  }
  const native=text.match(/^rolling\s+(\d{1,2}d\d{1,3}(?:\s*[+*-]\s*(?:\d{1,2}d\d{1,3}|\d+))*)\s*\(.*=\s*(-?\d{1,6})\s*$/i);
  const check=['check','save','initiative'].includes(card.action);
  if(check){
    const rolled=text.match(new RegExp(`\\s+(${attackBraces.source})$`));
    if(rolled)results.push({kind:card.action==='save'?'save':'total',label:card.resultLabel,values:braces(rolled[1])});
  }
  if(native)results.push({kind:'total',label:'Roll total',values:[Number(native[2])]});
  const healing=card.action==='healing'&&text.match(new RegExp(`\\b(?:healing|heals?|hit points? restored)\\s*(?:total)?${separator}(${amount})`,'i'));
  if(healing)results.push({kind:'healing',label:'Healing',values:[numeric(healing[1])]});
  const saveDC=/save DC$/i.test(card.resultLabel);
  if(typeof card.result==='number'&&(saveDC&&description<0||
      !results.length&&!damage.length&&description<0&&['check','save','initiative','roll'].includes(card.action))){
    const kind=saveDC||card.action==='save'?'save':'total';
    results.push({kind,label:card.resultLabel,values:[card.result]});
  }
  return {results,damage,nativeTitle:native?.[1],attackHeading:attack&&text.slice(0,attack.index).trim()};
}
