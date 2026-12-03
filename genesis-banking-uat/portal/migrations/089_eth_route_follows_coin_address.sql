-- The bank owner, on the live wallet (3 Dec 2026): Receive ETH showed a different address (0x3b75…) than the
-- AG and AGi wallet (0x5e30…), although AG, AGi and ETH all sit at one Ethereum address on chain. "ETH should not
-- have a other address than AG and AGi." 084 and 085 skipped this holder because ETH already carried a route of
-- its own, so the holder's distinct ETHEREUM route addresses were two and the count=1 guard held. Re-point ETH to
-- the single address the holder's AG and AGi already share, ignoring ETH's own current route. Only the route moves:
-- no deposit address, signing key, provenance or balance is created or changed, and the route foreign key keeps ETH
-- on an address the holder already owns. ETH there is what pays the AG/AGi network fee, so it must sit where they do.
INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id)
SELECT c.user_id,'ethereum','ETHEREUM',min(c.address_id)
 FROM avis_core_v2.crypto_asset_wallet_routes c
 JOIN avis_core_v2.crypto_assets a ON a.asset_id=c.asset_id
 WHERE c.network='ETHEREUM' AND a.currency_code IN ('AG','AGi')
  AND EXISTS (SELECT 1 FROM avis_core_v2.crypto_asset_networks n WHERE n.asset_id='ethereum' AND n.network='ETHEREUM')
 GROUP BY c.user_id
 HAVING count(DISTINCT c.address_id)=1
ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id;
