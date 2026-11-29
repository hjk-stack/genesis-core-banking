-- Suspense wallets. The bank owner: "All purchase or conversion into crypto goes to suspense wallets into a new scroller below
-- Convert "portfolio securities" ... exactly like the principal scroller but these are Suspense Wallets", and "the converter just
-- simply purchase and booking into a suspens wallet". A coin bought in the Purchase window (src/crypto-basket.mjs) or converted by
-- the FinTerminal's FIAT Converter (src/fin-terminal.mjs) is held in its holder's Suspense wallet - an account of its own for the
-- coin on its blockchain - until the clearing is done and a bank administrator moves it into the holder's wallet by hand.
ALTER TABLE avis_core_v2.ledger_accounts DROP CONSTRAINT ledger_accounts_wallet_scope_check,
 ADD CONSTRAINT ledger_accounts_wallet_scope_check CHECK (wallet_scope IN ('FUNDING','MARGIN','CUSTODY','SUSPENSE'));

-- Page 1's Bank Fee in percent. The bank owner, on the Bank Fee field: "Her must be set the % fee", and "Fees we nominate manually
-- in %": chosen in steps of 0.05% up to 10%, taken from the amount, with the FIAT Converter on as well - then in the coin, for the
-- bank's Treasury wallet ("if converted after it is converted and booked into the treasury wallets or account", migration 065).
ALTER TABLE avis_core_v2.fin_terminal_drafts
 ADD COLUMN bank_fee_bps smallint CHECK (bank_fee_bps BETWEEN 5 AND 1000 AND bank_fee_bps%5=0),
 DROP CONSTRAINT fin_terminal_drafts_bank_fee_check,
 ADD CONSTRAINT fin_terminal_drafts_bank_fee_check CHECK ((bank_fee IS NULL OR bank_fee>0)
  AND (bank_fee IS NULL AND bank_fee_bps IS NULL OR direction IN ('INCOMING','DEBIT')));
ALTER TABLE avis_core_v2.fin_terminal_debits
 ADD COLUMN bank_fee_bps smallint CHECK (bank_fee_bps BETWEEN 5 AND 1000 AND bank_fee_bps%5=0),
 DROP CONSTRAINT fin_terminal_debits_bank_fee_check,
 ADD CONSTRAINT fin_terminal_debits_bank_fee_check CHECK (bank_fee IS NULL OR bank_fee>0 AND bank_fee<amount);
-- A conversion's fee in the coin, booked to the bank's Treasury wallet; its quantity is what the holder's Suspense wallet took.
ALTER TABLE avis_core_v2.fin_terminal_conversions ADD COLUMN fee_quantity numeric(38,18) CHECK (fee_quantity IS NULL OR fee_quantity>0);
