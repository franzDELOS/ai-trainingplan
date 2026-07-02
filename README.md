# FIT Coaching Agent

A single deployable Next.js app that turns a Garmin `.fit` activity into a **validated** coaching report.
The point isn't the chat output — it's the **agentic loop**:

```
parse .fit ──▶ compute metrics ──▶ LLM writes advice ──▶ validator checks advice
                (deterministic)         (Claude)         against numbers + safety rules
                                                                 │
                                          pass ◀── yes ──────────┤
                                                                 │ no
                                          feed failed rules back ─┘  (until pass or retry cap)
```

The UI surfaces every attempt: which validation rules passed/failed, the failure reasons fed
back, and the retry count — ending in `PASSED` or an honest `MAX RETRIES — NOT VALIDATED`.

## Architecture

| File | Role |
|------|------|
| `lib/metrics.ts` | **Deterministic, unit-tested** metrics: NP, IF, TSS, hrTSS (labeled approximation), aerobic decoupling, ACWR. No I/O, no LLM. |
| `lib/validator.ts` | **Separate validator pass.** Deterministic rule checks against the computed numbers + safety rules. |
| `lib/agent.ts` | The loop: generate → validate → feed failures back → retry to a cap. LLM call is injected, so the loop is unit-testable. |
| `lib/parse.ts` | Wraps `fit-file-parser`, normalizes records. |
| `app/api/analyze/route.ts` | Orchestrates parse → metrics → agent; wires the injected LLM call to Claude. |
| `app/page.tsx` | One page: inputs + metrics + the loop trace + final report. |
| `lib/*.test.ts` | 21 tests over the metrics + validator + retry loop. |

## Validation rules

1. `numeric-accuracy` — every metric the advice cites must match the computed value (catches hallucinated numbers).
2. `no-hard-when-high-acwr` — no "hard" session when ACWR is caution/high-risk.
3. `no-hard-when-decoupled` — no "hard" session when decoupling is notable (>5%).
4. `approximation-honesty` — if load is hrTSS, the report must say it's an approximation.
5. `no-unsupported-acwr-claim` — if no history, advice must not invent an ACWR figure.
6. `structure` — required fields present and well-typed.

## Metric definitions (documented)

- **Normalized Power** — 30s rolling average of power → mean of 4th powers → 4th root.
- **Intensity Factor** — `NP / FTP`.
- **TSS** — `(durationSec × NP × IF) / (FTP × 3600) × 100`. (1 hour at FTP = 100.)
- **hrTSS (approximation)** — `hours × (avgHR / thresholdHR)² × 100`. Deliberately crude: HR isn't
  linear with intensity and this ignores drift. Used only when power TSS is unavailable, and always labeled.
- **Aerobic decoupling** — Friel Pw:HR (or speed:HR for runs): first-half efficiency vs second-half,
  `(eff1 − eff2) / eff1 × 100`. `>5%` flagged notable.
- **ACWR** — acute = Σ TSS last 7d; chronic = Σ TSS last 28d ÷ 4; ratio = acute/chronic.
  Zones: `<0.8` detraining, `0.8–1.3` optimal, `1.3–1.5` caution, `>1.5` high-risk. Skipped honestly if no history.

## Run locally

```bash
npm install
cp .env.example .env.local      # add your ANTHROPIC_API_KEY
npm run test                    # 21 tests, no API key needed
npm run dev                     # http://localhost:3000
```

No `.fit` file handy? Click **Use synthetic sample** — it posts a synthesized ride (with cardiac
drift and a recent load spike) so the full loop, including a safety-rule catch, is demoable.

## Deploy on a Linux VPS with PM2

```bash
git clone <your-repo> && cd fit-coaching-agent
npm ci
npm run build
export ANTHROPIC_API_KEY=sk-ant-...        # or put it in an env file / ecosystem config
pm2 start npm --name fit-agent -- start    # runs `next start -p 3000`
pm2 save
```

Put Nginx (or Caddy) in front to terminate TLS and proxy to `127.0.0.1:3000`. To change the
port, edit the `start` script in `package.json`. Model/retry cap are overridable via
`ANTHROPIC_MODEL` and `AGENT_MAX_RETRIES`.

## Notes & honest limits

- In-memory only, no auth, no persistence — a focused demo, per scope.
- `hrTSS` is an approximation by design and labeled everywhere it appears.
- The API key is server-only (route handler); it is never sent to the browser.
- Model string is pinned to `claude-sonnet-5`; override with `ANTHROPIC_MODEL` if it changes.
