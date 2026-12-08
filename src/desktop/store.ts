import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {parseCapturedRoll20,roll20Activity} from '../capture/roll20-activity.ts';
import {Chronicle} from './chronicle.ts';
import {SessionPreparation} from './preparation.ts';
import { parseSheetText, mergeSnapshot } from '../capture/character.ts';
import {resolveRollActor} from './transcript-cleanup.ts';
import {spellKey} from '../capture/sheet-names.ts';

/**
 * Campaign-wide events have no session column. A public Roll20 roll observed while a
 * session that is now ARCHIVED was running belongs to that session's knowledge, so it is
 * hidden from every GM view (dashboard, Activity, Tabletop log, counts) until restore.
 * Sheet observations are character state, not session knowledge, and stay visible.
 */
const VISIBLE_EVENT="NOT (events.source='roll20' AND EXISTS (SELECT 1 FROM bard_sessions s WHERE s.archived=1 AND events.observed>=s.started AND events.observed<=COALESCE(s.ended,s.started)))";
export type V5SettingKey='v5-ddb-watch'|'v5-ddb-interval'|'v5-signin-days'|'v5-signin-at:roll20'|'v5-signin-at:ddb'|'v5-signin-cleanup-pending:roll20'|'v5-signin-cleanup-pending:ddb';
export class CaptureStore {
  db: DatabaseSync;
  readonly chronicle: Chronicle;
  readonly preparation: SessionPreparation;
  private bridge:{sessionId:string;connected:boolean;participants:number;consented:number;dropped:number;lastSeen:number}|null=null;
  constructor(filename: string) {
    mkdirSync(path.dirname(filename), {recursive:true});
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS characters(id TEXT PRIMARY KEY,name TEXT NOT NULL,fields TEXT NOT NULL,sections TEXT NOT NULL,updated INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,source TEXT NOT NULL,source_id TEXT NOT NULL,kind TEXT NOT NULL,payload TEXT NOT NULL,observed INTEGER NOT NULL,received INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS events_observed ON events(observed DESC,received DESC,id DESC);
      CREATE TABLE IF NOT EXISTS library(id TEXT PRIMARY KEY,title TEXT NOT NULL,type TEXT NOT NULL,body TEXT NOT NULL);
      PRAGMA user_version=1;`);
    this.chronicle = new Chronicle(this.db);
    this.preparation = new SessionPreparation(this.db);
    if (!this.db.prepare('SELECT value FROM settings WHERE key=?').get('token')) {
      this.db.prepare('INSERT INTO settings VALUES (?,?)').run('token',randomBytes(32).toString('base64url'));
    }
  }
  token(): string { return (this.db.prepare('SELECT value FROM settings WHERE key=?').get('token') as {value:string}).value; }
  voiceToken(): string {
    const prior=this.db.prepare('SELECT value FROM settings WHERE key=?').get('bard-voice-token') as {value:string}|undefined;
    if(prior)return prior.value;
    const value=randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?)').run('bard-voice-token',value);
    return value;
  }
  rotateVoiceToken(){
    const token=randomBytes(32).toString('base64url');
    this.db.prepare("INSERT INTO settings(key,value) VALUES ('bard-voice-token',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(token);
    this.bridge=null;
    return token;
  }
  updateVoiceBridge(input:any) {
    const session=this.chronicle.active();
    if(!session||!input||input.sessionId!==session.id||typeof input.connected!=='boolean')throw Error('No matching active session');
    for(const key of ['participants','consented','dropped']){
      if(!Number.isSafeInteger(input[key])||input[key]<0||input[key]>1000000)throw Error('Invalid voice status');
    }
    this.bridge={sessionId:session.id,connected:input.connected,participants:input.participants,consented:input.consented,dropped:input.dropped,lastSeen:Date.now()};
    return {ok:true};
  }
  voiceBridgeState(sessionId:string){
    const state=this.bridge;
    if(!state||state.sessionId!==sessionId)return {online:false,connected:false,participants:0,consented:0,dropped:0,lastSeen:null};
    const online=Date.now()-state.lastSeen<8000;
    return {...state,online,connected:online&&state.connected};
  }
  ingest(input: any) {
    if (!input || typeof input.url !== 'string' || typeof input.text !== 'string' || input.text.length>200000) throw Error('Invalid capture');
    const now=Date.now();
    const observed=Number.isSafeInteger(input.observedAt)&&Math.abs(input.observedAt-now)<86400000 ? input.observedAt : now;
    if(input.kind==='roll20-event') return this.ingestRoll(input,observed,now);
    const sheet=parseSheetText(input.text,input.url,observed);
    if (!sheet) throw Error('Unsupported sheet');
    const section=typeof input.section==='string'&&['ACTIONS','SPELLS','INVENTORY','FEATURES & TRAITS'].includes(input.section)?input.section:'ACTIONS';
    const hash=createHash('sha256').update(sheet.sourceId+'\n'+section+'\n'+sheet.evidence.replace(/\s+/g,' ')).digest('hex');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous=this.db.prepare('SELECT * FROM characters WHERE id=?').get(sheet.sourceId) as any;
      const fields=mergeSnapshot(previous?JSON.parse(previous.fields):{},sheet);
      const sections=previous?JSON.parse(previous.sections):{};
      if (!sections[section] || sections[section].observedAt<=observed) sections[section]={...(sections[section]||{}),text:sheet.evidence,observedAt:observed};
      this.db.prepare(`INSERT INTO characters VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,fields=excluded.fields,sections=excluded.sections,updated=excluded.updated`).run(sheet.sourceId,String(fields.name.value),JSON.stringify(fields),JSON.stringify(sections),Math.max(previous?.updated||0,observed));
      this.db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?,?,?,?)').run(hash,'dndbeyond',sheet.sourceId,'sheet',JSON.stringify({fields:sheet.fields,section}),observed,now);
      this.db.exec('COMMIT');
      return {ok:true};
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
  }
  ingestRoll(input:any,observed:number,now:number) {
    if(input.visibility!=='public')return {ok:true,ignored:true};
    if(!/^https:\/\/app\.roll20\.net\/editor\//.test(input.url)||typeof input.id!=='string'||input.id.length>150)throw Error('Invalid Roll20 source');
    const names=this.db.prepare('SELECT name FROM characters').all().map((row:any)=>row.name);
    const parsed=parseCapturedRoll20(input.text,typeof input.author==='string'?input.author:'',names);
    if(!parsed)return {ok:true,ignored:true};
    const id=createHash('sha256').update(input.url+'\n'+input.id).digest('hex');
    // A roll removed with its deleted session must not come back when Roll20 re-renders
    // its chat history (the tombstone holds only the event id hash, no content).
    if(this.db.prepare('SELECT 1 FROM deleted_events WHERE id=?').get(id))return {ok:true,ignored:true};
    // The event row and its journal note commit together: a crash between them would
    // otherwise keep the roll but lose its note for good (a re-render sees `prior`).
    // A journal note that fails to validate still keeps the roll (as before) and reports the error.
    let noteError:unknown=null;
    const result=this.chronicle.atomically(()=>this.storeRoll(id,input.url,parsed,names,observed,now,error=>{noteError=error;}));
    if(noteError)throw noteError;
    return result;
  }
  private storeRoll(id:string,url:string,parsed:NonNullable<ReturnType<typeof parseCapturedRoll20>>,names:string[],observed:number,now:number,noteFailed:(error:unknown)=>void){
    const prior=this.db.prepare('SELECT id FROM events WHERE id=?').get(id);
    // Re-renders refresh the parsed payload but never move `observed` later: the first
    // sighting is when the roll happened, and moving it forward would pull a roll out of
    // an archived session's window.
    this.db.prepare(`INSERT INTO events VALUES (?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,kind=excluded.kind,observed=MIN(events.observed,excluded.observed),received=excluded.received`).run(id,'roll20',url,parsed.action,JSON.stringify(parsed),observed,now);
    // Only publish newly observed, conservatively parsed PUBLIC rolls to the GM journal.
    // Re-rendered chat nodes keep their event id and cannot create duplicate notes.
    const active=this.chronicle.active();
    if(active&&!prior){
      // Prefer the party character over a weapon or feature name read as the speaker.
      const actor=resolveRollActor(parsed.actor||'',parsed.summary,names);
      try{this.chronicle.add(active.id,'public-roll20',actor||'Roll20 public chat',parsed.action+': '+parsed.summary.slice(0,760),{observedAt:observed});}
      catch(error){noteFailed(error);}
    }
    return {ok:true};
  }
  dashboard(){
    // An intentionally lean, read-only GM summary; no inventory/spell text or
    // external-account operations are loaded for this frequently polled view.
    const active=this.chronicle.active();
    const latest=this.chronicle.sessions()[0]||null;
    const recap=latest?this.chronicle.recap(latest.id):null;
    const party=this.db.prepare('SELECT id,name,fields,updated FROM characters ORDER BY name').all().map((row:any)=>{
      const fields=JSON.parse(row.fields);
      const value=(name:string)=>fields[name]?.value??null;
      return {id:row.id,name:row.name,level:value('level'),hpCurrent:value('hpCurrent'),
        hpMaximum:value('hpMaximum'),hpTemporary:value('hpTemporary'),
        armorClass:value('armorClass'),initiative:value('initiative'),updated:row.updated};
    });
    const counts=this.db.prepare(`SELECT
      (SELECT COUNT(*) FROM events WHERE source='roll20' AND ${VISIBLE_EVENT}) AS publicRolls,
      (SELECT COUNT(*) FROM events WHERE source='dndbeyond') AS sheetObservations,
      (SELECT COUNT(*) FROM events WHERE ${VISIBLE_EVENT}) AS totalEvents`).get() as {publicRolls:number;sheetObservations:number;totalEvents:number};
    const latestRolls=this.db.prepare("SELECT id,kind,payload,observed FROM events WHERE source='roll20' AND "+VISIBLE_EVENT+" ORDER BY observed DESC,received DESC,id DESC LIMIT 8").all().flatMap(row=>{
      const activity=roll20Activity(JSON.parse(String(row.payload)),String(row.kind),party.map(character=>character.name));
      return activity?[{id:String(row.id),kind:activity.action,actor:activity.actor,summary:activity.title,
        results:activity.results,damage:activity.damage,observed:Number(row.observed)}]:[];
    });
    const session=active||latest;
    const recentNotes=session?this.chronicle.entries(session.id,8).map(entry=>({
      id:entry.id,source:entry.source,speaker:entry.speaker,
      text:entry.text.slice(0,280),observed:entry.observed
    })):[];
    return {
      party,counts,latestRolls,recentNotes,
      session:session?{...session,entryCount:this.chronicle.entryCount(session.id),
        recordingArmed:!!active&&this.chronicle.recordingArmed(active.id),
        recapStatus:recap&&latest?.id===session.id?(recap.reviewed?'reviewed':'draft'):'none'}:null,
      voice:active?this.voiceBridgeState(active.id):null,
      // Counts indicate observed data, not proof of a working live connection.
      lastRollObserved:latestRolls[0]?.observed??null,
      newestSheetObserved:party.reduce((n:number,c:any)=>Math.max(n,c.updated||0),0)||null
    };
  }
  /** Store the row-level structured reading of a D&D Beyond section next to its text. */
  setStructuredSection(characterId:string,section:string,data:Record<string,unknown>,observedAt=Date.now()){
    if(!/^\d{1,12}$/.test(characterId)||!['ACTIONS','SPELLS','INVENTORY','FEATURES & TRAITS'].includes(section))throw Error('Invalid structured section');
    const row=this.db.prepare('SELECT sections FROM characters WHERE id=?').get(characterId) as {sections:string}|undefined;
    if(!row)return false;
    const sections=JSON.parse(row.sections);
    if(!sections[section])return false;
    sections[section]={...sections[section],structured:data,structuredAt:observedAt};
    this.db.prepare('UPDATE characters SET sections=? WHERE id=?').run(JSON.stringify(sections),characterId);
    return true;
  }
  /** Spell descriptions already read from D&D Beyond's spell panel for this character, keyed by spellKey. */
  spellDescriptions(characterId:string):Record<string,{name:string;school:string;props:[string,string][];text:string;at:number}>{
    if(!/^\d{1,12}$/.test(characterId))return {};
    const row=this.db.prepare('SELECT sections FROM characters WHERE id=?').get(characterId) as {sections:string}|undefined;
    if(!row)return {};
    const found=JSON.parse(row.sections)?.SPELLS?.descriptions;
    return found&&typeof found==='object'&&!Array.isArray(found)?found:{};
  }
  /** Merge freshly read spell descriptions into the character's SPELLS section (kept across sheet refreshes). */
  setSpellDescriptions(characterId:string,entries:{name:string;school:string;props:[string,string][];text:string;at:number}[]){
    if(!/^\d{1,12}$/.test(characterId))throw Error('Invalid character');
    const row=this.db.prepare('SELECT sections FROM characters WHERE id=?').get(characterId) as {sections:string}|undefined;
    if(!row)return false;
    const sections=JSON.parse(row.sections);
    if(!sections.SPELLS)return false;
    const merged:Record<string,unknown>={...(sections.SPELLS.descriptions||{})};
    for(const e of entries){
      const key=spellKey(e?.name);
      if(!key||typeof e.text!=='string'||!e.text)continue;
      merged[key]={name:String(e.name).slice(0,120),school:String(e.school||'').slice(0,80),
        props:(Array.isArray(e.props)?e.props:[]).slice(0,14).map(p=>[String(p[0]).slice(0,40),String(p[1]).slice(0,200)]),
        text:e.text.slice(0,8000),at:Number.isFinite(e.at)?e.at:Date.now()};
    }
    // Bounded: a sheet never needs more than a few hundred distinct spells.
    const keys=Object.keys(merged);
    if(keys.length>300)for(const k of keys.sort((a,b)=>((merged[a] as any).at||0)-((merged[b] as any).at||0)).slice(0,keys.length-300))delete merged[k];
    sections.SPELLS={...sections.SPELLS,descriptions:merged};
    this.db.prepare('UPDATE characters SET sections=? WHERE id=?').run(JSON.stringify(sections),characterId);
    return true;
  }
  /** Small V5 preferences kept in the campaign settings table (whitelisted keys only). */
  v5Setting(key:V5SettingKey):string|null{
    return (this.db.prepare('SELECT value FROM settings WHERE key=?').get(key) as {value:string}|undefined)?.value??null;
  }
  setV5Setting(key:V5SettingKey,value:string){
    if(value.length>20000)throw Error('Setting too large');
    this.db.prepare('INSERT INTO settings(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key,value);
  }
  clearV5Setting(key:V5SettingKey){this.db.prepare('DELETE FROM settings WHERE key=?').run(key);}
  /** Newest captured public Roll20 events for the Tabletop capture log (read-only). */
  recentRolls(limit=60){
    if(!Number.isSafeInteger(limit)||limit<1||limit>200)throw Error('Invalid log size');
    const names=this.db.prepare('SELECT name FROM characters').all().map((row:any)=>String(row.name));
    return this.db.prepare("SELECT id,kind,payload,observed FROM events WHERE source='roll20' AND "+VISIBLE_EVENT+" ORDER BY observed DESC,received DESC,id DESC LIMIT ?").all(limit).flatMap(row=>{
      const activity=roll20Activity(JSON.parse(String(row.payload)),String(row.kind),names);
      return activity?[{id:String(row.id),kind:activity.action,actor:activity.actor,summary:activity.title,
        results:activity.results,damage:activity.damage,observed:Number(row.observed)}]:[];
    });
  }
  state() {
    return {
      characters:this.db.prepare('SELECT * FROM characters ORDER BY name').all().map((row:any)=>({...row,fields:JSON.parse(row.fields),sections:JSON.parse(row.sections)})),
      events:this.db.prepare('SELECT * FROM events WHERE '+VISIBLE_EVENT+' ORDER BY observed DESC,received DESC,id DESC LIMIT 200').all().map((row:any)=>({...row,payload:JSON.parse(row.payload)})),
      library:this.db.prepare('SELECT id,title,type FROM library ORDER BY title').all(),
      totalEvents:(this.db.prepare('SELECT count(*) count FROM events WHERE '+VISIBLE_EVENT).get() as any).count
    };
  }
  workspace(view:'summary'|'party'|'activity',characterId?:string){
    const {partyCount,totalEvents}=this.db.prepare(
      'SELECT (SELECT count(*) FROM characters) AS partyCount, (SELECT count(*) FROM events WHERE '+VISIBLE_EVENT+') AS totalEvents'
    ).get() as {partyCount:number;totalEvents:number};
    const characterColumns=view==='party'?'id,name,updated,fields':'id,name,updated';
    const characters=view==='summary'?[]:this.db.prepare('SELECT '+characterColumns+' FROM characters ORDER BY name').all().map(row=>({
      id:String(row.id),name:String(row.name),updated:Number(row.updated),
      fields:view==='party'?JSON.parse(String(row.fields)):{}
    }));
    const detail=view==='party'&&characterId?this.db.prepare('SELECT fields,sections FROM characters WHERE id=?').get(characterId):undefined;
    const character=detail?{
      id:characterId!,fields:JSON.parse(String(detail.fields)),sections:JSON.parse(String(detail.sections))
    }:null;
    const names=characters.map(character=>character.name);
    const events=view==='activity'?this.db.prepare('SELECT id,source,source_id,kind,observed,payload FROM events WHERE '+VISIBLE_EVENT+' ORDER BY observed DESC,received DESC,id DESC LIMIT 200')
      .all().flatMap(row=>{
        const event={id:String(row.id),source:String(row.source),source_id:String(row.source_id),kind:String(row.kind),
          observed:Number(row.observed),payload:JSON.parse(String(row.payload))};
        const activity=event.source==='roll20'?roll20Activity(event.payload,event.kind,names):null;
        return event.source==='roll20'&&!activity?[]:[{...event,activity}];
      }):[];
    return {partyCount,totalEvents,characters,character,events};
  }
  backup(filename:string) { this.db.exec("VACUUM INTO '"+filename.replaceAll("'","''")+"'"); }
  close() { this.db.close(); }
}
