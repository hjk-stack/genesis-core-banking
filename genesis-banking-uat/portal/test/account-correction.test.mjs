import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import pg from 'pg';
import {migrate} from '../src/migrate.mjs';
import {AccountManagement} from '../src/account-management.mjs';

// The bank administrator books a manual correction straight onto an account's statement (the bank owner: "make the admin account
// editable ... every core bank that has as standard and must be a must"). The amount is booked onto the account, shows as a movement
// and the balance is right; the matching half sits on the internal MIGRATION_OFFSET register, as every opening balance was booked.
const admin={id:'corr-admin',username:'corr',admin:true},guest={id:'guest',admin:false};
let pool,db,bank,account;
before(async()=>{
 if(process.env.TEST_DATABASE_URL){const url=new URL(process.env.TEST_DATABASE_URL);assert.equal(url.pathname,'/avispay_ci');
  pool=new pg.Pool({connectionString:url.href});await pool.query('DROP SCHEMA IF EXISTS avis_core_v2 CASCADE');}
 else{db=new PGlite();let connections=Promise.resolve();pool={query:(...args)=>db.query(...args),connect:async()=>{
  const previous=connections;let release;connections=new Promise(resolve=>{release=resolve});await previous;
  return {query:(...args)=>db.query(...args),exec:(...args)=>db.exec(...args),release};
 }};}
 const connection=await pool.connect();try{await migrate(connection)}finally{connection.release()}
 bank=new AccountManagement(pool,{directory:{env:{}}});
 account=(await bank.openAccount(admin,{accountType:'COMMON',fullName:'AVISPay PLC',currencies:['EUR']},randomUUID())).managedAccounts[0];
});
after(async()=>{if(db)await db.close();else await pool.end();});

const balance=async id=>(await pool.query('SELECT available_balance::numeric(20,2)::text AS b FROM avis_core_v2.ledger_accounts WHERE account_id=$1',[id])).rows[0].b;

test('a bank administrator books a manual correction onto an account; it shows as a movement, the balance is right',async()=>{
 assert.equal(await balance(account.id),'0.00');
 const booked=await bank.bookCorrection(admin,{accountId:account.id,amount:'35000000.00',direction:'CREDIT',reference:'Correction 35M'},randomUUID());
 assert.deepEqual([booked.accountId,booked.direction,booked.currency,booked.reference],[account.id,'CREDIT','EUR','Correction 35M']);
 assert.equal(await balance(account.id),'35000000.00');
 // Shows as a movement on the account, named a manual correction with the operator's reference.
 const entries=(await pool.query(`SELECT e.direction,e.amount::numeric(20,2)::text AS amount,j.event_type,j.reference_id
  FROM avis_core_v2.ledger_entries e JOIN avis_core_v2.ledger_journals j USING(journal_id) WHERE e.account_id=$1`,[account.id])).rows;
 assert.deepEqual(entries,[{direction:'CREDIT',amount:'35000000.00',event_type:'MANUAL_CORRECTION',reference_id:'Correction 35M'}]);
 // The matching half sits on the internal opening/correction register, never a customer or back-office account.
 const offset=(await pool.query(`SELECT e.direction,e.amount::numeric(20,2)::text AS amount FROM avis_core_v2.ledger_entries e
  JOIN avis_core_v2.ledger_accounts a USING(account_id) WHERE a.owner_type='MIGRATION_OFFSET'`)).rows;
 assert.deepEqual(offset,[{direction:'DEBIT',amount:'35000000.00'}]);
 // A Debit correction takes it back down; booked once per idempotency key.
 await bank.bookCorrection(admin,{accountId:account.id,amount:'5000000.00',direction:'DEBIT',reference:'Give back 5M'},randomUUID());
 assert.equal(await balance(account.id),'30000000.00');
 // Admin only; the amount must be a positive figure and the entry a Credit or a Debit.
 await assert.rejects(bank.bookCorrection(guest,{accountId:account.id,amount:'1.00',direction:'CREDIT'},randomUUID()),e=>e.code==='FORBIDDEN'&&e.status===403);
 await assert.rejects(bank.bookCorrection(admin,{accountId:account.id,amount:'0.00',direction:'CREDIT'},randomUUID()),e=>e.code==='INVALID_AMOUNT');
 await assert.rejects(bank.bookCorrection(admin,{accountId:account.id,amount:'10.00',direction:'SIDEWAYS'},randomUUID()),e=>e.code==='INVALID_FIELD'&&e.field==='direction');
});
