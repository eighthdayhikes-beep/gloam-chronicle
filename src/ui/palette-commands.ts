// Command palette data: what Ctrl+K can do and how a query narrows it. Pure; the dialog lives in command-palette.tsx.
// Deliberately navigation, backup and display settings only: nothing that records, arms, archives, deletes or posts.
import {VIEWS,type View} from './navigation.ts';
import {EFFECTS_LABELS,EFFECTS_LEVELS,type EffectsLevel} from './effects.ts';

export interface PaletteCommand{id:string;label:string;group:'Go to'|'Party'|'Actions'|'Effects';run():void}
export interface PaletteContext{
  openView(view:View):void;
  characters:readonly {id:string;name:string}[];
  openCharacter(id:string):void;
  backup():void;
  openRoll20():void;
  setEffects(level:EffectsLevel):void;
}

export function buildCommands(ctx:PaletteContext):PaletteCommand[]{
  return [
    ...VIEWS.map((view):PaletteCommand=>({id:'go:'+view,label:'Go to '+view,group:'Go to',run:()=>ctx.openView(view)})),
    ...ctx.characters.map((character):PaletteCommand=>({id:'party:'+character.id,label:character.name,group:'Party',run:()=>ctx.openCharacter(character.id)})),
    {id:'action:backup',label:'Save backup',group:'Actions',run:()=>ctx.backup()},
    {id:'action:roll20',label:'Open Roll20 in your browser',group:'Actions',run:()=>ctx.openRoll20()},
    ...EFFECTS_LEVELS.map((level):PaletteCommand=>({id:'effects:'+level,label:'Effects: '+EFFECTS_LABELS[level],group:'Effects',run:()=>ctx.setEffects(level)}))
  ];
}

function isWordChar(char:string|undefined):boolean{return char!==undefined&&/[\p{L}\p{N}]/u.test(char);}

/** 0 = label starts with the query, 1 = query starts a word, 2 = characters in order, -1 = no match. */
function rank(label:string,query:string):number{
  const text=label.toLowerCase();
  if(text.startsWith(query))return 0;
  for(let at=text.indexOf(query);at>=0;at=text.indexOf(query,at+1)){
    if(!isWordChar(text[at-1]))return 1;
  }
  const chars=Array.from(query);
  let next=0;
  for(const char of Array.from(text)){if(char===chars[next])next+=1;if(next===chars.length)return 2;}
  return -1;
}

/** Literal matching (no RegExp), case-insensitive; an empty query keeps everything in its original order. */
export function filterCommands(commands:readonly PaletteCommand[],query:string):PaletteCommand[]{
  const needle=query.trim().toLowerCase();
  if(!needle)return [...commands];
  return commands
    .map((command,index)=>({command,index,score:rank(command.label,needle)}))
    .filter(item=>item.score>=0)
    .sort((a,b)=>a.score-b.score||a.index-b.index)
    .map(item=>item.command);
}
