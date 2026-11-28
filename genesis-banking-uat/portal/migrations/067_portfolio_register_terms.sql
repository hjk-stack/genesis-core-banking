ALTER TABLE avis_core_v2.portfolio_positions ADD COLUMN register_terms jsonb NOT NULL DEFAULT '{}',
 ADD COLUMN register_removed boolean NOT NULL DEFAULT false;
ALTER TABLE avis_core_v2.portfolio_securities ADD COLUMN manually_ratified boolean NOT NULL DEFAULT false;
CREATE TABLE avis_core_v2.treasury_register_retirements (
 booking_id uuid PRIMARY KEY REFERENCES avis_core_v2.treasury_opening_positions,
 actor_id text NOT NULL, retired_at timestamptz NOT NULL DEFAULT now()
);
