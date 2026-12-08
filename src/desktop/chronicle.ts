import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {suggestEventKinds,nearbyPublicRolls,type EventKind} from './chronicler-intelligence.ts';
import {auditNarration,parseSpoilerTerms,type NarrationAudit} from './narration-audit.ts';
import {planRecapEvidence,parseRecapSelection,type RecapPlan} from './recap-safety.ts';
import {buildNameRules,correctNames,resolveRollActor,type NameRule} from './transcript-cleanup.ts';

export type BardSource='gm-note'|'transcript'|'public-roll20';
export interface BardSession { id:string; title:string; started:number; ended:number|null; status:'active'|'ended'; archived:number; archived_at:number|null; }
export interface BardEntry { id:string; session_id:string; source:BardSource; speaker:string; text:string; observed:number; created:number; hasAudio:boolean; original?:string|null; }
export interface BardRecap { session_id:string; draft:string; model:string; created:number; reviewed:number; }
export interface BardPlayerRecap {
 session_id:string;draft:string;model:string;duration:number;
 evidence_ids:string;safe_notes:string;created:number;reviewed:number;knowledge?:string;
}
export type EventReviewStatus='pending'|'confirmed'|'dismissed';
export interface BardEventCandidate {
  id:string;session_id:string;entry_id:string;kind:EventKind;status:EventReviewStatus;
  observed:number;created:number;updated:number;speaker:string;source:BardSource;text:string;
  possibleRoll?:{entryId:string;gapMs:number};
}
const entrySelect='SELECT bard_entries.*, EXISTS(SELECT 1 FROM bard_audio_clips WHERE entry_id=bard_entries.id) AS hasAudio, (SELECT text FROM bard_entry_originals WHERE entry_id=bard_entries.id) AS original FROM bard_entries';
function journalEntry(row:unknown):BardEntry{
  const entry=row as Omit<BardEntry,'hasAudio'>&{hasAudio:number};
  return {...entry,hasAudio:entry.hasAudio===1,original:entry.original??null};
}
function clean(value:unknown,max:number) {
  if(typeof value!=='string')throw Error('Text is required');
  const result=value.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').trim();
  if(!result||result.length>max)throw Error('Invalid text length');
  return result;
}
export class Chronicle {
  private db:DatabaseSync;
  /** Extra trusted spellings (the GM's campaign name dictionary). Set by the app. */
  extraNames:()=>string[]=()=>[];
  /** Indexed campaign NPCs, creatures and places (the codex). Set by the app. */
  campaignNames:()=>string[]=()=>[];
  constructor(db:DatabaseSync) {
    this.db=db;
    db.exec(`CREATE TABLE IF NOT EXISTS bard_sessions(id TEXT PRIMARY KEY,title TEXT NOT NULL,started INTEGER NOT NULL,ended INTEGER,status TEXT NOT NULL CHECK(status IN ('active','ended')));
      CREATE TABLE IF NOT EXISTS bard_entries(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES bard_sessions(id),source TEXT NOT NULL,speaker TEXT NOT NULL,text TEXT NOT NULL,observed INTEGER NOT NULL,created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS bard_entries_session_time ON bard_entries(session_id,observed);
      CREATE TABLE IF NOT EXISTS bard_recaps(session_id TEXT PRIMARY KEY REFERENCES bard_sessions(id),draft TEXT NOT NULL,model TEXT NOT NULL,created INTEGER NOT NULL,reviewed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS bard_recording(session_id TEXT PRIMARY KEY REFERENCES bard_sessions(id),armed INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL,save_audio INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS bard_audio_clips(entry_id TEXT PRIMARY KEY REFERENCES bard_entries(id) ON DELETE CASCADE,wav BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS bard_event_candidates(
        id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES bard_sessions(id),
        entry_id TEXT NOT NULL REFERENCES bard_entries(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,status TEXT NOT NULL CHECK(status IN ('pending','confirmed','dismissed')),
        created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(entry_id,kind));
      CREATE INDEX IF NOT EXISTS bard_event_candidates_session ON bard_event_candidates(session_id,status,created);
      CREATE TABLE IF NOT EXISTS bard_player_recaps(
        session_id TEXT PRIMARY KEY REFERENCES bard_sessions(id),draft TEXT NOT NULL,
        model TEXT NOT NULL,duration INTEGER NOT NULL CHECK(duration IN (90,180,300)),
        evidence_ids TEXT NOT NULL,safe_notes TEXT NOT NULL,
        created INTEGER NOT NULL,reviewed INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS bard_entry_originals(entry_id TEXT PRIMARY KEY REFERENCES bard_entries(id) ON DELETE CASCADE,text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS deleted_events(id TEXT PRIMARY KEY,deleted INTEGER NOT NULL); `);
    const columns=db.prepare('PRAGMA table_info(bard_sessions)').all().map((row:any)=>row.name);
    if(!columns.includes('archived'))db.exec('ALTER TABLE bard_sessions ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
    if(!columns.includes('archived_at'))db.exec('ALTER TABLE bard_sessions ADD COLUMN archived_at INTEGER DEFAULT NULL');
    if(!db.prepare('PRAGMA table_info(bard_player_recaps)').all().some(column=>column.name==='knowledge')){
      db.exec("ALTER TABLE bard_player_recaps ADD COLUMN knowledge TEXT NOT NULL DEFAULT ''");
    }
    if(!db.prepare('PRAGMA table_info(bard_recording)').all().some(column=>column.name==='save_audio')){
      db.exec('ALTER TABLE bard_recording ADD COLUMN save_audio INTEGER NOT NULL DEFAULT 0');
    }
    // A reopened app must never inherit a prior process's consent acknowledgment.
    // Reset the receiving gate on EVERY startup, including crash/recovery.
    db.prepare('UPDATE bard_recording SET armed=0,save_audio=0,updated=? WHERE armed<>0 OR save_audio<>0').run(Date.now());
  }
  /** Run `work` as one transaction, or as a savepoint when the caller already holds one. */
  atomically<T>(work:()=>T):T{
    if(this.db.isTransaction){
      this.db.exec('SAVEPOINT chronicle_atomic');
      try{const result=work();this.db.exec('RELEASE chronicle_atomic');return result;}
      catch(error){
        // SQLite may already have rolled the whole transaction back (disk full, I/O
        // error); then ROLLBACK TO throws. Never let that mask the original error.
        try{this.db.exec('ROLLBACK TO chronicle_atomic');this.db.exec('RELEASE chronicle_atomic');}catch{}
        throw error;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=work();this.db.exec('COMMIT');return result;}
    catch(error){
      if(this.db.isTransaction){try{this.db.exec('ROLLBACK');}catch{}}
      throw error;
    }
  }
  sessions():BardSession[]{return this.db.prepare('SELECT * FROM bard_sessions WHERE archived=0 ORDER BY started DESC LIMIT 250').all() as unknown as BardSession[];}
  archivedSessions():BardSession[]{return this.db.prepare('SELECT * FROM bard_sessions WHERE archived=1 ORDER BY archived_at DESC LIMIT 250').all() as unknown as BardSession[];}
  private allowed(sessionId:string):BardSession {
    const session=this.db.prepare('SELECT * FROM bard_sessions WHERE id=? AND archived=0').get(sessionId) as BardSession|undefined;
    if(!session)throw Error('Session unavailable or archived; restore it to access its knowledge');
    return session;
  }
  active():BardSession|null{return (this.db.prepare("SELECT * FROM bard_sessions WHERE status='active' AND archived=0 ORDER BY started DESC LIMIT 1").get() as BardSession|undefined)||null;}
  start(title:string):BardSession{
    if(this.active())throw Error('End the existing session first');
    const row:BardSession={id:randomUUID(),title:clean(title,160),started:Date.now(),ended:null,status:'active',archived:0,archived_at:null};
    this.db.prepare('INSERT INTO bard_sessions(id,title,started,ended,status) VALUES (?,?,?,?,?)').run(row.id,row.title,row.started,null,'active');
    return row;
  }
  archiveSession(sessionId:string):BardSession{
    const session=this.allowed(sessionId);
    if(session.status!=='ended'||this.recordingArmed(sessionId))throw Error('End and disarm the session before archiving');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('UPDATE bard_sessions SET archived=1,archived_at=? WHERE id=? AND status=\'ended\' AND archived=0')
        .run(Date.now(),sessionId);
      this.db.prepare('UPDATE bard_recording SET armed=0,save_audio=0,updated=? WHERE session_id=?')
        .run(Date.now(),sessionId);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return this.archivedSessions().find(item=>item.id===sessionId)!;
  }
  restoreSession(sessionId:string):BardSession{
    const session=this.db.prepare('SELECT * FROM bard_sessions WHERE id=? AND archived=1').get(sessionId) as BardSession|undefined;
    if(!session)throw Error('Archived session not found');
    if(session.status!=='ended')throw Error('Cannot restore active archived session');
    this.db.prepare('UPDATE bard_sessions SET archived=0,archived_at=NULL WHERE id=?').run(sessionId);
    return this.allowed(sessionId);
  }
  deleteSession(sessionId:string,confirmedTitle:string):boolean{
    const session=this.db.prepare('SELECT * FROM bard_sessions WHERE id=?').get(sessionId) as BardSession|undefined;
    if(!session)throw Error('Session not found');
    if(session.status!=='ended'||this.recordingArmed(sessionId))throw Error('Cannot delete a live or armed session');
    if(typeof confirmedTitle!=='string'||confirmedTitle!==session.title)throw Error('Type the exact session title to confirm permanent deletion');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('DELETE FROM bard_audio_clips WHERE entry_id IN (SELECT id FROM bard_entries WHERE session_id=?)').run(sessionId);
      this.db.prepare('DELETE FROM bard_event_candidates WHERE session_id=?').run(sessionId);
      this.db.prepare('DELETE FROM bard_entry_originals WHERE entry_id IN (SELECT id FROM bard_entries WHERE session_id=?)').run(sessionId);
      this.db.prepare('DELETE FROM bard_entries WHERE session_id=?').run(sessionId);
      this.db.prepare('DELETE FROM bard_recaps WHERE session_id=?').run(sessionId);
      this.db.prepare('DELETE FROM bard_player_recaps WHERE session_id=?').run(sessionId);
      this.db.prepare('DELETE FROM bard_recording WHERE session_id=?').run(sessionId);
      // Campaign-wide Roll20 events carry no session id; the ones observed during this
      // session are its knowledge and must not resurface in Activity/dashboard after a
      // delete. Keep any that also fall inside another session's window. D&D Beyond
      // sheet observations are character state and are never removed here. A still-active
      // session's window is open-ended, so its rolls are always kept.
      // Tombstone the removed ids (hashes only) so a Roll20 chat re-render cannot re-insert them.
      if(this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='events'").get()){
        const doomed=`FROM events WHERE source='roll20' AND observed>=? AND observed<=?
          AND NOT EXISTS (SELECT 1 FROM bard_sessions s WHERE s.id<>? AND events.observed>=s.started
            AND (s.ended IS NULL OR events.observed<=s.ended))`;
        const window=[session.started,session.ended??session.started,sessionId] as const;
        this.db.prepare('INSERT OR IGNORE INTO deleted_events(id,deleted) SELECT id,? '+doomed).run(Date.now(),...window);
        this.db.prepare('DELETE '+doomed).run(...window);
      }
      const result=this.db.prepare('DELETE FROM bard_sessions WHERE id=?').run(sessionId);
      if(result.changes!==1)throw Error('Session deletion was incomplete');
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    // Reclaim WAL pages; secure_delete=ON is set by CaptureStore. Backups/exports
    // are independent copies and are deliberately not silently altered.
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return true;
  }
  entries(sessionId:string,limit?:number):BardEntry[]{
    this.allowed(sessionId);
    if(limit!==undefined){
      if(!Number.isSafeInteger(limit)||limit<1||limit>1000)throw Error('Invalid journal page size');
      return this.db.prepare(entrySelect+' WHERE session_id=? ORDER BY observed DESC,created DESC,id DESC LIMIT ?').all(sessionId,limit).map(journalEntry);
    }
    // Recaps and private exports require the COMPLETE evidence set. Never silently
    // truncate a lengthy campaign session to the UI's last few entries.
    return this.db.prepare(entrySelect+' WHERE session_id=? ORDER BY observed,id').all(sessionId).map(journalEntry);
  }
  eventCandidates(sessionId:string,limit=120):BardEventCandidate[]{
    this.allowed(sessionId);
    if(!Number.isSafeInteger(limit)||limit<1||limit>250)throw Error('Invalid event review limit');
    const rows=this.db.prepare(`SELECT c.*,e.observed,e.speaker,e.source,e.text
      FROM bard_event_candidates c JOIN bard_entries e ON e.id=c.entry_id
      WHERE c.session_id=? ORDER BY e.observed DESC,c.created DESC LIMIT ?`
    ).all(sessionId,limit) as unknown as BardEventCandidate[];
    const links=nearbyPublicRolls(rows);
    return rows.map(item=>({...item,possibleRoll:links.get(item.id)}));
  }
  reviewEventCandidate(sessionId:string,candidateId:string,status:EventReviewStatus):BardEventCandidate{
    this.allowed(sessionId);
    if(!['confirmed','dismissed','pending'].includes(status))throw Error('Invalid review status');
    const session=this.db.prepare('SELECT 1 FROM bard_sessions WHERE id=?').get(sessionId);
    if(!session)throw Error('Unknown session');
    const record=this.db.prepare('SELECT 1 FROM bard_event_candidates WHERE id=? AND session_id=?').get(candidateId,sessionId);
    if(!record)throw Error('Event candidate not found in the session');
    this.db.prepare('UPDATE bard_event_candidates SET status=?,updated=? WHERE id=? AND session_id=?')
      .run(status,Date.now(),candidateId,sessionId);
    // A GM review changes which evidence interpretations are allowed in the next draft.
    this.db.prepare('DELETE FROM bard_recaps WHERE session_id=?').run(sessionId);
    return this.db.prepare(`SELECT c.*,e.observed,e.speaker,e.source,e.text
      FROM bard_event_candidates c JOIN bard_entries e ON e.id=c.entry_id
      WHERE c.session_id=? AND c.id=?`).get(sessionId,candidateId) as unknown as BardEventCandidate;
  }
  /** Review every PENDING suggestion at once, optionally of one kind (a long session can leave over a hundred). */
  reviewPendingEvents(sessionId:string,status:EventReviewStatus,kind:string|null=null):{changed:number}{
    this.allowed(sessionId);
    if(status!=='confirmed'&&status!=='dismissed')throw Error('Invalid review status');
    if(kind!==null&&!/^[a-z-]{2,40}$/.test(kind))throw Error('Invalid event kind');
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=kind===null
        ?this.db.prepare("UPDATE bard_event_candidates SET status=?,updated=? WHERE session_id=? AND status='pending'").run(status,Date.now(),sessionId)
        :this.db.prepare("UPDATE bard_event_candidates SET status=?,updated=? WHERE session_id=? AND status='pending' AND kind=?").run(status,Date.now(),sessionId,kind);
      if(result.changes)this.db.prepare('DELETE FROM bard_recaps WHERE session_id=?').run(sessionId);
      this.db.exec('COMMIT');
      return {changed:Number(result.changes)};
    }catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  /** Pending suggestions per kind, for the bulk review buttons. */
  pendingEventCounts(sessionId:string):Record<string,number>{
    this.allowed(sessionId);
    const rows=this.db.prepare("SELECT kind,COUNT(*) AS n FROM bard_event_candidates WHERE session_id=? AND status='pending' GROUP BY kind").all(sessionId) as {kind:string;n:number}[];
    return Object.fromEntries(rows.map(row=>[row.kind,row.n]));
  }
  searchEntries(sessionId:string,query:string,limit=80,offset=0):BardEntry[]{
    this.allowed(sessionId);
    if(typeof query!=='string'||query.trim().length>120||
      !Number.isSafeInteger(limit)||limit<1||limit>250||
      !Number.isSafeInteger(offset)||offset<0||offset>1000000)throw Error('Invalid journal search');
    const needle=query.trim();
    if(!needle)return this.db.prepare(entrySelect+
      ' WHERE session_id=? ORDER BY observed DESC,created DESC,id DESC LIMIT ? OFFSET ?')
      .all(sessionId,limit,offset).map(journalEntry);
    const escaped=needle.replace(/[\\%_]/g,m=>'\\'+m);
    return this.db.prepare(entrySelect+
      " WHERE session_id=? AND (text LIKE ? ESCAPE '\\' OR speaker LIKE ? ESCAPE '\\') ORDER BY observed DESC,created DESC,id DESC LIMIT ? OFFSET ?")
      .all(sessionId,'%'+escaped+'%','%'+escaped+'%',limit,offset).map(journalEntry);
  }
  /** Bounded, read-only evidence browsing. Never includes archived session data.
   * Peek one extra row to enable pagination without a full scan or transcript leak.
   */
  evidencePage(sessionId:string,query:string,offset=0){
    const rows=this.searchEntries(sessionId,query,61,offset);
    return {entries:rows.slice(0,60),nextOffset:rows.length>60?offset+60:null};
  }
  private indexEventCandidates(entry:BardEntry) {
    const insert=this.db.prepare(`INSERT OR IGNORE INTO bard_event_candidates
      (id,session_id,entry_id,kind,status,created,updated) VALUES (?,?,?,?,?,?,?)`);
    for(const kind of suggestEventKinds(entry)){
      insert.run(randomUUID(),entry.session_id,entry.id,kind,'pending',Date.now(),Date.now());
    }
  }
  readClip(sessionId:string,entryId:string):Uint8Array|null{
    this.allowed(sessionId);
    const row=this.db.prepare('SELECT wav FROM bard_audio_clips JOIN bard_entries ON id=entry_id WHERE session_id=? AND id=?').get(sessionId,entryId) as {wav:Uint8Array}|undefined;
    return row?.wav??null;
  }
  entryCount(sessionId:string):number{
    this.allowed(sessionId);
    return (this.db.prepare('SELECT COUNT(*) AS count FROM bard_entries WHERE session_id=?').get(sessionId) as {count:number}).count;
  }
  /** Party character names from synced sheets plus the GM's dictionary. */
  trustedNames():string[]{
    let extra:string[]=[];
    try{extra=this.extraNames().filter(name=>typeof name==='string');}catch{}
    return [...new Set([...this.characterNames(),...extra])];
  }
  private characterNames():string[]{
    try{return (this.db.prepare('SELECT name FROM characters').all() as {name:string}[]).map(row=>row.name);}catch{return [];}
  }
  private nameRules():NameRule[]{return buildNameRules(this.trustedNames());}
  /**
   * GM-requested cleanup of an existing session: fix misheard names in speech and
   * re-pick Roll20 speakers. Originals are kept; recaps built on old text are cleared.
   */
  repairSessionNames(sessionId:string,dryRun=false):{textFixed:number;speakersFixed:number;examples:string[]}{
    this.allowed(sessionId);
    const names=this.trustedNames(),rules=buildNameRules(names),characters=this.characterNames();
    const rows=this.db.prepare(entrySelect+' WHERE session_id=? ORDER BY observed,id').all(sessionId).map(journalEntry);
    let textFixed=0,speakersFixed=0;const examples:string[]=[];
    const work=()=>{
      for(const entry of rows){
        if(entry.source==='transcript'){
          const fixed=correctNames(entry.text,rules,names);
          if(!fixed.changed)continue;
          textFixed++;if(examples.length<12)examples.push(fixed.applied.join(', '));
          if(dryRun)continue;
          this.db.prepare('INSERT OR IGNORE INTO bard_entry_originals(entry_id,text) VALUES (?,?)').run(entry.id,entry.text);
          this.db.prepare('UPDATE bard_entries SET text=? WHERE id=?').run(fixed.text,entry.id);
        }else if(entry.source==='public-roll20'){
          const actor=resolveRollActor(entry.speaker==='Roll20 public chat'?'':entry.speaker,entry.text,characters);
          if(!actor||actor===entry.speaker)continue;
          speakersFixed++;if(examples.length<12)examples.push(entry.speaker+' → '+actor+' (Roll20 speaker)');
          if(!dryRun)this.db.prepare('UPDATE bard_entries SET speaker=? WHERE id=?').run(clean(actor,100),entry.id);
        }
      }
    };
    if(dryRun)work();
    else{
      this.db.exec('BEGIN IMMEDIATE');
      try{
        work();
        if(textFixed||speakersFixed){
          this.db.prepare('DELETE FROM bard_recaps WHERE session_id=?').run(sessionId);
          this.db.prepare('DELETE FROM bard_player_recaps WHERE session_id=?').run(sessionId);
        }
        this.db.exec('COMMIT');
      }catch(error){this.db.exec('ROLLBACK');throw error;}
    }
    return {textFixed,speakersFixed,examples};
  }
  /** When the newest entry from one source arrived (used to warn: rolls arriving, voice silent). */
  lastObserved(sessionId:string,source:BardSource):number|null{
    this.allowed(sessionId);
    const row=this.db.prepare('SELECT MAX(observed) AS at FROM bard_entries WHERE session_id=? AND source=?').get(sessionId,source) as {at:number|null};
    return row?.at??null;
  }
  recordingArmed(sessionId:string):boolean{
    const row=this.db.prepare('SELECT armed FROM bard_recording WHERE session_id=?').get(sessionId) as {armed:number}|undefined;
    return row?.armed===1;
  }
  recordingWithAudio(sessionId:string):boolean{
    return !!this.db.prepare('SELECT 1 FROM bard_recording WHERE session_id=? AND armed=1 AND save_audio=1').get(sessionId);
  }
  setRecordingArmed(sessionId:string,armed:boolean,consentConfirmed:boolean,saveAudio=false){
    if(!this.active()||this.active()?.id!==sessionId)throw Error('No active session');
    if(armed&&!consentConfirmed)throw Error('All participants must consent before enabling capture');
    this.db.prepare('INSERT INTO bard_recording(session_id,armed,updated,save_audio) VALUES (?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET armed=excluded.armed,updated=excluded.updated,save_audio=excluded.save_audio').run(sessionId,armed?1:0,Date.now(),armed&&saveAudio?1:0);
    return this.recordingArmed(sessionId);
  }
  add(sessionId:string,source:BardSource,speaker:string,text:string,opts:{observedAt?:number;consentAcknowledged?:boolean;wav?:Uint8Array}={}):BardEntry{
    const session=this.db.prepare('SELECT * FROM bard_sessions WHERE id=? AND archived=0').get(sessionId) as BardSession|undefined;
    if(!session||session.status!=='active')throw Error('No active session');
    if(!['gm-note','transcript','public-roll20'].includes(source))throw Error('Unsupported source');
    if(source==='transcript'&&(!opts.consentAcknowledged||!this.recordingArmed(sessionId)))throw Error('Speech transcription requires consent and GM recording activation');
    if(!!opts.wav!==(source==='transcript'&&this.recordingWithAudio(sessionId)))throw Error('Voice clip does not match the active capture mode');
    const now=Date.now();
    const observed=Number.isSafeInteger(opts.observedAt)&&Math.abs((opts.observedAt as number)-now)<86400000?opts.observedAt as number:now;
    const heard=clean(text,8000);
    // Speech only: fix misheard campaign names; the words as heard are kept alongside.
    const fixed=source==='transcript'?correctNames(heard,this.nameRules(),this.trustedNames()):{text:heard,changed:false};
    const entry:BardEntry={id:randomUUID(),session_id:sessionId,source,speaker:clean(speaker,100),text:fixed.text,observed,created:now,hasAudio:!!opts.wav,original:fixed.changed?heard:null};
    const insert=()=>{
      this.db.prepare('INSERT INTO bard_entries VALUES (?,?,?,?,?,?,?)')
        .run(entry.id,entry.session_id,entry.source,entry.speaker,entry.text,entry.observed,entry.created);
      if(fixed.changed)this.db.prepare('INSERT INTO bard_entry_originals(entry_id,text) VALUES (?,?)').run(entry.id,heard);
      this.indexEventCandidates(entry);
    };
    // One atomic write: a crash (or kill) mid-add must never leave an entry without its
    // as-heard original, event suggestions or voice clip. Nested inside a caller's
    // transaction (a live Roll20 roll) it joins that transaction through a savepoint.
    this.atomically(()=>{
      insert();
      if(opts.wav)this.db.prepare('INSERT INTO bard_audio_clips(entry_id,wav) VALUES (?,?)').run(entry.id,opts.wav);
    });
    return entry;
  }
  editEntry(sessionId:string,entryId:string,updatedText:string):BardEntry{
    this.allowed(sessionId);
    const content=clean(updatedText,8000);
    const result=this.db.prepare('UPDATE bard_entries SET text=? WHERE id=? AND session_id=?').run(content,entryId,sessionId);
    if(!result.changes)throw Error('Journal entry not found');
    // Rebuild suggestions from corrected text; previously reviewed labels cannot silently survive.
    this.db.prepare('DELETE FROM bard_event_candidates WHERE entry_id=?').run(entryId);
    const replacement=journalEntry(this.db.prepare(entrySelect+' WHERE id=?').get(entryId));
    this.indexEventCandidates(replacement);
    // Any older generated recap may reference outdated evidence.
    this.db.prepare('DELETE FROM bard_recaps WHERE session_id=?').run(sessionId);
    this.db.prepare('DELETE FROM bard_player_recaps WHERE session_id=?').run(sessionId);
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return journalEntry(this.db.prepare(entrySelect+' WHERE id=?').get(entryId));
  }
  deleteEntry(sessionId:string,entryId:string){
    this.allowed(sessionId);
    this.db.prepare('DELETE FROM bard_event_candidates WHERE entry_id=? AND session_id=?').run(entryId,sessionId);
    this.db.prepare('DELETE FROM bard_entry_originals WHERE entry_id=? AND entry_id IN (SELECT id FROM bard_entries WHERE session_id=?)').run(entryId,sessionId);
    const result=this.db.prepare('DELETE FROM bard_entries WHERE id=? AND session_id=?').run(entryId,sessionId);
    if(!result.changes)throw Error('Journal entry not found');
    this.db.prepare('DELETE FROM bard_recaps WHERE session_id=?').run(sessionId);
    this.db.prepare('DELETE FROM bard_player_recaps WHERE session_id=?').run(sessionId);
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return true;
  }
  end(sessionId:string):BardSession{
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const result=this.db.prepare("UPDATE bard_sessions SET status='ended',ended=? WHERE id=? AND status='active'").run(Date.now(),sessionId);
      if(!result.changes)throw Error('No matching active session');
      this.db.prepare('UPDATE bard_recording SET armed=0,save_audio=0,updated=? WHERE session_id=?').run(Date.now(),sessionId);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return this.sessions().find(x=>x.id===sessionId)!;
  }
  recap(sessionId:string):BardRecap|null{this.allowed(sessionId);return (this.db.prepare('SELECT * FROM bard_recaps WHERE session_id=?').get(sessionId) as BardRecap|undefined)||null;}
  saveRecap(sessionId:string,draft:string,model:string):BardRecap {
    this.allowed(sessionId);
    if(!this.db.prepare('SELECT id FROM bard_sessions WHERE id=?').get(sessionId))throw Error('Session not found');
    this.db.prepare('INSERT INTO bard_recaps VALUES (?,?,?,?,0) ON CONFLICT(session_id) DO UPDATE SET draft=excluded.draft,model=excluded.model,created=excluded.created,reviewed=0').run(sessionId,clean(draft,200000),clean(model,100),Date.now());
    return this.recap(sessionId)!;
  }
  markReviewed(sessionId:string,edited:string):BardRecap {
    this.allowed(sessionId);
    const prev=this.recap(sessionId);if(!prev)throw Error('Generate a draft first');
    this.db.prepare('UPDATE bard_recaps SET draft=?,reviewed=? WHERE session_id=?').run(clean(edited,200000),Date.now(),sessionId);
    return this.recap(sessionId)!;
  }
  playerRecap(sessionId:string):BardPlayerRecap|null{
    this.allowed(sessionId);
    return (this.db.prepare('SELECT * FROM bard_player_recaps WHERE session_id=?').get(sessionId) as BardPlayerRecap|undefined)||null;
  }
  playerSafeEvidence(sessionId:string,ids:string[]):BardEntry[]{
    const session=this.allowed(sessionId);
    if(session.status!=='ended')throw Error('End the session before preparing a player recap');
    if(!Array.isArray(ids)||ids.length>100||ids.some(id=>typeof id!=='string'||!/^[-a-f0-9]{36}$/i.test(id)))throw Error('Invalid approved evidence selection');
    const selected=[...new Set(ids)];
    if(!selected.length)return [];
    const rows=this.db.prepare(entrySelect+' WHERE session_id=?').all(sessionId).map(journalEntry);
    const map=new Map(rows.map(entry=>[entry.id,entry]));
    const evidence=selected.map(id=>map.get(id));
    if(evidence.some(item=>!item))throw Error('A selected evidence entry no longer exists in this session');
    return (evidence as BardEntry[]).sort((a,b)=>a.observed-b.observed);
  }
  savePlayerRecap(sessionId:string,draft:string,model:string,duration:number,evidenceIds:string[],safeNotes:string):BardPlayerRecap{
    const evidence=this.playerSafeEvidence(sessionId,evidenceIds);
    if(![90,180,300].includes(duration))throw Error('Invalid reading length');
    if(typeof safeNotes!=='string'||safeNotes.length>5000)throw Error('Invalid approved player facts');
    const notes=safeNotes.trim();
    if(!evidence.length&&!notes)throw Error('Select safe evidence or enter player-known facts first');
    const text=clean(draft,20000);
    this.db.prepare(`INSERT INTO bard_player_recaps(session_id,draft,model,duration,evidence_ids,safe_notes,created,reviewed)
      VALUES (?,?,?,?,?,?,?,0)
      ON CONFLICT(session_id) DO UPDATE SET draft=excluded.draft,model=excluded.model,
      duration=excluded.duration,evidence_ids=excluded.evidence_ids,
      safe_notes=excluded.safe_notes,created=excluded.created,reviewed=0,knowledge=''`)
      .run(sessionId,text,clean(model,100),duration,JSON.stringify(evidence.map(item=>item.id)),notes,Date.now());
    return this.playerRecap(sessionId)!;
  }
  /** Campaign-wide GM secret terms that must never appear in player narration. Never sent to Jan. */
  spoilerTerms():string[]{
    const row=this.db.prepare("SELECT value FROM settings WHERE key='v5-spoiler-terms'").get() as {value:string}|undefined;
    try{return row?parseSpoilerTerms((JSON.parse(row.value) as string[]).join('\n')):[];}catch{return [];}
  }
  setSpoilerTerms(raw:unknown):string[]{
    if(typeof raw!=='string'||raw.length>12000)throw Error('Invalid spoiler list');
    const terms=parseSpoilerTerms(raw);
    this.db.prepare("INSERT INTO settings(key,value) VALUES ('v5-spoiler-terms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify(terms));
    return terms;
  }
  /** The exact GM-approved knowledge a player recap may draw from. */
  playerRecapSources(sessionId:string):string[]{
    const session=this.allowed(sessionId);
    const saved=this.playerRecap(sessionId);
    if(!saved)return [session.title];
    const selection=parseRecapSelection(saved.evidence_ids);
    let evidence:BardEntry[]=[];
    try{
      evidence=Array.isArray(selection)?(selection.length?this.playerSafeEvidence(sessionId,selection):[])
        :this.wholeSessionEvidence(sessionId,selection.approvedHeld);
    }catch{evidence=[];}
    return [session.title,saved.safe_notes,...evidence.flatMap(e=>[e.speaker,e.text])];
  }
  /** Whole-session plan: what is used automatically and what is held for GM approval. */
  recapPlan(sessionId:string):RecapPlan{
    const session=this.allowed(sessionId);
    if(session.status!=='ended')throw Error('End the session before preparing a player recap');
    return planRecapEvidence(this.entries(sessionId),this.spoilerTerms());
  }
  /** Everything the party witnessed plus only those held items the GM explicitly allowed. */
  wholeSessionEvidence(sessionId:string,approvedHeld:unknown):BardEntry[]{
    if(!Array.isArray(approvedHeld)||approvedHeld.length>2000||approvedHeld.some(id=>typeof id!=='string'||!/^[-a-f0-9]{36}$/i.test(id)))
      throw Error('Invalid approved items');
    const plan=this.recapPlan(sessionId);
    const allowed=new Set(approvedHeld as string[]);
    const heldIds=new Set(plan.held.map(item=>item.entry.id));
    for(const id of allowed)if(!heldIds.has(id))throw Error('An approved item is no longer held for this session; refresh and review again');
    return [...plan.included,...plan.held.filter(item=>allowed.has(item.entry.id)).map(item=>item.entry)]
      .sort((a,b)=>a.observed-b.observed);
  }
  saveSessionPlayerRecap(sessionId:string,draft:string,model:string,duration:number,approvedHeld:string[],safeNotes:string,knowledge:string):BardPlayerRecap{
    const evidence=this.wholeSessionEvidence(sessionId,approvedHeld);
    if(![90,180,300].includes(duration))throw Error('Invalid reading length');
    if(typeof safeNotes!=='string'||safeNotes.length>5000)throw Error('Invalid approved player facts');
    if(!evidence.length&&!safeNotes.trim())throw Error('This session has nothing the party witnessed yet');
    this.db.prepare(`INSERT INTO bard_player_recaps(session_id,draft,model,duration,evidence_ids,safe_notes,created,reviewed,knowledge)
      VALUES (?,?,?,?,?,?,?,0,?)
      ON CONFLICT(session_id) DO UPDATE SET draft=excluded.draft,model=excluded.model,duration=excluded.duration,
      evidence_ids=excluded.evidence_ids,safe_notes=excluded.safe_notes,created=excluded.created,reviewed=0,knowledge=excluded.knowledge`)
      .run(sessionId,clean(draft,20000),clean(model,100),duration,JSON.stringify({mode:'session',approvedHeld}),safeNotes.trim(),Date.now(),String(knowledge).slice(0,60000));
    return this.playerRecap(sessionId)!;
  }
  /** Replace the draft with a GM-requested revision; it must be approved again. */
  saveRevisedPlayerRecap(sessionId:string,draft:string,model:string):BardPlayerRecap{
    if(!this.playerRecap(sessionId))throw Error('Generate the player-facing script first');
    this.db.prepare('UPDATE bard_player_recaps SET draft=?,model=?,created=?,reviewed=0 WHERE session_id=?')
      .run(clean(draft,20000),clean(model,100),Date.now(),sessionId);
    return this.playerRecap(sessionId)!;
  }
  auditPlayerDraft(sessionId:string,draft:string):NarrationAudit{
    // Refuse archived sessions before reading any of their rows.
    this.allowed(sessionId);
    let campaign:string[]=[];
    try{campaign=this.campaignNames();}catch{}
    // Spell, weapon and feature names the session's public Roll20 lines used ("Guiding Bolt", "Wind Wall").
    const rolls=(this.db.prepare("SELECT text FROM bard_entries WHERE session_id=? AND source='public-roll20' LIMIT 2000").all(sessionId) as {text:string}[]).map(row=>row.text);
    campaign=[...campaign,...rolls];
    return auditNarration(draft,this.playerRecapSources(sessionId),this.spoilerTerms(),[...this.trustedNames(),...campaign]);
  }
  approvePlayerRecap(sessionId:string,edited:string,acknowledgeWarnings=false):BardPlayerRecap{
    const prev=this.playerRecap(sessionId);
    if(!prev)throw Error('Generate the player-facing script first');
    const text=clean(edited,20000);
    const audit=this.auditPlayerDraft(sessionId,text);
    if(audit.spoilerHits.length)throw Error('Narration contains GM spoiler terms: '+audit.spoilerHits.join(', ')+'. Remove them before approval.');
    if(audit.needsAcknowledgement&&acknowledgeWarnings!==true)
      throw Error('Review the flagged names/wording ('+[...audit.unsupportedNames,...audit.offCampaignNames,...audit.tableTalk,...audit.formattingIssues].slice(0,8).join(', ')+') and confirm they are player-safe before approval.');
    this.db.prepare('UPDATE bard_player_recaps SET draft=?,reviewed=? WHERE session_id=?').run(text,Date.now(),sessionId);
    return this.playerRecap(sessionId)!;
  }
}
