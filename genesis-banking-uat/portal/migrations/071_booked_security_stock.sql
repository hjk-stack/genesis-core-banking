CREATE VIEW avis_core_v2.booked_security_stock AS
SELECT s.account_id, i.journal_id AS issuance_journal
FROM avis_core_v2.solana_rolling_issuances i
JOIN avis_core_v2.crypto_assets a ON a.asset_id='rolling:'||i.record_id AND a.source='SECURITY'
JOIN avis_core_v2.crypto_asset_networks n ON n.asset_id=a.asset_id AND n.network='SOLANA'
 AND n.contract_address=i.mint AND n.approved AND n.verified_at IS NOT NULL
JOIN avis_core_v2.ledger_accounts s ON s.currency_code=a.currency_code AND s.network=n.network
 AND s.owner_type='USER' AND s.account_category='LIABILITY' AND s.sub_account_code='CRYPTO' AND s.wallet_scope='CUSTODY'
JOIN avis_core_v2.sovereign_users u ON u.user_id=s.user_id AND u.account_role='INSTITUTION'
WHERE i.status='BOOKED' AND a.currency_code=i.record_id AND NOT EXISTS (
 SELECT 1 FROM avis_core_v2.ledger_journals j WHERE j.reverses_journal_id=i.journal_id
);
