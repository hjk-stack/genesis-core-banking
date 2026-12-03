// A professional printout of a FinTerminal transaction in FIN format - the bank owner: "i need a printout of the message in pdf in
// fin format", "I need a professional printing of the transaction in FIN format". Laid out as a SWIFT Alliance advice: a header
// (AVISPay PLC, the sender and receiver, the message type, the UETR, the date and the status), the SWIFT FIN message itself (its
// MT103 with each field by its tag), and, for a purchase booked at once, the booking - what was bought, the fees, the Suspense
// wallet and account, and the NOSTRO clearing. Monospace on A4 (src/text-pdf.mjs), as a FIN terminal prints.
import {textPdf} from './text-pdf.mjs';
import {buildMt103,buildMt999,isFinMessage} from './fin-mt.mjs';
import {normalizeForm,PACS003} from '../public/fin-message.mjs';
import {european} from '../public/european-number.mjs';

const W=78,RULE='='.repeat(W),THIN='-'.repeat(W);
const center=text=>{const t=String(text);return ' '.repeat(Math.max(0,Math.floor((W-t.length)/2)))+t;};
const spaced=text=>String(text).split('').join(' ');
const row=(label,value)=>' '+String(label).padEnd(24)+(value===''||value==null?'':' : '+value);
const when=iso=>iso?new Date(iso).toISOString().slice(0,19).replace('T',' ')+' UTC':'—';
// A figure the European way, with its unit; an empty value is a dash.
const amount=(value,unit)=>value==null||value===''?'—':european(String(value))+(unit?' '+unit:'');

// A transaction's advice as lines: the header, the MT message, and the booking where there is one.
export function transactionSlip({form,direction,status='',registeredAt=null,booking=null,finText=null,printedAt=new Date()}){
 const f=normalizeForm(form),incoming=direction==='INCOMING',debit=direction==='DEBIT';
 const type=f.messageType===PACS003?'pacs.003.001.08 · MT104 (direct debit)':'pacs.008.001.08 · MT103 (customer credit transfer)';
 let mt;try{mt=finText&&isFinMessage(finText)?finText:buildMt103(f);}catch{mt=finText||buildMt999({senderBic:f.senderBic,receiverBic:f.receiverBic,reference:f.businessMessageId,text:'MESSAGE'});}
 const lines=[
  RULE,center(spaced('AVISPAY PLC')),center('FIN / ISO 20022  TRANSACTION ADVICE'),RULE,
  row('Printed',when(printedAt.toISOString())),
  row('Transaction reference',f.businessMessageId||'—'),
  row('End-to-end reference',f.endToEndId||'—'),
  row('UETR (gpi)',f.uetr),
  row('Message type',type),
  row('Direction',incoming?'INCOMING — received from the sending bank':debit?'DEBIT — collected':'OUTGOING — sent'),
  row('Value date',f.valueDate||'—'),
  row('Status',status||'—'),
  ...(registeredAt?[row('Booked',when(registeredAt))]:[]),
  THIN,
  row('Sending bank (BIC)',(f.senderBic||f.debtorAgentBic||'').trim()||'—'),
  row('Debtor',(f.debtorName||'').trim()||'—'),
  row('Receiving bank (BIC)',(f.receiverBic||f.creditorAgentBic||'').trim()||'—'),
  row('Creditor',(f.creditorName||'').trim()||'—'),
  row('Amount',amount(f.amount,f.currency)),
  THIN,center('S W I F T   F I N   M E S S A G E   —   '+(f.messageType===PACS003?'MT104':'MT103')),THIN,
  ...mt.split(/\r?\n/),
 ];
 if(booking){
  const pct=booking.bankFeeBps?european((booking.bankFeeBps/100).toFixed(2))+' %':null;
  lines.push(
   THIN,center('B O O K I N G   —   A U T O M A T I C   P U R C H A S E'),THIN,
   row('Purchased asset',booking.asset+(booking.assetName?' ('+booking.assetName+')':'')),
   row('Price',booking.ownCoin?'1,00 CHF each (AVIS treasury)':'live market rate'),
   row('Live rate',booking.rateText||'—'),
   row('Gross purchased',amount(booking.gross,booking.asset)),
   row('Bank commission'+(pct?' '+pct:''),booking.bankFee?amount(booking.bankFee,booking.asset):'none'),
   row('Gas fee (our node)',booking.gasQuantity?amount(booking.gasQuantity,booking.asset)+(booking.gasMoney?'  ('+amount(booking.gasMoney,f.currency)+')':''):(booking.gasNote||'none')),
   row('Net into Suspense',amount(booking.net,booking.asset)),
   THIN,
   row('Suspense wallet',booking.wallet||'—'),
   row('Reference (sender)',booking.label||'—'),
   row('Suspense cash account',booking.cashAccount||'—'),
   row('NOSTRO account',booking.nostro||'—'),
   row('NOSTRO clearing',booking.clearing==='CLEARED'?'CLEARED at the NOSTRO · '+when(booking.clearedAt):booking.clearing==='PENDING'?'PENDING — awaiting the NOSTRO clearing':'—'),
   row('On-chain reference',booking.txHash||'—'),
  );
 }
 lines.push(RULE,center('End of advice  ·  AVISPay PLC  ·  '+f.uetr),RULE);
 const seq=(f.businessMessageId||f.uetr).replace(/[^A-Za-z0-9]/g,'').slice(0,24)||'FIN';
 return {pdf:textPdf(lines,{title:'AVISPay FinTerminal — FIN transaction advice — '+f.uetr}),name:'FIN-ADVICE-'+seq+'.pdf'};
}
