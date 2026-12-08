/** Pure clean-up for names read from D&D Beyond sheet rows (no DOM, no Electron). */

/**
 * Older captures read a row's whole name cell, so the source line beside the name was glued on
 * ("Bane Oath of Vengeance Spells", "Chain Mail Heavy ArmorChain Mail"). Remove that tail when it
 * is exactly the row's own meta text, plus a stray source id D&D Beyond sometimes leaves in a
 * feature heading ("Blessed Warriorbr-2024110").
 */
export function cleanRowName(name:unknown,meta?:unknown):string{
  let out=typeof name==='string'?name.replace(/\s+/g,' ').trim():'';
  const parts=(Array.isArray(meta)?meta:meta?[meta]:[]).map(m=>typeof m==='string'?m.replace(/\s+/g,' ').trim():'').filter(Boolean);
  if(parts.length){
    for(const tail of [parts.join(' '),parts.join('')]){
      if(out.length>tail.length&&out.endsWith(tail)){out=out.slice(0,-tail.length).trim();break;}
    }
  }
  return out.replace(/(?:br|phb|srd)-20\d{2}\d{0,6}$/i,'').trim()||(typeof name==='string'?name.trim():'');
}

/** Inventory container rows ("EQUIPMENT (10)") are headings, not items. */
export function isContainerRow(item:{name?:unknown;meta?:unknown}):boolean{
  const meta=Array.isArray(item.meta)?item.meta.filter(Boolean):[];
  return !meta.length&&typeof item.name==='string'&&/^[A-Z0-9][A-Z0-9 '’&,.-]{0,60}\(\d{1,4}\)$/.test(item.name.trim());
}

/** Matching key for a spell name: case, curly quotes, spacing and trailing marks ignored. */
export function spellKey(name:unknown):string{
  return (typeof name==='string'?name:'').normalize('NFKC').replace(/[’‘`]/g,"'").replace(/\s+/g,' ').replace(/[*\s]+$/,'').trim().toLowerCase().slice(0,120);
}

export type SpellText={name?:string;school?:string;props?:[string,string][];text?:string};
/** Drawer text for one spell row: source, the panel's properties (or the row's), then the description. */
export function spellDetailText(s:any,desc:SpellText|undefined){
  const rowProps=[s.time&&'Casting time: '+s.time,s.range&&'Range: '+s.range,s.hit&&'Hit/DC: '+s.hit,s.effect&&'Effect: '+s.effect,s.notes];
  const props=desc?.props?.length?desc.props.map(([l,v])=>l+': '+v):rowProps;
  return [[s.meta,desc?.school].filter(Boolean).join(' · '),...props].filter(Boolean).join('\n')+'\n\n'+
    (desc?.text||'No description yet. Gloam Chronicle reads it from D&D Beyond on the next sheet refresh.');
}
