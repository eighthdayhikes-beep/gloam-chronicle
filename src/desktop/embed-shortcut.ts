import type {BrowserWindow,WebContents} from 'electron';

/** Main → Gloam Chronicle renderer only: "the GM pressed Ctrl+K inside an embedded page". */
export const PALETTE_SHORTCUT_CHANNEL='v5-palette-shortcut';

interface KeyInput {type?:unknown;key?:unknown;control?:unknown;meta?:unknown;alt?:unknown;shift?:unknown;isAutoRepeat?:unknown}

/** Ctrl+K / Cmd+K key-down, no Shift/Alt, not auto-repeat. Everything else stays the page's. */
export function isPaletteShortcut(input:KeyInput|null|undefined):boolean{
  if(!input||input.type!=='keyDown'||input.isAutoRepeat===true)return false;
  if(input.alt===true||input.shift===true)return false;
  if(!(input.control===true||input.meta===true))return false;
  return typeof input.key==='string'&&input.key.toLowerCase()==='k';
}

/**
 * Watch an embedded page's keyboard input from the main process. On Ctrl+K the key is
 * swallowed (the page never sees it), focus returns to Gloam Chronicle and its own renderer is
 * told to open the palette. Nothing is ever sent, typed or injected into the embedded page.
 */
export function forwardPaletteShortcut(contents:WebContents,window:()=>BrowserWindow|null){
  contents.on('before-input-event',(event,input)=>{
    if(!isPaletteShortcut(input))return;
    event.preventDefault();
    const target=window();
    if(!target||target.isDestroyed())return;
    target.webContents.focus();
    target.webContents.send(PALETTE_SHORTCUT_CHANNEL);
  });
}
