// The workspace views and how the sidebar groups them. Pure data; the frame lives in shell.tsx.
export const VIEWS=['Dashboard','Prep','Party','Campaign','Tabletop','Bard','Activity','Connection'] as const;
export type View=typeof VIEWS[number];

export const NAV_GROUPS:readonly {label:string;views:readonly View[]}[]=[
  {label:'At the table',views:['Dashboard','Tabletop','Bard','Party']},
  {label:'Between sessions',views:['Prep','Campaign','Activity']},
  {label:'Setup',views:['Connection']}
];

/** localStorage key for the collapsed icon rail ("1" = rail). */
export const RAIL_KEY='ravenloft-v5-rail';

export function isView(name:string):name is View{
  return (VIEWS as readonly string[]).includes(name);
}

type RailReader={getItem(key:string):string|null}|null|undefined;
type RailWriter={setItem(key:string,value:string):void}|null|undefined;
/** Reads the persisted rail preference; storage failures mean "labels shown". */
export function readRail(storage:RailReader):boolean{
  try{return storage?.getItem(RAIL_KEY)==='1';}catch{return false;}
}
export function writeRail(storage:RailWriter,rail:boolean):void{
  try{storage?.setItem(RAIL_KEY,rail?'1':'0');}catch{/* private window or blocked storage */}
}

export type ReceiverTone='checking'|'caution'|'active';
/** Header receiver chip. Unknown (no snapshot yet) never reads as ready; a failed status fetch is a caution. */
export function receiverStatus(state:{loaded:boolean;problem:string;receiverError:string}):{tone:ReceiverTone;label:string}{
  if(state.problem)return {tone:'caution',label:'Receiver status unavailable'};
  if(!state.loaded)return {tone:'checking',label:'Checking receiver…'};
  if(state.receiverError)return {tone:'caution',label:'Bard receiver unavailable'};
  return {tone:'active',label:'Bard receiver ready'};
}
