// The bank owner, with a photo of the FinTerminal's two sides: 'Change the Text "Debtor" to "Sender" and "Creditor" to' ...
// "Beneficiary", then: 'Remove "side"'. The words a person reads change - the form, the findings under it, the printed advice and the bank's own
// sentences. The message itself keeps its ISO 20022 names (Dbtr, Cdtr) and its fields, and what the bank answers another bank
// stays in the standard's words.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {transactionSlip} from '../src/fin-print.mjs';
import {buildFinMessage,FIELDS} from '../public/fin-message.mjs';
import {exampleForm} from './helpers/fin-example.mjs';

const read=path=>readFileSync(new URL(path,import.meta.url),'utf8');
const page=()=>new JSDOM(read('../public/fin-terminal.html')).window.document;
const sentence=code=>new RegExp('\\b'+code+":'((?:[^'\\\\]|\\\\.)*)'").exec(read('../server.mjs'))?.[1].replaceAll("\\'","'");

test('the FinTerminal\'s two sides read Sender and Beneficiary, without the word Side, each field keeping its place in the message',()=>{
 const doc=page(),label=name=>doc.querySelector('[data-fin-field="'+name+'"]').closest('label').querySelector('span').textContent;
 const side=name=>doc.querySelector('[data-fin-field="'+name+'"]').closest('fieldset').querySelector('legend').textContent;
 assert.deepEqual([side('debtorName'),label('debtorName'),label('debtorIban'),label('debtorAgentBic')],
  ['Sender','Sender Name','Sender Account','Sender Agent BIC']);
 assert.deepEqual([side('creditorName'),label('creditorName'),label('creditorIban'),label('creditorAgentBic')],
  ['Beneficiary','Beneficiary Name','Beneficiary Account','Beneficiary Agent BIC']);
 // Nothing a person reads on the page says Debtor or Creditor any more; the header's own two BICs are as they were.
 assert.doesNotMatch(doc.body.textContent,/debtor|creditor/i);
 assert.deepEqual(['senderBic','receiverBic'].map(label),['Sender BIC','Receiver BIC']);
 // The fields the message is written from are the same ones.
 for(const name of ['debtorName','debtorIban','debtorAgentBic','creditorName','creditorIban','creditorAgentBic'])assert.ok(FIELDS.includes(name),name);
});

test('the message itself is written as before: the standard\'s Dbtr and Cdtr, with the same names and accounts',()=>{
 const form=exampleForm(),xml=buildFinMessage(form);
 assert.match(xml,/<Dbtr>\s*<Nm>Example Debtor GmbH<\/Nm>/);assert.match(xml,/<Cdtr>\s*<Nm>Example Creditor SARL<\/Nm>/);
 assert.match(xml,/<DbtrAgt>/);assert.match(xml,/<CdtrAgt>/);
 assert.doesNotMatch(xml,/<Sender|<Beneficiary/);
});

test('the printed advice names the Sender and the Beneficiary',()=>{
 const {pdf}=transactionSlip({form:exampleForm(),direction:'OUTGOING',status:'Transacted',printedAt:new Date('2026-11-27T09:00:00Z')});
 const text=Buffer.from(pdf).toString('latin1');
 assert.match(text,/\( Sender +: Example Debtor GmbH\)/);
 assert.match(text,/\( Beneficiary +: Example Creditor SARL\)/);
 assert.doesNotMatch(text,/\( (Debtor|Creditor) /);
 // The two banks' rows are as they were.
 assert.match(text,/Sending bank .{0,20}: EXMPDEFFXXX\)/);assert.match(text,/Receiving bank .{0,20}: SMPLFRPPXXX\)/);
});

test('the bank\'s own sentences on the page name the sender and the beneficiary',()=>{
 assert.equal(sentence('FIN_BOOKING_MISMATCH'),"The sender's account and BIC are not those of the chosen Common or Suspense account.");
 assert.equal(sentence('FIN_CREDITOR_MISMATCH'),"The beneficiary's account and BIC and the receiver are not those of the chosen Common or Suspense account.");
 assert.equal(sentence('FIN_DEBIT_CREDITOR_MISMATCH'),"The beneficiary's account and BIC are not those of the chosen Common or Suspense account.");
 assert.equal(sentence('FIN_DEBIT_DEBTOR'),"Enter the sender's name.");
 assert.equal(sentence('FIN_DEBIT_ACCOUNT'),"Enter the sender's account number.");
 assert.equal(sentence('FIN_IVMS101'),'The IVMS101 travel-rule data is not complete: sender name and account, wallet holder.');
 // What the bank answers another bank (pacs.002) stays in the standard's words.
 assert.match(read('../src/fin-terminal.mjs'),/FIN_CREDITOR_MISMATCH:\{reason:'AC03',text:'The creditor\\'s agent and the receiver are not the bank of the creditor\\'s account\.'\}/);
});
