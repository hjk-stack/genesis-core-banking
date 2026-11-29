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
 assert.match(app,/views:\[\.\.\.page\.views\.filter\(\(\[id\]\)=>!\['treasurypositions','securityorders','exchangebook'\]\.includes\(id\)\),\['treasurypositions','Treasury booking references'\]\]\};/);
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
 const rows={'views/treasurypositions':[],'views/securitypositions':[],'views/securities':[],'views/customers':[{user_id:'1',full_name:'Example Treasury',account_role:'INSTITUTION'}]};
 await openPortfolioRegister({api:async path=>path in rows?{rows:rows[path]}:{assets:[]},isCurrent:()=>true,onSaved:async()=>{},
  modal:(title,body)=>{dialog.innerHTML='<div class="payment-heading"><h2>'+title+'</h2></div>'+body;return dialog;}});
 const inputs=dialog.querySelector('form.portfolio-register fieldset.portfolio-register-inputs');
 assert.ok(inputs.querySelector(':scope>.payment-grid'));
 assert.equal(inputs.lastElementChild.querySelector('[name]').name,'reference');
 assert.equal(dialog.querySelectorAll('.payment-grid label').length,24);
});
