import {test} from 'node:test';
import assert from 'node:assert/strict';
import {tolerantXml,buildFinMessage,blankForm} from '../public/fin-message.mjs';
import {validateFinMessage} from '../src/fin-terminal.mjs';
import {buildSessionMessage,readPeerMessage} from '../src/fin-peer.mjs';
import {connectorCredentials,NO_LOGIN} from '../src/payment-transport.mjs';

// The bank owner: "the system only accept IBAN number form a sender or receiver bank but 80% of the global bank dont have iban
// number only Account numbers", "not all the banks having BIC, remove that check. Must be optional" and "when we are in listening
// there is no logon Name or passwords. All these must be free entering fields".
const OWN='EXMPTNTTXXX',PEER='SMPLFRPPXXX',at=new Date('2026-12-01T10:00:00Z');
const transfer=(changes={})=>buildFinMessage({...blankForm(at),amount:'2500.00',debtorName:'Example Sender Ltd',debtorIban:'00123456789',
 creditorName:'Example Receiver SA',creditorIban:'4400-778899',...changes});

test('a message with no BIC at all passes its official schema, and leaves the BIC out instead of an empty one',async()=>{
 const xml=transfer({senderBic:'',receiverBic:'',debtorAgentBic:'',creditorAgentBic:''});
 assert.doesNotMatch(xml,/<BICFI>/);
 assert.match(xml,/<Othr>\s*<Id>4400-778899<\/Id>\s*<\/Othr>/);
 assert.deepEqual(await validateFinMessage(xml),{valid:true,errors:[]});
 // A BIC given is still written.
 assert.match(transfer({senderBic:OWN,receiverBic:PEER}),/<BICFI>SMPLFRPPXXX<\/BICFI>/);
});

test('another bank\'s message is read as banks write it: an account number in the IBAN element, an IBAN in groups, an empty BIC',async()=>{
 assert.equal(tolerantXml('<IBAN>4400-778899</IBAN>'),'<Othr><Id>4400-778899</Id></Othr>');
 assert.equal(tolerantXml('<doc:IBAN> de89 3704 0044 0532 0130 00 </doc:IBAN>'),'<doc:IBAN>DE89370400440532013000</doc:IBAN>');
 assert.equal(tolerantXml('<FinInstnId><BICFI></BICFI><BICFI/><BICFI> </BICFI></FinInstnId>'),'<FinInstnId></FinInstnId>');
 const foreign=transfer({senderBic:PEER,receiverBic:OWN,creditorIban:'DE89370400440532013000'}).replace('<IBAN>DE89370400440532013000</IBAN>','<IBAN>ACCT 4400 778899</IBAN>')
  .replace('<BICFI>SMPLFRPPXXX</BICFI>','<BICFI></BICFI>');
 assert.equal((await validateFinMessage(foreign)).valid,false);
 assert.deepEqual(await validateFinMessage(tolerantXml(foreign)),{valid:true,errors:[]});
});

test('a peer registered without a BIC: its messages are taken by its connection, and the bank names it by its name',async()=>{
 // Its credit transfer to the bank, naming the bank by no BIC: received.
 const incoming=transfer({senderBic:PEER,receiverBic:''});
 const read=await readPeerMessage(incoming,{localBic:OWN,peerBic:null});
 assert.deepEqual([read.status,read.to,read.transfer.creditorIban],['RECEIVED',OWN,'4400-778899']);
 // A peer registered with its BIC is still known by it.
 assert.equal((await readPeerMessage(transfer({senderBic:'OTHRFRPPXXX',receiverBic:OWN}),{localBic:OWN,peerBic:PEER})).reason,'HEADER');
 // The bank's session message to a peer without a BIC names it by its name, and passes its schema (read back by the peer's side).
 const hello=buildSessionMessage({localBic:PEER,peerBic:null,peerName:'Example Open Bank',businessMessageId:'FT20261201100000ABCD',event:'INIT',text:'HELLO',at});
 assert.match(hello,/<To><FIId><FinInstnId><Nm>Example Open Bank<\/Nm><\/FinInstnId><\/FIId><\/To>/);
 assert.deepEqual((({status,event})=>({status,event}))(await readPeerMessage(hello,{localBic:OWN,peerBic:null})),{status:'RECEIVED',event:'INIT'});
});

test('a peer registered without a login has no credentials to look up',()=>{
 assert.deepEqual(connectorCredentials(NO_LOGIN,{}),{kind:'none'});
 assert.throws(()=>connectorCredentials(null,{}),{code:'CONNECTOR_CONFIGURATION'});
});
