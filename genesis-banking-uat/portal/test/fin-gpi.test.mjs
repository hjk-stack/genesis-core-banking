import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildFinMessage,blankForm} from '../public/fin-message.mjs';
import {readPeerMessage,buildPaymentStatus,FinPeers} from '../src/fin-peer.mjs';
import {readMt,mt103Form} from '../src/fin-mt.mjs';

// The bank owner: "must be accepting receiving GPI" - all three: a SWIFT MT103 with its gpi reference (UETR), an ISO 20022 pacs.008
// gpi, and the gpi status messages (pacs.002, MT199/MT299).
const OWN='EXMPTNTTXXX',PEER='SMPLFRPPXXX',UETR='eb6305c9-1f7f-49de-aed0-16487c27b42d',at=new Date('2026-12-01T10:00:00Z');
const mt103=(sender='SMPLFRPPAXXX')=>`{1:F01${sender}0000000000}{2:I103EXMPTNTTXXXXN}{3:{108:REF1}{121:${UETR}}}{4:
:20:REF20261201A
:23B:CRED
:32A:261201EUR2500,50
:50K:/0012345678
EXAMPLE SENDER LTD
1 EXAMPLE STREET
:52A:SMPLFRPPXXX
:57A:EXMPTNTTXXX
:59:/4400-778899
EXAMPLE RECEIVER SA
:70:INVOICE 42
:71A:OUR
-}`;
const mt199=`{1:F01SMPLFRPPAXXX0000000000}{2:I199EXMPTNTTXXXXN}{3:{121:${UETR}}}{4:
:20:STATUS1
:21:REF20261201A
:79://2612011030+0100
//ACCC
//EUR2500,50
-}`;

test('a SWIFT MT103 with its gpi reference is taken as the credit transfer it is (its pacs.008)',async()=>{
 const mt=readMt(mt103());
 assert.deepEqual([mt.type,mt.senderBic,mt.receiverBic,mt.uetr,mt.reference],['103',PEER,OWN,UETR,'REF20261201A']);
 const form=mt103Form(mt,at);
 assert.deepEqual([form.amount,form.currency,form.valueDate,form.debtorIban,form.debtorName,form.creditorIban,form.creditorName,form.chargeBearer,form.unstructuredRemittance],
  ['2500.50','EUR','2026-12-01','0012345678','EXAMPLE SENDER LTD','4400-778899','EXAMPLE RECEIVER SA','DEBT','INVOICE 42']);
 const read=await readPeerMessage(mt103(),{localBic:OWN,peerBic:PEER});
 assert.deepEqual([read.status,read.type,read.to,read.text,read.transfer.uetr,read.transfer.creditorIban],['RECEIVED','pacs.008.001.08',OWN,'RECEIVED MT103 2500.50 EUR',UETR,'4400-778899']);
 // From another bank than the peer's own: refused for its header.
 assert.equal((await readPeerMessage(mt103('OTHRFRPPAXXX'),{localBic:OWN,peerBic:PEER})).reason,'HEADER');
});

test('an ISO 20022 pacs.008 gpi (service level G001, UETR) is taken',async()=>{
 const xml=buildFinMessage({...blankForm(at),uetr:UETR,senderBic:PEER,receiverBic:OWN,amount:'100.00',debtorName:'Example Sender Ltd',debtorIban:'0012345678',
  creditorName:'Example Receiver SA',creditorIban:'4400-778899'}).replace('<Cd>URGP</Cd>','<Cd>G001</Cd>');
 assert.match(xml,/<Cd>G001<\/Cd>/);
 const read=await readPeerMessage(xml,{localBic:OWN,peerBic:PEER});
 assert.deepEqual([read.status,read.transfer.uetr],['RECEIVED',UETR]);
});

test('a gpi status - pacs.002 or MT199 - is taken with its UETR and status, and acknowledged',async()=>{
 const report=buildPaymentStatus({localBic:PEER,peerBic:OWN,businessMessageId:'FT20261201100000STAT',at,original:'FT20261201095900ORIG',endToEndId:'REF20261201A',uetr:UETR,status:'ACSP'});
 const read=await readPeerMessage(report,{localBic:OWN,peerBic:PEER});
 assert.deepEqual([read.status,read.gpi,read.code,read.parameters,read.text],['RECEIVED',true,'ACSP',[UETR],'GPI STATUS ACSP '+UETR]);
 const status=await readPeerMessage(mt199,{localBic:OWN,peerBic:PEER});
 assert.deepEqual([status.status,status.type,status.code,status.parameters],['RECEIVED','MT199','ACCC',[UETR]]);
 // The bank keeps it as it came and answers with its acknowledgement, which passes its schema.
 const kept=[],peerRow={profile_id:'FIN_EXAMPLE_PEER',protocol:'IP_TO_IP',display_name:'Example Peer Bank',endpoint_url:'tls://127.0.0.1:8443',credential_reference:'NONE',
  local_bic:OWN,peer_bic:PEER,cash_account_id:null,currency_code:null};
 const client={query:async(sql,params)=>{kept.push([sql,params]);return {rows:[]};},release(){}};
 const pool={query:async sql=>({rows:sql.includes('bank_connector_profiles p JOIN')?[peerRow]:[]}),connect:async()=>client};
 const peers=new FinPeers(pool,{terminal:{},access:{},vault:{}});
 const {answer}=await peers.receive('FIN_EXAMPLE_PEER',mt199);
 assert.match(answer,/<EvtCd>ACKN<\/EvtCd>/);assert.match(answer,new RegExp('<EvtDesc>GPI STATUS ACCC RECEIVED '+UETR+'</EvtDesc>'));
 const incoming=kept.find(([sql])=>sql.includes("'IN'"))[1];
 assert.deepEqual([incoming[2],incoming[4],incoming[5],incoming[7],incoming[9]],['MT199','ACCC',[UETR],'RECEIVED',mt199]);
});
