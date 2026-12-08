/**
 * Transcript cleanup for problems local speech recognition really produces at a table:
 *  - the speech model echoing its own vocabulary prompt as if someone spoke it;
 *  - CJK filler (a lone "mm" written in Chinese) on an English-only table;
 *  - a large share of lines being one- or two-word table noise ("yeah.", "okay.", laughter);
 *  - campaign names heard several ways (a dropped apostrophe, one letter off).
 * Pure functions only: no I/O, no model calls. The raw text is always preserved by the caller.
 * Nothing campaign-specific is built in: trusted spellings come from the party's synced
 * character sheets and the GM's own campaign vocabulary.
 */

const CJK=/[　-〿぀-ヿ㐀-䶿一-鿿＀-￯]/;

/** Output the speech model invented rather than heard. Never worth storing or summarising. */
export function isAsrArtifact(text:string):boolean{
  const value=text.trim();
  if(!value)return true;
  if(/vocabulary \(proper nouns\)/i.test(value))return true;
  if(CJK.test(value)&&!/[A-Za-z]{2}/.test(value))return true;
  return false;
}

const FILLER_WORDS=new Set([
  'yeah','yea','yep','yup','yes','no','nope','nah','okay','ok','oh','ah','uh','um','umm','hm','hmm','mm','mhm',
  'huh','uh-huh','mm-hmm','hmm-mm','ahem','hey','hi','wow','whoa','nice','cool','sure','right','alright','thanks',
  'thank','you','so','well','like','and','but','the','it','that','is','okay.','yeah.','real','true','damn','dang',
  'jesus','god','lol','oops','ooh','ow','ouch','hell','yay','great','awesome','fine','what','gotcha','got','it.'
]);
const LAUGH=/^(?:(?:ha|he|hah|heh|hee|ho|hu)[\s,!.-]*)+$/i;

/**
 * Short table noise: laughter, back-channel words, one-word acknowledgements.
 * Kept in the journal (a "Yes!" can matter in combat) but left out of recap evidence.
 */
export function isFiller(text:string):boolean{
  const value=text.trim().toLowerCase().replace(/[“”"]/g,'');
  if(!value)return true;
  if(LAUGH.test(value.replace(/[.!?]+$/,'')))return true;
  const words=value.replace(/[.!?,;:…]+/g,' ').split(/\s+/).filter(Boolean);
  if(!words.length)return true;
  if(words.length>3)return false;
  if(/\d/.test(value))return false; // "fourteen", "19" can be a roll result; keep numbers
  return words.every(word=>FILLER_WORDS.has(word)||LAUGH.test(word));
}

export interface NameRule {pattern:RegExp;replacement:string;label:string}

/**
 * A known mis-hearing supplied by the caller: what the speech model wrote, and the
 * spelling it stands for. `caseSensitive` is for variants that are also ordinary words
 * (a character called "Dawne" heard as "Dawn" must not rewrite "at dawn").
 */
export interface Mishearing {heard:string[];correct:string;caseSensitive?:boolean}

function escapeRegex(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');}
function bounded(word:string,flags:string){return new RegExp('(?<![\\p{L}\\p{N}\'’])'+escapeRegex(word)+'(?![\\p{L}\\p{N}\'’])',flags);}

/** Damerau-style distance, bounded; only used on short capitalised words. */
function distance(a:string,b:string):number{
  if(Math.abs(a.length-b.length)>1)return 2;
  const d:number[][]=Array.from({length:a.length+1},(_,i)=>[i,...Array(b.length).fill(0)]);
  for(let j=0;j<=b.length;j++)d[0][j]=j;
  for(let i=1;i<=a.length;i++)for(let j=1;j<=b.length;j++){
    const cost=a[i-1]===b[j-1]?0:1;
    d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+cost);
    if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])d[i][j]=Math.min(d[i][j],d[i-2][j-2]+1);
  }
  return d[a.length][b.length];
}
const fold=(value:string)=>value.toLowerCase().replace(/['’\s-]/g,'');

/**
 * Exact-replacement rules for the caller's known mis-hearings (none are built in).
 * `names` are trusted spellings (character sheets, the GM's campaign vocabulary): a variant
 * that is itself one of those spellings is never "corrected".
 */
export function buildNameRules(names:string[],mishearings:readonly Mishearing[]=[]):NameRule[]{
  const rules:NameRule[]=[];
  const canonical=new Set<string>();
  for(const raw of names){
    const name=String(raw||'').trim();
    if(name.length<3||name.length>80)continue;
    canonical.add(name);
    const first=name.split(/\s+/)[0];
    if(first&&first.length>=4)canonical.add(first);
  }
  const canonicalFolded=new Set([...canonical].map(fold));
  for(const {heard,correct:rawCorrect,caseSensitive} of mishearings){
    const correct=String(rawCorrect||'').trim();
    if(correct.length<2||correct.length>80||!Array.isArray(heard))continue;
    for(const raw of heard){
      const variant=String(raw||'').trim();
      if(variant.length<2||variant.length>80||variant===correct)continue;
      // Never "correct" a spelling the GM's own sheets or dictionary use.
      if(canonicalFolded.has(fold(variant))&&fold(variant)!==fold(correct))continue;
      rules.push({pattern:bounded(variant,caseSensitive?'gu':'giu'),replacement:correct,label:variant+' → '+correct});
    }
  }
  return rules;
}

/** Capitalised words one edit away from a long trusted first name (e.g. "Garick" → "Garrick"). */
function nearNameRule(names:string[]){
  const targets=[...new Set(names.flatMap(name=>[name.split(/\s+/)[0]]).filter(name=>name&&name.replace(/['’]/g,'').length>=6))];
  const exact=new Set(names.flatMap(name=>name.split(/\s+/)).map(fold));
  return (word:string)=>{
    if(!/^[A-Z][\p{L}'’]{5,}$/u.test(word))return null;
    if(exact.has(fold(word))&&!targets.some(t=>fold(t)===fold(word)&&t!==word))return null; // already a trusted spelling
    for(const target of targets){
      if(word===target)return null;
      const w=fold(word),t=fold(target);
      if(w===t+'s'||w===t+'es')return null; // plural/possessive forms stay
      if(w===t)return target;               // only apostrophes/spaces differ
      if(distance(w,t)===1)return target;
    }
    return null;
  };
}

export interface NameCorrection {text:string;changed:boolean;applied:string[]}

/** Apply name rules. The caller keeps the original text whenever `changed` is true. */
export function correctNames(text:string,rules:NameRule[],names:string[]=[]):NameCorrection{
  let result=text;const applied:string[]=[];
  for(const rule of rules){
    rule.pattern.lastIndex=0;
    if(rule.pattern.test(result)){
      rule.pattern.lastIndex=0;
      result=result.replace(rule.pattern,rule.replacement);
      applied.push(rule.label);
    }
  }
  const near=nearNameRule(names);
  result=result.replace(/[A-Z][\p{L}'’]{5,}/gu,word=>{
    const target=near(word);
    if(!target)return word;
    applied.push(word+' → '+target);
    return target;
  });
  return {text:result,changed:result!==text,applied};
}

/**
 * Pick the character a Roll20 line belongs to. Failures this fixes:
 *   "Dagger"  for "Thorn Dagger (Thessa Brightwater) ... Piercing Damage 9"
 *   "Oren Ashdown Effects Reliable Talent" for an Oren Ashdown stealth check
 *   "Thessa" alongside "Thessa Brightwater" for the same character
 */
export function resolveRollActor(actor:string,text:string,known:string[]):string{
  const names=known.map(name=>name.trim()).filter(Boolean).sort((a,b)=>b.length-a.length);
  if(!names.length)return actor;
  const lower=(actor||'').trim().toLowerCase();
  const exact=names.find(name=>name.toLowerCase()===lower);
  if(exact)return exact;
  const prefix=names.find(name=>lower.startsWith(name.toLowerCase()+' '));
  if(prefix)return prefix;
  const byFirst=names.filter(name=>name.split(/\s+/)[0].toLowerCase()===lower);
  if(lower&&byFirst.length===1)return byFirst[0];
  const paren=names.find(name=>text.toLowerCase().includes('('+name.toLowerCase()+')'));
  if(paren)return paren;
  const lead=names.find(name=>text.toLowerCase().replace(/^\w+:\s*/,'').startsWith(name.toLowerCase()+' '));
  if(lead)return lead;
  return actor;
}
