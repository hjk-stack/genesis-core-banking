import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {Keypair,PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {ACCOUNT_SIZE,AccountType,ASSOCIATED_TOKEN_PROGRAM_ID,ExtensionType,MintLayout,TOKEN_2022_PROGRAM_ID} from '@solana/spl-token';
import {pack} from '@solana/spl-token-metadata';
import bs58 from 'bs58';
import {migrate} from '../src/migrate.mjs';
import {EvmWalletTransfers} from '../src/crypto-wallet-transfers.mjs';
import {createPortfolioWallet,portfolioWallet} from '../src/rolling-converter-wallet.mjs';
import {encryptKey} from '../src/crypto/networks.mjs';
import {portfolioConverterAssets,portfolioSnapshot} from '../src/rolling-converter-portfolio-source.mjs';
import {solanaBooking} from '../src/rolling-converter-solana.mjs';
import {ratifyPortfolioRegister} from '../src/portfolio-register.mjs';
import {legalFramework,tokenFields,validLei} from '../src/crypto/solana-token-2022.mjs';
import {cryptoLedgerAccount} from '../src/crypto/rolling-ledger.mjs';

const MAINNET='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',P=TOKEN_2022_PROGRAM_ID.toBase58();
// A Token-2022 mint account as the chain holds it after the setup: the base mint, then its extensions (type, length, data).
function mintAccount({mint,authority,supply=0n,frozen,name,symbol,uri,fields}){
 const base=Buffer.alloc(ACCOUNT_SIZE);
 MintLayout.encode({mintAuthorityOption:1,mintAuthority:authority,supply,decimals:6,isInitialized:true,freezeAuthorityOption:1,freezeAuthority:authority},base);
 const tlv=[],entry=(type,data)=>{const head=Buffer.alloc(4);head.writeUInt16LE(type,0);head.writeUInt16LE(data.length,2);tlv.push(head,data);};
 if(frozen)entry(ExtensionType.DefaultAccountState,Buffer.from([2]));
 entry(ExtensionType.MetadataPointer,Buffer.concat([authority.toBuffer(),mint.toBuffer()]));
 entry(ExtensionType.TokenMetadata,Buffer.from(pack({updateAuthority:authority,mint,name,symbol,uri,additionalMetadata:fields})));
 return {data:[Buffer.concat([base,Buffer.from([AccountType.Mint]),...tlv]).toString('base64'),'base64'],owner:P,lamports:5000000,executable:false};
}

test('the template fields follow the register, in the template order, only where the register has a value',()=>{
 assert.equal(legalFramework('bond'),'eWpG (Kryptowertpapier)');assert.equal(legalFramework('cash'),'MiCA (reserve token)');assert.equal(legalFramework('ships'),'MiFID II (SPV security)');
 assert.equal(validLei('529900T8BM49AURSDO55'),true);assert.equal(validLei('529900T8BM49AURSDO56'),false);assert.equal(validLei('123456789'),false);
 const asset={assetClass:'bond',isin:'US0378331005',wkn:'A1B2C3',issuerName:'Fixture Issuer AG',issuerId:'529900T8BM49AURSDO55',registrarName:'Fixture Registrar AG (BaFin ID: 10000000)',
  registrationType:'Einzeleintragung',termsUri:'https://avis.land/terms.pdf',termsSha256:'e'.repeat(64),transferRestriction:'KYC_ALLOWLIST_ONLY'};
 assert.deepEqual(tokenFields(asset,{supply:'900',currency:'EUR'}).map(([k])=>k),['isin','wkn','legal_framework','issuer_name','issuer_lei','registrar_name','nominal_value','issue_volume',
  'registration_type','terms_uri','terms_sha256','transfer_restriction']);
 assert.deepEqual(tokenFields(asset,{supply:'900',currency:'EUR'}).slice(6,8),[['nominal_value','1.00 EUR'],['issue_volume','900.00 EUR']]);
 // A DUNS number is no LEI; empty register fields are not written.
 assert.deepEqual(tokenFields({assetClass:'corporate-stock',issuerName:'Fixture',issuerId:'123456789'},{supply:'5',currency:'CHF'}),
  [['legal_framework','eWpG (Kryptowertpapier)'],['issuer_name','Fixture'],['issuer_id','123456789'],['nominal_value','1.00 CHF'],['issue_volume','5.00 CHF']]);
});

test('a holding converts into a Token-2022 mint carrying its register fields: setup, issue into the thawed account, booking',async t=>{
 const sql=new PGlite();t.after(()=>sql.close());
 const query=(...args)=>sql.query(...args),client={query,exec:s=>sql.exec(s),release(){}},pool={query,connect:async()=>client};
 await migrate(client);
 const env={AVIS_WALLET_ENCRYPTION_KEY:'offline-solana-regression-key-for-generated-wallet'};
 const actor={id:'converter-test',admin:true},id='AVRT-20261201-ABC123';
 const signer=Keypair.fromSeed(new Uint8Array(32).fill(7)),payer=signer.publicKey;
 const sent=new Map(),receipts=[];let landed=null,mintState=null;
 const chain={request:async(network,method,args)=>{
  assert.equal(network,'SOLANA');
  switch(method){
   case 'getGenesisHash':return MAINNET;
   case 'getMinimumBalanceForRentExemption':assert.ok(Number.isSafeInteger(args[0]));return 6960*(128+args[0]);
   case 'getLatestBlockhash':return {context:{slot:20},value:{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:200}};
   case 'getBlockHeight':return 100;
   case 'getFeeForMessage':return {value:5000};
   case 'getSignatureStatuses':return {value:[null]};
   case 'getBalance':return {value:1e9};
   case 'getTokenAccountBalance':return {value:{amount:'900000000'}};
   case 'simulateTransaction':{const tx=Transaction.from(Buffer.from(args[0],'base64'));assert.ok(tx.verifySignatures());return {value:{err:null}};}
   case 'sendTransaction':{const tx=Transaction.from(Buffer.from(args[0],'base64')),sig=bs58.encode(tx.signature);sent.set(sig,args[0]);return sig;}
   case 'getTransaction':return landed?.(args[0])??null;
   case 'getAccountInfo':return {context:{slot:5},value:mintState?.(args[0])??null};
   default:throw Error('Unexpected RPC '+method);
  }
 }};
 const core=new EvmWalletTransfers(pool,{secretEnv:env,chain});
 const security=await core.addSecurity(actor,{name:'Fixture Collateral Notes 2026',shortName:'FXCN',kind:'bond',currency:'EUR',denomination:'1',quoteBasis:'PERCENT',isin:'US0378331005'},randomUUID());
 const {bookingId,positionId}=await core.bookTreasurySecurity(actor,{sourceMode:'MANUAL',securityId:security.id,userId:'1',quantity:'1000',issuingPrice:'100',marketPrice:'100',reference:'test custody'},randomUUID());
 const terms={assetClass:'bond',issuerName:'Fixture Issuer AG',issuerId:'529900T8BM49AURSDO55',wkn:'A1B2C3',dateOfIssue:'2026-10-01',registrarName:'Fixture Registrar AG (BaFin ID: 10000000)',
  registrationType:'Einzeleintragung',termsUri:'https://avis.land/terms/fixture.pdf',termsSha256:'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',transferRestriction:'KYC_ALLOWLIST_ONLY'};
 await query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=1000,converter_quantity=1000,register_terms=$2 WHERE position_id=$1',[positionId,JSON.stringify(terms)]);
 const address=(await query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES(1,'SOLANA',$1) RETURNING address_id::text AS id",[payer.toBase58()])).rows[0].id;
 await query('INSERT INTO avis_core_v2.crypto_wallet_keys VALUES($1,$2,now())',[address,JSON.stringify(encryptKey({secretKey:Buffer.from(signer.secretKey).toString('base64')},'wallet:1:SOLANA',env))]);
 await createPortfolioWallet(core,actor,{position_id:positionId,user_id:'1'},randomUUID());
 const a=portfolioConverterAssets(await core.list(actor,'securitypositions'),[],await core.list(actor,'treasurypositions'))[0];
 assert.deepEqual([a.isin,a.wkn,a.registrationType,a.transferRestriction],['US0378331005','A1B2C3','Einzeleintragung','KYC_ALLOWLIST_ONLY']);
 // As avis.land prepares it: 1.000 units at 100 % of 1 EUR, 10 % haircut, 900 tokens of 1,00 EUR.
 const fields=tokenFields(a,{supply:'900',currency:'EUR'});
 const record={id,status:'PREPARED',assetKey:a.key,...Object.fromEntries(['amount','issuerName','issuerId','isinOrWkn','currency','dateOfIssue'].map(k=>[k,a[k]])),
  haircutPct:'10.00',marginHaircutBps:1000,netCollateral:'900.00',creditLine:'810.00',faceValuePerToken:'1.00',tokenVolume:'900',tokenSupply:'900',
  treasurySnapshot:portfolioSnapshot({...a,haircut:'10.00'}),tokenName:a.name,artId:a.artId,
  solana:{network:'mainnet-beta',standard:'SPL Token-2022',program:'token-2022',decimals:6,name:a.name,symbol:'A1B2C3',uri:'https://avis.land/exchange/converter/records/'+id+'/metadata.json',
   volume:'900',baseUnits:'900000000',mint:'',additionalMetadata:fields,defaultFrozen:true}};
 const handle=solanaBooking(core);
 const invoke=body=>handle({id,actor,method:body?'POST':'GET',body,key:randomUUID(),readTerms:async()=>({record,bookingId,metadata:[]}),publish:async r=>receipts.push(r)});
 // The bank signs its own register's terms, never the record's word for them.
 record.solana.additionalMetadata=fields.map(([k,v])=>[k,k==='registrar_name'?'Another registrar':v]);
 await assert.rejects(invoke(),/token terms differ/);
 record.solana.additionalMetadata=fields;
 const quote=await invoke();assert.equal(quote.status,'PREPARED');
 const issue={action:'issue',addressId:address,revision:quote.revision},refresh={action:'refresh'};

 const setup=await invoke(issue);assert.equal(setup.status,'SETUP');
 const row=(await query('SELECT * FROM avis_core_v2.solana_rolling_issuances WHERE record_id=$1',[id])).rows[0];
 assert.equal(row.token_program,'token-2022');assert.equal(row.signature,null);
 const setupTx=Transaction.from(Buffer.from(row.setup_transaction_base64,'base64'));
 assert.equal(sent.get(row.setup_signature),row.setup_transaction_base64);
 // Mint account, frozen default accounts, metadata pointer, mint, metadata, then as many fields as one transaction carries.
 assert.deepEqual(setupTx.instructions.slice(0,5).map(i=>i.programId.toBase58()),[SystemProgram.programId.toBase58(),P,P,P,P]);
 assert.equal(setupTx.instructions[1].data[0],28);
 const inSetup=setupTx.instructions.length-5;assert.ok(inSetup>0&&inSetup<fields.length);
 assert.deepEqual((await query('SELECT converter_quantity::int AS c FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[positionId])).rows[0],{c:0});
 // A register change while the token is on its way is refused.
 await assert.rejects(ratifyPortfolioRegister(core,actor,{action:'save',positionId,bookingId,securityId:security.id,userId:'1',version:(await query('SELECT version FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[positionId])).rows[0].version,
  name:security.name??'Fixture Collateral Notes 2026',shortName:'FXCN',kind:'bond',currency:'EUR',denomination:'1',quoteBasis:'PERCENT',isin:'US0378331005',quantity:'1000',issuingPrice:'100',marketPrice:'100',
  ...terms,registrarName:'Another registrar',sourceReference:'test custody'},randomUUID()),e=>e.code==='REGISTER_IN_USE');

 // The setup is finalized: the issue writes the remaining fields, the issuer's thawed account and the supply.
 const mint=new PublicKey(row.mint);
 landed=sig=>sig===row.setup_signature?{transaction:[row.setup_transaction_base64,'base64'],meta:{err:null}}:null;
 mintState=k=>k===row.mint?mintAccount({mint,authority:payer,frozen:true,name:a.name,symbol:'A1B2C3',uri:record.solana.uri,fields:fields.slice(0,inSetup)}):null;
 const signed=await invoke(refresh);assert.equal(signed.status,'SIGNED');
 const issued=(await query('SELECT * FROM avis_core_v2.solana_rolling_issuances WHERE record_id=$1',[id])).rows[0];
 const issueTx=Transaction.from(Buffer.from(issued.transaction_base64,'base64'));
 assert.equal(sent.get(issued.signature),issued.transaction_base64);
 const programs=issueTx.instructions.map(i=>i.programId.toBase58());
 assert.deepEqual(programs.slice(-3),[ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),P,P]);
 assert.equal(programs.length,fields.length-inSetup+3);
 assert.equal(issueTx.instructions.at(-2).data[0],11);
 assert.equal(issueTx.instructions.at(-1).data[0],14);assert.equal(issueTx.instructions.at(-1).data.readBigUInt64LE(1),900000000n);

 // Its finalized receipt books the tokens once and publishes the mint to avis.land.
 const keys=issueTx.compileMessage().accountKeys;
 landed=sig=>sig===issued.signature?{transaction:[issued.transaction_base64,'base64'],blockTime:1800000000,meta:{err:null,
  postTokenBalances:[{accountIndex:keys.findIndex(k=>k.toBase58()===issued.token_account),mint:issued.mint,owner:payer.toBase58(),programId:P,uiTokenAmount:{decimals:6,amount:'900000000'}}]}}:null;
 const booked=await invoke(refresh);assert.equal(booked.status,'BOOKED');assert.ok(booked.journalId);
 assert.deepEqual(receipts,[{mint:issued.mint,signature:issued.signature}]);
 const wallet=await portfolioWallet(core,{position_id:positionId,user_id:'1',treasury_booking_id:bookingId});
 assert.equal(wallet.issuanceStatus,'BOOKED');assert.equal(Number(wallet.spendable),900);

 // Send through the network: the token is KYC-restricted, so it goes only to a wallet the bank keeps for a customer, whose new
 // token account (frozen by default) the bank thaws in the same transaction before the Token-2022 transfer.
 const sol=await cryptoLedgerAccount(client,{userId:'1',currency:'SOL',network:'SOLANA'});
 const backing=await cryptoLedgerAccount(client,{owner:'HOT_WALLET',bucket:'CHAIN_CUSTODY',category:'ASSET',currency:'SOL',network:'SOLANA'});
 await core.post(client,actor,randomUUID(),'TEST_SOL_FUNDING','Fixture fees',[{accountId:backing,direction:'DEBIT',amount:'1'},{accountId:sol,direction:'CREDIT',amount:'1'}]);
 mintState=()=>null;
 const send=to=>core.preparePayment(actor,{method:'CRYPTO',cryptoDestination:'EXTERNAL',cryptoAddress:to,cryptoAccount:wallet.accountId,amount:'25',receiverName:'Fixture holder',reference:'Test send'},randomUUID());
 await assert.rejects(send(Keypair.generate().publicKey.toBase58()),e=>e.code==='CRYPTO_RECIPIENT_NOT_APPROVED');
 const customer=Keypair.generate().publicKey.toBase58();
 await query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES(2,'SOLANA',$1)",[customer]);
 const prepared=await send(customer);
 assert.equal((await core.confirmPayment(actor,{requestId:prepared.id,messageHash:prepared.messageHash},randomUUID())).chain_status,'SUBMITTED');
 const sendTx=Transaction.from(Buffer.from((await query('SELECT signed_transaction FROM avis_core_v2.crypto_chain_actions WHERE action_id=$1',[prepared.actionId])).rows[0].signed_transaction,'base64'));
 assert.deepEqual(sendTx.instructions.slice(0,3).map(i=>[i.programId.toBase58(),i.data[0]??null]),[[ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),1],[P,11],[P,12]]);
 assert.equal(sendTx.instructions[2].data.readBigUInt64LE(1),25000000n);
 // The trading robot's allowance works on the token's wallet as on any other: delegated units are no longer spendable.
 const before=Number((await portfolioWallet(core,{position_id:positionId,user_id:'1',treasury_booking_id:bookingId})).spendable);
 await core.delegateWalletTrading(actor,{accountId:wallet.accountId,amount:'100',consent:true},randomUUID());
 const after=await portfolioWallet(core,{position_id:positionId,user_id:'1',treasury_booking_id:bookingId});
 assert.equal(Number(after.allowance),100);assert.equal(Number(after.spendable),before-100);
});

test('a setup that never landed hands the units back; the next issue writes the mint again',async t=>{
 const sql=new PGlite();t.after(()=>sql.close());
 const query=(...args)=>sql.query(...args),client={query,exec:s=>sql.exec(s),release(){}},pool={query,connect:async()=>client};
 await migrate(client);
 const env={AVIS_WALLET_ENCRYPTION_KEY:'offline-solana-regression-key-for-generated-wallet'};
 const actor={id:'converter-test',admin:true},id='AVRT-20261201-DEF456',signer=Keypair.fromSeed(new Uint8Array(32).fill(9)),payer=signer.publicKey;
 let height=100,expired=false;
 const answers={getGenesisHash:()=>MAINNET,getMinimumBalanceForRentExemption:()=>3000000,getBlockHeight:()=>height,
  getLatestBlockhash:()=>({value:{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:200}}),simulateTransaction:()=>({value:{err:null}}),
  sendTransaction:args=>bs58.encode(Transaction.from(Buffer.from(args[0],'base64')).signature),getTransaction:()=>null,
  getAccountInfo:()=>({context:{slot:9},value:null}),getSignatureStatuses:()=>({value:[null]}),isBlockhashValid:()=>({context:{slot:9},value:!expired})};
 const chain={request:async(network,method,args)=>answers[method](args)};
 const core=new EvmWalletTransfers(pool,{secretEnv:env,chain});
 const security=await core.addSecurity(actor,{name:'Fixture Shares',shortName:'FXS',kind:'share',currency:'CHF',denomination:'1',quoteBasis:'UNIT',isin:'US0378331005'},randomUUID());
 const {bookingId,positionId}=await core.bookTreasurySecurity(actor,{sourceMode:'MANUAL',securityId:security.id,userId:'1',quantity:'10',issuingPrice:'1',marketPrice:'1',reference:'test custody'},randomUUID());
 await query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=10,converter_quantity=10,register_terms=$2 WHERE position_id=$1',[positionId,
  JSON.stringify({assetClass:'corporate-stock',issuerName:'Fixture Issuer AG',issuerId:'123456789',dateOfIssue:'2026-10-01',transferRestriction:'NONE',termsUri:'https://avis.land/t.pdf',termsSha256:'a'.repeat(64)})]);
 const address=(await query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES(1,'SOLANA',$1) RETURNING address_id::text AS id",[payer.toBase58()])).rows[0].id;
 await query('INSERT INTO avis_core_v2.crypto_wallet_keys VALUES($1,$2,now())',[address,JSON.stringify(encryptKey({secretKey:Buffer.from(signer.secretKey).toString('base64')},'wallet:1:SOLANA',env))]);
 await createPortfolioWallet(core,actor,{position_id:positionId,user_id:'1'},randomUUID());
 const a=portfolioConverterAssets(await core.list(actor,'securitypositions'),[],await core.list(actor,'treasurypositions'))[0];
 const record={id,status:'PREPARED',assetKey:a.key,...Object.fromEntries(['amount','issuerName','issuerId','isinOrWkn','currency','dateOfIssue'].map(k=>[k,a[k]])),
  haircutPct:'15.00',marginHaircutBps:1500,netCollateral:'8.50',creditLine:'7.22',faceValuePerToken:'1.00',tokenVolume:'8',tokenSupply:'8',treasurySnapshot:portfolioSnapshot({...a,haircut:'15.00'}),
  tokenName:a.name,artId:a.artId,solana:{network:'mainnet-beta',program:'token-2022',decimals:6,name:a.name,symbol:'FXS',uri:'https://avis.land/exchange/converter/records/'+id+'/metadata.json',
   volume:'8',baseUnits:'8000000',mint:'',additionalMetadata:tokenFields(a,{supply:'8',currency:'CHF'}),defaultFrozen:false}};
 const invoke=body=>solanaBooking(core)({id,actor,method:body?'POST':'GET',body,key:randomUUID(),readTerms:async()=>({record,bookingId,metadata:[]}),publish:async()=>{}});
 const quote=await invoke(),issue={action:'issue',addressId:address,revision:quote.revision};
 assert.equal((await invoke(issue)).status,'SETUP');
 const first=(await query('SELECT setup_transaction_base64 AS wire FROM avis_core_v2.solana_rolling_issuances WHERE record_id=$1',[id])).rows[0].wire;
 // No DefaultAccountState for a holding without the KYC restriction.
 assert.equal(Transaction.from(Buffer.from(first,'base64')).instructions[1].data[0],39);
 height=300;expired=true;
 assert.equal((await invoke({action:'refresh'})).status,'FAILED');
 assert.deepEqual((await query('SELECT converter_quantity::int AS c FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[positionId])).rows[0],{c:10});
 height=100;expired=false;
 const again=await invoke({...issue,revision:(await invoke()).revision});assert.equal(again.status,'SETUP');
 assert.notEqual((await query('SELECT setup_transaction_base64 AS wire FROM avis_core_v2.solana_rolling_issuances WHERE record_id=$1',[id])).rows[0].wire,first);
});

test('the holding editor keeps the token terms, refuses malformed ones and keeps them when a request leaves them out',async t=>{
 const sql=new PGlite();t.after(()=>sql.close());
 const query=(...args)=>sql.query(...args),client={query,exec:s=>sql.exec(s),release(){}},pool={query,connect:async()=>client};
 await migrate(client);
 const actor={id:'register-test',admin:true},core=new EvmWalletTransfers(pool,{secretEnv:{AVIS_WALLET_ENCRYPTION_KEY:'offline-solana-regression-key-for-generated-wallet'}});
 const base={action:'save',userId:'1',name:'Fixture Notes',shortName:'FXN',kind:'bond',currency:'EUR',denomination:'1',quoteBasis:'PERCENT',isin:'US0378331005',quantity:'5',issuingPrice:'100',marketPrice:'100',sourceReference:'fixture custody'};
 for(const [field,value] of [['registrationType','Sammel'],['transferRestriction','ANYONE'],['termsUri','http://avis.land/t.pdf'],['termsSha256','xyz']])
  await assert.rejects(ratifyPortfolioRegister(core,actor,{...base,[field]:value},randomUUID()),e=>e.field===field);
 const saved=await ratifyPortfolioRegister(core,actor,{...base,registrarName:'Fixture Registrar AG (BaFin ID: 10000000)',registrationType:'Sammeleintragung',
  termsUri:'https://avis.land/t.pdf',termsSha256:'A'.repeat(64),transferRestriction:'KYC_ALLOWLIST_ONLY'},randomUUID());
 const read=async()=>(await query('SELECT register_terms,version FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[saved.positionId])).rows[0];
 const first=await read();
 assert.deepEqual([first.register_terms.registrationType,first.register_terms.termsSha256,first.register_terms.transferRestriction],['Sammeleintragung','a'.repeat(64),'KYC_ALLOWLIST_ONLY']);
 await ratifyPortfolioRegister(core,actor,{...base,positionId:saved.positionId,securityId:saved.securityId,bookingId:saved.bookingId,version:first.version},randomUUID());
 assert.equal((await read()).register_terms.registrarName,'Fixture Registrar AG (BaFin ID: 10000000)');
});
