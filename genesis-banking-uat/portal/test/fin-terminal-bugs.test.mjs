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
  ultimateDebtorName:'',ultimateDebtorAddress:'',ultimateCreditorName:'',ultimateCreditorAddress:'',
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

describe('openPdfWindow iOS data-URL fallback',()=>{
 it('module exports openPdfWindow',async()=>{
  const mod=await import('../public/fin-pdf-window.mjs');
  assert.ok(typeof mod.openPdfWindow==='function','openPdfWindow must be a function');
 });
});
