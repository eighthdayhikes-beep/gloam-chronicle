import React,{useCallback,useEffect,useState} from 'react';
import BardBotSetup from './bardbot-setup.tsx';
import PlayerRecapPanel from './player-recap.tsx';

interface Session {id:string;title:string;started:number;ended:number|null;status:'active'|'ended';archived?:number;archived_at?:number|null}
interface Entry {id:string;source:string;speaker:string;text:string;observed:number;hasAudio:boolean;original?:string|null}
interface NameRepair {textFixed:number;speakersFixed:number;examples:string[]}
interface Recap {draft:string;model:string;reviewed:number;created:number}
interface EventCandidate {
  id:string;entry_id:string;kind:string;status:'pending'|'confirmed'|'dismissed';
  observed:number;source:string;speaker:string;text:string;
  possibleRoll?:{entryId:string;gapMs:number};
}
const eventLabels:Record<string,string>={
  combat:'Possible combat',decision:'Possible decision',discovery:'Possible discovery',
  'npc-interaction':'Possible NPC interaction','open-thread':'Possible open thread',
  'public-roll':'Public Roll20 action'
};
interface Bridge {online:boolean;connected:boolean;participants:number;consented:number;dropped:number;lastSeen:number|null}
interface VoiceStop {at:number;issue:string;message:string}
interface ManagedVoice {state:'offline'|'idle'|'waiting'|'connecting'|'recording';participants:number;consented:number;consentChannelConfigured:boolean;lastStop?:VoiceStop|null;speechNote?:string}
interface State {sessions:Session[];archivedSessions:Session[];active:Session|null;selected:Session|null;entries:Entry[];eventCandidates:EventCandidate[];totalEntries:number;recap:Recap|null;playerRecap:any|null;v5Preview?:boolean;receiverAvailable?:boolean;recordingArmed:boolean;recordingWithAudio:boolean;voiceBridge:Bridge|null;managedVoice?:ManagedVoice;lastRollObserved?:number|null;pendingEventCounts?:Record<string,number>}
const bard=()=>window.ravenloft as any;
const EMPTY:State={sessions:[],archivedSessions:[],active:null,selected:null,entries:[],eventCandidates:[],totalEntries:0,recap:null,playerRecap:null,recordingArmed:false,recordingWithAudio:false,voiceBridge:null};

function ClipPlayer({sessionId,entry}:{sessionId:string;entry:Entry}){
  const [url,setUrl]=useState('');
  const [error,setError]=useState(false);
  const stopOnClose=useCallback((player:HTMLAudioElement|null)=>player?()=>player.pause():undefined,[]);
  useEffect(()=>{
    let canceled=false,objectUrl='';
    void (async()=>{
      try{
        const bytes:Uint8Array|null=await bard().bardReadClip(sessionId,entry.id);
        if(canceled)return;
        if(!bytes?.length){setError(true);return;}
        objectUrl=URL.createObjectURL(new Blob([new Uint8Array(bytes).buffer],{type:'audio/wav'}));
        setUrl(objectUrl);
      }catch{if(!canceled)setError(true);}
    })();
    return()=>{canceled=true;if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[sessionId,entry.id]);
  if(error)return <p role="status">Original audio clip unavailable.</p>;
  if(!url)return <p role="status">Loading original audio…</p>;
  return <audio ref={stopOnClose} className="bard-clip" aria-label={`Original audio from ${entry.speaker}`} src={url} controls autoPlay onError={()=>setError(true)}/>;
}

export default function BardPanel(){
  const [data,setData]=useState<State>(EMPTY);
  const [selected,setSelected]=useState('');
  const [sessionDeleteTarget,setSessionDeleteTarget]=useState<Session|null>(null);
  const [deleteTitle,setDeleteTitle]=useState('');
  const [title,setTitle]=useState("Tonight's Session");
  const [note,setNote]=useState('');
  const [searchText,setSearchText]=useState('');
  const [searchResults,setSearchResults]=useState<Entry[]>([]);
  const [searchActive,setSearchActive]=useState(false);
  const [showReviewedEvents,setShowReviewedEvents]=useState(false);
  const [speakerId,setSpeakerId]=useState('');
  const [characterName,setCharacterName]=useState('');
  const [speakerMappings,setSpeakerMappings]=useState<Record<string,string>>({});
  const [speakerBusy,setSpeakerBusy]=useState(false);
  useEffect(()=>{
    let mounted=true;
    void bard().bardSpeakers().then((map:Record<string,string>)=>{if(mounted)setSpeakerMappings(map);})
      .catch(()=>{});
    return()=>{mounted=false;};
  },[]);
  async function changeSpeaker(operation:'map'|'remove',id:string,name=''){
    if(speakerBusy)return;
    setSpeakerBusy(true);setNotice('');
    try{
      const mappings:Record<string,string>=operation==='map'
        ?await bard().bardSpeakerMap(id,name):await bard().bardSpeakerRemove(id);
      setSpeakerMappings(mappings);
      if(operation==='map'){setSpeakerId('');setCharacterName('');}
    }catch(error){setNotice('Cannot update speaker: '+String(error));}
    finally{setSpeakerBusy(false);}
  }
  const [newName,setNewName]=useState('');
  const [asrNames,setAsrNames]=useState<string[]>([]);
  const [nameBusy,setNameBusy]=useState(false);
  useEffect(()=>{
    let mounted=true;
    void bard().bardAsrNames().then((names:string[])=>{if(mounted)setAsrNames(names);})
      .catch(()=>{});
    return()=>{mounted=false;};
  },[]);
  async function changeAsrName(operation:'add'|'remove',name:string){
    if(nameBusy)return;
    setNameBusy(true);setNotice('');
    try{
      const names:string[]=operation==='add'?await bard().bardAsrAddName(name):await bard().bardAsrRemoveName(name);
      setAsrNames(names);
      if(operation==='add')setNewName('');
    }catch(error){setNotice('Cannot update campaign name: '+String(error));}
    finally{setNameBusy(false);}
  }
  const [consent,setConsent]=useState(false);
  const [saveAudio,setSaveAudio]=useState(false);
  useEffect(()=>setConsent(false),[data.active?.id]);
  useEffect(()=>{if(!data.recordingArmed)setSaveAudio(false);},[data.active?.id,data.recordingArmed]);
  const [draft,setDraft]=useState('');
  // Load an existing private recap on reopen, without resetting edits every poll.
  useEffect(()=>{setDraft(data.recap?.draft||'');},[data.selected?.id,data.recap?.created,data.recap?.reviewed]);
  const [editing,setEditing]=useState<{id:string;text:string}|null>(null);
  const [deleteTarget,setDeleteTarget]=useState<string|null>(null);
  const [playingEntry,setPlayingEntry]=useState<string|null>(null);
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [repairPreview,setRepairPreview]=useState<NameRepair|null>(null);
  const [backups,setBackups]=useState<{count:number;bytes:number}|null>(null);
  useEffect(()=>{let live=true;void Promise.resolve(bard().v5BackupStatus?.()).then(status=>{if(live&&status)setBackups(status);}).catch(()=>{});return()=>{live=false;};},[]);
  const refresh=useCallback(async(id?:string)=>{
    const state=await bard().bardState(id||selected||undefined) as State;
    setData(state);
    setSelected(state.selected?.id||'');
    return state;
  },[selected]);
  useEffect(()=>{
    let open=true;
    const tick=async()=>{try{if(open)await refresh();}catch(error){if(open)setNotice('Journal refresh unavailable. '+String(error));}};
    void tick();
    const timer=setInterval(tick,2500);
    return()=>{open=false;clearInterval(timer);};
  },[refresh]);
  async function act(operation:()=>Promise<unknown>,id?:string){
    if(busy)return;
    setBusy(true);setNotice('');
    try{
      await operation();
      const result=await refresh(id);
      if(searchActive&&searchText.trim()&&result.selected?.id){
        setSearchResults(await bard().bardSearch(result.selected.id,searchText.trim()) as Entry[]);
      }else if(searchActive&&!result.selected){
        // e.g. the only session was just archived: never keep showing its search hits.
        setSearchResults([]);setSearchActive(false);
      }
      if(result.recap)setDraft(result.recap.draft);
      else setDraft('');
      setConsent(false);
    }catch(error){setNotice(error instanceof Error?error.message:String(error));}
    finally{setBusy(false);}
  }
  const active=data.active,session=data.selected,bridge=data.voiceBridge;
  const displayEntries=searchActive?searchResults:data.entries;
  const eventCandidates=(data.eventCandidates||[]).filter(item=>showReviewedEvents||item.status==='pending');
  async function runSearch(){
    if(!session)return;
    setNotice('');
    try{
      if(!searchText.trim()){setSearchResults([]);setSearchActive(false);return;}
      const results=await bard().bardSearch(session.id,searchText.trim()) as Entry[];
      setSearchResults(results);setSearchActive(true);
    }catch(error){setNotice('Search unavailable: '+String(error));}
  }
  const managed=data.managedVoice;
  const voice=managed?.state==='waiting'?'Waiting for consent':
    managed?.state==='connecting'?'Starting the speech model and connecting to voice':
    data.recordingArmed&&(managed?.state==='recording'||bridge?.connected)?'Bot reports voice connected':
    managed?.state==='idle'||bridge?.online?'Bard online and idle':'Bard offline';
  // Rolls are arriving from the table but no speech is being captured.
  const rollsWithoutVoice=!!active&&managed?.state!=='recording'&&!!data.lastRollObserved&&Date.now()-data.lastRollObserved<5*60_000;
  const stopped=active?managed?.lastStop:null;
  return <div className="bard-workspace" data-recording={managed?.state==='recording'?'1':undefined}>
    <section className="detail v5-preview-notice" aria-label="How Bard records">
      <span className="v5-eyebrow">THE BARD · DISCORD VOICE CHRONICLER</span>
      <p>The Bard records only after you start a session, everyone has agreed, and you arm capture. Transcripts stay on this PC.</p>
    </section>
    <details className="detail v5-session-library" aria-label="Session library and archive">
      <summary className="v5-section-heading"><div><span className="v5-eyebrow">THE CHRONICLER'S COLLECTION</span><h2>Session Library</h2></div><span className="v5-chapter-mark" aria-hidden="true">✦</span></summary>
      {backups&&<p className="v5-capture-note" role="status">Automatic backups: {backups.count} copies, {(backups.bytes/1073741824).toFixed(2)} GB. Gloam Chronicle keeps the newest 5 plus the last copy from each game night.</p>}
      <p>Archiving removes a session from the Chronicler's available knowledge, search, recaps and audio lookup until you restore it. Permanent deletion removes the selected session's live records, including saved audio, but cannot erase separate backups or exports.</p>
      {session?.status==='ended'&&<div className="buttons">
        <button disabled={busy} onClick={()=>act(()=>bard().bardSessionArchive(session.id))}>Archive “{session.title}”</button>
        <button className="v5-danger-outline" disabled={busy} onClick={()=>{setSessionDeleteTarget(session);setDeleteTitle('');}}>Delete session…</button>
      </div>}
      <details>
        <summary>Archived sessions ({data.archivedSessions.length})</summary>
        {!data.archivedSessions.length&&<p>No archived sessions. Restore actions appear here when you archive one.</p>}
        {data.archivedSessions.map(archived=><div className="v5-archive-row" key={archived.id}>
          <span><b>{archived.title}</b><small>Archived {archived.archived_at?new Date(archived.archived_at).toLocaleDateString():''}</small></span>
          <div className="buttons">
            <button disabled={busy} onClick={()=>act(()=>bard().bardSessionRestore(archived.id),archived.id)}>Restore</button>
            <button className="v5-danger-outline" disabled={busy} onClick={()=>{setSessionDeleteTarget(archived);setDeleteTitle('');}}>Delete…</button>
          </div>
        </div>)}
      </details>
      {sessionDeleteTarget&&<div className="v5-delete-gate" role="group" aria-label="Confirm permanent deletion">
        <p><strong>Delete “{sessionDeleteTarget.title}” permanently?</strong> The session's live transcripts, recaps, audio clips and candidate events, and the public Roll20 rolls captured during it, will be deleted. Separate backups and exports remain. This cannot be undone from the active database.</p>
        <label>Type the exact session title
          <input value={deleteTitle} maxLength={160} onChange={e=>setDeleteTitle(e.target.value)} aria-label="Exact title to confirm deletion"/>
        </label>
        <div className="buttons">
          <button disabled={busy||deleteTitle!==sessionDeleteTarget.title} className="v5-danger-button" onClick={()=>void act(async()=>{
            await bard().bardSessionDelete(sessionDeleteTarget.id,deleteTitle);
            setSessionDeleteTarget(null);setDeleteTitle('');
          })}>Permanently delete</button>
          <button onClick={()=>{setSessionDeleteTarget(null);setDeleteTitle('');}}>Cancel</button>
        </div>
      </div>}
    </details>
    <section className="detail bard-journal" aria-label="Session journal">
      <h2>Session journal</h2>
      <div className="buttons">
        <label>Search complete session
          <input aria-label="Search all journal entries" value={searchText} maxLength={120}
            onChange={event=>setSearchText(event.target.value)}
            onKeyDown={event=>{if(event.key==='Enter')void runSearch();}}
            placeholder="Find dialogue, names, or speakers…"/>
        </label>
        <button disabled={!session} onClick={()=>void runSearch()}>Search</button>
        {searchActive&&<button onClick={()=>{setSearchActive(false);setSearchText('');setSearchResults([]);}}>Clear search</button>}
      </div>
      {searchActive&&<p role="status">{searchResults.length} matching entries (up to 100). The original journal is unchanged.</p>}
      <label>Session history
        <select value={session?.id||''} onChange={e=>{setPlayingEntry(null);setSelected(e.target.value);setEditing(null);setSearchActive(false);setSearchResults([]);setSearchText('');void refresh(e.target.value).then(s=>setDraft(s.recap?.draft||'')).catch(error=>setNotice(String(error)));}}>
          {data.sessions.length?data.sessions.map(s=><option key={s.id} value={s.id}>{s.title} · {s.status}</option>):<option value="">No sessions yet</option>}
        </select>
      </label>
      {session&&<p><strong>{session.status==='active'?'LIVE SESSION':'ENDED SESSION'}</strong> · {data.totalEntries} journal entries</p>}
      {!displayEntries.length&&<p>{searchActive?'No matching entries.':'No entries yet. GM notes and announced voice transcripts will appear here.'}</p>}
      {!searchActive&&data.totalEntries>250&&<p className="eyebrow">Showing the latest 250 of {data.totalEntries} journal entries. All evidence remains available through search, recap generation and private export.</p>}
      {session&&displayEntries.length>0&&<div className="bard-entries" key={session.id} tabIndex={0} role="region" aria-label="Journal entries, newest first">
        {displayEntries.map(e=><article className="event" key={e.id}>
          <div><b>{e.speaker}</b><span>{new Date(e.observed).toLocaleTimeString()} · {e.source}</span></div>
          {editing?.id===e.id?<><textarea value={editing.text} maxLength={8000} onChange={event=>setEditing({id:e.id,text:event.target.value})}/>
            <div className="buttons"><button disabled={busy||!editing.text.trim()} onClick={()=>act(async()=>{await bard().bardEditEntry(session.id,e.id,editing.text);setEditing(null);},session.id)}>Save correction</button>
            <button onClick={()=>setEditing(null)}>Cancel</button></div></>:<p>{e.text}</p>}
          {e.original&&editing?.id!==e.id&&<small className="v5-heard-as">Heard as: “{e.original}”</small>}
          <div className="buttons"><button disabled={busy} onClick={()=>{setEditing({id:e.id,text:e.text});setDeleteTarget(null);}}>Correct transcript</button>
            {e.hasAudio&&<button onClick={()=>setPlayingEntry(playingEntry===e.id?null:e.id)}>{playingEntry===e.id?'Close clip':'Play clip'}</button>}
            {deleteTarget===e.id?<><button disabled={busy} onClick={()=>act(async()=>{await bard().bardDeleteEntry(session.id,e.id);if(playingEntry===e.id)setPlayingEntry(null);setDeleteTarget(null);},session.id)}>Confirm delete</button><button onClick={()=>setDeleteTarget(null)}>Cancel</button></>:<button disabled={busy} onClick={()=>setDeleteTarget(e.id)}>Delete entry</button>}
          </div>
          {e.hasAudio&&playingEntry===e.id&&<ClipPlayer key={session.id} sessionId={session.id} entry={e}/>}
        </article>)}
      </div>}
      {session&&data.totalEntries>0&&<div className="v5-name-repair" role="group" aria-label="Fix name spellings">
        {!repairPreview?<button disabled={busy} onClick={()=>void act(async()=>{setRepairPreview(await bard().bardRepairNames(session.id,true) as NameRepair);},session.id)}>Check name spellings in this session</button>
        :repairPreview.textFixed+repairPreview.speakersFixed===0?<p role="status">Name spellings already match your party and campaign names. <button onClick={()=>setRepairPreview(null)}>OK</button></p>
        :<><p role="status"><strong>{repairPreview.textFixed} spoken lines</strong> and <strong>{repairPreview.speakersFixed} Roll20 speakers</strong> can be corrected, for example: {repairPreview.examples.slice(0,6).join(' · ')}. The words as heard are kept under each line. Existing recaps for this session will be cleared so they can be rewritten.</p>
          <div className="buttons"><button disabled={busy} onClick={()=>void act(async()=>{const done=await bard().bardRepairNames(session.id,false) as NameRepair;setRepairPreview(null);setNotice('Corrected '+done.textFixed+' spoken lines and '+done.speakersFixed+' Roll20 speakers.');},session.id)}>Apply corrections</button>
          <button onClick={()=>setRepairPreview(null)}>Cancel</button></div></>}
      </div>}
      {!!data.entries.length&&<p className="eyebrow">Correcting a transcript keeps its original clip. Deleting an entry removes its clip from the journal. Campaign backups include saved clips.</p>}
    </section>
    <div className="bard-controls">
      <section className="detail">
        <h2>The Bard · The Invisible Bard</h2>
        <p>Your private campaign chronicler. Records speech during GM-started, announced sessions and saves GM notes, then uses local Jan AI to draft an evidence-grounded recap. The Bard never acts as the DM, plays characters, or changes Roll20.</p>
        <div className="buttons">
          <label>Session title<input aria-label="Session title" value={title} maxLength={160} onChange={e=>setTitle(e.target.value)}/></label>
          <button disabled={busy||!!active||!title.trim()} onClick={()=>act(async()=>{const s=await bard().bardStart(title);setSelected(s.id);},undefined)}>Start session</button>
        </div>
        {active&&<p>Current session: <strong>{active.title}</strong></p>}
        {active&&<><label>Quick GM note<textarea aria-label="Quick GM note" value={note} rows={3} maxLength={8000} onChange={e=>setNote(e.target.value)} placeholder="Record a verified event or an uncertainty…"/></label>
          <div className="buttons">
            <button disabled={busy||!note.trim()} onClick={()=>act(async()=>{await bard().bardNote(active.id,note);setNote('');},active.id)}>Save note</button>
            <button disabled={busy} onClick={()=>act(()=>bard().bardEnd(active.id),active.id)}>End session and stop capture</button>
            <button disabled={busy} onClick={()=>act(async()=>{
              await bard().bardEnd(active.id);
              setNotice('Session ended. Writing the private GM recap with local Jan…');
              try{await bard().bardGenerate(active.id);}catch(error){throw Error('Session ended, but the private recap could not be written: '+(error instanceof Error?error.message:String(error)));}
            },active.id)}>End session and write private recap</button>
          </div>
        </>}
      </section>
      <section className="detail" role="region" aria-label="Voice capture status">
        <h2>The Bard voice capture</h2>
        <p role="status"><strong>{voice}</strong> · {data.recordingArmed?'GM receiver armed':'GM receiver disarmed'}{data.recordingWithAudio?' · Saving audio clips':''}</p>
        {managed?.speechNote&&<p className="notice">{managed.speechNote}</p>}
        {stopped&&managed?.state!=='recording'&&<p role="alert" className="error v5-capture-stopped"><strong>Voice capture stopped at {new Date(stopped.at).toLocaleTimeString([],{hour:'numeric',minute:'2-digit'})}.</strong> {stopped.message}</p>}
        {rollsWithoutVoice&&<p role="alert" className="error">Roll20 rolls are arriving, but voice is not being captured.{data.recordingArmed?' Run /bard-start in Discord.':' Arm the receiver, then run /bard-start in Discord.'}</p>}
        {(managed?.state==='waiting'||managed?.state==='connecting')&&<p role="status">{managed.consented} of {managed.participants} participants consented in Discord.</p>}
        {data.receiverAvailable===false&&<p role="alert" className="error">The Bard's receiver is not running. Restart Gloam Chronicle.</p>}
        {bridge?.online&&<p>Discord participants: {bridge.participants} · Individual Discord button confirmations (optional): {bridge.consented} · Dropped speech segments: {bridge.dropped}</p>}
        <p>Arm the receiver, then run /bard-start in a server text channel. The Bard announces recording before joining; individual Discord button clicks are not required when everyone has agreed in advance. A participant can use /bard-withdraw, and roster changes stop capture.</p>
        <label className="consent-line">
          <input type="checkbox" checked={consent} disabled={!active||data.recordingArmed||data.receiverAvailable===false} onChange={e=>setConsent(e.target.checked)}/>
          I confirm the current group has already agreed to {saveAudio?'local transcription and saved audio clips':'local transcription'}. The Bard will announce capture when I run /bard-start.
        </label>
        <label className="consent-line">
          <input type="checkbox" checked={data.recordingArmed?data.recordingWithAudio:saveAudio} disabled={busy||!active||data.recordingArmed||data.receiverAvailable===false} onChange={e=>{setSaveAudio(e.target.checked);setConsent(false);}}/>
          Save audio clips with transcripts. Confirm the group has agreed to saving clips in advance.
        </label>
        <div className="buttons">
          <button disabled={busy||!active||data.recordingArmed||!consent||data.receiverAvailable===false} onClick={()=>act(()=>bard().bardArm(active!.id,true,consent,saveAudio))}>Arm transcript receiver</button>
          <button disabled={busy||!active||!data.recordingArmed||managed?.state!=='idle'||!managed.consentChannelConfigured||data.receiverAvailable===false} onClick={()=>act(()=>bard().bardBotJoin())}>Request individual Discord consent (optional)</button>
          <button disabled={busy||!active||!data.recordingArmed} onClick={()=>act(()=>bard().bardArm(active!.id,false,false))}>Stop capture</button>
        </div>
        {active&&data.recordingArmed&&!data.recordingWithAudio&&<button disabled={busy} onClick={async()=>{try{await bard().bardCopyVoiceSetup(active.id);setNotice('Bridge session values copied to clipboard. Paste only into your local voice/.env file.');}catch(error){setNotice(String(error));}}}>Copy local Bard bridge settings</button>}
      </section>
      <section className="detail" aria-label="Campaign pronunciation and spelling">
        <h2>Campaign name dictionary</h2>
        <p>Add exact spellings of homebrew creatures, locations, and player characters. Only names confirmed by you enter the custom list. {managed?.speechNote?'The local speech model reads these hints for the next captured utterance.':'Qwen reads these local hints for the next captured utterance.'}</p>
        <div className="buttons">
          <label>Verified name
            <input aria-label="New campaign vocabulary name" maxLength={80} value={newName}
              onChange={event=>setNewName(event.target.value)} placeholder="e.g. Orrin the Lanternwright"/>
          </label>
          <button disabled={nameBusy||!newName.trim()} onClick={()=>void changeAsrName('add',newName)}>Add spelling</button>
        </div>
        <p>{asrNames.length} custom spellings saved locally. Core sourcebook names are also available automatically.</p>
        {asrNames.slice(0,25).map(name=><div className="buttons" key={name}>
          <span>{name}</span><button disabled={nameBusy} onClick={()=>void changeAsrName('remove',name)} aria-label={'Remove '+name}>Remove</button>
        </div>)}
        {asrNames.length>25&&<p>{asrNames.length-25} additional names are saved in the local dictionary.</p>}
      </section>
      <section className="detail bard-event-review" aria-label="Potential campaign events">
      <h2>Chronicler's event desk</h2>
      <p>These are provisional highlights from recorded evidence, not verified facts. Confirm or dismiss each suggestion as GM; the original transcript remains available.</p>
      <label className="consent-line">
        <input type="checkbox" checked={showReviewedEvents} onChange={event=>setShowReviewedEvents(event.target.checked)}/>
        Show confirmed and dismissed suggestions
      </label>
      {session&&Object.keys(data.pendingEventCounts||{}).length>0&&<div className="v5-bulk-review" role="group" aria-label="Review suggestions in bulk">
        {Object.entries(data.pendingEventCounts||{}).map(([kind,count])=><div className="buttons" key={kind}>
          <span>{count} pending {eventLabels[kind]||kind}</span>
          <button disabled={busy} onClick={()=>act(()=>bard().bardEventsBulk(session.id,'confirmed',kind),session.id)}>Confirm all</button>
          <button disabled={busy} onClick={()=>act(()=>bard().bardEventsBulk(session.id,'dismissed',kind),session.id)}>Dismiss all</button>
        </div>)}
      </div>}
      {!eventCandidates.length&&<p>No {showReviewedEvents?'recorded':'pending'} suggestions in the recent event index.</p>}
      <div className="chronicler-events" role="region" aria-label="GM event suggestions" tabIndex={0}>
      {eventCandidates.map(candidate=><article className="event" key={candidate.id}>
        <div><b>{eventLabels[candidate.kind]||'Potential event'}</b>
          <span>{candidate.speaker} · {new Date(candidate.observed).toLocaleTimeString()} · {candidate.status}</span></div>
        <p>{candidate.text.length>240?candidate.text.slice(0,240)+'…':candidate.text}</p>
        <small>Evidence [E-{candidate.entry_id.replace(/-/g,'').slice(0,12).toUpperCase()}] · {candidate.source}</small>
        {candidate.possibleRoll&&<p className="eyebrow">Potentially related public Roll20 observation [E-{candidate.possibleRoll.entryId.replace(/-/g,'').slice(0,12).toUpperCase()}] ({Math.round(candidate.possibleRoll.gapMs/1000)}s apart). Timing alone does not establish a match or outcome.</p>}
        <div className="buttons">
          {candidate.status!=='confirmed'&&<button disabled={busy||!session} onClick={()=>act(()=>bard().bardEventReview(session!.id,candidate.id,'confirmed'),session!.id)}>Confirm</button>}
          {candidate.status!=='dismissed'&&<button disabled={busy||!session} onClick={()=>act(()=>bard().bardEventReview(session!.id,candidate.id,'dismissed'),session!.id)}>Dismiss</button>}
          {candidate.status!=='pending'&&<button disabled={busy||!session} onClick={()=>act(()=>bard().bardEventReview(session!.id,candidate.id,'pending'),session!.id)}>Reset review</button>}
        </div>
      </article>)}
      </div>
      </section>
      <section className="detail" aria-label="Discord players and character mapping">
        <details>
          <summary>Player identities · optional</summary>
          <p>Discord voice provides the speaker's actual account identity. Optionally map their Discord user ID to a character name; the journal will display both the Discord name and the character label, without assuming every sentence is in-character. Only GM-approved mappings are saved locally.</p>
          <div className="buttons">
            <label>Discord user ID
              <input aria-label="Discord user ID for speaker mapping" value={speakerId} maxLength={22}
                onChange={event=>setSpeakerId(event.target.value)} placeholder="Copy User ID in Discord"/>
            </label>
            <label>Character name
              <input aria-label="Character name for speaker mapping" value={characterName} maxLength={64}
                onChange={event=>setCharacterName(event.target.value)} placeholder="e.g. Elric"/>
            </label>
            <button disabled={speakerBusy||!speakerId.trim()||!characterName.trim()} onClick={()=>void changeSpeaker('map',speakerId,characterName)}>Save mapping</button>
          </div>
          {Object.entries(speakerMappings).map(([id,name])=><div className="buttons" key={id}>
            <span>{id} · {name}</span>
            <button disabled={speakerBusy} onClick={()=>void changeSpeaker('remove',id)} aria-label={'Remove speaker '+id}>Remove</button>
          </div>)}
        </details>
      </section>
      <BardBotSetup/>
    </div>
    {session?.status==='ended'&&<section className="detail bard-recap"><h2>Private session recap</h2>
      <p>Generate a private draft from recorded evidence. Review every claim before saving or sharing anything.</p>
      <button disabled={busy||!data.totalEntries} onClick={()=>act(()=>bard().bardGenerate(session.id),session.id)}>{busy?'Processing…':'Generate private recap with Jan'}</button>
      {data.recap&&<><p>Local model: {data.recap.model} · {data.recap.reviewed?'Reviewed':'Unreviewed draft'}</p>
        <label>Private GM review<textarea rows={18} value={draft} onChange={e=>setDraft(e.target.value)}/></label>
        <div className="buttons"><button disabled={busy||!draft.trim()} onClick={()=>act(()=>bard().bardReview(session.id,draft),session.id)}>Save reviewed recap</button>
          <button disabled={busy} onClick={async()=>{try{const saved=await bard().bardExport(session.id);setNotice(saved?'Private GM Markdown exported.':'Export cancelled.');}catch(error){setNotice(String(error));}}}>Export GM Markdown</button></div>
      </>}
    </section>}
    {session?.status==='ended'&&<PlayerRecapPanel key={session.id} session={session} entries={displayEntries} saved={data.playerRecap} onChanged={()=>refresh(session.id)}/>}
    {notice&&<p role="status" className="notice bard-notice">{notice}</p>}
  </div>;
}
