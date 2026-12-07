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
// The bank owner: "You will now start automatically reporting each movement internally end externally where is AG involved to our
// node": under the node's line, the reports (src/node-reports.mjs) - how many the node has, the register's address with the Ether
// it holds for the chain's fees, and each movement with its units ("no cash amount but unit amounts"), the coin's price in Swiss
// francs ("we report what is the pricing of the AGs in Swiss francs") and the block that holds its report. Asked with the node's line.
const amount=value=>Number(value).toLocaleString('de-DE',{maximumFractionDigits:4});
const typeWords=type=>{const words=String(type||'').toLowerCase().replaceAll('_',' ');return words.charAt(0).toUpperCase()+words.slice(1);};
export function reportCells(report,day=value=>value){
 return ['#'+report.no,day(report.bookedAt),typeWords(report.type),amount(report.amount)+' '+report.coin,'at '+amount(report.price)+' CHF',
  report.kind==='EXTERNAL'?'on the chain':'in the bank',report.status==='REGISTERED'?'block '+number(Number(report.block)):report.status==='SENT'?'sent':'waiting'];
}
export function reportsHead(answer){
 return ['AG and AGi reports',answer.registered+' on the node',answer.sent+' sent',answer.waiting+' waiting',answer.address?'register '+answer.address:'',
  answer.gas==null?'':'gas '+Number(answer.gas).toLocaleString('de-DE',{maximumFractionDigits:6})+' ETH'].filter(Boolean).join(' · ');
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
 const reports=box.querySelector('[data-fin-node-reports]'),head=reports?.querySelector('[data-fin-node-reports-head]'),list=reports?.querySelector('[data-fin-node-reports-list]');
 const day=value=>value?new Date(value).toLocaleString('de-DE',{dateStyle:'short',timeStyle:'short'}):'';
 function paintReports(answer){
  if(!Array.isArray(answer?.rows))return;
  reports.hidden=false;head.textContent=reportsHead(answer);
  list.replaceChildren(...answer.rows.map(report=>{
   const row=root.createElement('li');row.dataset.status=report.status;
   for(const text of reportCells(report,day)){const cell=root.createElement('span');cell.textContent=text;row.append(cell);}
   if(report.txHash){const hash=root.createElement('code');hash.textContent=report.txHash;row.append(hash);}
   return row;
  }));
 }
 // A list that could not be read leaves the one shown as it is.
 const askReports=()=>{if(head&&list)void Promise.resolve().then(()=>request('GET','/api/fin-terminal/node/reports')).then(paintReports).catch(()=>{});};
 box.querySelector('[data-fin-node-refresh]')?.addEventListener('click',()=>{void ask(true);askReports();});
 // Only while the last page is the one shown and the window is in view.
 function follow(){
  view.clearInterval(timer);timer=0;
  const shown=!page.hidden&&root.visibilityState!=='hidden';art?.run(shown);if(!shown)return;
  void ask();askReports();timer=view.setInterval(()=>{void ask();askReports();},EVERY);
 }
 return {start(){new view.MutationObserver(follow).observe(page,{attributes:true,attributeFilter:['hidden']});root.addEventListener('visibilitychange',follow);follow();},ask};
}
