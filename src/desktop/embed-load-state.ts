/**
 * Loading/error state of an embedded Roll20 or D&D Beyond view, as a pure reducer over
 * webContents load events (tested without Electron).
 *
 * Measured on Electron 45 (offline / refused load): Chromium commits its own error page, so
 * the event order is did-start-loading → did-fail-load → dom-ready → did-finish-load →
 * did-stop-loading. did-finish-load therefore must NOT clear a failure reported moments
 * earlier, or the GM sees a blank error page with no Gloam Chronicle explanation.
 * A navigation cancelled by will-navigate/will-redirect or a blocked download emits only
 * did-start-loading → did-stop-loading, so did-stop-loading must end the "loading" state.
 */
export interface EmbedLoadState{loading:boolean;failed:boolean;error:string}
export type EmbedLoadEvent=
  |{type:'start'}
  |{type:'fail';code:number;description:string;mainFrame:boolean}
  /** standing: a still-relevant message (the last blocked sign-in/link) shown once a load succeeds; '' for none. */
  |{type:'finish';standing:string}
  |{type:'stop'}
  |{type:'gone';reason:string};
/** net::ERR_ABORTED: a navigation replaced or cancelled (including our own blocks), not a failure. */
export const LOAD_ABORTED=-3;
export const EMPTY_LOAD:EmbedLoadState={loading:false,failed:false,error:''};

/** Which view the messages name, and what the GM should do next. */
export interface EmbedSiteLabel{name:string;hint:string}
export const ROLL20_LOAD_LABEL:EmbedSiteLabel={name:'Roll20 view',hint:'Close and reopen it, or use Brave.'};
export const DDB_LOAD_LABEL:EmbedSiteLabel={name:'D&D Beyond',hint:'Close and reopen it.'};

export function nextEmbedLoad(state:EmbedLoadState,event:EmbedLoadEvent,label:EmbedSiteLabel):EmbedLoadState{
  switch(event.type){
    case 'start':return {...state,loading:true,failed:false};
    case 'fail':
      if(!event.mainFrame||event.code===LOAD_ABORTED)return state;
      return {loading:false,failed:true,
        error:label.name+' failed to load ('+event.code+'): '+String(event.description||'network error').slice(0,140)+'. Check the connection. '+label.hint};
    case 'finish':return {loading:false,failed:state.failed,error:state.failed?state.error:event.standing};
    case 'stop':return {...state,loading:false};
    case 'gone':return {loading:false,failed:true,error:label.name+' stopped ('+String(event.reason).slice(0,40)+'). '+label.hint};
  }
}
