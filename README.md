# Bullshit — Evidence-First Fact Checking on Cloudflare

Paste text or upload a screenshot. The checker splits it into atomic factual claims, searches the web for evidence with Tavily, scores each claim with TypeSafe Jev (`jev-latest`), and returns a report whose every source and citation is a URL that was actually retrieved. When the evidence isn't enough, it says so instead of guessing.

Everything runs on Cloudflare: the React UI and `/api/*` endpoints on Pages, an optional claim library on D1 and Vectorize, and a separate Worker for scheduled library maintenance.

## How a check works

`functions/_lib/workflow.ts` runs four fixed stages:

1. `atomize_claims` — an OpenAI model splits the input into claims; a Jev checkability score drops opinions.
2. `retrieve_evidence` — bounded Tavily searches per claim (1, 3 or 5 for standard, deep or investigative mode), with an optional historical cutoff date. A check with a cutoff is withheld for now, because live search cannot date a page's text. Code assigns each source a publisher tier and selects the strongest; claims about the past year search the news index first.
3. `evaluate_claims` — Jev scores evidence sufficiency, truth and per-source stance. Deterministic gates force `UNVERIFIED` without direct evidence, cap `VERIFIED` without a reference source or two established publishers, and remove any URL that wasn't retrieved. A claim left withheld, mixed or thinly refuted repeats stages 2 and 3 once, within the request budget. An optional second model can veto in investigative mode.
4. `synthesize_report` — tiers (`VERIFIED`, `MOSTLY_TRUE`, `MIXED`, `MISLEADING`, `FALSE`, `UNVERIFIED`) and an overall verdict that a false claim can't be averaged away.

See [`AGENTS.md`](AGENTS.md) for the invariants and [`docs/adr/`](docs/adr/) for the reasoning behind them.

## Local development

Requires Node 22.

```powershell
cd app
npm install
copy .dev.vars.example .dev.vars   # add OPENAI_API_KEY, TAVILY_API_KEY, TYPESAFE_API_KEY
npm run build
npm run library:local              # local D1 for the claim library
npm run dev:pages                  # Pages Functions on http://127.0.0.1:8788
npm run dev                        # UI with hot reload on http://localhost:5173
```

`start-local.bat` does the same on Windows.

## Verify

```powershell
cd app
npm run verify
```

This runs the Biome lint, every test, typecheck, offline evaluation replay and Cloudflare bundle check that CI runs. `npm run format` applies Biome's formatting and safe fixes.

## Deploy

Create a Cloudflare Pages project with root directory `app`, build command `npm run build` and output directory `dist`. Set `OPENAI_API_KEY`, `TAVILY_API_KEY` and `TYPESAFE_API_KEY` as secrets; non-secret tuning lives in `app/wrangler.toml`. The reported `pipeline_version` is the `version` in `app/package.json`.

Optional add-ons, each off until bound in `app/wrangler.toml`:

- **Rate limiting** for the paid `/api/verify/*` routes through a small separate Worker; see [`app/workers/README.md`](app/workers/README.md#rate-limiting-the-paid-routes).
- **Calibration telemetry** (labels and scores only, never text or URLs) into a Workers Analytics Engine dataset bound as `TELEMETRY_DATASET`, or into Workers Logs with `TELEMETRY = "console"`.
- **Claim library** and its maintenance Worker; see [`app/workers/README.md`](app/workers/README.md).
