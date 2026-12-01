import {createHash,randomUUID} from 'node:crypto';
import {Keypair,PublicKey,Transaction,TransactionInstruction} from '@solana/web3.js';
import {ACCOUNT_SIZE,ExtensionType,TOKEN_2022_PROGRAM_ID,TOKEN_PROGRAM_ID,createAssociatedTokenAccountIdempotentInstruction,createThawAccountInstruction,
 createTransferCheckedInstruction,getAccountLen,getAssociatedTokenAddressSync,unpackAccount} from '@solana/spl-token';
import bs58 from 'bs58';
import {formatUnits,parseUnits} from 'ethers';
import {decryptKey,validAddress} from './networks.mjs';
import {mainnet} from './solana-rolling-mint.mjs';
import {cryptoLedgerAccount} from './rolling-ledger.mjs';
import {fault,text,decimal,money} from '../core.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
const network='SOLANA',finalized={commitment:'finalized'};
const rpc=(core,method,params)=>core.chain.request(network,method,params);
function access(actor,owner){
 if(!actor?.admin||!actor.id||(actor.customerUserId&&String(actor.customerUserId)!==String(owner)))fault('FORBIDDEN',null,403);
}
async function route(db,actor,accountId){
 const row=(await db.query(`SELECT l.account_id,l.user_id,l.currency_code,d.address_id,d.public_address,d.network,k.encrypted_key,
    n.contract_address AS mint,n.decimals,s.token_program,s.token_terms
  FROM avis_core_v2.ledger_accounts l JOIN avis_core_v2.crypto_assets a ON a.asset_id='rolling:'||l.currency_code AND a.source='SECURITY'
  JOIN avis_core_v2.crypto_asset_networks n ON n.asset_id=a.asset_id AND n.network=l.network AND n.approved AND n.verified_at IS NOT NULL
  JOIN avis_core_v2.solana_rolling_issuances s ON s.record_id=l.currency_code AND s.mint=n.contract_address AND s.status='BOOKED'
  JOIN avis_core_v2.crypto_asset_wallet_routes r ON r.user_id=l.user_id AND r.network=l.network AND r.asset_id=a.asset_id
  JOIN avis_core_v2.user_deposit_addresses d ON d.address_id=r.address_id AND d.user_id=l.user_id AND d.network=l.network
  JOIN avis_core_v2.crypto_wallet_keys k ON k.address_id=d.address_id
  WHERE l.account_id=$1 AND l.owner_type='USER' AND l.account_category='LIABILITY' AND l.sub_account_code='CRYPTO'
   AND l.network='SOLANA' AND l.wallet_scope='CUSTODY' FOR SHARE OF n,d,r,k`,[accountId])).rows[0];
 if(!row)fault('CRYPTO_SEND_SCOPE','cryptoAccount');
 access(actor,row.user_id);
 return row;
}
async function recipientOwner(db,address,currency){
 const row=(await db.query(`SELECT d.user_id,d.address_id,r.address_id AS routed FROM avis_core_v2.user_deposit_addresses d
   LEFT JOIN avis_core_v2.crypto_asset_wallet_routes r ON r.user_id=d.user_id AND r.network=d.network AND r.asset_id='rolling:'||$2
   WHERE d.network='SOLANA' AND d.public_address=$1 FOR SHARE OF d`,[address,currency])).rows[0];
 if(row?.routed&&String(row.routed)!==String(row.address_id))fault('CRYPTO_WALLET_REQUIRED','cryptoAddress');
 return row?.user_id??null;
}
// A converter token written as Token-2022 (solana-token-2022.mjs) moves under its own program. Where its holders' accounts start
// frozen (the register's KYC_ALLOWLIST_ONLY), the bank - its freeze authority - thaws the receiving account in the same transaction.
export const sendProgramOf=w=>w.token_program==='token-2022'?TOKEN_2022_PROGRAM_ID:TOKEN_PROGRAM_ID;
async function transaction(core,w,recipient,amount,id){
 await mainnet(core.chain);
 const program=sendProgramOf(w),mint=new PublicKey(w.mint),payer=new PublicKey(w.public_address),to=new PublicKey(recipient);
 const fromAccount=getAssociatedTokenAddressSync(mint,payer,false,program),toAccount=getAssociatedTokenAddressSync(mint,to,true,program);
 const [head,dest]=await Promise.all([rpc(core,'getLatestBlockhash',[finalized]),rpc(core,'getAccountInfo',[toAccount.toBase58(),{...finalized,encoding:'base64'}])]);
 if(!Number.isSafeInteger(head.context?.slot)||!Number.isSafeInteger(head.value?.lastValidBlockHeight))fault('CRYPTO_CONNECTOR','network',502);
 const held=dest?.value,frozen=held?unpackAccount(toAccount,{data:Buffer.from(held.data[0],'base64'),owner:program,lamports:held.lamports,executable:false},program).isFrozen:Boolean(w.token_terms?.defaultFrozen);
 const tx=new Transaction({feePayer:payer,...head.value}).add(
  createAssociatedTokenAccountIdempotentInstruction(payer,toAccount,to,mint,program),
  ...(frozen?[createThawAccountInstruction(toAccount,mint,payer,[],program)]:[]),
  createTransferCheckedInstruction(fromAccount,mint,toAccount,payer,amount,Number(w.decimals),[],program),
  new TransactionInstruction({programId:new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),keys:[],data:Buffer.from(id)}));
 const [fee,rent,balance,tokens]=await Promise.all([
  rpc(core,'getFeeForMessage',[tx.serializeMessage().toString('base64'),finalized]),
  rpc(core,'getMinimumBalanceForRentExemption',[program.equals(TOKEN_2022_PROGRAM_ID)?getAccountLen([ExtensionType.ImmutableOwner]):ACCOUNT_SIZE]),rpc(core,'getBalance',[payer.toBase58(),finalized]),
  rpc(core,'getTokenAccountBalance',[fromAccount.toBase58(),finalized])]);
 if(!Number.isSafeInteger(fee?.value)||fee.value<=0||!Number.isSafeInteger(rent)||rent<0)fault('CRYPTO_GAS','amount');
 const maximum=BigInt(fee.value)+BigInt(dest.value?0:rent);
 if(!Number.isSafeInteger(balance.value)||BigInt(balance.value)<maximum)fault('CRYPTO_GAS_BALANCE','amount');
 if(BigInt(tokens.value.amount)<amount)fault('CRYPTO_CHAIN_BALANCE','amount');
 return {tx,maximum,slot:head.context.slot,height:head.value.lastValidBlockHeight};
}
export async function reviewSolanaSend(core,actor,input,key){
 if(input.cryptoDestination!=='EXTERNAL'||input.destinationTag)fault('INVALID_FIELD','cryptoDestination');
 const recipient=text(input.cryptoAddress,'cryptoAddress',64),reference=text(input.reference,'reference',128),amount=decimal(money(input.amount));
 if(!validAddress(network,recipient))fault('INVALID_CRYPTO_ADDRESS','cryptoAddress');
 return core.operation(actor,'REVIEW_SPL_WITHDRAWAL',{accountId:input.cryptoAccount,recipient,amount,reference},key,async db=>{
  const w=await route(db,actor,input.cryptoAccount),owner=await recipientOwner(db,recipient,w.currency_code);
  if(w.public_address===recipient||owner&&String(owner)===String(w.user_id))fault('SAME_ACCOUNT','cryptoAddress');
  // A KYC-restricted token goes only to wallets the bank keeps for its own customers; an external address needs its approval first.
  if(w.token_terms?.defaultFrozen&&!owner)fault('CRYPTO_RECIPIENT_NOT_APPROVED','cryptoAddress');
  let raw;try{raw=parseUnits(amount,Number(w.decimals));}catch{fault('CRYPTO_AMOUNT_PRECISION','amount');}
  const id=randomUUID(),actionId=randomUUID(),quote=await transaction(core,w,recipient,raw,id);
  const gas=(await db.query("SELECT account_id FROM avis_core_v2.ledger_accounts WHERE user_id=$1 AND owner_type='USER' AND network='SOLANA' AND currency_code='SOL' AND sub_account_code='CRYPTO' AND account_category='LIABILITY' AND wallet_scope='FUNDING'",[w.user_id])).rows[0];
  if(!gas)fault('CRYPTO_GAS_BALANCE','amount');
  const backing=await core.walletBacking(db,w.currency_code,network),gasBacking=await core.walletBacking(db,'SOL',network);
  const fee=formatUnits(quote.maximum,9),funds=[
   {id:w.account_id,amount,code:'INSUFFICIENT_FUNDS',field:'amount'},{id:backing.account_id,amount,code:'CRYPTO_CUSTODY_BALANCE',field:'cryptoAccount'},
   {id:gas.account_id,amount:fee,code:'CRYPTO_GAS_BALANCE',field:'amount'},{id:gasBacking.account_id,amount:fee,code:'CRYPTO_CUSTODY_BALANCE',field:'cryptoAccount'}];
  await core.assertWalletFunds(db,funds);
  const instruction={method:'CRYPTO',currency:w.currency_code,network,amount,reference,cryptoAddress:recipient,destinationLabel:recipient,
   receiverName:text(input.receiverName,'receiverName',140),sourceUserId:String(w.user_id),fromAddress:w.public_address,contractAddress:w.mint,networkFeeMaximum:fee,networkFeeCurrency:'SOL',actionId,createdAt:new Date().toISOString()};
  const message=JSON.stringify({requestId:id,...instruction}),digest=hash(message);
  await db.query("INSERT INTO avis_core_v2.asset_transfer_requests(request_id,actor_id,payment_method,source_account_id,source_user_id,currency_code,network,amount,instruction,message_content,message_hash,delivery_mode) VALUES($1,$2,'CRYPTO',$3,$4,$5,'SOLANA',$6,$7,$8,$9,'BLOCKCHAIN')",[id,actor.id,w.account_id,w.user_id,w.currency_code,amount,JSON.stringify(instruction),message,digest]);
  await db.query("INSERT INTO avis_core_v2.crypto_chain_actions(action_id,request_id,user_id,network,address_id,action_type,instruction,review_hash) VALUES($1,$2,$3,'SOLANA',$4,'WALLET_SEND',$5,$6)",[actionId,id,w.user_id,w.address_id,JSON.stringify({funds,raw:String(raw),decimals:Number(w.decimals),owner}),digest]);
  return {id,actionId,messageHash:digest,message,mode:'BLOCKCHAIN',instruction};
 });
}
export async function signSolanaSend(core,db,actor,r,a){
 const w=await route(db,actor,r.source_account_id),i=r.instruction,{funds,owner,raw,decimals}=a.instruction;
 if(a.review_hash!==hash(r.message_content)||w.mint!==i.contractAddress||w.public_address!==i.fromAddress||String(w.address_id)!==String(a.address_id)||
   Number(w.decimals)!==decimals||String(await recipientOwner(db,i.cryptoAddress,w.currency_code))!==String(owner))fault('CRYPTO_REVIEW_CHANGED','review');
 await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['chain-signer:'+w.address_id]);
 if(owner){
    const recipient=await db.query("INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id) SELECT user_id,$2,network,address_id FROM avis_core_v2.user_deposit_addresses WHERE user_id=$1 AND network='SOLANA' AND public_address=$3 ON CONFLICT(user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id WHERE avis_core_v2.crypto_asset_wallet_routes.address_id=EXCLUDED.address_id RETURNING address_id",[owner,'rolling:'+r.currency_code,i.cryptoAddress]);
    if(!recipient.rows.length)fault('CRYPTO_REVIEW_CHANGED','review');
 }
 await core.assertWalletFunds(db,funds,true);
 const quote=await transaction(core,w,i.cryptoAddress,BigInt(raw),r.request_id);
 if(quote.maximum>parseUnits(i.networkFeeMaximum,9))fault('CRYPTO_REVIEW_CHANGED','review');
 const secret=decryptKey(w.encrypted_key,'wallet:'+w.user_id+':SOLANA',core.secretEnv),signer=Keypair.fromSecretKey(Buffer.from(secret.secretKey,'base64'));
 if(signer.publicKey.toBase58()!==w.public_address)fault('CRYPTO_SIGNING_KEY','cryptoAccount');
 quote.tx.sign(signer);
 const wire=quote.tx.serialize().toString('base64'),signature=bs58.encode(quote.tx.signature);
 const simulation=await rpc(core,'simulateTransaction',[wire,{encoding:'base64',sigVerify:true,commitment:'confirmed'}]);
 if(simulation.value?.err!==null)fault('CRYPTO_CHAIN_BALANCE','amount');
 for(const f of funds)await db.query('UPDATE avis_core_v2.ledger_accounts SET locked_balance=locked_balance+$2 WHERE account_id=$1',[f.id,f.amount]);
 await db.query("UPDATE avis_core_v2.crypto_chain_actions SET status='SIGNED',signed_transaction=$2,tx_hash=$3,reservations=$4,receipt=$5 WHERE action_id=$1",[a.action_id,wire,signature,JSON.stringify(funds),JSON.stringify({slot:quote.slot,lastValidHeight:quote.height})]);
 await db.query("UPDATE avis_core_v2.asset_transfer_requests SET status='OUTGOING',submitted_at=now() WHERE request_id=$1",[r.request_id]);
 return {id:r.request_id,actionId:a.action_id};
}
function signedTransaction(a){
 const tx=Transaction.from(Buffer.from(a.signed_transaction,'base64'));
 if(!tx.verifySignatures()||bs58.encode(tx.signature)!==a.tx_hash)fault('CRYPTO_RECEIPT','actionId');
 return tx;
}
export async function broadcastSolanaSend(core,a){
 signedTransaction(a);await mainnet(core.chain);
 const known=await rpc(core,'getSignatureStatuses',[[a.tx_hash],{searchTransactionHistory:true}]);
 const height=await rpc(core,'getBlockHeight',[finalized]);
 if(!known.value[0]&&height<=a.receipt.lastValidHeight){
  if(await rpc(core,'sendTransaction',[a.signed_transaction,{encoding:'base64',preflightCommitment:'confirmed',maxRetries:3}])!==a.tx_hash)fault('CRYPTO_CONNECTOR','network',502);
 }
 await core.pool.query("UPDATE avis_core_v2.crypto_chain_actions SET status='SUBMITTED' WHERE action_id=$1 AND status='SIGNED'",[a.action_id]);
 return {id:a.action_id,status:'SUBMITTED',txHash:a.tx_hash};
}
// To release a timed-out signature, prove absence from every finalized block in
// its validity window. Missing historical data keeps the reservation intact.
async function expiredWithoutLanding(core,a){
 const latest=await rpc(core,'getBlockHeight',[finalized]);
 if(latest<=a.receipt.lastValidHeight)return false;
 const first=await rpc(core,'getFirstAvailableBlock',[]);
 if(first>a.receipt.slot)return false;
 const slots=await rpc(core,'getBlocksWithLimit',[a.receipt.slot,170,finalized]);
 for(let index=0;index<slots.length;index+=5){
  const blocks=await Promise.all(slots.slice(index,index+5).map(slot=>rpc(core,'getBlock',[slot,{...finalized,transactionDetails:'signatures',rewards:false,maxSupportedTransactionVersion:0}])));
  for(const block of blocks){
   if(!Array.isArray(block?.signatures)||!Number.isSafeInteger(block.blockHeight)||block.signatures.includes(a.tx_hash))return false;
   if(block.blockHeight>a.receipt.lastValidHeight)return true;
  }
 }
 return false;
}
function verifiesDelivery(tx,meta,details,destination){
 // The transfer (TransferChecked, 12) follows the receiving account and, for a frozen Token-2022 account, its thaw.
 const ix=tx.instructions.find(i=>(i.programId.equals(TOKEN_PROGRAM_ID)||i.programId.equals(TOKEN_2022_PROGRAM_ID))&&i.data[0]===12),keys=tx.compileMessage().accountKeys;
 if(!ix)return false;
 const source=ix.keys[0].pubkey,mint=ix.keys[1].pubkey,target=ix.keys[2].pubkey;
 if(!target.equals(getAssociatedTokenAddressSync(mint,new PublicKey(destination),true,ix.programId)))return false;
 function balance(rows,account,owner,mayBeMissing){
  const index=keys.findIndex(k=>k.equals(account)),entry=rows?.find(r=>r.accountIndex===index);
  if(!entry)return mayBeMissing?0n:null;
  if(entry.owner!==owner||entry.mint!==mint.toBase58()||entry.uiTokenAmount?.decimals!==details.decimals||!/^\d+$/.test(entry.uiTokenAmount.amount))return null;
  return BigInt(entry.uiTokenAmount.amount);
 }
 const before=balance(meta.preTokenBalances,source,tx.feePayer.toBase58(),false),after=balance(meta.postTokenBalances,source,tx.feePayer.toBase58(),false);
 const receivedBefore=balance(meta.preTokenBalances,target,destination,true),receivedAfter=balance(meta.postTokenBalances,target,destination,false);
 return [before,after,receivedBefore,receivedAfter].every(n=>n!==null)&&before-after===BigInt(details.raw)&&receivedAfter-receivedBefore===BigInt(details.raw);
}
export async function settleSolanaSend(core,actor,a,key){
 await mainnet(core.chain);
 const tx=signedTransaction(a);
 const receipt=await rpc(core,'getTransaction',[a.tx_hash,{...finalized,encoding:'base64',maxSupportedTransactionVersion:0}]);
 if(!receipt&&!(await expiredWithoutLanding(core,a))){
  if(a.status==='SUBMITTED'&&!receipt)await broadcastSolanaSend(core,a);
  return {id:a.action_id,status:a.status};
 }
 const success=receipt?.meta?.err===null;
 let cost=0n;
 if(receipt){
  if(receipt.transaction?.[0]!==a.signed_transaction||receipt.transaction[1]!=='base64'||!Number.isSafeInteger(receipt.blockTime)||!receipt.meta)fault('CRYPTO_RECEIPT','actionId');
  const before=receipt.meta.preBalances?.[0],after=receipt.meta.postBalances?.[0];
  if(!Number.isSafeInteger(before)||!Number.isSafeInteger(after)||before<after||!Object.hasOwn(receipt.meta,'err'))fault('CRYPTO_RECEIPT','actionId');
  cost=BigInt(before)-BigInt(after);
 }
 return core.operation(actor,'SETTLE_SPL_WITHDRAWAL',{actionId:a.action_id},key,async db=>{
  const r=(await db.query('SELECT * FROM avis_core_v2.asset_transfer_requests WHERE request_id=$1 FOR UPDATE',[a.request_id])).rows[0];
  const current=(await db.query('SELECT * FROM avis_core_v2.crypto_chain_actions WHERE action_id=$1 FOR UPDATE',[a.action_id])).rows[0];
  if(['CONFIRMED','FAILED'].includes(current.status))return {id:a.action_id,status:current.status,txHash:a.tx_hash,journalId:current.journal_id};
  const i=r.instruction,[source,backing,gas,gasBacking]=current.reservations;
  if(current.tx_hash!==a.tx_hash||r.status!=='OUTGOING'||tx.feePayer.toBase58()!==i.fromAddress||cost>parseUnits(i.networkFeeMaximum,9))fault('CRYPTO_RECEIPT','actionId');
  if(success&&!verifiesDelivery(tx,receipt.meta,a.instruction,i.cryptoAddress))fault('CRYPTO_RECEIPT','actionId');
  for(const f of current.reservations){
   const unlocked=await db.query('UPDATE avis_core_v2.ledger_accounts SET locked_balance=locked_balance-$2 WHERE account_id=$1 AND locked_balance>=$2 RETURNING account_id',[f.id,f.amount]);
   if(!unlocked.rows.length)fault('CRYPTO_RECEIPT','actionId');
  }
  const lines=[],transfer=(from,to,amount)=>lines.push({accountId:from,direction:'DEBIT',amount},{accountId:to,direction:'CREDIT',amount});
  if(success){
   let credit=backing.id;
   if(a.instruction.owner){
    credit=await cryptoLedgerAccount(db,{userId:a.instruction.owner,currency:r.currency_code,network,scope:'CUSTODY'});
   }
   transfer(source.id,credit,source.amount);
  }
  if(cost>0n)transfer(gas.id,gasBacking.id,formatUnits(cost,9));
  const journal=lines.length?await core.post(db,actor,'spl-send:'+a.tx_hash,success?'CRYPTO_WALLET_SENT':'CRYPTO_WALLET_REVERTED',i.reference,lines):null;
  const status=success?'CONFIRMED':'FAILED';
  if(receipt)await db.query("INSERT INTO avis_core_v2.onchain_transactions(user_id,journal_id,tx_type,network,tx_hash,event_index,from_address,to_address,currency_code,asset_contract,amount,status,block_timestamp) VALUES($1,$2,'WALLET_SEND','SOLANA',$3,0,$4,$5,$6,$7,$8,$9,$10)",[r.source_user_id,journal,a.tx_hash,i.fromAddress,i.cryptoAddress,r.currency_code,i.contractAddress,i.amount,status,new Date(receipt.blockTime*1000)]);
  await db.query('UPDATE avis_core_v2.crypto_chain_actions SET status=$2,receipt=$3,journal_id=$4 WHERE action_id=$1',[a.action_id,status,JSON.stringify({slot:receipt?.slot??null,gasFee:formatUnits(cost,9),expired:!receipt}),journal]);
  await db.query('UPDATE avis_core_v2.asset_transfer_requests SET status=$2,settlement_journal_id=$3,completed_at=now() WHERE request_id=$1',[r.request_id,success?'COMPLETED':'FAILED',journal]);
  return {id:a.action_id,status,txHash:a.tx_hash,journalId:journal};
 });
}
