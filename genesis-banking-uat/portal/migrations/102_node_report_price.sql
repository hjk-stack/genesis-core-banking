-- The bank owner, on the reports of the AG movements to the node (src/node-reports.mjs): "Every movement must be with amount",
-- "The entirely world reports the volume what has been traded that is the reason no cash amount but unit amounts" and "And we
-- report what is the pricing of the AGs in Swiss francs". Each report keeps the coin's price in Swiss francs as the bank's own
-- price rule gave it when the report was made (AG at 1 Swiss franc: src/checkout-crypto-tender.mjs), and a movement on the chain
-- keeps its own transaction beside its report. The register is new, so no report stands without its price.
ALTER TABLE avis_core_v2.node_reports
 ADD COLUMN price_chf numeric(36,18) NOT NULL DEFAULT 1 CHECK (price_chf>0),
 ADD COLUMN movement_hash varchar(66);
ALTER TABLE avis_core_v2.node_reports ALTER COLUMN price_chf DROP DEFAULT;
