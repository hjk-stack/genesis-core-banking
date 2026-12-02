import https from 'node:https';
import tls from 'node:tls';
import net,{isIP} from 'node:net';
import {Client as SshClient} from 'ssh2';
import {createHash,createHmac,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto';
import {fault} from './core.mjs';
import {VAULT_REFERENCE,peerLogin} from './peer-vault.mjs';
const hash=v=>createHash('sha256').update(v).digest('hex');
const canonical=(method,path,time,nonce,body)=>[method,path,time,nonce,hash(body)].join('\n');
// A connector's credentials are the bank's Azure settings (AVIS_CONNECTOR_*): a certificate and key and a shared secret. A peer
// server registered in the FinTerminal has its login in Azure Key Vault (src/peer-vault.mjs) - the bank owner chose "Both": a
// certificate login (the certificate and key the bank shows, the peer's own issuer, a shared secret where requests are signed), or
// the user name and password the peer bank gave.
// A peer server registered without a login (the bank owner: logins are "free entering fields"): known by its IP address alone.
export const NO_LOGIN='NONE';
export function connectorCredentials(reference,env=process.env){
 if(reference===NO_LOGIN)return {kind:'none'};
 const vaulted=VAULT_REFERENCE.exec(reference||'');
 if(vaulted){
  const login=peerLogin(vaulted[1]);
  if(login?.kind==='certificate'&&typeof login.cert==='string'&&typeof login.key==='string'&&(login.hmacSecret===undefined||typeof login.hmacSecret==='string'&&Buffer.byteLength(login.hmacSecret)>=32))return login;
  if(login?.kind==='password'&&typeof login.user==='string'&&typeof login.password==='string'&&(login.user||login.password))return login;
  if(login?.kind==='none')return login;
  fault('CONNECTOR_CONFIGURATION',null,503);
 }
 if(!/^AVIS_CONNECTOR_[A-Z0-9_]+$/.test(reference||''))fault('CONNECTOR_CONFIGURATION',null,503);
 let credentials;try{credentials=JSON.parse(env[reference]);}catch{fault('CONNECTOR_CONFIGURATION',null,503);}
 if(typeof credentials.hmacSecret!=='string'||Buffer.byteLength(credentials.hmacSecret)<32||!credentials.cert||!credentials.key)fault('CONNECTOR_CONFIGURATION',null,503);
 return credentials;
}
export function signRequest(method,path,body,secret,time=String(Date.now()),nonce=randomBytes(24).toString('hex')){
 return {'x-avis-time':time,'x-avis-nonce':nonce,'x-avis-signature':createHmac('sha256',secret).update(canonical(method,path,time,nonce,body)).digest('hex')};
}
export async function authenticateMessage(pool,profileId,method,path,body,headers,secret,now=Date.now()){
 // A connector without a shared secret signs nothing: nothing it sends here is taken.
 if(typeof secret!=='string'||!secret)fault('MESSAGE_AUTHENTICATION',null,401);
 const time=headers['x-avis-time'],nonce=headers['x-avis-nonce'],signature=headers['x-avis-signature'];
 if(!/^\d{13}$/.test(time||'')||Math.abs(now-Number(time))>120000||!/^[0-9a-f]{48}$/.test(nonce||'')||!/^[0-9a-f]{64}$/.test(signature||''))fault('MESSAGE_AUTHENTICATION',null,401);
 const expected=signRequest(method,path,body,secret,time,nonce)['x-avis-signature'];
 if(!timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(expected,'hex')))fault('MESSAGE_AUTHENTICATION',null,401);
 await pool.query('DELETE FROM avis_core_v2.connector_nonces WHERE expires_at<now()');
 const r=await pool.query(`INSERT INTO avis_core_v2.connector_nonces(profile_id,nonce,expires_at) VALUES($1,$2,now()+interval '5 minutes') ON CONFLICT DO NOTHING RETURNING nonce`,[profileId,nonce]);
 if(!r.rows.length)fault('MESSAGE_REPLAY',null,409);
}
export function frame(payload){const data=Buffer.from(payload);if(!data.length||data.length>65535)fault('MESSAGE_LENGTH');const out=Buffer.alloc(data.length+2);out.writeUInt16BE(data.length);data.copy(out,2);return out;}
// A connection may ask for a newer TLS than the payment server's own minimum: the FinTerminal's peers speak TLS 1.3 only.
export async function sendBankMessage(profile,body,credentials,{minVersion='TLSv1.2',anyCertificate=false}={}){
 const url=new URL(profile.endpoint_url),host=url.hostname.replace(/^\[|\]$/g,''),password=credentials.kind==='password';
 // A server known by its IP address is checked against that address: RFC 6066 gives a server name to a host name only.
 // anyCertificate (the FinTerminal's peers): the bank owner, after a peer bank's server was refused for the name in its certificate
 // (ERR_TLS_CERT_ALTNAME_INVALID) - "remove that": the peer's certificate is taken as it is; the connection stays encrypted.
 const tlsOptions={...(credentials.cert&&credentials.key?{cert:credentials.cert,key:credentials.key}:{}),ca:credentials.ca||undefined,minVersion,rejectUnauthorized:!anyCertificate,...(isIP(host)?{}:{servername:host})};
 if(url.protocol==='https:')return new Promise((resolve,reject)=>{
  // The user name and password a peer bank gave go as HTTP Basic authentication (RFC 7617); a shared secret signs the request.
  const headers={'content-type':'application/xml','content-length':Buffer.byteLength(body),...(credentials.hmacSecret?signRequest('POST',url.pathname+url.search,body,credentials.hmacSecret):{}),
   ...(password?{authorization:'Basic '+Buffer.from(credentials.user+':'+credentials.password).toString('base64')}:{})};
  const req=https.request(url,{...tlsOptions,method:'POST',headers},res=>{
   const parts=[];let size=0;
   res.on('data',chunk=>{size+=chunk.length;if(size>65535)req.destroy(new Error('RESPONSE_TOO_LARGE'));else parts.push(chunk);});
   res.on('end',()=>{if(res.statusCode<200||res.statusCode>=300)return reject(new Error('BANK_HTTP_'+res.statusCode));resolve(Buffer.concat(parts).toString('utf8'));});res.on('error',reject);
  });const deadline=setTimeout(()=>req.destroy(new Error('BANK_TIMEOUT')),15000);req.once('close',()=>clearTimeout(deadline));req.setTimeout(15000,()=>req.destroy(new Error('BANK_TIMEOUT')));req.on('error',reject);req.end(body);
 });
 // Over TLS the bank shows its certificate where it has one for the peer; a user name and password have no place in the frames.
 if(url.protocol!=='tls:')fault('CONNECTOR_CONFIGURATION');
 return exchangeFrames(tls.connect({...tlsOptions,host,port:Number(url.port||443)}),'secureConnect',body);
}
// One framed message out and its framed answer back (two bytes of length, then the message), over TLS or - plain IP - without it. A
// server answering with HTTP is an HTTPS server, not a framed one (PEER_SPEAKS_HTTP): what it took was never a message.
function exchangeFrames(socket,ready,body){
 return new Promise((resolve,reject)=>{
  let received=Buffer.alloc(0),finished=false;
  const deadline=setTimeout(()=>socket.destroy(new Error('BANK_TIMEOUT')),15000);socket.once('close',()=>clearTimeout(deadline));
  socket.setTimeout(15000,()=>socket.destroy(new Error('BANK_TIMEOUT')));
  socket.on(ready,()=>socket.write(frame(body)));
  socket.on('data',chunk=>{received=Buffer.concat([received,chunk]);
   if(received.length>=5&&received.subarray(0,5).toString('latin1')==='HTTP/')return socket.destroy(Object.assign(new Error('PEER_SPEAKS_HTTP'),{code:'PEER_SPEAKS_HTTP'}));
   if(received.length>65537)return socket.destroy(new Error('RESPONSE_TOO_LARGE'));if(received.length<2)return;const size=received.readUInt16BE();if(!size||received.length>size+2)return socket.destroy(new Error('INVALID_FRAME'));if(received.length===size+2){finished=true;resolve(received.subarray(2).toString('utf8'));socket.end();}});
  socket.on('error',reject);socket.on('end',()=>{if(!finished)reject(new Error('INCOMPLETE_BANK_RESPONSE'));});
 });
}
// The bank owner: "when there is a IP address then the system must find the way supporting the connection" - "Yes SSH". What a peer's
// address answers, found before anything is sent: an SSH server speaks first ("SSH-"); a TLS server answers a TLS hello (its alert
// too: it speaks TLS); anything else - quiet, or plain bytes back - takes plain IP.
export function probePeer(host,port,{banner=400,timeout=3000}={}){
 return new Promise(resolve=>{
  const socket=net.connect({host,port});let settled=false,wait=null;
  const done=kind=>{if(settled)return;settled=true;clearTimeout(wait);socket.destroy();resolve(kind);};
  socket.setTimeout(timeout,()=>done('UNREACHABLE'));socket.once('error',()=>done('UNREACHABLE'));
  socket.once('data',chunk=>done(chunk.toString('latin1').startsWith('SSH-')?'SSH':'PLAIN'));
  socket.once('connect',()=>{wait=setTimeout(()=>{if(settled)return;settled=true;socket.destroy();tlsHello(host,port,timeout).then(resolve);},banner);});
 });
}
function tlsHello(host,port,timeout){
 return new Promise(resolve=>{
  const socket=tls.connect({host,port,rejectUnauthorized:false,...(isIP(host)?{}:{servername:host})});let settled=false;
  const done=kind=>{if(!settled){settled=true;socket.destroy();resolve(kind);}};
  socket.setTimeout(timeout,()=>done('PLAIN'));socket.once('secureConnect',()=>done('TLS'));
  socket.once('error',error=>done(/^ERR_SSL_(?!WRONG_VERSION_NUMBER)/.test(error?.code||'')||/alert/i.test(error?.message||'')?'TLS':'PLAIN'));
 });
}
// A FinTerminal peer's message over the way its address answers: SSH (SFTP); its registered TLS or HTTPS - an HTTP server reached as a
// framed one is reached again over HTTPS; or plain IP, never for a peer registered with its issuer or a certificate login (no way down
// from TLS for a peer known by its certificate).
// Without a port (the bank owner: "I dont know the port") the bank tries the usual ones - TLS and HTTPS, TLS's other port, SSH - and
// takes the first that answers.
export const USUAL_PORTS=[443,8443,22];
export async function sendPeerMessage(profile,body,credentials,options={},{probe=probePeer,send=sendBankMessage,sftp=sendOverSftp,plain=sendPlain}={}){
 if(!profile.endpoint_url)throw Object.assign(new Error('BANK_UNREACHABLE'),{code:'BANK_UNREACHABLE'});
 const url=new URL(profile.endpoint_url),host=url.hostname.replace(/^\[|\]$/g,'');
 // A connection the peer was registered for is taken as chosen (SSH, plain IP, HTTPS); otherwise - TLS or a FIN format - the bank
 // finds it by how the peer answers.
 const chosen={'ssh:':'SSH','tcp:':'PLAIN','https:':'HTTPS'}[url.protocol]||null;
 if(url.protocol==='fin:'||url.protocol==='fin-stp:')url.protocol='tls:';
 let port=Number(url.port)||{SSH:22,HTTPS:443}[chosen]||0,found=chosen;
 if(!port){
  const answers=await Promise.all(USUAL_PORTS.map(usual=>probe(host,usual))),first=Math.max(0,answers.findIndex(answer=>answer!=='UNREACHABLE'));
  [port,found]=[USUAL_PORTS[first],chosen||answers[first]];
 }else if(!found)found=await probe(host,port);
 url.port=String(port);
 if(found==='SSH')return sftp(url,body,credentials);
 if(found==='PLAIN'&&(chosen==='PLAIN'||!credentials.ca&&!credentials.cert))return plain(host,port,body);
 try{return await send({...profile,endpoint_url:url.href},body,credentials,options);}
 catch(error){
  if(error?.code!=='PEER_SPEAKS_HTTP')throw error;
  return send({...profile,endpoint_url:'https://'+url.host+'/'},body,credentials,options);
 }
}
export function sendPlain(host,port,body){return exchangeFrames(net.connect({host,port}),'connect',body);}
// Over SSH the message is put as a file on the peer's server (SFTP): in the folder its address names, its business message id the
// file's name, with the user name and password the peer gave. SFTP has no answer of its own: the peer's status comes on the listening
// port. The peer's host key is taken as it is shown.
export function sendOverSftp(url,body,credentials,{timeout=15000}={}){
 const host=url.hostname.replace(/^\[|\]$/g,''),port=Number(url.port||22),folder=decodeURIComponent(url.pathname||'').replace(/\/+$/,'');
 const name=(/<BizMsgIdr>([A-Za-z0-9._-]{1,35})<\/BizMsgIdr>/.exec(body)?.[1]||'message-'+Date.now())+'.xml';
 return new Promise((resolve,reject)=>{
  const client=new SshClient();let settled=false;
  const finish=(error,value)=>{if(settled)return;settled=true;clearTimeout(deadline);client.end();error?reject(error):resolve(value);};
  const deadline=setTimeout(()=>finish(Object.assign(new Error('BANK_TIMEOUT'),{code:'BANK_TIMEOUT'})),timeout);
  client.on('ready',()=>client.sftp((error,sftp)=>{
   if(error)return finish(error);
   const stream=sftp.createWriteStream((folder?folder+'/':'')+name);
   stream.on('error',finish);stream.on('close',()=>finish(null,null));stream.end(body);
  }));
  client.on('error',finish);
  client.connect({host,port,username:credentials.user||'anonymous',...(credentials.password?{password:credentials.password}:{}),readyTimeout:timeout,hostVerifier:()=>true});
 });
}
const recoverable = "o.status<>'ACKNOWLEDGED' AND (t.iso_status IN ('ACCC','RJCT') OR (o.status='SENDING' AND (o.lease_until IS NULL OR o.lease_until<=now())))";
export async function recoverPaymentDeliveries(server,actor) {
 if(!actor?.admin||!actor.id)fault('FORBIDDEN',null,403);
 const pending=await server.pool.query('SELECT 1 FROM avis_core_v2.payment_outbox o JOIN avis_core_v2.interbank_ip_transfers t USING(transfer_id) WHERE '+recoverable+' LIMIT 1');
 if(!pending.rows.length)return {recovered:0};
 return server.operation(actor,'RECOVER_PAYMENT_DELIVERIES',{},'recovery:'+randomUUID(),async db=>{
  const result=await db.query("WITH recover AS (SELECT o.transfer_id,t.iso_status FROM avis_core_v2.payment_outbox o JOIN avis_core_v2.interbank_ip_transfers t USING(transfer_id) WHERE "+recoverable+" ORDER BY o.transfer_id LIMIT 100 FOR UPDATE OF o SKIP LOCKED) UPDATE avis_core_v2.payment_outbox o SET status=CASE WHEN r.iso_status IN ('ACCC','RJCT') THEN 'ACKNOWLEDGED' ELSE 'UNCERTAIN' END,lease_until=NULL,last_error_code=CASE WHEN r.iso_status IN ('ACCC','RJCT') THEN NULL ELSE 'DELIVERY_LEASE_EXPIRED' END,updated_at=now() FROM recover r WHERE o.transfer_id=r.transfer_id RETURNING o.transfer_id,o.status");
  return {recovered:result.rows.length,deliveries:result.rows};
 });
}
export const bankRouteSnapshot=p=>({profileId:p.profile_id,endpoint:p.endpoint_url,cashAccountId:p.cash_account_id,
 localBic:p.local_bic,peerBic:p.peer_bic,credentialReference:p.credential_reference});
async function checkReviewedRoute(db,transfer,profile){
 const request=(await db.query('SELECT route_snapshot FROM avis_core_v2.payment_requests WHERE transfer_id=$1',[transfer.transfer_id])).rows[0];
 if(request){const current=bankRouteSnapshot(profile);if(!request.route_snapshot||!Object.keys(current).every(k=>current[k]===request.route_snapshot[k]))fault('PAYMENT_REVIEW_CHANGED','review',409);}
}
export async function dispatchPayment(server,actor,input,key,{send=sendBankMessage,credentials=connectorCredentials}={}) {
 await recoverPaymentDeliveries(server,actor);
 // Claim once. A lost response is resolved by authenticated bank evidence, never a blind resend.
 const claim=await server.operation(actor,'DISPATCH_PAYMENT',input,key,async db=>{
  const t=(await db.query('SELECT * FROM avis_core_v2.interbank_ip_transfers WHERE transfer_id=$1 FOR UPDATE',[input.transferId])).rows[0];
  if(!t||t.direction!=='OUTBOUND')fault('TRANSFER_NOT_FOUND','transferId');
  if(['ACCC','RJCT'].includes(t.iso_status))fault('TRANSFER_ALREADY_CLOSED','transferId');
  const p=await server.profile(db,t.profile_id);await checkReviewedRoute(db,t,p);credentials(p.credential_reference);
  const outbox=(await db.query("UPDATE avis_core_v2.payment_outbox SET status='SENDING',attempts=attempts+1,lease_until=now()+interval '1 minute',updated_at=now() WHERE transfer_id=$1 AND status='QUEUED' RETURNING transfer_id",[t.transfer_id])).rows[0];
  if(!outbox)fault('PAYMENT_ALREADY_DISPATCHED','transferId',409);
  return {id:t.transfer_id,claimed:true};
 });
 const taken=await server.pool.query("UPDATE avis_core_v2.payment_outbox SET last_error_code='DELIVERY_STARTED' WHERE transfer_id=$1 AND status='SENDING' AND lease_until>now() AND last_error_code IS NULL RETURNING content",[claim.id]);
 if(!taken.rows.length) {
  const outbox=(await server.pool.query('SELECT status FROM avis_core_v2.payment_outbox WHERE transfer_id=$1',[claim.id])).rows[0];
  return {id:claim.id,delivery:outbox.status};
 }
 try {
  const t=(await server.pool.query('SELECT * FROM avis_core_v2.interbank_ip_transfers WHERE transfer_id=$1',[claim.id])).rows[0],p=await server.profile(server.pool,t.profile_id);
  await checkReviewedRoute(server.pool,t,p);
  const xml=await send(p,taken.rows[0].content,credentials(p.credential_reference));
  const {readIso20022}=await import('./iso20022.mjs');const result=await readIso20022(xml);
  if(result.type!=='pacs.002.001.10'||result.uetr!==t.uetr)fault('BANK_RESPONSE_CORRELATION');
  const received=await server.receive(p.profile_id,xml);
  await server.pool.query("UPDATE avis_core_v2.payment_outbox SET status='ACKNOWLEDGED',lease_until=NULL,last_error_code=NULL,updated_at=now() WHERE transfer_id=$1",[claim.id]);
  return {...received,delivery:'ACKNOWLEDGED'};
 } catch(e) {
  const diagnostic=/^[A-Z0-9_]{1,64}$/.test(e.code||e.message||'')?(e.code||e.message):'BANK_DELIVERY_ERROR';
  // An authenticated callback may already have settled while this request lost its response.
  await server.pool.query("UPDATE avis_core_v2.payment_outbox SET status='UNCERTAIN',lease_until=NULL,last_error_code=$2,updated_at=now() WHERE transfer_id=$1 AND status<>'ACKNOWLEDGED'",[claim.id,diagnostic]);
  const state=(await server.pool.query('SELECT o.status AS delivery,t.iso_status AS status FROM avis_core_v2.payment_outbox o JOIN avis_core_v2.interbank_ip_transfers t USING(transfer_id) WHERE transfer_id=$1',[claim.id])).rows[0];
  return {id:claim.id,...state};
 }
}
