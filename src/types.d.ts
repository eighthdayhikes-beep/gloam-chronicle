declare module '*.css';
declare module '*.mjs' {
  export function parseRoll20Message(text:string,author?:string,names?:string[],maxLength?:number): any;
  export function isPrivateRollText(text:string):boolean;
}
declare module '*roll-presentation.js' {
  export function describeRoll(event:{action:string;actor:string;summary:string;total:number|null;details:Record<string,unknown>}):{
    action:string;title:string;actor:string;label:string;result:number|string|null;resultLabel:string;facts:string[];description:string;
  };
}
