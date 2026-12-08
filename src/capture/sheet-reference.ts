export const referenceSections=['ACTIONS','SPELLS','INVENTORY','FEATURES & TRAITS'] as const;
export type ReferenceSection=typeof referenceSections[number];
export interface SheetSection {text:string;observedAt:number}

const navigation=/\bACTIONS\s+SPELLS\s+INVENTORY\s+FEATURES\s*&\s*TRAITS\s+(?:(?:BACKGROUND|DESCRIPTION)\s+)?NOTES\s+EXTRAS\b/;
const controlStrips:Record<ReferenceSection,RegExp>={
  ACTIONS:/^Actions\s+ALL\s+ATTACK\s+ACTION\s+BONUS\s+ACTION\s+REACTION\s+OTHER\b/,
  SPELLS:/^Spells\s+/,
  INVENTORY:/^Inventory\s+/,
  'FEATURES & TRAITS':/^Features\s+&\s+Traits\s+ALL\s+CLASS\s+FEATURES\s+(?:SPECIES|RACIAL)\s+TRAITS\s+FEATS\b/
};
const headings:Record<ReferenceSection,RegExp>={
  ACTIONS:/\b(?:Attacks|Bonus\s+Actions|Reactions|Limited\s+Use|Actions\s+in\s+Combat|Special)\b/g,
  SPELLS:/\b(?:CANTRIPS?|[1-9](?:ST|ND|RD|TH)\s+LEVEL)\b/g,
  INVENTORY:/\b(?:EQUIPMENT|ATTUNEMENT|CURRENCY|OTHER\s+POSSESSIONS)\b/g,
  'FEATURES & TRAITS':/\b(?:CLASS\s+FEATURES|SPECIES\s+TRAITS|RACIAL\s+TRAITS|FEATS)\b/g
};
const skillNames=['Acrobatics','Animal Handling','Arcana','Athletics','Deception','History','Insight','Intimidation',
  'Investigation','Medicine','Nature','Perception','Performance','Persuasion','Religion','Sleight of Hand','Stealth','Survival'];

export function referenceGroups(section:ReferenceSection,text:string){
  const divider=navigation.exec(text);
  const body=(divider?text.slice(divider.index+divider[0].length):text).trim();
  const cleaned=body.replace(controlStrips[section],'').trim();
  const groups:{title:string;text:string}[]=[];
  let cursor=0,title='';
  for(const match of cleaned.matchAll(headings[section])){
    const at=match.index;
    const between=cleaned.slice(cursor,at).trim();
    if(between)groups.push({title,text:between});
    else if(title)groups.push({title:'',text:title});
    title=match[0].replace(/\s+/g,' ');
    cursor=at+match[0].length;
  }
  const rest=cleaned.slice(cursor).trim();
  if(rest||title)groups.push({title,text:rest});
  return groups;
}

export function sheetOverview(text:string){
  const normal=text.replace(/\s+/g,' ');
  const end=normal.search(navigation);
  const header=end===-1?normal:normal.slice(0,end);
  const start=header.indexOf('Skills ');
  const skills=new Map<string,{name:string;ability:string;bonus:number}>();
  if(start!==-1){
    const pattern=new RegExp('\\b(STR|DEX|CON|INT|WIS|CHA) ('+skillNames.join('|')+') ([+−-])\\s*(\\d+)\\b','g');
    for(const match of header.slice(start).matchAll(pattern)){
      const [,ability,name,sign,amount]=match;
      if(!skills.has(name))skills.set(name,{name,ability,bonus:Number(amount)*(sign==='+'?1:-1)});
    }
  }
  const passive=header.match(/\b(\d+) PASSIVE PERCEPTION (\d+) PASSIVE INVESTIGATION (\d+) PASSIVE INSIGHT\b/);
  return {
    skills:skillNames.flatMap(name=>{const row=skills.get(name);return row?[row]:[];}),
    passives:passive?[{name:'Perception',score:Number(passive[1])},{name:'Investigation',score:Number(passive[2])},{name:'Insight',score:Number(passive[3])}]:[]
  };
}

/** Proficiency bonus from character level (5e). */
export function proficiencyBonus(level:number|null){return level===null||level<1?null:Math.ceil(level/4)+1;}
/** none / half (e.g. Jack of All Trades) / proficient / expertise, inferred from bonus vs ability modifier. */
export function proficiencyMark(bonus:number|null,abilityMod:number|null,prof:number|null):'none'|'half'|'proficient'|'expertise'{
  if(bonus===null||abilityMod===null||!prof)return 'none';
  const extra=bonus-abilityMod;
  if(extra>=prof*2)return 'expertise';
  if(extra>=prof)return 'proficient';
  if(extra>=Math.floor(prof/2)&&extra>0)return 'half';
  return 'none';
}
