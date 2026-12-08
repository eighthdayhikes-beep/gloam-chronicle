const privateMarkers='.whisper,.private,.gmroll,.gm-roll,.secret,.private-message,[data-private="true"]';
const nonContent='.by,.avatar,script,style,[hidden],[aria-hidden="true"],'+privateMarkers;

export function capturePublicRoll20Text(node:HTMLElement){
  if(node.closest(privateMarkers)||!node.getClientRects().length)return null;
  const author=node.querySelector<HTMLElement>('.by')?.innerText||'';
  const copy=node.cloneNode(true) as HTMLElement;
  copy.querySelectorAll(nonContent).forEach(element=>element.remove());
  const walker=copy.ownerDocument.createTreeWalker(copy,NodeFilter.SHOW_TEXT);
  const parts:string[]=[];
  for(let part=walker.nextNode();part;part=walker.nextNode()){
    const clean=part.textContent?.trim();
    if(clean)parts.push(clean);
  }
  return {author,text:parts.join(' ').replace(/\s+/g,' ')};
}
