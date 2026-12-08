import { createServer, type IncomingMessage } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { CaptureStore } from './store.ts';
import {decodeBardWav,MAX_WAV_BASE64} from '../../voice/audio.cjs';
import {isAsrArtifact} from './transcript-cleanup.ts';

function equalToken(actual:unknown,expected:string) {
  if(typeof actual!=='string')return false;
  const a=Buffer.from(actual),b=Buffer.from(expected);
  return a.length===b.length&&timingSafeEqual(a,b);
}
async function readJson(req:IncomingMessage,max:number) {
  let size=0;const chunks:Buffer[]=[];
  for await (const chunk of req) {
    size+=chunk.length;if(size>max)throw Error('Request too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
}
export function startReceiver(store:CaptureStore,port:number,observerAvailable=()=>true) {
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    if(req.url==='/bard/transcript'||req.url==='/bard/heartbeat'||req.url?.startsWith('/bard/status?')){
      // Node bot only. Browser origins are rejected; secret is independent of extension pairing.
      if(req.headers.origin){res.writeHead(403);res.end();return;}
      const authorized=()=>equalToken(req.headers.authorization,'Bearer '+store.voiceToken());
      if(!authorized()){res.writeHead(401);res.end();return;}
      if(req.url?.startsWith('/bard/status?')){
        if(req.method!=='GET'){res.writeHead(405);res.end();return;}
        const id=new URL(req.url,'http://127.0.0.1').searchParams.get('sessionId')||'';
        const active=store.chronicle.active();
        const ready=!!active&&active.id===id&&store.chronicle.recordingArmed(id);
        res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ready}));
        return;
      }
      if(req.method!=='POST'){res.writeHead(405);res.end();return;}
      if(req.url==='/bard/heartbeat'){
        try{
          const body=await readJson(req,800);
          if(!authorized()){res.writeHead(401);res.end();return;}
          const result=store.updateVoiceBridge(body);
          res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(result));
        }catch{res.writeHead(400);res.end();}
        return;
      }
      try{
        const active=store.chronicle.active();
        const acceptsAudio=!!active&&store.chronicle.recordingWithAudio(active.id);
        const input=await readJson(req,16000+(acceptsAudio?MAX_WAV_BASE64:0));
        if(!authorized()){res.writeHead(401);res.end();return;}
        if(!input||typeof input!=='object'||typeof input.sessionId!=='string'||typeof input.speaker!=='string'||typeof input.text!=='string'||input.consentAcknowledged!==true)throw Error('Invalid voice capture');
        let wav;
        if(input.audioWav!==undefined){
          if(!acceptsAudio||input.sessionId!==active?.id||input.audioConsentAcknowledged!==true)throw Error('Voice clip requires explicit audio consent and activation');
          wav=decodeBardWav(input.audioWav);
        }
        // Speech-model artifacts (echoed vocabulary prompt, CJK filler) are acknowledged but never stored.
        // Answering ok matters: a refusal here makes Bard stop capture.
        if(isAsrArtifact(input.text)){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,ignored:true}));return;}
        const result=store.chronicle.add(input.sessionId,'transcript',input.speaker,input.text,{consentAcknowledged:true,observedAt:input.observedAt,wav});
        res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,id:result.id}));
      }catch(e){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:e instanceof Error?e.message:'Invalid voice capture'}));}
      return;
    }
    const origin=req.headers.origin||'';
    if(!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)){res.writeHead(403);res.end();return;}
    res.setHeader('Access-Control-Allow-Origin',origin);
    res.setHeader('Vary','Origin');
    res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
    if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
    if(!observerAvailable()){res.writeHead(503);res.end();return;}
    if(req.method!=='POST'||!equalToken(req.headers.authorization,'Bearer '+store.token())){res.writeHead(401);res.end();return;}
    try {
      const body=await readJson(req,1000000);
      if(!observerAvailable()){res.writeHead(503);res.end();return;}
      const result=req.url==='/heartbeat'?{ok:true}:req.url==='/capture'?store.ingest(body):null;
      res.writeHead(result?200:404,{'Content-Type':'application/json'});
      res.end(JSON.stringify(result||{error:'Unknown route'}));
    }catch(error){res.writeHead(400,{'Content-Type':'application/json'});res.end(JSON.stringify({error:error instanceof Error?error.message:'Invalid capture'}));}
  });
  return new Promise<typeof server>((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',()=>resolve(server));});
}
