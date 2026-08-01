# Florida New Homes — scheduled agents

Three standalone Cloudflare Workers, deployed separately from the main site (they run on cron schedules, not HTTP requests — Cloudflare Pages Functions don't do that; standalone Workers do). Each has a `/run` HTTP endpoint too, gated by `ADMIN_TOKEN`, so you can test without waiting for the schedule.

| Agent | Schedule | What it does |
|---|---|---|
| `incentive-watch` | Daily | Checks each URL in `config/tracked-communities.json`, asks Claude to extract incentive/price/availability signals, diffs against yesterday's snapshot (stored in `INCENTIVE_KV`), emails you a digest when something changed |
| `lead-nurture` | Daily | Scans leads in the shared `LEADS_KV` store with a 6+ month timeline; every ~21 days, drafts a personalized check-in with Claude and either emails it to the lead directly (`AUTO_SEND_NURTURE=true`) or to you for review (default) |
| `market-report` | Monthly (1st) | Reads `market:latest` from `LEADS_KV` (you update this via `/admin.html` on the main site each month) and drafts a market-update blog post for you to review and publish |

## Deploying each one
```bash
cd incentive-watch   # (or lead-nurture / market-report)
npm install
npx wrangler login
npx wrangler kv namespace create INCENTIVE_KV   # only for incentive-watch
npx wrangler deploy
npx wrangler secret put ANTHROPIC_API_KEY
npx wrangler secret put RESEND_API_KEY
npx wrangler secret put RESEND_FROM
npx wrangler secret put RESEND_TO
npx wrangler secret put ADMIN_TOKEN
```

**Important:** `lead-nurture` and `market-report` both read the **same `LEADS_KV` namespace** the main site writes to. Create it once (`npx wrangler kv namespace create LEADS_KV` from inside `site/`), then paste that same namespace id into all three `wrangler.toml` files (`site/wrangler.toml`, `agents/lead-nurture/wrangler.toml`, `agents/market-report/wrangler.toml`).

## incentive-watch: adding real communities
Edit `config/tracked-communities.json` — one entry per builder community page you want watched:
```json
{ "name": "Example Community", "community": "Wesley Chapel", "url": "https://..." }
```
Redeploy after any edit (`npx wrangler deploy`). A `confidence: "low"` flag in the digest email means the page likely didn't render real content to a basic fetch (common with JS-heavy builder sites) — for those, look at Cloudflare's **Browser Rendering API**, which runs a real headless browser and would slot in where `fetchPageText()` currently does a plain `fetch()`.

## lead-nurture: turning on autosend
By default nurture drafts land in your own inbox so you can sanity-check tone and facts before anything goes to a lead. Once you trust it: `npx wrangler secret put AUTO_SEND_NURTURE` and enter `true`.

## market-report: monthly data
This agent doesn't scrape Redfin/Census itself (Redfin has no public API, and Census's is a different, code-heavy dataset). Instead, once a month, open `/admin.html` on the main site and paste in that month's population/price/days-on-market figures — the report generator picks those up automatically on its next scheduled run, or immediately via manual `/run`.
