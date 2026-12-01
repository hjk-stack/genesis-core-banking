import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {nostroRegisterTable,nostroMovementsTable,intermediaryBankTable,intermediaryFields,bindIntermediaryFields,combinedNostroInput,createNostroStatements,
 custodyFields,bindCustodyFields,custodyTicketFields,bindCustodyTicket,custodyTicketInput,custodyTicketsTable,createCustodyTickets} from '../public/nostro-clearing.mjs';

const cash='11000000-0000-4000-8000-000000000001',intermediaryId='12000000-0000-4000-8000-000000000001';
const statementId='13000000-0000-4000-8000-000000000001';
const account={cashAccountId:cash,institutionName:'External Fixture Bank',accountNumber:'EXTERNAL-ACCOUNT-01',bic:'TESTGB2LXXX',currency:'EUR'};
const header={statementId,reference:'BANK-STATEMENT-01',currency:'EUR',openingBalance:'125.000000000000000001',closingBalance:'225.250000000000000001',importedAt:'2026-11-23T09:30:00Z',entryCount:2};
const entries=[{bankReference:'BANK-CREDIT-01',direction:'CREDIT',amount:'110.250000000000000001'},{bankReference:'BANK-DEBIT-02',direction:'DEBIT',amount:'10.000000000000000001'}];
const row={cash_account_id:cash,institution_name:account.institutionName,institution_type:'CORRESPONDENT_BANK',iban_or_account_no:account.accountNumber,bic_code:account.bic,currency_code:'EUR',bank_address:'1 Bank Road',account_name:'Settlement holder',aba:'',bank_reference:'BANK-REG-01',available_balance:'999999999',locked_balance:'888888888',bank_connectors:'PRIVATE_CONNECTOR_VALUE',card_gateways:'PRIVATE_GATEWAY_VALUE',intermediaries:[]};
const record={intermediaryId,bankName:'Transit Fixture Bank',bankAddress:'2 Transit Road',accountName:'Transit holder',aba:'',reference:'TRANSIT-01',bic:'TESTGB2LXXX',accountNumber:'TRANSIT-ACCOUNT'};
const flush=async()=>{for(let n=0;n<4;n++)await new Promise(resolve=>setImmediate(resolve));};
const doc=html=>new JSDOM('<!doctype html><body>'+html+'</body>',{url:'https://bank.invalid/'});

test('NOSTRO register exposes actual bank details, four columns and every existing management action',()=>{
 const dom=doc(nostroRegisterTable([row]));try{
  const d=dom.window.document;
  assert.deepEqual([...d.querySelectorAll('th')].map(x=>x.textContent),['Bank / account details','External settlement account','Currency','Manage']);
  assert.equal(d.querySelectorAll('tbody tr td').length,4);assert.match(d.body.textContent,/EXTERNAL-ACCOUNT-01/);assert.match(d.body.textContent,/TESTGB2LXXX/);
  for(const action of ['edit','mirror','gateway','bank','statements'])assert.equal(d.querySelector('[data-nostro-'+action+']').dataset['nostro'+action[0].toUpperCase()+action.slice(1)],cash);
  assert.doesNotMatch(d.body.textContent,/999999999|888888888|PRIVATE_CONNECTOR_VALUE|PRIVATE_GATEWAY_VALUE/);
  assert.equal(d.querySelector('.nostro-intermediary-details'),null);
  assert.match(nostroMovementsTable([{created_at:'2026-11-23',institution_name:'Internal bank',direction:'DEBIT',amount:'1',running_balance:'3',external_reference:'LEDGER-REF',source:'MANUAL',event_type:'MIRROR'}]),/Internal clearing ledger/);
  assert.match(nostroMovementsTable([{external_reference:'LEDGER-REF'}]),/LEDGER-REF/);
 }finally{dom.window.close();}
});

test('intermediary presentation hides placeholders while retaining real partial records and escaping bank text',()=>{
 const rows=[{...record,bankName:'TBA',bankAddress:'N/A',accountName:'NA',reference:'—',bic:'',accountNumber:''},{...record,intermediaryId:'partial',bankName:'',bankAddress:'',accountName:'',reference:'',bic:'TESTGB2LXXX',accountNumber:'<img src=x>'}];
 const before=structuredClone(rows),dom=doc(nostroRegisterTable([{...row,intermediaries:rows}]));try{
  const d=dom.window.document;assert.equal(d.querySelectorAll('[data-nostro-intermediary]').length,1);
  assert.match(d.body.textContent,/TESTGB2LXXX/);assert.match(d.body.textContent,/<img src=x>/);assert.equal(d.querySelector('img'),null);
  assert.doesNotMatch(d.querySelector('.nostro-intermediary-details').textContent,/TBA|N\/A|Account: NA|—/);assert.deepEqual(rows,before);
  const empty=doc(intermediaryBankTable([{bank_name:'TBA',bank_address:'N/A',account_name:'NA',reference:'—'}]));
  try{assert.equal(empty.window.document.querySelectorAll('tbody tr').length,0);}finally{empty.window.close();}
 }finally{dom.window.close();}
});

function formFixture(editing=false,rows=[]){
 const dom=doc('<form><input name="cashAccountId" value="'+cash+'"><input name="bankName" value="External Fixture Bank">'+intermediaryFields(editing)+'</form>'),form=dom.window.document.querySelector('form');
 if(editing)bindIntermediaryFields(form,rows);
 return {dom,form,build:()=>combinedNostroInput(new dom.window.FormData(form),form),select:id=>{form.elements.intermediarySelector.value=id;form.elements.intermediarySelector.dispatchEvent(new dom.window.Event('change'));}};
}

test('new intermediary fields are blank and optional; NOSTRO-only saves omit the intermediary object',()=>{
 const h=formFixture();try{
  for(const input of h.form.querySelectorAll('.incoming-intermediary-fields input')){assert.equal(input.value,'');assert.equal(input.required,false);}
  assert.equal(h.form.checkValidity(),true);assert.equal(Object.hasOwn(h.build(),'intermediary'),false);
  h.form.elements.intermediaryBankAddress.value='3 Optional Road';
  assert.deepEqual(h.build().intermediary,{bankName:'',bankAddress:'3 Optional Road',accountName:'',aba:'',reference:'',bic:'',accountNumber:''});
  h.form.elements.intermediaryAba.value='123';assert.equal(h.form.checkValidity(),false,'entered ABA retains its validation');
 }finally{h.dom.window.close();}
});

test('editing starts with no selected intermediary and preserves explicitly selected records unless changed',()=>{
 const original={...record,bic:'N/A'},snapshot=structuredClone(original),h=formFixture(true,[original,{intermediaryId:'blank',bankName:null,reference:null}]);try{
  assert.equal(h.form.elements.intermediarySelector.value,'');
  for(const input of h.form.querySelectorAll('.incoming-intermediary-fields input')){assert.equal(input.value,'');assert.equal(input.disabled,true);assert.equal(input.required,false);}
  assert.equal(h.build().intermediary,undefined);assert.equal(h.form.elements.intermediarySelector.options[3].textContent,'blank');
  h.select(intermediaryId);assert.equal(h.form.elements.intermediaryBankName.value,original.bankName);assert.equal(h.form.elements.intermediaryBic.value,'');assert.equal(h.build().intermediary,undefined);
  h.form.elements.bankName.value='Amended NOSTRO name';assert.equal(h.build().intermediary,undefined);
  h.form.elements.intermediaryBankAddress.value='Changed by operator';
  assert.deepEqual(h.build().intermediary,{...original,bankAddress:'Changed by operator'});assert.deepEqual(original,snapshot);
  h.select('');assert.equal(h.build().intermediary,undefined);
 }finally{h.dom.window.close();}
});

test('explicit clearing retains the intermediary ID and adding a new one starts without copied fields',()=>{
 const h=formFixture(true,[record]);try{
  h.select(intermediaryId);for(const input of h.form.querySelectorAll('.incoming-intermediary-fields input'))input.value='';
  assert.equal(h.build().intermediary.intermediaryId,intermediaryId);
  assert.equal(Object.values(h.build().intermediary).filter(Boolean).length,1);
  h.select('NEW');assert.equal(h.build().intermediary,undefined);
  for(const input of h.form.querySelectorAll('.incoming-intermediary-fields input')){assert.equal(input.value,'');assert.equal(input.disabled,false);}
  h.form.elements.intermediaryAccountNumber.value='NEW-ACCOUNT';assert.equal(h.build().intermediary.intermediaryId,undefined);assert.equal(h.build().intermediary.accountNumber,'NEW-ACCOUNT');
 }finally{h.dom.window.close();}
});

function statementFixture(api){
 const dom=doc('<button id="origin">Open</button><p id="unrelated"></p>');
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;};
 const calls=[],manager=createNostroStatements({root:dom.window.document,api:async path=>{calls.push(path);return api(path);}});
 return {dom,calls,manager,dialog:()=>dom.window.document.querySelector('[data-nostro-statement-dialog]'),close(){manager.close();dom.window.close();}};
}

test('external statements render only bank headers and entries with exact money and external credit/debit direction',async()=>{
 const h=statementFixture(path=>path.endsWith('/'+statementId)?{account,statement:header,entries}:{account,statements:[header],nextCursor:null});try{
  await h.manager.open(cash);const d=h.dom.window.document;assert.equal(h.dialog().open,true);
  assert.match(h.dialog().textContent,/125,000000000000000001/);assert.match(h.dialog().textContent,/Imported/);
  d.querySelector('[data-nostro-statement]').click();await flush();
  assert.equal(d.querySelectorAll('dialog').length,1);assert.match(h.dialog().textContent,/BANK-CREDIT-01/);assert.match(h.dialog().textContent,/Incoming \(credit\)/);assert.match(h.dialog().textContent,/Outgoing \(debit\)/);assert.match(h.dialog().textContent,/110,250000000000000001/);
  assert.doesNotMatch(h.dialog().textContent,/Running balance|Balance after|Booked balance|LEDGER-REF/);
  assert.deepEqual(h.calls,['nostro/'+cash+'/statements','nostro/'+cash+'/statements/'+statementId]);
  d.querySelector('[data-nostro-back]').click();await flush();assert.ok(d.querySelector('[data-nostro-statement]'));
 }finally{h.close();}
});

test('statement paging is bound to the selected external account and failures stay in its popup',async()=>{
 let fail=true;const cursor='opaque+account/cursor';
 const h=statementFixture(path=>{if(path.includes('?before=')){if(fail)throw Error('Could not read the selected statement page.');return {account,statements:[{...header,statementId:'older',reference:'OLDER-STATEMENT'}],nextCursor:null};}return {account,statements:[header],nextCursor:cursor};});try{
  await h.manager.open(cash);h.dialog().querySelector('[data-nostro-older]').click();await flush();
  assert.equal(h.dialog().querySelector('[data-nostro-older]').disabled,false);assert.match(h.dialog().querySelector('[role=alert]').textContent,/selected statement page/);assert.equal(h.dom.window.document.querySelector('#unrelated').textContent,'');
  fail=false;h.dialog().querySelector('[data-nostro-older]').click();await flush();
  assert.equal(h.calls[2],'nostro/'+cash+'/statements?before='+encodeURIComponent(cursor));assert.equal(h.dialog().querySelectorAll('[data-nostro-statement-row]').length,2);assert.equal(h.dialog().querySelector('[data-nostro-older]').hidden,true);assert.equal(h.dialog().querySelector('[role=alert]').textContent,'');
 }finally{h.close();}
});

test('closing or switching external accounts discards late statement responses and restores the launching control',async()=>{
 let respond;const h=statementFixture(path=>path.includes('/other/')?{account:{...account,cashAccountId:'other'},statements:[],nextCursor:null}:new Promise(resolve=>respond=resolve));try{
  const origin=h.dom.window.document.querySelector('#origin');origin.focus();const pending=h.manager.open(cash,origin);
  h.dialog().querySelector('.close').click();assert.equal(h.dialog(),null);assert.equal(h.dom.window.document.activeElement,origin);
  respond({account,statements:[header],nextCursor:null});await pending;assert.equal(h.dialog(),null);
  const previous=h.manager.open(cash,origin);await h.manager.open('other',origin);respond({account,statements:[header],nextCursor:null});await previous;
  assert.equal(h.dialog().querySelectorAll('[data-nostro-statement-row]').length,0);assert.doesNotMatch(h.dialog().textContent,/BANK-STATEMENT-01/);
  assert.match(h.dialog().textContent,/No external statements have been imported for this account/);
 }finally{h.close();}
});

test('NOSTRO edit authorization exposes ABIQ IBAN and Currency as manually correctible fields',()=>{
 const app=readFileSync(new URL('../public/app.mjs',import.meta.url),'utf8');
 assert.match(app,/editcashaccount:\{title:'NOSTRO & incoming intermediary'/);
 assert.match(app,/name="abiqIban" aria-label="ABIQ - IBAN"/);
 // The bank owner: "in the currency selector must be "Custodial" added and when that is selected then must become below several
 // options": the money currencies and Custodial, the custody connections right below the NOSTRO bank.
 assert.match(app,/select\('currency','Currency',\[\.\.\.currencies\.map\(c=>\[c,c\]\),\[CUSTODIAL,'Custodial'\]\]\)\+'<\/fieldset>'\+custodyFields\(\)\+intermediaryFields\(true\)/);
 assert.match(app,/bindCustodyFields\(form,record\);/);
 assert.match(app,/currency:record.currency_code\|\|''/);
 assert.match(app,/abiqIban:record.preferred_abiq_iban\|\|''/);
 assert.match(app,/\.placeholder=record.abiq_iban\|\|'Issued ABIQ IBAN'/);
});

// The bank owner: "in the currency selector must be "Custodial" added and when that is selected then must become below several options
// including SSI connection and broker API or manually trading ticket creation ... Make all possible option selectionable and manually
// fillable ... and a + for further gateways connections".
const ssiConnection={connectionId:'14000000-0000-4000-8000-000000000001',type:'SSI',details:{pset:'TESTGB2LXXX',agentBic:'TESTGB2L',safekeepingAccount:'SAFE-001',market:'Fixture market'},apiKey:false};
const brokerConnection={connectionId:'14000000-0000-4000-8000-000000000002',type:'BROKER_API',details:{brokerName:'Fixture Broker',apiAddress:'https://broker.invalid/api'},apiKey:true};
const deskConnection={connectionId:'14000000-0000-4000-8000-000000000003',type:'TRADE_TICKET',details:{deskName:'Fixture desk',deliveryWay:'EMAIL',address:'desk@bank.invalid'},apiKey:false};
function custodyFixture(record={}){
 const dom=doc('<form><input name="cashAccountId" value="'+cash+'"><select name="currency"><option value="">Select…</option><option value="EUR">EUR</option><option value="CUSTODIAL">Custodial</option></select>'+custodyFields()+intermediaryFields(true)+'</form>');
 const form=dom.window.document.querySelector('form'),fieldset=form.querySelector('[data-custody]');
 form.elements.currency.value='EUR';bindIntermediaryFields(form,[]);bindCustodyFields(form,{currency_code:'EUR',...record});
 const change=(field,value)=>{field.value=value;field.dispatchEvent(new dom.window.Event('change',{bubbles:true}));};
 const blocks=()=>[...fieldset.querySelectorAll('[data-custody-slot]')];
 const type=(block,value)=>change(block.querySelector('select'),value);
 const fill=(block,key,value)=>{block.querySelector('[name$="-'+key+'"]').value=value;};
 return {dom,form,fieldset,change,blocks,type,fill,build:()=>combinedNostroInput(new dom.window.FormData(form),form)};
}

test('Custodial in the currency list opens the custody connections below; + adds one, × takes one out, and they go as one list',()=>{
 const h=custodyFixture();try{
  assert.equal(h.fieldset.hidden,true);assert.equal(h.fieldset.disabled,true);
  assert.deepEqual(h.build(),{cashAccountId:cash,currency:'EUR',custodial:false},'a money currency: no Custodial, no connections');
  h.change(h.form.elements.currency,'CUSTODIAL');
  assert.equal(h.fieldset.hidden,false);assert.equal(h.fieldset.disabled,false);assert.equal(h.blocks().length,1,'chosen, its first connection is there to fill');
  assert.deepEqual([...h.blocks()[0].querySelector('select').options].map(o=>o.textContent),['Select…','SSI connection','Broker API','Manual trade ticket','Euroclear or Clearstream gateway','Host clearing gateway','Other gateway']);
  h.type(h.blocks()[0],'SSI');
  assert.deepEqual([...h.blocks()[0].querySelectorAll('[data-custody-fields] label')].map(l=>l.firstChild.textContent),['Place of settlement (BIC)','Custodian or agent BIC','Safekeeping account','Participant ID','Market','Notes']);
  h.fill(h.blocks()[0],'pset','testgb2lxxx');h.fill(h.blocks()[0],'market','Fixture market');
  h.fieldset.querySelector('[data-custody-add]').click();h.type(h.blocks()[1],'BROKER_API');
  assert.equal(h.blocks()[1].querySelector('[name$="-apiKey"]').type,'password');
  h.fill(h.blocks()[1],'brokerName','Fixture Broker');h.fill(h.blocks()[1],'apiAddress','https://broker.invalid/api');h.fill(h.blocks()[1],'apiKey','example-key');
  h.fieldset.querySelector('[data-custody-add]').click();h.type(h.blocks()[2],'ICSD');
  assert.deepEqual([...h.blocks()[2].querySelector('[name$="-icsd"]').options].map(o=>o.textContent),['Select…','Euroclear Bank','Clearstream Luxembourg','Clearstream Frankfurt']);
  h.change(h.blocks()[2].querySelector('[name$="-icsd"]'),'EUROCLEAR_BANK');h.fill(h.blocks()[2],'memberNumber','MEMBER-1');h.change(h.blocks()[2].querySelector('[name$="-access"]'),'CORPORATE_ACTIONS');
  h.fieldset.querySelector('[data-custody-add]').click();h.type(h.blocks()[3],'HOST_CLEARING');
  assert.deepEqual([...h.blocks()[3].querySelectorAll('datalist option')].map(o=>o.value),['Maroclear','DTC'],'Maroclear or DTC, or any other typed in');
  h.fill(h.blocks()[3],'clearingHouse','Iberclear');
  h.fieldset.querySelector('[data-custody-add]').click();
  const input=h.build();
  assert.equal(input.currency,undefined,'the NOSTRO keeps its money currency');assert.equal(input.custodial,true);
  assert.deepEqual(Object.keys(input).filter(name=>name.startsWith('custody-')),[],'typed fields are never sent as they are');
  assert.deepEqual(input.custody,[
   {type:'SSI',details:{pset:'TESTGB2LXXX',market:'Fixture market'}},
   {type:'BROKER_API',details:{brokerName:'Fixture Broker',apiAddress:'https://broker.invalid/api',apiKey:'example-key'}},
   {type:'ICSD',details:{icsd:'EUROCLEAR_BANK',memberNumber:'MEMBER-1',access:'CORPORATE_ACTIONS'}},
   {type:'HOST_CLEARING',details:{clearingHouse:'Iberclear'}}],'the empty fifth connection is no connection');
  h.blocks()[1].querySelector('[data-custody-remove]').click();
  assert.deepEqual(h.build().custody.map(c=>c.type),['SSI','ICSD','HOST_CLEARING']);
  h.fill(h.blocks()[0],'pset','not a bic');
  assert.throws(()=>h.build(),e=>e.field==='custody-0-pset'&&e.message==='Enter a BIC: 8 or 11 letters and digits.');
  h.change(h.form.elements.currency,'EUR');
  assert.equal(h.fieldset.hidden,true);assert.deepEqual(h.build(),{cashAccountId:cash,currency:'EUR',custodial:false});
 }finally{h.dom.window.close();}
});

test('a saved Custodial NOSTRO opens on Custodial with its connections; a saved key is never shown, left empty it stays',()=>{
 const h=custodyFixture({custodial:true,custody_connections:[ssiConnection,brokerConnection,deskConnection]});try{
  assert.equal(h.form.elements.currency.value,'CUSTODIAL');assert.equal(h.fieldset.hidden,false);assert.equal(h.blocks().length,3);
  assert.equal(h.blocks()[0].querySelector('select').disabled,true,'a saved connection keeps its type');
  const key=h.blocks()[1].querySelector('[name$="-apiKey"]');assert.equal(key.value,'');assert.equal(key.placeholder,'••••••••');
  assert.deepEqual(h.build().custody,[{connectionId:ssiConnection.connectionId,type:'SSI',details:ssiConnection.details},
   {connectionId:brokerConnection.connectionId,type:'BROKER_API',details:brokerConnection.details},{connectionId:deskConnection.connectionId,type:'TRADE_TICKET',details:deskConnection.details}]);
  h.fill(h.blocks()[2],'address','no address');
  assert.throws(()=>h.build(),e=>e.field==='custody-2-address'&&e.message==='Enter an e-mail address.');
 }finally{h.dom.window.close();}
});

test('a Custodial NOSTRO shows Custodial, its connections and Trade ticket in the register; a key never shows',()=>{
 const custodial={...row,custodial:true,custody_connections:[ssiConnection,brokerConnection,deskConnection]};
 const dom=doc(nostroRegisterTable([custodial,{...row,cash_account_id:'other',custodial:false,custody_connections:[deskConnection]}]));try{
  const d=dom.window.document,[first,second]=d.querySelectorAll('tbody tr');
  assert.equal(first.children[2].textContent,'CustodialEUR');assert.equal(second.children[2].textContent,'EUR');
  assert.deepEqual([...first.querySelectorAll('[data-nostro-custody]')].map(x=>x.textContent),['SSI connection · TESTGB2LXXX · TESTGB2L · SAFE-001 · Fixture market','Broker API · Fixture Broker · https://broker.invalid/api','Manual trade ticket · Fixture desk · E-mail · desk@bank.invalid']);
  assert.equal(first.querySelector('[data-nostro-ticket]').dataset.nostroTicket,cash);
  assert.equal(second.querySelector('[data-nostro-ticket]'),null);assert.equal(second.querySelector('.nostro-custody-details'),null);
 }finally{dom.window.close();}
});

const issued={ticket_id:'15000000-0000-4000-8000-000000000001',ticket_number:'7',cash_account_id:cash,institution_name:'External Fixture Bank',side:'BUY',isin:'US0378331005',
 quantity:'1000.000000000000000000',denomination:'1000.000000000000000000',price_basis:'PERCENT',price:'101.250000000000000000',total:'1012500.000000000000000000',currency_code:'EUR',
 trade_date:'2026-12-01',settlement_date:'2026-12-03',ssi:ssiConnection.details,desk:deskConnection.details,created_at:'2026-12-01T10:15:00Z'};

test('the ticket form offers the NOSTRO\'s own desk and SSI and shows the total the bank works out',()=>{
 const dom=doc('<form>'+custodyTicketFields()+'</form>'),form=dom.window.document.querySelector('form');try{
  bindCustodyTicket(form,{cash_account_id:cash,currency_code:'EUR',custody_connections:[ssiConnection,brokerConnection,deskConnection]},new Date('2026-12-01T10:00:00Z'));
  assert.equal(form.elements.cashAccountId.value,cash);assert.equal(form.elements.tradeDate.value,'2026-12-01');
  assert.equal(form.elements.deskConnectionId.value,deskConnection.connectionId);assert.equal(form.elements.ssiConnectionId.value,ssiConnection.connectionId);
  assert.equal(form.elements.deskConnectionId.options.length,2,'only its manual trade ticket desks');assert.equal(form.elements.ssiConnectionId.options.length,2,'only its SSIs');
  const type=(name,value)=>{form.elements[name].value=value;form.elements[name].dispatchEvent(new dom.window.Event('input',{bubbles:true}));};
  type('quantity','1.000');type('denomination','1.000');type('price','101,25');
  const total=form.querySelector('[data-custody-ticket-total]');assert.equal(total.textContent,'1.012.500,00 EUR');
  assert.equal(form.elements.price.closest('label').firstChild.textContent,'Price (%)');assert.equal(form.elements.denomination.closest('label').firstChild.textContent,'Denomination (EUR)');
  form.elements.priceBasis.value='UNIT';form.elements.priceBasis.dispatchEvent(new dom.window.Event('change',{bubbles:true}));
  assert.equal(total.textContent,'101.250,00 EUR');assert.equal(form.elements.price.closest('label').firstChild.textContent,'Price (EUR)');
  form.elements.isin.value=' us0378331005 ';form.elements.side.value='BUY';
  const input=custodyTicketInput(new dom.window.FormData(form));
  assert.equal(input.isin,'US0378331005');assert.equal(Object.hasOwn(input,'total'),false);assert.equal(input.priceBasis,'UNIT');
 }finally{dom.window.close();}
});

test('the issued ticket opens in its own popup in Bloomberg\'s ticket lines with Qnt, denomination, total and SSI for delivery, and prints',()=>{
 const dom=doc('<button id="origin">Open</button><p id="page">Accounts</p>'+custodyTicketsTable([issued]));
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;};
 let printed=0;const d=dom.window.document,tickets=createCustodyTickets({root:d,print:()=>printed++});try{
  assert.match(d.querySelector('[data-custody-tickets]').textContent,/CT 000007.*01\.12\.2026.*External Fixture Bank.*BUY.*US0378331005.*1\.000.*1\.012\.500,00 EUR.*03\.12\.2026/);
  tickets.bind(d,()=>[issued]);const origin=d.querySelector('[data-custody-ticket-open]');origin.focus();origin.click();
  const popup=d.querySelector('[data-custody-ticket-dialog]');assert.equal(popup.open,true);assert.equal(popup.getAttribute('aria-label'),'Trade ticket CT 000007');
  assert.equal(popup.firstElementChild.tagName,'ARTICLE','no window header: the ticket itself is the window');
  assert.equal(popup.querySelector('.dialog-heading'),null);
  const lines=[...popup.querySelectorAll('.custody-ticket-grid')].map(grid=>[...grid.querySelectorAll('dt')].map(dt=>dt.textContent+' '+dt.nextElementSibling.textContent));
  assert.deepEqual(lines[0],['SIDE BUY','ISIN US0378331005','QNT 1.000','DENOMINATION 1.000,00 EUR','PRICE 101,25 %','TOTAL 1.012.500,00 EUR','TRADE DATE 01.12.2026','SETTLE DATE 03.12.2026','NOSTRO External Fixture Bank · EUR']);
  assert.deepEqual(lines[1],['PLACE OF SETTLEMENT (BIC) TESTGB2LXXX','CUSTODIAN OR AGENT BIC TESTGB2L','SAFEKEEPING ACCOUNT SAFE-001','MARKET Fixture market']);
  assert.deepEqual(lines[2],['DESK NAME Fixture desk','DELIVERY WAY E-mail','ADDRESS desk@bank.invalid']);
  assert.deepEqual([...popup.querySelectorAll('h3')].map(h=>h.textContent),['SSI FOR DELIVERY','DESK']);
  assert.match(popup.querySelector('.custody-ticket-head').textContent,/TRADE TICKET\s*CT 000007/);assert.match(popup.textContent,/ISSUED 01\.12\.2026 10:15 UTC/);
  assert.equal(popup.lastElementChild.className,'custody-ticket-actions','Print and Close at the foot, away from the upper corners');
  popup.querySelector('[data-custody-ticket-print]').click();assert.equal(printed,1);
  popup.querySelector('[data-custody-ticket-close]').click();assert.equal(d.querySelector('[data-custody-ticket-dialog]'),null);assert.equal(d.activeElement,origin);
  tickets.open({...issued,side:'SELL',price_basis:'UNIT',price:'12.500000000000000000'});
  assert.match(d.querySelector('[data-custody-ticket-dialog]').textContent,/PRICE12,5 EUR/);
  const cancel=new dom.window.Event('cancel',{cancelable:true});d.querySelector('[data-custody-ticket-dialog]').dispatchEvent(cancel);
  assert.equal(cancel.defaultPrevented,true);assert.equal(d.querySelector('[data-custody-ticket-dialog]'),null);
  assert.equal(custodyTicketsTable([]),'','no tickets, no panel');
 }finally{tickets.close();dom.window.close();}
});

test('printing an open trade ticket prints the ticket alone',()=>{
 const css=readFileSync(new URL('../public/styles.css',import.meta.url),'utf8'),print=css.slice(css.indexOf('@media print{'));
 assert.match(print,/body:has\(\.custody-ticket-dialog\[open\]\)>:not\(\.custody-ticket-dialog\)\{display:none!important\}/);
 assert.match(print,/\.custody-ticket-dialog\[open\]\{position:absolute;inset:0 0 auto 0!important;margin:0!important;[^}]*max-height:none;overflow:visible/);
 assert.match(print,/\.custody-ticket-actions\{display:none\}/);
 assert.doesNotMatch(css.slice(css.indexOf('.custody-ticket-dialog{'),css.indexOf('@media print{')),/orange|#f[0-9a-f]{2}a[0-9a-f]00|blue/i);
});
