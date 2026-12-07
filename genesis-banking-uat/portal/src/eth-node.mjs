// The bank owner: "We agreed mounting that at the ISO20022 last page" (the FinTerminal's, public/fin-node.mjs) and, for the
// node, "The address must be a dedicated URL". GENESIS's own Ethereum node (genesis-banking-uat/azure/eth-node.py) answers on
// its own name, known only inside the bank's network. The bank asks it how far it is and a purchase's gas price, and gives it the
// reports of the AG movements (src/node-reports.mjs).
export const ETH_NODE_URL='http://eth-node.genesis.internal:8545';
const CALLS=[['eth_syncing',[]],['eth_blockNumber',[]],['net_peerCount',[]],['eth_getBlockByNumber',['latest',false]]];
// Mainnet makes a block every 12 seconds: a node whose newest block is older than this is behind, whatever it says.
export const ETH_NODE_STALE_MS=5*60*1000;
const quantity=value=>typeof value==='string'&&/^0x(?:0|[1-9a-f][0-9a-f]{0,12})$/i.test(value)?Number.parseInt(value,16):null;
const time=seconds=>seconds>0?new Date(seconds*1000).toISOString():null;
async function bounded(response,limit){
 const chunks=[];let size=0;
 for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('ETH_NODE_ANSWER');chunks.push(chunk);}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
// The bank owner: "There must be a refresh button" - its question (fresh) asks the node again once the last answer is 5 seconds
// old; sooner, it gets that answer, so taps never press on the node.
export const ETH_NODE_FRESH_MS=5000;
// One answer for every reader within 30 seconds, so a page left open never presses on the node.
export function createEthNodeStatus({url=ETH_NODE_URL,fetcher=fetch,now=()=>Date.now(),cacheMs=30000,timeoutMs=4000}={}){
 let cached=null,pending=null;
 async function read(){
  const checkedAt=new Date(now()).toISOString();
  try{
   const response=await fetcher(url,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},redirect:'error',
    body:JSON.stringify(CALLS.map(([method,params],id)=>({jsonrpc:'2.0',id,method,params}))),signal:AbortSignal.timeout(timeoutMs)});
   if(!response.ok)throw Error('ETH_NODE_HTTP');
   const answers=await bounded(response,1<<20);
   if(!Array.isArray(answers))throw Error('ETH_NODE_ANSWER');
   const result=id=>answers.find(item=>item?.id===id&&!item.error)?.result;
   const syncing=result(0),block=quantity(result(1)),peers=quantity(result(2)),latestBlockAt=time(quantity(result(3)?.timestamp));
   if(block===null)throw Error('ETH_NODE_ANSWER');
   if(syncing&&typeof syncing==='object')
    return {state:'syncing',block:quantity(syncing.currentBlock),highest:quantity(syncing.highestBlock),peers,latestBlockAt,checkedAt};
   if(syncing!==false)throw Error('ETH_NODE_ANSWER');
   if(!block)return {state:'starting',block:0,peers,latestBlockAt:null,checkedAt};
   return {state:latestBlockAt&&now()-Date.parse(latestBlockAt)<=ETH_NODE_STALE_MS?'synced':'behind',block,peers,latestBlockAt,checkedAt};
  }catch{return {state:'unreachable',checkedAt};}
 }
 return function status({fresh=false}={}){
  if(cached&&now()-cached.at<(fresh?ETH_NODE_FRESH_MS:cacheMs))return Promise.resolve(cached.value);
  return pending??=read().then(value=>{cached={at:now(),value};return value;}).finally(()=>{pending=null;});
 };
}
// One question to the node, answered or thrown; `refused` carries the node's own word when it answers with a refusal.
export async function ethNodeRequest(method,params=[],{url=ETH_NODE_URL,fetcher=fetch,timeoutMs=8000}={}){
 const response=await fetcher(url,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},redirect:'error',
  body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(timeoutMs)});
 if(!response.ok)throw Error('ETH_NODE_HTTP');
 const answer=await bounded(response,1<<20);
 if(answer?.error)throw Object.assign(Error('ETH_NODE_REFUSED'),{refused:String(answer.error.message||'').slice(0,160)});
 return answer?.result;
}
// The gas price the bank's own node asks now (eth_gasPrice, in wei) - the bank owner, on a purchase's gas fee: "Live from our node".
export async function ethNodeGasPrice({url=ETH_NODE_URL,fetcher=fetch,timeoutMs=4000}={}){
 const response=await fetcher(url,{method:'POST',headers:{'content-type':'application/json',accept:'application/json'},redirect:'error',
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'eth_gasPrice',params:[]}),signal:AbortSignal.timeout(timeoutMs)});
 if(!response.ok)throw Error('ETH_NODE_HTTP');
 const price=(await bounded(response,1<<16))?.result;
 if(typeof price!=='string'||!/^0x[0-9a-f]{1,20}$/i.test(price)||!BigInt(price))throw Error('ETH_NODE_ANSWER');
 return BigInt(price);
}
