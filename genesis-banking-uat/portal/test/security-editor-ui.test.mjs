import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {openPortfolioRegister} from '../public/portfolio-register.mjs';

const read=path=>readFile(new URL(path,import.meta.url),'utf8'),windows=[];
afterEach(()=>{for(const dom of windows.splice(0))dom.window.close();});

// The bank owner: "remove the 2 rows Exchange orders and AVISPay exchange" from the Treasury page.
test('the Treasury page leaves out Exchange orders and the AVISPay Exchange offers, which stay on the other portfolio pages',async()=>{
 const app=await read('../public/app.mjs');
 assert.match(app,/views:\[\.\.\.page\.views\.filter\(\(\[id\]\)=>!\['treasurypositions','securityorders','exchangebook'\]\.includes\(id\)\)/);
 assert.match(app,/\['securityorders','Exchange orders'\],\['exchangebook','AVISPay Exchange'\]/);
});

// The bank owner: "Make the security editor 50% smaller" - smaller text and fields, half the spacing, 3 fields a row on PC and
// iPad, 1 on a phone. In a real browser the example holding's editor measured 2,042 px tall before and 735 px after on PC and
// iPad, and 3,454 px before and 1,731 px after on a phone.
test('the security editor is compact: smaller text and fields, half the spacing, 3 fields a row on PC and iPad, 1 on a phone',async()=>{
 const css=await read('../public/styles.css');
 assert.match(css,/\.portfolio-register \.portfolio-fields\{padding:10px 18px\}\.portfolio-register \.portfolio-fields label\{margin:0;font-size:11px;line-height:1\.3\}/);
 assert.match(css,/\.portfolio-register \.portfolio-fields :is\(input,select\)\{min-height:30px;padding:4px 8px;margin-top:3px;font-size:12px\}/);
 assert.match(css,/\.portfolio-register-inputs\{border:0;padding:0;margin:0;min-width:0;display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);gap:8px 12px\}/);
 assert.match(css,/\.portfolio-register \.payment-grid\{grid-column:1\/-1;grid-template-columns:repeat\(3,minmax\(0,1fr\)\);gap:8px 12px\}/);
 assert.match(css,/@media\(max-width:580px\)\{\.portfolio-register-inputs,\.portfolio-register \.payment-grid\{grid-template-columns:minmax\(0,1fr\)\}\}/);
 assert.match(css,/\.portfolio-dialog:has\(\.portfolio-register\) \.payment-heading\{padding:10px 18px 8px\}/);
 assert.doesNotMatch(css,/\.portfolio-register \.payment-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/);
 // The editor's own markup carries what the compact styles address: its form, the inputs' grid and the revision line last.
 const dom=new JSDOM('<!doctype html><body></body>',{url:'https://bank.invalid'});windows.push(dom);
 const document=dom.window.document,dialog=document.createElement('dialog');dialog.className='payment-dialog portfolio-dialog';document.body.append(dialog);
 const rows={'views/treasurypositions':[],'views/securitypositions':[],'views/securities':[],'views/customers':[{user_id:'1',full_name:'Example Treasury',account_role:'INSTITUTION'}],'views/nostroclearing':[]};
 await openPortfolioRegister({api:async path=>path in rows?{rows:rows[path]}:{assets:[]},isCurrent:()=>true,onSaved:async()=>{},
  modal:(title,body)=>{dialog.innerHTML='<div class="payment-heading"><h2>'+title+'</h2></div>'+body;return dialog;}});
 const inputs=dialog.querySelector('form.portfolio-register fieldset.portfolio-register-inputs');
 assert.ok(inputs.querySelector(':scope>.payment-grid'));
 assert.equal(inputs.lastElementChild.querySelector('[name]').name,'reference');
 // The six Token-2022 fields of the bank owner's template joined the 23 (test/rolling-token-2022.test.mjs).
 assert.equal(dialog.querySelectorAll('.payment-grid label').length,29);
 for(const name of ['registrarName','registrationType','termsUri','termsFile','termsSha256','transferRestriction'])assert.ok(dialog.querySelector('.payment-grid [name="'+name+'"]'),name);
});

// The bank owner: "In account selector must be 'Portfolio Account' as the account number is wrong (Yellow marked is the security
// account)", "for holdings Haircut must be off from treasury", and "should be called dedicated converter amount and in the treasury
// should be going to register the dedicated amount", "Calls 'reserved units'".
test('the holding editor picks its Portfolio Account from the Correspondent Bank Register and dedicates a converter amount inside the reserved units',async()=>{
 const dom=new JSDOM('<!doctype html><body></body>',{url:'https://bank.invalid'});windows.push(dom);
 const {window}=dom,document=window.document,dialog=document.createElement('dialog');dialog.className='payment-dialog portfolio-dialog';dialog.setAttribute('open','');document.body.append(dialog);
 const [custody,closed,other]=['31111111-1111-4111-8111-111111111111','32222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
 const position={position_id:'11111111-1111-4111-8111-111111111111',security_id:'22222222-2222-4222-8222-222222222222',user_id:'1',version:4,treasury_booking_id:null,
  quantity:'100.000000000000000000',reserved_quantity:'50.000000000000000000',converter_quantity:'30.000000000000000000',issuing_price:'1',market_price:'2',
  custody_cash_account_id:closed,register_terms:{haircut:'7.25',sourceReference:'EXAMPLE-REF'}};
 const rows={'views/treasurypositions':[],'views/securitypositions':[position],'views/customers':[{user_id:'1',full_name:'Example Treasury',account_role:'INSTITUTION'}],
  'views/securities':[{security_id:position.security_id,name:'Example holding',short_name:'EXH',kind:'share',currency_code:'CHF',denomination:'1',quote_basis:'UNIT',source:'MANUAL'}],
  'views/nostroclearing':[{cash_account_id:custody,institution_name:'Example Custody Bank',bank_reference:'Securities Custodial',currency_code:'CHF',iban_or_account_no:'EXAMPLE-001',is_active:true},
   {cash_account_id:closed,institution_name:'Example Closed Bank',bank_reference:'Old custody',currency_code:'USD',iban_or_account_no:'EXAMPLE-002',is_active:false},
   {cash_account_id:other,institution_name:'Example Other Bank',bank_reference:'Settlement',currency_code:'EUR',iban_or_account_no:'EXAMPLE-003',is_active:false}]};
 const posted=[];let saved;const done=new Promise(resolve=>{saved=resolve;});
 await openPortfolioRegister({api:async(path,body)=>{if(body!==undefined){posted.push([path,body]);return {};}return path in rows?{rows:rows[path]}:{assets:[]};},
  isCurrent:()=>true,onSaved:async action=>saved(action),positionId:position.position_id,
  modal:(title,body)=>{dialog.innerHTML='<div class="payment-heading"><h2>'+title+'</h2></div>'+body;return dialog;}});
 const form=dialog.querySelector('form'),e=form.elements,type=(name,value)=>{e[name].value=value;e[name].dispatchEvent(new window.Event('input',{bubbles:true}));};
 const label=name=>e[name].closest('label').firstChild.textContent;
 assert.equal(label('custodyAccountId'),'Portfolio Account');
 assert.deepEqual([...e.custodyAccountId.options].map(o=>[o.value,o.textContent]),[['','—'],[custody,'Example Custody Bank · Securities Custodial · CHF · EXAMPLE-001'],
  [closed,'Example Closed Bank · Old custody · USD · EXAMPLE-002']]);
 assert.equal(e.custodyAccountId.value,closed);
 for(const gone of ['abiq','haircut','available','availableValue'])assert.equal(e.namedItem(gone),null);
 assert.deepEqual(['reserved','dedicated','dedicatedValue'].map(label),['Reserved units','Dedicated converter amount','Dedicated converter value']);
 assert.deepEqual(['quantity','reserved','dedicated','dedicatedValue','portfolioValue'].map(k=>e[k].value),['100','50','30','60,00','200,00']);
 assert.equal(e.dedicatedValue.readOnly,true);assert.equal(e.reserved.readOnly,true);
 type('dedicated','45');
 assert.deepEqual(['quantity','reserved','dedicated','dedicatedValue'].map(k=>e[k].value),['100','65','45','90,00']);
 e.custodyAccountId.value=custody;
 form.dispatchEvent(new window.Event('submit',{cancelable:true}));
 assert.equal(await done,'save');
 const [[path,payload]]=posted;
 assert.equal(path,'portfolio/register');
 assert.deepEqual([payload.dedicated,payload.custodyAccountId,payload.quantity,payload.version],['45',custody,'100',4]);
 for(const gone of ['haircut','portfolioIban','available'])assert.equal(gone in payload,false);
 // Coins have no converter amount and no Portfolio Account.
 e.kind.value='token';e.kind.dispatchEvent(new window.Event('change'));
 assert.deepEqual([e.custodyAccountId.value,e.custodyAccountId.disabled,e.dedicated.value,e.dedicated.readOnly,e.reserved.value],['',true,'0',true,'20']);
});

// The bank owner: "the issuing price is 100% the market price is 100% not 100. This means we must change the 2 fields into %",
// "As well in all numbers must be standard comas and dots" and "Only European form must be accepted in all the banking".
test('the holding editor prices a bond in % of its denomination and writes and takes every figure only the European way',async()=>{
 const dom=new JSDOM('<!doctype html><body></body>',{url:'https://bank.invalid'});windows.push(dom);
 const {window}=dom,document=window.document,dialog=document.createElement('dialog');dialog.className='payment-dialog portfolio-dialog';dialog.setAttribute('open','');document.body.append(dialog);
 // An example bond registered with a price per unit, as an older register held it.
 const position={position_id:'41111111-1111-4111-8111-111111111111',security_id:'42222222-2222-4222-8222-222222222222',user_id:'1',version:2,treasury_booking_id:null,
  quantity:'50000000.000000000000000000',reserved_quantity:'0.000000000000000000',converter_quantity:'0.000000000000000000',issuing_price:'100.000000000000000000',
  market_price:'100.000000000000000000',custody_cash_account_id:null,register_terms:{sourceReference:'EXAMPLE-BOND'}};
 const rows={'views/treasurypositions':[],'views/securitypositions':[position],'views/customers':[{user_id:'1',full_name:'Example Treasury',account_role:'INSTITUTION'}],'views/nostroclearing':[],
  'views/securities':[{security_id:position.security_id,name:'Example bond',short_name:'EXB',kind:'bond',currency_code:'USD',denomination:'1000.000000000000000000',quote_basis:'UNIT',source:'MANUAL'}]};
 const posted=[];let saved;const done=new Promise(resolve=>{saved=resolve;});
 await openPortfolioRegister({api:async(path,body)=>{if(body!==undefined){posted.push(body);return {};}return path in rows?{rows:rows[path]}:{assets:[]};},
  isCurrent:()=>true,onSaved:async action=>saved(action),positionId:position.position_id,
  modal:(title,body)=>{dialog.innerHTML='<div class="payment-heading"><h2>'+title+'</h2></div>'+body;return dialog;}});
 const form=dialog.querySelector('form'),e=form.elements,label=name=>e[name].closest('label'),values=names=>names.map(k=>e[k].value);
 const type=(name,value,leave)=>{e[name].value=value;e[name].dispatchEvent(new window.Event('input',{bubbles:true}));if(leave)e[name].dispatchEvent(new window.Event('change',{bubbles:true}));};
 // Issuing and market price are % of the denomination; no other price basis is offered.
 assert.deepEqual(['issuingPrice','marketPrice'].map(k=>[label(k).firstChild.textContent,e[k].getAttribute('aria-label')]),[['Issuing price (%)','Issuing price (%)'],['Market price (%)','Market price (%)']]);
 assert.deepEqual([label('quoteBasis').hidden,e.quoteBasis.value],[true,'PERCENT']);
 assert.deepEqual(values(['denomination','quantity','issuingPrice','marketPrice','portfolioValue','reserved','dedicated']),['1.000','50.000.000','100','100','50.000.000.000,00','0','0']);
 type('dedicated','100.000');
 assert.deepEqual(values(['reserved','dedicated','dedicatedValue']),['100.000','100.000','100.000.000,00']);
 // The US form and a point as the decimal sign are refused.
 for(const typed of ['1,000.50','1000.50','100.5']){type('marketPrice',typed);assert.equal(e.marketPrice.validity.patternMismatch,true,typed);assert.equal(e.portfolioValue.value,'',typed);}
 type('marketPrice','99,5',true);
 assert.deepEqual([e.marketPrice.validity.valid,e.portfolioValue.value],[true,'49.750.000.000,00']);
 // A figure typed without dots is written with them once the field is left.
 type('quantity','40000000',true);
 assert.deepEqual(values(['quantity','portfolioValue']),['40.000.000','39.800.000.000,00']);
 type('portfolioValue','40.000.000.000,00');
 assert.deepEqual(values(['marketPrice','dedicatedValue']),['100','100.000.000,00']);
 form.dispatchEvent(new window.Event('submit',{cancelable:true}));
 assert.equal(await done,'save');
 // The bank receives plain numbers.
 assert.deepEqual(['quoteBasis','denomination','quantity','issuingPrice','marketPrice','portfolioValue','dedicated'].map(k=>posted[0][k]),['PERCENT','1000','40000000','100','100','40000000000.00','100000']);
 // Shares and funds keep the price per unit.
 e.kind.value='share';e.kind.dispatchEvent(new window.Event('change'));
 assert.deepEqual([label('quoteBasis').hidden,e.quoteBasis.value,label('issuingPrice').firstChild.textContent,label('marketPrice').firstChild.textContent],[false,'UNIT','Issuing price','Market price']);
});

test('figures are written and taken in the European form only, and the bank serves the helper',async()=>{
 const {european,plainNumber}=await import('../public/european-number.mjs');
 assert.deepEqual(['50000000','50000000000.00','1000','0.5','-1234567.891','100','0'].map(european),['50.000.000','50.000.000.000,00','1.000','0,5','-1.234.567,891','100','0']);
 assert.deepEqual(['50.000.000','50000000','5.000.000.000,00','1.000,50','1000,5','0,5','1.500',' 100 '].map(plainNumber),['50000000','50000000','5000000000.00','1000.50','1000.5','0.5','1500','100']);
 for(const typed of ['1,000.50','1000.50','100.5','1.5','10.00','1.0000',',5','1,','1.','1 000','abc','','-5'])assert.equal(plainNumber(typed),null,typed);
 assert.match(await read('../server.mjs'),/'\/portfolio\.mjs','\/european-number\.mjs'/);
});
