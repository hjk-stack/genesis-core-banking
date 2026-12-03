-- 089 re-pointed ETH only where AG and AGi carry explicit ETHEREUM route rows that agree on one address. On the
-- institution's own wallet AG and AGi receive through the primary deposit address, with no explicit AG/AGi route, so
-- 089 found nothing to anchor ETH to and it stayed on its stray address (0x3b75...). The bank owner confirmed on the
-- live wallet (3 Dec 2026) that AG and AGi receive at 0x5e30...92, where the coins sit and where ETH for their
-- network fee must go: "ETH should not have a other address than AG and AGi." Point ETH's route directly at that
-- deposit address. Only the route moves - the address already belongs to the holder (the foreign key enforces it),
-- so no deposit address, signing key, provenance or balance is created or changed, and the booked ETH stays put.
INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id)
SELECT d.user_id,'ethereum','ETHEREUM',min(d.address_id)
 FROM avis_core_v2.user_deposit_addresses d
 WHERE d.network='ETHEREUM'
  AND lower(d.public_address)=lower('0x5e30240f7a56ebc15ba28dd8e8ba94aeaa9be692')
  AND EXISTS (SELECT 1 FROM avis_core_v2.crypto_asset_networks n WHERE n.asset_id='ethereum' AND n.network='ETHEREUM')
 GROUP BY d.user_id
ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id;
