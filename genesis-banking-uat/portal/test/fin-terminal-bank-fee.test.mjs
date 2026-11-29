import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {AccountManagement} from '../src/account-management.mjs';
import {cryptoLedgerAccount} from '../src/crypto/rolling-ledger.mjs';
import {suspenseAccount} from '../src/crypto-suspense.mjs';
import {FinTerminal} from '../src/fin-terminal.mjs';
import {newUetr} from '../public/fin-message.mjs';
import {createBankServer} from '../server.mjs';
import {finTerminalOwner} from './helpers/fin-example.mjs';
import {exampleForm} from './helpers/fin-example.mjs';

// Step 2 of the peer register's checklist, page 1's FIAT Converter and Bank fee. The bank owner: "missing the button with clear
// statement for "FIAT Converter" activation and then the wallet selector is active and calls the wallets they are in the crypto
// section wallet scroller operative", "install a second row below the selected accounts the live change rate", and "bank fees is
// taken from the amount and if converted after it is converted and booked into the treasury wallets or account". Then, on the Bank
// Fee: "Her must be set the % fee" ("Fees we nominate manually in %"); on the converter: "just booking into suspense. The conversion
// is another step and will be done probably manually"; and ""+Wallet" add AG and AGi with a price of 1 ChF of each (cash settlet at
// NOSTRO)".
const admin={id:'fin-fee-admin',username:'fin-fee',admin:true},guest={id:'guest',admin:false};
const BTC_EUR='54900';
let pool,db,fin,suspense,account,nostro,nostroLedger,eurc,btc,unaddressed,usdt,ag,agi,named,clientWallet;
let priced=true;
const pricing={spot:async(descriptor,fiat)=>{
 if(!priced||descriptor?.network!=='BITCOIN'||fiat!=='EUR')throw Object.assign(new Error('quote service'),{code:'METAMASK_PRICE'});
 return {rate:BTC_EUR+'.000000000000000000',observedAt:Date.now(),source:'MetaMask'};
}};
const refused=(code,field)=>error=>error.code===code&&(field===undefined||error.field===field);
const incoming=(overrides={})=>({...exampleForm(),uetr:newUetr(),senderBic:'EXMPDEFFXXX',receiverBic:account.bic,settlement:'INGA',
 settlementAccount:'NOSTRO-EXAMPLE-1',creditorName:account.institution,creditorIban:account.iban,creditorAgentBic:account.bic,amount:'1000.00',...overrides});
const selection=(tokenWalletId=null)=>({bookingAccountId:suspense.id,nostroAccountId:nostro.id,tokenWalletId});
// The booking of a registered draft: each entry with its account's kind, in ten-thousandths (coins have four decimals).
const entries=async draftId=>(await pool.query(`SELECT e.direction,(e.amount*10000)::bigint::text AS units,a.owner_type,a.sub_account_code,a.account_category,a.currency_code,a.wallet_scope
 FROM avis_core_v2.fin_terminal_drafts d JOIN avis_core_v2.ledger_entries e ON e.journal_id=d.registered_journal_id JOIN avis_core_v2.ledger_accounts a USING(account_id)
 WHERE d.draft_id=$1 ORDER BY a.currency_code,e.direction DESC,e.amount DESC`,[draftId])).rows.map(row=>[row.direction,row.units,row.owner_type,row.owner_type==='TREASURY'?row.sub_account_code:'',row.account_category,row.currency_code,row.wallet_scope]);
const balance=async accountId=>(await pool.query('SELECT available_balance::text AS balance FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[accountId])).rows[0].balance;
const counted=async()=>(await pool.query(`SELECT (SELECT count(*) FROM avis_core_v2.fin_terminal_drafts)::int AS drafts,
 (SELECT count(*) FROM avis_core_v2.ledger_journals)::int AS journals`)).rows[0];

before(async()=>{
 if(process.env.TEST_DATABASE_URL){const url=new URL(process.env.TEST_DATABASE_URL);assert.equal(url.pathname,'/avispay_ci');
  pool=new pg.Pool({connectionString:url.href});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();let connections=Promise.resolve();pool={query:(...args)=>db.query(...args),connect:async()=>{
  const previous=connections;let release;connections=new Promise(resolve=>{release=resolve});await previous;
  return {query:(...args)=>db.query(...args),exec:(...args)=>db.exec(...args),release};
 }};}
 const connection=await pool.connect();try{await migrate(connection)}finally{connection.release()}
 fin=new FinTerminal(pool,{pricing});const bank=new AccountManagement(pool,{directory:{env:{}}});
 suspense=(await bank.openAccount(admin,{accountType:'SUSPENSE',fullName:'AVISPay PLC',currencies:['EUR']},randomUUID())).managedAccounts[0];
 account=(await fin.accounts(admin)).bookingAccounts.find(item=>item.accountId===suspense.id);
 nostro=await bank.registerCashAccount(admin,{institutionType:'CORRESPONDENT_BANK',institutionName:'Example NOSTRO',bic:'EXMPDEFFXXX',accountNumber:'NOSTRO-EXAMPLE-1',currency:'EUR'},randomUUID());
 nostroLedger=(await pool.query('SELECT ledger_account_id FROM avis_core_v2.external_cash_accounts WHERE cash_account_id=$1',[nostro.id])).rows[0].ledger_account_id;
 // The "+" wallets: the bank's Suspense wallets (AVISPay PLC's, holder 1) - EURC on Solana, BTC, AG and AGi on Ethereum, each with
 // the bank's receiving address on its chain, and one named by hand; EURC on Polygon, where the bank has no address; USDT, which
 // the converter does not load. And a client's own AG wallet, with its address on Ethereum: neither offered nor routed into.
 for(const [network,address] of [['SOLANA','ExampleSolanaTreasuryAddress1111111111111'],['BITCOIN','bc1qexampletreasuryaddress000000000000000'],['ETHEREUM','0x00000000000000000000000000000000000e0a11']])
  await pool.query('INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,$1,$2,true)',[network,address]);
 [eurc,btc,unaddressed,usdt,ag,agi]=await Promise.all([['EURC','SOLANA'],['BTC','BITCOIN'],['EURC','POLYGON'],['USDT','SOLANA'],['AG','ETHEREUM'],['AGi','ETHEREUM']]
  .map(([currency,network])=>suspenseAccount(pool,{currency,network})));
 const mandate=(await pool.query("INSERT INTO avis_core_v2.crypto_suspense_wallets(currency_code,reference,created_by) VALUES('EURC','Client Mandate 7','test') RETURNING wallet_id")).rows[0].wallet_id;
 named=await suspenseAccount(pool,{currency:'EURC',network:'SOLANA',walletId:mandate});
 const client=(await bank.openCustomer(admin,{fullName:'Example Coin Holder',accountType:'PERSONAL',currencies:['EUR']},randomUUID())).userId;
 clientWallet=await cryptoLedgerAccount(pool,{userId:client,currency:'AG',network:'ETHEREUM'});
 await pool.query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES($1,'ETHEREUM','0x00000000000000000000000000000000000c1e47',true)",[client]);
 // Fictional ECB reference rates: 1 EUR = 0.94 CHF.
 await pool.query("INSERT INTO avis_core_v2.fx_reference_rates(currency_code,units_per_eur,source,source_date) VALUES('CHF',0.94,'TEST',current_date) ON CONFLICT(currency_code) DO UPDATE SET units_per_eur=EXCLUDED.units_per_eur,source=EXCLUDED.source,source_date=EXCLUDED.source_date");
});
after(async()=>{if(db)await db.close();else await pool.end()});

test('the "+" wallets offered are the Suspense wallets: in a converter asset, AG and AGi among them, with the bank\'s receiving address on their chain',async()=>{
 const offered=(await fin.accounts(admin)).tokenWallets;
 // The bank owner: "The suspense account are all the ones in the list in the wallet selector ... But remove the Name AVISPay".
 assert.deepEqual(offered.map(wallet=>[wallet.accountId,wallet.holder,wallet.currency,wallet.network]),
  [[ag,'','AG','ETHEREUM'],[agi,'','AGi','ETHEREUM'],[btc,'','BTC','BITCOIN'],[eurc,'','EURC','SOLANA'],[named,'Client Mandate 7','EURC','SOLANA']]);
 for(const tokenWalletId of [unaddressed,usdt,clientWallet])
  await assert.rejects(fin.save(admin,{form:incoming(),selection:selection(tokenWalletId),direction:'INCOMING'}),refused('FIN_TOKEN_WALLET','tokenWalletId'));
 // Removed from its scroller, a Suspense wallet is not offered.
 await pool.query('UPDATE avis_core_v2.ledger_accounts SET wallet_visible=false WHERE account_id=$1',[named]);
 try{assert.ok(!(await fin.accounts(admin)).tokenWallets.some(wallet=>wallet.accountId===named));
  await assert.rejects(fin.save(admin,{form:incoming(),selection:selection(named),direction:'INCOMING'}),refused('FIN_TOKEN_WALLET','tokenWalletId'));}
 finally{await pool.query('UPDATE avis_core_v2.ledger_accounts SET wallet_visible=true WHERE account_id=$1',[named]);}
 // Screen B's routes stay with the specification's five: AG is not routed into for ROBOTIC STP.
 await assert.rejects(fin.route(admin,{bookingAccountId:suspense.id,tokenWalletId:ag}),refused('FIN_TOKEN_WALLET','tokenWalletId'));
});

test('the live rate of the wallet chosen and, with the amount, the tokens it converts to - as a transfer registered now',async()=>{
 const {observedAt,...euro}=await fin.quote(admin,{tokenWalletId:eurc,currency:'EUR',amount:'1000.00'});
 assert.deepEqual(euro,{asset:'EURC',network:'SOLANA',rate:'1.000000000000000000',source:'MiCA 1:1',quantity:'999.5000'});
 assert.match(observedAt,/^\d{4}-\d{2}-\d{2}T/);
 const bitcoin=await fin.quote(admin,{tokenWalletId:btc.toUpperCase(),currency:'EUR',amount:'54900'});
 assert.deepEqual([bitcoin.asset,bitcoin.network,bitcoin.source,Number(bitcoin.rate).toPrecision(6),bitcoin.quantity],['BTC','BITCOIN','MetaMask',(1/54900).toPrecision(6),'0.9995']);
 assert.match(bitcoin.observedAt,/^\d{4}-\d{2}-\d{2}T/);
 // AG at 1 Swiss franc, in euros at the day's ECB rate, without the specification's 0.05%.
 const green=await fin.quote(admin,{tokenWalletId:ag,currency:'EUR',amount:'1000.00'});
 assert.deepEqual([green.asset,green.network,green.rate,green.source,green.quantity],['AG','ETHEREUM','0.940000000000000000','AVIS treasury / ECB','940.0000']);
 assert.deepEqual([(await fin.quote(admin,{tokenWalletId:agi,currency:'CHF',amount:'250'})).rate,(await fin.quote(admin,{tokenWalletId:agi,currency:'CHF',amount:'250'})).quantity],['1.000000000000000000','250.0000']);
 // Without the amount, the rate alone.
 assert.equal((await fin.quote(admin,{tokenWalletId:btc,currency:'EUR',amount:''})).quantity,null);
 for(const [input,code,field] of [[{currency:'EUR'},'FIN_TOKEN_WALLET','tokenWalletId'],[{tokenWalletId:usdt,currency:'EUR'},'FIN_TOKEN_WALLET','tokenWalletId'],
  [{tokenWalletId:unaddressed,currency:'EUR'},'FIN_WALLET_ADDRESS','tokenWalletId'],[{tokenWalletId:'wallet',currency:'EUR'},'INVALID_FIELD','tokenWalletId'],
  [{tokenWalletId:eurc,currency:'eur'},'INVALID_FIELD','currency'],[{tokenWalletId:eurc},'INVALID_FIELD','currency'],
  [{tokenWalletId:eurc,currency:'EUR',amount:'0'},'INVALID_FIELD','amount'],[{tokenWalletId:eurc,currency:'EUR',amount:'1.123456'},'INVALID_FIELD','amount'],
  [{tokenWalletId:btc,currency:'USD'},'FIN_CONVERT_RATE','tokenWalletId'],[{tokenWalletId:ag,currency:'JPY'},'FIN_CONVERT_RATE','tokenWalletId'],
  // An amount that converts to no token at four decimals cannot be registered or sent: no quote for it either (review finding).
  [{tokenWalletId:btc,currency:'EUR',amount:'0.01'},'FIN_CONVERT_QUANTITY','amount']])
  await assert.rejects(fin.quote(admin,input),refused(code,field),JSON.stringify(input));
 priced=false;try{await assert.rejects(fin.quote(admin,{tokenWalletId:btc,currency:'EUR'}),error=>refused('FIN_CONVERT_RATE')(error)&&error.status===503);}finally{priced=true;}
 await assert.rejects(fin.quote(guest,{tokenWalletId:eurc,currency:'EUR'}),refused('FORBIDDEN'));
});

test('registered with a bank fee in percent, an incoming transfer is booked on the NOSTRO in full, on the chosen account less the fee, and the fee on the Treasury account',async()=>{
 const registered=await fin.register(admin,{form:incoming(),selection:selection(),bankFeeBps:105});
 assert.deepEqual([registered.registered,registered.bankFee,registered.bankFeeBps],[true,'10.50',105]);
 assert.deepEqual(await entries(registered.draftId),[
  ['DEBIT','10000000','CORRESPONDENT_NOSTRO','','ASSET','EUR','FUNDING'],
  ['CREDIT','9895000','SUSPENSE_INBOUND','','LIABILITY','EUR','FUNDING'],
  ['CREDIT','105000','TREASURY','BANK_FEES','REVENUE','EUR','FUNDING']]);
 assert.deepEqual((({bankFee,bankFeeBps})=>({bankFee,bankFeeBps}))(await fin.draft(admin,registered.draftId)),{bankFee:'10.50',bankFeeBps:105});
 // Another fee in euros goes to the same Treasury account, to the cent; without one, the account takes the whole amount, as before.
 await fin.register(admin,{form:incoming({amount:'1000.05'}),selection:selection(),bankFeeBps:40});
 assert.equal((await pool.query("SELECT (available_balance*100)::bigint::text AS cents FROM avis_core_v2.ledger_accounts WHERE owner_type='TREASURY' AND sub_account_code='BANK_FEES' AND currency_code='EUR'")).rows[0].cents,'1450');
 const plain=await fin.register(admin,{form:incoming(),selection:selection(),bankFeeBps:''});
 assert.deepEqual([plain.bankFee,plain.bankFeeBps,(await entries(plain.draftId)).map(entry=>entry.slice(0,2))],['',null,[['DEBIT','10000000'],['CREDIT','10000000']]]);
 assert.ok(nostroLedger);
});

test('a draft keeps its bank fee in percent; saved again without it, none',async()=>{
 const saved=await fin.save(admin,{form:incoming(),selection:selection(),direction:'INCOMING',bankFeeBps:25});
 assert.deepEqual([saved.bankFee,saved.bankFeeBps],['2.50',25]);assert.equal((await fin.draft(admin,saved.draftId)).bankFeeBps,25);
 const cleared=await fin.save(admin,{draftId:saved.draftId,revision:saved.revision,form:saved.form,selection:selection(),direction:'INCOMING'});
 assert.deepEqual([cleared.bankFee,cleared.bankFeeBps],['',null]);
 // A draft not written to the end keeps its percentage; the money it takes follows with the amount.
 const unfinished=await fin.save(admin,{form:incoming({amount:'',messageType:'pacs.003.001.08'}),selection:{},direction:'DEBIT',bankFeeBps:100});
 assert.deepEqual([unfinished.bankFee,unfinished.bankFeeBps],['',100]);
 // The FIAT Converter on, the fee is kept as well.
 const converted=await fin.save(admin,{form:incoming(),selection:selection(eurc),direction:'INCOMING',bankFeeBps:50});
 assert.deepEqual([converted.bankFee,converted.bankFeeBps,converted.selection.tokenWalletId],['5.00',50,eurc]);
});

test('a bank fee is 0.05% to 10% in steps of 0.05%, for an incoming transfer or a Debit: otherwise nothing is kept or booked',async()=>{
 const before=await counted();
 for(const bankFeeBps of [0,3,1005,2000,-5,1.5,'100',true])
  await assert.rejects(fin.register(admin,{form:incoming(),selection:selection(),bankFeeBps}),error=>refused('INVALID_FIELD','bankFeeBps')(error)&&error.status===422,JSON.stringify(bankFeeBps));
 // An outgoing message carries none.
 await assert.rejects(fin.save(admin,{form:incoming(),selection:{},direction:'OUTGOING',bankFeeBps:100}),error=>refused('FIN_BANK_FEE','bankFeeBps')(error)&&error.status===409);
 await assert.rejects(fin.transactable(admin,{form:incoming(),selection:selection(),direction:'OUTGOING',bankFeeBps:100}),refused('FIN_BANK_FEE','bankFeeBps'));
 assert.deepEqual(await counted(),before);
});

test('the FIAT Converter on, a transfer is booked only into the Suspense wallet chosen, less the fee in the coin for the Treasury wallet, for its debtor; the NOSTRO stays as it is',async()=>{
 const form=incoming(),held=Number(await balance(named));
 const registered=await fin.register(admin,{form,selection:selection(named),bankFeeBps:100});
 assert.deepEqual([registered.registered,registered.bankFee,registered.bankFeeBps,registered.conversion.asset,registered.conversion.quantity,registered.conversion.fee],[true,'10.00',100,'EURC','989.5050','9.9950']);
 assert.deepEqual(await entries(registered.draftId),[
  ['DEBIT','9995000','HOT_WALLET','','ASSET','EURC','FUNDING'],
  ['CREDIT','9895050','USER','','LIABILITY','EURC','SUSPENSE'],
  ['CREDIT','99950','TREASURY','BANK_FEES','REVENUE','EURC','FUNDING']]);
 assert.equal((Number(await balance(named))-held).toFixed(4),'989.5050');
 // It waits there for the transfer's debtor, by name, until a bank administrator moves it into the client's wallet or takes it back.
 const booked=(await pool.query(`SELECT b.account_id,b.client_user_id,b.client_label,b.quantity::text,b.source,b.state FROM avis_core_v2.crypto_suspense_bookings b
  JOIN avis_core_v2.fin_terminal_drafts d ON d.registered_journal_id=b.journal_id WHERE d.draft_id=$1`,[registered.draftId])).rows;
 assert.deepEqual(booked.map(b=>[b.account_id,b.client_user_id,b.client_label,Number(b.quantity),b.source,b.state]),[[named,null,form.debtorName,989.505,'CONVERSION','OPEN']]);
 const converted=(await pool.query('SELECT quantity::text,fee_quantity::text,token_wallet_account_id FROM avis_core_v2.fin_terminal_conversions WHERE draft_id=$1',[registered.draftId])).rows[0];
 assert.deepEqual([Number(converted.quantity),Number(converted.fee_quantity),converted.token_wallet_account_id],[989.505,9.995,named]);
});

test('AG through the FIAT Converter: 1 Swiss franc each, cash settled at the NOSTRO - the money booked there and on the chosen account, the coins into the Suspense wallet less the fee',async()=>{
 const before=Number(await balance(nostroLedger)),held=Number(await balance(ag));
 const registered=await fin.register(admin,{form:incoming(),selection:selection(ag),bankFeeBps:50});
 assert.deepEqual([registered.conversion.asset,registered.conversion.quantity,registered.conversion.fee],['AG','935.3000','4.7000']);
 assert.deepEqual(await entries(registered.draftId),[
  ['DEBIT','9400000','HOT_WALLET','','ASSET','AG','FUNDING'],
  ['CREDIT','9353000','USER','','LIABILITY','AG','SUSPENSE'],
  ['CREDIT','47000','TREASURY','BANK_FEES','REVENUE','AG','FUNDING'],
  ['DEBIT','10000000','CORRESPONDENT_NOSTRO','','ASSET','EUR','FUNDING'],
  ['CREDIT','10000000','SUSPENSE_INBOUND','','LIABILITY','EUR','FUNDING']]);
 assert.equal(Number(await balance(nostroLedger))-before,1000);
 assert.equal((Number(await balance(ag))-held).toFixed(4),'935.3000');
});

test('over HTTP: the live rate for a signed-in FinTerminal administrator, and a bank fee refused with its reason',async()=>{
 const server=createBankServer({pool,authenticate:async()=>admin,finTerminalAccess:async()=>finTerminalOwner,secureCookies:false,transferOptions:{finPricing:pricing}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
 try{
  const login=await fetch(base+'/api/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username:admin.username,password:'fixture'})});
  assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0],{csrf}=await login.json();
  const quoted=await fetch(base+'/api/fin-terminal/quote?tokenWalletId='+eurc+'&currency=EUR&amount=250.00',{headers:{cookie}});
  assert.equal(quoted.status,200);assert.deepEqual((({asset,rate,quantity})=>({asset,rate,quantity}))(await quoted.json()),{asset:'EURC',rate:'1.000000000000000000',quantity:'249.8750'});
  const unknown=await fetch(base+'/api/fin-terminal/quote?currency=EUR',{headers:{cookie}});
  assert.equal(unknown.status,409);assert.equal((await unknown.json()).code,'FIN_TOKEN_WALLET');
  const fee=await fetch(base+'/api/fin-terminal/drafts',{method:'POST',headers:{origin:base,cookie,'content-type':'application/json','x-csrf-token':csrf},
   body:JSON.stringify({form:incoming(),selection:{},direction:'OUTGOING',bankFeeBps:100})});
  assert.equal(fee.status,409);assert.deepEqual((({code,field,message})=>({code,field,message}))(await fee.json()),
   {code:'FIN_BANK_FEE',field:'bankFeeBps',message:'The bank fee is taken from an incoming transfer or a Debit.'});
 }finally{await new Promise(resolve=>server.close(resolve))}
});
