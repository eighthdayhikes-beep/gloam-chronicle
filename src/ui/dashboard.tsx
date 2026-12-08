import React,{useEffect,useState} from 'react';
import type {DamagePart,RollResult} from '../capture/roll20-results.ts';
import {useHpHits} from './use-flash.ts';

type PartyMember={id:string;name:string;level:unknown;hpCurrent:unknown;hpMaximum:unknown;hpTemporary:unknown;armorClass:unknown;initiative:unknown;updated:number};
type ChronicleItem={id:string;source:string;speaker:string;text:string;observed:number};
type RollItem={id?:string;kind:string;actor:string;summary:string;results:RollResult[];damage:DamagePart[];observed:number};
type Session={id:string;title:string;started:number;ended:number|null;status:'active'|'ended';entryCount:number;recordingArmed:boolean;recapStatus:'none'|'draft'|'reviewed'};
type Voice={online:boolean;connected:boolean;consented:number;participants:number;dropped:number;lastSeen:number|null};
type DashboardData={party:PartyMember[];counts:{publicRolls:number;sheetObservations:number;totalEvents:number};latestRolls:RollItem[];recentNotes:ChronicleItem[];session:Session|null;voice:Voice|null;lastRollObserved:number|null;newestSheetObserved:number|null;managedVoiceState?:'offline'|'idle'|'waiting'|'connecting'|'recording'};

const EMPTY:DashboardData={party:[],counts:{publicRolls:0,sheetObservations:0,totalEvents:0},latestRolls:[],recentNotes:[],session:null,voice:null,lastRollObserved:null,newestSheetObserved:null};

function timeLabel(value:number|null|undefined){
  if(!value)return 'Not yet observed';
  const diff=Math.max(0,Date.now()-value),mins=Math.floor(diff/60000);
  if(mins<1)return 'Just now';
  if(mins<60)return mins+' min ago';
  const hours=Math.floor(mins/60);
  if(hours<24)return hours+' hr ago';
  return new Date(value).toLocaleDateString();
}
function stat(value:unknown){return value===null||value===undefined||value===''?'—':String(value);}
function health(member:PartyMember){
  const current=Number(member.hpCurrent),max=Number(member.hpMaximum);
  if(member.hpCurrent===null||member.hpMaximum===null||!Number.isFinite(current)||!Number.isFinite(max)||max<=0)return null;
  return {current,max,percent:Math.max(0,Math.min(100,100*current/max)),low:current<=max*.25};
}

export default function DashboardPanel({openView}:{openView:(view:string)=>void}){
  const [data,setData]=useState<DashboardData>(EMPTY);
  const [loading,setLoading]=useState(true);
  const [problem,setProblem]=useState('');
  useEffect(()=>{
    let alive=true;
    const refresh=async()=>{
      try{
        const result=await (window.ravenloft as any).dashboard() as DashboardData;
        if(alive){setData(result);setLoading(false);setProblem('');}
      }catch(error){if(alive){setLoading(false);setProblem('GM dashboard data unavailable: '+String(error));}}
    };
    void refresh();const interval=setInterval(refresh,3500);
    return()=>{alive=false;clearInterval(interval);};
  },[]);
  const hits=useHpHits(data.party.map(member=>[member.id,health(member)?.current] as const));
  const session=data.session,voice=data.voice;
  const active=session?.status==='active';
  const armed=!!(active&&session?.recordingArmed);
  const connected=!!(armed&&((voice?.online&&voice?.connected)||data.managedVoiceState==='recording'));
  const connectedText=connected?'Bot reports voice connected':
    data.managedVoiceState==='waiting'?'Waiting for individual Discord consent (optional)':
    data.managedVoiceState==='connecting'?'Connecting to Discord voice':
    data.managedVoiceState==='idle'||voice?.online?'Bard online and idle':'Bard offline / not configured';
  const consentText=armed?'Receiver armed; run /bard-start in Discord to begin':'Speech receiver safely disarmed';
  return <div className="gm-dashboard">
    <div className="dashboard-hero">
      <div>
        <h2>{active?session.title:'Your campaign at a glance'}</h2>
        <p>{active?'An active session is in progress. The Bard captures only when the GM starts an announced session with prior group agreement.':
          session?'Previous session: '+session.title:'Start a session from Bard when your group is ready.'}</p>
        <div className="dashboard-actions">
          <button onClick={()=>openView('Bard')}>{active?'Open live journal':'Open Bard & sessions'}</button>
          <button onClick={()=>openView('Prep')}>Plan next session</button>
          <button onClick={()=>openView('Tabletop')}>Open tabletop</button>
          <button onClick={()=>openView('Campaign')}>Campaign Codex</button>
        </div>
      </div>
      <div className="session-summary" aria-label="Session status">
        <span className={'status-dot '+(active?'status-active':'')}/>
        <strong>{active?'Session active':'No active session'}</strong>
        <span>{session?session.entryCount+' journal entries':'Not started'}</span>
        <span>{session?'Recap: '+session.recapStatus:'Private GM only'}</span>
      </div>
    </div>
    {problem&&<p className="error" role="alert">{problem}</p>}
    {loading&&<p className="eyebrow">Loading local GM observations…</p>}
    <div className="dashboard-metrics" aria-label="Campaign observations">
      <div className="metric"><span>Observed characters</span><strong>{data.party.length}</strong><small>D&D Beyond snapshots</small></div>
      <div className="metric"><span>Public Roll20 rolls</span><strong>{data.counts.publicRolls}</strong><small>Read-only captured events</small></div>
      <div className="metric"><span>Session notes</span><strong>{session?.entryCount??0}</strong><small>Private journal evidence</small></div>
      <div className="metric"><span>Last sheet observation</span><strong className="metric-text">{timeLabel(data.newestSheetObserved)}</strong><small>From D&amp;D Beyond</small></div>
    </div>
    <div className="dashboard-panels">
      <section className="dashboard-panel">
        <div className="panel-heading"><h2>Party readiness</h2><button onClick={()=>openView('Party')}>Full party view</button></div>
        {data.party.length===0?<p>No character sheets yet. Watch your party's sheets on the Connection tab.</p>:
          <div className="roster-grid">{data.party.map(member=>{
            const hp=health(member);
            return <div className="roster-member" key={member.id}>
              <div className="roster-heading"><strong>{member.name}</strong><span>Level {stat(member.level)}</span></div>
              <div className="roster-facts"><span>HP {hp?hp.current+' / '+hp.max:'Unknown'}</span><span>AC {stat(member.armorClass)}</span></div>
              {hp&&<div className="hp-track" role="progressbar" aria-label={member.name+' observed HP'} aria-valuemin={0} aria-valuemax={hp.max} aria-valuenow={Math.max(0,Math.min(hp.max,hp.current))}><div className={'hp-fill'+(hp.low?' hp-low':'')+(hits.has(member.id)?' hp-hit':'')} style={{width:hp.percent+'%'}}/></div>}
              <small>Sheet seen {timeLabel(member.updated)}</small>
            </div>;
          })}</div>}
      </section>
      <section className="dashboard-panel">
        <div className="panel-heading"><h2>Session readiness</h2><button onClick={()=>openView('Bard')}>The Bard</button></div>
        <div className="readiness-line"><span className={'status-dot '+(active?'status-active':'')}/><div><strong>{active?'Journal session active':'Journal session not started'}</strong><small>{active?'Notes can be added in Bard.':'Start a GM session to record notes.'}</small></div></div>
        <div className="readiness-line"><span className={'status-dot '+(armed?'status-caution':'')}/><div><strong>{consentText}</strong><small>Confirm every participant has agreed to recording in advance.</small></div></div>
        <div className="readiness-line"><span className={'status-dot '+(connected?'status-active':'')}/><div><strong>{connectedText}</strong>{voice?.online&&<small>Individual button confirmations (optional): {voice.consented} · Voice participants: {voice.participants} · Dropped segments {voice.dropped}</small>}</div></div>
        <div className="readiness-line"><span className={'status-dot '+(data.lastRollObserved?'status-caution':'')}/><div><strong>Roll20 rolls</strong><small>{data.lastRollObserved?'Last observation '+timeLabel(data.lastRollObserved):'No public rolls observed yet.'}</small></div></div>
        <button className="dashboard-wide-action" onClick={()=>openView('Connection')}>Character sheet sync</button>
      </section>
      <section className="dashboard-panel">
        <div className="panel-heading"><h2>Latest journal evidence</h2><button onClick={()=>openView('Bard')}>Open journal</button></div>
        {data.recentNotes.length===0?<p>No notes in the current or most recent session.</p>:
          <div className="dashboard-feed">{data.recentNotes.slice(0,6).map(note=><article key={note.id}>
            <div><strong>{note.speaker}</strong><span>{timeLabel(note.observed)} · {note.source}</span></div>
            <p>{note.text}</p>
          </article>)}</div>}
      </section>
      <section className="dashboard-panel">
        <div className="panel-heading"><h2>Observed tabletop activity</h2><button onClick={()=>openView('Activity')}>All activity</button></div>
        {data.latestRolls.length===0?<p>No public Roll20 rolls have been captured yet.</p>:
          <div className="dashboard-feed">{data.latestRolls.slice(0,6).map((roll,i)=><article key={roll.id??roll.observed+'-'+i}>
            <div><strong>{roll.actor}</strong><span>{timeLabel(roll.observed)}</span></div><p>{roll.summary}</p>
            <p className="dashboard-roll-results">{roll.results.map(result=><span key={result.kind}>{result.label} <b>{result.values.join(' / ')}</b></span>)}
              {!roll.results.some(result=>['damage','critical','combined'].includes(result.kind))&&roll.damage.map((part,index)=><span key={index}><b>{part.amount}</b> {part.type||'damage'}{part.critical?' critical':''}</span>)}</p>
          </article>)}</div>}
      </section>
    </div>
    <p className="dashboard-footer">All information above comes from locally observed evidence. This panel never commands Roll20, makes GM decisions, or activates Discord voice recording.</p>
  </div>;
}
