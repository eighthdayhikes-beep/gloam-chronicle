import {readFileSync} from 'node:fs';

export type CodexKind='npc'|'creature';
export interface CodexEntry {
  id:string;name:string;kind:CodexKind;location?:string;role?:string;aliases?:string[];
  spoiler?:string;
  source?:{book?:string;pdfPage?:number;printedPage?:number;sourceStatus?:string;review?:string};
  stat?:{ac?:number|string;hp?:number|string;cr?:number|string;edition?:string;status?:string;actionText?:string};
  mechanics?:Record<string,unknown>;
  homebrew?:Array<{label?:string;sourceKind?:string;proposal?:string}>;
}
export interface CodexRelation{from:string;to:string;label:string;source?:string;visibility?:string}
export class CampaignCodex{
  private readonly entries:CodexEntry[];
  private readonly byId:Map<string,CodexEntry>;
  private readonly relations:CodexRelation[];
  readonly status:string;
  readonly policy:string;
  constructor(filename:string){
    const input=JSON.parse(readFileSync(filename,'utf8'));
    if(!input||!Array.isArray(input.entries)||input.entries.length<1)throw Error('Campaign reference index is unavailable');
    if(input.status!=='partial-index-not-exhaustive')throw Error('Unexpected reference index status; do not infer sourcebook completeness');
    const entries:CodexEntry[]=[];
    for(const record of input.entries){
      if(!record||typeof record.id!=='string'||typeof record.name!=='string'||!['npc','creature'].includes(record.kind))throw Error('Invalid indexed NPC or creature entry');
      if(entries.some(e=>e.id===record.id))throw Error('Duplicate reference entry ID');
      entries.push(record);
    }
    this.entries=entries;
    this.byId=new Map(entries.map(e=>[e.id,e]));
    this.relations=Array.isArray(input.canonRelationships)?input.canonRelationships.filter((r:any)=>r&&typeof r.from==='string'&&typeof r.to==='string'&&typeof r.label==='string'):[];
    this.status=input.status;
    this.policy=typeof input.referencePolicy==='string'?input.referencePolicy:'References require independent source review.';
  }
  /** Every indexed name and alias plus locations: what "a campaign name" means for the narration audit. */
  names():string[]{
    return [...new Set(this.entries.flatMap(entry=>[entry.name,...(entry.aliases||[]),...(entry.location?[entry.location]:[])]).filter(name=>typeof name==='string'&&name.trim()))];
  }
  metadata(){
    const statuses:Record<string,number>={};
    for(const entry of this.entries){
      const status=entry.stat?.status||'not-verified';
      statuses[status]=(statuses[status]||0)+1;
    }
    return {total:this.entries.length,npcs:this.entries.filter(e=>e.kind==='npc').length,
      creatures:this.entries.filter(e=>e.kind==='creature').length,
      statuses,status:this.status,policy:this.policy};
  }
  search(query='',kind:'all'|CodexKind='all',limit=60){
    if(typeof query!=='string'||query.length>140||!['all','npc','creature'].includes(kind))throw Error('Invalid Codex query');
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw Error('Invalid search page size');
    const phrase=query.normalize('NFKC').trim().toLowerCase();
    const found=this.entries.filter(entry=>{
      if(kind!=='all'&&entry.kind!==kind)return false;
      if(!phrase)return true;
      return [entry.name,entry.location||'',entry.role||'',...(entry.aliases||[])].some(x=>x.toLowerCase().includes(phrase));
    });
    return {total:found.length,entries:found.slice(0,limit).map(entry=>({
      id:entry.id,name:entry.name,kind:entry.kind,location:entry.location||'',
      role:entry.role||'',statStatus:entry.stat?.status||'not-verified',sourceBook:entry.source?.book||''
    }))};
  }
  get(id:string){
    if(typeof id!=='string'||id.length>160)throw Error('Invalid Codex ID');
    const record=this.byId.get(id);
    if(!record)return null;
    // Read-only reference, explicitly not the state of an ongoing campaign.
    return {entry:record,relationships:this.relations.filter(r=>r.from===id||r.to===id).map(r=>({
      ...r,otherId:r.from===id?r.to:r.from,
      otherName:this.byId.get(r.from===id?r.to:r.from)?.name||'Unindexed reference'
    }))};
  }
}
