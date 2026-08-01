const MODEL = 'claude-sonnet-5';

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runReport(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/run' && request.headers.get('X-Admin-Token') === env.ADMIN_TOKEN) {
      const summary = await runReport(env);
      return new Response(JSON.stringify(summary, null, 2), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Market report agent is running on a schedule. See README for manual-run instructions.', { status: 200 });
  },
};

async function runReport(env) {
  if (!env.LEADS_KV) return { error: 'LEADS_KV not bound (reused for market:latest)' };

  const raw = await env.LEADS_KV.get('market:latest');
  if (!raw) {
    return { error: 'No market data yet — set it via POST /api/admin/market-stats on the main site first.' };
  }
  const stats = JSON.parse(raw);

  const draft = await draftReport(env, stats);
  await emailDraft(env, draft, stats);
  return { ok: true, statsUsed: stats };
}

async function draftReport(env, stats) {
  const month = stats.medianSalePriceMonth || new Date().toLocaleString('en-US', { month: 'long', year: 'numeric' });
  const prompt = `Draft a short (350-450 word) blog post titled "Tampa Bay Housing Market Update — ${month}" for a new-construction real estate site. Use ONLY these figures, cited plainly, and do not invent any additional statistics: population ${stats.population || 'n/a'}, population growth ${stats.populationGrowth || 'n/a'}, median sale price ${stats.medianSalePrice || 'n/a'}, days on market ${stats.daysOnMarket || 'n/a'}. Source note to include verbatim at the end: "${stats.sourceNote || 'Sources reviewed at time of writing.'}" Write 3-4 short sections with plain sentence-case headings, conversational tone, no hype, one paragraph noting this is general market-wide data and not a substitute for pricing specific to any one community. End with a line noting Bharath can help interpret what this means for a specific search. Output as markdown with a single # title, then content — no frontmatter, no code fences.`;

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 1200, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error(`Claude draft failed: ${await res.text()}`);
  const data = await res.json();
  return data.content.find((b) => b.type === 'text')?.text || '';
}

async function emailDraft(env, draft, stats) {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM || !env.RESEND_TO) return;

  const html = `
    <div style="font-family:sans-serif;color:#1C2430">
      <p><strong>Monthly market report draft — review before publishing.</strong> Based on the figures currently saved in market-stats (updated ${escapeHtml(stats.updatedAt || 'unknown')}).</p>
      <p>To publish: copy the markdown below into a new file at <code>src/content/blog/tampa-market-${new Date().toISOString().slice(0, 7)}.md</code> in the main site repo, add frontmatter (title/description/pubDate), and redeploy.</p>
      <pre style="white-space:pre-wrap;background:#F1E7D6;padding:16px;border-radius:4px;font-size:13px">${escapeHtml(draft)}</pre>
    </div>`;

  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: [env.RESEND_TO],
      subject: 'This month\u2019s market report draft is ready for review',
      html,
    }),
  });
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}
