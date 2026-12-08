import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// WCAG 2.x AA contrast for the token pairs the GM screen actually uses.
// Text: 4.5:1. Large display text, glyph icons and focus rings (non-text): 3:1.
const css=readFileSync('src/ui/styles/tokens.css','utf8').replace(/\/\*[\s\S]*?\*\//g,'');
const tokens=new Map([...css.matchAll(/--rl-([\w-]+)\s*:\s*(#[0-9a-f]{6})\s*;/gi)].map(match=>[match[1],match[2].toLowerCase()]));
const hex=(name:string)=>{const value=tokens.get(name);assert.ok(value,'--rl-'+name+' is a 6-digit hex token');return value;};
const channels=(value:string)=>[1,3,5].map(i=>parseInt(value.slice(i,i+2),16));
const luminance=(value:string)=>{
  const [r,g,b]=channels(value).map(v=>v/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);
  return .2126*r+.7152*g+.0722*b;
};
function contrast(a:string,b:string){const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (hi+.05)/(lo+.05);}
/** A token composited over another at the given alpha (for translucent glows behind text). */
const over=(top:string,bottom:string,alpha:number)=>'#'+channels(top).map((v,i)=>Math.round(v*alpha+channels(bottom)[i]*(1-alpha)).toString(16).padStart(2,'0')).join('');

test('the contrast maths matches the WCAG reference values',()=>{
  assert.equal(contrast('#000000','#ffffff').toFixed(2),'21.00');
  assert.equal(contrast('#777777','#ffffff').toFixed(2),'4.48');
  assert.equal(contrast('#123456','#123456'),1);
});

type Pair=[fg:string,bg:string,min:number,use:string];
const TEXT=4.5,LARGE=3,UI=3;
const PAIRS:Pair[]=[
  // Body ink on every surface
  ...['ink','ink-bright','ink-warm','ink-soft','ink-muted','ink-dim','ink-faint'].flatMap(fg=>
    ['canvas','surface','surface-raised','surface-sunken'].map(bg=>[fg,bg,TEXT,'body text'] as Pair)),
  // Gold labels and links
  ...['gold','gold-bright','gold-muted'].flatMap(fg=>['canvas','surface','surface-raised','surface-sunken'].map(bg=>[fg,bg,TEXT,'labels, links, eyebrows'] as Pair)),
  ['gold-dim','surface-sunken',TEXT,'sidebar group labels (.nav-group-label)'],
  ['gold-dim','canvas',TEXT,'sidebar group labels lower down'],
  ['gold-dim','plum-950',TEXT,'sidebar group labels at the bottom'],
  // Shell
  ['ink-muted','plum-700',TEXT,'nav button hover'],
  ['ink','plum-700',TEXT,'nav button hover text'],
  ['ink-bright','wine-700',TEXT,'active nav tab, active effects level, active palette option'],
  ['ink-bright','wine-900',TEXT,'active gradients (dark end)'],
  ['gold-bright','surface',TEXT,'effects level buttons, panel heading buttons'],
  ['ink-dim','surface',TEXT,'status chips, palette button'],
  ['success-bright','surface',TEXT,'receiver chip (active)'],
  ['caution','amber-deep',TEXT,'receiver chip (caution)'],
  ['ink-soft','surface-raised',TEXT,'palette options'],
  ['gold-bright','surface-raised',TEXT,'palette group labels'],
  ['ink-faint','surface-raised',TEXT,'palette "No matches"'],
  ['ink','surface-sunken',TEXT,'fields and the palette input'],
  // Messages and actions
  ['ink','success-deep',TEXT,'.notice (backup saved)'],
  ['ink','danger-deep',TEXT,'.error'],
  ['ink-bright','blood-mid',TEXT,'primary buttons (top)'],
  ['ink-bright','blood-deep',TEXT,'primary buttons (bottom)'],
  ['danger-pale','wine-900',TEXT,'danger outline buttons'],
  ['danger','surface',TEXT,'danger text on panels'],
  // Reader (quiet room)
  ['ink-warm','plum-950',TEXT,'reader paragraphs'],
  ['ink','plum-950',TEXT,'reader current paragraph'],
  ['ink-dim','plum-950',TEXT,'reader subtitle'],
  ['caution','plum-950',LARGE,'reader title (large)'],
  // Roll accents on the capture list
  ...['attack','damage','critical','violet','mist','success'].map(fg=>[fg,'surface-sunken',TEXT,'roll accents'] as Pair),
  // Non-text: glyph icons and the focus ring
  ['plum-400','surface-sunken',UI,'nav glyph icons'],
  ['focus','canvas',UI,'focus ring on the page'],
  ['focus','surface',UI,'focus ring on panels'],
  ['focus','surface-raised',UI,'focus ring in the palette'],
  ['focus','surface-sunken',UI,'focus ring on the sidebar and header']
];

test('every token pair the shell and tabs use meets WCAG AA',()=>{
  const failures:string[]=[];
  for(const [fg,bg,min,use] of PAIRS){
    const fgHex=fg==='focus'?hex('gold-bright'):hex(fg);
    const ratio=contrast(fgHex,hex(bg));
    if(ratio<min)failures.push(`--rl-${fg} on --rl-${bg}: ${ratio.toFixed(2)} < ${min} (${use})`);
  }
  assert.deepEqual(failures,[]);
  assert.match(css,/--rl-focus\s*:\s*var\(--rl-gold-bright\)/,'the focus token is gold-bright');
});

test('sidebar group labels stay AA where the stained-glass glow sits behind them',()=>{
  // shell.css aside::before: --rl-blood at up to .28 alpha fading out by 70% of a 220px ellipse; the first label
  // sits about 95px down, where the glow is at most ~.1.
  const behind=over(hex('blood'),hex('surface-sunken'),.1);
  assert.ok(contrast(hex('gold-dim'),behind)>=TEXT,'gold-dim on the glow: '+contrast(hex('gold-dim'),behind).toFixed(2));
});
