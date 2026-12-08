/**
 * V5 read-only capture of PUBLIC Roll20 chat from the embedded table (replaces the
 * Brave extension path for V5 only; V4 and its extension are untouched).
 *
 * Security model:
 *  - The scanner runs via executeJavaScriptInIsolatedWorld: it shares the DOM but
 *    not the page's JavaScript globals, and it has no Node, IPC or preload.
 *  - It only READS the chat DOM and returns plain strings. It never clicks, types,
 *    sends chat, or changes the page. Roll20 cannot call into Gloam Chronicle.
 *  - Everything returned is treated as untrusted text and re-validated here, then
 *    passed to the existing conservative public-roll parser (CaptureStore.ingest).
 *  - Whispers, GM rolls and private messages are dropped in the page AND again by
 *    the parser.
 *
 * Sidebar: messages are read from the DOM regardless of whether Roll20's chat
 * sidebar is collapsed. Only elements the message itself hides (display:none,
 * [hidden], aria-hidden) are skipped, so a minimized sidebar does not stop capture.
 */
export const CAPTURE_WORLD_ID=1020;
export const MAX_BATCH=40;
/** Live play produces a few messages per second at most. More "new" messages than this in one
 * scan means Roll20 is (re)loading chat history, which must never be imported as new rolls. */
export const HISTORY_BURST=6;
/** Scans the chat count must stay unchanged before watching starts (history finished loading). */
export const SETTLE_SCANS=3;

export interface ChatCandidate {token:string;messageId:string;author:string;text:string}

/** Script evaluated in the isolated world. Returns {chatFound,total,candidates}. */
export const scannerSource=String.raw`(()=>{
  const g=globalThis;
  const st=g.__ravenloftV5Capture||(g.__ravenloftV5Capture={seen:new WeakSet(),tokens:new Map(),unrec:new WeakMap(),next:1,baselined:false,href:'',lastCount:-1,stable:0,skipped:0});
  if(st.href!==location.href){st.seen=new WeakSet();st.tokens=new Map();st.unrec=new WeakMap();st.baselined=false;st.href=location.href;st.lastCount=-1;st.stable=0;}
  const selector='#textchat .message, #textchatcontainer .message, .textchatcontainer .message';
  const privateSelector='.whisper,.private,.gmroll,.gm-roll,.privateroll,.private-roll,.roll20-whisper,.secret-roll,[data-whisper],[data-private],[data-visibility="private"],[data-visibility="gm"],[data-visibility="whisper"],[data-message-type="private"],[data-message-type="whisper"]';
  const whisperText=/\b(?:whispers?|whispered|whispering|private message|private roll|gm[- ]only|only to gm|to the gm|to gm|to dungeon master|gm whisper|secret roll)\b/i;
  // Roll20 whispers render as "(To Name): ..." / "(From Name): ...".
  const whisperPrefix=/^\s*\((?:to|from)\s[^)]{1,100}\)\s*:?/i;
  const chatFound=!!document.querySelector('#textchat,#textchatcontainer,.textchatcontainer');
  const nodes=[...document.querySelectorAll(selector)];
  // Wait until Roll20 has finished loading chat history (count unchanged for several scans),
  // marking everything present as already seen. Only messages arriving after that are live.
  if(!st.baselined){
    nodes.forEach(n=>st.seen.add(n));
    st.stable=nodes.length===st.lastCount?st.stable+1:0;st.lastCount=nodes.length;
    if(chatFound&&st.stable>=${SETTLE_SCANS})st.baselined=true;
    return {chatFound,total:nodes.length,candidates:[],settling:!st.baselined};
  }
  // Tokens only bridge one scan and its marker (scans are serialized). Starting fresh keeps
  // the map at MAX_BATCH entries, so a failed marker can never pin removed chat nodes.
  st.tokens=new Map();
  // A burst of unseen messages is a history (re)load, e.g. Roll20 fetching older chat. Skip it.
  const unseen=nodes.filter(n=>!st.seen.has(n));
  if(unseen.length>${HISTORY_BURST}){unseen.forEach(n=>st.seen.add(n));st.skipped+=unseen.length;return {chatFound,total:nodes.length,candidates:[],historySkipped:unseen.length};}
  // Hidden by the message itself, NOT by a collapsed sidebar ancestor.
  const hiddenWithin=(el,root)=>{for(let e=el;e&&e!==root.parentElement;e=e.parentElement){
    if(e.hidden||e.getAttribute('aria-hidden')==='true')return true;
    // Computed display is per element (not inherited), so a collapsed sidebar ancestor does not hide these.
    if(e.style&&(e.style.display==='none'||e.style.visibility==='hidden'))return true;
    if(getComputedStyle(e).display==='none')return true;
    if(e.closest&&e.matches('.by,.message-author,[data-author],.avatar,button,script,style,.tooltip,[role="tooltip"]'))return true;
  }return false;};
  const out=[];
  for(const node of nodes.slice(-300)){
    if(st.seen.has(node))continue;
    if(node.closest(privateSelector)||node.querySelector(privateSelector)||node.hidden||node.getAttribute('aria-hidden')==='true'){st.seen.add(node);continue;}
    const by=node.querySelector('.by,.message-author,[data-author]');
    const author=((by&&(by.textContent||by.getAttribute('data-author')))||'').replace(/:\s*$/,'').trim().slice(0,100);
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);let text='',part;
    while((part=walker.nextNode())){const p=part.parentElement;if(!p||hiddenWithin(p,node))continue;text+=' '+part.textContent;}
    text=text.replace(/\s+/g,' ').trim().slice(0,800);
    if(!text)continue;
    if(whisperText.test(text)||whisperPrefix.test(text)||whisperPrefix.test(author)){st.seen.add(node);continue;}
    const fp=author+'\n'+text;
    if(st.unrec.get(node)===fp)continue;
    let token=node.__rlToken;if(!token){token='t'+(st.next++);node.__rlToken=token;}
    st.tokens.set(token,{node,fp});
    out.push({token,messageId:String(node.getAttribute('data-messageid')||'').slice(0,80),author,text});
    if(out.length>=${MAX_BATCH})break;
  }
  return {chatFound,total:nodes.length,candidates:out};
})()`;

/** Script that records the outcome for each token: captured => never re-sent; ignored => re-sent only if its text changes. */
export function markerSource(captured:string[],ignored:string[]){
  const safe=(list:string[])=>JSON.stringify(list.filter(t=>/^t\d{1,9}$/.test(t)).slice(0,MAX_BATCH));
  return `(()=>{const st=globalThis.__ravenloftV5Capture;if(!st)return 0;
    for(const t of ${safe(captured)}){const r=st.tokens.get(t);if(r){st.seen.add(r.node);st.tokens.delete(t);}}
    for(const t of ${safe(ignored)}){const r=st.tokens.get(t);if(r){st.unrec.set(r.node,r.fp);st.tokens.delete(t);}}
    return 1;})()`;
}

/** Validate the untrusted scan result before any of it reaches the store. */
export function sanitizeScan(raw:unknown):{chatFound:boolean;total:number;candidates:ChatCandidate[]}{
  const value=raw&&typeof raw==='object'?raw as Record<string,unknown>:{};
  const list=Array.isArray(value.candidates)?value.candidates.slice(0,MAX_BATCH):[];
  const candidates:ChatCandidate[]=[];
  for(const item of list){
    if(!item||typeof item!=='object')continue;
    const c=item as Record<string,unknown>;
    if(typeof c.token!=='string'||!/^t\d{1,9}$/.test(c.token))continue;
    if(typeof c.text!=='string'||!c.text.trim())continue;
    const strip=(v:unknown,max:number)=>typeof v==='string'?v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').slice(0,max):'';
    candidates.push({token:c.token,messageId:strip(c.messageId,80).replace(/[^\w:-]/g,''),author:strip(c.author,100).trim(),text:strip(c.text,800).trim()});
  }
  const total=Number.isSafeInteger(value.total)&&(value.total as number)>=0?value.total as number:0;
  return {chatFound:value.chatFound===true,total,candidates};
}

/** Capture only on an actual Roll20 game page. */
export function isRoll20GamePage(url:string):boolean{
  try{const u=new URL(url);return u.protocol==='https:'&&u.hostname==='app.roll20.net'&&!u.port&&!u.username&&/^\/editor(\/|$)/.test(u.pathname);}
  catch{return false;}
}

/** Store the scanned chat lines as PUBLIC Roll20 events (V5 database only).
 * The store's conservative parser decides what is a roll; everything else is ignored. */
export function ingestEmbeddedChat(store:{ingest(input:unknown):unknown},url:string,candidates:ChatCandidate[],newId:()=>string):('captured'|'ignored')[]{
  if(!isRoll20GamePage(url))return candidates.map(()=>'ignored');
  return candidates.map(candidate=>{
    try{
      const result=store.ingest({kind:'roll20-event',visibility:'public',url,
        id:candidate.messageId?'v5msg_'+candidate.messageId:'v5tok_'+newId(),
        text:candidate.text,author:candidate.author,observedAt:Date.now()}) as {ok?:boolean;ignored?:boolean}|undefined;
      return result?.ok&&!result.ignored?'captured':'ignored';
    }catch{return 'ignored';}
  });
}
