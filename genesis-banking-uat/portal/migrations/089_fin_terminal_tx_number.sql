-- The bank owner: "each transaction itself must have a transaction number internally to shown in the printer and it is
-- traseable". Every FinTerminal transaction (one draft = one transaction) gets its own internal, sequential number - stable,
-- unique and traceable - assigned when the transaction is kept and printed on the interbank session protocol.
ALTER TABLE avis_core_v2.fin_terminal_drafts ADD COLUMN tx_number bigint;
-- The numbers already in the book, in the order the transactions were created.
WITH ordered AS (
 SELECT draft_id, row_number() OVER (ORDER BY created_at, draft_id) AS n FROM avis_core_v2.fin_terminal_drafts)
UPDATE avis_core_v2.fin_terminal_drafts d SET tx_number=o.n FROM ordered o WHERE o.draft_id=d.draft_id;
-- From here each new transaction takes the next number.
CREATE SEQUENCE avis_core_v2.fin_terminal_tx_number_seq OWNED BY avis_core_v2.fin_terminal_drafts.tx_number;
SELECT setval('avis_core_v2.fin_terminal_tx_number_seq',
 COALESCE((SELECT max(tx_number) FROM avis_core_v2.fin_terminal_drafts),0)+1, false);
ALTER TABLE avis_core_v2.fin_terminal_drafts ALTER COLUMN tx_number SET DEFAULT nextval('avis_core_v2.fin_terminal_tx_number_seq');
ALTER TABLE avis_core_v2.fin_terminal_drafts ALTER COLUMN tx_number SET NOT NULL;
ALTER TABLE avis_core_v2.fin_terminal_drafts ADD CONSTRAINT fin_terminal_drafts_tx_number_key UNIQUE (tx_number);
