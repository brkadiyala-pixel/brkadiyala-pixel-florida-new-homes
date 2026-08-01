# Florida New Homes — rebuild

Astro static site + Cloudflare Pages Functions. Built for SEO (unique per-page titles/meta, JSON-LD schema, sitemap, semantic content depth) with an AI concierge that intakes new-construction buyers and hands leads to BoldTrail + email.

## Stack
- **Astro** (static output) — fast, SEO-friendly HTML, easy content collections for the blog
- **Cloudflare Pages** — hosting + the `/functions` folder becomes serverless API routes automatically
- **Anthropic Claude API** — powers the concierge
- **BoldTrail (kvCORE)** — CRM destination for every captured lead
- **Resend** — agent email notifications

## Local development
```bash
npm install
cp .env.example .env   # fill in ANTHROPIC_API_KEY at minimum to test the concierge
npm run dev             # site only, http://localhost:4321
npm run build            # outputs to ./dist
npm run pages:dev         # dist + functions together, closer to production
```

## Deploying to Cloudflare Pages
1. Push this repo to GitHub.
2. Cloudflare dashboard → **Workers & Pages → Create → Pages → Connect to Git**, select the repo.
3. Build settings: build command `npm run build`, output directory `dist`. Cloudflare auto-detects `/functions`.
4. **Settings → Environment variables → add secrets** (Production and Preview):
   - `ANTHROPIC_API_KEY`
   - `BOLDTRAIL_WEBHOOK_URL`, `BOLDTRAIL_API_KEY`
   - `RESEND_API_KEY`, `RESEND_FROM`, `RESEND_TO`
5. **Custom domains** → add `floridanewhomes.info` and `www.floridanewhomes.info`, point DNS at Cloudflare (Pages gives you the CNAME/records).

## BoldTrail (kvCORE) setup — you'll need to do this once
BoldTrail's lead-capture API/webhook details (endpoint URL, auth header format) are account-specific. In your BoldTrail admin:
- Look for **Settings → Lead Sources / API & Integrations → Custom Webhook** (naming varies by BoldTrail version).
- Create a source named e.g. "floridanewhomes.info" and copy the webhook URL + any API key/secret it gives you.
- Set those as `BOLDTRAIL_WEBHOOK_URL` and `BOLDTRAIL_API_KEY` in Cloudflare.
- Open `functions/_shared/submitLead.js` and adjust the `Authorization` header / field names to match exactly what BoldTrail's webhook expects — the current code sends a generic JSON payload (name, email, phone, area, price range, timeline, financing status, notes, source, transcript) as a reasonable default, but BoldTrail may want specific field names.
- If BoldTrail doesn't support a generic HTTP webhook, ask their support about **Zapier** or their native **IDX/lead-source API** — either can front this same endpoint.

## Resend setup
- Verify your sending domain (or a subdomain like `mail.floridanewhomes.info`) in Resend.
- Set `RESEND_FROM` to an address on that verified domain, `RESEND_TO` to Bharath's inbox.

## Images
Reference images used in meta tags (`hero-tampa-home.jpg`, `dalton-wade-logo.png`) still need to be uploaded to `public/assets/images/`. None of the pages will break without them, but the hero, community cards, and social-share previews expect real photography — replace with actual licensed/community-appropriate images before launch (the existing site's disclosure language about "representative images" is preserved throughout).

## What's implemented from the SEO plan
- Unique title/meta description per page, canonical tags
- JSON-LD: `RealEstateAgent`, `FAQPage`, `BreadcrumbList`, `Article` (blog), `ProfilePage` (about)
- `@astrojs/sitemap` (auto-generates `sitemap-index.xml` at build) + `robots.txt`
- Expanded, unique content per area page (Wesley Chapel is the deepest template — replicate its structure for future area pages)
- A blog/guides section (`/blog/`) using Astro content collections — add new posts as markdown files in `src/content/blog/`
- Semantic heading structure, alt-text-ready image slots, mobile nav, visible focus states

## The AI concierge
`src/components/Concierge.astro` — the floating widget UI + client script.
`functions/api/concierge.js` — calls Claude with a system prompt scoped **only** to new-construction buyer intake for Tampa Bay areas; uses Claude tool-calling (`submit_new_construction_lead`, `get_available_times`, `book_showing`) so the lead only gets submitted once required fields are gathered, and can offer to book a call/showing directly in the same chat once a lead looks ready.
`functions/_shared/submitLead.js` — shared by both the concierge and the on-page form; also stores each lead into `LEADS_KV` (see below) for the nurture agent. This is the one place to edit if BoldTrail's exact payload shape changes.
`functions/_shared/googleCalendar.js` — the scheduler's Google Calendar integration.

Guardrails already in the system prompt: no fabricated pricing/availability/times, no legal/contract advice, always discloses it's an AI, hands off to Bharath for anything specific.

### Showing/consult scheduler setup
The concierge can check real calendar availability and book a slot, using a one-time OAuth refresh token (not a service account, since this is Bharath's personal calendar):
1. Google Cloud Console → create a project → enable the **Google Calendar API**.
2. Create an OAuth 2.0 Client ID (type: Desktop app) → note the client ID/secret.
3. Use Google's [OAuth 2.0 Playground](https://developers.google.com/oauthplayground) (gear icon → "Use your own OAuth credentials") to authorize scope `https://www.googleapis.com/auth/calendar` against Bharath's Google account, then exchange for a **refresh token**.
4. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, and `GOOGLE_CALENDAR_ID` (usually `primary`) as Cloudflare secrets.
Until these are set, the concierge still works fine — it just tells visitors Bharath will reach out to find a time, instead of booking live.

## Internal tools (`/admin.html`)
A simple, `noindex`ed, token-gated page for two manual actions:
- **Request a review** — after a closing, drafts and sends a personalized review-request email with the Google review link (`functions/api/admin/review-request.js`). Set `GOOGLE_REVIEW_LINK` to your Google Business Profile's review link.
- **Update market stats** — saves that month's population/price/days-on-market figures to KV (`functions/api/admin/market-stats.js`), which the monthly market-report agent (see `../agents/README.md`) picks up.

Set `ADMIN_TOKEN` (any long random string) as a Cloudflare secret — the page prompts for it once per browser session. This is basic gating, not real auth; fine for a solo agent's internal use, but don't treat it as secure against a determined attacker.

## The three scheduled agents (incentive-watch, lead-nurture, market-report)
These live in `../agents/` as separate Cloudflare Workers (Pages Functions can't run on a cron schedule — standalone Workers can). See `../agents/README.md` for what each does and how to deploy them. They share the same `LEADS_KV` namespace as this site, so create it once and reuse the id everywhere.

