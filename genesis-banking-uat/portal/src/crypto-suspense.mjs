import {fault} from './core.mjs';
import {cryptoLedgerAccount} from './crypto/rolling-ledger.mjs';

// The Suspense wallets (migration 073). The bank owner: "Account holders are SUSPENSE", "A suspense account has not owner", "In
// suspense are all the same as in the main scroller", "We should a reference field adding for manually a name". A Suspense wallet
// belongs to no client: it is the bank's own (AVISPay PLC's), shown as SUSPENSE - each coin's, and any named by hand (its reference) -
// with a ledger account on each blockchain under the sub-account SUSPENSE:<wallet>. Receiving and sending go by AVISPay PLC's address.
// What a conversion or a purchase books into one is a booking - for whom, how much - until a bank administrator moves it into the
// client's wallet once cleared, or takes it back ("There is no settlement then we book the common to suspense until we get clearing").
export const SUSPENSE_PREFIX='SUSPENSE:';

// The bank's own holder: AVISPay PLC, the institution (src/crypto-basket.mjs, buyer).
export async function bankHolder(db){
 const row=(await db.query(`SELECT user_id FROM avis_core_v2.sovereign_users
  WHERE account_role='INSTITUTION' AND merged_into_user_id IS NULL AND full_name='AVISPay PLC' ORDER BY user_id LIMIT 1`)).rows[0];
 if(!row)fault('CRYPTO_SUSPENSE_REQUIRED',null,409);
 return String(row.user_id);
}

// A coin's own Suspense wallet (no reference), opened the first time it is needed.
export async function defaultSuspenseWallet(db,currency,createdBy='system'){
 await db.query('INSERT INTO avis_core_v2.crypto_suspense_wallets(currency_code,created_by) VALUES($1,$2) ON CONFLICT DO NOTHING',[currency,createdBy]);
 return (await db.query('SELECT wallet_id FROM avis_core_v2.crypto_suspense_wallets WHERE currency_code=$1 AND reference IS NULL',[currency])).rows[0].wallet_id;
}

// A Suspense wallet's ledger account on a blockchain - the coin's own wallet when none is named.
export async function suspenseAccount(db,{currency,network,walletId=null,createdBy='system'}){
 const wallet=walletId||await defaultSuspenseWallet(db,currency,createdBy);
 return cryptoLedgerAccount(db,{userId:await bankHolder(db),currency,network,bucket:SUSPENSE_PREFIX+wallet,scope:'SUSPENSE'});
}

// Whether a ledger account is a Suspense wallet's.
export async function suspenseWalletOf(db,accountId){
 return (await db.query(`SELECT s.wallet_id,s.currency_code,s.reference FROM avis_core_v2.ledger_accounts l
  JOIN avis_core_v2.crypto_suspense_wallets s ON l.sub_account_code=$2||s.wallet_id
  WHERE l.account_id=$1 AND l.owner_type='USER' AND l.wallet_scope='SUSPENSE'`,[accountId,SUSPENSE_PREFIX])).rows[0]||null;
}

// What a conversion or a purchase booked into a Suspense wallet, kept until it is cleared or taken back; booked once per source.
export async function bookSuspense(db,{accountId,clientUserId=null,clientLabel=null,quantity,source,sourceRef,journalId}){
 const label=typeof clientLabel==='string'&&clientLabel.trim()?clientLabel.trim().slice(0,140):null;
 await db.query(`INSERT INTO avis_core_v2.crypto_suspense_bookings(account_id,client_user_id,client_label,quantity,source,source_ref,journal_id)
  VALUES($1,$2,$3,$4::numeric,$5,$6,$7) ON CONFLICT (source,source_ref,account_id) DO NOTHING`,
  [accountId,clientUserId,label,quantity,source,String(sourceRef),journalId]);
}

// The Suspense row's cards: every Suspense wallet on each of its blockchains, with AVISPay PLC's address there and the bookings it
// holds open (each with the client's name - the account holder's, or the name the transfer gave - and the amount).
export async function suspenseRows(db){
 return (await db.query(`SELECT l.account_id,l.user_id,'SUSPENSE' AS full_name,l.currency_code,l.network,l.wallet_scope,l.wallet_visible,
  l.available_balance::text,l.locked_balance::text,a.asset_id,a.name,a.icon_url,a.source AS asset_source,s.wallet_id,s.reference,
  d.address_id,d.public_address,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('bookingId',b.booking_id,'client',COALESCE(u.full_name,b.client_label),
    'clientUserId',b.client_user_id::text,'quantity',b.quantity::text,'source',b.source,'createdAt',b.created_at) ORDER BY b.created_at,b.booking_id)
   FROM avis_core_v2.crypto_suspense_bookings b LEFT JOIN avis_core_v2.sovereign_users u ON u.user_id=b.client_user_id
   WHERE b.account_id=l.account_id AND b.state='OPEN'),'[]'::jsonb) AS bookings
  FROM avis_core_v2.ledger_accounts l
  JOIN avis_core_v2.crypto_suspense_wallets s ON l.sub_account_code=$1||s.wallet_id
  LEFT JOIN avis_core_v2.crypto_assets a ON a.currency_code=l.currency_code
  LEFT JOIN avis_core_v2.crypto_asset_wallet_routes r ON r.user_id=l.user_id AND r.asset_id=a.asset_id AND r.network=l.network
  LEFT JOIN avis_core_v2.user_deposit_addresses d ON d.user_id=l.user_id AND d.network=l.network
   AND (d.address_id=r.address_id OR (r.address_id IS NULL AND d.is_primary))
  WHERE l.owner_type='USER' AND l.wallet_scope='SUSPENSE' AND l.network IS NOT NULL AND l.account_category='LIABILITY'
  ORDER BY a.market_rank NULLS LAST,l.currency_code,s.reference NULLS FIRST,s.wallet_id,l.network`,[SUSPENSE_PREFIX])).rows;
}

// The Suspense wallets a conversion or a purchase is booked into, by name (the FinTerminal's "+ Wallet", the Purchase window).
export async function suspenseWallets(db){
 return (await db.query(`SELECT s.wallet_id,s.currency_code,s.reference FROM avis_core_v2.crypto_suspense_wallets s
  ORDER BY s.currency_code,s.reference NULLS FIRST,s.wallet_id`)).rows;
}
