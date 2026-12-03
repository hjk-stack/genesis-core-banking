-- The bank owner: "the purchase must happen but you have switched off the fee windows as that purchase cost Gas fees and bank
-- commissions. Switch on the fee selector. Then the AG must bee automatically booked into suspense wallets and the monies into
-- suspense accounts until the clearing is at the NOSTRO is executed" - and, on the gas fee, "Live from our node".
-- The bank fee chosen on page 1 beside the "+" wallet, kept for the peers' transfers converted at once (src/fin-terminal.mjs).
ALTER TABLE avis_core_v2.fin_terminal_mode
 ADD COLUMN incoming_bank_fee_bps smallint CHECK (incoming_bank_fee_bps IS NULL OR incoming_bank_fee_bps BETWEEN 5 AND 1000 AND incoming_bank_fee_bps%5=0);
-- The gas fee a conversion took: in the transfer's money and in the coin, and what it was read from (the bank's Ethereum node).
ALTER TABLE avis_core_v2.fin_terminal_conversions
 ADD COLUMN gas_fee numeric(38,18) CHECK (gas_fee IS NULL OR gas_fee>0),
 ADD COLUMN gas_fee_quantity numeric(38,18) CHECK (gas_fee_quantity IS NULL OR gas_fee_quantity>0),
 ADD COLUMN gas_source text;
-- A purchase's money, booked on the Suspense account it was chosen for against the NOSTRO clearing account, waits here until the
-- bank administrator executes its clearing at the NOSTRO (cleared_*): then it is booked on the NOSTRO.
CREATE TABLE avis_core_v2.fin_terminal_nostro_clearings (
 uetr uuid PRIMARY KEY,
 draft_id uuid NOT NULL UNIQUE REFERENCES avis_core_v2.fin_terminal_drafts(draft_id),
 booked_journal_id uuid NOT NULL REFERENCES avis_core_v2.ledger_journals(journal_id),
 clearing_account_id uuid NOT NULL REFERENCES avis_core_v2.ledger_accounts(account_id),
 booking_account_id uuid NOT NULL REFERENCES avis_core_v2.ledger_accounts(account_id),
 nostro_cash_account_id uuid NOT NULL,
 nostro_ledger_account_id uuid NOT NULL REFERENCES avis_core_v2.ledger_accounts(account_id),
 amount numeric(38,18) NOT NULL CHECK (amount>0),
 currency_code varchar(3) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 cleared_at timestamptz,
 cleared_by text,
 cleared_journal_id uuid REFERENCES avis_core_v2.ledger_journals(journal_id),
 CHECK ((cleared_at IS NULL)=(cleared_journal_id IS NULL) AND (cleared_at IS NULL)=(cleared_by IS NULL))
);
