'use strict';
// Pure, testable recording policy. No Discord network access or audio handling here.
class ConsentGate {
  #consents=new Set();
  #participants=new Set();
  #generation=0;
  #joined=false;
  #priorAgreement=false;
  get generation(){return this.#generation;}
  get joined(){return this.#joined;}
  consent(user){
    if(typeof user!=='string'||!/^\d{15,22}$/.test(user))throw Error('Invalid Discord user ID');
    this.#consents.add(user);
  }
  withdraw(user){
    this.#consents.delete(user);
    // Invalidate pending and in-flight transcription, including on any withdrawal.
    this.stop();
  }
  canJoin(participants){
    if(!Array.isArray(participants)||!participants.length)return false;
    return participants.every(user=>typeof user==='string'&&this.#consents.has(user)) && new Set(participants).size===participants.length;
  }
  join(participants){
    if(!this.canJoin(participants))throw Error('All present participants must explicitly consent');
    this.#generation++;
    this.#joined=true;
    this.#participants=new Set(participants);
    return this.#generation;
  }
  joinWithPriorAgreement(participants){
    // GM affirms prior agreement. Discord does NOT verify individual agreement here.
    if(!Array.isArray(participants)||!participants.length||
       participants.some(user=>typeof user!=='string'||!/^\d{15,22}$/.test(user))||
       new Set(participants).size!==participants.length)throw Error('Invalid voice roster');
    this.stop();
    this.#priorAgreement=true;
    this.#joined=true;
    this.#participants=new Set(participants);
    return this.#generation;
  }
  roster(participants){
    if(!this.#joined)return false;
    if((!this.#priorAgreement&&!this.canJoin(participants))||participants.length!==this.#participants.size||participants.some(u=>!this.#participants.has(u))){
      this.stop();
      return false;
    }
    return true;
  }
  allows(user,generation){
    return this.#joined&&generation===this.#generation&&this.#participants.has(user)&&(this.#priorAgreement||this.#consents.has(user));
  }
  stop(clearConsents=true){
    this.#generation++;
    this.#joined=false;
    this.#priorAgreement=false;
    this.#participants.clear();
    // Consent is for one capture cycle, never a permanent server-wide grant.
    if(clearConsents)this.#consents.clear();
  }
  consentCount(){return this.#consents.size;}
  participantCount(){return this.#participants.size;}
}
function isVoiceRosterChange(before,after,channelId){
  if(!channelId)return false;
  return before?.channelId!==after?.channelId && (before?.channelId===channelId||after?.channelId===channelId);
}
module.exports={ConsentGate,isVoiceRosterChange};
