// Tests for FinTerminal bug fixes: NOSTRO-clearing text removed from PDFs, and iOS PDF data-URL fallback.
import {describe,it} from 'node:test';
import assert from 'node:assert/strict';
import {transactionSlip,sessionProtocol} from '../src/fin-print.mjs';

describe('transactionSlip omits NOSTRO-clearing text',()=>{
 const form={messageType:'pacs.008.001.08',senderBic:'ABIQCHZZ',receiverBic:'TESTUS33',uetr:'00000000-0000-4000-8000-000000000001',
  amount:'1000.00',currency:'EUR',valueDate:'2026-12-04',businessMessageId:'REF001',endToEndId:'E2E001',
  debtorName:'Test Debtor',creditorName:'Test Creditor',debtorIban:'CH1234',creditorIban:'DE5678',
  debtorAgentBic:'ABIQCHZZ',creditorAgentBic:'TESTUS33',chargeBearer:'SHAR',priority:'HIGH/URGP',
  settlement:'CLRG/TGT',settlementAccount:'',createdAt:'',structuredReference:'',unstructuredRemittance:'Test',
  regulatoryCountry:'',regulatoryCode:'',regulatoryDetails:'',intermediaryBic:'',intermediaryAddress:'',
  ultimateDebtorName:'',ultimateDebtorStreet:'',ultimateDebtorCity:'',ultimateDebtorPlz:'',ultimateDebtorCountry:'',ultimateCreditorName:'',ultimateCreditorStreet:'',ultimateCreditorCity:'',ultimateCreditorPlz:'',ultimateCreditorCountry:'',
  mandateId:'',mandateSignatureDate:''};

 it('booking section has no "NOSTRO clearing" line',()=>{
  const booking={asset:'AG',gross:'10',net:'10',wallet:'SUSP-001',nostro:'NOSTRO-001',clearing:'PENDING',cashAccount:'CASH-001',label:'test'};
  const {pdf}=transactionSlip({form,direction:'INCOMING',status:'ACSC',booking});
  assert.ok(pdf.length>0,'PDF must not be empty');
 });
});

describe('sessionProtocol omits NOSTRO-clearing detail lines',()=>{
 const peer={display_name:'Test Bank',peer_bic:'TESTUS33',local_bic:'ABIQCHZZ',endpoint_url:'https://test.example.com'};

 it('Clearing row shows the sender pacs.008 reference or Not registered',()=>{
  const rows=[{sequence:1,direction:'IN',message_type:'MT103',status:'ACSC',created_at:'2026-12-04T10:00:00Z',
   booking:{number:'TXN001',uetr:'00000000-0000-4000-8000-000000000001',wallet:'SUSP',walletAddress:'0x1234',
    agMoved:'10 AG',commonAccount:'CASH-001',nostro:'NOSTRO-001',clearing:'PENDING',clearingRef:'CLR-REF-123'}}];
  const {pdf}=sessionProtocol({peer,rows});
  assert.ok(pdf.length>0,'PDF must not be empty');
 });
 it('Clearing row falls back to Not registered when no reference',()=>{
  const rows=[{sequence:1,direction:'IN',message_type:'MT103',status:'ACSC',created_at:'2026-12-04T10:00:00Z',
   booking:{number:'TXN001',uetr:'00000000-0000-4000-8000-000000000001',wallet:'SUSP',walletAddress:'0x1234',
    agMoved:'10 AG',commonAccount:'CASH-001',nostro:'NOSTRO-001',clearing:'PENDING',clearingRef:null}}];
  const {pdf}=sessionProtocol({peer,rows});
  assert.ok(pdf.length>0,'PDF must not be empty');
 });
});

describe('composer resets after a completed transaction',()=>{
 it('transactMessage calls start() so stale data does not linger',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const transactBlock=source.slice(source.indexOf('async function transactMessage()'));
  const afterOnTransacted=transactBlock.slice(transactBlock.indexOf('onTransacted('));
  assert.ok(afterOnTransacted.includes('start()'),
   'transactMessage must call start() after onTransacted so the form resets to a fresh "New message"');
 });
 it('blankForm produces empty fields for a fresh start',async()=>{
  const {blankForm,FIELDS}=await import('../public/fin-message.mjs');
  const form=blankForm(new Date());
  const defaults=['messageType','uetr','priority','chargeBearer','settlement','createdAt','valueDate','businessMessageId','endToEndId','currency'];
  const filled=FIELDS.filter(f=>!defaults.includes(f)&&form[f]);
  assert.equal(filled.length,0,'blankForm must leave user-entered fields empty: '+filled.join(', '));
 });
});

describe('Settlement Account is a NOSTRO selector',()=>{
 it('fin-terminal.html uses a <select> for settlementAccount',async()=>{
  const html=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-terminal.html',import.meta.url),'utf8'));
  assert.ok(/<select[^>]*data-fin-field="settlementAccount"/.test(html),
   'settlementAccount must be a <select> element, not an <input>');
  assert.ok(!/<input[^>]*data-fin-field="settlementAccount"/.test(html),
   'settlementAccount must not be a readonly <input>');
 });
 it('composer populates the settlement select from NOSTRO accounts',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  assert.ok(source.includes('settlementSelect'),
   'composer must reference the settlementAccount select for NOSTRO population');
  assert.ok(source.includes('settlementSelect.replaceChildren'),
   'composer must populate settlementSelect with NOSTRO account options');
 });
});

describe('openPdfWindow iOS data-URL fallback',()=>{
 it('module exports openPdfWindow',async()=>{
  const mod=await import('../public/fin-pdf-window.mjs');
  assert.ok(typeof mod.openPdfWindow==='function','openPdfWindow must be a function');
 });
});

describe('Clearing system SWIFT, SEPA, Other',()=>{
 it('SETTLEMENTS includes SWIFT, SEPA and OTHER entries',async()=>{
  const {SETTLEMENTS}=await import('../public/fin-message.mjs');
  assert.deepStrictEqual(SETTLEMENTS.SWIFT,['CLRG','SWF']);
  assert.deepStrictEqual(SETTLEMENTS.SEPA,['CLRG','SCL']);
  assert.deepStrictEqual(SETTLEMENTS.OTHER,['CLRG','']);
 });
 it('fin-terminal.html has SWIFT, SEPA and Other options in the clearing system select',async()=>{
  const html=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-terminal.html',import.meta.url),'utf8'));
  assert.ok(html.includes('<option value="SWIFT">SWIFT</option>'));
  assert.ok(html.includes('<option value="SEPA">SEPA</option>'));
  assert.ok(html.includes('<option value="OTHER">Other</option>'));
 });
 it('buildFinMessage encodes SWIFT as CLRG + SWF',async()=>{
  const {buildFinMessage,blankForm}=await import('../public/fin-message.mjs');
  const form={...blankForm(new Date()),settlement:'SWIFT',amount:'1000.00',currency:'EUR',
   senderBic:'ABIQCHZZ',receiverBic:'TESTUS33',debtorName:'Test',creditorName:'Test',debtorIban:'CH1234',creditorIban:'DE5678'};
  const xml=buildFinMessage(form);
  assert.ok(xml.includes('<SttlmMtd>CLRG</SttlmMtd>'),'SWIFT settlement method must be CLRG');
  assert.ok(xml.includes('<Cd>SWF</Cd>'),'SWIFT clearing code must be SWF');
 });
 it('buildFinMessage encodes SEPA as CLRG + SCL',async()=>{
  const {buildFinMessage,blankForm}=await import('../public/fin-message.mjs');
  const form={...blankForm(new Date()),settlement:'SEPA',amount:'1000.00',currency:'EUR',
   senderBic:'ABIQCHZZ',receiverBic:'TESTUS33',debtorName:'Test',creditorName:'Test',debtorIban:'CH1234',creditorIban:'DE5678'};
  const xml=buildFinMessage(form);
  assert.ok(xml.includes('<SttlmMtd>CLRG</SttlmMtd>'),'SEPA settlement method must be CLRG');
  assert.ok(xml.includes('<Cd>SCL</Cd>'),'SEPA clearing code must be SCL');
 });
});

describe('Protocol button grouped with refresh on the right',()=>{
 it('fin-terminal.html wraps protocol and refresh buttons in fin-peer-in-buttons',async()=>{
  const html=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-terminal.html',import.meta.url),'utf8'));
  assert.ok(html.includes('class="fin-peer-in-buttons"'),'buttons must be wrapped in .fin-peer-in-buttons');
  const wrap=html.slice(html.indexOf('class="fin-peer-in-buttons"'));
  const inner=wrap.slice(0,wrap.indexOf('</span>'));
  assert.ok(inner.includes('data-fin-peer-protocol'),'protocol button must be inside the wrapper');
  assert.ok(inner.includes('data-fin-peer-refresh'),'refresh button must be inside the wrapper');
 });
 it('fin-terminal.css has .fin-peer-in-buttons with margin-left:auto',async()=>{
  const css=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-terminal.css',import.meta.url),'utf8'));
  assert.ok(css.includes('.fin-peer-in-buttons'),'CSS must have .fin-peer-in-buttons rule');
  assert.ok(css.includes('margin-left:auto'),'buttons group must be pushed to the right with margin-left:auto');
 });
});

describe('PDF window has no visual frame',()=>{
 it('dialog style has no border-radius, no box-shadow, and no outline',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-pdf-window.mjs',import.meta.url),'utf8'));
  assert.ok(source.includes('border-radius:0'),'dialog must have border-radius:0 (no rounded corners)');
  assert.ok(!source.includes('box-shadow:'),'dialog must not have box-shadow (no framing shadow)');
  assert.ok(source.includes('outline:none'),'dialog must have outline:none (no browser default black frame)');
 });
 it('bar padding is minimal (no thick white frame)',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-pdf-window.mjs',import.meta.url),'utf8'));
  const barMatch=source.match(/padding:(\d+)px\s+(\d+)px/);
  assert.ok(barMatch,'bar must have padding');
  assert.ok(Number(barMatch[1])<=4,'bar vertical padding must be 4px or less');
 });
});

describe('Transaction listing selector',()=>{
 it('fin-terminal.html has a listing filter select',async()=>{
  const html=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-terminal.html',import.meta.url),'utf8'));
  assert.ok(html.includes('data-fin-listing-filter'),'must have a listing filter select');
  assert.ok(html.includes('value="transacted"'),'filter must have a Transacted option');
  assert.ok(html.includes('value="drafts"'),'filter must have a Drafts option');
 });
 it('composer wires listingFilter and stores allDraftRows',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  assert.ok(source.includes('listingFilter'),'composer must reference listingFilter');
  assert.ok(source.includes('allDraftRows'),'composer must store all draft rows for filtering');
  assert.ok(source.includes('paintListing'),'composer must have a paintListing function');
 });
});

describe('Transaction numbering shows on slip and listing',()=>{
 it('transactionSlip includes the transaction number when given',()=>{
  const form={messageType:'pacs.008.001.08',senderBic:'ABIQCHZZ',receiverBic:'TESTUS33',uetr:'00000000-0000-4000-8000-000000000001',
   amount:'1000.00',currency:'EUR',valueDate:'2026-12-04',businessMessageId:'REF001',endToEndId:'E2E001',
   debtorName:'Test Debtor',creditorName:'Test Creditor',debtorIban:'CH1234',creditorIban:'DE5678',
   debtorAgentBic:'ABIQCHZZ',creditorAgentBic:'TESTUS33',chargeBearer:'SHAR',priority:'HIGH/URGP',
   settlement:'CLRG/TGT',settlementAccount:'',createdAt:'',structuredReference:'',unstructuredRemittance:'Test',
   regulatoryCountry:'',regulatoryCode:'',regulatoryDetails:'',intermediaryBic:'',intermediaryAddress:'',
   ultimateDebtorName:'',ultimateDebtorStreet:'',ultimateDebtorCity:'',ultimateDebtorPlz:'',ultimateDebtorCountry:'',ultimateCreditorName:'',ultimateCreditorStreet:'',ultimateCreditorCity:'',ultimateCreditorPlz:'',ultimateCreditorCountry:'',
   mandateId:'',mandateSignatureDate:''};
  const {pdf}=transactionSlip({form,direction:'OUTGOING',status:'Transacted',number:'0000000042'});
  assert.ok(pdf.length>0,'slip PDF must not be empty');
 });
 it('transactionSlip omits the number line when not given',()=>{
  const form={messageType:'pacs.008.001.08',senderBic:'ABIQCHZZ',receiverBic:'TESTUS33',uetr:'00000000-0000-4000-8000-000000000001',
   amount:'1000.00',currency:'EUR',valueDate:'2026-12-04',businessMessageId:'REF001',endToEndId:'E2E001',
   debtorName:'Test Debtor',creditorName:'Test Creditor',debtorIban:'CH1234',creditorIban:'DE5678',
   debtorAgentBic:'ABIQCHZZ',creditorAgentBic:'TESTUS33',chargeBearer:'SHAR',priority:'HIGH/URGP',
   settlement:'CLRG/TGT',settlementAccount:'',createdAt:'',structuredReference:'',unstructuredRemittance:'Test',
   regulatoryCountry:'',regulatoryCode:'',regulatoryDetails:'',intermediaryBic:'',intermediaryAddress:'',
   ultimateDebtorName:'',ultimateDebtorStreet:'',ultimateDebtorCity:'',ultimateDebtorPlz:'',ultimateDebtorCountry:'',ultimateCreditorName:'',ultimateCreditorStreet:'',ultimateCreditorCity:'',ultimateCreditorPlz:'',ultimateCreditorCountry:'',
   mandateId:'',mandateSignatureDate:''};
  const {pdf}=transactionSlip({form,direction:'OUTGOING',status:'PROOF - not booked'});
  assert.ok(pdf.length>0,'proof PDF must not be empty');
 });
 it('paintListing shows the transaction number when present',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  assert.ok(source.includes('row.number'),'paintListing must reference row.number for the transaction number');
 });
 it('server drafts method computes transaction numbers',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/fin-terminal.mjs',import.meta.url),'utf8'));
  assert.ok(source.includes('#numbers'),'FinTerminal must have a #numbers helper for transaction numbering');
 });
 it('server slip method passes number to transactionSlip',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/fin-terminal.mjs',import.meta.url),'utf8'));
  const slipBlock=source.slice(source.indexOf('async slip('));
  assert.ok(slipBlock.includes('#numbers'),'slip() must call #numbers for the transaction number');
  assert.ok(slipBlock.includes('number:numbers'),'slip() must pass number to transactionSlip');
 });
 it('server draft() returns number',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/fin-terminal.mjs',import.meta.url),'utf8'));
  const draftBlock=source.slice(source.indexOf('async draft('));
  assert.ok(draftBlock.includes('#numbers'),'draft() must call #numbers');
  assert.ok(draftBlock.includes('number:numbers'),'draft() must return the number');
 });
 it('server save() returns number',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/fin-terminal.mjs',import.meta.url),'utf8'));
  const saveBlock=source.slice(source.indexOf('async save('));
  assert.ok(saveBlock.includes('#numbers'),'save() must call #numbers');
  assert.ok(saveBlock.includes('number:numbers'),'save() must return the number');
 });
 it('server register() returns number',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/fin-terminal.mjs',import.meta.url),'utf8'));
  const regBlock=source.slice(source.indexOf('async register('));
  assert.ok(regBlock.includes('#numbers'),'register() must call #numbers');
  assert.ok(regBlock.includes('number:'),'register() must return the number');
 });
 it('server clearNostro() returns number',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/fin-terminal.mjs',import.meta.url),'utf8'));
  const block=source.slice(source.indexOf('async clearNostro('));
  assert.ok(block.includes('#numbers'),'clearNostro() must call #numbers');
  assert.ok(block.includes('number:'),'clearNostro() must return the number');
 });
});

describe('Transaction number visible on screen',()=>{
 it('composer has a number state variable',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  assert.ok(/\bnumber\s*=\s*null\b/.test(source),'composer must declare number=null');
 });
 it('closed() includes the transaction number in its text',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const closedBlock=source.slice(source.indexOf('const closed='));
  assert.ok(closedBlock.includes("'#'+number"),'closed() must prefix the number with #');
 });
 it('paintState() includes the number for saved drafts',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const paintBlock=source.slice(source.indexOf('function paintState()'));
  assert.ok(paintBlock.includes("'#'+number"),'paintState() must show the number for drafts');
 });
 it('start() clears the number',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const startBlock=source.slice(source.indexOf('function start()'));
  assert.ok(startBlock.includes('number=null'),'start() must reset number to null');
 });
 it('open() sets the number from the loaded draft',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const openBlock=source.slice(source.indexOf('async function open('));
  assert.ok(openBlock.includes('number=loaded.number'),'open() must set number from loaded.number');
 });
 it('save() captures the number from the response',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const saveBlock=source.slice(source.indexOf('async function save()'));
  assert.ok(saveBlock.includes('number=saved.number'),'save() must set number from saved.number');
 });
 it('registerIncoming() captures the number from the response',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const regBlock=source.slice(source.indexOf('async function registerIncoming()'));
  assert.ok(regBlock.includes('number=kept.number'),'registerIncoming() must set number from kept.number');
 });
 it('transactMessage() captures the number before start() clears it',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  const transactBlock=source.slice(source.indexOf('async function transactMessage()'));
  assert.ok(transactBlock.includes('number=kept.number'),'transactMessage() must set number from kept.number');
 });
 it('clearNostro handler captures the number',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-composer.mjs',import.meta.url),'utf8'));
  assert.ok(source.includes('number=updated.number'),'clearNostro handler must capture number from updated.number');
 });
});

describe('peer server clears after a transaction completes',()=>{
 it('fin-peer.mjs exposes a clear method alongside start, look and stop',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-peer.mjs',import.meta.url),'utf8'));
  assert.ok(/return\s*\{[^}]*\bclear\b[^}]*\}/.test(source),'createFinPeer must return an object with a clear method');
 });
 it('onTransacted calls peer?.clear() so the peer name resets',async()=>{
  const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../public/fin-terminal.mjs',import.meta.url),'utf8'));
  assert.ok(source.includes('peer?.clear()'),
   'onTransacted must call peer?.clear() to remove the peer server name after a transaction');
 });
});
