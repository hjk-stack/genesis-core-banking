// One ISO 20022 business message of the FinTerminal's composer (fin-terminal.mjs): its business application header
// (head.001.001.02) and one FI-to-FI customer credit transfer (pacs.008.001.08), in the order their official schemas
// (schemas/) give, side by side in one envelope. The same module builds the XML in the terminal's window and on the server
// (src/fin-terminal.mjs), and reads the XML back into the form: requested by the bank owner, "live two-way XML
// synchronization" of the FinTerminal ISO 20022 specification. A Debit is an FI-to-FI customer direct debit (pacs.003.001.08)
// instead: the bank owner, "There is missing a function: Debit. This is when we have authorisation for debiting an external
// connected account" - the authorisation is its mandate (MndtRltdInf: its number and the date it was signed).
export const HEAD='head.001.001.02',PACS008='pacs.008.001.08',PACS003='pacs.003.001.08';
const namespace=type=>'urn:iso:std:iso:20022:tech:xsd:'+type;
export const PRIORITIES={'HIGH/URGP':['HIGH','URGP'],'NORM/NURG':['NORM','NURG']};
export const SETTLEMENTS={'CLRG/TGT':['CLRG','TGT'],INDA:['INDA',''],INGA:['INGA',''],SWIFT:['CLRG','SWF'],SEPA:['CLRG','SCL'],OTHER:['CLRG','']};
// The clearing code read from a pacs.008: SWIFT (SWF), SEPA (SCL), TARGET2 (TGT) or the settlement method alone.
export const CHARGE_BEARERS=['SHAR','DEBT','CRED','SLEV'];
// The debtor's and the creditor's accounts keep their former field names (debtorIban, creditorIban): an IBAN or any other account
// number (normalizeForm). The bank owner: "Remove LEI register as many companies do not have LEI, instead must be address".
export const FIELDS=Object.freeze(['messageType','businessMessageId','createdAt','senderBic','receiverBic','uetr','endToEndId','priority',
 'currency','amount','valueDate','chargeBearer','settlement','settlementAccount','debtorName','debtorIban','debtorAgentBic',
 'debtorStreet','debtorCity','debtorPlz','debtorCountry','creditorName','creditorIban',
 'creditorAgentBic','creditorStreet','creditorCity','creditorPlz','creditorCountry',
 'intermediaryBic','intermediaryAddress','structuredReference','unstructuredRemittance','regulatoryCountry','regulatoryCode','regulatoryDetails',
 'mandateId','mandateSignatureDate']);
// The longest each field may be: its element's own limit, the details ten Inf elements of 35, an address 140 characters in lines
// of at most 70 (AdrLine).
export const LIMITS=Object.freeze({messageType:15,businessMessageId:35,createdAt:35,senderBic:11,receiverBic:11,uetr:36,endToEndId:35,
 priority:9,currency:3,amount:25,valueDate:10,chargeBearer:4,settlement:8,settlementAccount:34,debtorName:140,debtorIban:34,debtorAgentBic:11,
 debtorStreet:70,debtorCity:35,debtorPlz:16,debtorCountry:2,creditorName:140,
 creditorIban:34,creditorAgentBic:11,creditorStreet:70,creditorCity:35,creditorPlz:16,creditorCountry:2,
 intermediaryBic:11,intermediaryAddress:140,structuredReference:35,unstructuredRemittance:140,regulatoryCountry:2,regulatoryCode:10,regulatoryDetails:359,
 mandateId:35,mandateSignatureDate:10});
// The Authority Country's two selectors (the bank owner: "Authority Country both fields must be selectors"): every country by its
// ISO 3166 code (and Kosovo's XK, as banks use it), and the reporting codes of the bank owner's list.
export const COUNTRIES=Object.freeze(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ '+
 'CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM '+
 'GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS '+
 'LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL '+
 'PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT '+
 'TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW').split(' '));
export const REPORTING_CODES=Object.freeze([['SALA','Salary Payment'],['PENS','Pension Payment'],['BONU','Bonus Payment'],['COMM','Commission'],
 ['SUPP','Supplier Payment'],['GDDS','Purchase/Sale of Goods'],['SCVE','Purchase/Sale of Services'],['TRAD','Trade'],['TAXS','Tax Payment'],
 ['VATX','Value Added Tax'],['WHLD','Withholding Tax'],['SSBE','Social Security Benefit'],['INTC','Intra-Company Payment'],['TREA','Treasury Payment'],
 ['ACCT','Account Management'],['CASH','Cash Management'],['LOAN','Loan'],['INTE','Interest'],['DIVI','Dividend'],['SECU','Securities'],
 ['INSU','Insurance Premium'],['RENT','Rent'],['UTIL','Utilities'],['CHAR','Charity Payment'],['REFU','Refund'],['OTHR','Other']]);

export const newUetr=()=>globalThis.crypto.randomUUID();
const stamp=now=>now.toISOString().slice(0,19)+'Z';
export function newMessageId(now=new Date()){
 const letters='ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',random=globalThis.crypto.getRandomValues(new Uint8Array(4));
 return 'FT'+stamp(now).replace(/[^0-9]/g,'')+[...random].map(n=>letters[n%letters.length]).join('');
}
export function blankForm(now=new Date()){
 return {...Object.fromEntries(FIELDS.map(field=>[field,''])),messageType:PACS008,businessMessageId:newMessageId(now),createdAt:stamp(now),uetr:newUetr(),
  endToEndId:'NOTPROVIDED',priority:'HIGH/URGP',currency:'EUR',valueDate:stamp(now).slice(0,10),chargeBearer:'SHAR',settlement:'CLRG/TGT'};
}
// Every field as text, trimmed; the details and the addresses with single spaces, as the XML gives them back; codes written as
// their schema has them - BICs in capitals without spaces, the UETR in small letters.
const CODES=new Set(['senderBic','receiverBic','debtorAgentBic','creditorAgentBic','intermediaryBic','currency','regulatoryCountry','debtorCountry','creditorCountry']);
const TEXTS=new Set(['regulatoryDetails','intermediaryAddress','debtorStreet','creditorStreet']);
// An account - the settlement account (a NOSTRO), the debtor's and the creditor's - is an IBAN when it is one, in capitals without
// spaces (an IBAN is often written in groups of four), else the bank's own account number as it was written. The bank owner: "IBAN is
// only an option most banks have not IBAN numbers. Accept all account numbers".
const ACCOUNTS=['settlementAccount','debtorIban','creditorIban'];
export function normalizeForm(input={}){
 const form={};
 for(const field of FIELDS){
  const value=typeof input?.[field]==='string'?input[field].trim():'';
  form[field]=TEXTS.has(field)?value.replace(/\s+/g,' '):CODES.has(field)?value.replace(/\s+/g,'').toUpperCase():field==='uetr'?value.toLowerCase():value;
 }
 for(const field of ACCOUNTS){const compact=form[field].replace(/\s+/g,'').toUpperCase();if(ibanValid(compact))form[field]=compact;}
 return form;
}

const esc=value=>String(value).replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;'}[c]));
// An element: its text, or its children with the empty optional ones left out; an optional element with nothing in it is
// left out too, a required one stays (empty) so its place shows in the XML.
const node=(name,content,{optional=false,attrs={}}={})=>{
 const children=Array.isArray(content)?content.filter(Boolean):null;
 if(optional&&(children?!children.length:!content))return null;
 return {name,content:children??String(content??''),attrs};
};
const optional=(name,content,attrs)=>node(name,content,{optional:true,attrs});
function serialize(element,depth){
 const pad='  '.repeat(depth),attrs=Object.entries(element.attrs).map(([key,value])=>' '+key+'="'+esc(value)+'"').join('');
 if(!Array.isArray(element.content))return pad+'<'+element.name+attrs+'>'+esc(element.content)+'</'+element.name+'>';
 return pad+'<'+element.name+attrs+'>\n'+element.content.map(child=>serialize(child,depth+1)).join('\n')+'\n'+pad+'</'+element.name+'>';
}
// An address in lines of at most 70 characters (AdrLine is Max70Text); an account by its IBAN, any other number as the bank's own (Othr).
const address=text=>optional('PstlAdr',detailPieces(text,70).map(line=>node('AdrLine',line)));
const accountId=number=>node('Id',[ibanValid(number)?node('IBAN',number):node('Othr',[node('Id',number)])]);
// A bank by its BIC where it has one - the bank owner: "not all the banks having BIC ... Must be optional" - no BIC, no BICFI.
const agent=(name,bic,place='',isOptional=false)=>isOptional&&!bic&&!place?null:node(name,[node('FinInstnId',[optional('BICFI',bic),address(place)])]);
const party=(name,partyName,place)=>optional(name,[optional('Nm',partyName),address(place)]);
const structuredParty=(name,partyName,street,city,plz,country)=>optional(name,[optional('Nm',partyName),
 (street||city||plz||country)?node('PstlAdr',[optional('StrtNm',street),optional('PstCd',plz),optional('TwnNm',city),optional('Ctry',country)],{optional:true}):null]);
// The details in pieces of at most 35 characters (Inf is Max35Text) - an address in lines of 70 - broken between words where it can.
// Counted in characters as the schema counts them, so that a character beyond the basic plane is never cut in two (review finding).
export function detailPieces(text,size=35){
 const pieces=[];let current=[];
 for(const word of String(text||'').split(' ').filter(Boolean)){
  for(let rest=[...word];rest.length;){
   const room=current.length?size-1-current.length:size;
   if(rest.length<=room){current=current.length?[...current,' ',...rest]:rest;rest=[];}
   else if(current.length){pieces.push(current.join(''));current=[];}
   else{pieces.push(rest.slice(0,size).join(''));rest=rest.slice(size);}
  }
 }
 if(current.length)pieces.push(current.join(''));
 return pieces;
}
export function buildFinMessage(input){
 const f=normalizeForm(input),[priority,serviceLevel]=PRIORITIES[f.priority]||['',''],[method,clearing]=SETTLEMENTS[f.settlement]||[f.settlement,''];
 const header=node('AppHdr',[
  node('Fr',[node('FIId',[node('FinInstnId',[optional('BICFI',f.senderBic)])])]),
  node('To',[node('FIId',[node('FinInstnId',[optional('BICFI',f.receiverBic)])])]),
  node('BizMsgIdr',f.businessMessageId),node('MsgDefIdr',f.messageType),node('CreDt',f.createdAt)],{attrs:{xmlns:namespace(HEAD)}});
 const identification=node('PmtId',[node('EndToEndId',f.endToEndId),node('UETR',f.uetr)]);
 const type=optional('PmtTpInf',[optional('InstrPrty',priority),optional('SvcLvl',[optional('Cd',serviceLevel)])]);
 const amount=[node('IntrBkSttlmAmt',f.amount,{attrs:{Ccy:f.currency}}),node('IntrBkSttlmDt',f.valueDate),node('ChrgBr',f.chargeBearer)];
 const debtorAddr=(f.debtorStreet||f.debtorCity||f.debtorPlz||f.debtorCountry)?node('PstlAdr',[optional('StrtNm',f.debtorStreet),optional('PstCd',f.debtorPlz),optional('TwnNm',f.debtorCity),optional('Ctry',f.debtorCountry)],{optional:true}):null;
 const creditorAddr=(f.creditorStreet||f.creditorCity||f.creditorPlz||f.creditorCountry)?node('PstlAdr',[optional('StrtNm',f.creditorStreet),optional('PstCd',f.creditorPlz),optional('TwnNm',f.creditorCity),optional('Ctry',f.creditorCountry)],{optional:true}):null;
 const debtor=[node('Dbtr',[node('Nm',f.debtorName),debtorAddr]),node('DbtrAcct',[accountId(f.debtorIban)]),agent('DbtrAgt',f.debtorAgentBic)];
 const creditor=[node('Cdtr',[node('Nm',f.creditorName),creditorAddr]),node('CdtrAcct',[accountId(f.creditorIban)])];
 const intermediary=agent('IntrmyAgt1',f.intermediaryBic,f.intermediaryAddress,true);
 const tail=[optional('RgltryRptg',[optional('Authrty',[optional('Ctry',f.regulatoryCountry)]),optional('Dtls',[optional('Cd',f.regulatoryCode),...detailPieces(f.regulatoryDetails).map(piece=>node('Inf',piece))])]),
  optional('RmtInf',[optional('Ustrd',f.unstructuredRemittance),optional('Strd',[optional('CdtrRefInf',f.structuredReference&&[node('Tp',[node('CdOrPrtry',[node('Cd','SCOR')])]),node('Ref',f.structuredReference)])])])];
 // The same parts in each message's own order (schemas/): a direct debit names the creditor first, with the mandate before it.
 const debit=f.messageType===PACS003;
 const transfer=debit
  ?node('DrctDbtTxInf',[identification,type,...amount,node('DrctDbtTx',[node('MndtRltdInf',[node('MndtId',f.mandateId),node('DtOfSgntr',f.mandateSignatureDate)])]),
   ...creditor,agent('CdtrAgt',f.creditorAgentBic),intermediary,...debtor,...tail])
  :node('CdtTrfTxInf',[identification,type,...amount,intermediary,...debtor,agent('CdtrAgt',f.creditorAgentBic),...creditor,...tail]);
 const document=node('Document',[node(debit?'FIToFICstmrDrctDbt':'FIToFICstmrCdtTrf',[
  node('GrpHdr',[node('MsgId',f.businessMessageId),node('CreDtTm',f.createdAt),node('NbOfTxs','1'),
   node('SttlmInf',[node('SttlmMtd',method),optional('SttlmAcct',f.settlementAccount&&[accountId(f.settlementAccount)]),optional('ClrSys',[optional('Cd',clearing)])]),
   agent('InstgAgt',f.senderBic),agent('InstdAgt',f.receiverBic)]),transfer])],{attrs:{xmlns:namespace(f.messageType||PACS008)}});
 return '<?xml version="1.0" encoding="UTF-8"?>\n'+serialize(node('Envelope',[header,document]),0)+'\n';
}

// The XML read back into the form - in the window with its own DOMParser. Elements the form has no field for are not read.
export function readFinMessage(xml,DOMParserImpl=globalThis.DOMParser){
 if(/<!DOCTYPE|<!ENTITY/i.test(xml))return {error:'A document type is not allowed.'};
 const doc=new DOMParserImpl().parseFromString(xml,'application/xml');
 const broken=doc.getElementsByTagName('parsererror')[0];
 if(broken)return {error:(broken.textContent||'The XML is not well formed.').replace(/\s+/g,' ').trim().slice(0,200)};
 const kids=element=>element?[...element.childNodes].filter(node=>node.nodeType===1):[];
 const at=(element,...path)=>{for(const step of path)element=kids(element).find(child=>child.localName===step);return element||null;};
 const root=doc.documentElement,part=name=>root?.localName===name?root:kids(root).find(child=>child.localName===name)||null;
 const header=part('AppHdr'),document=part('Document');
 if(!header||!document)return {error:'The XML needs its AppHdr and its Document.'};
 const value=(element,...path)=>at(element,...path)?.textContent.trim()||'';
 // Pieces of one text (the details' Inf, an address's AdrLine) joined again; an account by its IBAN or its other number.
 const pieces=(element,name)=>kids(element).filter(child=>child.localName===name).map(child=>child.textContent.trim()).filter(Boolean).join(' ');
 const account=element=>value(element,'Id','IBAN')||value(element,'Id','Othr','Id');
 const debit=at(document,'FIToFICstmrDrctDbt'),credit=debit||at(document,'FIToFICstmrCdtTrf'),group=at(credit,'GrpHdr'),tx=at(credit,debit?'DrctDbtTxInf':'CdtTrfTxInf');
 const amount=at(tx,'IntrBkSttlmAmt'),pick=(table,...codes)=>Object.keys(table).find(key=>table[key].every((code,i)=>code===(codes[i]||'')))||'';
 const details=at(tx,'RgltryRptg','Dtls');
 const form={
  messageType:value(header,'MsgDefIdr')||(document.namespaceURI||'').split(':').pop(),businessMessageId:value(header,'BizMsgIdr'),createdAt:value(header,'CreDt'),
  senderBic:value(header,'Fr','FIId','FinInstnId','BICFI'),receiverBic:value(header,'To','FIId','FinInstnId','BICFI'),
  uetr:value(tx,'PmtId','UETR'),endToEndId:value(tx,'PmtId','EndToEndId'),
  priority:pick(PRIORITIES,value(tx,'PmtTpInf','InstrPrty'),value(tx,'PmtTpInf','SvcLvl','Cd')),
  currency:amount?.getAttribute('Ccy')?.trim()||'',amount:amount?.textContent.trim()||'',valueDate:value(tx,'IntrBkSttlmDt'),chargeBearer:value(tx,'ChrgBr'),
  settlement:pick(SETTLEMENTS,value(group,'SttlmInf','SttlmMtd'),value(group,'SttlmInf','ClrSys','Cd'))||value(group,'SttlmInf','SttlmMtd'),
  settlementAccount:account(at(group,'SttlmInf','SttlmAcct')),
  debtorName:value(tx,'Dbtr','Nm'),debtorIban:account(at(tx,'DbtrAcct')),debtorAgentBic:value(tx,'DbtrAgt','FinInstnId','BICFI'),
  debtorStreet:value(tx,'Dbtr','PstlAdr','StrtNm')||value(tx,'UltmtDbtr','PstlAdr','StrtNm')||pieces(at(tx,'UltmtDbtr','PstlAdr'),'AdrLine'),
  debtorCity:value(tx,'Dbtr','PstlAdr','TwnNm')||value(tx,'UltmtDbtr','PstlAdr','TwnNm'),
  debtorPlz:value(tx,'Dbtr','PstlAdr','PstCd')||value(tx,'UltmtDbtr','PstlAdr','PstCd'),
  debtorCountry:value(tx,'Dbtr','PstlAdr','Ctry')||value(tx,'UltmtDbtr','PstlAdr','Ctry'),
  creditorName:value(tx,'Cdtr','Nm'),creditorIban:account(at(tx,'CdtrAcct')),creditorAgentBic:value(tx,'CdtrAgt','FinInstnId','BICFI'),
  creditorStreet:value(tx,'Cdtr','PstlAdr','StrtNm')||value(tx,'UltmtCdtr','PstlAdr','StrtNm')||pieces(at(tx,'UltmtCdtr','PstlAdr'),'AdrLine'),
  creditorCity:value(tx,'Cdtr','PstlAdr','TwnNm')||value(tx,'UltmtCdtr','PstlAdr','TwnNm'),
  creditorPlz:value(tx,'Cdtr','PstlAdr','PstCd')||value(tx,'UltmtCdtr','PstlAdr','PstCd'),
  creditorCountry:value(tx,'Cdtr','PstlAdr','Ctry')||value(tx,'UltmtCdtr','PstlAdr','Ctry'),
  intermediaryBic:value(tx,'IntrmyAgt1','FinInstnId','BICFI'),intermediaryAddress:pieces(at(tx,'IntrmyAgt1','FinInstnId','PstlAdr'),'AdrLine'),
  structuredReference:value(tx,'RmtInf','Strd','CdtrRefInf','Ref'),unstructuredRemittance:value(tx,'RmtInf','Ustrd'),
  regulatoryCountry:value(tx,'RgltryRptg','Authrty','Ctry'),regulatoryCode:value(details,'Cd'),regulatoryDetails:pieces(details,'Inf'),
  mandateId:value(tx,'DrctDbtTx','MndtRltdInf','MndtId'),mandateSignatureDate:value(tx,'DrctDbtTx','MndtRltdInf','DtOfSgntr'),
 };
 return {form:normalizeForm(form)};
}

// An IBAN is known by its check digits (ISO 13616, modulo 97); any other account number is taken as written, without a check (the
// bank owner: "Accept all account numbers ... no need any further check").
const mod97=text=>[...text].reduce((rest,character)=>{const digits=/[A-Z]/.test(character)?String(character.charCodeAt(0)-55):character;return Number(String(rest)+digits)%97;},0);
export const ibanValid=iban=>/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban)&&mod97(iban.slice(4)+iban.slice(0,4))===1;
// A message as other banks write it - the bank owner: "80% of the global bank dont have iban number only Account numbers" and "not all
// the banks having BIC": an account number that is no IBAN in the IBAN element is the bank's own account number (Othr), an IBAN written
// in groups is one IBAN, and an empty BIC is none.
const TAG='((?:[A-Za-z_][\\w.-]*:)?)';
export const tolerantXml=xml=>String(xml)
 .replace(new RegExp('<'+TAG+'IBAN>\\s*([^<]*?)\\s*</\\1IBAN>','g'),(whole,prefix,value)=>{const compact=value.replace(/\s+/g,'').toUpperCase();
  return ibanValid(compact)?'<'+prefix+'IBAN>'+compact+'</'+prefix+'IBAN>':'<'+prefix+'Othr><'+prefix+'Id>'+value+'</'+prefix+'Id></'+prefix+'Othr>';})
 .replace(new RegExp('<'+TAG+'BICFI\\s*/>|<'+TAG+'BICFI>\\s*</\\2BICFI>','g'),'');
// What a schema does not check: an amount above zero.
export function fieldProblems(input){
 const f=normalizeForm(input),problems=[];
 if(f.amount&&!(/^[0-9]{1,13}(\.[0-9]{1,5})?$/.test(f.amount)&&/[1-9]/.test(f.amount)))problems.push({field:'amount',message:'The amount is a number above zero with at most five decimals.'});
 return problems;
}
// The NOSTRO account a message settles through by default - by its currency, not by a BIC (the bank owner: "the nostro is selected
// by the currency not by the BIC and default we are using Tunisia"): of the active NOSTRO accounts in that currency the only one,
// or of several the one at the Tunisian bank (its BIC's country, TN); none otherwise.
export function defaultNostro(accounts,currency){
 const held=accounts.filter(account=>account.active&&account.currency===currency);
 const chosen=held.length===1?held:held.filter(account=>/^[A-Z]{4}TN/.test(String(account.bic||'').toUpperCase()));
 return chosen.length===1?chosen[0]:null;
}
