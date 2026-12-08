/** Optional GM-curated mapping of Discord user IDs to campaign character labels.
 * Discord voice stream identity remains authoritative; this is display metadata only.
 * No profile is inferred from audio, and no Discord messages are read.
 */
import {existsSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const snowflake=/^\d{15,22}$/;
const labelPattern=/^[\p{L}\p{N}][\p{L}\p{N}\s'.’,-]{1,63}$/u;
const cleanId=(id:unknown)=>{
  if(typeof id!=='string'||!snowflake.test(id))throw Error('Enter a valid Discord user ID');
  return id;
};
const cleanCharacter=(name:unknown)=>{
  if(typeof name!=='string')throw Error('Enter the player character name');
  const value=name.normalize('NFC').replace(/\s+/g,' ').trim();
  if(!labelPattern.test(value)||value.length>64)throw Error('Invalid character name');
  return value;
};
export function readSpeakerMap(file:string):Record<string,string>{
  if(!existsSync(file))return {};
  const input=readFileSync(file,'utf8');
  if(input.length>15000)throw Error('Speaker mapping file is too large');
  const parsed=JSON.parse(input);
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||typeof parsed.speakers!=='object'||parsed.speakers===null||Array.isArray(parsed.speakers))throw Error('Invalid speaker mapping');
  const entries=Object.entries(parsed.speakers);
  if(entries.length>80)throw Error('Too many speaker mappings');
  const result:Record<string,string>=Object.create(null);
  for(const [id,name] of entries)result[cleanId(id)]=cleanCharacter(name);
  return {...result};
}
function saveMap(file:string,map:Record<string,string>){
  mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    writeFileSync(tmp,JSON.stringify({speakers:map},null,2)+'\n',{encoding:'utf8',flag:'wx',mode:0o600});
    renameSync(tmp,file);
  }finally{if(existsSync(tmp))unlinkSync(tmp);}
}
export function setSpeakerMap(file:string,id:unknown,name:unknown){
  const key=cleanId(id),character=cleanCharacter(name);
  const mappings=readSpeakerMap(file);
  if(!(key in mappings)&&Object.keys(mappings).length>=80)throw Error('Too many speaker mappings');
  mappings[key]=character;
  saveMap(file,mappings);
  return mappings;
}
export function removeSpeakerMap(file:string,id:unknown){
  const key=cleanId(id),mappings=readSpeakerMap(file);
  delete mappings[key];
  saveMap(file,mappings);
  return mappings;
}
