// The converter's final product as a Token-2022 mint. The bank owner: "the conversion and the final product must fit conform
// regulations", with his template's fields in the mint's own metadata, where wallets and explorers read them. They do not fit
// one Solana transaction (1232 bytes): the setup writes the mint, its metadata and as many fields as fit; the issue writes the
// rest of the fields and the supply. A holding whose terms restrict transfers to KYC'd holders gets frozen token accounts by
// default (as the rolling code admits only KYC'd investors and approved venues on Ethereum); the bank thaws its own.
import {hkdfSync} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {AccountState,ExtensionType,LENGTH_SIZE,TOKEN_2022_PROGRAM_ID,TYPE_SIZE,createAssociatedTokenAccountIdempotentInstruction,
 createInitializeDefaultAccountStateInstruction,createInitializeMetadataPointerInstruction,createInitializeMint2Instruction,
 createMintToCheckedInstruction,createThawAccountInstruction,getAssociatedTokenAddressSync,getExtensionData,getMintLen,unpackAccount,unpackMint} from '@solana/spl-token';
import {createInitializeInstruction,createUpdateFieldInstruction,pack,unpack} from '@solana/spl-token-metadata';
import {issueError} from './solana-rolling-mint.mjs';

const PROGRAM=TOKEN_2022_PROGRAM_ID,DECIMALS=6,PACKET=1232;
const EWPG=['corporate-stock','bond','cds'];
export function legalFramework(assetClass){return EWPG.includes(assetClass)?'eWpG (Kryptowertpapier)':assetClass==='cash'?'MiCA (reserve token)':'MiFID II (SPV security)';}
// ISO 17442: eighteen characters and two check digits, the whole modulo 97 equal to 1.
export function validLei(value){return /^[A-Z0-9]{18}\d{2}$/.test(String(value))&&BigInt(String(value).replace(/[A-Z]/g,c=>String(c.charCodeAt(0)-55)))%97n===1n;}
// The template's keys in its order, each with the registered value; a field the register leaves empty is not written.
// avis.land's converter writes the same list into the record (rolling-token-converter.mjs tokenFields).
export function tokenFields(asset,{supply,currency}){
 return [['isin',asset.isin],['wkn',asset.wkn],['series',asset.series],['legal_framework',legalFramework(asset.assetClass)],['issuer_name',asset.issuerName],
  [validLei(asset.issuerId)?'issuer_lei':'issuer_id',asset.issuerId],['registrar_name',asset.registrarName],['nominal_value','1.00 '+currency],
  ['issue_volume',supply+'.00 '+currency],['registration_type',asset.registrationType],['terms_uri',asset.termsUri],
  ['terms_sha256',asset.termsSha256],['transfer_restriction',asset.transferRestriction]].filter(([,v])=>v);
}
// What the bank signs for a prepared record: its own register's terms, never the record's word for them.
export function token2022Terms(asset,record){
 const t=record.solana;
 // "Let's make 50 sub 003a …b serials each 100mln": each sub-series is a token of its own, named with it.
 const terms={name:asset.name+(asset.series?' Series '+asset.series:''),symbol:asset.wkn||asset.symbol,uri:'https://avis.land/exchange/converter/records/'+record.id+'/metadata.json',
  fields:tokenFields(asset,{supply:record.tokenSupply,currency:record.currency}),defaultFrozen:asset.transferRestriction==='KYC_ALLOWLIST_ONLY',baseUnits:t?.baseUnits};
 if(t?.program!=='token-2022'||t.network!=='mainnet-beta'||t.decimals!==DECIMALS||t.mint||!terms.name||!terms.symbol||Buffer.byteLength(terms.symbol)>10||
   t.name!==terms.name||t.symbol!==terms.symbol||t.uri!==terms.uri||t.defaultFrozen!==terms.defaultFrozen||
   JSON.stringify(t.additionalMetadata)!==JSON.stringify(terms.fields)||t.volume!==String(record.tokenSupply)||!/^\d{1,20}$/.test(t.volume)||
   t.baseUnits!==String(BigInt(t.volume)*10n**BigInt(DECIMALS)))
  issueError('The token terms differ from the registered security. Prepare the holding again.',409);
 return terms;
}
function signerOf(wallet,secret){
 const signer=Keypair.fromSecretKey(Buffer.from(secret.secretKey,'base64'));
 if(signer.publicKey.toBase58()!==wallet.public_address)issueError('The selected wallet signing key does not match its registered address.');
 return signer;
}
// The same mint address as the classic issuance derives for its record.
export const mintKeyOf=(signer,id)=>Keypair.fromSeed(new Uint8Array(hkdfSync('sha256',signer.secretKey,'AVISPay rolling SPL mint v1',id,32)));
const update=(mint,authority,[field,value])=>createUpdateFieldInstruction({programId:PROGRAM,metadata:mint,updateAuthority:authority,field,value});
// A message past Solana's packet does not serialise at all (web3.js writes it into a packet-sized buffer and throws): that is
// "does not fit" too. Found before the bank owner's GENESIS conversion: a register as long as its name, issuer, registrar
// and terms address made the setup stop here instead of leaving its last fields to the issue.
const fits=(tx,signers)=>{try{return tx.serializeMessage().length+1+64*signers<=PACKET;}catch(error){if(error instanceof RangeError)return false;throw error;}};
async function preflight(chain,wire){
 const simulation=await chain.request('SOLANA','simulateTransaction',[wire,{sigVerify:true,encoding:'base64',commitment:'confirmed'}]);
 if(!simulation?.value||simulation.value.err!==null)issueError('Solana preflight declined the issuance. Check the selected wallet’s SOL for rent and transaction fees.');
}
// The token account the supply goes to: the receiving wallet's own (the institution's MetaMask, "Booking into a MetaMask
// wallet"), the signing wallet's when no other receives.
export const tokenAccountOf=(mint,owner)=>getAssociatedTokenAddressSync(new PublicKey(mint),new PublicKey(owner),false,PROGRAM).toBase58();
export async function signToken2022Setup(chain,id,terms,wallet,secret,receiver=null){
 const signer=signerOf(wallet,secret),payer=signer.publicKey,mintKey=mintKeyOf(signer,id),mint=mintKey.publicKey;
 const extensions=[ExtensionType.MetadataPointer,...(terms.defaultFrozen?[ExtensionType.DefaultAccountState]:[])],space=getMintLen(extensions);
 // Rent for the mint with every field, paid once: the issue's fields grow the account into it.
 const size=space+TYPE_SIZE+LENGTH_SIZE+pack({mint,updateAuthority:payer,name:terms.name,symbol:terms.symbol,uri:terms.uri,additionalMetadata:terms.fields}).length;
 const [rent,block]=await Promise.all([chain.request('SOLANA','getMinimumBalanceForRentExemption',[size]),chain.request('SOLANA','getLatestBlockhash',[{commitment:'finalized'}])]);
 const base=[SystemProgram.createAccount({fromPubkey:payer,newAccountPubkey:mint,space,lamports:rent,programId:PROGRAM}),
  ...(terms.defaultFrozen?[createInitializeDefaultAccountStateInstruction(mint,AccountState.Frozen,PROGRAM)]:[]),
  createInitializeMetadataPointerInstruction(mint,payer,mint,PROGRAM),
  createInitializeMint2Instruction(mint,DECIMALS,payer,payer,PROGRAM),
  createInitializeInstruction({programId:PROGRAM,metadata:mint,updateAuthority:payer,mint,mintAuthority:payer,name:terms.name,symbol:terms.symbol,uri:terms.uri})];
 let tx;
 for(let n=terms.fields.length;n>=0&&!tx;n--){
  const candidate=new Transaction({feePayer:payer,...block.value}).add(...base,...terms.fields.slice(0,n).map(f=>update(mint,payer,f)));
  if(fits(candidate,2))tx=candidate;
 }
 if(!tx)issueError('The registered token terms are too long for a Solana transaction.');
 tx.sign(signer,mintKey);
 const wire=tx.serialize().toString('base64');
 await preflight(chain,wire);
 return {mint:mint.toBase58(),account:tokenAccountOf(mint,receiver||payer),signature:bs58.encode(tx.signature),wire,height:block.value.lastValidBlockHeight};
}
export function readMint2022(info,address){
 if(!info||info.owner!==PROGRAM.toBase58()||!Array.isArray(info.data))return null;
 const state=unpackMint(new PublicKey(address),{data:Buffer.from(info.data[0],'base64'),owner:PROGRAM,lamports:info.lamports,executable:false},PROGRAM);
 const raw=getExtensionData(ExtensionType.TokenMetadata,state.tlvData);
 return {...state,metadata:raw?unpack(raw):null};
}
// The issue: the fields the mint does not carry yet, the issuer's token account (thawed where accounts start frozen) and the
// supply. It is signed only once the setup is finalized, from the mint as the chain holds it.
// The supply goes to the token account of the wallet the issuance names (wallet_address): the receiving MetaMask wallet's,
// or the signing wallet's own. The bank signs as before - it pays the account and thaws it as the mint's freeze authority.
export async function signToken2022Issue(chain,row,terms,wallet,secret){
 const signer=signerOf(wallet,secret),payer=signer.publicKey,mint=new PublicKey(row.mint),holder=row.wallet_address?new PublicKey(row.wallet_address):payer;
 const account=getAssociatedTokenAddressSync(mint,holder,false,PROGRAM);
 if(account.toBase58()!==row.token_account)issueError('Review the Solana wallet registered for this issuance.',409);
 const read=k=>chain.request('SOLANA','getAccountInfo',[k,{commitment:'finalized',encoding:'base64'}]);
 const [mintInfo,accountInfo,block]=await Promise.all([read(row.mint),read(row.token_account),chain.request('SOLANA','getLatestBlockhash',[{commitment:'finalized'}])]);
 const state=readMint2022(mintInfo?.value,row.mint),md=state?.metadata;
 if(!state||state.decimals!==DECIMALS||state.supply!==0n||!state.mintAuthority?.equals(payer)||!state.freezeAuthority?.equals(payer)||
   !md?.updateAuthority?.equals(payer)||md.name!==terms.name||md.symbol!==terms.symbol||md.uri!==terms.uri)
  issueError('The Solana mint differs from this issuance.',409);
 const written=new Map(md.additionalMetadata),held=accountInfo?.value;
 const frozen=held?unpackAccount(account,{data:Buffer.from(held.data[0],'base64'),owner:PROGRAM,lamports:held.lamports,executable:false},PROGRAM).isFrozen:terms.defaultFrozen;
 const tx=new Transaction({feePayer:payer,...block.value}).add(
  ...terms.fields.filter(([k,v])=>written.get(k)!==v).map(f=>update(mint,payer,f)),
  createAssociatedTokenAccountIdempotentInstruction(payer,account,holder,mint,PROGRAM),
  ...(frozen?[createThawAccountInstruction(account,mint,payer,[],PROGRAM)]:[]),
  createMintToCheckedInstruction(mint,account,payer,BigInt(terms.baseUnits),DECIMALS,[],PROGRAM));
 if(!fits(tx,1))issueError('The registered token terms are too long for a Solana transaction.');
 tx.sign(signer);
 const wire=tx.serialize().toString('base64');
 await preflight(chain,wire);
 return {signature:bs58.encode(tx.signature),wire,height:block.value.lastValidBlockHeight};
}
