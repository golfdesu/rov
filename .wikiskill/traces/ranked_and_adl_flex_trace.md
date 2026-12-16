# Ranked and Dragon Lane Flex Release Trace

This trace covers the December 6–7, 2026 production changes. Use the [deployment ledger](../../docs/PRODUCTION_RELEASES.md) for the deployed commit and the [draft invariants](../wiki/draft_invariants_and_pitfalls.md) for the current rules.

| Change | Regression case | What to verify |
| :--- | :--- | :--- |
| Ranked matchup reasons (`3fca636`) | [`test_ranked_assistant.py`](../../tests/test_ranked_assistant.py) | Sparse team-level pair results cannot produce a generic cross-lane counter badge. A defensive skill interaction can still produce the corresponding kit reason. |
| Ranked telemetry (`75dd301`) | [`test_ranked_telemetry.py`](../../tests/test_ranked_telemetry.py) | Initial predictions, pool hydration, and tab re-entry do not count as newly viewed recommendations. A new user action can produce a valid cache-backed view. A canceled request does not count as a failure. |
| Tournament Dragon Lane Flex (`f23f9ea` and `1b02d1b`) | [`api_predict.rs`](../../server/rov-server/tests/api/api_predict.rs) | Eland'orr or Fennik assigned to Jungle leaves room for supported ADL Flex at zero Global Bans. A normal team without a Marksman still favors Carries when ADL is missing. |

The initial tournament fix used Global Ban depletion to authorize the lower ADL threshold. The Game 1 regression showed why the empty-lane requirement and the empirical evidence were sufficient. A broad threshold change affected unrelated lanes and forecasts in frozen replays. The deployed rule limits the change to current pick advice with ADL among the required lanes. All 72 original replay fixtures passed, and neither release replaced the model.
