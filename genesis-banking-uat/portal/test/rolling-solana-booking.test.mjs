import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {Keypair,SystemProgram,Transaction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID,ASSOCIATED_TOKEN_PROGRAM_ID} from '@solana/spl-token';
import {PROGRAM_ID as METADATA_PROGRAM} from '@metaplex-foundation/mpl-token-metadata';
import bs58 from 'bs58';
import {migrate} from '../src/migrate.mjs';
import {EvmWalletTransfers} from '../src/crypto-wallet-transfers.mjs';
import {portfolioWallet,createPortfolioWallet,positionSolanaReceiver,institutionalReceiver} from '../src/rolling-converter-wallet.mjs';
import {cryptoLedgerAccount} from '../src/crypto/rolling-ledger.mjs';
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
    assert.equal(tx.instructions[4].data.readBigUInt64LE(1),170000000n);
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
 const core=new EvmWalletTransfers(pool,{secretEnv:env,chain});
 const security=await core.addSecurity(actor,{name:'Fixture Treasury shares',shortName:'FXT',kind:'share',currency:'CHF',denomination:'1',quoteBasis:'UNIT',isin:metadata[0].isinOrWkn},randomUUID());
 const {bookingId,positionId}=await core.bookTreasurySecurity(actor,{sourceMode:'MANUAL',securityId:security.id,userId:'1',quantity:'80',issuingPrice:'1.5',marketPrice:'2.5',reference:'test custody'},randomUUID());
 // The holding editor's dedicated converter amount (saved through the register in test/treasury-security-source.test.mjs).
 await query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=80,converter_quantity=80 WHERE position_id=$1',[positionId]);
 const registerWallet=async(user)=>{
  const w=newWallet('SOLANA');
  const address=(await query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES($1,'SOLANA',$2) RETURNING address_id::text AS id",[user,w.address])).rows[0];
  await query('INSERT INTO avis_core_v2.crypto_wallet_keys VALUES($1,$2,now())',[address.id,JSON.stringify(encryptKey(w.key,'wallet:'+user+':SOLANA',env))]);return {id:address.id,address:w.address};
 };
 const wallet=await registerWallet('1'),other=await registerWallet('2');
 const ownerPosition={position_id:positionId,user_id:'1'};
 assert.equal((await createPortfolioWallet(core,actor,ownerPosition,randomUUID())).address,wallet.address);
 const a=portfolioConverterAssets(await core.list(actor,'securitypositions'),metadata,await core.list(actor,'treasurypositions'))[0];
 const record={id,status:'PREPARED',assetKey:a.key,...Object.fromEntries(['amount','issuerName','issuerId','isinOrWkn','currency','dateOfIssue'].map(k=>[k,a[k]])),
  haircutPct:'15.00',marginHaircutBps:1500,netCollateral:'170.00',creditLine:'144.50',faceValuePerToken:'1.00',tokenVolume:'170',tokenSupply:'170',treasurySnapshot:portfolioSnapshot(a),tokenName:'Fixture Treasury',solana:{network:'mainnet-beta',name:'Fixture Treasury',symbol:'AVIS-STOCK',mint:'',volume:'170',baseUnits:'170000000',decimals:6,uri:'https://avis.land/exchange/converter/records/'+id+'/metadata.json'}};
 const handle=solanaBooking(core),receipts=[];
 const invoke=(body)=>handle({id,actor,method:body?'POST':'GET',body,key:randomUUID(),readTerms:async()=>({record,bookingId,metadata}),publish:async r=>receipts.push(r)});
 const extra=newWallet('SOLANA');
 const extraId=(await query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address,is_primary) VALUES(1,'SOLANA',$1,false) RETURNING address_id::text AS id",[extra.address])).rows[0].id;
 await query('INSERT INTO avis_core_v2.crypto_wallet_keys VALUES($1,$2,now())',[extraId,JSON.stringify(encryptKey(extra.key,'wallet:1:SOLANA',env))]);
 assert.deepEqual(await positionSolanaReceiver(core,actor,positionId),{address:wallet.address,network:'SOLANA'});
 const institutional=await institutionalReceiver(core,actor,true,randomUUID());
 assert.equal(institutional.address,wallet.address);
 assert.deepEqual(await institutionalReceiver(core,actor),institutional);
 await assert.rejects(institutionalReceiver(core,{...actor,customerUserId:'2'},true,randomUUID()));
 const second=await core.addSecurity(actor,{name:'Second Treasury security',shortName:'SECOND',kind:'share',currency:'CHF',denomination:'1',quoteBasis:'UNIT'},randomUUID());
 const secondHolding=await core.bookTreasurySecurity(actor,{sourceMode:'MANUAL',securityId:second.id,userId:'1',quantity:'20',issuingPrice:'2',marketPrice:'3',reference:'second custody'},randomUUID());
 const secondPosition={position_id:secondHolding.positionId,user_id:'1'};
 assert.equal((await createPortfolioWallet(core,actor,secondPosition,randomUUID())).address,wallet.address);
 assert.equal((await positionSolanaReceiver(core,actor,secondHolding.positionId)).address,wallet.address);
 record.solana.volume='171';
 await assert.rejects(invoke(),/differs from the registered net collateral/);
 record.solana.volume='170';
 // The haircut typed on the converter is the one the record was prepared with; never another.
 record.treasurySnapshot=portfolioSnapshot({...a,haircut:'10.00'});
 await assert.rejects(invoke(),/differs from the prepared token record/);
 record.treasurySnapshot=portfolioSnapshot({...a,haircut:'15.00'});
 const quote=await invoke();assert.deepEqual(quote.wallets,[wallet]);
 const issue={action:'issue',addressId:wallet.id,revision:quote.revision},refresh={action:'refresh'};
 await assert.rejects(invoke({...issue,addressId:extraId}),/existing Solana wallet/);
 await assert.rejects(invoke({...issue,addressId:other.id}),/existing Solana wallet/);
 const mainnet=cluster;cluster='devnet';await assert.rejects(invoke(issue),/mainnet/);cluster=mainnet;
 await assert.rejects(invoke(issue),/lost RPC response/);
 const signed=await invoke(refresh);assert.equal(signed.status,'SIGNED');assert.deepEqual(receipts,[]);
 // Signing hands the dedicated units to this issuance: they stay reserved, the converter amount is used up.
 assert.deepEqual((await query('SELECT reserved_quantity::int AS r,converter_quantity::int AS c FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[positionId])).rows[0],{r:80,c:0});
 const tx=Transaction.from(Buffer.from(wire,'base64')),ata=tx.instructions[4].keys[1].pubkey.toBase58();
 receipt={transaction:[wire,'base64'],blockTime:1800000000,meta:{err:null,postTokenBalances:[{accountIndex:tx.compileMessage().accountKeys.findIndex(k=>k.toBase58()===ata),mint:signed.mint,owner:other.address,uiTokenAmount:{decimals:6,amount:'170000000'}}]}};
 await assert.rejects(invoke(refresh),/receipt does not match/);
 receipt.meta.postTokenBalances[0].owner=wallet.address;
 receipt.meta.postTokenBalances[0].uiTokenAmount.amount='1000000';
 await assert.rejects(invoke(refresh),/receipt does not match/);
 receipt.meta.postTokenBalances[0].uiTokenAmount.amount='170000000';
 const booked=await invoke(refresh);assert.equal(booked.status,'BOOKED');assert.ok(booked.journalId);
 assert.equal((await invoke(refresh)).journalId,booked.journalId);
 const holdings=await core.list(actor,'cryptowallets'),row=holdings.find(h=>h.currency_code===id);
 assert.equal(row.public_address,wallet.address);assert.equal(row.contract_address,signed.mint);assert.equal(Number(row.available_balance),170);
 assert.equal((await query("SELECT count(*)::int AS n FROM avis_core_v2.onchain_transactions WHERE tx_hash=$1",[signed.signature])).rows[0].n,1);
 assert.deepEqual(receipts[0],{mint:signed.mint,signature:signed.signature});

 const routes=await core.list(actor,'portfoliosecuritywallets');
 const firstCard=routes.find(r=>r.position_id===positionId),secondCard=routes.find(r=>r.position_id===secondHolding.positionId);
 assert.deepEqual([firstCard.address,secondCard.address],[wallet.address,wallet.address]);
 assert.deepEqual([firstCard.status,firstCard.mint,firstCard.recordId],['BOOKED',signed.mint,id]);
 assert.notEqual(firstCard.artId,secondCard.artId);
 const info=await portfolioWallet(core,ownerPosition);
 assert.equal(info.accountId,row.account_id);assert.equal(info.wallets[0].address,wallet.address);
 assert.equal(info.wallets.length,1);assert.match(info.wallets[0].qr,/^data:image\/png/);
 const sol=await cryptoLedgerAccount(client,{userId:'1',currency:'SOL',network:'SOLANA'});
 const backing=await cryptoLedgerAccount(client,{owner:'HOT_WALLET',bucket:'CHAIN_CUSTODY',category:'ASSET',currency:'SOL',network:'SOLANA'});
 await core.post(client,actor,randomUUID(),'TEST_SOL_FUNDING','Fixture fees',[{accountId:backing,direction:'DEBIT',amount:'1'},{accountId:sol,direction:'CREDIT',amount:'1'}]);
 const delegate=await core.delegateWalletTrading(actor,{accountId:info.accountId,amount:'0.25',consent:true},randomUUID());
 assert.equal(Number((await portfolioWallet(core,ownerPosition)).allowance),0.25);
 const recipient=Keypair.generate().publicKey.toBase58(),blockhash=Keypair.generate().publicKey.toBase58();
 let landed=null,sentWire='',sends=0,loseReply=true;
 chain.request=async(n,method,params)=>{
  assert.equal(n,'SOLANA');
  switch(method){
   case 'getGenesisHash':return mainnet;
   case 'getLatestBlockhash':return {context:{slot:20},value:{blockhash,lastValidBlockHeight:220}};
   case 'getFeeForMessage':return {value:5000};
   case 'getAccountInfo':return {value:null};
   case 'getMinimumBalanceForRentExemption':return 2039280;
   case 'getBalance':return {value:1e9};
   case 'getTokenAccountBalance':return {value:{amount:'170000000'}};
   case 'simulateTransaction':{
    const tx=Transaction.from(Buffer.from(params[0],'base64'));assert.ok(tx.verifySignatures());assert.equal(tx.instructions[1].programId.toBase58(),TOKEN_PROGRAM_ID.toBase58());
    assert.equal(tx.instructions[1].data.readBigUInt64LE(1),500000n);return {value:{err:null}};
   }
   case 'getSignatureStatuses':return {value:[null]};
   case 'getBlockHeight':return 100;
   case 'sendTransaction':{
    if(sentWire)assert.equal(params[0],sentWire);sentWire=params[0];sends++;
    if(loseReply){loseReply=false;throw Object.assign(Error('response lost'),{code:'CRYPTO_CONNECTOR'});}
    return bs58.encode(Transaction.from(Buffer.from(sentWire,'base64')).signature);
   }
   case 'getTransaction':return landed;
   default:throw Error(method);
  }
 };
 const review=amount=>core.preparePayment(actor,{method:'CRYPTO',cryptoDestination:'EXTERNAL',cryptoAddress:recipient,cryptoAccount:info.accountId,amount,receiverName:'Fixture beneficiary',reference:'Test withdrawal'},randomUUID());
 await assert.rejects(review('170'),e=>e.code==='INSUFFICIENT_FUNDS');
 const prepared=await review('0.5');
 const sent=await core.confirmPayment(actor,{requestId:prepared.id,messageHash:prepared.messageHash},randomUUID());
 assert.equal(sent.chain_status,'SIGNED');assert.equal(Number((await portfolioWallet(core,ownerPosition)).spendable),169.25);
 const action={actionId:prepared.actionId};
 await core.broadcastCryptoAction(actor,action);assert.equal(sends,2);
 const signedTx=Transaction.from(Buffer.from(sentWire,'base64')),keys=signedTx.compileMessage().accountKeys,instruction=signedTx.instructions[1];
 const tokenBalance=(k,owner,amount)=>({accountIndex:keys.findIndex(x=>x.equals(k)),owner,mint:signed.mint,uiTokenAmount:{amount,decimals:6}});
 landed={transaction:[sentWire,'base64'],slot:35,blockTime:1800000001,meta:{err:null,fee:5000,preBalances:[1000000000],postBalances:[997955720],
   preTokenBalances:[tokenBalance(instruction.keys[0].pubkey,wallet.address,'170000000')],postTokenBalances:[tokenBalance(instruction.keys[0].pubkey,wallet.address,'169500000'),tokenBalance(instruction.keys[2].pubkey,recipient,'500000')]}};
 const settled=await core.confirmCryptoAction(actor,action,randomUUID());assert.equal(settled.status,'CONFIRMED');
 assert.equal((await core.confirmCryptoAction(actor,action,randomUUID())).journalId,settled.journalId);
 assert.equal(Number((await portfolioWallet(core,ownerPosition)).spendable),169.25);
 await core.revokeWalletTrading(actor,{delegationId:delegate.id||delegate.delegationId},randomUUID());
 assert.equal(Number((await portfolioWallet(core,ownerPosition)).spendable),169.5);
});

test('an issuance that never lands hands its units back to the dedicated converter amount; they stay reserved',async t=>{
 const sql=new PGlite();t.after(()=>sql.close());
 const query=(...args)=>sql.query(...args),client={query,exec:s=>sql.exec(s),release(){}},pool={query,connect:async()=>client};
 await migrate(client);
 const payer=Keypair.generate(),tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:Keypair.generate().publicKey.toBase58()});
 tx.add(SystemProgram.transfer({fromPubkey:payer.publicKey,toPubkey:payer.publicKey,lamports:1}));tx.sign(payer);
 const answers={getGenesisHash:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',getTransaction:null,getBlockHeight:300,getSignatureStatuses:{value:[null]},
  isBlockhashValid:{context:{slot:40},value:false},getAccountInfo:{value:null}};
 const chain={request:async(network,method)=>{assert.equal(network,'SOLANA');assert.ok(method in answers,method);return answers[method];}};
 const core=new EvmWalletTransfers(pool,{secretEnv:{AVIS_WALLET_ENCRYPTION_KEY:'offline-solana-regression-key-for-generated-wallet'},chain}),actor={id:'converter-test',admin:true};
 const security=await core.addSecurity(actor,{name:'Fixture Treasury shares',shortName:'FXT',kind:'share',currency:'CHF',denomination:'1',quoteBasis:'UNIT',isin:'US0378331005'},randomUUID());
 const {positionId}=await core.bookTreasurySecurity(actor,{sourceMode:'MANUAL',securityId:security.id,userId:'1',quantity:'80',issuingPrice:'1.5',marketPrice:'2.5',reference:'test custody'},randomUUID());
 // 30 dedicated units went to the signed issuance; 50 more were dedicated afterwards.
 await query('UPDATE avis_core_v2.portfolio_positions SET reserved_quantity=80,converter_quantity=50 WHERE position_id=$1',[positionId]);
 const address=(await query("INSERT INTO avis_core_v2.user_deposit_addresses(user_id,network,public_address) VALUES(1,'SOLANA',$1) RETURNING address_id",[payer.publicKey.toBase58()])).rows[0];
 const id='AVRT-20261129-ABC123';
 await query(`INSERT INTO avis_core_v2.solana_rolling_issuances(record_id,token_name,position_id,source_quantity,address_id,wallet_address,mint,token_account,signature,transaction_base64,last_valid_height,status)
  VALUES($1,'Fixture',$2,30,$3,$4,'fixture-mint','fixture-account',$5,$6,200,'SIGNED')`,[id,positionId,address.address_id,payer.publicKey.toBase58(),bs58.encode(tx.signature),tx.serialize().toString('base64')]);
 const result=await solanaBooking(core)({id,actor,method:'POST',body:{action:'refresh'},key:randomUUID(),readTerms:async()=>assert.fail('no terms are read'),publish:async()=>assert.fail('nothing is published')});
 assert.equal(result.status,'FAILED');
 assert.deepEqual((await query('SELECT reserved_quantity::int AS r,converter_quantity::int AS c FROM avis_core_v2.portfolio_positions WHERE position_id=$1',[positionId])).rows[0],{r:80,c:80});
});
