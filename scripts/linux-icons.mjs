// Linux icon set. The .deb needs PNG icons (hicolor NxN/apps/<exe>.png) and Electron cannot load .ico
// files off Windows, so the PNG set is RENDERED from the project's own CC0 crest
// (branding/gloam-crest.svg): no other art is used. The renderer below is a small, dependency-free,
// deterministic rasteriser for the SVG subset the crest uses (path M/L/H/V/C/Z, rect with rx, circle,
// a two-stop objectBoundingBox linearGradient, fill, stroke, stroke-width, opacity), with supersampled
// anti-aliasing and no trigonometry, so the output is byte-identical on every platform.
// Run `node scripts/linux-icons.mjs` to regenerate branding/linux-icons (committed). Windows packaging
// never reads these files.
import {deflateSync,inflateSync,crc32} from 'node:zlib';
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const ICON_SOURCE='branding/gloam-crest.svg';
export const ICON_DIR='branding/linux-icons';
export const LINUX_ICON_SIZES=[16,24,32,48,64,96,128,256,512];
const PNG_SIGNATURE=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
const KAPPA=0.5522847498307936;

export const isPng=bytes=>!!bytes&&bytes.length>=8&&Buffer.from(bytes).subarray(0,8).equals(PNG_SIGNATURE);

function chunk(type,body){
  const len=Buffer.alloc(4);len.writeUInt32BE(body.length);
  const tb=Buffer.concat([Buffer.from(type,'ascii'),body]);
  const crc=Buffer.alloc(4);crc.writeUInt32BE(crc32(tb)>>>0);
  return Buffer.concat([len,tb,crc]);
}

/** A minimal RGBA8 PNG (filter 0 on every row). */
export function encodePng(width,height,rgba){
  const src=Buffer.from(rgba.buffer,rgba.byteOffset,rgba.length);
  const ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(width,0);ihdr.writeUInt32BE(height,4);ihdr[8]=8;ihdr[9]=6;ihdr[10]=0;ihdr[11]=0;ihdr[12]=0;
  const raw=Buffer.alloc((width*4+1)*height);
  for(let y=0;y<height;y++)src.copy(raw,y*(width*4+1)+1,y*width*4,(y+1)*width*4);
  return Buffer.concat([PNG_SIGNATURE,chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw,{level:9})),chunk('IEND',Buffer.alloc(0))]);
}

/** Width/height/colour type of a PNG from its IHDR. */
export function pngInfo(bytes){
  const b=Buffer.from(bytes);
  if(!isPng(b)||b.toString('ascii',12,16)!=='IHDR')throw Error('Not a PNG');
  return {width:b.readUInt32BE(16),height:b.readUInt32BE(20),bitDepth:b[24],colorType:b[25]};
}

/** RGBA pixels of a PNG written by encodePng (RGBA8, filter 0 only). */
export function decodeSimplePng(bytes){
  const b=Buffer.from(bytes),info=pngInfo(b);
  if(info.bitDepth!==8||info.colorType!==6)throw Error('Only RGBA8 PNGs are decoded here');
  const idat=[];
  for(let o=8;o<b.length;){
    const len=b.readUInt32BE(o),type=b.toString('ascii',o+4,o+8);
    if(type==='IDAT')idat.push(b.subarray(o+8,o+8+len));
    o+=12+len;
  }
  const raw=inflateSync(Buffer.concat(idat)),row=info.width*4,rgba=Buffer.alloc(row*info.height);
  for(let y=0;y<info.height;y++){
    if(raw[y*(row+1)]!==0)throw Error('Unexpected PNG row filter');
    raw.copy(rgba,y*row,y*(row+1)+1,(y+1)*(row+1));
  }
  return {width:info.width,height:info.height,rgba};
}

// ---------- SVG subset ----------
const attrs=tag=>{const out={};for(const m of tag.matchAll(/([a-zA-Z][a-zA-Z0-9:-]*)="([^"]*)"/g))out[m[1]]=m[2];return out;};
const num=(v,d=0)=>v===undefined?d:Number(v);
function parseColor(v){
  const m=/^#([0-9a-f]{6})$/i.exec(v||'');
  if(!m)throw Error('Unsupported colour '+v);
  const n=parseInt(m[1],16);return [(n>>16)&255,(n>>8)&255,n&255];
}

/** Cubic Bezier flattened with a fixed number of steps (deterministic). */
function cubic(out,x0,y0,x1,y1,x2,y2,x3,y3,steps=24){
  for(let i=1;i<=steps;i++){
    const t=i/steps,u=1-t;
    out.push([u*u*u*x0+3*u*u*t*x1+3*u*t*t*x2+t*t*t*x3,u*u*u*y0+3*u*u*t*y1+3*u*t*t*y2+t*t*t*y3]);
  }
}

/** Polygons (closed point lists) of an SVG path's d attribute (M/L/H/V/C/Z, absolute and relative). */
export function parsePath(d){
  const tokens=d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g)||[];
  const polys=[];let cur=null,x=0,y=0,sx=0,sy=0,cmd='',i=0;
  const n=()=>{const v=Number(tokens[i++]);if(!Number.isFinite(v))throw Error('Bad path number');return v;};
  const start=(nx,ny)=>{cur=[[nx,ny]];polys.push(cur);x=sx=nx;y=sy=ny;};
  while(i<tokens.length){
    if(/[a-zA-Z]/.test(tokens[i]))cmd=tokens[i++];
    const up=cmd.toUpperCase(),rel=cmd!==up;
    if(!cur&&up!=='M'&&up!=='Z')start(x,y);
    switch(up){
      case 'M':{const nx=n()+(rel?x:0),ny=n()+(rel?y:0);start(nx,ny);cmd=rel?'l':'L';break;}
      case 'L':{x=n()+(rel?x:0);y=n()+(rel?y:0);cur.push([x,y]);break;}
      case 'H':{x=n()+(rel?x:0);cur.push([x,y]);break;}
      case 'V':{y=n()+(rel?y:0);cur.push([x,y]);break;}
      case 'C':{const ox=rel?x:0,oy=rel?y:0;const x1=n()+ox,y1=n()+oy,x2=n()+ox,y2=n()+oy,x3=n()+ox,y3=n()+oy;cubic(cur,x,y,x1,y1,x2,y2,x3,y3);x=x3;y=y3;break;}
      case 'Z':{x=sx;y=sy;cur=null;break;}
      default:throw Error('Unsupported path command '+cmd);
    }
  }
  return polys.filter(p=>p.length>2);
}

function ellipse(cx,cy,rx,ry){
  const p=[[cx+rx,cy]],k=KAPPA;
  cubic(p,cx+rx,cy,cx+rx,cy+k*ry,cx+k*rx,cy+ry,cx,cy+ry);
  cubic(p,cx,cy+ry,cx-k*rx,cy+ry,cx-rx,cy+k*ry,cx-rx,cy);
  cubic(p,cx-rx,cy,cx-rx,cy-k*ry,cx-k*rx,cy-ry,cx,cy-ry);
  cubic(p,cx,cy-ry,cx+k*rx,cy-ry,cx+rx,cy-k*ry,cx+rx,cy);
  return p;
}

function roundedRect(x,y,w,h,r){
  r=Math.min(r,w/2,h/2);
  if(r<=0)return [[x,y],[x+w,y],[x+w,y+h],[x,y+h]];
  const k=KAPPA*r,p=[[x+r,y],[x+w-r,y]];
  cubic(p,x+w-r,y,x+w-r+k,y,x+w,y+r-k,x+w,y+r);p.push([x+w,y+h-r]);
  cubic(p,x+w,y+h-r,x+w,y+h-r+k,x+w-r+k,y+h,x+w-r,y+h);p.push([x+r,y+h]);
  cubic(p,x+r,y+h,x+r-k,y+h,x,y+h-r+k,x,y+h-r);p.push([x,y+r]);
  cubic(p,x,y+r,x,y+r-k,x+r-k,y,x+r,y);
  return p;
}

/** The SVG as drawable shapes: {viewBox,shapes:[{polys,fill,stroke,strokeWidth,opacity}]}. Throws on anything outside the subset. */
export function parseSvg(text){
  const svg=/<svg\b[^>]*>/.exec(text);if(!svg)throw Error('Not an SVG');
  const vb=(attrs(svg[0]).viewBox||'').trim().split(/[\s,]+/).map(Number);
  if(vb.length!==4||vb[0]!==0||vb[1]!==0||vb[2]!==vb[3]||!(vb[2]>0))throw Error('A square viewBox at 0 0 is required');
  const body=text.replace(/<!--[\s\S]*?-->/g,'');
  const gradients={};
  for(const m of body.matchAll(/<linearGradient\b([^>]*)>([\s\S]*?)<\/linearGradient>/g)){
    const a=attrs(m[1]);
    if(a.gradientUnits&&a.gradientUnits!=='objectBoundingBox')throw Error('Only objectBoundingBox gradients are supported');
    const stops=[...m[2].matchAll(/<stop\b[^>]*>/g)].map(s=>{const sa=attrs(s[0]);return {offset:num(sa.offset),color:parseColor(sa['stop-color'])};});
    if(stops.length<2)throw Error('A gradient needs two stops');
    gradients[a.id]={x1:num(a.x1,0),y1:num(a.y1,0),x2:num(a.x2,1),y2:num(a.y2,0),stops};
  }
  const paint=v=>{
    if(!v||v==='none')return null;
    const ref=/^url\(#([^)]+)\)$/.exec(v);
    if(ref){if(!gradients[ref[1]])throw Error('Unknown gradient '+ref[1]);return {gradient:gradients[ref[1]]};}
    return {color:parseColor(v)};
  };
  const shapes=[];
  for(const m of body.matchAll(/<(path|rect|circle|ellipse|polygon|polyline|line|text|image|use|g)\b([^>]*)>/g)){
    const [,tag,raw]=m,a=attrs(raw);
    if(a.transform)throw Error('Transforms are not supported');
    let polys;
    if(tag==='path')polys=parsePath(a.d||'');
    else if(tag==='rect')polys=[roundedRect(num(a.x),num(a.y),num(a.width),num(a.height),num(a.rx,num(a.ry)))];
    else if(tag==='circle')polys=[ellipse(num(a.cx),num(a.cy),num(a.r),num(a.r))];
    else if(tag==='ellipse')polys=[ellipse(num(a.cx),num(a.cy),num(a.rx),num(a.ry))];
    else throw Error('Unsupported SVG element <'+tag+'>');
    shapes.push({polys,fill:a.fill===undefined?{color:[0,0,0]}:paint(a.fill),stroke:paint(a.stroke),strokeWidth:num(a['stroke-width'],1),opacity:num(a.opacity,1)});
  }
  return {viewBox:vb[2],shapes};
}

// ---------- rasteriser ----------
function bbox(polys){
  let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
  for(const p of polys)for(const [x,y] of p){if(x<x0)x0=x;if(y<y0)y0=y;if(x>x1)x1=x;if(y>y1)y1=y;}
  return {x0,y0,x1,y1};
}

/** Nonzero fill of polygons into a subsample mask (scale = subsamples per user unit). */
function fillMask(mask,S,scale,polys){
  const edges=[];
  for(const p of polys)for(let i=0;i<p.length;i++){
    const a=p[i],b=p[(i+1)%p.length];
    if(a[1]!==b[1])edges.push(a[1]<b[1]?[a[0],a[1],b[0],b[1],1]:[b[0],b[1],a[0],a[1],-1]);
  }
  for(let j=0;j<S;j++){
    const y=(j+0.5)/scale,xs=[];
    for(const [ax,ay,bx,by,w] of edges)if(y>=ay&&y<by)xs.push([ax+(y-ay)*(bx-ax)/(by-ay),w]);
    xs.sort((p,q)=>p[0]-q[0]||p[1]-q[1]);
    let wind=0;
    for(let k=0;k<xs.length-1;k++){
      wind+=xs[k][1];
      if(wind===0)continue;
      const i0=Math.max(0,Math.ceil(xs[k][0]*scale-0.5)),i1=Math.min(S-1,Math.floor(xs[k+1][0]*scale-0.5));
      for(let i=i0;i<=i1;i++)mask[j*S+i]=1;
    }
  }
}

/** Stroke of closed polygons (round joins) into a subsample mask. */
function strokeMask(mask,S,scale,polys,width){
  const hw=width/2,hw2=hw*hw;
  for(const p of polys)for(let s=0;s<p.length;s++){
    const [ax,ay]=p[s],[bx,by]=p[(s+1)%p.length],dx=bx-ax,dy=by-ay,len2=dx*dx+dy*dy;
    const i0=Math.max(0,Math.floor((Math.min(ax,bx)-hw)*scale)),i1=Math.min(S-1,Math.ceil((Math.max(ax,bx)+hw)*scale));
    const j0=Math.max(0,Math.floor((Math.min(ay,by)-hw)*scale)),j1=Math.min(S-1,Math.ceil((Math.max(ay,by)+hw)*scale));
    for(let j=j0;j<=j1;j++){
      const y=(j+0.5)/scale;
      for(let i=i0;i<=i1;i++){
        if(mask[j*S+i])continue;
        const x=(i+0.5)/scale;
        let t=len2?((x-ax)*dx+(y-ay)*dy)/len2:0;t=t<0?0:t>1?1:t;
        const ex=x-(ax+t*dx),ey=y-(ay+t*dy);
        if(ex*ex+ey*ey<=hw2)mask[j*S+i]=1;
      }
    }
  }
}

function paintAt(paint,box,x,y){
  if(paint.color)return paint.color;
  const g=paint.gradient,w=box.x1-box.x0||1,h=box.y1-box.y0||1;
  const gx1=box.x0+g.x1*w,gy1=box.y0+g.y1*h,gx2=box.x0+g.x2*w,gy2=box.y0+g.y2*h;
  const vx=gx2-gx1,vy=gy2-gy1,l2=vx*vx+vy*vy||1;
  let t=((x-gx1)*vx+(y-gy1)*vy)/l2;t=t<0?0:t>1?1:t;
  const st=g.stops;
  if(t<=st[0].offset)return st[0].color;
  for(let k=1;k<st.length;k++)if(t<=st[k].offset){
    const f=(t-st[k-1].offset)/((st[k].offset-st[k-1].offset)||1),a=st[k-1].color,b=st[k].color;
    return [a[0]+(b[0]-a[0])*f,a[1]+(b[1]-a[1])*f,a[2]+(b[2]-a[2])*f];
  }
  return st[st.length-1].color;
}

/** RGBA8 pixels (top-down) of the SVG rendered at size x size. */
export function renderSvg(text,size){
  const {viewBox,shapes}=parseSvg(text);
  const N=Math.min(16,Math.max(4,Math.ceil(256/size))),S=size*N,scale=S/viewBox,px=viewBox/size;
  const acc=new Float64Array(size*size*4),mask=new Uint8Array(S*S);
  const layer=(paint,box,draw,opacity)=>{
    mask.fill(0);draw();
    for(let py=0;py<size;py++)for(let qx=0;qx<size;qx++){
      let c=0;
      for(let j=py*N;j<(py+1)*N;j++)for(let i=qx*N;i<(qx+1)*N;i++)c+=mask[j*S+i];
      if(!c)continue;
      const a=c/(N*N)*opacity,col=paintAt(paint,box,(qx+0.5)*px,(py+0.5)*px),o=(py*size+qx)*4;
      acc[o]=col[0]*a+acc[o]*(1-a);acc[o+1]=col[1]*a+acc[o+1]*(1-a);acc[o+2]=col[2]*a+acc[o+2]*(1-a);acc[o+3]=a+acc[o+3]*(1-a);
    }
  };
  for(const s of shapes){
    const box=bbox(s.polys);
    if(s.fill)layer(s.fill,box,()=>fillMask(mask,S,scale,s.polys),s.opacity);
    if(s.stroke&&s.strokeWidth>0)layer(s.stroke,box,()=>strokeMask(mask,S,scale,s.polys,s.strokeWidth),s.opacity);
  }
  const rgba=Buffer.alloc(size*size*4);
  for(let o=0;o<acc.length;o+=4){
    const a=acc[o+3];
    if(a<=0)continue;
    rgba[o]=Math.min(255,Math.round(acc[o]/a));rgba[o+1]=Math.min(255,Math.round(acc[o+1]/a));rgba[o+2]=Math.min(255,Math.round(acc[o+2]/a));
    rgba[o+3]=Math.min(255,Math.round(a*255));
  }
  return rgba;
}

/** The PNG bytes for every hicolor size, from the crest SVG text: [{size,file,png}]. */
export function linuxIconSet(svgText,sizes=LINUX_ICON_SIZES){
  return sizes.map(size=>({size,file:size+'x'+size+'.png',png:encodePng(size,size,renderSvg(String(svgText),size))}));
}

export function writeLinuxIcons(root){
  const out=path.join(root,ICON_DIR);
  mkdirSync(out,{recursive:true});
  const set=linuxIconSet(readFileSync(path.join(root,ICON_SOURCE),'utf8'));
  for(const icon of set)writeFileSync(path.join(out,icon.file),icon.png);
  return set.map(icon=>icon.file);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
  const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
  console.log('Wrote '+writeLinuxIcons(root).join(', ')+' to '+ICON_DIR+'.');
}
