# claude-connector 13.73.0

WORK-ORDER-2026-12-20-01, C3 and C5, connector half. Previous release: 13.72.0.
Companion: Gateway 2.450.0, which holds the fix itself and the answers to the work
order (`docs/FINDINGS-WO-2026-12-20-01.md` there). No new dependency, no volume
script.

- **Each writer has a name.** `personality_write` and `profile_write_person` send
  `writer` with their write, and the gateway keeps it in the revision history. An
  older gateway ignores it.
- **`personality_write` takes mode `remove_duplicate`.** It removes an extra copy of
  Session position or Rapport calibration by its position, needs only a reason, and
  returns what was removed. On a gateway before 2.450.0 it is refused and nothing is
  written.
- **`profile_write_person` says why it was refused.** After most refusals it said
  "Retry when the gateway is reachable", though the gateway had been reached and had
  given its reason. It now passes on that reason and the next step. An outage still
  reads as one.
- Both tools pass on where the copies stand (`duplicate_sections`) and `next_step`.
