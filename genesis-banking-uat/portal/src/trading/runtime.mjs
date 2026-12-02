import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {LiveMarketFeed} from './live-market.mjs';
import {readCoinApiIndexResearch} from './coinapi-index-research.mjs';
import {readUniswapPool,uniswapPoolStart,outsideSellVolume,uniswapPair} from './uniswap-pool.mjs';
export const engineStatus={engine:'NautilusTrader',version:'1.231.0',ready:false};
const actor={id:'system:w-effect-robot',admin:true};
export class TradingRuntime {
 constructor(core,{python=process.env.AVIS_TRADING_PYTHON||'python3',fetcher=fetch,WebSocketClass=WebSocket}={}){this.core=core;this.python=python;this.fetcher=fetcher;this.liveMarkets=core.liveMarkets||new LiveMarketFeed({env:core.secretEnv||process.env,WebSocketClass});this.ownsLiveMarkets=!core.liveMarkets;this.configs=[];this.marketSubscriptions=new Map();this.avisBooks=new Map();this.ticks=new Map();this.states=new Map();this.busy=false;this.processing=new Set();this.stopped=false;this.lastBenchmarkReadAt=0;this.uniswapSeen=new Map();this.uniswapBlocks=new Map();this.poolStarts=new Map();}
 startEmsAudit(){
  // The worker can restart every five seconds; the audit cadence must not.
  if(!this.auditTimer&&typeof this.core.auditEms==='function'){
   void this.refreshEmsAudit();
   this.auditTimer=setInterval(()=>{void this.refreshEmsAudit();},60000);
   this.auditTimer.unref?.();
  }
 }
 start(){if(this.stopped)return this;clearInterval(this.timer);this.startEmsAudit();this.child=spawn(this.python,[new URL('../../trading/worker.py',import.meta.url).pathname],{stdio:['pipe','pipe','pipe']});const lines=createInterface({input:this.child.stdout});lines.on('line',line=>{if(this.stopped||line.length>100000)return;try{const v=JSON.parse(line);if(v.type==='READY'){this.ready=v;Object.assign(engineStatus,{ready:true,version:v.version,startedAt:new Date().toISOString()});void this.refresh();}if(v.type==='ORDER')void this.execute(v);if(v.type==='STATE'&&Number.isFinite(v.stopPrice)&&Number.isFinite(v.peakPrice))this.states.set(v.robotId,v);}catch{}});this.child.stderr.on('data',()=>{});this.child.on('error',()=>this.log('ROBOT_PROCESS_START'));this.child.on('exit',()=>{this.ready=null;engineStatus.ready=false;if(!this.stopped)this.restart=setTimeout(()=>this.start(),5000);});this.timer=setInterval(()=>{void this.refresh();},10000);this.timer.unref();void this.refresh();return this;}
 send(v){if(!this.stopped&&this.ready&&this.child?.stdin.writable&&this.child.stdin.writableLength<1000000)this.child.stdin.write(JSON.stringify(v)+'\n');}
 log(code){console.error(JSON.stringify({operation:'W_EFFECT_ROBOT',code}));}
 settings(r){return {id:r.robot_id,version:r.version,enabled:r.enabled&&r.test_reviewed===true&&r.wallet_selection_allowed!==false,priceMultiplier:r.quote_basis==='PERCENT'?Number(r.denomination)/100:1,symbol:r.symbol,venue:r.venue,indexId:r.index_id,maxNotional:r.max_notional,minimumIndex:r.minimum_index,trailingBps:r.trailing_bps,priceTick:r.price_tick,quantityStep:r.quantity_step,positionQuantity:r.position_quantity,stopPrice:r.stop_price,peakPrice:r.peak_price};}
 async refresh(){if(this.busy||this.stopped)return;this.busy=true;try{
  for(const [id,state]of this.states){if(this.stopped)return;await this.core.pool.query('UPDATE avis_core_v2.trading_robots SET stop_price=GREATEST(stop_price,$2),peak_price=GREATEST(peak_price,$3) WHERE robot_id=$1 AND position_quantity>0',[id,state.stopPrice,state.peakPrice]);this.states.delete(id);}
  if(this.stopped)return;
  this.configs=(await this.core.pool.query('SELECT r.*,s.quote_basis,s.denomination FROM avis_core_v2.trading_robots r LEFT JOIN avis_core_v2.portfolio_securities s USING(security_id) WHERE enabled OR position_quantity>0 OR venue=\'UNISWAP\'')).rows;
  if(this.stopped)return;
  for(const robot of this.configs){robot.test_reviewed=await this.core.tradingTestReviewed(this.core.pool,robot);if(this.stopped)return;robot.wallet_selection_allowed=typeof this.core.robotWalletAllowance==='function'?(await this.core.robotWalletAllowance(robot)).allowed:true;if(this.stopped)return;}
  this.send({type:'CONFIG',robots:this.configs.map(r=>this.settings(r))});
  // The trading panel's status line: which provider the prices come from (the index job).
  if(typeof this.liveMarkets.status==='function')engineStatus.prices=this.liveMarkets.status();
  this.syncMarkets();
  await this.refreshIndex();
  if(this.stopped)return;
  await this.refreshEventAdvice();
  await this.refreshCoinApiBenchmarks();
  if(this.stopped)return;
  if(this.configs.length){
   for(const r of this.configs.filter(r=>r.venue==='AVIS')){if(this.stopped)return;await this.avisTick(r);}
   for(const r of this.configs.filter(r=>r.venue==='UNISWAP')){if(this.stopped)return;await this.uniswapTick(r);}
  }
  // Step 4b: a Uniswap robot's approvals are booked (their gas) once confirmed, as its swaps are with their orders.
  if(typeof this.core.settleRobotTx==='function')for(const t of (await this.core.pool.query("SELECT * FROM avis_core_v2.trading_robot_chain_txs WHERE kind='APPROVE' AND status IN ('SIGNED','SUBMITTED') ORDER BY created_at LIMIT 10")).rows){if(this.stopped)return;try{await this.core.settleRobotTx(actor,t);}catch(e){this.log(e.code||e.message||'ROBOT_APPROVAL');}}
  if(this.stopped)return;const pending=(await this.core.pool.query("SELECT id FROM avis_core_v2.trading_robot_orders WHERE status IN('CREATED','DISPATCHING','ACKNOWLEDGED') ORDER BY created_at LIMIT 20")).rows;for(const o of pending){if(this.stopped)return;await this.executeStored(o.id);}for(const r of this.configs){if(this.stopped)return;if(!(await this.core.pool.query("SELECT 1 FROM avis_core_v2.trading_robot_orders WHERE robot_id=$1 AND status IN('CREATED','DISPATCHING','ACKNOWLEDGED')",[r.robot_id])).rows.length)await this.ack(r.robot_id);}
 }catch(e){this.log(e.code||e.message||'REFRESH');}finally{this.busy=false;}}
 async refreshEmsAudit(){
  if(this.stopped||this.auditInFlight)return;
  this.auditInFlight=true;
  try{const evidence=await this.core.auditEms();if(!this.stopped)engineStatus.emsAudit=evidence;}
  catch{if(!this.stopped)engineStatus.emsAudit={provider:'CoinAPI EMS',verified:false,executionVerified:false,code:'EMS_TRANSPORT',checkedAt:new Date().toISOString()};}
  finally{this.auditInFlight=false;}
 }
 async refreshIndex(){
  try{const response=await this.fetcher('https://avis.land/press/api/index',{signal:AbortSignal.timeout(5000),redirect:'error'});if(!response.ok){engineStatus.indexError='INDEX_HTTP_'+response.status;return;}const index=await response.json(),age=Date.now()-Date.parse(index.generatedAt);
   if(index.producer!=='AVIS_PRESS_ROBOT'||index.schemaVersion!==1||!Array.isArray(index.indices)||!/^[a-f0-9]{64}$/.test(index.sequence)||!Number.isFinite(age)||age<0||age>180000){engineStatus.indexError='INDEX_STALE';return;}
   engineStatus.indexError=null;
   engineStatus.indexReceipt={producer:'AVIS_W_EFFECT_ROBOT',source:'AVIS_PRESS_ROBOT',sequence:index.sequence,generatedAt:index.generatedAt,receivedAt:new Date().toISOString()};
   for(const r of this.configs){const row=index.indices.find(i=>i.instrumentId===r.index_id),snapshot=row&&index.collectionEnabled!==false?{...row,sequence:index.sequence,generatedAt:index.generatedAt}:null;
    await this.core.pool.query('UPDATE avis_core_v2.trading_robots SET last_index=$2 WHERE robot_id=$1',[r.robot_id,snapshot?JSON.stringify(snapshot):null]);
    this.send({type:'INDEX',robotId:r.robot_id,index:snapshot?{...snapshot,generatedAtMs:Date.parse(index.generatedAt),validUntilMs:Date.parse(row.validUntil)}:null});
   }
  }catch{engineStatus.indexError='PRESS_INDEX_READ';this.log('PRESS_INDEX_READ');}
 }
 async refreshCoinApiBenchmarks(){
  if(!this.configs.length||Date.now()-this.lastBenchmarkReadAt<60000)return;
  this.lastBenchmarkReadAt=Date.now();
  try{
   const report=await readCoinApiIndexResearch(this.core.pool,this.core.secretEnv||process.env);
   for(const r of this.configs){
    const exactId='IDX_REFRATE_PRIMKT_'+String(r.base_asset||'').toUpperCase()+'_USD';
    const source=report.indices.find(row=>row.indexId===exactId&&row.fresh&&row.value!==null);
    const context=source?{provider:'CoinAPI Indexes API',indexId:source.indexId,value:source.value,sourceAt:source.sourceAt,
     benchmarkOnly:true,historyDays:source.history.length}:null;
    this.send({type:'MARKET_CONTEXT',robotId:r.robot_id,context});
   }
  }catch(error){this.log(error.message||'COINAPI_INDEX_CONTEXT');}
 }
 async refreshEventAdvice(){
  if(!this.configs.length)return;
  try{const advice=await this.core.robotIndexAdvice(actor,this.configs.map(r=>r.robot_id));
   for(const r of this.configs){const candidates=advice[r.robot_id]||[];await this.core.pool.query('UPDATE avis_core_v2.trading_robots SET last_event_advice=$2 WHERE robot_id=$1 AND version=$3',[r.robot_id,JSON.stringify(candidates),r.version]);this.send({type:'EVENT_ADVICE',robotId:r.robot_id,candidates});}
  }catch{for(const r of this.configs)this.send({type:'EVENT_ADVICE',robotId:r.robot_id,candidates:[]});this.log('INDEX_EVENT_ADVICE_READ');}
 }
 syncMarkets(){
  if(this.stopped)return;
  for(const id of this.avisBooks.keys())if(!this.configs.some(r=>r.robot_id===id&&r.venue==='AVIS'))this.avisBooks.delete(id);
  const signature=r=>[r.venue,r.symbol,r.base_asset,r.quote_asset].join(':'),wanted=new Map(this.configs.filter(r=>r.venue==='BINANCE').map(r=>[r.robot_id,r]));
  for(const[id,subscription]of this.marketSubscriptions){if(!wanted.has(id)||subscription.signature!==signature(wanted.get(id))){subscription.unsubscribe();this.marketSubscriptions.delete(id);}}
  for(const[id,robot]of wanted){if(this.marketSubscriptions.has(id))continue;const expected=signature(robot),subscription={signature:expected,unsubscribe:()=>{}};this.marketSubscriptions.set(id,subscription);
   try{subscription.unsubscribe=this.liveMarkets.subscribe(robot,tick=>{
    const current=this.configs.find(r=>r.robot_id===id);if(this.stopped||this.marketSubscriptions.get(id)!==subscription||!current||signature(current)!==expected)return;
    this.send({type:'TICK',robotId:id,tick});this.ticks.set(id,Date.now());
   });}catch(error){if(this.marketSubscriptions.get(id)===subscription)this.marketSubscriptions.delete(id);throw error;}
  }
 }
 async avisTick(r){
  if(this.stopped)return;const book=await this.core.liveOrderBook(r,new Date().toISOString());if(this.stopped)return;
  const bid=book.bids[0],ask=book.asks[0];if(!bid||!ask||Number(bid.price)>Number(ask.price)){this.avisBooks.delete(r.robot_id);return;}
  const signature=JSON.stringify({bid,ask,lots:book.lots.filter(l=>l.reservationConsistent&&((l.side==='BUY'&&Number(l.price)===Number(bid.price))||(l.side==='SELL'&&Number(l.price)===Number(ask.price)))).map(l=>[l.orderId,l.quantity,l.price])});
  const previous=this.avisBooks.get(r.robot_id);if(previous?.signature===signature)return;
  const receivedAt=Date.now(),sold=previous?(await this.core.pool.query("SELECT COALESCE(sum(quantity),0)::text AS qty FROM avis_core_v2.securities_orders WHERE security_id=$1 AND side='SELL' AND status='FILLED' AND executed_at>$2 AND executed_at<=$3",[r.security_id,new Date(previous.receivedAt),new Date(receivedAt)])).rows[0]:{qty:'0'};if(this.stopped)return;
  this.avisBooks.set(r.robot_id,{signature,receivedAt});this.ticks.set(r.robot_id,receivedAt);
  this.send({type:'TICK',robotId:r.robot_id,tick:{tsMicros:receivedAt*1000,bid:Number(bid.price),ask:Number(ask.price),bidSize:Number(bid.quantity),askSize:Number(ask.quantity),sellVolume:Number(sold.qty)}});
 }
 // The bank owner: "nautilus must trade our 3 coins". A Uniswap robot's pool as the chain holds it now: a new price or depth is
 // a new tick for NautilusTrader, and the last reading is kept with the robot for the live view (at least once a minute).
 // A v4 pool's start is searched once in the background (again after ten minutes when not found): its positions are read from there.
 async uniswapTick(r){
  let reading=null,code=null;
  try{reading=await readUniswapPool(this.core.chain,{version:r.pool_version,ref:r.pool_ref,fee:r.pool_fee,base:r.base_asset,quote:r.quote_asset});if(!reading)code='UNISWAP_POOL_EMPTY';}
  catch{code='UNISWAP_POOL_READ';}
  if(this.stopped)return;
  const now=Date.now(),seen=this.uniswapSeen.get(r.robot_id),signature=reading?reading.signature:code;
  if(seen?.signature!==signature||now-seen.writtenAt>=60000){
   const readAt=new Date(now).toISOString(),state=reading?{version:reading.version,mid:reading.mid,bid:reading.bid,ask:reading.ask,bidSize:reading.bidSize,askSize:reading.askSize,liquidity:reading.liquidity,block:reading.block,readAt}:{code,readAt};
   await this.core.pool.query("UPDATE avis_core_v2.trading_robots SET engine_state=jsonb_set(engine_state,'{pool}',$2::jsonb),last_tick_at=CASE WHEN $3 THEN now() ELSE last_tick_at END WHERE robot_id=$1",[r.robot_id,JSON.stringify(state),Boolean(reading)]);
   this.uniswapSeen.set(r.robot_id,{signature,writtenAt:now});
  }
  if(Number(r.pool_version)===4&&!r.pool_block&&!(now-(this.poolStarts.get(r.robot_id)??-Infinity)<600000)){this.poolStarts.set(r.robot_id,now);
   uniswapPoolStart(this.core.chain,r.pool_ref).then(block=>block&&this.core.pool.query('UPDATE avis_core_v2.trading_robots SET pool_block=$2 WHERE robot_id=$1 AND pool_ref=$3',[r.robot_id,block,r.pool_ref])).catch(()=>this.log('UNISWAP_POOL_START'));}
  if(!reading||seen?.signature===signature)return;
  // The coin outside traders sold into the pool since the last tick (our own wallet's and addresses' swaps left out).
  const last=this.uniswapBlocks.get(r.robot_id);let sellVolume=0;
  if(last!==undefined&&reading.block>last)try{const wallet=(await this.core.pool.query("SELECT public_address FROM avis_core_v2.user_deposit_addresses WHERE user_id=$1 AND network='ETHEREUM'",[r.user_id])).rows[0]?.public_address;
   sellVolume=await outsideSellVolume(this.core.chain,{version:Number(r.pool_version),ref:r.pool_ref,pair:uniswapPair(r.base_asset,r.quote_asset)},new Set([...(r.own_addresses||[]),...(wallet?[wallet.toLowerCase()]:[])]),last+1,reading.block);}catch{this.log('UNISWAP_SWAPS_READ');}
  this.uniswapBlocks.set(r.robot_id,Math.max(last??0,reading.block));
  if(this.stopped)return;
  this.ticks.set(r.robot_id,now);
  this.send({type:'TICK',robotId:r.robot_id,tick:{tsMicros:now*1000,bid:reading.bid,ask:reading.ask,bidSize:reading.bidSize,askSize:reading.askSize,sellVolume}});
 }
 async execute(signal){if(this.stopped)return;let id;try{const r=await this.core.robotOrder(actor,signal,'signal:'+signal.signalId);id=r.id;await this.executeStored(id);}catch(e){this.log(e.code||e.message||'ROBOT_ORDER');}finally{if(!this.stopped)await this.ack(signal.robotId);}}
 async executeStored(id){if(this.stopped||this.processing.has(id))return;this.processing.add(id);try{await this.core.dispatchRobotOrder(actor,id);}catch(e){this.log(e.code||e.message||'ROBOT_RECONCILE');}finally{this.processing.delete(id);}}
 async ack(id){const r=(await this.core.pool.query('SELECT * FROM avis_core_v2.trading_robots WHERE robot_id=$1',[id])).rows[0];if(r)this.send({type:'ACK',robotId:id,state:this.settings(r)});}
 async stop(){this.stopped=true;clearInterval(this.timer);clearInterval(this.auditTimer);clearTimeout(this.restart);for(const subscription of this.marketSubscriptions.values())subscription.unsubscribe();this.marketSubscriptions.clear();if(this.ownsLiveMarkets)this.liveMarkets.close();this.child?.kill();}
}
