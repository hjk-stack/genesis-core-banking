import {test,afterEach,mock} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createCryptoWorkspace} from '../public/crypto-workspace.mjs';

let dom,workspace;
const globals=new Map(['document','FormData','navigator','fetch'].map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
afterEach(()=>{workspace?.close();dom?.window.close();for(const [name,descriptor] of globals)if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];});
async function mount(views={},send=()=>{},action=()=>{throw new Error('Unexpected action');},identity=()=>({admin:false,customerUserId:'1'}),origin='https://bank.invalid'){
 dom=new JSDOM('<!doctype html><body><main id="main"><div id="view"></div></main></body>',{url:origin});
 globalThis.document=dom.window.document;
 globalThis.FormData=dom.window.FormData;
 Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
 // Send opens the wallet's own Withdraw window: `send` observes the wallet each one withdraws from.
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;const withdraw=this.querySelector('[data-withdraw]');if(withdraw)send((views.cryptowallets||[]).find(w=>w.account_id===withdraw.dataset.withdraw));};
 dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new dom.window.Event('close'));};
 workspace=createCryptoWorkspace({
  api:async(path,input,key)=>{
   if(path.startsWith('views/'))return {rows:views[path.slice(6)]||[]};
   if(path==='crypto/trading/index-policy'&&input===undefined)return {policyVersion:0,instructions:'Use primary-source event evidence.',taxonomy:[]};
   if(path==='crypto/trading/index-benchmarks'&&input===undefined)return {provider:'CoinAPI Indexes API',configured:false,researchActive:false,indices:[]};
   if(path.startsWith('crypto/trading/live')&&input===undefined)return {schemaVersion:1,observedAt:new Date().toISOString(),profiles:[],selectedRobotId:null,market:null,audit:null,liquidity:null};
   if(path.startsWith('crypto/securities/'))return views.cryptosecurities.find(s=>path.endsWith(s.card_id));
   return action(path,input,key);
  },
  identity,purchase(){},sell(){},notice(){}
 });
 await workspace.mount(document.querySelector('#view'));
}
const holding=(currency_code,extra={})=>({account_id:currency_code,user_id:'1',currency_code,name:currency_code,network:'ETHEREUM',wallet_scope:'FUNDING',available_balance:'0',locked_balance:'0',...extra});
const market=(currency_code,market_rank,change24h,extra={})=>({currency_code,name:currency_code,market_rank,market_data:{usd:'1',eur:'0.9',chf:'0.8',change24h,...extra}});
const marketCards=()=>[...document.querySelectorAll('[data-markets] .crypto-market')];
const networkRows=[{code:'ETHEREUM',name:'Ethereum'},{code:'SOLANA',name:'Solana'},{code:'POLYGON',name:'Polygon'},{code:'BSC',name:'BNB Smart Chain'}];
const approved=(network,extra={})=>({network,approved:true,verifiedAt:'2026-11-15T12:00:00Z',...extra});
const usdcAsset=(networks=[approved('ETHEREUM'),approved('SOLANA')])=>({asset_id:'usd-coin',currency_code:'USDC',name:'USD Coin',networks});
const usdcHolding=(network,extra={})=>holding('USDC',{asset_id:'usd-coin',name:'USD Coin',network,account_id:'usdc-'+network,address_id:'address-'+network,available_balance:network==='ETHEREUM'?'123.456789012345678001':'987.654321',locked_balance:network==='ETHEREUM'?'0.000000000000000009':'7',...extra});
const walletResponse=wallet=>({address_id:wallet.address_id,network:wallet.network,public_address:'public-'+wallet.address_id,destination_tag:null,qr:'data:image/png;base64,'+Buffer.from(wallet.address_id).toString('base64')});
const options=element=>[...element.options].map(option=>option.value);
const choose=(selector,value)=>{const element=typeof selector==='string'?document.querySelector(selector):selector;element.value=value;return element.onchange();};
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('wallet balances, security units and prices preserve every fractional digit without grouping the fraction',async()=>{
 const wallet=holding('AG',{available_balance:'1234567890123456789012345678.123456789012345678',locked_balance:'0.000000000000000001'});
 const security={card_id:'security',name:'Precision holding',symbol:'PRECISION',mode:'DEMO',state:'DRAFT',token_quantity:'1000.123456789012345678',dossier:{assetType:'STOCK',assetValue:'1000000.010000000000000000',currency:'CHF',faceValue:'0.000000000000000001',marginHaircutBps:1500,tradingFeeBps:10},actions:[]};
 const views={cryptowallets:[wallet,holding('AGi',{available_balance:'1000.100000000000000000',locked_balance:'0.000000000000000000'})],cryptosecurities:[security],cryptomarkets:[market('AG',1,1,{usd:'0.123456789012345678',eur:'1234567890123456.123456789012345678',chf:null})]};
 const original=structuredClone(views);
 await mount(views);
 assert.deepEqual([...document.querySelector('[data-wallet="AG"]').querySelectorAll('dd')].map(e=>e.textContent),['1.234.567.890.123.456.789.012.345.678,123456789012345677','0,000000000000000001']);
 assert.deepEqual([...document.querySelector('[data-wallet="AGi"]').querySelectorAll('dd')].map(e=>e.textContent),['1.000,1','0']);
 assert.equal(document.querySelector('.security-volume'),null,'demo securities are omitted from the live workspace');
 assert.deepEqual([...marketCards()[0].querySelectorAll('dd')].map(e=>e.textContent),['0,123456789012345678','1.234.567.890.123.456,123456789012345678','—']);
 assert.deepEqual(views,original,'rendering must leave account and price data unchanged');
});

test('unknown and nonfinite returns do not claim zero performance or displace measured losses',async()=>{
 const missing=[null,undefined,'','  ',NaN,Infinity,-Infinity,'Infinity','not a return',false];
 const rows=[...missing.map((change,i)=>market('MISSING'+i,i+1,change)),market('LOSS5',11,-5),market('FLAT',12,0),market('GAIN',13,'3.25'),market('LOSS1',14,'-1')];
 await mount({cryptomarkets:rows});
 for(const card of marketCards().slice(0,missing.length)){
  assert.equal(card.querySelector('.market-change').textContent,'—');
  assert.equal(card.querySelector('.market-arrow').textContent,'—');
  assert.equal(card.querySelector('.market-arrow').getAttribute('aria-label'),'24-hour change not reported');
 }
 const filter=document.querySelector('[data-market-filter]');filter.value='performance';filter.dispatchEvent(new dom.window.Event('change'));
 assert.deepEqual(marketCards().map(e=>e.querySelector('strong').textContent),['GAIN','FLAT','LOSS1','LOSS5']);
 assert.deepEqual(marketCards().map(e=>e.querySelector('.market-change').textContent),['+3,25%','0,00%','-1,00%','-5,00%']);
 assert.deepEqual(marketCards().map(e=>e.querySelector('.market-arrow').textContent),['↑','→','↓','↓']);
});

test('AG and AGi use the original local artwork while external icons retain their host restriction',async()=>{
 await mount({cryptowallets:[holding('AG'),holding('AGi'),holding('ETH',{icon_url:'https://coin-images.coingecko.com/coins/images/279/large/ethereum.png'}),holding('UNTRUSTED',{icon_url:'https://coin-images.coingecko.com.evil.invalid/icon.png'})]});
 assert.equal(document.querySelector('[data-wallet="AG"] img').getAttribute('src'),'/crypto-icons/ag.png');
 assert.equal(document.querySelector('[data-wallet="AGi"] img').getAttribute('src'),'/crypto-icons/agi.png');
 assert.equal(document.querySelector('[data-wallet="ETH"] img').getAttribute('src'),'https://coin-images.coingecko.com/coins/images/279/large/ethereum.png');
 assert.equal(document.querySelector('[data-wallet="UNTRUSTED"] img'),null);
 assert.equal(document.querySelector('[data-wallet="UNTRUSTED"] .coin-monogram').textContent,'UNTRUSTED');
});

test('Send retains all funding wallets and Ethereum custody while other custody wallets retain Receive',async()=>{
 const wallets=[
  holding('ETH',{account_id:'funding-ethereum'}),
  holding('POL',{account_id:'funding-polygon',network:'POLYGON'}),
  holding('ETH',{account_id:'custody-ethereum',wallet_scope:'CUSTODY'}),
  holding('POL',{account_id:'custody-polygon',wallet_scope:'CUSTODY',network:'POLYGON'}),
  holding('SOL',{account_id:'custody-solana',wallet_scope:'CUSTODY',network:'SOLANA'})
 ],sent=[];
 await mount({cryptowallets:wallets},wallet=>sent.push(wallet));
 const buttons=[...document.querySelectorAll('[data-send]')];
 assert.deepEqual(buttons.map(button=>button.dataset.send),['funding-ethereum','funding-polygon','custody-ethereum']);
 assert.equal(document.querySelector('[data-wallet="custody-polygon"] [data-send]'),null);
 assert.equal(document.querySelector('[data-wallet="custody-solana"] [data-send]'),null);
 assert.deepEqual([...document.querySelectorAll('[data-receive]')].map(button=>button.dataset.receive),wallets.map(wallet=>wallet.account_id));
 for(const button of buttons)button.click();
 assert.deepEqual(sent,wallets.slice(0,3),'Send must open the Withdraw window of the selected funding or Ethereum custody wallet');
});

test('Wallet activity keeps balance reads separate from receipt booking and retries the selected transaction without duplicate submission',async()=>{
 const wallet=holding('ETH',{asset_id:'ethereum',address_id:'wallet-one'}),views={cryptowallets:[wallet]},calls=[];
 const txHash='0x'+'a'.repeat(64),publicAddress='0x'+'1'.repeat(40);let release,attempt=0;
 await mount(views,()=>{},async(path,input,key)=>{
  calls.push({path,input,key});
  if(path==='crypto/wallet')return {address_id:wallet.address_id,public_address:publicAddress,network:'ETHEREUM',destination_tag:null,qr:'data:image/png;base64,AA=='};
  if(path==='crypto/balance')return {balance:'2.125',observedAt:'2026-11-15T12:00:00Z'};
  assert.equal(path,'crypto/deposits/reconcile');
  assert.deepEqual(input,{accountId:wallet.account_id,addressId:wallet.address_id,txHash});
  if(!attempt++){await new Promise(resolve=>{release=resolve;});return {status:'PENDING',confirmations:14,finalized:false};}
  wallet.available_balance='2.125';return {status:'CONFIRMED',amount:'2.125',currency:'ETH',txHash,confirmations:64,finalized:true};
 });
 await document.querySelector('[data-receive]').onclick();
 assert.deepEqual(calls.map(c=>c.path),['crypto/wallet']);
 assert.equal(document.querySelector('.crypto-receive code').textContent,publicAddress);
 assert.ok(document.querySelector('[data-copy]'));assert.ok(document.querySelector('[data-share]'));
 assert.equal(document.querySelector('[data-chain-balance],[data-deposit-form]'),null);
 document.querySelector('dialog .close').click();
 assert.equal(document.querySelector('[data-wallet-activity]'),null);await document.querySelector('[data-receive]').onclick();await document.querySelector('[data-receive-details-open]').onclick();
 const balanceButton=document.querySelector('[data-chain-balance]');await balanceButton.onclick({currentTarget:balanceButton});
 assert.match(document.querySelector('[data-balance-result]').textContent,/Blockchain: 2,125 ETH/);
 assert.equal(calls.filter(c=>c.path==='crypto/deposits/reconcile').length,0);
 assert.equal(document.querySelector('[data-wallet] dd').textContent,'0');
 const form=document.querySelector('[data-deposit-form]'),submit=()=>form.onsubmit({preventDefault(){}});form.elements.txHash.value=txHash;
 const first=submit();assert.equal(form.querySelector('button').disabled,true);await submit();
 assert.equal(calls.filter(c=>c.path==='crypto/deposits/reconcile').length,1);
 release();await first;assert.match(form.querySelector('[data-deposit-result]').textContent,/14 \/ 12 · Awaiting blockchain finalization/);
 assert.equal(document.querySelector('[data-wallet] dd').textContent,'0');assert.equal(form.querySelector('button').disabled,false);
 await submit();assert.match(form.querySelector('[data-deposit-result]').textContent,/Received 2,125 ETH/);
 assert.equal(document.querySelector('[data-wallet] dd').textContent,'2,125');
 const reconciliation=calls.filter(c=>c.path==='crypto/deposits/reconcile');assert.equal(reconciliation.length,2);assert.equal(reconciliation[0].key,reconciliation[1].key);
});

test('Wallet activity places reconciliation errors beside the transaction hash and exposes the action only for Ethereum',async()=>{
 const wallets=[holding('ETH',{address_id:'eth-wallet'}),holding('SOL',{address_id:'sol-wallet',network:'SOLANA'})];
 await mount({cryptowallets:wallets},()=>{},async(path,input)=>{
  if(path==='crypto/wallet')return {address_id:input.addressId,public_address:'fixture-address',network:input.addressId==='eth-wallet'?'ETHEREUM':'SOLANA',destination_tag:null,qr:'data:image/png;base64,AA=='};
  assert.equal(path,'crypto/deposits/reconcile');throw Object.assign(new Error('Select the matching Ethereum wallet for this incoming transfer.'),{field:'accountId'});
 });
 await document.querySelector('[data-wallet="ETH"] [data-receive]').onclick();await document.querySelector('[data-receive-details-open]').onclick();const form=document.querySelector('[data-deposit-form]');form.elements.txHash.value='0x'+'b'.repeat(64);
 await form.onsubmit({preventDefault(){}});
 assert.equal(form.querySelector('[data-deposit-error]').textContent,'Select the matching Ethereum wallet for this incoming transfer.');
 assert.equal(document.querySelector('[data-crypto-error]').textContent,'');assert.equal(form.querySelector('button').disabled,false);
 await document.querySelector('[data-wallet="SOL"] [data-receive]').onclick();await document.querySelector('[data-receive-details-open]').onclick();assert.equal(document.querySelector('[data-deposit-form]'),null);
 assert.ok(document.querySelector('[data-chain-balance]'));
});

test('one currency tile selects exact per-chain balances and Send accounts without combining holdings',async()=>{
 const wallets=[usdcHolding('ETHEREUM'),usdcHolding('SOLANA')],sent=[],views={cryptowallets:wallets,cryptonetworks:networkRows,cryptocatalogue:[usdcAsset([approved('ETHEREUM'),approved('SOLANA'),approved('BSC',{approved:false}),approved('POLYGON',{verifiedAt:null}),approved('UNSUPPORTED')])]};
 const original=structuredClone(views);await mount(views,wallet=>sent.push(wallet));
 assert.equal(document.querySelectorAll('[data-wallet-group]').length,1);
 assert.deepEqual(options(document.querySelector('[data-wallet-network]')),['ETHEREUM','SOLANA']);
 const oldSend=document.querySelector('[data-send]');oldSend.click();
 assert.deepEqual([...document.querySelectorAll('[data-wallet-group] dd')].map(el=>el.textContent),['123,456789012345677992','0,000000000000000009']);
 await choose('[data-wallet-network]','SOLANA');
 assert.equal(document.querySelector('[data-wallet-group]').dataset.wallet,wallets[1].account_id);
 assert.deepEqual([...document.querySelectorAll('[data-wallet-group] dd')].map(el=>el.textContent),['980,654321','7']);
 assert.equal(document.querySelector('[data-receive]').dataset.receive,wallets[1].account_id);
 oldSend.onclick();assert.deepEqual(sent,[wallets[0]],'a detached Send handler must not send from the previously selected chain');
 document.querySelector('[data-send]').click();assert.deepEqual(sent,wallets);
 await workspace.mount(document.querySelector('#view'));
 assert.equal(document.querySelector('[data-wallet-network]').value,'SOLANA','refresh must preserve the selected blockchain');
 assert.equal(document.querySelector('[data-wallet-group]').dataset.wallet,wallets[1].account_id);
 assert.deepEqual(views,original,'grouping must not modify or aggregate source account data');
});

test('Activate currency submits all eligible blockchains together once without a network field',async()=>{
 const asset=usdcAsset([approved('ETHEREUM'),approved('SOLANA'),approved('BSC',{approved:false}),approved('POLYGON',{verifiedAt:null}),approved('UNSUPPORTED')]),views={cryptonetworks:networkRows,cryptocatalogue:[asset],cryptowallets:[]},calls=[],activation=deferred();
 await mount(views,()=>{},async(path,input,key)=>{calls.push({path,input,key});assert.equal(path,'crypto/activate');await activation.promise;views.cryptowallets=[usdcHolding('ETHEREUM'),usdcHolding('SOLANA')];return {wallets:[]};});
 await document.querySelector('[data-add-asset]').onclick();const form=document.querySelector('dialog form');
 assert.equal(form.querySelector('[name=network]'),null);assert.equal(form.querySelector('[name=userId]'),null);
 form.elements.assetId.value=asset.asset_id;form.elements.assetId.onchange();
 assert.equal(form.querySelector('[data-included-networks]').textContent,'Ethereum · Solana');
 assert.equal(form.querySelector('[type=submit]').textContent,'Activate currency');
 const submitted=form.onsubmit({preventDefault(){}});await form.onsubmit({preventDefault(){}});
 assert.equal(calls.length,1);assert.equal(form.querySelector('[type=submit]').disabled,true);
 assert.deepEqual(calls[0].input,{assetId:'usd-coin',userId:'1'});assert.match(calls[0].key,/^[0-9a-f-]{36}$/i);
 activation.resolve();await submitted;
 assert.equal(document.querySelector('dialog'),null);assert.equal(document.querySelectorAll('[data-wallet-group]').length,1);
 assert.deepEqual(options(document.querySelector('[data-wallet-network]')),['ETHEREUM','SOLANA']);
});

test('legacy currency exposes missing approved chains and shares one activation across rapid selections and Receive',async()=>{
 const eth=usdcHolding('ETHEREUM'),sol=usdcHolding('SOLANA'),polygon=usdcHolding('POLYGON',{available_balance:'3.000000000000000001',locked_balance:'0'}),views={cryptowallets:[eth],cryptonetworks:networkRows,cryptocatalogue:[usdcAsset([approved('ETHEREUM'),approved('SOLANA'),approved('POLYGON')])]},calls=[],activation=deferred();
 await mount(views,()=>{},async(path,input,key)=>{
  calls.push({path,input,key});if(path==='crypto/activate'){await activation.promise;views.cryptowallets=[eth,sol,polygon];return {wallets:[]};}
  assert.equal(path,'crypto/wallet');return walletResponse(views.cryptowallets.find(w=>w.address_id===input.addressId));
 });
 assert.deepEqual(options(document.querySelector('[data-wallet-network]')),['ETHEREUM','SOLANA','POLYGON']);
 const solSelection=choose('[data-wallet-network]','SOLANA');
 assert.equal(document.querySelector('[data-wallet-group]').dataset.wallet,'');
 assert.deepEqual([...document.querySelectorAll('[data-wallet-group] dd')].map(el=>el.textContent),['—','—'],'a route being activated must not borrow another chain balance or show an invented zero');
 assert.equal(document.querySelector('[data-send]'),null);
 const polygonSelection=choose('[data-wallet-network]','POLYGON'),receiving=document.querySelector('[data-receive]').onclick(),duplicateReceive=document.querySelector('[data-receive]').onclick();
 assert.equal(document.querySelectorAll('dialog').length,1);assert.equal(document.querySelector('[data-receive-network]').value,'POLYGON');
 assert.deepEqual(options(document.querySelector('[data-receive-network]')),['ETHEREUM','SOLANA','POLYGON']);
 assert.equal(document.querySelector('.crypto-qr'),null);assert.equal(calls.filter(c=>c.path==='crypto/activate').length,1);
 assert.deepEqual(calls[0].input,{userId:'1',assetId:'usd-coin'});
 activation.resolve();await Promise.all([solSelection,polygonSelection,receiving,duplicateReceive]);
 assert.equal(document.querySelectorAll('[data-wallet-group]').length,1);assert.equal(document.querySelector('[data-wallet-network]').value,'POLYGON');
 assert.equal(document.querySelector('[data-wallet-group]').dataset.wallet,polygon.account_id);assert.equal(document.querySelector('[data-wallet-group] dd').textContent,'3,000000000000000001');
 assert.equal(document.querySelector('.crypto-receive code').textContent,'public-'+polygon.address_id);
 assert.deepEqual(calls.filter(c=>c.path==='crypto/wallet').map(c=>c.input),[{addressId:polygon.address_id}]);
 assert.equal(calls.filter(c=>c.path==='crypto/activate').length,1,'all selected missing networks must use one currency activation');
});

test('rapid QR changes clear previous details immediately and reject out-of-order addresses, balance reads and detached actions',async()=>{
 const wallets=[usdcHolding('ETHEREUM'),usdcHolding('SOLANA')],views={cryptowallets:wallets,cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},walletReads=[],balance=deferred(),sent=[],copied=[],shared=[];let delay=false;
 await mount(views,wallet=>sent.push(wallet),async(path,input)=>{
  if(path==='crypto/balance')return balance.promise;
  assert.equal(path,'crypto/wallet');const response=walletResponse(wallets.find(w=>w.address_id===input.addressId));if(!delay)return response;
  const pending=deferred();walletReads.push({input,response,...pending});return pending.promise;
 });
 Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)},configurable:true});navigator.share=async data=>shared.push(data);
 assert.equal(document.querySelector('[data-wallet-activity]'),null);await document.querySelector('[data-receive]').onclick();await document.querySelector('[data-receive-details-open]').onclick();
 const staleBalance=document.querySelector('[data-chain-balance]').onclick();
 await document.querySelector('[data-receive]').onclick();const oldCopy=document.querySelector('[data-copy]').onclick,oldShare=document.querySelector('[data-share]').onclick,oldSend=document.querySelector('[data-send]').onclick;
 delay=true;
 const solSelection=choose('[data-receive-network]','SOLANA');
 assert.equal(document.querySelector('.crypto-qr'),null);assert.equal(document.querySelector('.crypto-receive code'),null);
 assert.equal(document.querySelector('[data-copy]'),null);assert.equal(document.querySelector('[data-share]'),null);assert.equal(document.querySelector('[data-deposit-form]'),null);
 assert.equal(document.querySelector('[data-wallet-network]').value,'SOLANA');assert.equal(document.querySelector('[data-wallet-group] dd').textContent,'980,654321');
 assert.equal(document.querySelector('[data-send]').dataset.send,wallets[1].account_id);assert.equal(document.querySelector('[data-send]').disabled,true);
 oldSend();await oldCopy();await oldShare();assert.deepEqual(sent,[]);assert.deepEqual(copied,[]);assert.deepEqual(shared,[]);
 const repeatedReceive=document.querySelector('[data-receive]').onclick();await flush();assert.equal(walletReads.length,1);
 const ethSelection=choose('[data-receive-network]','ETHEREUM');await flush();assert.equal(walletReads.length,2);
 assert.equal(document.querySelector('.crypto-qr'),null);assert.equal(document.querySelector('[data-send]').disabled,true);
 walletReads[1].resolve(walletReads[1].response);await ethSelection;
 assert.equal(document.querySelector('.crypto-qr').getAttribute('src'),walletReads[1].response.qr);
 assert.equal(document.querySelector('.crypto-receive code').textContent,walletReads[1].response.public_address);
 assert.equal(document.querySelector('[data-send]').disabled,false);
 walletReads[0].resolve(walletReads[0].response);balance.resolve({balance:'999999',observedAt:'2026-11-15T13:00:00Z'});await Promise.all([solSelection,repeatedReceive,staleBalance]);
 assert.equal(document.querySelectorAll('dialog').length,1);assert.equal(document.querySelector('[data-receive-network]').value,'ETHEREUM');
 assert.equal(document.querySelector('.crypto-qr').getAttribute('src'),walletReads[1].response.qr);assert.equal(document.querySelector('[data-balance-result]'),null);
 await oldCopy();await oldShare();assert.deepEqual(copied,[]);assert.deepEqual(shared,[],'a previous request remains obsolete even after returning to its blockchain');
 await document.querySelector('[data-copy]').onclick();await document.querySelector('[data-share]').onclick();document.querySelector('[data-send]').click();
 assert.deepEqual(copied,[walletReads[1].response.public_address]);assert.equal(shared[0].text,'USDC · ETHEREUM\n'+walletReads[1].response.public_address);assert.deepEqual(sent,[wallets[0]]);
});

test('holder and wallet scope stay separate while legacy receiving addresses remain selectable after approval withdrawal',async()=>{
 const wallets=[usdcHolding('ETHEREUM',{full_name:'First holder'}),usdcHolding('SOLANA',{full_name:'First holder'}),usdcHolding('ETHEREUM',{account_id:'second-eth',address_id:'second-address',user_id:'2',full_name:'Second holder'}),usdcHolding('POLYGON',{account_id:'second-polygon',address_id:'second-polygon-address',user_id:'2',full_name:'Second holder'}),usdcHolding('ETHEREUM',{account_id:'custody-eth',wallet_scope:'CUSTODY',full_name:'First holder'})],calls=[];
 const views={cryptowallets:wallets,cryptonetworks:networkRows,cryptocatalogue:[usdcAsset([approved('ETHEREUM',{approved:false}),approved('SOLANA'),approved('POLYGON')])]};
 await mount(views,()=>{},async(path,input)=>{if(path==='crypto/trading/testing')return {engine:{name:'NautilusTrader',version:'1.231.0',fingerprint:'a'.repeat(64)},profiles:[],runs:[]};calls.push({path,input});assert.equal(path,'crypto/wallet');return walletResponse(wallets.find(w=>w.address_id===input.addressId));},()=>({admin:true}));
 assert.equal(document.querySelectorAll('[data-wallet-group]').length,3);
 const card=(holder,scope)=>document.querySelector(`[data-wallet-group][data-holder="${holder}"][data-wallet-scope="${scope}"]`);
 assert.deepEqual(options(card('1','CUSTODY').querySelector('[data-wallet-network]')),['ETHEREUM'],'a custody tile must not offer catalogue routes that would provision funding accounts');
 assert.match(card('1','CUSTODY').textContent,/Security/);assert.match(card('1','FUNDING').textContent,/Funding/);
 assert.deepEqual(options(card('1','FUNDING').querySelector('[data-wallet-network]')),['ETHEREUM','SOLANA','POLYGON'],'existing withdrawn Ethereum remains alongside approved new routes');
 await card('1','FUNDING').querySelector('[data-receive]').onclick();assert.equal(document.querySelector('.crypto-receive code').textContent,'public-address-ETHEREUM');
 await choose(card('2','FUNDING').querySelector('[data-wallet-network]'),'POLYGON');await card('2','FUNDING').querySelector('[data-receive]').onclick();
 assert.equal(document.querySelector('.crypto-receive code').textContent,'public-second-polygon-address');
 assert.equal(document.querySelector('[data-receive-network]').value,'POLYGON');assert.equal(card('1','FUNDING').dataset.wallet,'usdc-ETHEREUM');
 await card('1','CUSTODY').querySelector('[data-receive]').onclick();
 assert.deepEqual(options(document.querySelector('[data-receive-network]')),['ETHEREUM']);
 assert.deepEqual(calls.map(c=>c.input),[{addressId:'address-ETHEREUM'},{addressId:'second-polygon-address'},{addressId:'address-ETHEREUM'}]);
 assert.equal(document.querySelectorAll('dialog').length,1);assert.equal(document.querySelector('[data-crypto-error]').textContent,'');
});

test('customer identity changes discard pending receiving details and never expose another holder group',async()=>{
 const first=usdcHolding('ETHEREUM'),second=usdcHolding('ETHEREUM',{user_id:'2',account_id:'second-account',address_id:'second-address'}),views={cryptowallets:[first,second],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},pending=deferred(),sent=[];let customerUserId='1';
 await mount(views,wallet=>sent.push(wallet),async(path,input)=>{assert.equal(path,'crypto/wallet');assert.equal(input.addressId,first.address_id);return pending.promise;},()=>({admin:false,customerUserId}));
 assert.equal(document.querySelectorAll('[data-wallet-group]').length,1);assert.equal(document.querySelector('[data-wallet-group]').dataset.holder,'1');
 const oldSend=document.querySelector('[data-send]').onclick,receiving=document.querySelector('[data-receive]').onclick();await flush();
 customerUserId='2';await workspace.mount(document.querySelector('#view'));pending.resolve(walletResponse(first));await receiving;
 assert.equal(document.querySelector('dialog'),null);assert.equal(document.querySelectorAll('[data-wallet-group]').length,1);assert.equal(document.querySelector('[data-wallet-group]').dataset.wallet,second.account_id);
 oldSend();assert.deepEqual(sent,[]);document.querySelector('[data-send]').click();assert.deepEqual(sent,[second]);
});

test('a confirmed deposit refreshes holdings without replacing a subsequently selected chain or its QR',async()=>{
 const eth=usdcHolding('ETHEREUM'),sol=usdcHolding('SOLANA'),views={cryptowallets:[eth,sol],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},pending=deferred(),calls=[],txHash='0x'+'d'.repeat(64);
 await mount(views,()=>{},async(path,input,key)=>{
  calls.push({path,input,key});if(path==='crypto/wallet')return walletResponse(views.cryptowallets.find(w=>w.address_id===input.addressId));
  assert.equal(path,'crypto/deposits/reconcile');await pending.promise;eth.available_balance='124.456789012345678001';return {status:'CONFIRMED',currency:'USDC',amount:'1',txHash};
 });
 assert.equal(document.querySelector('[data-wallet-activity]'),null);await document.querySelector('[data-receive]').onclick();await document.querySelector('[data-receive-details-open]').onclick();const form=document.querySelector('[data-deposit-form]');form.elements.txHash.value=txHash;
 const deposit=form.onsubmit({preventDefault(){}});await document.querySelector('[data-receive]').onclick();await choose('[data-receive-network]','SOLANA');
 assert.equal(document.querySelector('[data-deposit-form]'),null);pending.resolve();await deposit;
 assert.deepEqual(calls.find(c=>c.path==='crypto/deposits/reconcile').input,{accountId:eth.account_id,addressId:eth.address_id,txHash});
 assert.equal(document.querySelector('[data-wallet-network]').value,'SOLANA');assert.equal(document.querySelector('[data-wallet-group]').dataset.wallet,sol.account_id);
 assert.equal(document.querySelector('[data-wallet-group] dd').textContent,'980,654321');assert.equal(document.querySelector('[data-receive-network]').value,'SOLANA');
 assert.equal(document.querySelector('.crypto-receive code').textContent,'public-'+sol.address_id);assert.equal(document.querySelector('[data-deposit-result]'),null);
 document.querySelector('dialog .close').click();await choose('[data-wallet-network]','ETHEREUM');assert.equal(document.querySelector('[data-wallet-group] dd').textContent,'124,456789012345677992');
});

test('first-time administrator approval refreshes authoritative verification and eligible networks without resetting Receive',async()=>{
 let catalogue=[usdcAsset([approved('ETHEREUM'),approved('SOLANA',{approved:false,verifiedAt:null})]),{asset_id:'dai',name:'Dai',currency_code:'DAI',networks:[approved('ETHEREUM',{approved:false,verifiedAt:null})]}],catalogueReads=0;
 const eth=usdcHolding('ETHEREUM'),views={cryptowallets:[eth],cryptonetworks:networkRows,customers:[{user_id:'1',full_name:'First holder'}]},calls=[];
 Object.defineProperty(views,'cryptocatalogue',{get(){catalogueReads++;return catalogue;}});
 await mount(views,()=>{},async(path,input)=>{
  calls.push({path,input});if(path==='crypto/wallet')return walletResponse(eth);
  assert.equal(path,'crypto/approve');catalogue=structuredClone(catalogue);const pair=catalogue.find(a=>a.asset_id===input.assetId).networks.find(n=>n.network===input.network);pair.approved=input.approved;pair.verifiedAt='2026-11-15T14:00:00Z';
  return {...input};
 },()=>({admin:true}));
 await document.querySelector('[data-add-asset]').onclick();assert.deepEqual(options(document.querySelector('[name=assetId]')),['','usd-coin']);document.querySelector('dialog .close').click();
 await document.querySelector('[data-receive]').onclick();const qr=document.querySelector('.crypto-qr').getAttribute('src');
 await document.querySelector('[data-approve="usd-coin"][data-network="SOLANA"]').onclick();
 assert.deepEqual(options(document.querySelector('[data-wallet-network]')),['ETHEREUM','SOLANA']);assert.deepEqual(options(document.querySelector('[data-receive-network]')),['ETHEREUM','SOLANA']);
 assert.equal(document.querySelector('[data-receive-network]').value,'ETHEREUM');assert.equal(document.querySelector('.crypto-qr').getAttribute('src'),qr);assert.equal(document.querySelector('[name=txHash]'),null);
 assert.equal(document.querySelector('[data-approve="usd-coin"][data-network="SOLANA"]').getAttribute('aria-checked'),'true');
 document.querySelector('dialog .close').click();await document.querySelector('[data-approve="dai"]').onclick();
 await document.querySelector('[data-add-asset]').onclick();const form=document.querySelector('dialog form');assert.deepEqual(options(form.elements.assetId),['','usd-coin','dai']);
 form.elements.assetId.value='dai';form.elements.assetId.onchange();assert.equal(form.querySelector('[data-included-networks]').textContent,'Ethereum');
 assert.equal(catalogueReads,3,'each approval must reload the verified catalogue rather than inventing a local verification timestamp');
 assert.equal(calls.filter(c=>c.path==='crypto/wallet').length,1,'updating available options must preserve the active receiving route');
 assert.equal(calls.filter(c=>c.path==='crypto/activate').length,0);
});


test('admin removes a wallet card without exposing duplicate restore controls or changing original records',async()=>{
 const ag=holding('AG',{account_id:'00000000-0000-4000-8000-000000000071',asset_id:'avis-green',address_id:'71',public_address:'original-ag',wallet_visible:true});
 const agi=holding('AGi',{account_id:'00000000-0000-4000-8000-000000000072',asset_id:'avis-green-investment',address_id:'72',public_address:'original-agi',wallet_visible:true});
 const views={cryptowallets:[ag,agi]};
 const originalAg={...ag};
 const originalAgi={...agi};
 const actions=[];
 await mount(views,()=>{},async(path,input)=>{
  actions.push({path,input});
  if(path==='crypto/wallet/visibility'){
   const row=views.cryptowallets.find(w=>w.account_id===input.accountId);
   row.wallet_visible=input.visible;
   return {accountId:row.account_id,visible:row.wallet_visible};
  }
  throw new Error('Unexpected action '+path);
 },()=>({admin:true,customerUserId:null}));
 const remove=document.querySelector('[data-wallet="00000000-0000-4000-8000-000000000071"] [data-archive-wallet]');
 assert.ok(remove);
 remove.click();await flush();await flush();
 assert.equal(document.querySelector('[data-wallet="00000000-0000-4000-8000-000000000071"]'),null);
 assert.ok(document.querySelector('[data-wallet="00000000-0000-4000-8000-000000000072"]'));
 assert.equal(document.querySelector('.crypto-wallet-archive'),null);
 assert.equal(document.querySelector('[data-restore-wallet]'),null);
 await workspace.mount(document.querySelector('#view'));
 assert.equal(document.querySelector('[data-wallet="00000000-0000-4000-8000-000000000071"]'),null);
 assert.equal(document.querySelector('[data-restore-wallet]'),null);
 assert.equal(views.cryptowallets[0].public_address,originalAg.public_address);
 assert.equal(views.cryptowallets[1].public_address,originalAgi.public_address);
 assert.equal(views.cryptowallets[0].available_balance,originalAg.available_balance);
 assert.deepEqual(actions.filter(a=>a.path==='crypto/wallet/visibility').map(a=>a.input.visible),[false]);
});
test('the registered AVISPay PLC share converter is visible without asserting a completed chain issuance',async()=>{
 const share={card_id:'a0000000-0000-4000-8000-000000000001',name:'AVISPay PLC',symbol:'aAVISP',mode:'DEMO',state:'DRAFT',token_quantity:'0',dossier:{assetType:'STOCK',issuedVolume:'100000000',assetValue:'100000000',currency:'CHF',faceValue:'1',marginHaircutBps:1500,tradingFeeBps:10},actions:[]};
 await mount({cryptosecurities:[share],treasurypositions:[{asset_code:'AVISPAY-PLC-SHARES',quantity:'100000000',source_reference:'AVISPAY-PLC-EXISTING-SHARES'}]},()=>{},()=>{},()=>({admin:true,customerUserId:null}));
 assert.equal(document.querySelector('.crypto-stock-register'),null,'the highlighted long Treasury strip is removed');
 assert.equal(document.querySelector('[data-security="'+share.card_id+'"] strong').textContent,'AVISPay PLC');
 assert.match(document.querySelector('[data-security="'+share.card_id+'"] dl').textContent,/Source holding100\.000\.000 units/);
 assert.ok(document.querySelector('[data-security-details]'));
 assert.ok(document.querySelector('[data-security-detail] .security-conversion'));
});

test('a failed market read stays in Market performance and an unfunded wallet can still receive',async()=>{
 const wallet=holding('ETH',{address_id:'wallet-one'}),views={cryptowallets:[wallet]};
 Object.defineProperty(views,'cryptomarkets',{get(){throw Object.assign(Error('Market prices could not be loaded.'),{code:'MARKET_READ'});}});
 const calls=[];
 await mount(views,()=>{},async(path,body)=>{calls.push(path);assert.equal(body.addressId,wallet.address_id);return walletResponse(wallet);});
 assert.equal(document.querySelector('#crypto-market-desk [role=alert]').textContent,'Market prices could not be loaded.');
 assert.equal(document.querySelector('#crypto-wallet-desk [role=alert]').textContent,'');
 await document.querySelector('[data-receive]').onclick();
 assert.deepEqual(calls,['crypto/wallet']);
 assert.equal(document.querySelector('dialog code').textContent,'public-wallet-one');
 assert.equal(document.querySelector('dialog [data-chain-balance],dialog form'),null);
});

test('a failed wallet read does not ask an existing customer to create a first currency',async()=>{
 const views={cryptomarkets:[market('ETH',1,1)]};
 Object.defineProperty(views,'cryptowallets',{get(){throw Error('Wallet records could not be loaded.');}});
 await mount(views);
 assert.equal(document.querySelector('#crypto-wallet-desk [role=alert]').textContent,'Wallet records could not be loaded.');
 assert.equal(document.querySelector('[data-wallets] [data-add-asset]'),null);
 assert.equal(marketCards().length,1);
 assert.equal(document.querySelector('[data-market-read-error]').textContent,'');
});

test('Private bank administration mounts the rolling converter without a spare technology control',async()=>{
 const security={card_id:'legacy',name:'AVISPay PLC',symbol:'aAVISP',mode:'DEMO',state:'DRAFT',dossier:{assetType:'STOCK'},actions:[]};
 await mount({cryptosecurities:[security]},()=>{},()=>{throw new Error('Unexpected action');},()=>({admin:true}), 'https://bank.avispay.online');
 const archive=document.querySelector('#crypto-security-desk'),frame=document.querySelector('#crypto-rolling-desk iframe');
 assert.equal(archive,null);assert.doesNotMatch(document.body.textContent,/Spare technology/);
 assert.equal(frame.getAttribute('src'),'https://avis.land/exchange/converter/admin-embed');
 assert.equal(frame.getAttribute('referrerpolicy'),'origin');
 workspace.close();assert.equal(document.querySelector('#crypto-rolling-desk iframe'),null);
});

// The Withdraw window (the bank owner's CRYPTO_PLATFORM_Section.pdf, the sending-out cards): Payment data, Beneficiary, Amount,
// then the Verification code - "normally the google authenticator or the email code" - that AVIS checks before the bank sends.
test('the Withdraw window walks its four steps and sends only with the code AVIS accepts',async()=>{
 const wallets=[usdcHolding('ETHEREUM'),usdcHolding('SOLANA')],calls=[],views={cryptowallets:wallets,cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows};let refuse=null;
 await mount(views,()=>{},async(path,input,key)=>{
  calls.push({path,input,key});
  if(path==='crypto/withdraw/review'){if(refuse)throw new Error(refuse);return {requestId:'request-1',currency:'USDC',network:'ETHEREUM',amount:input.amount,address:input.address,fee:'0.000146',feeCurrency:'ETH',mode:'BLOCKCHAIN'};}
  if(path==='crypto/withdraw/code')return {method:'email',expiresAt:'2026-11-28T20:00:00.000Z'};
  if(path==='crypto/withdraw/confirm'){if(input.code==='000000')throw new Error('The code was not accepted. Send a new code if it has expired.');return {current_status:'OUTGOING',chain_status:'SUBMITTED',tx_hash:'0x'+'c'.repeat(64)};}
  throw new Error('Unexpected '+path);
 });
 document.querySelector('[data-send]').click();
 const box=document.querySelector('dialog [data-withdraw]'),submit=()=>box.onsubmit({preventDefault(){}}),error=()=>box.querySelector('[data-withdraw-error]').textContent;
 const step=()=>[...box.querySelectorAll('[data-withdraw-step]')].findIndex(li=>li.classList.contains('current'));
 assert.deepEqual([...box.querySelectorAll('[data-withdraw-step]')].map(li=>li.textContent),['1Payment data','2Beneficiary','3Amount','4Verification code']);
 assert.equal(step(),0);assert.equal(box.dataset.withdraw,wallets[0].account_id);
 assert.deepEqual(options(box.querySelector('[data-withdraw-network]')),[wallets[0].account_id,wallets[1].account_id]);
 assert.equal(box.querySelector('[data-withdraw-available]').textContent,'123,456789012345677992 USDC');
 await choose(box.querySelector('[data-withdraw-network]'),wallets[1].account_id);
 assert.equal(box.querySelector('[data-withdraw-available]').textContent,'980,654321 USDC');assert.equal(box.querySelector('[data-withdraw-current]').textContent,'987,654321 USDC');
 await choose(box.querySelector('[data-withdraw-network]'),wallets[0].account_id);
 await submit();assert.equal(step(),1);
 await submit();assert.equal(step(),1);assert.equal(error(),'Enter the beneficiary’s wallet address.');
 box.querySelector('[data-withdraw-address]').value='0x'+'2'.repeat(40);await submit();assert.equal(step(),2);
 assert.equal(box.querySelector('[data-withdraw-next]').textContent,'Send code');
 box.querySelector('[data-withdraw-amount]').value='0';await submit();assert.equal(error(),'Enter the amount to withdraw.');assert.equal(calls.length,0);
 for(const typed of ['1.5','1,000.5','1.000.5']){box.querySelector('[data-withdraw-amount]').value=typed;await submit();assert.equal(error(),'Enter the amount to withdraw.',typed+' is no European figure');assert.equal(box.querySelector('[data-withdraw-amount]').getAttribute('aria-invalid'),'true');assert.equal(calls.length,0);}
 refuse='The bank holds no key for this wallet’s address, so it cannot send from it.';box.querySelector('[data-withdraw-amount]').value='1,5';await submit();
 assert.equal(step(),2);assert.equal(error(),refuse,'a refusal is said in the window, in words');
 refuse=null;await submit();
 assert.equal(step(),3);assert.deepEqual(calls.filter(c=>c.path==='crypto/withdraw/review').at(-1).input,{cryptoAccount:wallets[0].account_id,address:'0x'+'2'.repeat(40),amount:'1.5'});
 assert.equal(box.querySelector('[data-withdraw-summary]').textContent,'Amount1,5 USDCNetworkEthereumTo0x'+'2'.repeat(40)+'Feemax 0,000146 ETHTotal1,5 USDC + max 0,000146 ETH');
 assert.equal(box.querySelector('[data-withdraw-code-label]').textContent,'Email code');assert.equal(box.querySelector('[data-withdraw-status]').textContent,'A code was sent to your email.');
 assert.equal(box.querySelector('[data-withdraw-resend]').hidden,false);assert.equal(box.querySelector('[data-withdraw-next]').textContent,'Withdraw');
 await submit();assert.equal(error(),'Enter the six-digit code.');
 box.querySelector('[data-withdraw-code]').value='000000';await submit();assert.match(error(),/not accepted/);assert.equal(step(),3);
 box.querySelector('[data-withdraw-code]').value='123456';await submit();
 const confirms=calls.filter(c=>c.path==='crypto/withdraw/confirm');
 assert.deepEqual(confirms.at(-1).input,{requestId:'request-1',code:'123456'});assert.equal(confirms[0].key,confirms[1].key,'one withdrawal, one transfer key');
 assert.equal(box.querySelector('[data-withdraw-status]').textContent,'Awaiting confirmation · 0x'+'c'.repeat(64));
 assert.equal(box.querySelector('[data-withdraw-next]').hidden,true);assert.equal(box.querySelector('[data-withdraw-back]').hidden,true);assert.equal(box.querySelector('[data-withdraw-code-field]').hidden,true);
 document.querySelector('dialog .close').click();assert.equal(calls.some(c=>c.path==='payments/cancel'),false,'a sent withdrawal is never cancelled');
});

test('a reviewed withdrawal left without its code is closed again, by Back or ×; the authenticator needs no email',async()=>{
 const wallets=[usdcHolding('ETHEREUM')],calls=[];
 await mount({cryptowallets:wallets,cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},()=>{},async(path,input)=>{
  calls.push({path,input});
  if(path==='crypto/withdraw/review')return {requestId:'request-'+calls.length,currency:'USDC',network:'ETHEREUM',amount:input.amount,address:input.address,fee:null,feeCurrency:null,mode:'MANUAL'};
  if(path==='crypto/withdraw/code')return {method:'authenticator',expiresAt:null};
  if(path==='payments/cancel')return {};
  throw new Error('Unexpected '+path);
 });
 const open=async()=>{
  document.querySelector('[data-send]').click();const box=document.querySelector('dialog [data-withdraw]'),submit=()=>box.onsubmit({preventDefault(){}});
  await submit();box.querySelector('[data-withdraw-address]').value='0x'+'2'.repeat(40);await submit();box.querySelector('[data-withdraw-amount]').value='2';await submit();return box;
 };
 let box=await open();
 assert.equal(box.querySelector('[data-withdraw-code-label]').textContent,'Google Authenticator code');assert.equal(box.querySelector('[data-withdraw-status]').textContent,'');
 assert.equal(box.querySelector('[data-withdraw-resend]').hidden,true);assert.equal(box.querySelector('[data-withdraw-summary]').textContent.endsWith('Fee—Total2 USDC'),true);
 box.querySelector('[data-withdraw-back]').click();
 assert.deepEqual(calls.filter(c=>c.path==='payments/cancel').map(c=>c.input),[{requestId:'request-1'}]);
 box=await open();document.querySelector('dialog .close').click();
 assert.deepEqual(calls.filter(c=>c.path==='payments/cancel').map(c=>c.input),[{requestId:'request-1'},{requestId:'request-4'}]);
});

// The Purchase window (Buy on a wallet card): the bank's own purchase (src/crypto-basket.mjs) in four steps, inside the crypto
// section - never the AVIS.Land checkout page. Fictional coins, prices and payment details.
const purchaseState={assets:[{asset:'BTC',name:'Bitcoin',network:'BITCOIN'},{asset:'USDC',name:'USD Coin',network:'ETHEREUM'},{asset:'USDC',name:'USD Coin',network:'SOLANA'}],
 wallets:[{id:'usdc-ETHEREUM',asset:'USDC',network:'ETHEREUM',available:'121.45'},{id:'eth-funding',asset:'ETH',network:'ETHEREUM',available:'2.5'}],
 offers:[],cardCurrencies:['EUR'],transferMethods:[{method:'WIRE',fiat:'EUR'}],orders:[]};
const settle=async()=>{for(let i=0;i<8;i++)await flush();};
const steps=box=>[...box.querySelectorAll('[data-purchase-step]')].findIndex(li=>li.classList.contains('current'));
// The purchase session's own calls (/api/basket-bridge), each answered as [status, body].
function purchaseBridge(answer){
 const calls=[];
 globalThis.fetch=async(url,options)=>{
  const body=JSON.parse(options.body),action=String(url).split('/').at(-1);calls.push({url:String(url),action,body,authorization:options.headers.authorization});
  const [status,reply]=await answer(action,body);return new Response(JSON.stringify(reply),{status,headers:{'content-type':'application/json'}});
 };
 return calls;
}
const priced=(action,body)=>action==='state'?[200,purchaseState]:action==='price'?[200,{source:'MetaMask',rate:'0.92',fiat:body.fiat,asset:body.asset,observedAt:'2026-11-28T22:30:17.000Z'}]:null;

test('Buy opens the Purchase window: four steps in the crypto section, the bank\'s own quote, paid from the AVISPay account',async()=>{
 const token='a'.repeat(64),id='11111111-1111-4111-8111-111111111111',calls=[];
 const bridge=purchaseBridge((action,body)=>priced(action,body)||(action==='quote'?[200,{id,status:'QUOTED',asset:body.asset,network:body.network,quantity:body.quantity,fiat:body.fiat,method:body.method,
  requestKey:body.requestKey,principal:'92.00',fee:'1.50',total:'93.50',expiresAt:'2026-11-28T22:31:17.000Z'}]:[404,{message:'Unexpected '+action}]));
 await mount({cryptowallets:[usdcHolding('ETHEREUM')],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},()=>{},async(path,input)=>{
  calls.push({path,input});
  if(path==='crypto/basket/start')return {token};
  if(path==='crypto/basket/confirm')return {id:input.id,status:'PAID',journalId:'journal-1'};
  throw new Error('Unexpected '+path);
 });
 document.querySelector('[data-buy]').click();await settle();
 const box=document.querySelector('dialog [data-purchase-window]'),submit=()=>box.onsubmit({preventDefault(){}}),error=()=>box.querySelector('[data-purchase-error]').textContent;
 assert.equal(document.querySelector('dialog h2').textContent,'Purchase crypto');
 assert.deepEqual([...box.querySelectorAll('[data-purchase-step]')].map(li=>li.textContent),['1Currency','2Payment method','3Quote','4Pay']);
 assert.deepEqual(calls[0],{path:'crypto/basket/start',input:{window:true}});
 assert.ok(bridge.every(c=>c.authorization==='Bearer '+token&&c.url.startsWith('/api/basket-bridge/')),'the bank\'s own purchase, never the AVIS.Land page');
 const asset=box.querySelector('[data-purchase-asset]');assert.equal(asset.options[asset.selectedIndex].textContent,'USD Coin (USDC) · Ethereum','the wallet\'s coin and blockchain');
 assert.match(box.querySelector('[data-purchase-price]').textContent,/^0,92 EUR \/ USDC · /,'the price, never its internal source');
 await submit();assert.equal(steps(box),0);assert.equal(error(),'Enter the quantity to purchase.');
 box.querySelector('[data-purchase-quantity]').value='100';await submit();assert.equal(steps(box),1);
 assert.deepEqual([...box.querySelectorAll('input[name=purchase-method]')].filter(i=>!i.closest('label').hidden).map(i=>i.value),['ACCOUNT','CARD','CRYPTO','WIRE'],'only the ways the bank offers in EUR');
 await submit();assert.equal(steps(box),2);
 const quote=bridge.filter(c=>c.action==='quote').at(-1).body;
 assert.match(quote.requestKey,/^[0-9a-f-]{36}$/);assert.deepEqual({...quote,requestKey:'key'},{asset:'USDC',network:'ETHEREUM',quantity:'100',fiat:'EUR',method:'ACCOUNT',requestKey:'key'});
 assert.equal(box.querySelector('[data-purchase-summary]').textContent,'Purchase100 USDC · EthereumAsset amountEUR 92,00Fees (gas and commission)EUR 1,50TotalEUR 93,50');
 assert.equal(box.querySelector('[data-purchase-next]').textContent,'Pay');
 await submit();assert.equal(steps(box),3);assert.equal(box.querySelector('[data-purchase-next]').textContent,'Authorize AVISPay payment');
 await submit();
 assert.deepEqual(calls.filter(c=>c.path==='crypto/basket/confirm').map(c=>c.input),[{id,total:'93.50'}]);
 assert.equal(box.querySelector('[data-purchase-status]').textContent,'Payment received · 100 USDC credited to your wallet.');
 assert.equal(box.querySelector('[data-purchase-next]').hidden,true);assert.equal(box.querySelector('[data-purchase-back]').hidden,true);
});

// The bank owner: "And user must purchase as well AG and AGi" - sold from the AVIS treasury's own stock at 1 Swiss franc each
// ("Then we asking 1 Swiss franc for each coin"), in euros at the day's ECB rate.
test('AG and AGi are purchased in the same window: Buy on the AG card presets AG, the treasury price shows without its source',async()=>{
 const id='66666666-6666-4666-8666-666666666666',calls=[];
 const state={...purchaseState,assets:[...purchaseState.assets,{asset:'AG',name:'AVIS Green',network:'ETHEREUM'},{asset:'AGi',name:'AVIS Green Investment',network:'ETHEREUM'}]};
 const bridge=purchaseBridge((action,body)=>action==='state'?[200,state]
  :action==='price'?[200,{source:'AVIS treasury',rate:body.fiat==='CHF'?'1':'1.063829787234042553',fiat:body.fiat,asset:body.asset,observedAt:'2026-11-28T22:30:17.000Z'}]
  :action==='quote'?[200,{id,status:'QUOTED',asset:body.asset,network:body.network,quantity:body.quantity,fiat:body.fiat,method:body.method,requestKey:body.requestKey,principal:'250.00',fee:'0.00',total:'250.00',expiresAt:'2026-11-28T22:31:17.000Z'}]
  :[404,{message:'Unexpected '+action}]);
 await mount({cryptowallets:[holding('AG',{asset_id:'avis-green',name:'AVIS Green',available_balance:'10',locked_balance:'0'})],cryptocatalogue:[{asset_id:'avis-green',currency_code:'AG',name:'AVIS Green',networks:[approved('ETHEREUM')]}],cryptonetworks:networkRows},()=>{},async(path,input)=>{
  calls.push({path,input});if(path==='crypto/basket/start')return {token:'c'.repeat(64)};if(path==='crypto/basket/confirm')return {id:input.id,status:'PAID',journalId:'journal-3'};throw new Error('Unexpected '+path);
 });
 document.querySelector('[data-wallet="AG"] [data-buy]').click();await settle();
 const box=document.querySelector('dialog [data-purchase-window]'),submit=()=>box.onsubmit({preventDefault(){}}),asset=box.querySelector('[data-purchase-asset]'),price=()=>box.querySelector('[data-purchase-price]').textContent;
 assert.deepEqual([...asset.options].slice(-2).map(o=>o.textContent),['AVIS Green (AG) · Ethereum','AVIS Green Investment (AGi) · Ethereum']);
 assert.equal(asset.options[asset.selectedIndex].textContent,'AVIS Green (AG) · Ethereum','the AG card\'s own coin');
 assert.match(price(),/^1,06383 EUR \/ AG · /,'the day\'s rate, shortened');assert.equal(price().includes('treasury'),false,'no internal source');
 asset.value=String(state.assets.findIndex(a=>a.asset==='AGi'));asset.onchange();await settle();
 assert.deepEqual(bridge.filter(c=>c.action==='price').at(-1).body,{asset:'AGi',network:'ETHEREUM',fiat:'EUR',method:'ACCOUNT'});assert.match(price(),/^1,06383 EUR \/ AGi · /);
 asset.value=String(state.assets.findIndex(a=>a.asset==='AG'));asset.onchange();await settle();
 const fiat=box.querySelector('[data-purchase-fiat]');fiat.value='CHF';fiat.onchange();await settle();assert.match(price(),/^1 CHF \/ AG · /,'1 Swiss franc per coin');
 box.querySelector('[data-purchase-quantity]').value='250';await submit();await submit();
 assert.deepEqual({...bridge.filter(c=>c.action==='quote').at(-1).body,requestKey:'key'},{asset:'AG',network:'ETHEREUM',quantity:'250',fiat:'CHF',method:'ACCOUNT',requestKey:'key'});
 assert.equal(box.querySelector('[data-purchase-summary]').textContent,'Purchase250 AG · EthereumAsset amountCHF 250,00Fees (gas and commission)CHF 0,00TotalCHF 250,00');
 await submit();await submit();
 assert.deepEqual(calls.filter(c=>c.path==='crypto/basket/confirm').map(c=>c.input),[{id,total:'250.00'}]);
 assert.equal(box.querySelector('[data-purchase-status]').textContent,'Payment received · 250 AG credited to your wallet.');
});

test('a wire purchase shows its transfer details; a crypto wallet pays exactly the quantity its quote names',async()=>{
 const calls=[],wire='22222222-2222-4222-8222-222222222222',swap='44444444-4444-4444-8444-444444444444';
 const bridge=purchaseBridge((action,body)=>priced(action,body)
  ||(action==='quote'?[200,{id:body.method==='WIRE'?wire:swap,status:'QUOTED',asset:body.asset,network:body.network,quantity:body.quantity,fiat:body.fiat,method:body.method,requestKey:body.requestKey,
   principal:'9.20',fee:'0.30',total:'9.50',expiresAt:'2026-11-28T22:31:17.000Z',...(body.method==='CRYPTO'?{pay:{asset:'ETH',network:'ETHEREUM',quantity:'0.004000000000000000',walletId:body.walletId}}:{})}]
  :action==='transfer'?[200,{id:body.id,status:'AWAITING_TRANSFER',asset:'USDC',network:'ETHEREUM',quantity:'10',fiat:'EUR',method:'WIRE',total:'9.50',expiresAt:'2026-11-30T12:00:00.000Z',
   transfer:{beneficiary:'Example Treasury',account:'EXAMPLE-IBAN-0001',bic:'EXAMPLEXXX'}}]:[404,{message:'Unexpected '+action}]));
 await mount({cryptowallets:[usdcHolding('ETHEREUM')],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},()=>{},async(path,input)=>{
  calls.push({path,input});if(path==='crypto/basket/start')return {token:'b'.repeat(64)};if(path==='crypto/basket/confirm')return {id:input.id,status:'PAID',journalId:'journal-2'};throw new Error('Unexpected '+path);
 });
 const open=async way=>{
  document.querySelector('[data-buy]').click();await settle();const box=document.querySelector('dialog [data-purchase-window]'),submit=()=>box.onsubmit({preventDefault(){}});
  box.querySelector('[data-purchase-quantity]').value='10';await submit();const input=box.querySelector('input[value='+way+']');input.checked=true;input.onchange();await settle();
  return {box,submit};
 };
 let {box,submit}=await open('WIRE');
 await submit();await submit();assert.equal(box.querySelector('[data-purchase-next]').textContent,'Get transfer instructions');
 await submit();
 assert.deepEqual(bridge.filter(c=>c.action==='transfer').map(c=>c.body),[{id:wire}]);
 assert.equal(box.querySelector('[data-purchase-pay]').textContent,'BeneficiaryExample TreasuryIBANEXAMPLE-IBAN-0001BICEXAMPLEXXXReference'+wire.replaceAll('-','').toUpperCase()+'AmountEUR 9,50');
 assert.match(box.querySelector('[data-purchase-status]').textContent,/^Send the exact amount with this reference by /);assert.equal(box.querySelector('[data-purchase-next]').hidden,true);
 document.querySelector('dialog .close').click();
 ({box,submit}=await open('CRYPTO'));
 assert.equal(box.querySelector('[data-purchase-wallet-field]').hidden,false);
 assert.deepEqual(options(box.querySelector('[data-purchase-wallet]')),['eth-funding'],'not the wallet of the coin bought');
 await submit();assert.equal(bridge.filter(c=>c.action==='quote').at(-1).body.walletId,'eth-funding');
 assert.match(box.querySelector('[data-purchase-summary]').textContent,/From your wallet0,004 ETH · EthereumTotalEUR 9,50$/);
 await submit();assert.equal(box.querySelector('[data-purchase-next]').textContent,'Authorize wallet payment');await submit();
 assert.deepEqual(calls.filter(c=>c.path==='crypto/basket/confirm').map(c=>c.input),[{id:swap,total:'9.50',quantity:'0.004000000000000000',walletId:'eth-funding'}]);
 assert.equal(box.querySelector('[data-purchase-status]').textContent,'Payment received · 10 USDC credited to your wallet.');
});

test('back from Stripe\'s card page, the window shows the order at Pay until the bank has booked its payment',async()=>{
 const id='33333333-3333-4333-8333-333333333333',calls=[];let status='CARD_OPEN';
 mock.timers.enable({apis:['setTimeout']});
 try{
  await mount({cryptowallets:[usdcHolding('ETHEREUM')],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},()=>{},async(path,input)=>{
   calls.push({path,input});
   if(path==='crypto/basket/orders/'+id)return {id,status,asset:'USDC',network:'ETHEREUM',quantity:'10',fiat:'EUR',method:'CARD',principal:'9.20',fee:'0.30',total:'9.50',expiresAt:'2026-11-28T23:30:00.000Z'};
   throw new Error('Unexpected '+path);
  },undefined,'https://bank.invalid/?crypto_purchase='+id+'#wallets');
  await settle();
  const box=document.querySelector('dialog [data-purchase-window]');
  assert.equal(dom.window.location.search,'','the return address is not kept');assert.equal(dom.window.location.hash,'#wallets');
  assert.equal(steps(box),3);assert.equal(box.querySelector('[data-purchase-status]').textContent,'Awaiting card payment confirmation.');
  assert.equal(box.querySelector('[data-purchase-next]').hidden,true);assert.equal(box.querySelector('[data-purchase-back]').hidden,true);
  status='PAID';mock.timers.tick(3000);await settle();
  assert.equal(box.querySelector('[data-purchase-status]').textContent,'Payment received · 10 USDC credited to your wallet.');
  assert.equal(calls.some(c=>c.path==='crypto/basket/start'),false,'no new purchase is started');
 }finally{mock.timers.reset();}
});

test('back by Stripe\'s cancel link, the window offers Stripe\'s page of the same order again or a new purchase',async()=>{
 const id='77777777-7777-4777-8777-777777777777',calls=[];
 const bridge=purchaseBridge((action,body)=>priced(action,body)||[404,{message:'Unexpected '+action}]);
 await mount({cryptowallets:[usdcHolding('ETHEREUM')],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},()=>{},async(path,input)=>{
  calls.push({path,input});
  if(path==='crypto/basket/orders/'+id)return {id,status:'CARD_OPEN',asset:'USDC',network:'ETHEREUM',quantity:'10',fiat:'EUR',method:'CARD',principal:'9.20',fee:'0.30',total:'9.50',expiresAt:'2026-11-28T23:30:00.000Z'};
  if(path==='crypto/basket/card')return {id:input.id,status:'EXPIRED'};
  if(path==='crypto/basket/start')return {token:'d'.repeat(64)};
  throw new Error('Unexpected '+path);
 },undefined,'https://bank.invalid/?crypto_purchase='+id+'&card=cancelled#wallets');
 await settle();
 const box=document.querySelector('dialog [data-purchase-window]'),submit=()=>box.onsubmit({preventDefault(){}}),next=box.querySelector('[data-purchase-next]'),back=box.querySelector('[data-purchase-back]');
 assert.equal(dom.window.location.search,'','the return address is not kept');
 assert.equal(steps(box),3);assert.equal(box.querySelector('[data-purchase-status]').textContent,'Card payment not completed.');
 assert.deepEqual([next.hidden,next.textContent,back.hidden],[false,'Pay by card',false],'Stripe\'s page again, or a new purchase');
 assert.equal(calls.filter(c=>c.path==='crypto/basket/orders/'+id).length,1,'no waiting for a payment that was cancelled');
 await submit();
 assert.deepEqual(calls.filter(c=>c.path==='crypto/basket/card').map(c=>c.input),[{id}],'Stripe\'s page of the same order');
 assert.equal(box.querySelector('[data-purchase-status]').textContent,'Request a fresh quote.','a page Stripe has closed meanwhile');
 assert.deepEqual([next.hidden,back.hidden],[true,false]);
 back.click();await settle();
 assert.equal(steps(box),0);assert.deepEqual(calls.filter(c=>c.path==='crypto/basket/start').map(c=>c.input),[{window:true}],'a new purchase');
 assert.ok(bridge.some(c=>c.action==='state'));assert.equal(box.querySelector('[data-purchase-asset]').options.length,3);
});

// The Suspense wallets (src/crypto-suspense.mjs). The bank owner: "All purchase or conversion into crypto goes to suspense wallets into a
// new scroller below Convert "portfolio securities"", "Account holders are SUSPENSE", "A suspense account has not owner", "We should a
// reference field adding for manually a name", "There is no settlement then we book the common to suspense until we get clearing".
const suspended=(currency,extra)=>holding(currency,{wallet_scope:'SUSPENSE',full_name:'SUSPENSE',wallet_id:'wallet-'+currency,reference:null,bookings:[],...extra});
test('Suspense wallets: the bank\'s own below the converter, held by SUSPENSE, each with its bookings moved into the client\'s wallet or taken back by hand',async()=>{
 const views={cryptowallets:[holding('AG',{full_name:'AVISPay PLC'})],cryptonetworks:networkRows,customers:[{user_id:'2',full_name:'Example Coin Holder'},{user_id:'3',full_name:'Example Account Holder'}],
  cryptosuspense:[suspended('AG',{account_id:'suspense-ag',available_balance:'935.300000000000000000',bookings:[
   {bookingId:'booking-1',client:'Example Coin Holder',clientUserId:'2',quantity:'900.000000000000000000',source:'CONVERSION'},
   {bookingId:'booking-2',client:'Example Debtor GmbH',clientUserId:null,quantity:'35.300000000000000000',source:'CONVERSION'}]}),
   suspended('EURC',{account_id:'suspense-eurc',network:'SOLANA'}),
   suspended('EURC',{account_id:'suspense-mandate',network:'SOLANA',wallet_id:'wallet-mandate',reference:'Client Mandate 7',bookings:[
    {bookingId:'booking-3',client:'Example Coin Holder',clientUserId:'2',quantity:'12',source:'CARRIED'}]})]};
 const acted=[],hidden=[];
 await mount(views,()=>{},async(path,input,key)=>{
  if(path==='crypto/wallet/visibility'){hidden.push(input);views.cryptosuspense=views.cryptosuspense.map(row=>row.account_id===input.accountId?{...row,wallet_visible:input.visible}:row);return {accountId:input.accountId,visible:input.visible};}
  if(!['crypto/suspense/release','crypto/suspense/return'].includes(path))throw new Error('Unexpected action '+path);
  acted.push([path,input,key]);views.cryptosuspense=views.cryptosuspense.map(row=>({...row,bookings:row.bookings.filter(b=>b.bookingId!==input.bookingId)}));return {bookingId:input.bookingId};
 },()=>({admin:true}));
 // Its own row: directly below the converter, above the market.
 const rows=[...document.querySelector('#view').children].map(element=>element.id);
 assert.equal(rows.indexOf('crypto-suspense-desk'),rows.indexOf('crypto-security-desk')+1);
 assert.equal(rows.indexOf('crypto-market-desk'),rows.indexOf('crypto-suspense-desk')+1);
 assert.equal(document.querySelector('#crypto-suspense-desk h2').textContent,'Suspense wallets');
 const cards=()=>[...document.querySelectorAll('[data-suspense-wallets] .crypto-wallet')];
 // A card for each Suspense wallet: the coin's own, and one named by hand - held by SUSPENSE, no client's name.
 assert.deepEqual(cards().map(card=>[card.querySelector('strong').textContent,card.querySelector('.crypto-wallet-title div span').textContent,card.querySelector('.crypto-holder').textContent,
  card.querySelector('[data-suspense-network]').value,[...card.querySelectorAll('dd')].map(dd=>dd.textContent)]),
  [['AG','AG · Suspense','SUSPENSE','ETHEREUM',['935,3','0']],['EURC','EURC · Suspense','SUSPENSE','SOLANA',['0','0']],['EURC','EURC · Suspense','SUSPENSE · Client Mandate 7','SOLANA',['0','0']]]);
 // Never among the main scroller's wallets.
 assert.deepEqual([...document.querySelectorAll('[data-wallets] .crypto-wallet')].map(card=>card.dataset.wallet),['AG']);
 // The standard tools: robot allocation, Buy, Receive - at AVISPay PLC's own wallet for the coin, none without one - Remove and Send.
 assert.deepEqual(cards().map(card=>[...card.querySelectorAll('.crypto-wallet-actions button')].map(button=>[button.textContent,button.disabled])),
  [[['◈',false],['⇄',false],['▦',false],['×',false],['↗',false]],[['◈',false],['⇄',false],['▦',true],['×',false],['↗',false]],[['◈',false],['⇄',false],['▦',true],['×',false],['↗',false]]]);
 assert.deepEqual(cards().map(card=>card.querySelector('.wallet-robot-frozen').textContent),['Trade allowance: 0 AG','Trade allowance: 0 EURC','Trade allowance: 0 EURC']);
 // Each booking with its client and amount: ⇥ into the client's wallet, ↩ back to the common - one carried over only into the wallet.
 const lines=card=>[...card.querySelectorAll('.crypto-suspense-bookings li')].map(li=>[...li.querySelectorAll('span')].map(span=>span.textContent).concat([...li.querySelectorAll('button')].map(b=>b.textContent)));
 assert.deepEqual(cards().map(lines),[[['Example Coin Holder','900 AG','⇥','↩'],['Example Debtor GmbH','35,3 AG','⇥','↩']],[],[['Example Coin Holder','12 EURC','⇥']]]);
 // Booked for an account holder, ⇥ moves it at once.
 cards()[0].querySelector('[data-booking-release="booking-1"]').click();await settle();
 assert.deepEqual(acted.map(([path,input])=>[path,input]),[['crypto/suspense/release',{bookingId:'booking-1'}]]);assert.match(acted[0][2],/^[0-9a-f-]{36}$/);
 assert.deepEqual(lines(cards()[0]),[['Example Debtor GmbH','35,3 AG','⇥','↩']]);
 // Booked by the transfer's name alone, ⇥ asks for the account holder.
 cards()[0].querySelector('[data-booking-release="booking-2"]').click();await settle();
 const named=document.querySelector('dialog form');
 assert.deepEqual([document.querySelector('dialog h2').textContent,options(named.elements.userId)],['Into the client\'s wallet',['','2','3']]);
 named.elements.userId.value='3';named.onsubmit({preventDefault(){}});await settle();
 assert.deepEqual(acted.at(-1).slice(0,2),['crypto/suspense/release',{bookingId:'booking-2',userId:'3'}]);
 // No clearing: ↩ takes it back.
 views.cryptosuspense[0].bookings=[{bookingId:'booking-4',client:'Example Coin Holder',clientUserId:'2',quantity:'1',source:'PURCHASE'}];await mount(views,()=>{},async(path,input,key)=>{if(path.startsWith('crypto/suspense/'))acted.push([path,input,key]);return {};},()=>({admin:true}));
 cards()[0].querySelector('[data-booking-return="booking-4"]').click();await settle();
 assert.deepEqual(acted.at(-1).slice(0,2),['crypto/suspense/return',{bookingId:'booking-4'}]);
});

// The bank owner: "The FinTerminal '+ Wallet' and the Purchase window list these wallets": in the bank's own Purchase window, the
// Suspense wallet a coin bought is booked into - the coin's own, or one named by hand; ⇄ on a named card picks it.
test('the bank\'s Purchase window books into the Suspense wallet picked; a customer\'s window has no such choice',async()=>{
 const token='c'.repeat(64),id='77777777-7777-4777-8777-777777777777';
 const state={...purchaseState,suspenseWallets:[{id:'wallet-usdc',asset:'USDC',reference:null},{id:'wallet-mandate',asset:'USDC',reference:'Client Mandate 7'},{id:'wallet-btc',asset:'BTC',reference:'Mining Desk'}]};
 const bridge=purchaseBridge((action,body)=>action==='state'?[200,state]:priced(action,body)||(action==='quote'?[200,{id,status:'QUOTED',asset:body.asset,network:body.network,quantity:body.quantity,fiat:body.fiat,method:body.method,
  requestKey:body.requestKey,principal:'92.00',fee:'1.50',total:'93.50',expiresAt:'2026-11-28T22:31:17.000Z'}]:[404,{message:'Unexpected '+action}]));
 await mount({cryptowallets:[usdcHolding('ETHEREUM')],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows,
  cryptosuspense:[suspended('USDC',{asset_id:'usd-coin',name:'USD Coin',account_id:'suspense-mandate',wallet_id:'wallet-mandate',reference:'Client Mandate 7'})]},()=>{},async path=>{
  if(path==='crypto/basket/start')return {token};throw new Error('Unexpected '+path);},()=>({admin:true}));
 document.querySelector('[data-suspense-wallets] [data-buy]').click();await settle();
 const box=document.querySelector('dialog [data-purchase-window]'),pick=box.querySelector('[data-purchase-suspense]'),submit=()=>box.onsubmit({preventDefault(){}});
 assert.deepEqual([box.querySelector('[data-purchase-suspense-field]').hidden,[...pick.options].map(o=>[o.value,o.textContent]),pick.value],
  [false,[['','SUSPENSE'],['wallet-mandate','Client Mandate 7']],'wallet-mandate'],'the coin\'s own and the one named for it, the card\'s picked');
 box.querySelector('[data-purchase-quantity]').value='100';await submit();await submit();
 assert.equal(bridge.filter(c=>c.action==='quote').at(-1).body.suspenseWallet,'wallet-mandate');
 // The coin's own: none named in the quote.
 box.querySelector('[data-purchase-back]').click();box.querySelector('[data-purchase-back]').click();pick.value='';pick.dispatchEvent(new document.defaultView.Event('change'));
 await submit();await submit();assert.equal('suspenseWallet' in bridge.filter(c=>c.action==='quote').at(-1).body,false);
 // A customer's window: no Suspense wallets offered, none chosen.
 const customer=purchaseBridge((action,body)=>action==='state'?[200,{...purchaseState,suspenseWallets:[]}]:priced(action,body)||[404,{message:'Unexpected '+action}]);
 await mount({cryptowallets:[usdcHolding('ETHEREUM')],cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows},()=>{},async path=>{if(path==='crypto/basket/start')return {token};throw new Error('Unexpected '+path);});
 document.querySelector('[data-buy]').click();await settle();
 assert.equal(document.querySelector('dialog [data-purchase-suspense-field]').hidden,true);assert.ok(customer.some(c=>c.action==='state'));
});

test('"＋ Add currency" on the Suspense row: an accepted coin, named by hand in its Reference field',async()=>{
 const added=[];
 await mount({cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows,customers:[]},()=>{},async(path,input,key)=>{if(path!=='crypto/suspense/wallets')throw new Error('Unexpected action '+path);added.push([input,key]);return {walletId:'wallet-new'};},()=>({admin:true}));
 const button=document.querySelector('#crypto-suspense-desk [data-add-suspense]');
 assert.equal(button.textContent,'＋ Add currency');button.click();
 const form=document.querySelector('dialog form');
 assert.deepEqual([document.querySelector('dialog h2').textContent,options(form.elements.assetId),form.elements.reference.maxLength],['Add currency',['','usd-coin'],80]);
 form.elements.assetId.value='usd-coin';form.elements.reference.value='Client Mandate 7';form.onsubmit({preventDefault(){}});await settle();
 assert.deepEqual(added.map(([input])=>input),[{assetId:'usd-coin',reference:'Client Mandate 7'}]);assert.match(added[0][1],/^[0-9a-f-]{36}$/);
});

test('Receive on a Suspense card shows AVISPay PLC\'s receiving address for that coin on the chosen chain',async()=>{
 const main=usdcHolding('ETHEREUM',{full_name:'AVISPay PLC'});
 const views={cryptocatalogue:[usdcAsset()],cryptonetworks:networkRows,cryptowallets:[main],
  cryptosuspense:[suspended('USDC',{asset_id:'usd-coin',name:'USD Coin',account_id:'suspense-usdc',network:'ETHEREUM',available_balance:'12.5'})]};
 await mount(views,()=>{},async(path,input)=>{if(path==='crypto/wallet')return walletResponse(views.cryptowallets.find(w=>w.address_id===input.addressId));throw new Error('Unexpected action '+path);},()=>({admin:true}));
 document.querySelector('[data-suspense-wallets] [data-receive]').click();await flush();await flush();
 assert.equal(document.querySelector('dialog .crypto-receive code').textContent,'public-'+main.address_id);
});

test('◈ on a Suspense card allocates its coins to the trading robot, and ↗ sends them out through the Withdraw window',async()=>{
 // Two Suspense wallets of AG: the coin's own and one named by hand - each sends from its own account alone.
 const calls=[],views={cryptonetworks:networkRows,walletdelegations:[{account_id:'suspense-ag',state:'ACTIVE',quantity:'5',delegation_id:'d1'}],
  cryptosuspense:[suspended('AG',{account_id:'suspense-ag',available_balance:'935.3',locked_balance:'5'}),suspended('AG',{account_id:'suspense-ag-named',wallet_id:'wallet-named',reference:'Client Mandate 7',available_balance:'1'})]};
 await mount(views,()=>{},async(path,input)=>{
  calls.push({path,input});
  if(path==='crypto/trading/delegate-wallet')return {};
  if(path==='crypto/withdraw/review')return {requestId:'request-1',currency:'AG',network:'ETHEREUM',amount:input.amount,address:input.address,fee:null,feeCurrency:null,mode:'BLOCKCHAIN'};
  if(path==='crypto/withdraw/code')return {method:'authenticator',expiresAt:null};
  throw new Error('Unexpected '+path);
 },()=>({admin:true}));
 const card=()=>document.querySelector('[data-suspense-wallets] .crypto-wallet');
 assert.deepEqual([[...card().querySelectorAll('dd')].map(dd=>dd.textContent),card().querySelector('.wallet-robot-frozen').textContent],[['930,3','5'],'Trade allowance: 5 AG']);
 // Right-click on the card, as on the wallet scroller's, or ◈: the robot allocation of this Suspense wallet.
 card().dispatchEvent(new document.defaultView.MouseEvent('contextmenu',{bubbles:true,cancelable:true}));
 assert.equal(document.querySelector('.wallet-trading-popup').getAttribute('aria-label'),'Allocate AG to algorithmic trading');
 card().querySelector('[data-delegate]').click();
 const popup=document.querySelector('.wallet-trading-popup'),amount=popup.querySelector('[data-allocate-quantity]');
 assert.deepEqual([document.querySelectorAll('.wallet-trading-popup').length,popup.querySelector('.wallet-trading-line small').textContent],[1,'Available: 930,3 AG']);
 amount.value='2';amount.dispatchEvent(new document.defaultView.Event('input'));
 const consent=popup.querySelector('[data-consent]');consent.checked=true;consent.onchange();
 await popup.querySelector('[data-confirm]').onclick();await flush();
 assert.deepEqual(calls.filter(c=>c.path==='crypto/trading/delegate-wallet').map(c=>c.input),[{accountId:'suspense-ag',amount:'2',consent:true}]);
 card().querySelector('[data-send]').click();
 const box=document.querySelector('dialog [data-withdraw]'),submit=()=>box.onsubmit({preventDefault(){}});
 assert.deepEqual([box.dataset.withdraw,options(box.querySelector('[data-withdraw-network]')),box.querySelector('[data-withdraw-available]').textContent],['suspense-ag',['suspense-ag'],'930,3 AG']);
 await submit();box.querySelector('[data-withdraw-address]').value='0x'+'2'.repeat(40);await submit();
 box.querySelector('[data-withdraw-amount]').value='1,5';await submit();
 assert.deepEqual(calls.filter(c=>c.path==='crypto/withdraw/review').map(c=>c.input),[{cryptoAccount:'suspense-ag',address:'0x'+'2'.repeat(40),amount:'1.5'}]);
});

test('a customer has no Suspense wallets: they are the bank\'s own, not read for them',async()=>{
 const read=[],views=new Proxy({cryptosuspense:[suspended('AGi',{account_id:'suspense-agi',available_balance:'4'})]},{get:(target,name)=>{read.push(name);return target[name];}});
 await mount(views);
 assert.equal(document.querySelector('#crypto-suspense-desk'),null);
 assert.ok(read.includes('cryptowallets')&&!read.includes('cryptosuspense'));
});

// The bank owner: "Purchase of all the coins ... the fees are a % scroller selection", "Fees we nominate manually in %".
test('the purchase fee is chosen by the administrator on a % scroller, 0% to 10% in steps of 0.05%, and saved in basis points',async()=>{
 const saved=[];
 await mount({cryptobasketpolicy:[{markup_bps:123,participation_bps:2500,requests:[],receipts:[],cardCurrencies:[]}]},()=>{},async(path,input)=>{
  if(path!=='crypto/basket/policy')throw new Error('Unexpected action '+path);saved.push(input);return input;
 },()=>({admin:true}));
 await flush();await flush();
 const form=document.querySelector('[data-basket-policy]'),fee=form.elements.markup;
 // A fee kept off the steps stays offered as it is.
 assert.deepEqual([form.hidden,fee.tagName,fee.closest('label').firstChild.textContent,fee.options.length,fee.options[0].textContent,fee.options[1].textContent,fee.options[201].textContent,fee.value,fee.selectedOptions[0].textContent],
  [false,'SELECT','Purchase fee %',202,'0,00 %','0,05 %','10,00 %','123','1,23 %']);
 fee.value='250';form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await flush();
 assert.deepEqual(saved,[{markupBps:250,participationBps:2500}]);
});

// The bank owner: "Only European form must be accepted in all the banking": the card terms take 2,5 % and 1.000,30.
test('the card terms are typed the European way: a point as the decimal sign or money with three decimals sends nothing',async()=>{
 const saved=[];
 await mount({cryptobasketpolicy:[{markup_bps:0,participation_bps:0,requests:[],receipts:[],cardCurrencies:[]}]},()=>{},async(path,input)=>{
  if(path!=='crypto/basket/card-terms')throw new Error('Unexpected action '+path);saved.push(input);return input;
 },()=>({admin:true}));
 await flush();await flush();
 const form=document.querySelector('[data-card]'),submit=async()=>{form.dispatchEvent(new dom.window.Event('submit',{cancelable:true}));await flush();};
 form.elements.approvalReference.value='Example approval';form.elements.fee.value='2,5';
 for(const typed of ['0.30','0,305','1,000.30']){
  form.elements.fixed.value=typed;await submit();
  assert.equal(form.elements.fixed.validity.patternMismatch,true,typed);assert.equal(saved.length,0,typed+' sends nothing');
 }
 form.elements.fixed.value='1.000,30';await submit();
 assert.deepEqual(saved.map(({fiat,fee,fixed,feeBps,fixedMinor})=>({fiat,fee,fixed,feeBps,fixedMinor})),[{fiat:'EUR',fee:'2.5',fixed:'1000.30',feeBps:250,fixedMinor:100030}]);
});
