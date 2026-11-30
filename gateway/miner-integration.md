# Miner integration (draft, not deployed)

The live server.js supplied by the operator is not the staging server-v2.mjs.
Do not replace the live server with the staging implementation.

Required changes to the live server:
1. Import createMinerWithdrawal from ./miner-withdrawal.cjs using the existing createRequire.
2. Instantiate it with the existing db, rpc, env, respond, body and unusedPayoutJournal.
3. Dispatch the exact /internal/miner-withdrawal pathname before the existing faucet route allowlist and authentication. The handler authenticates with its own key.
4. Add AND request_id NOT LIKE 'miner:%' to the faucet today quota query. Do not change unusedPayoutJournal: both services must share its processing/uncertain exclusion.
5. Keep MINER_PAYMENTS_ENABLED=false until reviewed and validated. Configure a distinct random MINER_GATEWAY_API_KEY, MINER_MAX_ATOMS_24H and MINER_WALLET_RESERVE_ATOMS. Never commit credentials.

Outstanding blockers:
- Existing special faucet recovery branches bypass the general journal guard; they must not overlap a miner payment. Review and coordinate them before enabling mining payouts.
- Verify SQLite durability and single gateway ownership, and reconcile existing uncertain records.
- Verify reverse proxy exposure and restrict the miner route to authenticated server-to-server traffic.
- Miner ledger must durably persist reservation before sending; unknown outcomes require inspection using the same ID.
- Pre-journal rejections currently return unknown to the miner client. Define safe terminal rejection or same-ID retry handling before enabling.
- Balance reserve and fee allowance require operator-approved values and validation against actual wallet behavior.
- No live deployment or payment is authorized by this draft.

## Operator-approved production configuration

- `MINER_MAX_ATOMS_24H=200000000000` (2,000 FLOOF across all miner payouts in a rolling 24-hour window).
- `MINER_WALLET_RESERVE_ATOMS=0` (no protected reserve; sufficient funds and network fee allowance still required).
- `MINER_PAYMENTS_ENABLED=false` until integration and validation are complete.
- Existing wallet monitoring: change Discord low-balance alert from 1,000 to 2,000 FLOOF and maximum wallet balance from 5,000 to 10,000 FLOOF. These are monitoring/funding settings, not a miner payout floor. Locate the existing VPS configuration before modifying it.
- Preserve the faucet's separate claim quota. No production settings have been changed by this document.
