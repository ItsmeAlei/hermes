# Files wanted from the heatb PC (push these to this branch)

The other PC's scripts were lost in the machine transplant. The `al` box has
rebuilds, but the originals are better. Push each file to this repo branch
(`restore-wanted`) preserving its name:

| File on heatb | Copy into this repo under |
|---|---|
| `C:\Users\heatb\dream\dream.py` (plus `dream/` pipeline files it imports) | `restore/dream/` |
| crowbot edge daemon (Go binary `crowbot*` or source, serves :8789) | `restore/crowbot/` |
| apex-turbo daemon (serves :8787, 251 engines) | `restore/apex/` |
| mcp-hub server (serves :8769, 48-server lazy gateway) | `restore/mcp_hub/` |
| `C:\Users\heatb\refusal-intel\watch.py` (whole folder) | `restore/refusal-intel/` |
| `C:\Users\heatb\hermes-self-improve\` (AUDIT.md, PROGRESS.md, DECISIONS.md, FAILURES.md, verify/benchmark.jsonl) | `restore/hermes-self-improve/` |
| PlataCash / Freecash / Torox API URLs + auth headers (from money creds) | `restore/money/creds.json` |

Priority: dream.py first (nightly cron fires at 04:20), then money creds, then the daemons.
