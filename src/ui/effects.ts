export type EffectsLevel='off'|'subtle'|'full';
export const EFFECTS_KEY='ravenloft-v5-effects';
export const EFFECTS_LEVELS:readonly EffectsLevel[]=['off','subtle','full'];
export const EFFECTS_LABELS:Record<EffectsLevel,string>={off:'Off',subtle:'Subtle',full:'Full'};
/** Full by default whatever the OS reports (a deliberate design choice; Subtle and Off are one click away). An explicit saved choice wins. */
export function resolveEffectsLevel(stored:string|null|undefined):EffectsLevel{
  const v=typeof stored==='string'?stored.toLowerCase():'';
  return (EFFECTS_LEVELS as readonly string[]).includes(v)?v as EffectsLevel:'full';
}
export function readEffectsLevel(storage:Pick<Storage,'getItem'>|null):EffectsLevel{
  try{return resolveEffectsLevel(storage?.getItem(EFFECTS_KEY));}catch{return 'full';}
}
export function writeEffectsLevel(storage:Pick<Storage,'setItem'>|null,level:EffectsLevel):void{
  try{storage?.setItem(EFFECTS_KEY,level);}catch{}
}
