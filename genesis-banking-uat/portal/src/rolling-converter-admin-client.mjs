import {randomUUID} from 'node:crypto';
import {CONVERTER_WEB_ORIGIN,CONVERTER_ADMIN_PREFIX,converterAdminRoute,converterBody,signConverterRequest} from './rolling-converter-service-auth.mjs';
import {portfolioConverterAssets,portfolioSnapshot,portfolioSources} from './rolling-converter-portfolio-source.mjs';
import {OPEN_ISSUANCE} from './rolling-converter-solana.mjs';
export const BANK_CONVERTER_PREFIX='/api/crypto/rolling-converter';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid=(status,message)=>({status,data:{code:'ROLLING_CONVERTER_REQUEST',message}});
// "The haircut is to be registered in the left side of the converter", "The standard haircuts must be ... from a list": one of
// the asset classes' standard haircuts, picked for each conversion, written as the converter's record writes it ("10.00").
export const STANDARD_HAIRCUTS=Object.freeze(['1','5','10','15','20','25','30','40','55']);
export function haircutText(raw){
 const match=/^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(String(raw??'').trim());
 const bps=match?Number(match[1])*100+Number((match[2]||'').padEnd(2,'0')):NaN;
 return bps%100===0&&STANDARD_HAIRCUTS.includes(String(bps/100))?bps/100+'.00':null;
}
const HAIRCUT='Pick one of the standard haircuts.';
export function legacyConversionAction(action){return ['HUB','DEPLOY','CAP','MINT'].includes(action);}
export function createRollingConverterAdminClient({env=process.env,fetcher=fetch,booking,readInstitution,readWallet,createWallet,readBalances,readReceiver,saveReceiver,readPositions=async()=>{throw Error('Portfolio source is not configured');},readTreasury=async()=>{throw Error('Treasury source is not configured');}}={}){
 async function upstreamRequest({method,upstream,actor,body,idempotencyKey,timeoutMs=20000}){
  try{
   const raw=converterBody(method,body);
   if(Buffer.byteLength(raw)>16384)return invalid(413,'Converter request is too large.');
   const authorization=signConverterRequest({method,path:upstream,body,actor:actor.id,env,...(method==='POST'?{nonce:idempotencyKey}:{})});
   const response=await fetcher(CONVERTER_WEB_ORIGIN+upstream,{method,headers:{accept:'application/json',authorization,...(method==='POST'?{'content-type':'application/json'}:{})},...(method==='POST'?{body:raw}:{}),redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
   const reader=response.body?.getReader();
   if(!reader)return invalid(502,'The converter did not return a response.');
   const chunks=[];let size=0;
   try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>2*1024*1024){await reader.cancel();return invalid(502,'The converter response is too large.');}chunks.push(Buffer.from(value));}}
   finally{reader.releaseLock();}
   const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(!response.ok)return invalid([400,403,404,409,413,422].includes(response.status)?response.status:502,typeof data?.error==='string'?data.error.slice(0,300):'The converter request could not be completed.');
   if(!data||typeof data!=='object'||Array.isArray(data))return invalid(502,'The converter response could not be read.');
   return {status:response.status,data};
  }catch(e){return invalid(502,'The converter connection could not be completed: '+(e?.message||'unknown').slice(0,200));}
 }
 // The opening register also lists historical receipts without a portfolio position.
 // Current positions carry their receipt status from the Portfolio Management query.
 const openingReceipts=actor=>Promise.resolve().then(()=>readTreasury(actor)).catch(()=>[]);
 return async function request({method,path,actor,body,idempotencyKey,privateDesk,resume=false}){
  if(!privateDesk||!actor?.admin||actor.customerUserId)return invalid(403,'Use the rolling converter in Administration.');
  if(!path.startsWith(BANK_CONVERTER_PREFIX+'/'))return invalid(404,'Converter action not found.');
  const upstream=CONVERTER_ADMIN_PREFIX+path.slice(BANK_CONVERTER_PREFIX.length);

  if(method==='POST'&&!UUID.test(idempotencyKey||''))return invalid(400,'Converter request identity is required.');
  // Only the bank-owned confirmation invokes this route. The iframe cannot sign
  // or supply a destination. Re-read the source and signer before issuance.
  if(path===BANK_CONVERTER_PREFIX+'/convert'&&method==='POST'){
   if(!body||Object.keys(body).some(k=>!['asset','revision','address','haircut'].includes(k))||
      !/^portfolio:[a-f0-9]{64}$/.test(body.asset||'')||!/^([a-f0-9]{64})$/.test(body.revision||'')||
      !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.address||''))return invalid(422,'Review the security and its Solana receiving address.');
   // "The standard hearcuts must be ... taken before converting starts": nothing converts without one.
   const haircut=haircutText(body.haircut);
   if(!haircut)return invalid(422,HAIRCUT);
   const run=(method,suffix,input)=>request({method,path:BANK_CONVERTER_PREFIX+suffix,actor,privateDesk,body:input,resume:suffix==='/records',idempotencyKey:randomUUID()});
   // The address confirmed is the receiving wallet's: the institution's MetaMask once registered, else the signing wallet.
   const receiving=data=>data.receiver??data.wallets?.[0]?.address;
   const source=await run('GET','/wallet/'+body.asset);
   if(source.status!==200||receiving(source.data)!==body.address)return invalid(409,'The receiving wallet changed. Review the holding.');
   // The next sub-series of a holding waits for the one on its way: nothing is prepared for it before.
   if(['SETUP','SIGNED'].includes(source.data.issuanceStatus))return invalid(409,OPEN_ISSUANCE);
   const prepared=await run('POST','/records',{asset:body.asset,revision:body.revision,haircut});
   if(prepared.status!==201&&prepared.status!==200)return prepared;
   const id=prepared.data.id;
   if(!/^AVRT-\d{8}-[A-F0-9]{6}$/.test(id)||prepared.data.assetKey!==body.asset)return invalid(502,'The prepared record does not match the selected holding.');
   // A record already prepared for this holding keeps its own haircut. Never book it under another one.
   if(prepared.data.haircutPct!==haircut)return invalid(409,'This holding is prepared with a '+prepared.data.haircutPct+' % haircut. Refresh the converter.');
   const quote=await run('GET','/solana/'+id);
   if(quote.status!==200)return quote;
   if(quote.data.status!=='PREPARED')return quote;
   if(quote.data.revision!==body.revision||receiving(quote.data)!==body.address||!quote.data.wallets?.[0])return invalid(409,'Review the updated holding before booking.');
   return run('POST','/solana/'+id,{action:'issue',revision:quote.data.revision,addressId:quote.data.wallets[0].id,...(quote.data.receiver?{receiver:quote.data.receiver}:{})});
  }
  // The bank owner: "Booking into a MetaMask wallet" - the institution's MetaMask Solana address, entered once in the
  // converter (its public address only), and both wallets as Solana holds them now ("live and real connected").
  if(path===BANK_CONVERTER_PREFIX+'/receiver'&&readReceiver){
   if(method==='POST'){
    if(!saveReceiver||!body||Object.keys(body).length!==1||typeof body.address!=='string'||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.address.trim()))return invalid(422,'Enter the MetaMask wallet’s Solana address.');
    await saveReceiver(actor,body.address.trim(),idempotencyKey);
   }else if(method!=='GET')return invalid(404,'Converter action not found.');
   return {status:200,data:await readReceiver(actor)};
  }
  const positionRoute=/^\/position\/(portfolio:[0-9a-f]{64})$/.exec(path.slice(BANK_CONVERTER_PREFIX.length));
  if(positionRoute&&method==='GET'){
   const sources=portfolioSources(await readPositions(actor),await openingReceipts(actor));
   const selected=sources.find(s=>s.key===positionRoute[1])?.p;
   return selected?{status:200,data:{positionId:selected.position_id,bookingId:selected.treasury_booking_id||null}}:invalid(404,'Select a current Portfolio Management holding.');
  }
  // The holding's wallet; with a record, the wallet of that one of its tokens (each sub-series is a token of its own).
  const wallet=/^\/wallet\/(portfolio:[0-9a-f]{64})(?:\/(AVRT-\d{8}-[0-9A-F]{6}))?$/.exec(path.slice(BANK_CONVERTER_PREFIX.length));
  if(wallet&&((method==='GET'&&readWallet)||(method==='POST'&&createWallet&&!wallet[2]))){
   if(method==='POST'&&(body?.action!=='create'||Object.keys(body).length!==1))return invalid(422,'Choose a wallet action.');
   const [positions,treasury]=await Promise.all([readPositions(actor),openingReceipts(actor)]);
   const source=portfolioSources(positions,treasury).find(s=>s.key===wallet[1]);
   if(!source?.p)return invalid(404,'Select a current Portfolio Management holding.');
   return {status:200,data:method==='POST'?await createWallet(actor,source.p,idempotencyKey):{...await readWallet(source.p,wallet[2]),asset:source.key,name:source.p.name}};
  }
  const issue=/^\/solana\/(AVRT-\d{8}-[0-9A-F]{6})$/.exec(path.slice(BANK_CONVERTER_PREFIX.length));
  if(issue&&booking&&['GET','POST'].includes(method)){
   const id=issue[1],recordPath=CONVERTER_ADMIN_PREFIX+'/records/'+id;
   async function fromExchange(method,upstream,body){
    const result=await upstreamRequest({method,upstream,body,actor});
    if(result.status!==200)throw Object.assign(new Error(result.data.message),{rollingIssue:true,status:result.status});
    return result.data;
   }
   try{
    const data=await booking({id,method,actor,body,key:idempotencyKey,
     readTerms:async()=>{
      const [exported,positions,treasury]=await Promise.all([fromExchange('GET',recordPath+'/nautilus.json'),readPositions(actor),openingReceipts(actor)]);
      const record=exported.token,source=portfolioSources(positions,treasury).find(s=>s.key===record?.assetKey&&!s.unresolved);
      const metadata=Object.hasOwn(source?.p?.register_terms||{},'issuerName')?[]:(await fromExchange('GET',CONVERTER_ADMIN_PREFIX+'/assets')).metadata;
      return {record,metadata,bookingId:source?.t.booking_id,positionId:source?.p?.position_id};
     },
     publish:receipt=>fromExchange('POST',recordPath+'/receipt',receipt)});
    return {status:200,data};
   }catch(error){
    if(error.rollingIssue)return invalid(error.status,error.message);
    if(error.code==='CRYPTO_CONNECTOR')return invalid(502,'The Solana RPC did not confirm this request. Refresh the booking to check its signature.');
    throw error;
   }
  }
  if(upstream.endsWith('/receipt')||!converterAdminRoute(method,upstream))return invalid(404,'Converter action not found.');
  if(upstream===CONVERTER_ADMIN_PREFIX+'/assets'||upstream===CONVERTER_ADMIN_PREFIX+'/records'){
   const writing=method==='POST';
   if(writing&&(!body||Object.keys(body).some(k=>!['asset','revision','haircut'].includes(k))||!/^portfolio:[0-9a-f]{64}$/.test(body.asset||'')||!/^[0-9a-f]{64}$/.test(body.revision||'')))return invalid(400,'Select a current Treasury security.');
   const haircut=writing?haircutText(body.haircut):undefined;
   if(haircut===null)return invalid(400,HAIRCUT);
   try{
    const [positions,treasury]=await Promise.all([readPositions(actor),openingReceipts(actor)]);
    const selected=portfolioSources(positions,treasury).filter(s=>!writing||s.key===body.asset);
    const needsCatalogue=selected.some(({p,t})=>!t.manually_ratified&&!Object.hasOwn(p?.register_terms||{},'issuerName'));
    let metadata=[];
    if(needsCatalogue){
     const registry=await upstreamRequest({method:'GET',upstream:CONVERTER_ADMIN_PREFIX+'/assets',actor,timeoutMs:writing?20000:2000});
     metadata=registry.status===200&&Array.isArray(registry.data?.metadata)?registry.data.metadata:null;
    }
    const assets=portfolioConverterAssets(positions,metadata??[],treasury);
    if(!writing){
     if(readBalances){
      const sources=new Map(selected.filter(s=>s.p).map(s=>[s.key,s.p]));
      let balances=[];
      try{balances=await readBalances([...sources.values()].map(p=>p.position_id));}
      catch(error){console.error('Portfolio wallet balances:',error.code||error.name);}
      for(const asset of assets){
       const p=sources.get(asset.key);if(!p)continue;
       // "Let's make 50 sub 003a …b serials each 100mln": a holding's tokens, one for each sub-series issued and each with a
       // wallet card of its own, in the order they were issued; the one on its way to Solana has no wallet yet.
       asset.tokens=balances.filter(b=>b.position_id===p.position_id).map(b=>({record:b.record,name:b.name,status:b.status,mint:b.mint,
        ...(b.accountId?{currency:b.currency,allowance:b.allowance,spendable:b.spendable}:{}),...(b.holder?{holder:b.holder}:{}),...(b.external?{external:true}:{}),...(b.visible===false?{visible:false}:{})}));
       asset.deliveryTerms=p.register_terms?.deliveryTerms||'';
       asset.sellingTerms=p.register_terms?.sellingTerms||'';
      }
     }
     return {status:200,data:{assets,...(readInstitution?{institutionalWallet:await readInstitution(actor)}:{})}};
    }
    const asset=assets.find(a=>a.key===body.asset);
    if(!asset)return invalid(404,'Select a registered Treasury security.');
    if(!metadata)return invalid(502,'The instrument metadata could not be read.');
    if(!asset.linked||asset.issuanceEligible===false)return invalid(422,'Complete the selected Treasury holding details.');
    if(asset.revision!==body.revision){
     // A selector read can precede catalogue recovery. Only the same current
     // bank holding as it appeared without issuer metadata is also valid.
     const bankOnly=portfolioConverterAssets(positions,[],treasury).find(row=>row.key===asset.key);
     if(bankOnly?.revision!==body.revision)return invalid(409,'The Treasury portfolio holding changed. Refresh the asset selection.');
    }
    // The picked haircut travels in the signed snapshot; the holding's revision stays the Treasury's.
    asset.haircut=haircut;
    return upstreamRequest({method,upstream,actor,body:{portfolio:portfolioSnapshot(asset),...(resume?{resume:true}:{})},idempotencyKey});
   }catch{return invalid(502,'The Treasury securities register could not be read.');}
  }
  return upstreamRequest({method,upstream,actor,body,idempotencyKey});
 };
}
