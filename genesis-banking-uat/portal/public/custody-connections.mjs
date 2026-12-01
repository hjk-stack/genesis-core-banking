import {portfolioValue} from './portfolio.mjs';
// The custody connections of a NOSTRO marked Custodial. The bank owner: "SSI connection and broker API or manually trading ticket
// creation. Euroclear & Clearstream gateway (member number or corporate action access) or Clearing gateway to a host clearing like
// Maroccoclear, DTC. Make all possible option selectionable and manually fillable so we can connect all possible options and a +
// for further gateways connections". One list for the window that types them and for the bank that keeps them.
export const CUSTODIAL='CUSTODIAL';
const BIC=/^[A-Z]{6}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/;
const field=(key,label,max,kind='text',options=[])=>({key,label,max,kind,options});
export const CUSTODY_TYPES=[
 {type:'SSI',label:'SSI connection',fields:[field('pset','Place of settlement (BIC)',11,'bic'),field('agentBic','Custodian or agent BIC',11,'bic'),
  field('safekeepingAccount','Safekeeping account',35),field('participantId','Participant ID',35),field('market','Market',60),field('notes','Notes',300)]},
 // The key is written only into the bank's Azure Key Vault (src/peer-vault.mjs), never into the bank's database, and never shown.
 {type:'BROKER_API',label:'Broker API',fields:[field('brokerName','Broker name',100),field('apiAddress','API address',300,'https'),
  field('accountId','Account ID',60),field('apiKey','API key',512,'secret')]},
 {type:'TRADE_TICKET',label:'Manual trade ticket',fields:[field('deskName','Desk name',100),
  field('deliveryWay','Delivery way',10,'choice',[['EMAIL','E-mail'],['SWIFT','SWIFT BIC'],['PORTAL','Portal']]),field('address','Address',300)]},
 {type:'ICSD',label:'Euroclear or Clearstream gateway',fields:[
  field('icsd','Gateway',30,'choice',[['EUROCLEAR_BANK','Euroclear Bank'],['CLEARSTREAM_LUXEMBOURG','Clearstream Luxembourg'],['CLEARSTREAM_FRANKFURT','Clearstream Frankfurt']]),
  field('memberNumber','Member number',35),
  field('access','Access',20,'choice',[['SETTLEMENT','Settlement'],['CORPORATE_ACTIONS','Corporate actions'],['BOTH','Settlement and corporate actions']])]},
 {type:'HOST_CLEARING',label:'Host clearing gateway',fields:[field('clearingHouse','Host clearing',100,'suggest',[['Maroclear'],['DTC']]),
  field('participantNumber','Participant number',35),field('settlementAgentBic','Settlement agent BIC',11,'bic')]},
 {type:'OTHER',label:'Other gateway',fields:[field('name','Name',100),field('address','Address or identifier',300),field('memberNumber','Member number',35),field('notes','Notes',300)]}
];
export const custodyType=type=>CUSTODY_TYPES.find(definition=>definition.type===type);
export const optionLabel=(definition,key,value)=>definition?.fields.find(f=>f.key===key)?.options.find(([v])=>v===value)?.[1]??value;

// A connection's details as the bank keeps them, or the field that is not right. Empty fields are left out; a key never is a detail.
export function custodyDetails(type,input){
 const definition=custodyType(type);if(!definition)return {problem:'type'};
 const details={};
 for(const f of definition.fields){
  if(f.kind==='secret')continue;
  const raw=input?.[f.key];
  if(raw===undefined||raw===null)continue;
  if(typeof raw!=='string')return {problem:f.key};
  let value=raw.trim();if(!value)continue;
  if([...value].length>f.max||/[\x00-\x1f\x7f]/.test(value))return {problem:f.key};
  if(f.kind==='bic'){value=value.replace(/\s+/g,'').toUpperCase();if(!BIC.test(value))return {problem:f.key};}
  if(f.kind==='https'&&!/^https:\/\/[^\s/?#]+\S*$/i.test(value))return {problem:f.key};
  if(f.kind==='choice'&&!f.options.some(([v])=>v===value))return {problem:f.key};
  details[f.key]=value;
 }
 // A manual trade ticket's address as its delivery way writes it.
 if(type==='TRADE_TICKET'&&details.address){
  if(details.deliveryWay==='EMAIL'&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.address))return {problem:'address'};
  if(details.deliveryWay==='SWIFT'){details.address=details.address.replace(/\s+/g,'').toUpperCase();if(!BIC.test(details.address))return {problem:'address'};}
  if(details.deliveryWay==='PORTAL'&&!/^https:\/\/[^\s/?#]+\S*$/i.test(details.address))return {problem:'address'};
 }
 return {details};
}

// The trade ticket (the bank owner: "both with ticket form" and "The trade ticket must be Bloomberg formatting with Qnt,
// denomination and total and SSi for delivery popup window and printable"). Its total is worked out as every holding's in the bank
// (portfolio.mjs): Qnt x denomination x price % for a price in % of the denomination, Qnt x price for a price per unit.
export const PRICE_BASES=[['PERCENT','% of denomination'],['UNIT','Per unit']];
export const ticketTotal=(quantity,denomination,price,basis,currency)=>portfolioValue(quantity,denomination,price,basis,currency);
export function validIsin(value){
 const isin=String(value??'').replace(/\s+/g,'').toUpperCase();
 if(!/^[A-Z]{2}[A-Z0-9]{9}[0-9]$/.test(isin))return null;
 const digits=[...isin].map(c=>/[A-Z]/.test(c)?String(c.charCodeAt(0)-55):c).join('');let sum=0;
 [...digits].reverse().forEach((v,i)=>{const n=Number(v)*(i%2?2:1);sum+=n>9?n-9:n;});
 return sum%10?null:isin;
}
export const ticketNumber=number=>'CT '+String(number??'').padStart(6,'0');
