import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createCryptoWorkspace} from '../public/crypto-workspace.mjs';

const descriptors=new Map(['document','FormData','navigator'].map(name=>[name,Object.getOwnPropertyDescriptor(globalThis,name)]));
const sessions=[];
afterEach(()=>{for(const {workspace,dom} of sessions.splice(0)){workspace.close();dom.window.close();}for(const [name,descriptor]of descriptors)if(descriptor)Object.defineProperty(globalThis,name,descriptor);else delete globalThis[name];});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;return {promise:new Promise((yes,no)=>{resolve=yes;reject=no;}),resolve,reject};};
const address='0x'+'1'.repeat(40),otherAddress='0x'+'2'.repeat(40),bookingId='b0000000-0000-4000-8000-000000000001';
const cards=()=>Array.from({length:10},(_,i)=>({card_id:'a0000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),sort_order:i+1,name:i?'Demo security '+String(i+1).padStart(2,'0'):'AVISPay PLC',symbol:i?'DEMO'+String(i+1).padStart(2,'0'):'aAVISP',mode:'DEMO',state:'DRAFT',token_quantity:'99999999',dossier:{assetType:'STOCK',currency:'CHF',assetValue:'99999999',issuedVolume:'99999999',faceValue:'1',source:'Example dossier'},actions:[]}));
const booked=()=>({...cards()[0],mode:'REAL',state:'BOOKED',user_id:'1',network:'ETHEREUM',wallet_address_id:'address-1',wallet_public_address:address,token_quantity:'123',name:'Registered shares'});
const custody=extra=>({account_id:'custody-account',user_id:'1',full_name:'AVISPay PLC',account_role:'INSTITUTION',network:'ETHEREUM',address_id:'address-1',public_address:address,currency_code:'aAVISP',name:'Registered shares',wallet_scope:'CUSTODY',available_balance:'10.123456789012345678',locked_balance:'0.100000000000000001',...extra});
async function setup({cardRows=cards(),wallets=[],action}={}){
 const dom=new JSDOM('<!doctype html><body><main><div id="view"></div></main></body>',{url:'https://bank.invalid'});
 globalThis.document=dom.window.document;globalThis.FormData=dom.window.FormData;Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
 // Send opens the wallet's own Withdraw window: `sent` records the wallet each one withdraws from.
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;const withdraw=this.querySelector('[data-withdraw]');if(withdraw)sent.push(views.cryptowallets.find(row=>row.account_id===withdraw.dataset.withdraw));};dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new dom.window.Event('close'));};
 const copied=[],shared=[];Object.defineProperty(dom.window.navigator,'clipboard',{value:{writeText:async value=>copied.push(value)},configurable:true});Object.defineProperty(dom.window.navigator,'share',{value:async value=>shared.push(value),configurable:true});
 const views={cryptosecurities:cardRows,cryptowallets:wallets,customers:[{user_id:'1',full_name:'AVISPay PLC',account_role:'INSTITUTION'},{user_id:'2',full_name:'Second institution',account_role:'INSTITUTION'},{user_id:'3',full_name:'Private customer',account_role:'CUSTOMER'}],cryptonetworks:[{code:'ETHEREUM',name:'Ethereum',kind:'EVM'},{code:'POLYGON',name:'Polygon',kind:'EVM'},{code:'SOLANA',name:'Solana',kind:'SOLANA'}],treasurypositions:[{booking_id:bookingId,asset_class:'SECURITY',asset_code:'AVISPAY-PLC-SHARES',owner_user_id:'1',asset_name:'AVISPay PLC shares',quantity:'30000000000',source_reference:'Original Treasury shares'}]};
 const calls=[],sent=[];
 const api=async(path,input,key)=>{
  calls.push({path,input:input?structuredClone(input):input,key});
  if(action){const value=await action(path,input,key,views);if(value!==undefined)return value;}
  if(path.startsWith('views/'))return {rows:views[path.slice(6)]||[]};
  if(path==='crypto/trading/index-policy')return {policyVersion:1,instructions:'Use sources.',taxonomy:[]};
  if(path==='crypto/trading/testing')return {profiles:[],runs:[],limits:{},engine:{}};
  if(path.startsWith('crypto/trading/live'))return {profiles:[],selectedRobotId:null,market:null,audit:null,liquidity:null};
  if(path.startsWith('crypto/securities/'))return views.cryptosecurities.find(row=>row.card_id===path.slice('crypto/securities/'.length));
  throw Error('Unexpected API '+path);
 };
 const workspace=createCryptoWorkspace({api,identity:()=>({admin:true,customerUserId:null}),purchase(){},sell(){},notice(){}});
 sessions.push({dom,workspace});await workspace.mount(document.querySelector('#view'));await flush();
 return {dom,workspace,views,calls,sent,copied,shared,card:id=>document.querySelector('[data-security="'+id+'"]'),remount:()=>workspace.mount(document.querySelector('#view'))};
}

test('all stored security slots are standard wallet cards and only the highlighted Treasury strip is removed',async()=>{
 const ui=await setup(),securityDesk=document.querySelector('#crypto-security-desk');
 assert.equal(document.querySelector('.crypto-stock-register'),null);assert.equal(document.querySelector('[data-stock-convert]'),null);
 assert.equal(securityDesk.querySelectorAll('article[data-security]').length,10);assert.equal(securityDesk.querySelectorAll('[data-security-details]').length,10);assert.equal(securityDesk.querySelectorAll('[data-security-create]').length,0);
 assert.equal(ui.card(ui.views.cryptosecurities[1].card_id).querySelector('strong').textContent,'Security wallet 02');
 assert.doesNotMatch(securityDesk.textContent,/Demo security|DEMO0|Demo wallet|99\.999\.999|99,999,999/);
 assert.match(ui.card(ui.views.cryptosecurities[0].card_id).textContent,/Source holding30\.000\.000\.000 units/);
 assert.equal(ui.card(ui.views.cryptosecurities[1].card_id).querySelector('[data-security-solana-receive]').disabled,false);
 assert.ok(document.querySelector('.security-conversion'));assert.equal(document.querySelectorAll('[data-security-send]:not(:disabled)').length,0);
 assert.equal(ui.calls.some(call=>call.input),false,'opening the scroller cannot create wallets or holdings');
});

test('booked security balance and Send use one exact custody account while Receive shows its real address and QR',async()=>{
 const card=booked(),wallet=custody(),qr='data:image/png;base64,cmVhbC1yZXNwb25zZQ==';
 const ui=await setup({cardRows:[card],wallets:[wallet],action:async(path,input)=>path==='crypto/wallet'?{address_id:'address-1',user_id:1,network:'ETHEREUM',public_address:address,qr}:undefined});
 const element=ui.card(card.card_id);assert.match(element.textContent,/Available10,023456789012345677/);assert.match(element.textContent,/Reserved0,100000000000000001/);
 assert.equal(element.querySelector('.security-wallet-address').textContent,address);element.querySelector('[data-security-send]').click();assert.equal(ui.sent[0],wallet);
 await element.querySelector('[data-security-receive]').onclick();const dialog=document.querySelector('dialog');assert.equal(dialog.parentElement,document.body);assert.equal(dialog.querySelectorAll('[aria-label=Close]').length,1);assert.equal(dialog.querySelector('img').src,qr);
 await dialog.querySelector('[data-security-copy]').onclick();await dialog.querySelector('[data-security-share]').onclick();assert.deepEqual(ui.copied,[address]);assert.match(ui.shared[0].text,new RegExp(address));
 assert.deepEqual(ui.calls.filter(c=>c.path==='crypto/wallet').map(c=>c.input),[{addressId:'address-1'}]);assert.equal(ui.calls.some(c=>/securities\/wallet|securities\/prepare|actions\/submit/.test(c.path)),false);
 dialog.querySelector('[aria-label=Close]').click();assert.equal(document.querySelector('dialog'),null);
});

test('wrong holder, chain, token, address or account scope never exposes a security Send button',async()=>{
 const card=booked(),ui=await setup({cardRows:[card]});
 const mismatches=[{user_id:'2'},{network:'POLYGON'},{currency_code:'AG'},{address_id:'other-id'},{public_address:otherAddress},{wallet_scope:'FUNDING'}];
 for(const changed of mismatches){ui.views.cryptowallets=[custody(changed)];await ui.remount();assert.equal(ui.card(card.card_id).querySelector('[data-security-send]'),null,JSON.stringify(changed));assert.equal(ui.card(card.card_id).querySelector('dd').textContent,'—');}
 ui.views.cryptowallets=[custody({}),custody({account_id:'ambiguous-second'})];await ui.remount();assert.equal(ui.card(card.card_id).querySelector('[data-security-send]'),null,'ambiguous duplicate mappings must not select an account');
});

test('Create receiving wallet requires the chosen institution and EVM chain and retries the same request identity',async()=>{
 const stored=cards();stored[1].network='POLYGON';let attempts=0;const ui=await setup({cardRows:stored,action:async(path,input,key,views)=>{
  if(path!=='crypto/securities/wallet')return undefined;
  if(++attempts===1)throw Error('Retry this wallet request.');
  const card=views.cryptosecurities.find(c=>c.card_id===input.cardId);Object.assign(card,{user_id:input.userId,network:input.network,wallet_address_id:'created-address',wallet_public_address:otherAddress});
  return {address_id:'created-address',user_id:input.userId,network:input.network,public_address:otherAddress};
 }}),id=ui.views.cryptosecurities[1].card_id;
 await ui.card(id).querySelector('[data-security-create]').onclick();let dialog=document.querySelector('dialog'),form=dialog.querySelector('form');
 assert.equal(dialog.parentElement,document.body);assert.equal(form.elements.userId.value,'');assert.equal(form.elements.network.value,'POLYGON');assert.deepEqual([...form.elements.userId.options].map(o=>o.value),['','1','2']);assert.deepEqual([...form.elements.network.options].map(o=>o.value),['','POLYGON']);
 form.elements.userId.value='2';form.elements.network.value='POLYGON';await form.onsubmit({preventDefault(){}});assert.equal(form.querySelector('.form-error').textContent,'Retry this wallet request.');assert.equal(document.querySelector('[data-crypto-error]').textContent,'');
 await form.onsubmit({preventDefault(){}});const requests=ui.calls.filter(c=>c.path==='crypto/securities/wallet');assert.equal(requests.length,2);assert.equal(requests[0].key,requests[1].key);assert.deepEqual(requests[0].input,{userId:'2',network:'POLYGON',cardId:id});
 assert.equal(document.querySelector('dialog'),null);assert.equal(ui.card(id).querySelector('.security-wallet-address').textContent,otherAddress);assert.ok(ui.card(id).querySelector('[data-security-receive]'));assert.equal(ui.card(id).querySelector('[data-security-send]'),null);assert.equal(ui.views.cryptosecurities[1].token_quantity,'99999999','wallet creation cannot change saved holdings');
});

test('wallet creation cancellation has no API mutation and a delayed response cannot reopen a closed window',async()=>{
 const stored=cards();stored[2].network='ETHEREUM';const pending=deferred(),ui=await setup({cardRows:stored,action:async path=>path==='crypto/securities/wallet'?pending.promise:undefined}),id=ui.views.cryptosecurities[2].card_id;
 await ui.card(id).querySelector('[data-security-create]').onclick();document.querySelector('[data-cancel]').click();assert.equal(ui.calls.some(c=>c.path==='crypto/securities/wallet'),false);
 await ui.card(id).querySelector('[data-security-create]').onclick();const dialog=document.querySelector('dialog'),form=dialog.querySelector('form');form.elements.userId.value='1';form.elements.network.value='ETHEREUM';const saving=form.onsubmit({preventDefault(){}});await form.onsubmit({preventDefault(){}});dialog.querySelector('[aria-label=Close]').click();pending.resolve({address_id:'late',user_id:'1',network:'ETHEREUM',public_address:address});await saving;
 assert.equal(document.querySelector('dialog'),null);assert.equal(ui.calls.filter(c=>c.path==='crypto/securities/wallet').length,1);
});

test('receiving identity mismatch remains in its popup and late reads cannot replace another window',async()=>{
 const pending=deferred(),card=booked();let mode='mismatch';const ui=await setup({cardRows:[card],action:async path=>path==='crypto/wallet'?(mode==='mismatch'?{address_id:'address-1',user_id:'2',network:'ETHEREUM',public_address:address,qr:'data:image/png;base64,eA=='}:pending.promise):undefined});
 await ui.card(card.card_id).querySelector('[data-security-receive]').onclick();assert.match(document.querySelector('[data-security-receive-error]').textContent,/does not match/);assert.equal(document.querySelector('.crypto-qr'),null);assert.equal(document.querySelector('[data-crypto-error]').textContent,'');document.querySelector('[aria-label=Close]').click();
 mode='delayed';const reading=ui.card(card.card_id).querySelector('[data-security-receive]').onclick();document.querySelector('[aria-label=Close]').click();pending.resolve({address_id:'address-1',user_id:'1',network:'ETHEREUM',public_address:address,qr:'data:image/png;base64,eA=='});await reading;assert.equal(document.querySelector('dialog'),null);
});

test('preparing an empty slot selects only a portfolio holding and opens its Solana converter',async()=>{
 const ui=await setup({action:async path=>path.startsWith('portfolio/solana-receiver/')?{network:'SOLANA',address:'bank-signer'}:undefined});
 const position='11111111-1111-4111-8111-111111111111';
 ui.views.securitypositions=[{position_id:position,user_id:'1',account_role:'INSTITUTION',name:'Registered company shares',available_quantity:'175'}];
 await ui.remount();await ui.card(ui.views.cryptosecurities[1].card_id).querySelector('[data-security-details]').onclick();
 await document.querySelector('[data-real-prepare]').onclick();const el=document.querySelector('dialog'),source=el.querySelector('[name=positionId]');
 assert.equal(el.querySelectorAll('select').length,1);source.value=position;await source.onchange();
 assert.equal(el.querySelector('[data-conversion-address]').textContent,'bank-signer');
 assert.equal(el.querySelector('[data-source-quantity]').textContent,'175');
 const link=new URL(el.querySelector('[data-converter-link]').href);
 assert.equal(link.origin,'https://bank.avispay.online');assert.match(link.searchParams.get('portfolioHolding'),/^portfolio:[0-9a-f]{64}$/);
 assert.equal(link.hash,'#wallets');assert.equal(ui.calls.some(c=>c.path==='crypto/securities/prepare'),false);
});

test('selecting another security cancels a delayed Treasury-source registration window',async()=>{
 const pending=deferred();let delay=false;const cardRows=cards();cardRows[0].sourceHolding={bookingId,positionId:null,userId:'1',quantity:'30000000000',name:'AVISPay PLC shares',assetType:'STOCK',source:'Treasury register'};
 const ui=await setup({cardRows,action:async path=>delay&&path==='views/treasurypositions'?pending.promise:undefined});delay=true;
 const opening=document.querySelector('[data-real-prepare]').onclick();await ui.card(cardRows[1].card_id).querySelector('[data-security-details]').onclick();pending.resolve({rows:ui.views.treasurypositions});await opening;
 assert.equal(document.querySelector('dialog'),null);assert.match(document.querySelector('[data-security-detail] h3').textContent,/Security wallet 02/);
});

test('an existing EVM wallet on the card is never offered as an issuance destination',async()=>{
 const rows=cards();rows[1]={...rows[1],user_id:'1',network:'ETHEREUM',wallet_address_id:'address-1',wallet_public_address:address};
 const ui=await setup({cardRows:rows,wallets:[custody()]});await ui.card(rows[1].card_id).querySelector('[data-security-details]').onclick();
 await document.querySelector('[data-real-prepare]').onclick();const el=document.querySelector('dialog');
 assert.equal(el.querySelector('[name=addressId],[name=network]'),null);assert.doesNotMatch(el.textContent,/ETHEREUM|Institution blockchain wallet/);assert.match(el.textContent,/Solana/);
});

test('the Solana card opens its QR, copy and share tools in Receive and keeps them out of the converter details',async()=>{
 const wallet={id:'41',userId:'1',address:'So11111111111111111111111111111111111111112',qr:'data:image/png;base64,YWJj'};
 const rows=cards();rows[0].solanaWallets=[wallet];
 const ui=await setup({cardRows:rows,action:path=>path==='crypto/wallet'?{address_id:wallet.id,user_id:'1',network:'SOLANA',public_address:wallet.address,qr:wallet.qr}:undefined});
 const detail=document.querySelector('.security-conversion'),card=ui.card(rows[0].card_id);
 assert.ok(detail.children[1].querySelector('canvas[tabindex="0"]'));assert.doesNotMatch(detail.textContent,/Solana receiving address|Copy address/);
 assert.doesNotMatch(card.textContent,/aAVISP|Receiving wallet|Create receiving wallet|Details|Delivery standard|Selling terms/);
 assert.match(card.textContent,/Available/,'Solana card shows Available');assert.match(card.textContent,/Reserved/,'Solana card shows Reserved');
 const dds=[...card.querySelectorAll('dl dd')].map(dd=>dd.textContent);assert.equal(dds[0],'—','Available dash');assert.equal(dds[1],'—','Reserved dash');
 const receive=card.querySelector('[data-security-solana-receive]');await receive.onclick();
 const popup=document.querySelector('dialog');assert.equal(popup.querySelector('img').src,wallet.qr);
 await popup.querySelector('[data-security-copy]').onclick();await popup.querySelector('[data-security-share]').onclick();assert.deepEqual(ui.copied,[wallet.address]);assert.ok(ui.shared[0].text.includes(wallet.address));
});
test('wallet card displays the registered delivery and selling terms and authorizes the same custody account as the principal wallet',async()=>{
 const item=booked(),w=custody({asset_source:'SECURITY'});
 item.sourceHolding={userId:'1',deliveryTerms:'Delivery to the named custodian',sellingTerms:'Limit order in CHF'};
 const ui=await setup({cardRows:[item],wallets:[w],action:async path=>path==='views/walletdelegations'?{rows:[
  {account_id:w.account_id,state:'ACTIVE',quantity:'0.09',delegation_id:'a'},
  {account_id:'different',state:'ACTIVE',quantity:'22'}
 ]}:path==='crypto/trading/delegate-wallet'?{}:undefined});
 const card=ui.card(item.card_id);
 assert.equal(card.querySelector('.wallet-robot-frozen').textContent,document.querySelector('[data-wallet-group] .wallet-robot-frozen').textContent);
 assert.match(card.textContent,/0,09 aAVISP/);assert.match(card.textContent,/Delivery to the named custodian/);assert.match(card.textContent,/Limit order in CHF/);
 card.querySelector('[data-security-delegate]').click();const popup=document.querySelector('.wallet-trading-popup');
 const amount=popup.querySelector('input[data-allocate-quantity]');amount.value='2';amount.dispatchEvent(new ui.dom.window.Event('input'));
 const consent=popup.querySelector('[data-consent]');consent.checked=true;consent.onchange();
 await popup.querySelector('[data-confirm]').onclick();
 assert.deepEqual(ui.calls.find(c=>c.path==='crypto/trading/delegate-wallet').input,{accountId:w.account_id,amount:'2',consent:true});
});

test('Portfolio positions share a receiver while the security scroller routes Send to each booked SPL account',async()=>{
 const ui=await setup({cardRows:[]}),addr='So11111111111111111111111111111111111111112';
 const positions=['Shares','Notes'].map((name,i)=>({position_id:'34000000-0000-4000-8000-'+String(i+1).padStart(12,'0'),security_id:'sec'+i,user_id:'1',name,short_name:name,account_role:'INSTITUTION',kind:'share',quantity:'100',currency_code:'CHF'}));
 ui.views.securitypositions=positions;
 ui.views.portfoliosecuritywallets=positions.map((p,i)=>({...p,id:'41',address:addr,userId:'1',recordId:'AVRT-20261129-00000'+i,status:'BOOKED',mint:'mint'+i,artId:String(i+1).repeat(64)}));
 ui.views.cryptowallets=ui.views.portfoliosecuritywallets.map((r,i)=>custody({account_id:'account'+i,network:'SOLANA',public_address:addr,address_id:'41',asset_source:'SECURITY',currency_code:r.recordId,asset_id:'rolling:'+r.recordId,contract_address:r.mint}));
 await ui.remount();
 for(let i=0;i<2;i++){
  const card=ui.card('position:'+positions[i].position_id);
  assert.equal(card.querySelector('strong').textContent,positions[i].name);
  assert.match(card.querySelector('img').src,new RegExp(ui.views.portfoliosecuritywallets[i].artId));
  for(const tool of ['delegate','buy','solana-receive','hide','send'])assert.equal(card.querySelector('[data-security-'+tool+']').disabled,false);
  assert.ok(!card.textContent.includes(addr));
  card.querySelector('[data-security-send]').click();assert.equal(ui.sent.at(-1).account_id,'account'+i);
  document.querySelector('dialog [aria-label=Close]').click();
 }
});
