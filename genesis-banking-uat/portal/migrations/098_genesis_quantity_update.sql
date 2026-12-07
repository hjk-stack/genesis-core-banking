-- GENESIS Green Bond: correct registered quantity to 5 000 000 000 (Initial Amount).
-- Updates the opening position row, the idempotency stored request and the
-- cached response so the deploy verification passes with the corrected values.

UPDATE avis_core_v2.treasury_opening_positions
   SET quantity = '5000000000',
       source_reference = 'GENESIS-EXISTING-5000000000'
 WHERE asset_name = 'GENESIS Green Bond'
   AND source_reference = 'GENESIS-EXISTING-500000';

UPDATE avis_core_v2.operation_requests
   SET request = jsonb_set(
         jsonb_set(request,
           '{positions,0,quantity}', '"5000000000"'),
         '{positions,0,sourceReference}', '"GENESIS-EXISTING-5000000000"'),
       response = jsonb_set(response,
         '{positions,0,quantity}', '"5000000000"')
 WHERE actor_id = 'owner-instruction:helmut:treasury-opening-54'
   AND operation = 'TREASURY_OPENING_POSITIONS'
   AND request->'positions'->0->>'assetCode' = 'USU3712QAA05';
