import {hkdfSync} from 'node:crypto';
import bs58 from 'bs58';
import {Keypair,PublicKey,SystemProgram,Transaction} from '@solana/web3.js';
import {MINT_SIZE,TOKEN_PROGRAM_ID,TOKEN_2022_PROGRAM_ID,createInitializeMint2Instruction,createAssociatedTokenAccountInstruction,
 createMintToCheckedInstruction,getAssociatedTokenAddressSync} from '@solana/spl-token';
import {PROGRAM_ID as METADATA_PROGRAM,createCreateMetadataAccountV3Instruction} from '@metaplex-foundation/mpl-token-metadata';

export function issueError(message,status=422){throw Object.assign(new Error(message),{status,rollingIssue:true});}
export async function mainnet(chain){
 if(await chain.request('SOLANA','getGenesisHash')!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')issueError('The configured Solana RPC must connect to mainnet-beta.');
}
// A Token-2022 issuance (solana-token-2022.mjs) mints with the same instruction under its own program.
export const tokenProgramOf=attempt=>attempt.token_program==='token-2022'?TOKEN_2022_PROGRAM_ID:TOKEN_PROGRAM_ID;
// Recover the quantity from the signed instruction, including historical one-unit issues.
export function signedMintBaseUnits(attempt){
 const tx=Transaction.from(Buffer.from(attempt.transaction_base64,'base64')),program=tokenProgramOf(attempt);
 const instructions=tx.instructions.filter(i=>i.programId.equals(program)&&i.data.length===10&&i.data[0]===14);
 if(instructions.length!==1)issueError('Unexpected signed mint instruction.',409);
 const i=instructions[0];
 if(i.keys[0]?.pubkey.toBase58()!==attempt.mint||i.keys[1]?.pubkey.toBase58()!==attempt.token_account||i.data[9]!==6)issueError('Signed mint terms differ.',409);
 const amount=i.data.readBigUInt64LE(1);
 if(amount===0n||amount%1000000n!==0n)issueError('Invalid signed token quantity.',409);
 return amount;
}
export async function signMint(chain,record,wallet,secret){
 const t=record.solana;
 if(!t||t.network!=='mainnet-beta'||!/^\d{1,20}$/.test(t.volume)||t.decimals!==6||!/^\d{1,20}$/.test(t.baseUnits)||t.mint||
    t.uri!=='https://avis.land/exchange/converter/records/'+record.id+'/metadata.json'||
    !t.name||Buffer.byteLength(t.name)>32||!t.symbol||Buffer.byteLength(t.symbol)>10)issueError('Review the Solana token terms on this record.');
 const units=BigInt(t.baseUnits),volume=BigInt(t.volume);
 if(volume<=0n||units!==volume*1000000n||units>18446744073709551615n)issueError('Invalid Solana issuance quantity.');
 if(record.tokenSupply!==undefined&&String(record.tokenSupply)!==t.volume)issueError('Issuance must equal the calculated net token supply.');
 const signer=Keypair.fromSecretKey(Buffer.from(secret.secretKey,'base64')),payer=signer.publicKey;
 if(payer.toBase58()!==wallet.public_address)issueError('The selected wallet signing key does not match its registered address.');
 const mintKey=Keypair.fromSeed(new Uint8Array(hkdfSync('sha256',signer.secretKey,'AVISPay rolling SPL mint v1',record.id,32)));
 const mint=mintKey.publicKey,account=getAssociatedTokenAddressSync(mint,payer);
 const [metadata]=PublicKey.findProgramAddressSync([Buffer.from('metadata'),METADATA_PROGRAM.toBuffer(),mint.toBuffer()],METADATA_PROGRAM);
 const [rent,block]=await Promise.all([chain.request('SOLANA','getMinimumBalanceForRentExemption',[MINT_SIZE]),
  chain.request('SOLANA','getLatestBlockhash',[{commitment:'finalized'}])]);
 const tx=new Transaction({feePayer:payer,...block.value}).add(
  SystemProgram.createAccount({fromPubkey:payer,newAccountPubkey:mint,space:MINT_SIZE,lamports:rent,programId:TOKEN_PROGRAM_ID}),
  createInitializeMint2Instruction(mint,6,payer,payer),
  createCreateMetadataAccountV3Instruction({metadata,mint,mintAuthority:payer,payer,updateAuthority:payer},
   {createMetadataAccountArgsV3:{data:{name:t.name,symbol:t.symbol,uri:t.uri,sellerFeeBasisPoints:0,creators:null,collection:null,uses:null},isMutable:true,collectionDetails:null}}),
  createAssociatedTokenAccountInstruction(payer,account,payer,mint),
  createMintToCheckedInstruction(mint,account,payer,units,6));
 tx.sign(signer,mintKey);
 const wire=tx.serialize().toString('base64');
 const simulation=await chain.request('SOLANA','simulateTransaction',[wire,{sigVerify:true,encoding:'base64',commitment:'confirmed'}]);
 if(!simulation?.value||simulation.value.err!==null)issueError('Solana preflight declined the issuance. Check the selected wallet’s SOL for rent and transaction fees.');
 return {mint:mint.toBase58(),account:account.toBase58(),signature:bs58.encode(tx.signature),wire,height:block.value.lastValidBlockHeight};
}
// Match the complete bank-signed transaction and the token account credited in that slot.
export function mintReceipt(attempt,receipt){
 if(!receipt||receipt.meta?.err!==null||receipt.transaction?.[0]!==attempt.transaction_base64||receipt.transaction[1]!=='base64')return false;
 const tx=Transaction.from(Buffer.from(attempt.transaction_base64,'base64'));
 const keys=tx.compileMessage().accountKeys;
 return bs58.encode(tx.signature)===attempt.signature&&receipt.meta.postTokenBalances?.some(b=>
  keys[b.accountIndex]?.toBase58()===attempt.token_account&&b.owner===attempt.wallet_address&&b.mint===attempt.mint&&
  b.uiTokenAmount?.decimals===6&&b.uiTokenAmount.amount===String(signedMintBaseUnits(attempt)));
}
