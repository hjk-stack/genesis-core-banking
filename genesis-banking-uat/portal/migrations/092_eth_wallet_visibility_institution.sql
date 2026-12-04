-- The institution (user 1) is AVISPay PLC. Its real ETH wallet (0x5e30, where AG and AGi sit and where the ETH gas was
-- delivered) was hidden from the scroller, while a duplicate "AVISPay PLC" customer account (user 3) showed a wrong ETH
-- wallet (0x3b75) carrying an old-system mapping figure of 22,708 ETH. Show the institution's ETH wallet and hide the
-- duplicate's, so the ETH card and Receive ETH become the correct 0x5e30 and the wrong 0x3b75 card leaves the main and
-- suspense scrollers (the scroller skips wallet_visible=false). Visibility only: no balance, booking, deposit address or
-- route changes. The duplicate holder's full merge into the institution follows as its own step.
UPDATE avis_core_v2.ledger_accounts SET wallet_visible=true
 WHERE user_id=1 AND currency_code='ETH' AND network='ETHEREUM' AND wallet_scope='FUNDING' AND wallet_visible IS DISTINCT FROM true;
UPDATE avis_core_v2.ledger_accounts SET wallet_visible=false
 WHERE user_id=3 AND currency_code='ETH' AND network='ETHEREUM' AND wallet_visible IS DISTINCT FROM false;
