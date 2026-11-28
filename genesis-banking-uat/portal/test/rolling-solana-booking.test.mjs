import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {Keypair,Transaction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {PROGRAM_ID as METADATA_PROGRAM} from '@metaplex-foundation/mpl-token-metadata';
import bs58 from 'bs58';
import {migrate} from '../src/migrate.mjs';
import {CryptoWorkspace} from '../src/crypto-workspace.mjs';
import {newWallet,encryptKey} from '../src/crypto/networks.mjs';
import {portfolioConverterAssets,portfolioSnapshot} from '../src/rolling-converter-portfolio-source.mjs';
import {solanaBooking} from '../src/rolling-converter-solana.mjs';

test('prepared Treasury record signs to its existing wallet, retries the same bytes and books only its finalized mint once',async t=>{
 const sql=new PGlite();t.after(()=>sql.close());
 const query=(...args)=>sql.query(...args),client={query,exec:s=>sql.exec(s),release(){}},pool={query,connect:async()=>client};
 await migrate(client);
 const env={AVIS_WALLET_ENCRYPTION_KEY:'offline-solana-regression-key-for-generated-wallet'};
 const actor={id:'converter-test',admin:true},id='AVRT-20261128-123ABC',metadata=[{assetClass:'corporate-stock',currency:'CHF',isinOrWkn:'US0378331005',issuerName:'Fixture Co',issuerId:'fixture',dateOfIssue:'2026-11-20'}];
 let receipt=null,wire='',cluster='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',failSend=true;
 const chain={request:async(network,method,args)=>{
  assert.equal(network,'SOLANA');
  switch(method){
   case 'getGenesisHash':return cluster;
   case 'getMinimumBalanceForRentExemption':return 1461600;
   case 'getLatestBlockhash':return {value:{blockhash:Keypair.generate().publicKey.toBase58(),lastValidBlockHeight:200}};
   case 'simulateTransaction':{
    const tx=Transaction.from(Buffer.from(args[0],'base64'));assert.ok(tx.verifySignatures());
    assert.deepEqual(tx.instructions.slice(1).map(x=>x.programId.toBase58()),[TOKEN_PROGRAM_ID,METADATA_PROGRAM,ASSOCIATED_TOKEN_PROGRAM_ID,TOKEN_PROGRAM_ID].map(k=>k.toBase58()));
    return {value:{err:null}};
   }
   case 'getTransaction':assert.equal(args[1].commitment,'finalized');return receipt;
   case 'getBlockHeight':return 100;
   case 'sendTransaction':{
    if(wire)assert.equal(args[0],wire);wire=args[0];
    if(failSend){failSend=false;throw Error('lost RPC response');}
    return bs58.encode(Transaction.from(Buffer.from(wire,'base64')).signature);
   }
   default:throw Error('Unexpected RPC '+method);
  }
 }};
 const core=new CryptoWorkspace(pool,{secretEnv:env,chain});
 const security=await core.addSecurity(actor,{name:'Fixture Treasury shares',shortName:'FXT',kind:'share',currency:'CHF',denomination:'1',quoteBasis:'UNIT',isin:metadata[0].isinOrWkn},randomUUID());
 const {bookingId,positionId}=await core.bookTreasurySecurity(actor,{sourceMode:'MANUAL',securityId:security.id,userId:'1',quantity:'80',issuingPrice:'1.5',marketPrice:'2.5',reference:'test custody'},randomUUID());
 const registerWallet=async(user)=>{
  const w=newWallet('SOLANA');
  const address=(await query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES($1,'SOLANA',$2) RETURNING address_id::text AS id",[user,w.address])).rows[0];
  await query('INSERT INTO avis_core_v2.crypto_wallet_keys VALUES($1,$2,now())',[address.id,JSON.stringify(encryptKey(w.key,'wallet:'+user+':SOLANA',env))]);return {id:address.id,address:w.address};
 };
 const wallet=await registerWallet('1'),other=await registerWallet('2');
 const a=portfolioConverterAssets(await core.list(actor,'securitypositions'),metadata,await core.list(actor,'treasurypositions'))[0];
 const record={id,status:'PREPARED',assetKey:a.key,...Object.fromEntries(['amount','issuerName','issuerId','isinOrWkn','currency','dateOfIssue'].map(k=>[k,a[k]])),
  treasurySnapshot:portfolioSnapshot(a),tokenName:'Fixture Treasury',solana:{network:'mainnet-beta',name:'Fixture Treasury',symbol:'AVIS-STOCK',mint:'',volume:'1',baseUnits:'1000000',decimals:6,uri:'https://avis.land/exchange/converter/records/'+id+'/metadata.json'}};
 const handle=solanaBooking(core),receipts=[];
 const invoke=(body)=>handle({id,actor,method:body?'POST':'GET',body,key:randomUUID(),readTerms:async()=>({record,bookingId,metadata}),publish:async r=>receipts.push(r)});
 const quote=await invoke();assert.deepEqual(quote.wallets,[wallet]);
 const issue={action:'issue',addressId:wallet.id,revision:quote.revision},refresh={action:'refresh'};
 await assert.rejects(invoke({...issue,addressId:other.id}),/existing Solana wallet/);
 const mainnet=cluster;cluster='devnet';await assert.rejects(invoke(issue),/mainnet/);cluster=mainnet;
 await assert.rejects(invoke(issue),/lost RPC response/);
 const signed=await invoke(refresh);assert.equal(signed.status,'SIGNED');assert.deepEqual(receipts,[]);
 assert.equal((await query('SELECT reserved_quantity::int AS n FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[positionId])).rows[0].n,80);
 const tx=Transaction.from(Buffer.from(wire,'base64')),ata=tx.instructions[4].keys[1].pubkey.toBase58();
 receipt={transaction:[wire,'base64'],blockTime:1800000000,meta:{err:null,postTokenBalances:[{accountIndex:tx.compileMessage().accountKeys.findIndex(k=>k.toBase58()===ata),mint:signed.mint,owner:other.address,uiTokenAmount:{decimals:6,amount:'1000000'}}]}};
 await assert.rejects(invoke(refresh),/receipt does not match/);
 receipt.meta.postTokenBalances[0].owner=wallet.address;
 const booked=await invoke(refresh);assert.equal(booked.status,'BOOKED');assert.ok(booked.journalId);
 assert.equal((await invoke(refresh)).journalId,booked.journalId);
 const holdings=await core.list(actor,'cryptowallets'),row=holdings.find(h=>h.currency_code===id);
 assert.equal(row.public_address,wallet.address);assert.equal(row.contract_address,signed.mint);assert.equal(Number(row.available_balance),1);
 assert.equal((await query("SELECT count(*)::int AS n FROM avis_core_v2.onchain_transactions WHERE tx_hash=$1",[signed.signature])).rows[0].n,1);
 assert.deepEqual(receipts[0],{mint:signed.mint,signature:signed.signature});
});
