import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,generateKeyPairSync,createHash,sign} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {createBankServer} from '../server.mjs';
import {createEthNodeStatus,ETH_NODE_URL,ETH_NODE_STALE_MS,ETH_NODE_FRESH_MS} from '../src/eth-node.mjs';
import {finTerminalOwner} from './helpers/fin-example.mjs';

// The bank owner: "The address must be a dedicated URL" and "We agreed mounting that at the ISO20022 last page". The node's
// answers are made up; it is asked at its own name in the bank's network.
const NOW=Date.parse('2026-11-29T12:00:00Z'),hex=n=>'0x'+n.toString(16);
const answers=({syncing=false,block=23456789,peers=25,timestamp=NOW/1000-12}={})=>[
 {jsonrpc:'2.0',id:3,result:{number:hex(block),timestamp:hex(block?timestamp:0)}},
 {jsonrpc:'2.0',id:0,result:syncing},{jsonrpc:'2.0',id:1,result:hex(block)},{jsonrpc:'2.0',id:2,result:hex(peers)}];
function node(reply,calls=[]){
 return async(url,options)=>{
  calls.push({url,options,body:JSON.parse(options.body)});
  if(reply instanceof Error)throw reply;
  if(reply instanceof Response)return reply;
  return new Response(typeof reply==='string'?reply:JSON.stringify(reply),{status:200,headers:{'content-type':'application/json'}});
 };
}
const read=(reply,options={})=>createEthNodeStatus({fetcher:node(reply),now:()=>NOW,...options})();

test('the node is asked at its dedicated address, with read-only questions alone',async()=>{
 const calls=[];await createEthNodeStatus({fetcher:node(answers(),calls),now:()=>NOW})();
 assert.equal(ETH_NODE_URL,'http://eth-node.genesis.internal:8545');
 assert.equal(calls.length,1);assert.equal(calls[0].url,ETH_NODE_URL);
 assert.equal(calls[0].options.method,'POST');assert.equal(calls[0].options.redirect,'error');assert.ok(calls[0].options.signal);
 assert.deepEqual(calls[0].body.map(call=>[call.method,call.params]),
  [['eth_syncing',[]],['eth_blockNumber',[]],['net_peerCount',[]],['eth_getBlockByNumber',['latest',false]]]);
});

test('caught up, syncing, starting and behind are said as the node answers them',async()=>{
 const checkedAt='2026-11-29T12:00:00.000Z';
 assert.deepEqual(await read(answers()),{state:'synced',block:23456789,peers:25,latestBlockAt:'2026-11-29T11:59:48.000Z',checkedAt});
 assert.deepEqual(await read(answers({syncing:{startingBlock:'0x0',currentBlock:hex(100),highestBlock:hex(23456789)},block:100,timestamp:1663224179})),
  {state:'syncing',block:100,highest:23456789,peers:25,latestBlockAt:'2022-09-15T06:42:59.000Z',checkedAt});
 // Right after the first start: Geth up, no blocks yet.
 assert.deepEqual(await read(answers({block:0,peers:6})),{state:'starting',block:0,peers:6,latestBlockAt:null,checkedAt});
 // A node that says it is done but whose newest block is old is behind, never caught up.
 assert.equal((await read(answers({timestamp:(NOW-ETH_NODE_STALE_MS)/1000-1}))).state,'behind');
 assert.equal((await read(answers({timestamp:(NOW-ETH_NODE_STALE_MS)/1000}))).state,'synced');
});

test('a node that does not answer properly is not reachable, and nothing of its answer is passed on',async()=>{
 const unreachable={state:'unreachable',checkedAt:'2026-11-29T12:00:00.000Z'};
 for(const [name,reply] of [['no connection',new Error('example connection refused')],
  ['refused name',new Response('invalid host specified\n',{status:403})],['not JSON','example text'],['not a list',{result:'0x1'}],
  ['errors only',[0,1,2,3].map(id=>({jsonrpc:'2.0',id,error:{code:-32601,message:'example error'}}))],
  ['a number that is no number',answers().map(item=>item.id===1?{...item,result:'0xZZ'}:item)],
  ['syncing neither false nor progress',answers().map(item=>item.id===0?{...item,result:'example'}:item)],
  ['too large','['+' '.repeat(1<<20)+']']])
  assert.deepEqual(await read(reply),unreachable,name);
});

test('one answer serves every reader for 30 seconds, and readers at the same time share one question',async()=>{
 let now=NOW;const calls=[],status=createEthNodeStatus({fetcher:node(answers(),calls),now:()=>now});
 await Promise.all([status(),status(),status()]);assert.equal(calls.length,1);
 now+=29000;await status();assert.equal(calls.length,1);
 now+=2000;await status();assert.equal(calls.length,2);
});

// The bank owner: "There must be a refresh button".
test('a refresh asks the node again once the last answer is 5 seconds old; sooner, it gets that answer',async()=>{
 let now=NOW;const calls=[],status=createEthNodeStatus({fetcher:node(answers(),calls),now:()=>now});
 assert.equal(ETH_NODE_FRESH_MS,5000);
 await status();assert.equal(calls.length,1);
 now+=ETH_NODE_FRESH_MS-1;await status({fresh:true});assert.equal(calls.length,1,'within 5 seconds: the answer at hand');
 now+=1;await Promise.all([status({fresh:true}),status({fresh:true})]);assert.equal(calls.length,2,'then one new question, shared');
 now+=10000;await status();assert.equal(calls.length,2,'the half-minute readers keep their 30 seconds');
});

const {privateKey,publicKey}=generateKeyPairSync('ed25519'),kid='eth-node-test-key';
const jwks=async()=>Response.json({keys:[{...publicKey.export({format:'jwk'}),kid,alg:'Ed25519',use:'sig'}]});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function token(path,body,handler=true){
 const now=Math.floor(Date.now()/1000);
 const head=Buffer.from(JSON.stringify({alg:'Ed25519',typ:handler?'AVIS-IP-HANDLER-REQUEST+JWT':'AVIS-POS-REQUEST+JWT',kid})).toString('base64url');
 const payload=Buffer.from(JSON.stringify({iss:handler?'https://avis.land/ip-handler':'https://avis.land/checkout',aud:handler?'AVIS_BANK_IP_HANDLER_V1':'AVIS_BANK_POS_V1',
  method:'POST',path,body_sha256:sha(body),iat:now,exp:now+50,jti:sha(randomUUID())})).toString('base64url');
 return (handler?'Ip-JWS ':'Pos-JWS ')+head+'.'+payload+'.'+sign(null,Buffer.from(head+'.'+payload),privateKey).toString('base64url');
}
let pool,db;
before(async()=>{
 if(process.env.TEST_DATABASE_URL){const url=new URL(process.env.TEST_DATABASE_URL);assert.equal(url.pathname,'/avispay_ci');
  pool=new pg.Pool({connectionString:url.href});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();let connections=Promise.resolve();pool={query:(...args)=>db.query(...args),connect:async()=>{
  const previous=connections;let release;connections=new Promise(resolve=>{release=resolve});await previous;
  return {query:(...args)=>db.query(...args),exec:(...args)=>db.exec(...args),release};
 }};}
 const connection=await pool.connect();try{await migrate(connection)}finally{connection.release()}
});
after(async()=>{if(db)await db.close();else await pool.end()});

// The bank owner: "We agreed mounting that at the ISO20022 last page" - the FinTerminal's own users read the node there; avis.land's
// IP handler, the wrong place, no longer can.
test('the FinTerminal\'s last page reads the node for its own users alone, and the IP handler no longer does',async()=>{
 const admin={id:'eth-node-admin',username:'eth-node-admin',admin:true},servers=[];
 async function bank(person){
  const server=createBankServer({pool,authenticate:async()=>admin,finTerminalAccess:async()=>person,secureCookies:false,
   transferOptions:{ipHandlerServiceFetcher:jwks,posServiceFetcher:jwks,ethNode:{fetcher:node(answers()),now:()=>NOW}}});
  servers.push(server);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
  const login=await fetch(base+'/api/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username:admin.username,password:'fixture'})});
  assert.equal(login.status,200);return {base,cookie:login.headers.get('set-cookie').split(';')[0]};
 }
 try{
  const {base,cookie}=await bank(finTerminalOwner),read=headers=>fetch(base+'/api/fin-terminal/node',{headers});
  assert.ok([401,403].includes((await read({})).status),'not signed in');
  const answer=await read({cookie});assert.equal(answer.status,200);
  assert.deepEqual(await answer.json(),{node:{state:'synced',block:23456789,peers:25,latestBlockAt:'2026-11-29T11:59:48.000Z',checkedAt:'2026-11-29T12:00:00.000Z'}});
  const script=await fetch(base+'/fin-node.mjs');assert.equal(script.status,200);assert.match(await script.text(),/export function createFinNode/);
  const artwork=await fetch(base+'/fin-node-art.mjs');assert.equal(artwork.status,200);assert.match(await artwork.text(),/export function createFinNodeArt/);
  // The artwork's three.js comes from the bank itself (the bank owner: "Add a 3d interactive intelligent organic artwork to the node").
  for(const file of ['/three.module.js','/three.core.js']){
   const library=await fetch(base+file);assert.equal(library.status,200,file);
   assert.match(library.headers.get('content-type'),/^text\/javascript/);assert.match(await library.text(),/Copyright 2010-\d{4} Three\.js Authors/);
  }
  const other=await bank({...finTerminalOwner,finTerminal:false});
  assert.equal((await fetch(other.base+'/api/fin-terminal/node',{headers:{cookie:other.cookie}})).status,403,'a bank administrator without FinTerminal access');
  const path='/api/services/checkout-ip/nodeStatus',body=Buffer.from('{}');
  const signed=await fetch(base+path,{method:'POST',headers:{'content-type':'application/json',authorization:token(path,body)},body});
  assert.notEqual(signed.status,200,'avis.land\'s IP handler reads no node any more');
 }finally{for(const server of servers)await new Promise(resolve=>server.close(resolve));}
});

// The bank owner: "There must be a refresh button".
test('the FinTerminal\'s ↻ reads the node at once through the same route, at most once in 5 seconds',async()=>{
 let now=NOW;const calls=[],admin={id:'eth-node-admin',username:'eth-node-admin',admin:true};
 const server=createBankServer({pool,authenticate:async()=>admin,finTerminalAccess:async()=>finTerminalOwner,secureCookies:false,
  transferOptions:{ethNode:{fetcher:node(answers(),calls),now:()=>now}}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
 try{
  const login=await fetch(base+'/api/login',{method:'POST',headers:{origin:base,'content-type':'application/json'},body:JSON.stringify({username:admin.username,password:'fixture'})});
  assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
  const read=async query=>{const answer=await fetch(base+'/api/fin-terminal/node'+query,{headers:{cookie}});assert.equal(answer.status,200);return (await answer.json()).node;};
  assert.equal((await read('')).state,'synced');assert.equal(calls.length,1);
  now+=6000;await read('');assert.equal(calls.length,1,'the half-minute reading');
  assert.equal((await read('?fresh=1')).checkedAt,new Date(now).toISOString());assert.equal(calls.length,2,'↻ asks the node at once');
  await read('?fresh=1');assert.equal(calls.length,2,'a second tap within 5 seconds gets that answer');
  assert.ok([401,403].includes((await fetch(base+'/api/fin-terminal/node?fresh=1')).status),'never without the bank\'s sign-in');
 }finally{await new Promise(resolve=>server.close(resolve));}
});
