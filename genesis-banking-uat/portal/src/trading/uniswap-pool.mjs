// The bank owner: "First making an Uniswab pool at MetaMask ... and nautilus must trade our 3 coins". A W-effect robot watches
// the Uniswap pool of an AVIS Greens coin on Ethereum as the chain holds it, read through the bank's Ethereum connection: the
// pool's price less and plus its fee and the depth of a 0.5 % move give NautilusTrader a best bid and ask like an order book's.
// Step 4b (the owner: "go for 4b") swaps there from the bank's wallet at the order's price limit, never against our own liquidity.
import {AbiCoder,Interface,ZeroAddress,getAddress,keccak256} from 'ethers';
import {AVIS_GREEN_PORTFOLIO_TOKENS} from '../securities-portfolio.mjs';

const V3_FACTORY='0x1F98431c8aD98523631AE4a59f267346ea31F984',V4_STATE_VIEW='0x7fFE42C4a5DEeA5b0feC41C94C136Cf115597227';
// Each fee tier (hundredths of a basis point) with the tick spacing Uniswap's app gives a pool of that tier.
export const UNISWAP_FEES=Object.freeze({100:1,500:10,3000:60,10000:200});
// A v4 pool holds native ETH, a v3 pool wrapped ETH.
export const UNISWAP_QUOTES=Object.freeze({
 ETH:{v4:ZeroAddress,v3:'0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',decimals:18},
 USDC:{v4:'0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',v3:'0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',decimals:6},
 USDT:{v4:'0xdAC17F958D2ee523a2206206994597C13D831ec7',v3:'0xdAC17F958D2ee523a2206206994597C13D831ec7',decimals:6}});
// The registered AVIS Greens coins (18 decimals on Ethereum).
export const UNISWAP_BASES=Object.freeze(Object.fromEntries(AVIS_GREEN_PORTFOLIO_TOKENS.map(t=>[t.symbol,{address:getAddress(t.contract),decimals:18}])));
const abi=AbiCoder.defaultAbiCoder();
const factory=new Interface(['function getPool(address,address,uint24) view returns (address)']);
const v3Pool=new Interface(['function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16,uint16,uint16,uint8,bool)','function liquidity() view returns (uint128)']);
const stateView=new Interface(['function getSlot0(bytes32) view returns (uint160 sqrtPriceX96,int24 tick,uint24 protocolFee,uint24 lpFee)','function getLiquidity(bytes32) view returns (uint128)']);
const read=async(chain,to,iface,fn,args=[])=>iface.decodeFunctionResult(fn,await chain.request('ETHEREUM','eth_call',[{to,data:iface.encodeFunctionData(fn,args)},'latest']));

export function uniswapPair(base,quote){
 const b=UNISWAP_BASES[base],q=UNISWAP_QUOTES[quote];
 return b&&q?{base,quote,baseAddress:b.address,baseDecimals:b.decimals,quoteDecimals:q.decimals,quoteV4:q.v4,quoteV3:q.v3}:null;
}
// A v4 pool is named by the hash of its key; the standard pool of a tier has that tier's spacing and no hooks.
export function v4PoolId(a,b,fee){
 const [c0,c1]=BigInt(a)<BigInt(b)?[a,b]:[b,a];
 return keccak256(abi.encode(['address','address','uint24','int24','address'],[c0,c1,fee,UNISWAP_FEES[fee],ZeroAddress]));
}
// The pool Uniswap's app made for the pair and tier: v4 first, then v3; none yet answers null.
export async function locateUniswapPool(chain,{base,quote,fee}){
 const pair=uniswapPair(base,quote);
 if(!pair||!UNISWAP_FEES[fee])return null;
 const id=v4PoolId(pair.baseAddress,pair.quoteV4,fee);
 if((await read(chain,V4_STATE_VIEW,stateView,'getSlot0',[id])).sqrtPriceX96>0n)return {version:4,ref:id,fee};
 const [pool]=await read(chain,V3_FACTORY,factory,'getPool',[pair.baseAddress,pair.quoteV3,fee]);
 return pool!==ZeroAddress?{version:3,ref:pool.toLowerCase(),fee}:null;
}
// NautilusTrader takes at most nine decimals.
const nine=n=>Number.isFinite(n)?Number(n.toFixed(9)):0;
// Price of the coin in the quote currency from the pool's square-root price, and the coin amounts a 0.5 % move takes on
// each side from the liquidity in the current range.
export function uniswapQuote({sqrtPriceX96,liquidity,fee,baseIsToken0,baseDecimals,quoteDecimals}){
 const root=Number(sqrtPriceX96)/2**96,L=Number(liquidity),scale=10**(baseDecimals-quoteDecimals),up=Math.sqrt(1.005),down=Math.sqrt(0.995);
 if(!(root>0))return null;
 const mid=baseIsToken0?root*root*scale:scale/(root*root),spread=Number(fee)/1e6;
 const [sell,buy]=baseIsToken0?[L*(1/(root*down)-1/root),L*(1/root-1/(root*up))]:[L*(root*up-root),L*(root-root*down)];
 return {mid,bid:nine(mid*(1-spread)),ask:nine(mid*(1+spread)),bidSize:nine(sell/10**baseDecimals),askSize:nine(buy/10**baseDecimals)};
}
export async function readUniswapPool(chain,{version,ref,fee,base,quote}){
 const pair=uniswapPair(base,quote);
 if(!pair||![3,4].includes(Number(version)))return null;
 const [slot,[liquidity],block]=await Promise.all(Number(version)===4
  ?[read(chain,V4_STATE_VIEW,stateView,'getSlot0',[ref]),read(chain,V4_STATE_VIEW,stateView,'getLiquidity',[ref]),chain.request('ETHEREUM','eth_blockNumber')]
  :[read(chain,ref,v3Pool,'slot0'),read(chain,ref,v3Pool,'liquidity'),chain.request('ETHEREUM','eth_blockNumber')]);
 const quoteAddress=Number(version)===4?pair.quoteV4:pair.quoteV3;
 const q=uniswapQuote({sqrtPriceX96:slot.sqrtPriceX96,liquidity,fee,baseIsToken0:BigInt(pair.baseAddress)<BigInt(quoteAddress),baseDecimals:pair.baseDecimals,quoteDecimals:pair.quoteDecimals});
 return q&&{...q,version:Number(version),tick:Number(slot.tick),liquidity:liquidity.toString(),block:Number(BigInt(block)),signature:[slot.sqrtPriceX96,liquidity].join(':')};
}

// Step 4b: the contracts Uniswap's own app swaps and holds positions with on Ethereum.
const SWAP_ROUTER='0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45',V3_POSITIONS='0xC36442b4a4522E871399CD717aBDD847Ab11FE88',
 POOL_MANAGER='0x000000000004444c5dc75cB358380D2e3dE08A90',V4_POSITIONS='0xbD216513d74C8cf14cf4747E6AaA6420FF64ee9e',
 UNIVERSAL_ROUTER='0x66a9893cC07D91D95644AEDD05D03f95e1dBA8Af',PERMIT2='0x000000000022D473030F116dDEE9F6B43aC78BA3',
 V4_FIRST_BLOCK=21600000,MAX=2n**256n-1n,MAX160=2n**160n-1n;
const erc20=new Interface(['function approve(address,uint256) returns (bool)','function allowance(address,address) view returns (uint256)']);
const permit2=new Interface(['function approve(address token,address spender,uint160 amount,uint48 expiration)','function allowance(address,address,address) view returns (uint160 amount,uint48 expiration,uint48 nonce)']);
const swapRouter=new Interface(['function multicall(uint256 deadline,bytes[] data) payable returns (bytes[])','function exactInputSingle(tuple(address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96)) payable returns (uint256)','function unwrapWETH9(uint256 amountMinimum,address recipient) payable']);
const universalRouter=new Interface(['function execute(bytes commands,bytes[] inputs,uint256 deadline) payable']);
const positions3=new Interface(['function balanceOf(address) view returns (uint256)','function tokenOfOwnerByIndex(address,uint256) view returns (uint256)','function positions(uint256) view returns (uint96,address,address token0,address token1,uint24 fee,int24 tickLower,int24 tickUpper,uint128 liquidity,uint256,uint256,uint128,uint128)']);
const positions4=new Interface(['function ownerOf(uint256) view returns (address)']);
const events3=new Interface(['event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)']);
const events4=new Interface(['event Swap(bytes32 indexed id,address indexed sender,int128 amount0,int128 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick,uint24 fee)','event ModifyLiquidity(bytes32 indexed id,address indexed sender,int24 tickLower,int24 tickUpper,int256 liquidityDelta,bytes32 salt)','event Initialize(bytes32 indexed id,address indexed currency0,address indexed currency1,uint24 fee,int24 tickSpacing,address hooks,uint160 sqrtPriceX96,int24 tick)']);
const SWAP3=events3.getEvent('Swap').topicHash,SWAP4=events4.getEvent('Swap').topicHash,MODIFY=events4.getEvent('ModifyLiquidity').topicHash,INITIALIZE=events4.getEvent('Initialize').topicHash;
const hex=n=>'0x'+n.toString(16),latestBlock=async chain=>Number(BigInt(await chain.request('ETHEREUM','eth_blockNumber')));
// The pool's two tokens in its own order (the lower address first).
const tokensOf=(pair,version)=>{const quote=version===4?pair.quoteV4:pair.quoteV3;return BigInt(pair.baseAddress)<BigInt(quote)?[pair.baseAddress,quote]:[quote,pair.baseAddress];};
// Logs over a block range in steps the node accepts (a quarter of the step after a refusal).
export async function logsBetween(chain,filter,from,to,step=50000){
 const out=[];
 while(from<=to){const end=Math.min(to,from+step-1);let logs;
  try{logs=await chain.request('ETHEREUM','eth_getLogs',[{...filter,fromBlock:hex(from),toBlock:hex(end)}]);}catch(e){if(step>1000){step=Math.floor(step/4);continue;}throw e;}
  out.push(...logs);from=end+1;}
 return out;
}
// The block a v4 pool began (its Initialize), searched back from the newest block: its positions are read from there on.
export async function uniswapPoolStart(chain,ref){
 let to=await latestBlock(chain),step=50000;
 while(to>=V4_FIRST_BLOCK){const from=Math.max(V4_FIRST_BLOCK,to-step+1);let logs;
  try{logs=await chain.request('ETHEREUM','eth_getLogs',[{address:POOL_MANAGER,fromBlock:hex(from),toBlock:hex(to),topics:[INITIALIZE,ref]}]);}catch(e){if(step>1000){step=Math.floor(step/4);continue;}throw e;}
  if(logs.length)return Number(BigInt(logs[0].blockNumber));to=from-1;}
 return null;
}
// Every live position our own addresses hold in the pool, with its tick range. Uniswap's app keeps a position as an NFT: v3
// lists an owner's NFTs; a v4 pool's ModifyLiquidity events since its start name every position (the NFT's number is the salt).
// Not known yet (a v4 pool whose start is still being searched): null.
const v4Positions=new Map();
export async function ownPoolPositions(chain,{version,ref,pair,fee,start},own){
 const mine=new Set([...own].map(a=>a.toLowerCase())),out=[];
 if(version===3){
  const [t0,t1]=tokensOf(pair,3).map(a=>a.toLowerCase());
  for(const owner of mine){const [count]=await read(chain,V3_POSITIONS,positions3,'balanceOf',[owner]);
   for(let i=0n;i<count&&i<200n;i++){const [token]=await read(chain,V3_POSITIONS,positions3,'tokenOfOwnerByIndex',[owner,i]),p=await read(chain,V3_POSITIONS,positions3,'positions',[token]);
    if(p.token0.toLowerCase()===t0&&p.token1.toLowerCase()===t1&&Number(p.fee)===Number(fee)&&p.liquidity>0n)out.push({owner,tickLower:Number(p.tickLower),tickUpper:Number(p.tickUpper)});}}
  return out;
 }
 if(!start)return null;
 const seen=v4Positions.get(ref)||{block:start-1,positions:new Map()},positions=new Map([...seen.positions].map(([k,p])=>[k,{...p}])),latest=await latestBlock(chain);
 for(const log of await logsBetween(chain,{address:POOL_MANAGER,topics:[MODIFY,ref]},seen.block+1,latest)){
  const e=events4.parseLog(log),key=[e.args.sender,e.args.tickLower,e.args.tickUpper,e.args.salt].join(':').toLowerCase();
  const p=positions.get(key)||{sender:e.args.sender.toLowerCase(),tickLower:Number(e.args.tickLower),tickUpper:Number(e.args.tickUpper),salt:e.args.salt,liquidity:0n};
  p.liquidity+=e.args.liquidityDelta;positions.set(key,p);
 }
 v4Positions.set(ref,{block:latest,positions});
 for(const p of positions.values()){if(p.liquidity<=0n)continue;let owner=p.sender;
  if(owner===V4_POSITIONS.toLowerCase()){try{owner=(await read(chain,V4_POSITIONS,positions4,'ownerOf',[BigInt(p.salt)]))[0].toLowerCase();}catch{continue;}}
  if(mine.has(owner))out.push({owner,tickLower:p.tickLower,tickUpper:p.tickUpper});}
 return out;
}
// The tick of a price (quote per coin) in the pool's own terms: token1 per token0 in their smallest units.
export function priceTick(price,pair,version){
 const baseIsToken0=tokensOf(pair,version)[0]===pair.baseAddress,raw=baseIsToken0?price*10**(pair.quoteDecimals-pair.baseDecimals):10**(pair.baseDecimals-pair.quoteDecimals)/price;
 return Math.floor(Math.log(raw)/Math.log(1.0001));
}
// The swap: an exact amount in for at least the amount the order's price gives, before the deadline. v3 goes through Uniswap's
// SwapRouter02 (ETH wrapped and unwrapped on the way), v4 through its Universal Router: swap, pay in, take out.
export function uniswapSwap({version,fee,pair,side,amountIn,minOut,wallet,deadline}){
 const buy=side==='BUY',[c0,c1]=tokensOf(pair,version),quote=version===4?pair.quoteV4:pair.quoteV3,tokenIn=buy?quote:pair.baseAddress,tokenOut=buy?pair.baseAddress:quote;
 if(version===4){
  const params=[abi.encode(['tuple(tuple(address,address,uint24,int24,address),bool,uint128,uint128,bytes)'],[[[c0,c1,fee,UNISWAP_FEES[fee],ZeroAddress],tokenIn===c0,amountIn,minOut,'0x']]),
   abi.encode(['address','uint256'],[tokenIn,amountIn]),abi.encode(['address','uint256'],[tokenOut,minOut])];
  // V4_SWAP with SWAP_EXACT_IN_SINGLE, SETTLE_ALL and TAKE_ALL.
  return {to:UNIVERSAL_ROUTER,data:universalRouter.encodeFunctionData('execute',['0x10',[abi.encode(['bytes','bytes[]'],['0x060c0f',params])],deadline]),value:tokenIn===ZeroAddress?amountIn:0n};
 }
 const eth=pair.quote==='ETH',unwrap=!buy&&eth,swap=swapRouter.encodeFunctionData('exactInputSingle',[[tokenIn,tokenOut,fee,unwrap?'0x0000000000000000000000000000000000000002':wallet,amountIn,minOut,0]]);
 return {to:SWAP_ROUTER,data:swapRouter.encodeFunctionData('multicall',[deadline,unwrap?[swap,swapRouter.encodeFunctionData('unwrapWETH9',[minOut,wallet])]:[swap]]),value:buy&&eth?amountIn:0n};
}
// What the wallet still has to allow before it swaps, as Uniswap's app asks it: v3 lets the router take the coin, v4 lets Permit2
// take it and the Universal Router use Permit2 (renewed a day before it ends). ETH needs none.
export async function uniswapApprovals(chain,{version,pair},wallet,now=Date.now()){
 const out=[],quote=version===4?pair.quoteV4:pair.quoteV3,tokens=[pair.baseAddress,...(pair.quote==='ETH'?[]:[quote])];
 const allow=async(token,spender)=>{const [current]=await read(chain,token,erc20,'allowance',[wallet,spender]);if(current>=MAX/2n)return;
  // USDT changes an allowance only from or to zero.
  if(current>0n)out.push({to:token,data:erc20.encodeFunctionData('approve',[spender,0n])});
  out.push({to:token,data:erc20.encodeFunctionData('approve',[spender,MAX])});};
 for(const token of tokens){
  if(version===3){await allow(token,SWAP_ROUTER);continue;}
  await allow(token,PERMIT2);
  const p=await read(chain,PERMIT2,permit2,'allowance',[wallet,token,UNIVERSAL_ROUTER]);
  if(p.amount<MAX160/2n||Number(p.expiration)<now/1000+86400)out.push({to:PERMIT2,data:permit2.encodeFunctionData('approve',[token,UNIVERSAL_ROUTER,MAX160,Math.floor(now/1000)+30*86400])});
 }
 return out;
}
// A swap of the pool as its trader saw it: coin and quote taken out (positive) or paid in (negative). A v3 pool counts from its
// own side, v4 from the trader's.
export function swapAmounts(log,{version,ref,pair}){
 const v4=version===4,topics=log.topics||[];
 if(v4?String(log.address).toLowerCase()!==POOL_MANAGER.toLowerCase()||topics[0]!==SWAP4||String(topics[1]).toLowerCase()!==ref:String(log.address).toLowerCase()!==ref||topics[0]!==SWAP3)return null;
 const e=(v4?events4:events3).parseLog(log),sign=v4?1n:-1n,base0=tokensOf(pair,version)[0]===pair.baseAddress;
 return {base:(base0?e.args.amount0:e.args.amount1)*sign,quote:(base0?e.args.amount1:e.args.amount0)*sign};
}
// The coin outside traders bought from and sold into the pool over these blocks (the newest swaps up to the limit): swaps sent
// from one of our own addresses do not count.
export async function outsideFlow(chain,pool,own,from,to,limit=200){
 const logs=(await logsBetween(chain,pool.version===4?{address:POOL_MANAGER,topics:[SWAP4,pool.ref]}:{address:pool.ref,topics:[SWAP3]},from,to)).slice(-limit);
 let bought=0n,sold=0n,swaps=0;
 for(const log of logs){const a=swapAmounts(log,pool);if(!a||!a.base)continue;
  const tx=await chain.request('ETHEREUM','eth_getTransactionByHash',[log.transactionHash]);if(!tx||own.has(String(tx.from).toLowerCase()))continue;swaps++;if(a.base>0n)bought+=a.base;else sold-=a.base;}
 const unit=10**pool.pair.baseDecimals;return {bought:Number(bought)/unit,sold:Number(sold)/unit,swaps};
}
// Coin outside traders sold into the pool over these blocks, NautilusTrader's sell volume: swaps sent from one of our own
// addresses do not count (the newest 50 swaps of a reading at most).
export async function outsideSellVolume(chain,pool,own,from,to){
 const logs=(await logsBetween(chain,pool.version===4?{address:POOL_MANAGER,topics:[SWAP4,pool.ref]}:{address:pool.ref,topics:[SWAP3]},from,to)).slice(-50);
 let sold=0n;
 for(const log of logs){const a=swapAmounts(log,pool);if(!a||a.base>=0n)continue;
  const tx=await chain.request('ETHEREUM','eth_getTransactionByHash',[log.transactionHash]);if(!tx||own.has(String(tx.from).toLowerCase()))continue;sold-=a.base;}
 return Number(sold)/10**pool.pair.baseDecimals;
}
