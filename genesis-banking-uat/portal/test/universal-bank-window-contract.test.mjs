import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createFinTerminalSwitch} from '../public/fin-terminal-switch.mjs';
import {createCheckoutIpAdminControls,checkoutIpHandlerUrl} from '../public/checkout-ip.mjs';

// RED acceptance contract: the identified task surfaces are not yet migrated.
// Do not merge this suite separately from the bank window migration. Keep all
// existing transaction, ledger, permissions, idempotency and session tests.
const groups=[
 {file:'accounts.mjs',cases:[['account-details','async function open(id,isBackoffice=false)'],['common-account-statement','backoffice-accounts/'],['suspense-account-statement','SUSPENSE'],['account-movement','async function movement(']],legacy:/\.showModal\s*\(/},
 {file:'nostro-clearing.mjs',cases:[['nostro-statement','createNostroStatements'],['external-bank-movements','External bank statements']],legacy:/\.showModal\s*\(/},
 {file:'portfolio.mjs',cases:[['security-buy-sell','async function openTrade('],['security-holding-editor','async function openRecord('],['treasury-booking','async function openTreasuryBooking('],['registered-holding','async function registerCard('],['security-add','Add security'],['exchange-order','async function viewOrder('],['coin-holding','async function openCoin(']],legacy:/\.showModal\s*\(/},
 {file:'payment-wizard.mjs',cases:[['payment-wizard','function open(initial='],['payment-details','async function view(id)'],['prepared-payment-review','function reviewPrepared(']],legacy:/\.showModal\s*\(/},
 {file:'app.mjs',cases:[['card-issuance','issuecard:'],['card-load','loadcard:'],['external-card-registration','externalcard:'],['external-card-load','loadexternal:'],['suspense-transfer','suspense:'],['manual-settlement','settletransfer:'],['coded-card-redeem','redeemcode:'],['coded-card-release','cancelcode:'],['nostro-editor','editcashaccount:'],['nostro-gateway','nostrogateway:'],['bank-connector','bankprofile:'],['crypto-offer','cryptooffer:'],['crypto-buy','buycrypto:'],['crypto-fiat-conversion','sellcrypto:']],legacy:/\$\('#form-dialog'\)\.showModal\s*\(/},
 {file:'cards.mjs',cases:[['card-account','createCardManager'],['card-pin','data-pin'],['card-delivery','data-encrypted']],legacy:/\.showModal\s*\(/},
 {file:'abiq-generator.mjs',cases:[['abiq-generator','Generate ABIQ number'],['abiq-assignment','return {open,assign,close}']],legacy:/\.showModal\s*\(/},
 {file:'account-cleanup.mjs',cases:[['account-review','openAccountCleanup']],legacy:/\.showModal\s*\(/},
 {file:'card-message.mjs',cases:[['encrypted-card-reader','openCardMessage']],legacy:/\.showModal\s*\(/},
 {file:'crypto-workspace.mjs',cases:[['institution-wallet-receive','Receive · '],['security-wallet-receive','receiveSecurityWallet'],['security-wallet-create','createSecurityReceivingWallet'],['wallet-withdraw','function send(holding'],['wallet-purchase','function buy(holding'],['wallet-receive','function receive(key'],['wallet-activity','Wallet activity · '],['security-conversion','Prepare ']],legacy:/\.showModal\s*\(/},
 {file:'rolling-converter-admin.mjs',cases:[['rolling-converter','mountRollingConverterAdmin'],['converter-booking','function openBooking(']],legacy:/createElement\('iframe'\)|\.showModal\s*\(/},
 {file:'crypto-basket.mjs',cases:[['basket-authorization','resumeBasketAuthorization'],['checkout-management','openCheckoutManagement']],legacy:/\.showModal\s*\(/},
 {file:'fin-peer.mjs',cases:[['financial-peer-register','createFinPeer']],legacy:/\.showModal\s*\(/},
 {file:'checkout-ip.mjs',cases:[['payment-proof','createCheckoutIpProof'],['draft-proof','openDraft:']],legacy:/\.showModal\s*\(/}
];
const read=file=>readFileSync(new URL('../public/'+file,import.meta.url),'utf8');

test('bank migration register has unique source-backed task surfaces',()=>{
 const ids=groups.flatMap(g=>g.cases.map(([id])=>id));assert.ok(ids.length>=40);assert.equal(ids.length,new Set(ids).size);
 for(const group of groups){const source=read(group.file);for(const [id,evidence] of group.cases)assert.ok(source.includes(evidence),id+' evidence moved: review inventory');}
});
for(const {file,cases,legacy} of groups)test(file+' / standalone task surfaces: '+cases.map(([id])=>id).join(', '),()=>{
 // This is a source-level migration gate, not evidence that a physical window
 // was opened. Move whole service shells out of blocking dialogs/frames.
 // A real inline confirmation, embedded PDF rendering or provider field is
 // not a standalone service; narrow the gate to the migrated shell if needed.
 assert.doesNotMatch(read(file),legacy,'legacy standalone service presentation remains in '+file);
});

function controlFixture({native=true}={}){
 const launches=[],browser=[],intervals=new Map();let sequence=0;
 const button={dataset:{},disabled:false,setAttribute(){},focus(){}};
 const problem={textContent:''};
 const panel={isConnected:true,querySelector(selector){return selector.endsWith('-error]')?problem:button;},matches(){return true;},addEventListener(){}};
 const windowApi={location:new URL('https://bank.avispay.online/admin#payments'),crypto:{randomUUID},screen:{availWidth:1440,availHeight:900},setInterval(fn){intervals.set(++sequence,fn);return sequence;},clearInterval(id){intervals.delete(id);},open(...args){browser.push(args);return null;}};
 const child={closed:false,focus(){},close(){this.closed=true;}};
 if(native)windowApi.avisDesktop={openWindow(url,options){launches.push({url,options});return child;}};
 const root={defaultView:windowApi,activeElement:null,body:{}};
 return {launches,browser,intervals,button,problem,panel,windowApi,root,child};
}
test('FinTerminal switch uses the native adapter, not a browser tab; target is the existing bank service',()=>{
 const f=controlFixture(),ctl=createFinTerminalSwitch({root:f.root,windowApi:f.windowApi});
 ctl.bind(f.panel);try{f.button.onclick();assert.equal(f.browser.length,0);assert.equal(f.launches.length,1);
 const url=new URL(f.launches[0].url,f.windowApi.location);assert.equal(url.origin,'https://bank.avispay.online');assert.equal(url.pathname,'/fin-terminal');assert.equal(url.searchParams.get('own'),'1');
 }finally{ctl.close();}
});
test('manual IP handler uses the native adapter, retains the cross-origin destination and never selects a checkout automatically',()=>{
 const f=controlFixture(),ctl=createCheckoutIpAdminControls({root:f.root,windowApi:f.windowApi});
 ctl.bind(f.panel);try{f.button.onclick();assert.equal(f.browser.length,0);assert.equal(f.launches.length,1);
 const url=new URL(f.launches[0].url);const expected=new URL(checkoutIpHandlerUrl(null));
 assert.equal(url.origin,expected.origin);assert.equal(url.pathname,expected.pathname);
 assert.equal(url.searchParams.has('checkoutRequest'),false);assert.equal(url.searchParams.get('own'),'1');
 assert.match(new URLSearchParams(url.hash.slice(1)).get('managementToken')||'',/^[a-f0-9-]{36}$/i);
 }finally{ctl.close();}
});
test('row-specific IP handler cannot directly open an anonymous browser tab',()=>{
 assert.doesNotMatch(read('app.mjs'),/openHandler:\s*record\s*=>\s*window\.open\([^,\n]+,\s*['_"]?_blank/);
 const id='fixture-only';assert.equal(new URL(checkoutIpHandlerUrl({requestId:id})).searchParams.get('checkoutRequest'),id);
});
test('manual IP browser fallback must request a popup rather than an ordinary new tab',()=>{
 // Retain the authenticated management MessageChannel and opener isolation.
 // The existing blank-to-trusted-origin handoff may be kept internally.
 assert.doesNotMatch(read('checkout-ip.mjs'),/windowApi\.open\('about:blank',name\)/);
});
