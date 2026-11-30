// The bank owner: "We agreed mounting that at the ISO20022 last page". The bank's own Ethereum node (src/eth-node.mjs) at the
// foot of the FinTerminal's last page, in one line: caught up or syncing, its block, its peers and when the bank checked it.
// Asked when that page is shown and every 30 seconds while it stays in view; the bank answers from its own 30-second reading.
// Each answer also feeds the node's artwork under the line (fin-node-art.mjs), which moves only while the line is asked.
import {createFinNodeArt} from './fin-node-art.mjs';
const EVERY=30000,STATES=['synced','syncing','starting','behind'];
// "Only European form must be accepted in all the banking": block 21.345.678.
const number=value=>Number.isSafeInteger(value)?value.toLocaleString('de-DE'):'—';
export function nodeWords(node){
 const state=STATES.includes(node?.state)?node.state:'unreachable';
 return state==='synced'?'Caught up at block '+number(node.block):state==='syncing'?'Syncing, block '+number(node.block)+' of '+number(node.highest)
  :state==='starting'?'Starting, no blocks yet':state==='behind'?'Behind, at block '+number(node.block):'Not reachable';
}

export function createFinNode({root=document,request,view=root.defaultView||globalThis,art=createFinNodeArt({root,view})}){
 const box=root.querySelector('[data-fin-node]'),page=box?.closest('[data-fin-screen]');if(!box||!page)return null;
 const words=box.querySelector('[data-fin-node-state]'),detail=box.querySelector('[data-fin-node-detail]');
 const when=value=>value?new Date(value).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'medium'}):'';
 let timer=0,asking=null,askingFresh=false,again=false;
 function paint(node){
  const known=STATES.includes(node?.state);box.dataset.state=known?node.state:'unreachable';words.textContent=nodeWords(node);
  detail.textContent=known?[Number.isSafeInteger(node.peers)?node.peers+' peers':'',node.latestBlockAt?'latest block '+when(node.latestBlockAt):'',
   node.checkedAt?'checked '+when(node.checkedAt):''].filter(Boolean).join(' · '):'';
  art?.reading(node,words.textContent);
 }
 // The bank owner: "There must be a refresh button" - ↻ at the end of the line asks the bank to read the node at once (fresh) and
 // turns until the answer is here. A tap while the half-minute question is out asks once more right after it.
 function ask(fresh=false){
  if(fresh)box.dataset.reading='';
  if(asking){if(fresh&&!askingFresh)again=true;return asking;}
  askingFresh=fresh;
  asking=request('GET','/api/fin-terminal/node'+(fresh?'?fresh=1':'')).then(answer=>paint(answer?.node)).catch(()=>paint(null)).finally(()=>{
   asking=null;askingFresh=false;
   if(again){again=false;void ask(true);}else delete box.dataset.reading;
  });
  return asking;
 }
 box.querySelector('[data-fin-node-refresh]')?.addEventListener('click',()=>void ask(true));
 // Only while the last page is the one shown and the window is in view.
 function follow(){
  view.clearInterval(timer);timer=0;
  const shown=!page.hidden&&root.visibilityState!=='hidden';art?.run(shown);if(!shown)return;
  void ask();timer=view.setInterval(()=>void ask(),EVERY);
 }
 return {start(){new view.MutationObserver(follow).observe(page,{attributes:true,attributeFilter:['hidden']});root.addEventListener('visibilitychange',follow);follow();},ask};
}
