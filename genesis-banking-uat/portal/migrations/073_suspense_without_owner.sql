-- The bank owner: "Account holders are SUSPENSE", "A suspense account has not owner", "In suspense are all the same as in the main
-- scroller", "We should a reference field adding for manually a name", and "There is no settlement then we book the common to
-- suspense until we get clearing". A Suspense wallet belongs to no client: it is the bank's own (AVISPay PLC's), shown as SUSPENSE -
-- one for each coin of the wallet scroller, and any named by hand (its reference) - with a ledger account on each of its blockchains
-- (sub-account SUSPENSE:<wallet>). What a conversion or a purchase books into one is kept as a booking - for whom, how much - until a
-- bank administrator moves it into the client's wallet once cleared, or takes it back (src/crypto-suspense.mjs).
CREATE TABLE avis_core_v2.crypto_suspense_wallets (
 wallet_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 currency_code varchar(25) NOT NULL,
 reference text CHECK (reference IS NULL OR (reference=btrim(reference) AND length(reference) BETWEEN 1 AND 80)),
 created_by text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX crypto_suspense_wallet_names ON avis_core_v2.crypto_suspense_wallets(currency_code,lower(COALESCE(reference,'')));
CREATE TABLE avis_core_v2.crypto_suspense_bookings (
 booking_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 account_id uuid NOT NULL REFERENCES avis_core_v2.ledger_accounts(account_id),
 client_user_id bigint REFERENCES avis_core_v2.sovereign_users(user_id),
 client_label text CHECK (client_label IS NULL OR length(client_label) BETWEEN 1 AND 140),
 quantity numeric(38,18) NOT NULL CHECK (quantity>0),
 source text NOT NULL CHECK (source IN ('CONVERSION','PURCHASE','CARRIED')),
 source_ref text NOT NULL,
 journal_id uuid NOT NULL REFERENCES avis_core_v2.ledger_journals(journal_id),
 state text NOT NULL DEFAULT 'OPEN' CHECK (state IN ('OPEN','CLEARED','RETURNED')),
 closed_journal_id uuid REFERENCES avis_core_v2.ledger_journals(journal_id),
 target_account_id uuid REFERENCES avis_core_v2.ledger_accounts(account_id),
 closed_by text,
 closed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (source,source_ref,account_id),
 CHECK ((state='OPEN')=(closed_journal_id IS NULL))
);
CREATE INDEX crypto_suspense_open ON avis_core_v2.crypto_suspense_bookings(account_id) WHERE state='OPEN';
DO $$
DECLARE bank bigint; c record; wallet uuid; target uuid; moved uuid;
BEGIN
 SELECT user_id INTO bank FROM avis_core_v2.sovereign_users
  WHERE account_role='INSTITUTION' AND merged_into_user_id IS NULL AND full_name='AVISPay PLC' ORDER BY user_id LIMIT 1;
 IF bank IS NULL THEN RETURN; END IF;
 -- Each coin of the wallet scroller on each of its blockchains, and each one a client's own Suspense wallet held (bank PR #167).
 FOR c IN SELECT DISTINCT currency_code,network FROM avis_core_v2.ledger_accounts
  WHERE owner_type='USER' AND network IS NOT NULL AND account_category='LIABILITY'
   AND (wallet_scope='FUNDING' AND wallet_visible IS NOT FALSE OR wallet_scope='SUSPENSE' AND sub_account_code='CRYPTO') LOOP
  INSERT INTO avis_core_v2.crypto_suspense_wallets(currency_code,created_by) VALUES(c.currency_code,'migration:073') ON CONFLICT DO NOTHING;
  SELECT wallet_id INTO STRICT wallet FROM avis_core_v2.crypto_suspense_wallets WHERE currency_code=c.currency_code AND reference IS NULL;
  INSERT INTO avis_core_v2.ledger_accounts(owner_type,user_id,sub_account_code,currency_code,network,wallet_scope,account_category)
   VALUES('USER',bank,'SUSPENSE:'||wallet,c.currency_code,c.network,'SUSPENSE','LIABILITY') ON CONFLICT DO NOTHING;
 END LOOP;
 -- What a client's own Suspense wallet holds is carried into the coin's Suspense wallet, as a booking for that client.
 FOR c IN SELECT account_id,user_id,currency_code,network,available_balance-locked_balance AS free FROM avis_core_v2.ledger_accounts
  WHERE owner_type='USER' AND wallet_scope='SUSPENSE' AND sub_account_code='CRYPTO' AND network IS NOT NULL
   AND available_balance-locked_balance>0 ORDER BY account_id LOOP
  SELECT l.account_id INTO STRICT target FROM avis_core_v2.ledger_accounts l
   JOIN avis_core_v2.crypto_suspense_wallets s ON l.sub_account_code='SUSPENSE:'||s.wallet_id
   WHERE s.currency_code=c.currency_code AND s.reference IS NULL AND l.owner_type='USER' AND l.user_id=bank AND l.network=c.network
    AND l.wallet_scope='SUSPENSE';
  moved:=avis_core_v2.post_journal('suspense-carry:'||c.account_id,'CRYPTO_SUSPENSE_CARRIED',c.account_id::text,'migration:073',
   jsonb_build_array(jsonb_build_object('accountId',c.account_id,'direction','DEBIT','amount',c.free::text),
    jsonb_build_object('accountId',target,'direction','CREDIT','amount',c.free::text)));
  INSERT INTO avis_core_v2.crypto_suspense_bookings(account_id,client_user_id,quantity,source,source_ref,journal_id)
   VALUES(target,c.user_id,c.free,'CARRIED',c.account_id::text,moved);
 END LOOP;
END $$;
