// The bank owner: "First making an Uniswab pool at MetaMask ... and nautilus must trade our 3 coins". A W-effect robot watches
// the Uniswap pool of an AVIS Greens coin on Ethereum as the chain holds it, read through the bank's Ethereum connection: the
// pool's price less and plus its fee and the depth of a 0.5 % move give NautilusTrader a best bid and ask like an order book's.
// Reading only; a swap is a separate, later step.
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
 return q&&{...q,version:Number(version),liquidity:liquidity.toString(),block:Number(BigInt(block)),signature:[slot.sqrtPriceX96,liquidity].join(':')};
}
