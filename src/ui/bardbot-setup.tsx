import React,{useEffect,useRef,useState} from 'react';
interface BardBotStatus {application:string;applicationId:string;configured:boolean;guildId?:string;gmUserId?:string;consentChannelId?:string;botRunning:boolean;stopping?:boolean;retrying?:boolean;state?:string;startupAvailable?:boolean;startupEnabled?:boolean;lastError:string;secretNote?:string;secretProblem?:string;speechNote?:string}
const disconnected:BardBotStatus={application:'Bard',applicationId:'',configured:false,botRunning:false,lastError:''};
const api=()=>window.ravenloft as any;
export default function BardBotSetup(){
  const [status,setStatus]=useState<BardBotStatus>(disconnected);
  const [guild,setGuild]=useState('');
  const [gm,setGm]=useState('');
  const [channel,setChannel]=useState('');
  const [appId,setAppId]=useState('');
  const [token,setToken]=useState('');
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const hydrated=useRef(false);
  const refresh=async()=>{try{setStatus(await api().bardBotState());}catch{setNotice('Bard configuration status unavailable.');}};
  useEffect(()=>{
    let alive=true;
    const tick=async()=>{try{const r=await api().bardBotState();if(alive){setStatus(r);if(!hydrated.current){hydrated.current=true;setGuild(r.guildId||'');setGm(r.gmUserId||'');setChannel(r.consentChannelId||'');setAppId(r.applicationId||'');}}}catch{}};
    void tick();
    const timer=setInterval(tick,3000);
    return()=>{alive=false;clearInterval(timer);};
  },[]);
  async function action(fn:()=>Promise<unknown>){
    setBusy(true);setNotice('');
    try{await fn();await refresh();}
    catch(e){setNotice(e instanceof Error?e.message:String(e));}
    finally{setBusy(false);}
  }
  return <section className="detail" aria-label="The Bard bot setup">
    <h2>Discord voice bot settings</h2>
    <p>Application ID: <strong>{status.applicationId||'not set'}</strong> · {status.configured?'Encrypted token configured':'Configuration incomplete'}</p>
    <p role="status"><strong>{status.stopping?'Stopping Bard…':status.retrying?'Waiting to reconnect to Discord…':status.botRunning?(status.state==='offline'?'Connecting to Discord…':'Bard online'):'Bot process stopped'}</strong></p>
    {status.lastError&&<p role="alert" className="error">{status.lastError}</p>}
    {/* Where the token is kept comes from main (platform-security.ts): the Windows sentence is unchanged; on Linux it names the desktop keyring. */}
    <p>{status.secretNote||'Connect your own Discord bot (the Bard). The token is encrypted on this PC with your Windows account and never leaves it.'}</p>
    {status.secretProblem&&<p role="alert" className="error">{status.secretProblem}</p>}
    {/* Linux/macOS only (voice-runtime.ts speechEngineNote): Whisper is the only speech engine there. Empty on Windows. */}
    {status.speechNote&&<p className="notice">{status.speechNote}</p>}
    <div className="field-grid">
      <label>Discord application ID<input value={appId} inputMode="numeric" maxLength={22} onChange={e=>setAppId(e.target.value)} placeholder="From the Developer Portal → General Information"/></label>
      <label>Discord server ID<input value={guild} inputMode="numeric" maxLength={22} onChange={e=>setGuild(e.target.value)} placeholder="Guild ID from Discord Developer Mode"/></label>
      <label>GM Discord user ID<input value={gm} inputMode="numeric" maxLength={22} onChange={e=>setGm(e.target.value)} placeholder="Your Discord user ID"/></label>
      <label>Discord consent text channel ID<input value={channel} inputMode="numeric" maxLength={22} onChange={e=>setChannel(e.target.value)} placeholder="Where the Bard posts consent buttons"/></label>
    </div>
    <label>Bot token<input type="password" autoComplete="off" value={token} onChange={e=>setToken(e.target.value)} placeholder={status.configured?'Leave blank to retain encrypted token':'Paste bot token from Developer Portal locally'}/></label>
    <div className="buttons">
      <button disabled={busy||status.botRunning||status.retrying||!/^\d{15,22}$/.test(guild)||!/^\d{15,22}$/.test(gm)||(!!channel&&!/^\d{15,22}$/.test(channel))||!/^\d{15,22}$/.test(appId)||(!token&&!status.configured)} onClick={()=>action(async()=>{try{await api().bardBotSave(guild,gm,token,channel,appId);}finally{setToken('');}})}>Save local Discord settings</button>
      <button disabled={busy||!status.configured||status.botRunning||status.retrying} onClick={()=>action(()=>api().bardBotStart())}>Start the Bard bot (idle)</button>
      <button disabled={busy||(!status.botRunning&&!status.retrying)||status.stopping} onClick={()=>action(()=>api().bardBotStop())}>Stop the Bard bot</button>
      <button onClick={()=>api().bardBotOpenPortal()}>Open Discord Developer Portal</button>
    </div>
    {status.startupAvailable&&<label className="consent-line">
      <input type="checkbox" checked={!!status.startupEnabled} disabled={busy||(!status.configured&&!status.startupEnabled)} onChange={e=>{const enabled=e.target.checked;void action(()=>api().bardBotStartup(enabled));}}/>
      Start Bard idle when I sign in to Windows
    </label>}
    {notice&&<p role="status" className="notice">{notice}</p>}
  </section>;
}
