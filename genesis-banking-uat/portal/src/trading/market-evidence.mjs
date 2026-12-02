// The index job (the bank owner: "go for the index job", and on the AG/AGi signal: "OK go ahead"). avis.land's press robot reads
// the AVIS Greens coins' market from the bank for the Global INDEX, all of it through the bank's own Ethereum node: the bank's
// reference price (AG and AGi at 1 CHF), each Uniswap pool of the coin with its price, the coin outside traders bought and sold
// there over the last day (our own addresses left out), and the coin's transfers over the last day.
import {locateUniswapPool,readUniswapPool,uniswapPair,outsideFlow,logsBetween,UNISWAP_BASES,UNISWAP_FEES,UNISWAP_QUOTES} from './uniswap-pool.mjs';
import {id} from 'ethers';

const DAY_BLOCKS=7200,TRANSFER=id('Transfer(address,address,uint256)');
let located={at:0,pools:null},cached={at:0,value:null},pending=null;
// Our own addresses: the institutions' Ethereum wallets and every robot's own addresses (e.g. a MetaMask). A customer's wallet
// held by the bank stays an outside trader.
async function ownAddresses(pool){
 const rows=(await pool.query(`SELECT lower(d.public_address) AS a FROM avis_core_v2.user_deposit_addresses d
  JOIN avis_core_v2.sovereign_users u USING(user_id) WHERE d.network='ETHEREUM' AND u.account_role='INSTITUTION'
  UNION SELECT unnest(own_addresses) FROM avis_core_v2.trading_robots`)).rows;
 return new Set(rows.map(r=>r.a));
}
// The coins' pools in every quote and fee tier Uniswap's app offers, looked up again every ten minutes.
async function pools(chain,now){
 if(located.pools&&now-located.at<600000)return located.pools;
 const out=[];
 for(const base of Object.keys(UNISWAP_BASES))for(const quote of Object.keys(UNISWAP_QUOTES))for(const fee of Object.keys(UNISWAP_FEES).map(Number)){
  const pool=await locateUniswapPool(chain,{base,quote,fee});if(pool)out.push({...pool,base,quote});
 }
 located={at:now,pools:out};return out;
}
async function build(core,now){
 const chain=core.chain,latest=Number(BigInt(await chain.request('ETHEREUM','eth_blockNumber'))),from=Math.max(0,latest-DAY_BLOCKS+1),own=await ownAddresses(core.pool);
 const found=await pools(chain,now),assets=[];
 for(const [asset,token] of Object.entries(UNISWAP_BASES)){
  const markets=[];
  for(const p of found.filter(p=>p.base===asset)){
   const reading=await readUniswapPool(chain,{version:p.version,ref:p.ref,fee:p.fee,base:asset,quote:p.quote});if(!reading)continue;
   const flow=await outsideFlow(chain,{version:p.version,ref:p.ref,pair:uniswapPair(asset,p.quote)},own,from,latest);
   markets.push({quote:p.quote,fee:p.fee,version:p.version,ref:p.ref,price:reading.mid,liquidity:reading.liquidity,block:reading.block,outside:flow});
  }
  const transfers=await logsBetween(chain,{address:token.address,topics:[TRANSFER]},from,latest);
  const volume=transfers.reduce((sum,log)=>sum+BigInt(log.data==='0x'?0:log.data),0n);
  assets.push({asset,reference:{currency:'CHF',price:1},pools:markets,
   transfers:{count:transfers.length,volume:Number(volume)/10**token.decimals,fromBlock:from,toBlock:latest}});
 }
 return {producer:'AVISPAY_BANK',source:'Ethereum node',generatedAt:new Date(now).toISOString(),block:latest,hours:24,assets};
}
// Read at most once a minute; an answer older than five minutes is not given out.
export async function marketEvidence(core,now=Date.now()){
 if(cached.value&&now-cached.at<60000)return cached.value;
 pending??=build(core,now).then(value=>{cached={at:now,value};return value;}).finally(()=>{pending=null;});
 try{return await pending;}catch(error){if(cached.value&&now-cached.at<300000)return cached.value;throw Object.assign(error,{code:error.code||'MARKET_EVIDENCE_READ'});}
}
export function resetMarketEvidence(){located={at:0,pools:null};cached={at:0,value:null};pending=null;}
