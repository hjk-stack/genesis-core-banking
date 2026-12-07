-- GENESIS Green Bond: correct quantity to 5 000 000 000 (Initial Amount).
UPDATE avis_core_v2.treasury_opening_positions
   SET quantity = '5000000000',
       source_reference = 'GENESIS-EXISTING-5000000000'
 WHERE asset_name = 'GENESIS Green Bond'
   AND source_reference IN ('GENESIS-EXISTING-500000', 'GENESIS-EXISTING-5000000');
