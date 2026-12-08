/** A GM-curated list of canonical spellings used ONLY to guide local ASR.
 * Names are never harvested automatically from untrusted transcripts.
 */
import {existsSync,mkdirSync,readFileSync,renameSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
const MAX_NAMES=180;
const SAFE_NAME=/^[\p{L}\p{N}][\p{L}\p{N}\s'.’,-]{1,79}$/u;
function canonical(value:unknown){
  if(typeof value!=='string')throw Error('Enter a character, creature or place name');
  const name=value.normalize('NFC').replace(/\s+/g,' ').trim();
  if(!SAFE_NAME.test(name)||name.length>80)throw Error('Invalid campaign name; use letters, numbers, spaces, apostrophes, or hyphens');
  return name;
}
export function readAsrNames(file:string):string[]{
  if(!existsSync(file))return [];
  const content=readFileSync(file,'utf8');
  if(content.length>20000)throw Error('Campaign vocabulary is too large');
  const obj=JSON.parse(content);
  if(!obj||!Array.isArray(obj.names)||obj.names.length>MAX_NAMES)throw Error('Invalid campaign vocabulary');
  const unique=new Map<string,string>();
  for(const item of obj.names){
    const name=canonical(item);
    unique.set(name.toLocaleLowerCase('en'),name);
  }
  return [...unique.values()];
}
function writeNames(file:string,names:string[]){
  mkdirSync(path.dirname(file),{recursive:true});
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{
    writeFileSync(tmp,JSON.stringify({names},null,2)+'\n',{encoding:'utf8',flag:'wx',mode:0o600});
    renameSync(tmp,file);
  }finally{
    if(existsSync(tmp))unlinkSync(tmp);
  }
}
export function addAsrName(file:string,value:unknown):string[]{
  const name=canonical(value);
  const names=readAsrNames(file);
  if(names.some(item=>item.toLocaleLowerCase('en')===name.toLocaleLowerCase('en')))return names;
  if(names.length>=MAX_NAMES)throw Error('Campaign vocabulary limit reached');
  const updated=[...names,name];
  writeNames(file,updated);
  return updated;
}
export function removeAsrName(file:string,value:unknown):string[]{
  const name=canonical(value);
  const names=readAsrNames(file).filter(item=>item.toLocaleLowerCase('en')!==name.toLocaleLowerCase('en'));
  writeNames(file,names);
  return names;
}
