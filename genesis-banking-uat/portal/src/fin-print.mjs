// A professional printout of a FinTerminal transaction in FIN format - the bank owner: "i need a printout of the message in pdf in
// fin format", "I need a professional printing of the transaction in FIN format", "must bear the AVISPay logo". And the interbank
// session protocol as a black terminal proof - the bank owner: "On the interbank transfer must be a black screen pdf proof printer
// showing the complete protocol and codes received including details and AVISPay header ... the whole session with the peer (every
// message in the stream) ... Including headers and intercomunication". Both carry the registered AVIS Leaf (src/avis-logo.jpg).
import {readFileSync} from 'node:fs';
import {textPdf} from './text-pdf.mjs';
import {buildMt103,buildMt999,isFinMessage,readMt} from './fin-mt.mjs';
import {normalizeForm,PACS003} from '../public/fin-message.mjs';
import {european} from '../public/european-number.mjs';
import {ABIQ_ISSUER} from './avispay-core-accounts.mjs';

const LOGO_LIGHT={data:readFileSync(new URL('./avis-logo-light.jpg',import.meta.url)),w:811,h:224};
const LOGO_DARK={data:readFileSync(new URL('./avis-logo-dark.jpg',import.meta.url)),w:811,h:225};
const W=78,RULE='='.repeat(W),THIN='-'.repeat(W);
const row=(label,value)=>' '+String(label).padEnd(24)+(value===''||value==null?'':' : '+value);
const when=iso=>iso?new Date(iso).toISOString().slice(0,19).replace('T',' ')+' UTC':'—';
// A FIN message in plain words, not in the SWIFT code language (the bank owner: "Remove code language in printings"): the MT's
// envelope and field tags ({1:...}, :20:, -}) are read and shown as labelled lines. Anything that is not an MT (a status answer, a
// session line) is left as it reads.
const mtParty=value=>{const all=String(value||'').split('\n').map(line=>line.trim()).filter(Boolean);const account=all[0]?.startsWith('/')?all.shift().slice(1).trim():'';return {account,name:all.join(' ')};};
const MT_CHARGES={SHA:'shared (SHA)',OUR:'ours (OUR)',BEN:'beneficiary (BEN)'};
function readableFin(text){
 if(!isFinMessage(text))return String(text);
 const mt=readMt(text);
 if(!mt)return String(text).replace(/\{[^{}]*\}/g,'').replace(/^\s*-\}\s*$/gm,'').replace(/^:\d{2}[A-Z]?:/gm,'').trim();
 const f=mt.fields,out=[],put=(label,value)=>{if(value!=null&&String(value).trim()!=='')out.push(row(label,String(value).trim()));};
 put('Reference',(f.get('20')||'').trim());
 const op=(f.get('23B')||'').trim();if(op)put('Operation',op==='CRED'?'credit transfer':op);
 const a=/^(\d{2})(\d{2})(\d{2})([A-Z]{3})([0-9.,]+)$/.exec((f.get('32A')||'').trim());
 if(a){put('Value date','20'+a[1]+'-'+a[2]+'-'+a[3]);put('Amount',a[5]+' '+a[4]);}
 const d=mtParty(f.get('50K')??f.get('50F')??f.get('50A'));put('Ordering customer',d.name);put('Ordering account',d.account);
 const da=(f.get('52A')||'').trim();if(da)put('Ordering bank (BIC)',da);
 const ca=(f.get('57A')||'').trim();if(ca)put('Beneficiary bank (BIC)',ca);
 const c=mtParty(f.get('59')??f.get('59A')??f.get('59F'));put('Beneficiary',c.name);put('Beneficiary account',c.account);
 // The remittance and the narrative are one text the MT cut into 35-character lines; they are put back together as they were, with
 // no space added at the cut (the bank owner, earlier: "not making unnecessary space between words in a text line").
 const rem=f.get('70');if(rem)put('Remittance',rem.split('\n').join(''));
 const ch=(f.get('71A')||'').trim();if(ch)put('Charges',MT_CHARGES[ch]||ch);
 const narr=f.get('79');if(narr)put('Message',narr.split('\n').join(''));
 return out.length?out.join('\n'):String(text);
}
const amount=(value,unit)=>value==null||value===''?'—':european(String(value))+(unit?' '+unit:'');

// A transaction's advice as lines: the header, the MT message, and the booking where there is one. The AVIS Leaf and "AVISPAY PLC"
// sit in the first page's band (src/text-pdf.mjs).
export function transactionSlip({form,direction,status='',registeredAt=null,booking=null,finText=null,printedAt=new Date()}){
 const f=normalizeForm(form),incoming=direction==='INCOMING',debit=direction==='DEBIT';
 const type=f.messageType===PACS003?'pacs.003.001.08 · MT104 (direct debit)':'pacs.008.001.08 · MT103 (customer credit transfer)';
 let mt;try{mt=finText&&isFinMessage(finText)?finText:buildMt103(f);}catch{mt=finText||buildMt999({senderBic:f.senderBic,receiverBic:f.receiverBic,reference:f.businessMessageId,text:'MESSAGE'});}
 const lines=[
  'FIN / ISO 20022  TRANSACTION ADVICE',THIN,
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
  THIN,'  SWIFT FIN MESSAGE — '+(f.messageType===PACS003?'MT104':'MT103'),THIN,
  ...mt.split(/\r?\n/),
 ];
 if(booking){
  const pct=booking.bankFeeBps?european((booking.bankFeeBps/100).toFixed(2))+' %':null;
  lines.push(
   THIN,'  BOOKING — AUTOMATIC PURCHASE',THIN,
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
 lines.push(RULE,'End of advice  ·  AVISPay PLC  ·  '+f.uetr);
 const seq=(f.businessMessageId||f.uetr).replace(/[^A-Za-z0-9]/g,'').slice(0,24)||'FIN';
 return {pdf:textPdf(lines,{title:'AVISPay FinTerminal — FIN transaction advice — '+f.uetr,logo:LOGO_LIGHT}),name:'FIN-ADVICE-'+seq+'.pdf'};
}

// The whole interbank session with a peer as a black terminal proof: the AVIS Leaf and the heading in the band, then the peer, then
// every message of the stream in order - its sequence, time, direction, type and status code - with the frame as it was sent or
// received, headers and all (the intercommunication: INIT/heartbeat/end, the credit transfer and its pacs.002 answer).
export function sessionProtocol({peer,rows,printedAt=new Date()}){
 const name=peer?.display_name||peer?.name||'peer';
 const lines=[
  'INTERBANK SESSION PROTOCOL - PROOF OF COMMUNICATION','-'.repeat(92),
  row('Printed',when(printedAt.toISOString())),
  row('Peer server',name),
  // A domestic peer gives no BIC (the bank owner: "the sender BIC was Domestic"); our own BIC is the bank's ABIQ BIC (the bank
  // owner: "our BIC must state BIC - ABIQ"). Nothing reads "not provided" - that was the owner's note, not a line to print.
  row('Peer BIC (sender)',peer?.peer_bic?peer.peer_bic:'DOMESTIC'),
  row('Our BIC (ABIQ)',peer?.local_bic||ABIQ_ISSUER.abiqCode),
  row('Endpoint',peer?.endpoint_url||peer?.address||'-'),
  row('Messages',String(rows.length)),
  '-'.repeat(92),'',
 ];
 if(!rows.length)lines.push('  (no messages exchanged with this peer yet)');
 // The actual message of the transaction in FIN format where fin-peer could put it there (the credit transfer as its MT103, a
 // session message as its MT999); otherwise its session text, or the values of its frame with the tags taken out - so no angle
 // brackets are printed (the bank owner: "containing the actual message including the financial message ...", "remove all the > and the <").
 const readable=r=>{
  // The plain-language reading must never stop the proof from printing: a message it cannot read falls back to its own text.
  if(r.fin){try{return readableFin(r.fin);}catch{return String(r.fin);}}
  if(r.event_text)return String(r.event_text);
  const body=String(r.content||'').replace(/<\?xml[^>]*\?>/g,'').replace(/<[^>]*>/g,' ').replace(/[ \t]+/g,' ').trim();
  return body||'(no content)';
 };
 // The same message in a row (a resend by mistake or a bad connection) is shown once, with how many times it repeated (the bank
 // owner: "Remove the duplicated text that has been created by non functional system").
 const seen=[];
 for(const r of rows){
  const sig=[r.direction,r.message_type,r.status,r.event_code,r.event_text||r.content||''].join('|');
  const last=seen[seen.length-1];
  if(last&&last.sig===sig){last.count++;last.r=r;}else seen.push({sig,count:1,r});
 }
 for(const {r,count} of seen){
  // One message that cannot be laid out never stops the whole proof from printing (the bank owner: "The protocol proof could not be
  // made" - it must always be printable); it is shown as a short note instead.
  try{renderMessage(r,count);}catch{lines.push('-'.repeat(92),'#'+String(r.sequence).padStart(6,'0')+'   (message could not be laid out)','');}
 }
 function renderMessage(r,count){
  // One space between the words, the column kept straight by padding at the end, not between them (the bank owner: "not making
  // unnecessary space between words in a text line").
  const seq=String(r.sequence).padStart(6,'0'),dir=(r.direction==='IN'?'IN (received)':'OUT (sent)').padEnd(13);
  const codes=[r.event_code,...(Array.isArray(r.event_parameters)?r.event_parameters:[])].filter(Boolean).join(' ');
  lines.push('-'.repeat(92),
   '#'+seq+'   '+when(r.created_at)+'   '+dir+'   '+(r.message_type||'message')+'   ['+(r.status||'')+']'+(codes?'   '+codes:'')+(count>1?'   (repeated '+count+' times)':''),'');
  lines.push(...readable(r).split(/\r?\n/));
  lines.push('');
  // What became of a received transfer, under its message: its UETR, where it went, and whether the world transmission completed (the
  // bank owner: "UETR is as well missing", "the transfer was not in common account no in suspens account", and "we have to write:
  // Transaction held in suspense subject to settlement process successfully completed").
  const b=r.booking;
  if(b){
   const done=b.delivered?'process successfully completed':'transmission pending',sent=b.answer==='RJCT'?'answered RJCT (rejected)':'SUCCESSFUL - '+done;
   lines.push('Received transfer settlement',row('UETR',b.uetr||'-'));
   if(b.crypto){
    // Converted at once into a Suspense wallet - the coin acquired.
    lines.push(row('Crypto acquired',b.crypto));
    if(b.wallet)lines.push(row('Suspense wallet',b.wallet));
    if(b.nostro)lines.push(row('Receiving NOSTRO',b.nostro));
    if(b.clearing)lines.push(row('NOSTRO clearing',b.clearing));
    lines.push(row('World transmission',sent));
   }else if(b.registered&&b.commonAccount){
    // Booked into the AVISPay PLC common account at the NOSTRO.
    lines.push(row('Receiving common account',b.commonAccount));
    if(b.nostro)lines.push(row('Receiving NOSTRO',b.nostro));
    if(b.clearing)lines.push(row('NOSTRO clearing',b.clearing));
    lines.push(row('World transmission',sent));
   }else{
    // Held for the operator: in neither the common account nor the suspense account, subject to the settlement process. The row is
    // labelled "Status", not "Settlement", so the word does not repeat the heading (the bank owner: "Don't duplicate headings").
    if(b.nostro)lines.push(row('Receiving NOSTRO',b.nostro));
    lines.push(row('Status',b.answer==='RJCT'?'Transaction rejected':'Transaction held in suspense subject to settlement - '+done));
   }
   lines.push('');
  }
 }
 lines.push('='.repeat(92),'End of protocol  -  AVISPay PLC  -  '+name);
 // No angle brackets anywhere in the printout (the bank owner: "remove all the > and the <").
 const clean=lines.map(line=>line.replace(/[<>]/g,''));
 return {pdf:textPdf(clean,{title:'AVISPay FinTerminal - interbank session protocol - '+name,logo:LOGO_DARK,dark:true}),
  name:'FIN-PROTOCOL-'+String(name).replace(/[^A-Za-z0-9]/g,'').slice(0,24)+'.pdf'};
}
