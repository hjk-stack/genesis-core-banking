-- The bank owner, on the NOSTRO & incoming intermediary window: "in the currency selector must be "Custodial" added and when that
-- is selected then must become below several options including SSI connection and broker API or manually trading ticket creation.
-- Euroclear & Clearstream gateway (member number or corporate action access) or Clearing gateway to a host clearing like
-- Maroccoclear, DTC. Make all possible option selectionable and manually fillable so we can connect all possible options and a +
-- for further gateways connections", then "both with ticket form" and "The trade ticket must be Bloomberg formatting with Qnt,
-- denomination and total and SSi for delivery popup window and printable". Custodial is no money currency: the NOSTRO keeps its
-- currency and its ledger, and none of its money is rebooked.
ALTER TABLE avis_core_v2.external_cash_accounts ADD COLUMN custodial boolean NOT NULL DEFAULT false;

-- Each custody connection as typed by hand. A broker's API key is never here: only the name of its secret in Azure Key Vault.
CREATE TABLE avis_core_v2.nostro_custody_connections (
 connection_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 cash_account_id uuid NOT NULL REFERENCES avis_core_v2.external_cash_accounts(cash_account_id),
 connection_type varchar(20) NOT NULL CHECK (connection_type IN ('SSI','BROKER_API','TRADE_TICKET','ICSD','HOST_CLEARING','OTHER')),
 details jsonb NOT NULL CHECK (jsonb_typeof(details)='object'),
 position smallint NOT NULL DEFAULT 0 CHECK (position>=0),
 api_key_reference varchar(120) CHECK (api_key_reference ~ '^KEYVAULT:custody-[0-9a-f-]{36}$'),
 is_active boolean NOT NULL DEFAULT true,
 created_by varchar(180) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_by varchar(180),
 updated_at timestamptz,
 CHECK (api_key_reference IS NULL OR connection_type='BROKER_API')
);
CREATE INDEX nostro_custody_connections_account ON avis_core_v2.nostro_custody_connections(cash_account_id,position) WHERE is_active;

-- A trade ticket as it was issued, with the SSI for delivery and the desk it goes to as they were then: a later change of a
-- connection never changes an issued ticket, and no ticket is changed or deleted.
CREATE SEQUENCE avis_core_v2.custody_trade_ticket_numbers;
CREATE TABLE avis_core_v2.custody_trade_tickets (
 ticket_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 ticket_number bigint NOT NULL UNIQUE DEFAULT nextval('avis_core_v2.custody_trade_ticket_numbers'),
 cash_account_id uuid NOT NULL REFERENCES avis_core_v2.external_cash_accounts(cash_account_id),
 desk_connection_id uuid NOT NULL REFERENCES avis_core_v2.nostro_custody_connections(connection_id),
 ssi_connection_id uuid NOT NULL REFERENCES avis_core_v2.nostro_custody_connections(connection_id),
 side varchar(4) NOT NULL CHECK (side IN ('BUY','SELL')),
 isin varchar(12) NOT NULL CHECK (isin ~ '^[A-Z]{2}[A-Z0-9]{9}[0-9]$'),
 quantity numeric(36,18) NOT NULL CHECK (quantity>0 AND quantity<>'NaN'::numeric),
 denomination numeric(36,18) NOT NULL CHECK (denomination>0 AND denomination<>'NaN'::numeric),
 price_basis varchar(7) NOT NULL CHECK (price_basis IN ('PERCENT','UNIT')),
 price numeric(36,18) NOT NULL CHECK (price>0 AND price<>'NaN'::numeric),
 total numeric(36,18) NOT NULL CHECK (total>0 AND total<>'NaN'::numeric),
 currency_code varchar(3) NOT NULL,
 trade_date date NOT NULL,
 settlement_date date NOT NULL CHECK (settlement_date>=trade_date),
 ssi jsonb NOT NULL CHECK (jsonb_typeof(ssi)='object'),
 desk jsonb NOT NULL CHECK (jsonb_typeof(desk)='object'),
 actor_id varchar(180) NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX custody_trade_tickets_recent ON avis_core_v2.custody_trade_tickets(created_at DESC,ticket_number DESC);
CREATE TRIGGER custody_trade_tickets_immutable BEFORE UPDATE OR DELETE ON avis_core_v2.custody_trade_tickets
 FOR EACH ROW EXECUTE FUNCTION avis_core_v2.immutable_record();
