import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {accountTiles,createAccountGroups,accountSummaryTable} from '../public/accounts.mjs';

// The bank owner: "the account section must be edited into tiles forming" - each back-office group (Common, Suspense, NOSTRO)
// and each account holder a tile; a tap opens its accounts in a window of their own.
const originalDocument=globalThis.document,windows=[];
afterEach(()=>{
 for(const dom of windows.splice(0))dom.window.close();
 if(originalDocument===undefined)delete globalThis.document;else globalThis.document=originalDocument;
});
function setup(){
 const dom=new JSDOM('<!doctype html><main></main>',{url:'https://bank.invalid'});windows.push(dom);
 globalThis.document=dom.window.document;
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;};
 return dom.window.document;
}
const account=(id,user,name,type,role,currency)=>({account_id:id,user_id:user,full_name:name,display_name:name,account_type:type,account_role:role,
 wallet_scope:'FUNDING',status:'ACTIVE',currency_code:currency,network:null,abiq_iban:null,account_reference:'INTERNAL-'+id,available_balance:'10',locked_balance:'0',credit:'10',debit:'0'});
const plcEur=account('plc-eur','1','AVISPay PLC','BUSINESS','INSTITUTION','EUR'),plcUsd=account('plc-usd','1','AVISPay PLC','BUSINESS','INSTITUTION','USD');
// The duplicate "AVISPay PLC" record (a second user, kept as data) must fold into the same institution tile.
const plcDupChf=account('plc-dup-chf','3','AVISPay PLC','PERSONAL','CUSTOMER','CHF');
const person=account('person-eur','2','Fixture <b>holder</b>','PERSONAL','CUSTOMER','EUR');
const common=account('common-eur',null,'Common settlement','COMMON',null,'EUR'),suspenseEur=account('suspense-eur',null,'Suspense review','SUSPENSE',null,'EUR'),
 suspenseChf=account('suspense-chf',null,'Suspense review','SUSPENSE',null,'CHF');
const nostro={cash_account_id:'nostro-usd',institution_name:'Fixture correspondent',currency_code:'USD'};
const labels=main=>[...main.querySelectorAll('.treasury-tile-open')].map(button=>button.getAttribute('aria-label'));

test('AVISPay PLC is the Core Institution: its accounts (and the duplicate record) merge into one tile, the real people are account holders',()=>{
 const doc=setup(),main=doc.querySelector('main');
 main.innerHTML=accountTiles({holders:[plcEur,plcUsd,plcDupChf,person],backoffice:[common,suspenseEur,suspenseChf],nostro:[nostro]});
 // The owner: call the back-office section "AVISPay Core Institution" and merge AVISPay into one row of it.
 assert.deepEqual([...main.querySelectorAll('.treasury-group-head h2')].map(h=>h.textContent),['AVISPay Core Institution','Account holders']);
 assert.deepEqual(labels(main),['Open AVISPay Core Institution accounts','Open Common Account','Open Suspense Account','Open NOSTRO','Open accounts of Fixture <b>holder</b>']);
 const tile=selector=>{const button=main.querySelector(selector);return [...button.children].map(part=>part.textContent);};
 // One institution tile for both AVISPay PLC records (users 1 and 3), three accounts, their currencies merged.
 assert.deepEqual(tile('[data-account-group="INSTITUTION"]'),['AVISPay Core','AVISPay PLC','3 accounts','EUR · USD · CHF']);
 assert.deepEqual(tile('[data-account-group="SUSPENSE"]'),['AVISPay Core','Suspense Account','2 accounts','EUR · CHF']);
 assert.deepEqual(tile('[data-account-group="NOSTRO"]'),['AVISPay Core','NOSTRO','1 account','USD']);
 assert.equal(main.querySelector('[data-account-holder="1"]'),null,'the institution is not a frontend account holder');
 assert.equal(main.querySelector('[data-account-holder="3"]'),null,'the duplicate is not a frontend account holder');
 assert.deepEqual(tile('[data-account-holder="2"]'),['Personal · User 2','Fixture <b>holder</b>','1 account','EUR']);
 assert.equal(main.querySelector('b'),null,'names are shown as text');
 assert.equal(main.querySelectorAll('[data-account-row],table').length,0);
});

test('the account type filter keeps only the tiles of that type (the institution tile shows in the full view)',()=>{
 const doc=setup(),main=doc.querySelector('main');
 for(const [type,expected] of [['PERSONAL',['Open accounts of Fixture <b>holder</b>']],['BUSINESS',[]],['COMMON',['Open Common Account']],['SUSPENSE',['Open Suspense Account']]]){
  main.innerHTML=accountTiles({holders:[plcEur,plcUsd,person],backoffice:[common,suspenseEur],nostro:[nostro],type});
  assert.deepEqual(labels(main),expected,type);
  assert.equal(main.querySelectorAll('.treasury-group').length,1,type);
 }
 main.innerHTML=accountTiles({});
 assert.deepEqual([...main.querySelectorAll('.panel-empty')].map(p=>p.textContent),['No account holders yet.']);
 assert.deepEqual(labels(main),['Open Common Account','Open Suspense Account','Open NOSTRO']);
});

test('a tile opens its accounts in their own window, painted anew after the page is read again and closed with its ×',()=>{
 const doc=setup();let rows=[plcEur,plcUsd];const bound=[];
 const groups=createAccountGroups({content:key=>key==='1'&&rows.length?{title:'AVISPay PLC',subtitle:'Institution · User 1',html:accountSummaryTable(rows,'Accounts')}:null,
  bind:root=>bound.push(root.querySelectorAll('[data-account-row]').length)});
 const dialog=doc.querySelector('dialog.account-group-dialog');
 groups.open('1');
 assert.equal(dialog.open,true);assert.equal(dialog.querySelector('h2').textContent,'AVISPay PLC');assert.equal(dialog.querySelector('.dialog-heading p').textContent,'Institution · User 1');
 assert.equal(dialog.querySelectorAll('[data-account-row]').length,2);assert.deepEqual(bound,[2],'the window\'s accounts get their tools');
 rows=[plcEur];groups.refresh();
 assert.equal(dialog.querySelectorAll('[data-account-row]').length,1);assert.deepEqual(bound,[2,1]);
 dialog.querySelector('button[aria-label="Close AVISPay PLC"]').click();
 assert.equal(dialog.open,false);assert.equal(dialog.childElementCount,0);
 groups.refresh();assert.equal(dialog.open,false,'a closed window stays closed when the page is read again');
 rows=[];groups.open('1');assert.equal(dialog.open,false,'a holder no longer there opens nothing');
 rows=[plcEur];groups.open('1');const cancel=new doc.defaultView.Event('cancel',{cancelable:true});dialog.dispatchEvent(cancel);
 assert.equal(cancel.defaultPrevented,true);assert.equal(dialog.open,false);assert.equal(dialog.childElementCount,0);
});
