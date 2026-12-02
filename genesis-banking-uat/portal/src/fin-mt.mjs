import {randomUUID} from 'node:crypto';
import {PACS008} from '../public/fin-message.mjs';

// SWIFT FIN messages as banks still send them over their own connections - the bank owner: "must be accepting receiving GPI" (all
// three): an MT103 customer credit transfer with its gpi reference (block 3, field 121 UETR), and an MT199/MT299 gpi status (field
// 79). Read only as far as the FinTerminal needs them.
const UETR=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const BIC=/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/;
// A logical terminal address (the BIC's eight characters, the terminal's letter, the branch) as the bank's BIC.
const bicOf=address=>/^[A-Z0-9]{12}$/.test(address||'')?address.slice(0,8)+address.slice(9,12):'';
export const isFinMessage=text=>/^\s*\{1:F01[A-Z0-9]{12}/.test(String(text));
export function readMt(text){
 const message=String(text).replace(/\r\n?/g,'\n');
 const basic=/\{1:F01([A-Z0-9]{12})/.exec(message),application=/\{2:([IO])(\d{3})([A-Z0-9]*)/.exec(message);
 if(!basic||!application)return null;
 const [,io,type,rest]=application;
 // An input message names its receiver; an output one, delivered to the bank, names its sender in its input reference, after its
 // time (HHMM) and date (YYMMDD).
 const [senderBic,receiverBic]=io==='I'?[bicOf(basic[1]),bicOf(rest.slice(0,12))]:[bicOf(rest.slice(10,22)),bicOf(basic[1])];
 const uetr=(/\{121:([0-9a-fA-F-]{36})\}/.exec(message)?.[1]||'').toLowerCase();
 const body=/\{4:\n?([\s\S]*?)\n?-\}/.exec(message)?.[1]||'',fields=new Map();let tag=null;
 for(const line of body.split('\n')){
  const field=/^:(\d{2}[A-Z]?):(.*)$/.exec(line);
  if(field){tag=field[1];fields.set(tag,field[2]);}else if(tag)fields.set(tag,fields.get(tag)+'\n'+line);
 }
 return {type,senderBic,receiverBic,uetr:UETR.test(uetr)?uetr:'',reference:lines(fields.get('20'))[0]||null,fields};
}
const lines=value=>String(value||'').split('\n').map(line=>line.trim()).filter(Boolean);
// A party: its account on the first line ("/" and the number), then its name.
const party=value=>{const all=lines(value),account=all[0]?.startsWith('/')?all.shift().slice(1).trim():'';return {account,name:all[0]||''};};
const bicLine=value=>lines(value).find(line=>BIC.test(line))||'';
const CHARGES={SHA:'SHAR',OUR:'DEBT',BEN:'CRED'};
// An MT103 as the composer's form (public/fin-message.mjs), its pacs.008: 20 the reference, 32A the date, currency and amount, 50 the
// ordering customer, 52A its bank, 57A the beneficiary's bank, 59 the beneficiary, 70 the remittance, 71A the charges. A transfer
// without a gpi reference gets one of the bank's own.
export function mt103Form(mt,now=new Date()){
 const f=mt.fields,amount=/^(\d{2})(\d{2})(\d{2})([A-Z]{3})([0-9]+(?:,[0-9]*)?)$/.exec((f.get('32A')||'').trim());
 if(!amount)return null;
 const [,yy,mm,dd,currency,value]=amount,debtor=party(f.get('50K')??f.get('50F')??f.get('50A')),creditor=party(f.get('59')??f.get('59A')??f.get('59F'));
 const reference=(mt.reference||'NOTPROVIDED').slice(0,35);
 return {messageType:PACS008,businessMessageId:reference,createdAt:now.toISOString().slice(0,19)+'Z',senderBic:mt.senderBic,receiverBic:mt.receiverBic,
  uetr:mt.uetr||randomUUID(),endToEndId:reference,currency,amount:value.replace(/,$/,'').replace(',','.'),valueDate:'20'+yy+'-'+mm+'-'+dd,
  chargeBearer:CHARGES[lines(f.get('71A'))[0]]||'SHAR',settlement:'INDA',debtorName:debtor.name||bicLine(f.get('50A')),debtorIban:debtor.account,
  debtorAgentBic:bicLine(f.get('52A'))||mt.senderBic,creditorName:creditor.name||bicLine(f.get('59A')),creditorIban:creditor.account,
  creditorAgentBic:bicLine(f.get('57A'))||mt.receiverBic,unstructuredRemittance:lines(f.get('70')).join(' ').slice(0,140)};
}
// The bank's own FIN messages, to a peer registered for SWIFT FIN (src/fin-peer.mjs): each bank by its logical terminal address - a
// bank without a BIC by twelve X's - and each field in FIN's own characters and lengths.
const terminal=bic=>BIC.test(bic||'')?bic.slice(0,8)+'A'+(bic.slice(8,11)||'XXX'):'XXXXXXXXXXXX';
const fin=text=>String(text||'').replace(/[^A-Za-z0-9/\-?:().,'+ ]/g,' ').replace(/ {2,}/g,' ').trim();
const lines35=(text,count)=>(fin(text).match(/.{1,35}/g)||[]).slice(0,count);
const reference16=value=>fin(value).replace(/ /g,'').slice(-16)||'NONREF';
const CHARGES_MT={SHAR:'SHA',DEBT:'OUR',CRED:'BEN',SLEV:'SHA'};
// A credit transfer (the composer's form) as its MT103 - "FIN STP": the STP flag in block 3 - with its gpi reference (UETR).
export function buildMt103(form,{stp=false}={}){
 const party=(account,name)=>[...(account?['/'+fin(account).slice(0,34)]:[]),...lines35(name,4)].join('\n');
 return '{1:F01'+terminal(form.senderBic)+'0000000000}{2:I103'+terminal(form.receiverBic)+'N}{3:'+(stp?'{119:STP}':'')+'{121:'+form.uetr+'}}{4:\n'+
  [':20:'+reference16(form.endToEndId&&form.endToEndId!=='NOTPROVIDED'?form.endToEndId:form.businessMessageId),':23B:CRED',
   ':32A:'+String(form.valueDate||'').replace(/-/g,'').slice(2,8)+form.currency+String(form.amount||'0').replace('.',','),
   ':50K:'+party(form.debtorIban,form.debtorName),...(form.debtorAgentBic?[':52A:'+form.debtorAgentBic]:[]),...(form.creditorAgentBic?[':57A:'+form.creditorAgentBic]:[]),
   ':59:'+party(form.creditorIban,form.creditorName),...(form.unstructuredRemittance?[':70:'+lines35(form.unstructuredRemittance,4).join('\n')]:[]),
   ':71A:'+(CHARGES_MT[form.chargeBearer]||'SHA')].join('\n')+'\n-}';
}
// Any other message of the bank's as an MT999 (free format) with its text.
export function buildMt999({senderBic,receiverBic,reference,text}){
 return '{1:F01'+terminal(senderBic)+'0000000000}{2:I999'+terminal(receiverBic)+'N}{4:\n:20:'+reference16(reference)+'\n:79:'+lines35(text,35).join('\n')+'\n-}';
}
// An MT199/MT299 gpi status: field 79 "//<date and time>", then "//<status>[/<reason>]"; the transfer by its UETR (121).
export function mtStatus(mt){
 const status=/\/\/(ACSP|ACCC|ACSC|RJCT|PDNG|ACTC|ACWC|ACCP|ACSU)(?:\/([A-Z0-9]{4}))?/.exec(mt.fields.get('79')||'');
 return status?{code:status[1],reason:status[2]||null}:null;
}
