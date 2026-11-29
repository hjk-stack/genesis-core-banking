import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {createBankServer} from '../server.mjs';

// The bank owner: "The page Bank.AVISpay.online must have the standard Favicon" - the AVIS Leaf exactly as avis.land serves it
// (its src/favicon.mjs), never redrawn: the same bytes, linked from every page the bank serves.
const STANDARD={'/favicon.ico':['image/x-icon','f2885e371a2e0253e09377c1c076df19db1827b417ea2a711506c21785f757c0'],
 '/favicon-32.png':['image/png','45a76bd407889aa9f8ac30cbcc9acd7eb78ec6f5befc4da11f1640300e459be7'],
 '/favicon-180.png':['image/png','b2c628c6cdf3fe29e72a8bc096a489a33f316fb0e79abc247ac3210ca7eb1898']};
const LINKS='<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png"><link rel="apple-touch-icon" href="/favicon-180.png">';

test('the bank serves the standard AVIS favicon, byte for byte as avis.land\'s, and every page links it',async()=>{
 const server=createBankServer({pool:{query:async()=>({rows:[]})},authenticate:async()=>null,secureCookies:false});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
 try{
  for(const [path,[type,digest]] of Object.entries(STANDARD)){
   const response=await fetch(base+path),bytes=Buffer.from(await response.arrayBuffer());
   assert.deepEqual([response.status,response.headers.get('content-type'),createHash('sha256').update(bytes).digest('hex')],[200,type,digest],path);
   assert.deepEqual(bytes,await readFile(new URL('../public'+path,import.meta.url)),path);
  }
  for(const page of ['/','/card-message','/fin-terminal']){
   const html=await (await fetch(base+page)).text();
   assert.equal(html.split(LINKS).length,2,page+' links the favicon once, in its head');assert.ok(html.indexOf(LINKS)<html.indexOf('</head>'),page);
  }
 }finally{await new Promise(resolve=>server.close(resolve));}
});
