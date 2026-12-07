// The bank owner: "You will now start automatically reporting each movement internally end externally where is AG involved to our
// node inclusive the 35mln purchase of last week", and then "Include AGi as well". Every booking of the ledger with AG or AGi in
// it is reported to the bank's own Ethereum node (src/eth-node.mjs), the ones booked before today too, the oldest first. A report
// is written on Ethereum through the node, as a transaction of the register's own address to itself, paid from that address's own
// Ether, and carries:
//  - its number;
//  - the units of the coin moved - "Every movement must be with amount", "Do not report withouth amount", and "The entirely world
//    reports the volume what has been traded that is the reason no cash amount but unit amounts";
//  - the coin's price in Swiss francs - "And we report what is the pricing of the AGs in Swiss francs" - as the bank's own price
//    rule gives it when the report is made (src/checkout-crypto-tender.mjs);
//  - for a movement on the chain (a deposit, a send), that movement's own transaction;
//  - the booking's fingerprint. No name and no account.
// No AG moves by a report, and nothing here touches a wallet, its key or the ledger. One report is on its way at a time; the node
// has a report once NODE_REPORT_DEPTH blocks stand on the block that holds it.
import {createHash} from 'node:crypto';
import {Wallet,Transaction,hexlify,toUtf8Bytes,formatUnits} from 'ethers';
import {createEthNodeStatus,ethNodeRequest} from './eth-node.mjs';
import {newWallet,encryptKey,decryptKey,networkInfo} from './crypto/networks.mjs';
import {CheckoutTender} from './checkout-crypto-tender.mjs';

export const NODE_REPORT_COINS=['AG','AGi'],NODE_REPORT_DEPTH=12;
// A report never pays more than this base fee (30 gwei): on a chain busier than that it waits for a calmer block.
const BINDING='node-report-signer',LOCK="hashtextextended('avis_core_v2:node-reports',0)",MIN_TIP=100000000n,MAX_BASE_FEE=30000000000n;
const WAIT_AGAIN="UPDATE avis_core_v2.node_reports SET status='WAITING',nonce=NULL,signed_transaction=NULL,tx_hash=NULL,sent_at=NULL WHERE report_no=$1 AND status='SENT'";
const fail=code=>{throw Object.assign(Error(code),{code});};
const big=value=>typeof value==='string'&&/^0x[0-9a-f]+$/i.test(value)?BigInt(value):fail('ETH_NODE_ANSWER');
// A figure in plain form, its unused decimals left out. A report whose units or price cannot be written is not made at all.
const plain=(value,code)=>{
 const text=String(value??'');
 if(!/^\d+(\.\d+)?$/.test(text)||!(Number(text)>0))fail(code);
 return text.includes('.')?text.replace(/0+$/,'').replace(/\.$/,''):text;
};
// What a report stands for: the booking, its coin, its kind, its largest line of the coin and when it was booked. The same lines
// always give the same fingerprint, so a report on the chain can be held against the bank's books.
export const reportFingerprint=r=>createHash('sha256').update([r.journal_id,r.currency_code,r.event_type,r.amount,new Date(r.booked_at).toISOString()].join('|')).digest('hex');
export const reportText=r=>'AVISPay node report '+r.report_no+' '+plain(r.amount,'NODE_REPORT_AMOUNT')+' '+r.currency_code+' at '+plain(r.price,'NODE_REPORT_PRICE')+' CHF'
 +(r.movement_hash?' tx '+r.movement_hash:'')+' sha256 '+r.fingerprint;

// The register's own address, made once: its key is kept as the wallets' keys are (crypto/networks.mjs).
async function registerSigner(db,env){
 const read=async()=>(await db.query('SELECT public_address,encrypted_key FROM avis_core_v2.node_report_signer')).rows[0];
 let row=await read();
 if(!row){
  const made=newWallet('ETHEREUM');
  await db.query('INSERT INTO avis_core_v2.node_report_signer(public_address,encrypted_key) VALUES($1,$2) ON CONFLICT DO NOTHING',[made.address,JSON.stringify(encryptKey(made.key,BINDING,env))]);
  row=await read();
 }
 const wallet=new Wallet(decryptKey(row.encrypted_key,BINDING,env).privateKey);
 if(wallet.address.toLowerCase()!==row.public_address.toLowerCase())fail('NODE_REPORT_SIGNER');
 return {address:wallet.address,wallet};
}
// A report for each booking with the coin that has none yet, with the coin's price in Swiss francs as the bank asks it now. A
// movement on the chain brings its own transaction along.
async function collect(db,tender){
 const found=(await db.query(`SELECT j.journal_id,j.event_type,j.created_at AS booked_at,a.currency_code,max(e.amount)::text AS amount,
   (SELECT lower(t.tx_hash) FROM avis_core_v2.onchain_transactions t WHERE t.journal_id=j.journal_id AND t.network='ETHEREUM'
     AND t.currency_code=a.currency_code AND t.tx_hash ~* '^0x[0-9a-f]{64}$' ORDER BY t.event_index LIMIT 1) AS chain_hash
  FROM avis_core_v2.ledger_entries e JOIN avis_core_v2.ledger_accounts a USING(account_id) JOIN avis_core_v2.ledger_journals j USING(journal_id)
  WHERE a.currency_code=ANY($1::text[])
   AND NOT EXISTS(SELECT 1 FROM avis_core_v2.node_reports r WHERE r.journal_id=j.journal_id AND r.currency_code=a.currency_code)
  GROUP BY j.journal_id,a.currency_code ORDER BY j.created_at,j.journal_id LIMIT 200`,[NODE_REPORT_COINS])).rows;
 const prices=new Map();
 for(const r of found){
  if(!prices.has(r.currency_code))prices.set(r.currency_code,plain((await tender.rate(db,{asset:r.currency_code},'CHF')).rate,'NODE_REPORT_PRICE'));
  await db.query(`INSERT INTO avis_core_v2.node_reports(journal_id,currency_code,kind,event_type,amount,booked_at,fingerprint,price_chf,movement_hash)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (journal_id,currency_code) DO NOTHING`,
   [r.journal_id,r.currency_code,r.chain_hash?'EXTERNAL':'INTERNAL',r.event_type,r.amount,r.booked_at,reportFingerprint(r),prices.get(r.currency_code),r.chain_hash]);
 }
 return found.length;
}
// One round, every half minute (server.mjs): new bookings get their report, the reports sent are asked for at the node, and the
// next one waiting is signed and given to the node. Two bank servers never do a round at once.
export async function reportMovements(core,{node={},status,tender=new CheckoutTender({pool:core.pool},null)}={}){
 const outcome={found:0,sent:0,registered:0},ask=(method,params)=>ethNodeRequest(method,params,node);
 const db=await core.pool.connect();let locked=false;
 try{
  locked=(await db.query('SELECT pg_try_advisory_lock('+LOCK+') AS ok')).rows[0].ok===true;
  if(!locked)return outcome;
  const signer=await registerSigner(db,core.secretEnv);
  outcome.found=await collect(db,tender);
  // Only a node that has caught up is asked and given anything.
  if((await (status||createEthNodeStatus(node))({fresh:true})).state!=='synced')return outcome;
  const head=big(await ask('eth_blockNumber'));let onItsWay=false;
  const sent=(await db.query("SELECT report_no,tx_hash,nonce,signed_transaction,sent_at FROM avis_core_v2.node_reports WHERE status='SENT' ORDER BY report_no LIMIT 60")).rows;
  for(const r of sent){
   const receipt=await ask('eth_getTransactionReceipt',[r.tx_hash]);
   if(!receipt?.blockNumber){
    // Its place in the address's sequence is taken and, ten minutes on, the node still holds no block with it: another
    // transaction took the place, this one can no longer be written, so the report is made anew.
    if(big(await ask('eth_getTransactionCount',[signer.address,'latest']))>BigInt(r.nonce)){
     if(Date.now()-new Date(r.sent_at).getTime()>600000&&!(await ask('eth_getTransactionReceipt',[r.tx_hash]))?.blockNumber)await db.query(WAIT_AGAIN,[r.report_no]);
     continue;
    }
    // Still on its way: the node gets it again, in case it has let it go.
    onItsWay=true;if(r.signed_transaction)await ask('eth_sendRawTransaction',[r.signed_transaction]).catch(()=>{});
    continue;
   }
   const block=big(receipt.blockNumber);if(head-block+1n<BigInt(NODE_REPORT_DEPTH))continue;
   const holder=await ask('eth_getBlockByNumber',[receipt.blockNumber,false]);if(!holder||holder.hash!==receipt.blockHash)continue;
   await db.query("UPDATE avis_core_v2.node_reports SET status='REGISTERED',block_number=$2,block_at=$3,signed_transaction=NULL WHERE report_no=$1 AND status='SENT'",
    [r.report_no,block.toString(),new Date(Number(big(holder.timestamp))*1000)]);
   outcome.registered++;
  }
  if(onItsWay)return outcome;
  const next=(await db.query(`SELECT report_no,currency_code,fingerprint,amount::text AS amount,price_chf::text AS price,movement_hash
   FROM avis_core_v2.node_reports WHERE status='WAITING' ORDER BY report_no LIMIT 1`)).rows[0];
  if(!next)return outcome;
  const latest=big(await ask('eth_getTransactionCount',[signer.address,'latest'])),pending=big(await ask('eth_getTransactionCount',[signer.address,'pending']));
  if(pending!==latest)return outcome;
  const balance=big(await ask('eth_getBalance',[signer.address,'latest'])),newest=await ask('eth_getBlockByNumber',['latest',false]);
  let tip=big(await ask('eth_maxPriorityFeePerGas'));if(tip<MIN_TIP)tip=MIN_TIP;
  // The fee: up to three times the block's base fee now, so a busier chain still takes it; only the fee of its block is paid.
  const base=big(newest?.baseFeePerGas);if(base>MAX_BASE_FEE)return outcome;
  const data=hexlify(toUtf8Bytes(reportText(next))),maxFeePerGas=base*3n+tip;
  // The gas: a bound well over what the report's text costs today, and the node's own figure plus a fifth where that is more.
  let gasLimit=21000n+BigInt((data.length-2)/2)*120n;
  try{const own=big(await ask('eth_estimateGas',[{from:signer.address,to:signer.address,value:'0x0',data}]))*12n/10n;if(own>gasLimit)gasLimit=own;}catch{/* The bound stands. */}
  // Without the Ether for its fee the report waits; nothing is taken from a wallet for it.
  if(balance<gasLimit*maxFeePerGas)return outcome;
  const signed=await signer.wallet.signTransaction({type:2,chainId:networkInfo('ETHEREUM').chainId,nonce:Number(latest),to:signer.address,value:0n,data,gasLimit,maxFeePerGas,maxPriorityFeePerGas:tip});
  // Kept before it is given to the node, so a report on its way is never lost.
  const kept=await db.query("UPDATE avis_core_v2.node_reports SET status='SENT',nonce=$2,signed_transaction=$3,tx_hash=$4,sent_at=now() WHERE report_no=$1 AND status='WAITING' RETURNING report_no",
   [next.report_no,latest.toString(),signed,Transaction.from(signed).hash]);
  if(!kept.rows.length)return outcome;
  try{await ask('eth_sendRawTransaction',[signed]);outcome.sent++;}
  catch(error){
   // Refused by the node itself: it never was on its way, so the report waits and is made anew. No answer at all: it stays sent
   // and the node gets it again in the next round.
   if(error.refused!==undefined&&!/already known|known transaction/i.test(error.refused)){await db.query(WAIT_AGAIN,[next.report_no]);throw error;}
  }
  return outcome;
 }finally{
  let broken=false;
  if(locked)await db.query('SELECT pg_advisory_unlock('+LOCK+')').catch(()=>{broken=true;});
  db.release(broken);
 }
}
// The reports for the node's place on the FinTerminal's last page (public/fin-node.mjs), the newest first, with the register's
// address and the Ether it holds for the chain's fees as the node reads it.
export async function nodeReports(core,node={}){
 const address=(await core.pool.query('SELECT public_address FROM avis_core_v2.node_report_signer')).rows[0]?.public_address||null;
 const counts=(await core.pool.query(`SELECT (count(*) FILTER (WHERE status='REGISTERED'))::int AS registered,(count(*) FILTER (WHERE status='SENT'))::int AS sent,
  (count(*) FILTER (WHERE status='WAITING'))::int AS waiting FROM avis_core_v2.node_reports`)).rows[0];
 const rows=(await core.pool.query(`SELECT report_no::text AS no,currency_code AS coin,kind,event_type AS type,amount::text AS amount,price_chf::text AS price,
  booked_at AS "bookedAt",status,tx_hash AS "txHash",block_number::text AS block FROM avis_core_v2.node_reports ORDER BY report_no DESC LIMIT 100`)).rows;
 let gas=null;
 if(address)try{gas=formatUnits(big(await ethNodeRequest('eth_getBalance',[address,'latest'],{timeoutMs:4000,...node})),18);}catch{/* The node not answering: no figure rather than an old one. */}
 return {address,gas,...counts,rows};
}
