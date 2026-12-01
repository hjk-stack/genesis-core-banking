import {createHash,randomUUID} from 'node:crypto';
import {SovereignCore,fault,text,money,decimal} from './core.mjs';
import {linkAbiqBankRoute} from './avispay-core-accounts.mjs';
import {normalizeIban} from './avispay-correspondent-mapping.mjs';
import {buildPacs008,readIso20022} from './iso20022.mjs';
import {assertNoCheckoutBankEntry} from './bank-entry-identity.mjs';
import {PeerVault} from './peer-vault.mjs';
import {custodyDetails,ticketTotal,validIsin} from '../public/custody-connections.mjs';
const line=(accountId,direction,amount)=>({accountId,direction,amount});
const digest=value=>createHash('sha256').update(value).digest('hex');
const terminal=s=>['ACCC','RJCT'].includes(s);
const optionalField=(value,field,max)=>value===undefined||value===null||value===''?null:text(value,field,max);
const abaRouting=(value,field='aba')=>{
 if(value===undefined||value===null||value==='')return null;
 if(typeof value!=='string'||!/^[0-9]{9}$/.test(value))fault('INVALID_FIELD',field);
 // ABA routing digits encode the Federal Reserve check sequence.
 const digits=[...value].map(Number),weight=[3,7,1,3,7,1,3,7,1];
 if(digits.reduce((sum,d,i)=>sum+d*weight[i],0)%10!==0)fault('INVALID_FIELD',field);
 return value;
};
// The intermediary is a routing record attached to the NOSTRO. Save both in
// the same database transaction so the register cannot contain a half-record.
const intermediaryField=(value,field,max)=>value===undefined||value===null||typeof value==='string'&&!value.trim()?null:text(value,field,max);
const intermediaryDetails=(data,prefix='')=>{
 const field=name=>prefix?prefix+name[0].toUpperCase()+name.slice(1):name;
 const bankName=intermediaryField(data.bankName,field('bankName'),100);
 const bankAddress=intermediaryField(data.bankAddress,field('bankAddress'),300);
 const accountName=intermediaryField(data.accountName,field('accountName'),140);
 const reference=intermediaryField(data.reference,field('reference'),140);
 const aba=abaRouting(intermediaryField(data.aba,field('aba'),9),field('aba'));
 const bic=intermediaryField(data.bic,field('bic'),11);
 const accountNumber=intermediaryField(data.accountNumber,field('accountNumber'),128);
 if(bic&&!/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic))fault('INVALID_FIELD',field('bic'));
 return {bankName,bankAddress,accountName,reference,aba,bic,accountNumber};
};
const hasIntermediaryDetails=data=>Object.values(data).some(value=>value!==null);
const intermediaryIdentifier=value=>{
 const id=intermediaryField(value,'intermediaryId',36);
 if(id&&!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))fault('INVALID_FIELD','intermediaryId');
 return id;
};
const incomingIntermediary=data=>{
 if(data===undefined||data===null)return null; // Omission leaves existing intermediary records unchanged.
 if(typeof data!=='object'||Array.isArray(data))fault('INVALID_FIELD','intermediaryBankName');
 const details=intermediaryDetails(data,'intermediary'),id=intermediaryIdentifier(data.intermediaryId);
 // Empty new details do not create a record. An explicit existing ID keeps its
 // binding even when the submitted details clear every optional field.
 return id||hasIntermediaryDetails(details)?{id,...details}:null;
};
async function saveIncomingIntermediary(db,cashAccountId,intermediary,actorId){
 if(!intermediary)return null;
 const values=[cashAccountId,intermediary.bankName,intermediary.bankAddress,intermediary.accountName,
  intermediary.aba,intermediary.reference,intermediary.bic,intermediary.accountNumber];
 if(intermediary.id){
  const row=(await db.query(`UPDATE avis_core_v2.nostro_intermediary_banks SET
   bank_name=$2,bank_address=$3,account_name=$4,aba=$5,reference=$6,bic_code=$7,account_number=$8,updated_at=now()
   WHERE cash_account_id=$1 AND intermediary_id=$9 RETURNING intermediary_id`,
   [...values,intermediary.id])).rows[0];
  if(!row)fault('INTERMEDIARY_NOT_FOUND','intermediaryId',404);
  return row.intermediary_id;
 }
 const id=randomUUID();
 await db.query(`INSERT INTO avis_core_v2.nostro_intermediary_banks
  (intermediary_id,cash_account_id,bank_name,bank_address,account_name,aba,reference,bic_code,account_number,created_by)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,...values,actorId]);
 return id;
}
const zeroMoney=v=>/^0(?:\.0+)?$/.test(v)?0n:money(v);
// A NOSTRO marked Custodial and its custody connections (public/custody-connections.mjs). The window sends the whole list of a
// NOSTRO's connections; without a list, the saved connections stay as they are.
const UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const custodyConnections=list=>{
 if(list===undefined||list===null)return null;
 if(!Array.isArray(list)||list.length>20)fault('CUSTODY_FIELD','custody');
 return list.map(item=>{
  if(!item||typeof item!=='object'||Array.isArray(item))fault('CUSTODY_FIELD','custody');
  const id=item.connectionId===undefined||item.connectionId===null||item.connectionId===''?null:String(item.connectionId).toLowerCase();
  if(id&&!UUID.test(id))fault('CUSTODY_FIELD','custody');
  const {details,problem}=custodyDetails(item.type,item.details);
  if(problem)fault('CUSTODY_FIELD','custody');
  const typed=item.type==='BROKER_API'?item.details?.apiKey:undefined,apiKey=typeof typed==='string'&&typed.trim()?typed.trim():null;
  if(typed!==undefined&&typed!==null&&typeof typed!=='string'||apiKey&&(apiKey.length>512||/[\x00-\x1f\x7f]/.test(apiKey)))fault('CUSTODY_FIELD','custody');
  // A new connection with nothing typed is no connection; a saved one keeps its place even with its fields cleared.
  return id||apiKey||Object.keys(details).length?{id,saved:Boolean(id),type:item.type,details,apiKey}:null;
 }).filter(Boolean);
};
// The new connection's name, from this request alone: a request sent again names the same connection and the same Key Vault secret.
const connectionName=(...parts)=>{const h=digest(JSON.stringify(parts));return h.slice(0,8)+'-'+h.slice(8,12)+'-4'+h.slice(13,16)+'-'+(8+parseInt(h[16],16)%4).toString(16)+h.slice(17,20)+'-'+h.slice(20,32);};
async function saveCustodyConnections(db,cashAccountId,custody,actorId){
 const held=(await db.query(`SELECT connection_id,connection_type FROM avis_core_v2.nostro_custody_connections
  WHERE cash_account_id=$1 AND is_active FOR UPDATE`,[cashAccountId])).rows;
 const kept=new Set();
 for(const [position,c] of custody.entries()){
  const reference=c.apiKey?'KEYVAULT:custody-'+c.id:null;
  if(c.saved){
   const row=held.find(h=>h.connection_id===c.id);
   if(!row||row.connection_type!==c.type)fault('CUSTODY_CONNECTION_NOT_FOUND','custody',404);
   await db.query(`UPDATE avis_core_v2.nostro_custody_connections SET details=$3::jsonb,api_key_reference=COALESCE($4,api_key_reference),
    position=$6,updated_by=$5,updated_at=now() WHERE connection_id=$1 AND cash_account_id=$2`,[c.id,cashAccountId,JSON.stringify(c.details),reference,actorId,position]);
  }else await db.query(`INSERT INTO avis_core_v2.nostro_custody_connections
   (connection_id,cash_account_id,connection_type,details,api_key_reference,created_by,position) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)`,
   [c.id,cashAccountId,c.type,JSON.stringify(c.details),reference,actorId,position]);
  kept.add(c.id);
 }
 // A connection taken out with its × stays on record, inactive: the tickets issued with it keep what they said.
 for(const row of held)if(!kept.has(row.connection_id))await db.query(`UPDATE avis_core_v2.nostro_custody_connections
  SET is_active=false,updated_by=$2,updated_at=now() WHERE connection_id=$1`,[row.connection_id,actorId]);
}
const ticketFigure=(value,field)=>{
 if(typeof value!=='string'||!/^[0-9]{1,18}(\.[0-9]{1,18})?$/.test(value)||/^0+(?:\.0+)?$/.test(value))fault('INVALID_FIELD',field);
 return value;
};
const ticketDate=(value,field)=>{
 const day=typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?new Date(value+'T00:00:00Z'):null;
 if(!day||Number.isNaN(day.getTime())||day.toISOString().slice(0,10)!==value)fault('INVALID_FIELD',field);
 return value;
};
const TICKET_COLUMNS=`t.ticket_id,t.ticket_number::text,t.cash_account_id,c.institution_name,t.side,t.isin,t.quantity::text,t.denomination::text,
 t.price_basis,t.price::text,t.total::text,t.currency_code,to_char(t.trade_date,'YYYY-MM-DD') AS trade_date,
 to_char(t.settlement_date,'YYYY-MM-DD') AS settlement_date,t.ssi,t.desk,t.created_at`;
export class PaymentServer extends SovereignCore {
 async registerCashAccount(actor,input,key){
  text(input.institutionName,'institutionName',100);text(input.accountNumber,'accountNumber',128);
  const bankName=text(input.bankName??input.institutionName,'bankName',100);
  const bankAddress=optionalField(input.bankAddress,'bankAddress',300),accountName=optionalField(input.accountName,'accountName',140);
  const aba=abaRouting(input.aba),bankReference=optionalField(input.reference,'reference',140);
  const intermediary=incomingIntermediary(input.intermediary);
  if(!['CENTRAL_BANK','CORRESPONDENT_BANK','CORE_BANK_OMNIBUS','CARD_SCHEME_SETTLEMENT'].includes(input.institutionType))fault('INVALID_FIELD','institutionType');
  if(!/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(input.bic))fault('INVALID_FIELD','bic');
  return this.operation(actor,'REGISTER_CASH_ACCOUNT',input,key,async db=>{
   if(!(await db.query('SELECT 1 FROM avis_core_v2.abiq_currencies WHERE currency_code=$1',[input.currency])).rows.length)fault('INVALID_FIELD','currency');
   const id=randomUUID(),accountId=await this.system(db,input.institutionType==='CENTRAL_BANK'?'CENTRAL_BANK_RESERVE':'CORRESPONDENT_NOSTRO',input.currency,id,'ASSET');
   await db.query(`INSERT INTO avis_core_v2.external_cash_accounts
    (cash_account_id,ledger_account_id,institution_type,institution_name,bic_code,iban_or_account_no,currency_code,is_active,bank_address,account_name,aba,bank_reference)
    VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,$11)`,[id,accountId,input.institutionType,bankName,input.bic,input.accountNumber,input.currency,bankAddress,accountName,aba,bankReference]);
   const intermediaryId=await saveIncomingIntermediary(db,id,intermediary,actor.id);
   return {id,accountId,intermediaryId};
  });
 }
 async updateCashAccountDetails(actor,input,key){
  const cashAccountId=text(input.cashAccountId,'cashAccountId',36),bankName=text(input.bankName,'bankName',100);
  const bankAddress=text(input.bankAddress,'bankAddress',300),accountName=text(input.accountName,'accountName',140);
  const aba=abaRouting(input.aba),reference=text(input.reference,'reference',140);
  const intermediary=incomingIntermediary(input.intermediary);
  const correctedCurrency=input.currency===undefined?null:text(input.currency,'currency',3).toUpperCase();
  const chosenAbiq=!input.abiqIban?null:text(input.abiqIban.replace(/\s+/g,''),'abiqIban',40).toUpperCase();
  if(correctedCurrency&&!/^[A-Z]{3}$/.test(correctedCurrency))fault('INVALID_FIELD','currency');
  if(chosenAbiq&&!/^TN[0-9]{2}AVIP[0-9]{18}$/.test(chosenAbiq))fault('INVALID_FIELD','abiqIban');
  const custodial=input.custodial===undefined?null:typeof input.custodial==='boolean'?input.custodial:fault('INVALID_FIELD','currency');
  const custody=custodyConnections(input.custody);
  // What the bank records of this change holds no typed connection field as it was typed - a broker's key among them.
  let recorded=Object.fromEntries(Object.entries(input).filter(([name])=>!/^custody-|^apiKey$/.test(name)));
  if(custody){
   custody.forEach((c,index)=>{if(!c.saved)c.id=connectionName(actor?.id,key,index,c.type,c.details);});
   // A broker's API key goes into Azure Key Vault first, under its connection's name, and nowhere else: what the bank records of
   // this change never holds it. A saved connection's key is written only when that connection is this NOSTRO's own broker API.
   const keyed=custody.filter(c=>c.apiKey);
   if(keyed.length){
    if(!actor?.admin||!actor.id)fault('FORBIDDEN',null,403);
    text(key,'idempotencyKey');
    const saved=keyed.filter(c=>c.saved).map(c=>c.id);
    if(saved.length){
     const own=(await this.pool.query(`SELECT connection_id::text FROM avis_core_v2.nostro_custody_connections WHERE connection_id::text=ANY($1::text[])
      AND cash_account_id::text=$2 AND connection_type='BROKER_API' AND is_active`,[saved,cashAccountId])).rows.map(row=>row.connection_id);
     if(saved.some(id=>!own.includes(id)))fault('CUSTODY_CONNECTION_NOT_FOUND','custody',404);
    }
    this.custodyVault??=new PeerVault();
    for(const c of keyed){
     try{await this.custodyVault.put('custody-'+c.id,{apiKey:c.apiKey});}
     catch(error){if(error.code==='PEER_VAULT')fault('CUSTODY_VAULT','custody',503);throw error;}
    }
   }
   recorded={...recorded,custody:custody.map(({apiKey,...c})=>({...c,apiKey:Boolean(apiKey)}))};
  }
  return this.operation(actor,'UPDATE_EXTERNAL_BANK_DIRECTORY',recorded,key,async db=>{
   const old=(await db.query(`SELECT c.*,a.available_balance,a.locked_balance,a.owner_type,a.account_category
    FROM avis_core_v2.external_cash_accounts c
    JOIN avis_core_v2.ledger_accounts a ON a.account_id=c.ledger_account_id
    WHERE c.cash_account_id=$1 AND c.is_active FOR UPDATE OF c,a`,[cashAccountId])).rows[0];
   if(!old)fault('NOSTRO_ACCOUNT_NOT_FOUND','cashAccountId',404);
   const nextCurrency=correctedCurrency||old.currency_code;
   if(!(await db.query('SELECT 1 FROM avis_core_v2.abiq_currencies WHERE currency_code=$1',[nextCurrency])).rows.length)fault('INVALID_FIELD','currency');
   let nextLedger=old.ledger_account_id;
   if(nextCurrency!==old.currency_code){
    // A denomination is not a foreign-exchange transaction. Reassign only an
    // untouched NOSTRO; never rewrite or redenominate booked money.
    const inUse=(await db.query(`SELECT
      EXISTS(SELECT 1 FROM avis_core_v2.ledger_entries WHERE account_id=$2)
      OR EXISTS(SELECT 1 FROM avis_core_v2.nostro_manual_mirrors WHERE cash_account_id=$1)
      OR EXISTS(SELECT 1 FROM avis_core_v2.clearing_statements WHERE cash_account_id=$1)
      OR EXISTS(SELECT 1 FROM avis_core_v2.bank_connector_profiles WHERE cash_account_id=$1)
      OR EXISTS(SELECT 1 FROM avis_core_v2.payment_gateway_bridges WHERE clearing_account_id=$1)
      OR EXISTS(SELECT 1 FROM avis_core_v2.interbank_ip_transfers WHERE cash_account_id=$1)
      OR EXISTS(SELECT 1 FROM avis_core_v2.checkout_ip_requests WHERE nostro_cash_account_id=$1 AND status='ACTIVE')
      OR EXISTS(SELECT 1 FROM avis_core_v2.checkout_ip_settlement_claims WHERE routing_snapshot->>'nostroCashAccountId'=$1::text) AS in_use`,
      [cashAccountId,old.ledger_account_id])).rows[0].in_use;
    if(Number(old.available_balance)!==0||Number(old.locked_balance)!==0||inUse)
     fault('NOSTRO_CURRENCY_HAS_ACTIVITY','currency',409);
    nextLedger=await this.system(db,old.owner_type,nextCurrency,cashAccountId,old.account_category);
   }
   let preferred=old.preferred_abiq_iban;
   if(chosenAbiq){
    const numbers=(await db.query(`SELECT g.identifier,g.currency_code,g.issued_by,b.ledger_account_id
      FROM avis_core_v2.abiq_generated_numbers g
      LEFT JOIN avis_core_v2.abiq_number_bindings b USING(identifier)
      WHERE g.identifier=$1 FOR UPDATE OF g`,[chosenAbiq])).rows[0];
    if(!numbers||numbers.currency_code!==nextCurrency||
      (numbers.ledger_account_id&&numbers.ledger_account_id!==nextLedger)||
      (!numbers.ledger_account_id&&numbers.issued_by!==actor.id))
     fault('ABIQ_INVALID_IDENTIFIER','abiqIban',409);
    if(!numbers.ledger_account_id)await db.query(
     'INSERT INTO avis_core_v2.abiq_number_bindings(identifier,currency_code,ledger_account_id) VALUES($1,$2,$3)',
     [chosenAbiq,nextCurrency,nextLedger]);
    preferred=chosenAbiq;
   }else if(nextCurrency!==old.currency_code)preferred=null;
   const updated=(await db.query(`UPDATE avis_core_v2.external_cash_accounts
     SET institution_name=$2,bank_address=$3,account_name=$4,aba=$5,bank_reference=$6,
      currency_code=$7,ledger_account_id=$8,preferred_abiq_iban=$9,custodial=COALESCE($10::boolean,custodial)
     WHERE cash_account_id=$1 AND is_active RETURNING cash_account_id,custodial`,
     [cashAccountId,bankName,bankAddress,accountName,aba,reference,nextCurrency,nextLedger,preferred,custodial])).rows[0];
   if(!updated)fault('NOSTRO_ACCOUNT_NOT_FOUND','cashAccountId',404);
   const intermediaryId=await saveIncomingIntermediary(db,cashAccountId,intermediary,actor.id);
   if(custody)await saveCustodyConnections(db,cashAccountId,custody,actor.id);
   if(nextCurrency!==old.currency_code||preferred!==old.preferred_abiq_iban)
    await db.query(`INSERT INTO avis_core_v2.nostro_account_corrections
      (cash_account_id,previous_ledger_account_id,current_ledger_account_id,previous_currency,current_currency,
       previous_bank_identifier,current_bank_identifier,previous_abiq_identifier,current_abiq_identifier,corrected_by)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [cashAccountId,old.ledger_account_id,nextLedger,old.currency_code,nextCurrency,
       old.iban_or_account_no,old.iban_or_account_no,old.preferred_abiq_iban,preferred,actor.id]);
   return {id:cashAccountId,cashAccountId,intermediaryId,currency:nextCurrency,abiqIban:preferred,custodial:updated.custodial};
  });
 }
 // A trade ticket of a Custodial NOSTRO, issued at its manual trade ticket desk with one of its SSIs for delivery. The bank works
 // out the total; the ticket keeps the SSI and the desk as they are now and is never changed afterwards.
 async createCustodyTicket(actor,input,key){
  const cashAccountId=text(input.cashAccountId,'cashAccountId',36);
  const connection=(value,field)=>{if(typeof value!=='string'||!UUID.test(value))fault('INVALID_FIELD',field);return value.toLowerCase();};
  const deskId=connection(input.deskConnectionId,'deskConnectionId'),ssiId=connection(input.ssiConnectionId,'ssiConnectionId');
  if(!['BUY','SELL'].includes(input.side))fault('INVALID_FIELD','side');
  const isin=validIsin(input.isin);if(!isin)fault('INVALID_FIELD','isin');
  const quantity=ticketFigure(input.quantity,'quantity'),denomination=ticketFigure(input.denomination,'denomination'),price=ticketFigure(input.price,'price');
  if(!['PERCENT','UNIT'].includes(input.priceBasis))fault('INVALID_FIELD','priceBasis');
  const tradeDate=ticketDate(input.tradeDate,'tradeDate'),settlementDate=ticketDate(input.settlementDate,'settlementDate');
  if(settlementDate<tradeDate)fault('INVALID_FIELD','settlementDate');
  return this.operation(actor,'CREATE_CUSTODY_TRADE_TICKET',input,key,async db=>{
   const cash=(await db.query(`SELECT cash_account_id,currency_code,custodial FROM avis_core_v2.external_cash_accounts
    WHERE cash_account_id::text=$1 AND is_active FOR SHARE`,[cashAccountId])).rows[0];
   if(!cash)fault('NOSTRO_ACCOUNT_NOT_FOUND','cashAccountId',404);
   if(!cash.custodial)fault('CUSTODY_NOT_CUSTODIAL','cashAccountId',409);
   const own=async(id,type,field)=>(await db.query(`SELECT details FROM avis_core_v2.nostro_custody_connections
    WHERE connection_id::text=$1 AND cash_account_id=$2 AND connection_type=$3 AND is_active FOR SHARE`,[id,cash.cash_account_id,type])).rows[0]
    ||fault('CUSTODY_CONNECTION_NOT_FOUND',field,404);
   const desk=await own(deskId,'TRADE_TICKET','deskConnectionId'),ssi=await own(ssiId,'SSI','ssiConnectionId');
   const total=ticketTotal(quantity,denomination,price,input.priceBasis,cash.currency_code);
   if(!/^[0-9]{1,18}\.[0-9]+$/.test(total)||/^0+\.0+$/.test(total))fault('CUSTODY_TICKET_TOTAL','price');
   const row=(await db.query(`INSERT INTO avis_core_v2.custody_trade_tickets
    (cash_account_id,desk_connection_id,ssi_connection_id,side,isin,quantity,denomination,price_basis,price,total,currency_code,
     trade_date,settlement_date,ssi,desk,actor_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16)
    RETURNING ticket_id`,[cash.cash_account_id,deskId,ssiId,input.side,isin,quantity,denomination,input.priceBasis,price,total,cash.currency_code,
     tradeDate,settlementDate,JSON.stringify(ssi.details),JSON.stringify(desk.details),actor.id])).rows[0];
   const ticket=(await db.query(`SELECT ${TICKET_COLUMNS} FROM avis_core_v2.custody_trade_tickets t
    JOIN avis_core_v2.external_cash_accounts c USING(cash_account_id) WHERE t.ticket_id=$1`,[row.ticket_id])).rows[0];
   return {id:row.ticket_id,ticket};
  });
 }
 async registerIntermediaryBank(actor,input,key){
  const cashAccountId=text(input.cashAccountId,'cashAccountId',36);
  const details=intermediaryDetails(input);
  return this.operation(actor,'REGISTER_INTERMEDIARY_BANK',input,key,async db=>{
   const cash=(await db.query('SELECT cash_account_id FROM avis_core_v2.external_cash_accounts WHERE cash_account_id=$1 AND is_active FOR SHARE',[cashAccountId])).rows[0];
   if(!cash)fault('NOSTRO_ACCOUNT_NOT_FOUND','cashAccountId',404);
   const id=await saveIncomingIntermediary(db,cashAccountId,hasIntermediaryDetails(details)?details:null,actor.id);
   return {id,cashAccountId};
  });
 }
 async updateIntermediaryBank(actor,input,key){
  const intermediaryId=intermediaryIdentifier(input.intermediaryId);
  if(!intermediaryId)fault('INVALID_FIELD','intermediaryId');
  const {bankName,bankAddress,accountName,reference,aba,bic,accountNumber}=intermediaryDetails(input);
  return this.operation(actor,'UPDATE_INTERMEDIARY_BANK',input,key,async db=>{
   const row=(await db.query(`UPDATE avis_core_v2.nostro_intermediary_banks i
    SET bank_name=$2,bank_address=$3,account_name=$4,aba=$5,reference=$6,bic_code=$7,account_number=$8,updated_at=now()
    FROM avis_core_v2.external_cash_accounts c
    WHERE i.intermediary_id=$1 AND i.cash_account_id=c.cash_account_id AND c.is_active
    RETURNING i.intermediary_id,i.cash_account_id`,
    [intermediaryId,bankName,bankAddress,accountName,aba,reference,bic,accountNumber])).rows[0];
   if(!row)fault('INTERMEDIARY_NOT_FOUND','intermediaryId',404);
   return {id:row.intermediary_id,cashAccountId:row.cash_account_id};
  });
 }
 async registerBankConnector(actor,input,key){
  if(!/^[A-Z0-9_]{1,35}$/.test(input.profileId))fault('INVALID_FIELD','profileId');
  for(const name of ['localBic','peerBic'])if(!/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(input[name]))fault('INVALID_FIELD',name);
  if(!['IP_TO_IP','SWIFT_ISO20022','BANK_API'].includes(input.protocol))fault('INVALID_FIELD','protocol');
  const url=new URL(text(input.endpoint,'endpoint',500));
  if(!['https:','tls:'].includes(url.protocol)||url.username||url.password||url.hash)fault('INVALID_FIELD','endpoint');
  if(!/^AVIS_CONNECTOR_[A-Z0-9_]+$/.test(input.credentialReference))fault('INVALID_FIELD','credentialReference');
  return this.operation(actor,'REGISTER_BANK_CONNECTOR',input,key,async db=>{
   const cash=(await db.query('SELECT * FROM avis_core_v2.external_cash_accounts WHERE cash_account_id=$1 AND is_active FOR SHARE',[input.cashAccountId])).rows[0];
   if(!cash)fault('ACCOUNT_NOT_FOUND','cashAccountId');
   await db.query(`INSERT INTO avis_core_v2.platform_connectors(connector_code,display_name,is_enabled,endpoint_url,credential_reference) VALUES($1,$2,true,$3,$4)`,[input.profileId,text(input.name,'name',100),url.href,input.credentialReference]);
   await db.query(`INSERT INTO avis_core_v2.bank_connector_profiles(profile_id,cash_account_id,protocol,local_bic,peer_bic,operations) VALUES($1,$2,$3,$4,$5,$6)`,[input.profileId,cash.cash_account_id,input.protocol,input.localBic,input.peerBic,JSON.stringify(input.operations||{})]);
   return {id:input.profileId};
  });
 }
 async linkBankAccount(actor,input,key){
  return this.operation(actor,'LINK_ABIQ_BANK_ACCOUNT',input,key,async db=>{
   const route=await this.route(db,input.abiqIban,input.currency,'abiqIban');
   const linked=await linkAbiqBankRoute(db,{userId:route.user_id,participantCode:route.participant_code,abiqIban:input.abiqIban,bankRoute:input.bankRoute});
   return {id:linked.bridge_id,...linked};
  });
 }
 async profile(db,id){
  const p=(await db.query(`SELECT p.*,c.endpoint_url,c.credential_reference,c.config_metadata,a.ledger_account_id,a.currency_code,a.iban_or_account_no FROM avis_core_v2.bank_connector_profiles p JOIN avis_core_v2.platform_connectors c ON c.connector_code=p.profile_id JOIN avis_core_v2.external_cash_accounts a USING(cash_account_id) WHERE profile_id=$1 AND c.is_enabled AND a.is_active`,[id])).rows[0];
  if(!p)fault('CONNECTOR_NOT_FOUND','profileId');return p;
 }
 async initiatePayment(actor,input,key){
  return this.operation(actor,'CREATE_BANK_PAYMENT',input,key,(db,k)=>this.reserveBankPayment(db,actor,k,input));
 }
 async reserveBankPayment(db,actor,k,input,prepared=null){
  const amount=decimal(money(input.amount,6),6),creditorIban=prepared?input.creditorIban:normalizeIban(input.creditorIban);
   const p=await this.profile(db,input.profileId),payer=await this.route(db,input.from,input.currency,'from');
   if(p.currency_code!==input.currency)fault('CURRENCY_MISMATCH','currency');
   const account=(await db.query(`SELECT r.account_number,u.full_name FROM avis_core_v2.abiq_bank_routes r JOIN avis_core_v2.abiq_routing_bridge b USING(bridge_id) JOIN avis_core_v2.sovereign_users u USING(user_id) WHERE r.bridge_id=$1 AND r.connector_code=$2 AND r.account_type='IBAN'`,[payer.bridge_id,p.profile_id])).rows[0];
   if(!account)fault('BANK_ROUTE_REQUIRED','from');
   const id=prepared?.id||randomUUID(),uetr=prepared?.uetr||randomUUID(),xml=prepared?.xml||await buildPacs008({messageId:id.replaceAll('-',''),uetr,endToEndId:input.reference,amount,currency:input.currency,senderBic:p.local_bic,receiverBic:p.peer_bic,debtorName:account.full_name,debtorIban:account.account_number,creditorName:input.creditorName,creditorIban,reference:input.reference});
   if(prepared){
    const reviewed=await readIso20022(xml);
    if(reviewed.debtorIban!==account.account_number||reviewed.creditorIban!==creditorIban||reviewed.amount!==amount||reviewed.currency!==input.currency||reviewed.senderBic!==p.local_bic||reviewed.receiverBic!==p.peer_bic||reviewed.uetr!==uetr)fault('PAYMENT_REVIEW_CHANGED','review');
   }
   // Lock both balances in the same order used by post_journal. Reserve external cash as well as customer funds.
   await db.query('SELECT account_id FROM avis_core_v2.ledger_accounts WHERE account_id=ANY($1::uuid[]) ORDER BY account_id FOR UPDATE',[[p.ledger_account_id,payer.ledger_account_id]]);
   const reserved=await db.query(`UPDATE avis_core_v2.ledger_accounts SET locked_balance=locked_balance+$2::numeric WHERE account_id=$1 AND available_balance-locked_balance >=$2::numeric RETURNING account_id`,[p.ledger_account_id,amount]);
   if(!reserved.rows.length)fault('INSUFFICIENT_CLEARING_FUNDS','cashAccountId');
   const suspense=await this.system(db,'SUSPENSE_OUTBOUND',input.currency,id);
   const journalId=await this.post(db,actor,k,'BANK_PAYMENT_RESERVED',input.reference,[line(payer.ledger_account_id,'DEBIT',amount),line(suspense,'CREDIT',amount)]);
   await db.query(`INSERT INTO avis_core_v2.interbank_ip_transfers(transfer_id,uetr,direction,cash_account_id,user_id,journal_id,debtor_iban,creditor_iban,currency_code,amount,raw_iso_payload,profile_id,source_account_id,cash_reserved) VALUES($1,$2,'OUTBOUND',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,true)`,[id,uetr,p.cash_account_id,payer.user_id,journalId,account.account_number,creditorIban,input.currency,amount,JSON.stringify({xml,creditorName:input.creditorName,reference:input.reference}),p.profile_id,payer.ledger_account_id]);
   await db.query('INSERT INTO avis_core_v2.payment_outbox(transfer_id,content,content_type) VALUES($1,$2,$3)',[id,xml,'application/xml']);
   return {id,uetr,journalId,status:'PDNG'};
 }
 // Called only after transport authentication; browser operators cannot synthesize peer events.
 async receive(profileId,xml){
  const message=await readIso20022(xml),payloadHash=digest(xml),actor={id:'connector:'+profileId,admin:true};
  return this.operation(actor,'BANK_MESSAGE',{payloadHash},message.messageId,async(db,k)=>{
   const p=await this.profile(db,profileId);
   if(message.senderBic!==p.peer_bic||message.receiverBic!==p.local_bic)fault('MESSAGE_PARTNER_MISMATCH','message');
   let transfer=(await db.query('SELECT * FROM avis_core_v2.interbank_ip_transfers WHERE uetr=$1 FOR UPDATE',[message.uetr])).rows[0];
   if(message.type==='pacs.008.001.08'){
    if(transfer)fault('DUPLICATE_UETR','uetr',409);
    if(message.currency!==p.currency_code)fault('CURRENCY_MISMATCH','currency');
    const recipient=await this.route(db,message.creditorIban,message.currency,'creditorIban');
    const binding=(await db.query('SELECT connector_code FROM avis_core_v2.abiq_bank_routes WHERE bridge_id=$1',[recipient.bridge_id])).rows[0];
    if(binding?.connector_code!==profileId)fault('MESSAGE_PARTNER_MISMATCH','creditorIban');
    transfer=(await db.query(`INSERT INTO avis_core_v2.interbank_ip_transfers(uetr,direction,cash_account_id,user_id,debtor_iban,creditor_iban,currency_code,amount,raw_iso_payload,profile_id,source_account_id,iso_status) VALUES($1,'INBOUND',$2,$3,$4,$5,$6,$7,$8,$9,$10,'ACTC') RETURNING *`,[message.uetr,p.cash_account_id,recipient.user_id,message.debtorIban,message.creditorIban,message.currency,message.amount,JSON.stringify({xml}),profileId,recipient.ledger_account_id])).rows[0];
   }else{
    if(!transfer||transfer.profile_id!==profileId)fault('TRANSFER_NOT_FOUND','uetr',404);
    await this.applyStatus(db,actor,k,p,transfer,message.status,message.bankReference);
   }
   await db.query('INSERT INTO avis_core_v2.payment_events(profile_id,message_id,transfer_id,event_type,payload_hash) VALUES($1,$2,$3,$4,$5)',[profileId,message.messageId,transfer.transfer_id,message.type==='pacs.008.001.08'?'RECEIVED':message.status,payloadHash]);
   return {id:transfer.transfer_id,status:message.status||'ACTC'};
  });
 }
 async applyStatus(db,actor,k,p,t,status,bankReference){
  if(terminal(t.iso_status)){if(status===t.iso_status)return;fault('TRANSFER_ALREADY_CLOSED','uetr',409);}
  if(!terminal(status)){
   const next=t.iso_status==='ACSP'?'ACSP':status;
   await db.query('UPDATE avis_core_v2.interbank_ip_transfers SET iso_status=$2 WHERE transfer_id=$1',[t.transfer_id,next]);return;
  }
  if(status==='ACCC')await assertNoCheckoutBankEntry(db,p.cash_account_id,bankReference);
  let journalId=null;
  if(t.direction==='OUTBOUND'){
   if(!t.cash_reserved)fault('CASH_RESERVATION_REQUIRED','transferId');
   const hold=await this.system(db,'SUSPENSE_OUTBOUND',t.currency_code,t.transfer_id);
   await db.query('SELECT account_id FROM avis_core_v2.ledger_accounts WHERE account_id=ANY($1::uuid[]) ORDER BY account_id FOR UPDATE',[[p.ledger_account_id,t.source_account_id,hold]]);
   await db.query('UPDATE avis_core_v2.ledger_accounts SET locked_balance=locked_balance-$2::numeric WHERE account_id=$1',[p.ledger_account_id,t.amount]);
   journalId=await this.post(db,actor,k,status==='ACCC'?'BANK_PAYMENT_SETTLED':'BANK_PAYMENT_REJECTED',bankReference,[line(hold,'DEBIT',t.amount),line(status==='ACCC'?p.ledger_account_id:t.source_account_id,'CREDIT',t.amount)],status==='RJCT'?t.journal_id:null);
  }else if(status==='ACCC'){
   const suspense=await this.system(db,'SUSPENSE_INBOUND',t.currency_code,t.transfer_id),common=await this.system(db,'COMMON_POOL',t.currency_code);
   journalId=await this.post(db,actor,k,'BANK_INCOMING_ALLOCATED',bankReference,[line(p.ledger_account_id,'DEBIT',t.amount),line(suspense,'CREDIT',t.amount),line(suspense,'DEBIT',t.amount),line(common,'CREDIT',t.amount),line(common,'DEBIT',t.amount),line(t.source_account_id,'CREDIT',t.amount)]);
  }
  await db.query('UPDATE avis_core_v2.interbank_ip_transfers SET iso_status=$2,settlement_journal_id=$3,bank_reference=$4,cash_reserved=false WHERE transfer_id=$1',[t.transfer_id,status,journalId,bankReference]);
  if(t.direction==='OUTBOUND')await db.query("UPDATE avis_core_v2.payment_outbox SET status='ACKNOWLEDGED',lease_until=NULL,last_error_code=NULL,updated_at=now() WHERE transfer_id=$1",[t.transfer_id]);
 }
 async reconcileStatement(actor,input,key){
  text(input.reference,'reference');const opening=zeroMoney(input.openingBalance),closing=zeroMoney(input.closingBalance);
  if(!Array.isArray(input.entries)||!input.entries.length||input.entries.length>500)fault('INVALID_FIELD','entries');
  let expected=opening;
  for(const e of input.entries){text(e.bankReference,'bankReference');if(!['DEBIT','CREDIT'].includes(e.direction))fault('INVALID_FIELD','direction');expected+=(e.direction==='CREDIT'?1n:-1n)*money(e.amount);}
  if(expected!==closing)fault('STATEMENT_TOTAL_MISMATCH','closingBalance');
  return this.operation(actor,'RECONCILE_BANK_STATEMENT',input,key,async(db,k)=>{
   const p=await this.profile(db,input.profileId);if(p.currency_code!==input.currency)fault('CURRENCY_MISMATCH','currency');
   const id=randomUUID();await db.query(`INSERT INTO avis_core_v2.clearing_statements(statement_id,cash_account_id,provider_reference,currency_code,opening_balance,closing_balance,payload_hash) VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,p.cash_account_id,input.reference,input.currency,input.openingBalance,input.closingBalance,digest(JSON.stringify(input))]);
   let matched=0;
   for(const e of input.entries){
    const t=e.uetr?(await db.query('SELECT * FROM avis_core_v2.interbank_ip_transfers WHERE uetr=$1 FOR UPDATE',[e.uetr])).rows[0]:null;
    if(e.uetr&&(!t||t.cash_account_id!==p.cash_account_id||t.profile_id!==p.profile_id||t.currency_code!==input.currency||money(t.amount)!==money(e.amount)||(t.direction==='INBOUND'?'CREDIT':'DEBIT')!==e.direction))fault('STATEMENT_MATCH_FAILED','entries');
    if(t){await this.applyStatus(db,actor,k+':'+matched,p,t,'ACCC',e.bankReference);matched++;}
    await db.query('INSERT INTO avis_core_v2.clearing_statement_entries(statement_id,bank_reference,direction,amount,transfer_id) VALUES($1,$2,$3,$4,$5)',[id,e.bankReference,e.direction,e.amount,t?.transfer_id||null]);
   }
   return {id,matched,unmatched:input.entries.length-matched};
  });
 }

 async mirrorNostroMovement(actor,input,key){
  const cashAccountId=text(input.cashAccountId,'cashAccountId',36);
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(cashAccountId))fault('NOSTRO_ACCOUNT_NOT_FOUND','cashAccountId');
  const reference=text(input.externalReference,'externalReference',128);
  const direction=input.direction,rail=input.rail;
  if(!['CREDIT','DEBIT'].includes(direction))fault('INVALID_FIELD','direction');
  if(!['BANK_TRANSFER','CARD','IP_TO_IP','ISO20022','BANK_API','OTHER'].includes(rail))fault('INVALID_FIELD','rail');
  const amount=decimal(money(input.amount));
  const memo=input.memo?text(input.memo,'memo',250):null;
  return this.operation(actor,'MIRROR_NOSTRO_MOVEMENT',input,key,async(db,k)=>{
   await assertNoCheckoutBankEntry(db,cashAccountId,reference,'externalReference');
   const cash=(await db.query(`SELECT c.*,a.available_balance::text,a.locked_balance::text
    FROM avis_core_v2.external_cash_accounts c JOIN avis_core_v2.ledger_accounts a ON a.account_id=c.ledger_account_id
    WHERE c.cash_account_id=$1 AND c.is_active FOR UPDATE OF c,a`,[cashAccountId])).rows[0];
   if(!cash)fault('NOSTRO_ACCOUNT_NOT_FOUND','cashAccountId',404);
   if(cash.currency_code!==input.currency)fault('CURRENCY_MISMATCH','currency');
   // Existing reconciled/settled provider transactions already affect this asset ledger.
   const settled=(await db.query(`SELECT 1 FROM avis_core_v2.interbank_ip_transfers
    WHERE cash_account_id=$1 AND bank_reference=$2 AND iso_status='ACCC'
    UNION ALL SELECT 1 FROM avis_core_v2.clearing_statement_entries e
    JOIN avis_core_v2.clearing_statements s USING(statement_id)
    WHERE s.cash_account_id=$1 AND e.bank_reference=$2 LIMIT 1`,[cashAccountId,reference])).rows;
   if(settled.length)fault('NOSTRO_ALREADY_SETTLED','externalReference',409);
   const rawUnits=value=>{const s=String(value),neg=s.startsWith('-'),[whole,fraction='']=(neg?s.slice(1):s).split('.');const n=BigInt(whole)*10n**18n+BigInt(fraction.padEnd(18,'0'));return neg?-n:n;};
   if(direction==='DEBIT'&&money(amount)>rawUnits(cash.available_balance)-rawUnits(cash.locked_balance))
    fault('INSUFFICIENT_CLEARING_FUNDS','amount');
   // A dedicated offset per Nostro is never a customer funding balance.
   const offset=await this.system(db,'COMMON_POOL',cash.currency_code,'NOSTRO_MIRROR:'+cashAccountId,'LIABILITY');
   const journalId=await this.post(db,actor,k,'NOSTRO_MANUAL_MIRROR',reference,[
    line(cash.ledger_account_id,direction==='CREDIT'?'DEBIT':'CREDIT',amount),
    line(offset,direction==='CREDIT'?'CREDIT':'DEBIT',amount)
   ]);
   const mirrorId=randomUUID();
   await db.query(`INSERT INTO avis_core_v2.nostro_manual_mirrors
    (mirror_id,cash_account_id,journal_id,external_reference,direction,rail,amount,currency_code,memo,actor_id)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [mirrorId,cashAccountId,journalId,reference,direction,rail,amount,cash.currency_code,memo,actor.id]);
   return {id:mirrorId,journalId,cashAccountId,externalReference:reference,direction,amount,currency:cash.currency_code};
  });
 }
 async linkNostroGateway(actor,input,key){
  const gatewayCode=text(input.gatewayCode,'gatewayCode',32),cashAccountId=text(input.cashAccountId,'cashAccountId',36);
  return this.operation(actor,'LINK_NOSTRO_CARD_GATEWAY',input,key,async db=>{
   const cash=(await db.query('SELECT cash_account_id,is_active FROM avis_core_v2.external_cash_accounts WHERE cash_account_id=$1 FOR SHARE',[cashAccountId])).rows[0];
   if(!cash?.is_active)fault('NOSTRO_ACCOUNT_NOT_FOUND','cashAccountId',404);
   const gateway=(await db.query('SELECT gateway_code,clearing_account_id FROM avis_core_v2.payment_gateway_bridges WHERE gateway_code=$1 FOR UPDATE',[gatewayCode])).rows[0];
   if(!gateway)fault('NOSTRO_GATEWAY_NOT_FOUND','gatewayCode',404);
   if(gateway.clearing_account_id&&gateway.clearing_account_id!==cashAccountId)fault('NOSTRO_GATEWAY_ALREADY_LINKED','gatewayCode',409);
   await db.query('UPDATE avis_core_v2.payment_gateway_bridges SET clearing_account_id=$2 WHERE gateway_code=$1',[gatewayCode,cashAccountId]);
   return {id:gatewayCode,gatewayCode,cashAccountId};
  });
 }
 async list(actor,view){
  if(!actor?.admin)fault('FORBIDDEN',null,403);
  const queries={
   nostroclearing:`SELECT c.cash_account_id,c.ledger_account_id,c.institution_type,c.institution_name,c.bic_code,c.iban_or_account_no,
    c.bank_address,c.account_name,c.aba,c.bank_reference,c.preferred_abiq_iban,
    COALESCE(c.preferred_abiq_iban,
      (SELECT b.identifier FROM avis_core_v2.abiq_number_bindings b
       WHERE b.ledger_account_id=c.ledger_account_id AND b.primary_for_ledger LIMIT 1),
      (SELECT i.abiq_iban FROM avis_core_v2.abiq_account_identifiers i
       WHERE i.ledger_account_id=c.ledger_account_id LIMIT 1)) AS abiq_iban,
    c.currency_code,c.is_active,c.custodial,
    COALESCE((SELECT json_agg(json_build_object('connectionId',k.connection_id,'type',k.connection_type,'details',k.details,
      'apiKey',k.api_key_reference IS NOT NULL) ORDER BY k.position,k.created_at,k.connection_id)
     FROM avis_core_v2.nostro_custody_connections k WHERE k.cash_account_id=c.cash_account_id AND k.is_active),'[]'::json) AS custody_connections,
    COALESCE((SELECT json_agg(json_build_object(
      'intermediaryId',i.intermediary_id,'bankName',i.bank_name,'bankAddress',i.bank_address,
      'accountName',i.account_name,'aba',i.aba,'reference',i.reference,
      'bic',i.bic_code,'accountNumber',i.account_number) ORDER BY i.created_at,i.intermediary_id)
     FROM avis_core_v2.nostro_intermediary_banks i
     WHERE i.cash_account_id=c.cash_account_id),'[]'::json) AS intermediaries,
    COALESCE((SELECT string_agg(p.profile_id||' ('||p.protocol||')',', ' ORDER BY p.profile_id)
     FROM avis_core_v2.bank_connector_profiles p WHERE p.cash_account_id=c.cash_account_id),'') AS bank_connectors,
    COALESCE((SELECT string_agg(g.display_name,', ' ORDER BY g.gateway_code)
     FROM avis_core_v2.payment_gateway_bridges g WHERE g.clearing_account_id=c.cash_account_id),'') AS card_gateways
    FROM avis_core_v2.external_cash_accounts c
    ORDER BY c.institution_name,c.currency_code,c.cash_account_id`,
   nostrointermediaries:`SELECT i.intermediary_id,i.cash_account_id,i.bank_name,i.bank_address,i.account_name,i.aba,
    i.reference,i.bic_code,i.account_number,i.created_at,i.updated_at,c.institution_name AS parent_bank_name,
    c.currency_code AS parent_currency,c.iban_or_account_no AS parent_account
    FROM avis_core_v2.nostro_intermediary_banks i JOIN avis_core_v2.external_cash_accounts c
    ON c.cash_account_id=i.cash_account_id ORDER BY c.institution_name,i.bank_name LIMIT 300`,
   nostromovements:`SELECT e.entry_id,e.created_at,c.cash_account_id,c.institution_name,c.currency_code,
    e.direction,e.amount::text,e.running_balance::text,j.event_type,
    COALESCE(m.external_reference,j.reference_id) AS external_reference,m.rail,m.memo,
    CASE WHEN m.mirror_id IS NOT NULL THEN 'MANUAL' ELSE 'SETTLEMENT' END AS source
    FROM avis_core_v2.ledger_entries e JOIN avis_core_v2.external_cash_accounts c ON c.ledger_account_id=e.account_id
    JOIN avis_core_v2.ledger_journals j USING(journal_id)
    LEFT JOIN avis_core_v2.nostro_manual_mirrors m ON m.journal_id=e.journal_id
    ORDER BY e.entry_id DESC LIMIT 300`,
   custodytickets:`SELECT ${TICKET_COLUMNS} FROM avis_core_v2.custody_trade_tickets t
    JOIN avis_core_v2.external_cash_accounts c USING(cash_account_id) ORDER BY t.created_at DESC,t.ticket_number DESC LIMIT 300`,
   nostrogateways:`SELECT gateway_code,display_name,gateway_category,is_active,clearing_account_id
    FROM avis_core_v2.payment_gateway_bridges ORDER BY gateway_code`,
   bankprofiles:`SELECT p.profile_id,c.display_name,p.protocol,p.local_bic,p.peer_bic,p.cash_account_id,a.currency_code,c.endpoint_url FROM avis_core_v2.bank_connector_profiles p JOIN avis_core_v2.platform_connectors c ON c.connector_code=p.profile_id JOIN avis_core_v2.external_cash_accounts a USING(cash_account_id) ORDER BY profile_id`,
   bankroutes:`SELECT b.abiq_iban,r.account_number,r.bank_bic,r.currency_code,r.connector_code FROM avis_core_v2.abiq_bank_routes r JOIN avis_core_v2.abiq_routing_bridge b USING(bridge_id) ORDER BY b.user_id LIMIT 300`,
   bankpayments:`SELECT t.transfer_id,t.uetr,t.direction,t.profile_id,t.debtor_iban,t.creditor_iban,t.raw_iso_payload->>'creditorName' AS creditor_name,COALESCE(t.raw_iso_payload->>'reference',j.reference_id) AS payment_reference,t.amount::text,t.currency_code,t.iso_status AS status,t.bank_reference,t.created_at,o.status AS delivery FROM avis_core_v2.interbank_ip_transfers t LEFT JOIN avis_core_v2.payment_outbox o USING(transfer_id) LEFT JOIN avis_core_v2.ledger_journals j ON j.journal_id=t.journal_id ORDER BY t.created_at DESC LIMIT 300`,
   clearing:`SELECT s.provider_reference,s.currency_code,s.opening_balance::text,s.closing_balance::text,s.imported_at,count(e.*)::int AS entries,count(e.transfer_id)::int AS matched FROM avis_core_v2.clearing_statements s JOIN avis_core_v2.clearing_statement_entries e USING(statement_id) GROUP BY s.statement_id ORDER BY s.imported_at DESC LIMIT 300`
  };return queries[view]?(await this.pool.query(queries[view])).rows:super.list(actor,view);
 }
}
