/** Pure rules for the V5 embedded D&D Beyond view and sheet refresh. Tested without Electron. */

const ddbDomains=['dndbeyond.com','wizards.com'];
const labelPattern=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** D&D Beyond and its owner's (Wizards of the Coast) sign-in, by parsed hostname only. */
export function isDdbHost(hostname:string):boolean{
  const host=hostname.toLowerCase();
  return ddbDomains.some(domain=>{
    if(host===domain)return true;
    if(!host.endsWith('.'+domain))return false;
    return labelPattern.test(host.slice(0,-(domain.length+1)));
  });
}
export function approvedDdbNavigation(raw:string):boolean{
  if(typeof raw!=='string'||raw.length>4096)return false;
  try{
    const url=new URL(raw);
    if(url.protocol!=='https:'||url.username||url.password||url.port)return false;
    return isDdbHost(url.hostname);
  }catch{return false;}
}
/** Canonical character id from a sheet link (www.dndbeyond.com/characters/<id>[/...]). */
export function ddbCharacterId(raw:unknown):string|null{
  if(typeof raw!=='string'||raw.length>2048)return null;
  try{
    const url=new URL(raw.trim());
    if(url.protocol!=='https:'||!/^(www\.)?dndbeyond\.com$/i.test(url.hostname)||url.port||url.username||url.password)return null;
    const id=url.pathname.match(/^\/characters\/(\d{1,12})(?:\/|$)/)?.[1];
    return id??null;
  }catch{return null;}
}
export function ddbSheetUrl(id:string){
  if(!/^\d{1,12}$/.test(id))throw Error('Invalid D&D Beyond character');
  return 'https://www.dndbeyond.com/characters/'+id;
}
export const DDB_HOME='https://www.dndbeyond.com/';
/** Only the D&D Beyond home or a character sheet may be launched directly. */
export function approvedDdbLaunchUrl(value:unknown):string{
  if(value===undefined||value===null||value==='')return DDB_HOME;
  const id=ddbCharacterId(value);
  if(!id)throw Error('Paste a D&D Beyond character link like https://www.dndbeyond.com/characters/12345');
  return ddbSheetUrl(id);
}

export const REFRESH_CHOICES=[2,5,10,15,30] as const;
export function validRefreshMinutes(value:unknown):number{
  if(!REFRESH_CHOICES.includes(value as typeof REFRESH_CHOICES[number]))throw Error('Choose a refresh interval of 2, 5, 10, 15 or 30 minutes');
  return value as number;
}
export interface WatchedCharacter{id:string;name:string}
export function parseWatchList(raw:unknown):WatchedCharacter[]{
  let value:unknown=raw;
  if(typeof raw==='string'){try{value=JSON.parse(raw);}catch{return [];}}
  if(!Array.isArray(value))return [];
  const seen=new Set<string>();const out:WatchedCharacter[]=[];
  for(const item of value){
    if(!item||typeof item!=='object')continue;
    const id=String((item as any).id??'');
    if(!/^\d{1,12}$/.test(id)||seen.has(id))continue;
    seen.add(id);
    out.push({id,name:typeof (item as any).name==='string'?(item as any).name.slice(0,100):''});
    if(out.length>=12)break;
  }
  return out;
}
export const SHEET_SECTIONS=['ACTIONS','SPELLS','INVENTORY','FEATURES & TRAITS'] as const;

/**
 * Isolated-world script: report the sheet state and (optionally) select one of the four
 * read-only section tabs. It only ever clicks a [role=radio] tab inside the sheet whose
 * label is one of SHEET_SECTIONS; it never types, submits, or touches any other control.
 */
export function sheetProbeSource(selectSection?:string){
  const target=selectSection&&(SHEET_SECTIONS as readonly string[]).includes(selectSection)?JSON.stringify(selectSection):'null';
  return String.raw`(()=>{
    const root=document.getElementById('character-tools-target');
    const signIn=!!document.querySelector('a[href*="sign-in"],a[href*="/login"],form[action*="login"]')&&!root;
    if(!root)return {ready:false,signIn,private:/private|not authorized|do not have access|403/i.test((document.body&&document.body.innerText||'').slice(0,4000)),title:document.title.slice(0,120)};
    const tabs=[...root.querySelectorAll('[role=radio]')].map(e=>({el:e,label:(e.textContent||'').trim().toUpperCase()}));
    const current=(tabs.find(t=>t.el.getAttribute('aria-checked')==='true')||{label:'ACTIONS'}).label;
    const want=${target};
    if(want&&current!==want){const tab=tabs.find(t=>t.label===want);if(tab){tab.el.click();return {ready:true,switched:true,section:want,text:''};}}
    const text=(root.innerText||'').slice(0,200000);
    const flat=text.replace(/\s+/g,' ').trim();
    // Same markers parseSheetText needs: "<name> MANAGE ..." header and the Ability Scores block.
    return {ready:true,switched:false,section:current,text,
      header:/^.{1,100}? MANAGE /.test(flat),abilities:/\bAbility Scores\b/.test(flat),
      rendered:root.getClientRects().length>0,width:window.innerWidth,length:flat.length,tabs:tabs.length};
  })()`;
}

/** Plain-language reason a sheet did not parse, from the probe's markers (no sheet text). */
export function readDiagnosis(p:{rendered?:boolean;width?:number;header?:boolean;abilities?:boolean;length?:number;tabs?:number}){
  if(p.rendered===false||(p.width??1)<200)return 'the hidden view did not lay out the page (width '+(p.width??0)+'px)';
  if(!p.length)return 'the sheet stayed empty';
  if(!p.header&&!p.abilities)return 'the sheet never finished loading ('+p.length+' characters of text)';
  if(!p.header)return 'no "<name> MANAGE" header (D&D Beyond may show a different header for sheets you do not own)';
  if(!p.abilities)return 'no Ability Scores block';
  return 'the text did not match the sheet parser ('+(p.tabs??0)+' section tabs found)';
}

/**
 * Structure-only snapshot of the sheet for designing a structured reader.
 * Records element tag, class names, role, ARIA/data attribute NAMES, and the SHAPE of
 * direct text (length and whether it is digits/signs/words) — never the text itself.
 */
export function layoutProbeSource(maxNodes=6000){
  return String.raw`(()=>{
    const root=document.getElementById('character-tools-target');
    if(!root)return null;
    let count=0;
    const shape=t=>{const s=t.trim();if(!s)return null;return {len:s.length,kind:/^[+\-−]?\d+$/.test(s)?'number':/^[+\-−]$/.test(s)?'sign':/^\d/.test(s)?'mixed':'words',words:s.split(/\s+/).length};};
    const walk=(el,depth)=>{
      if(count++>${maxNodes}||depth>40)return null;
      const node={tag:el.tagName.toLowerCase()};
      const cls=[...el.classList].slice(0,8);if(cls.length)node.cls=cls;
      const role=el.getAttribute('role');if(role)node.role=role;
      const attrs=[...el.attributes].map(a=>a.name).filter(n=>/^(aria-|data-)/.test(n)).slice(0,8);if(attrs.length)node.attrs=attrs;
      const own=[...el.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ');
      const sh=shape(own||'');if(sh)node.text=sh;
      const kids=[...el.children].map(c=>walk(c,depth+1)).filter(Boolean);
      if(kids.length)node.kids=kids;
      return node;
    };
    return {at:Date.now(),width:window.innerWidth,nodes:0,tree:walk(root,0),truncated:count>${maxNodes}};
  })()`;
}
/** Remove anything that could carry character text from a recorded layout (defence in depth). */
export function sanitizeLayout(value:unknown,depth=0):unknown{
  if(depth>45||!value||typeof value!=='object')return null;
  const v=value as Record<string,unknown>;const out:Record<string,unknown>={};
  if(typeof v.tag==='string'&&/^[a-z0-9-]{1,20}$/.test(v.tag))out.tag=v.tag;
  if(Array.isArray(v.cls))out.cls=v.cls.filter(c=>typeof c==='string'&&/^[\w-]{1,80}$/.test(c)).slice(0,8);
  if(typeof v.role==='string'&&/^[a-z-]{1,30}$/.test(v.role))out.role=v.role;
  if(Array.isArray(v.attrs))out.attrs=v.attrs.filter(a=>typeof a==='string'&&/^(aria|data)-[\w-]{1,40}$/.test(a)).slice(0,8);
  const t=v.text as Record<string,unknown>|undefined;
  if(t&&typeof t==='object'&&Number.isSafeInteger(t.len)&&['number','sign','mixed','words'].includes(t.kind as string))
    out.text={len:t.len,kind:t.kind,words:Number.isSafeInteger(t.words)?t.words:0};
  if(Array.isArray(v.kids))out.kids=v.kids.map(k=>sanitizeLayout(k,depth+1)).filter(Boolean);
  return out;
}

/** Row-level structured reader built from the recorded D&D Beyond layout. Read-only; never clicks. */
export function structuredProbeSource(section:string){
  const sec=JSON.stringify((SHEET_SECTIONS as readonly string[]).includes(section)?section:'');
  return String.raw`(()=>{
    const root=document.getElementById('character-tools-target');if(!root)return null;
    const T=(el,max=300)=>el?(el.innerText||el.textContent||'').replace(/\s+/g,' ').trim().slice(0,max):'';
    const q=(el,s)=>el?el.querySelector(s):null;const qa=(el,s)=>el?[...el.querySelectorAll(s)]:[];
    const groupOf=(el)=>{const g=el.closest('.ct-content-group');return g?T(q(g,'.ct-content-group__header-content'),80):'';};
    const slots=(el)=>{const s=qa(el,'.ct-slot-manager__slot');return s.length?{total:s.length,used:s.filter(x=>x.classList.contains('ct-slot-manager__slot--used')).length}:null;};
    // Features use either BEM parts (Actions tab) or generated CSS-module parts (Features tab).
    const own=(el)=>el?[...el.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join(' ').replace(/\s+/g,' ').trim():'';
    const featName=(el)=>T(q(el,'.ct-feature-snippet__heading'),120)||own(q(el,'[class*="styles_heading__"]')).slice(0,120)||T(q(el,'[class*="styles_name__"]'),120);
    const featText=(el)=>T(q(el,'.ct-feature-snippet__content'),2400)||T(q(el,'[class*="styles_content__"]'),2400);
    const feature=(el)=>({name:featName(el),group:groupOf(el),
      kind:el.classList.contains('ct-feature-snippet--class')?'class':el.classList.contains('ct-feature-snippet--racial-trait')?'species':el.classList.contains('ct-feature-snippet--feat')?'feat':'',
      uses:T(q(el,'.ct-feature-snippet__limited-use-usages'),40),reset:T(q(el,'.ct-feature-snippet__limited-use-reset'),40),
      slots:slots(el),text:featText(el),choices:qa(el,'.ct-feature-snippet__choice').map(c=>T(c,160)).slice(0,20)});
    const which=${sec};const out={section:which,v:1};
    if(which==='ACTIONS'){
      out.attacks=qa(root,'.ddbc-combat-attack').slice(0,60).map(a=>({name:T(q(a,'.ddbc-combat-attack__label')||q(a,'.ddbc-combat-attack__name'),120),
        kind:a.classList.contains('ddbc-combat-attack--spell')?'spell':a.classList.contains('ddbc-combat-attack--item')?'weapon':'general',
        meta:qa(a,'.ddbc-combat-attack__meta-item').map(m=>T(m,60)).slice(0,6),range:T(q(a,'.ddbc-combat-attack__range'),40),
        hit:T(q(a,'.ddbc-combat-attack__tohit'),20)||T(q(a,'.ddbc-combat-attack__save'),20),damage:T(q(a,'.ddbc-combat-attack__damage'),80),notes:T(q(a,'.ddbc-combat-attack__notes'),300)}));
      out.features=qa(root,'.ct-actions .ct-feature-snippet').slice(0,80).map(el=>{const f=feature(el);
        const h=[...document.querySelectorAll('[class*="sectionHeading"]')].filter(x=>x.compareDocumentPosition(el)&4).pop();f.group=T(h,40)||f.group;return f;});
      out.basic=qa(root,'.ct-basic-actions__action').map(b=>T(b,60)).filter(Boolean).slice(0,30);
      out.perAction=T(q(root,'.ct-actions__attacks-per-action'),80);
    }else if(which==='SPELLS'){
      out.casting=qa(root,'.ct-spells-level-casting__info-item').map(i=>T(i,40)).slice(0,6);
      out.levels=qa(root,'.ct-content-group').filter(g=>q(g,'.ct-spells-spell')).slice(0,12).map(g=>({name:T(q(g,'.ct-content-group__header-content'),60),slots:slots(q(g,'.ct-content-group__header')||g),
        spells:qa(g,'.ct-spells-spell').slice(0,80).map(s=>({name:T(q(s,'.ct-spells-spell__label')||q(s,'.ct-spells-spell__name'),120),
          meta:T(q(s,'.ct-spells-spell__meta'),160),time:T(q(s,'.ct-spells-spell__activation'),40),range:T(q(s,'.ct-spells-spell__range'),40),
          hit:T(q(s,'.ct-spells-spell__tohit'),20)||T(q(s,'.ct-spells-spell__save'),20),effect:T(q(s,'.ct-spells-spell__damage'),80),notes:T(q(s,'.ct-spells-spell__notes'),300),
          concentration:!!q(s,'[class*="concentrationIcon"]'),ritual:!!q(s,'[class*="ritualIcon"]'),atWill:!!q(s,'.ct-spells-spell__at-will')}))}));
    }else if(which==='INVENTORY'){
      out.groups=qa(root,'.ct-content-group').filter(g=>q(g,'.ct-inventory-item')).slice(0,12).map(g=>({name:T(q(g,'.ct-content-group__header-content'),60),
        items:qa(g,'.ct-inventory-item').filter(i=>!i.classList.contains('ct-equipment__container')).slice(0,150).map(i=>({name:T(q(i,'.ct-inventory-item__heading')||q(i,'.ct-inventory-item__name'),120),meta:qa(i,'.ct-inventory-item__meta-item').map(m=>T(m,60)).slice(0,6),
          qty:T(q(i,'.ct-inventory-item__quantity'),12),weight:T(q(i,'.ct-inventory-item__weight'),20),cost:T(q(i,'.ct-inventory-item__cost'),20),notes:T(q(i,'.ct-inventory-item__notes'),300)}))}));
      out.currency=qa(root,'.ct-currency-button__currency-item').map(c=>T(c,40)).slice(0,6);
      out.attuned=qa(root,'.ddbc-attunement-slot__name').map(a=>T(a,120)).filter(Boolean).slice(0,3);
    }else if(which==='FEATURES & TRAITS'){
      out.features=qa(root,'.ct-features .ct-feature-snippet, .ct-features [class*="ct-feature-snippet--"]')
        .filter((el,i,all)=>all.indexOf(el)===i&&!el.parentElement?.closest('[class*="ct-feature-snippet--"],.ct-feature-snippet'))
        .slice(0,120).map(feature).filter(f=>f.name||f.text);
    }
    return out;
  })()`;
}

/** Validate untrusted structured-reader output: plain JSON of strings/numbers/booleans, bounded size. */
export function sanitizeStructured(raw:unknown,section:string):Record<string,unknown>|null{
  if(!raw||typeof raw!=='object'||(raw as {section?:unknown}).section!==section)return null;
  const clean=(v:unknown,depth:number):unknown=>{
    if(depth>6)return null;
    if(typeof v==='string')return v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').slice(0,2400);
    if(typeof v==='number')return Number.isFinite(v)?v:null;
    if(typeof v==='boolean'||v===null)return v;
    if(Array.isArray(v))return v.slice(0,200).map(x=>clean(x,depth+1));
    if(typeof v==='object'){const o:Record<string,unknown>={};for(const [k,x] of Object.entries(v as object).slice(0,40))if(/^[a-zA-Z]{1,20}$/.test(k))o[k]=clean(x,depth+1);return o;}
    return null;
  };
  const out=clean(raw,0) as Record<string,unknown>;
  return JSON.stringify(out).length<=400_000?out:null;
}

/*
 * Spell descriptions. D&D Beyond shows a spell's description only in
 * its side panel, which opens when the spell's NAME is clicked. The hidden worker may click that
 * name label and nothing else: never the Cast/Use action cell, a button, a link or a field. It then
 * reads the panel in the isolated world. It never types, submits, casts or edits.
 */
const SPELL_KEY_JS=String.raw`(s)=>(s||'').normalize('NFKC').replace(/[’‘\x60]/g,"'").replace(/\s+/g,' ').replace(/[*\s]+$/,'').trim().toLowerCase().slice(0,120)`;
const CONTROL='button,a,input,select,textarea,label,[role=button],[role=checkbox],[role=radio],[role=switch],[contenteditable]';
/** Isolated-world script: click the name label of the first spell row whose name matches. */
export function spellOpenProbeSource(spellName:unknown){
  const want=JSON.stringify(typeof spellName==='string'?spellName.slice(0,120):'');
  return String.raw`(()=>{
    const root=document.getElementById('character-tools-target');if(!root)return {clicked:false,reason:'no-sheet'};
    const key=${SPELL_KEY_JS};const want=key(${want});if(!want)return {clicked:false,reason:'no-name'};
    for(const row of root.querySelectorAll('.ct-spells-spell')){
      const label=row.querySelector('.ct-spells-spell__label');
      if(!label||key(label.innerText||label.textContent)!==want)continue;
      // Only the spell's name: never the Cast/Use cell or anything that is (or holds) a control.
      if(label.closest('.ct-spells-spell__action')||label.closest('${CONTROL}')||label.querySelector('${CONTROL}'))return {clicked:false,reason:'unsafe'};
      label.click();
      return {clicked:true};
    }
    return {clicked:false,reason:'not-found'};
  })()`;
}
/** Isolated-world script: read the open spell side panel (heading, properties, description). Read-only. */
export function spellPaneProbeSource(){
  return String.raw`(()=>{
    const T=(el,max)=>el?(el.innerText||el.textContent||'').replace(/[ \t ]+/g,' ').replace(/ *\n */g,'\n').replace(/\n{3,}/g,'\n\n').trim().slice(0,max):'';
    const pick=(el,list)=>{for(const s of list){const hit=el.querySelector(s);if(hit)return hit;}return null;};
    const detail=pick(document,['.ct-spell-pane','.ct-spell-detail','[class*="spell-pane"]','[class*="SpellPane"]','[class*="spell-detail"]','[class*="SpellDetail"]']);
    const pane=(detail&&detail.closest('.ct-sidebar__pane,.ct-sidebar,[class*="ct-sidebar__"],[class*="Sidebar"],[role=dialog]'))||detail;
    if(!pane)return {open:false};
    const heading=T(pick(pane,['.ct-sidebar__heading','[class*="sidebar__heading"]','[class*="SidebarHeading"]','[class*="heading"] h1','h1','h2','h3']),160);
    const props=[...pane.querySelectorAll('.ddbc-property-list__property,[class*="property-list__property"]')]
      .filter(p=>!/__property-(label|content)/.test(p.className))
      .map(p=>[T(pick(p,['[class*="property-label"]']),40).replace(/:$/,''),T(pick(p,['[class*="property-content"]']),200)])
      .filter(([l,v])=>l&&v).slice(0,14);
    const school=T(pick(pane,['.ct-spell-detail__level-school','[class*="level-school"]','[class*="LevelSchool"]']),80);
    const description=T(pick(pane,['.ct-spell-detail__description','[class*="spell-detail__description"]','[class*="SpellDetail"] [class*="description"]','.ddbc-html-content','[class*="html-content"]']),8000);
    return {open:true,heading,school,props,description,full:T(pane,8000)};
  })()`;
}
export interface SpellDescription{name:string;school:string;props:[string,string][];text:string;at:number}
const plain=(v:unknown,max:number)=>typeof v==='string'?v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,'').slice(0,max).trim():'';
/**
 * Validate untrusted panel output and check it belongs to the spell that was clicked. Returns
 * null for a panel that is closed, still showing another spell, or has no description text.
 */
export function sanitizeSpellPane(raw:unknown,spellName:string,at=Date.now()):SpellDescription|null{
  if(!raw||typeof raw!=='object'||(raw as {open?:unknown}).open!==true)return null;
  const r=raw as Record<string,unknown>;
  const want=spellNameKey(spellName);if(!want)return null;
  const heading=plain(r.heading,160),full=plain(r.full,8000);
  const firstLine=full.split('\n').find(Boolean)||'';
  if(spellNameKey(heading)!==want&&spellNameKey(firstLine)!==want)return null;
  const props=(Array.isArray(r.props)?r.props:[]).flatMap(p=>Array.isArray(p)&&p.length===2?[[plain(p[0],40),plain(p[1],200)] as [string,string]]:[])
    .filter(([l,v])=>l&&v).slice(0,14);
  let text=plain(r.description,8000);
  if(!text){
    // Fallback when D&D Beyond renames the description block: the panel text after its heading and properties.
    const skip=new Set([heading,firstLine,...props.flat()].map(s=>s.toLowerCase()));
    text=full.split('\n').filter(line=>!skip.has(line.trim().toLowerCase())).join('\n').replace(/\n{3,}/g,'\n\n').trim();
  }
  if(text.length<12)return null;
  return {name:plain(spellName,120),school:plain(r.school,80),props,text,at};
}
/** Same normalisation as the in-page matcher (sheet-names.ts spellKey). */
function spellNameKey(s:string){return s.normalize('NFKC').replace(/[’‘`]/g,"'").replace(/\s+/g,' ').replace(/[*\s]+$/,'').trim().toLowerCase().slice(0,120);}
/** Spell descriptions are re-read after this long (they rarely change). */
export const SPELL_DESCRIPTION_MAX_AGE=14*24*60*60*1000;
/** Which spell names still need a description this refresh: unique, missing or stale, at most `limit`. */
export function spellsNeedingDescriptions(names:string[],cached:Record<string,{at?:number}|undefined>,now=Date.now(),limit=60){
  const seen=new Set<string>();const out:string[]=[];
  for(const name of names){
    const key=spellNameKey(name);
    if(!key||seen.has(key))continue;seen.add(key);
    const hit=cached[key];
    if(hit&&typeof hit.at==='number'&&now-hit.at<SPELL_DESCRIPTION_MAX_AGE)continue;
    out.push(name);if(out.length>=limit)break;
  }
  return out;
}
/**
 * Structure-only recording of the open spell side panel, for fixing the panel reader if D&D Beyond
 * changes it. Same rules as layoutProbeSource: tags, classes, roles and text SHAPE only, never text.
 */
export function spellPaneLayoutProbeSource(maxNodes=2500){
  return layoutProbeSource(maxNodes).replace(
    "const root=document.getElementById('character-tools-target');",
    "const root=(()=>{const d=document.querySelector('.ct-spell-pane,.ct-spell-detail,[class*=\"spell-pane\"],[class*=\"SpellPane\"],[class*=\"spell-detail\"],[class*=\"SpellDetail\"]');return (d&&d.closest('.ct-sidebar__pane,.ct-sidebar,[class*=\"ct-sidebar__\"],[class*=\"Sidebar\"],[role=dialog]'))||d||document.querySelector('.ct-sidebar,[class*=\"ct-sidebar\"],[class*=\"Sidebar\"]');})();");
}
