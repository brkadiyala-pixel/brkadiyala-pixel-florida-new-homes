import tracked from '../config/tracked-communities.json';

const MODEL = 'claude-sonnet-5';

const EXTRACT_TOOL = {
  name: 'record_snapshot',
  description: 'Record the current incentive, pricing, and availability signals found on this builder community page.',
  input_schema: {
    type: 'object',
    properties: {
      incentiveSummary: { type: 'string', description: 'Plain-English summary of any current incentives (rate buydown, closing cost credit, design credit, etc). Empty string if none found.' },
      basePriceMentions: { type: 'string', description: 'Any base price or "from $X" figures mentioned, verbatim. Empty string if none found.' },
      lotsAvailableMentions: { type: 'string', description: 'Any lot count, "quick move-in", or availability language found. Empty string if none found.' },
      confidence: { type: 'string', enum: ['high', 'medium', 'low'], description: 'How confident you are this page actually rendered its real content (some builder sites are JS-heavy single-page apps that show little to a basic fetch).' },
    },
    required: ['incentiveSummary', 'basePriceMentions', 'lotsAvailableMentions', 'confidence'],
  },
};

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runWatch(env));
  },

  // Lets you trigger a run manually for testing: GET /run with header X-Admin-Token
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/run' && request.headers.get('X-Admin-Token') === env.ADMIN_TOKEN) {
      const summary = await runWatch(env);
      return new Response(JSON.stringify(summary, null, 2), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Incentive watch agent is running on a schedule. See README for manual-run instructions.', { status: 200 });
  },
};

async function runWatch(env) {
  const changes = [];
  const errors = [];

  for (const entry of tracked) {
    try {
      const pageText = await fetchPageText(entry.url);
      const snapshot = await extractSnapshot(env, pageText, entry);
      const key = `snapshot:${entry.url}`;
      const prevRaw = env.INCENTIVE_KV ? await env.INCENTIVE_KV.get(key) : null;
      const prev = prevRaw ? JSON.parse(prevRaw) : null;

      if (env.INCENTIVE_KV) {
        await env.INCENTIVE_KV.put(key, JSON.stringify(snapshot));
      }

      if (prev && hasMeaningfulChange(prev, snapshot)) {
        changes.push({ entry, prev, current: snapshot });
      }
    } catch (err) {
      errors.push({ entry, error: String(err) });
    }
  }

  if (changes.length > 0 || errors.length > 0) {
    await sendDigest(env, changes, errors);
  }

  return { checked: tracked.length, changed: changes.length, errors: errors.length };
}

async function fetchPageText(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; FloridaNewHomesWatcher/1.0)' },
  });
  if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);
  const html = await res.text();
  // Strip scripts/styles/tags to plain text. This works well for
  // server-rendered builder pages; JS-heavy single-page-app builder sites
  // may return little usable text here — the "confidence" field on the
  // extracted snapshot flags that so you know to check manually. For those
  // sites, consider Cloudflare's Browser Rendering API as an upgrade.
  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.slice(0, 12000); // keep prompts reasonably sized
}

async function extractSnapshot(env, pageText, entry) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 500,
      system: 'You extract new-construction builder incentive, pricing, and availability signals from raw page text. Only report what is actually present in the text — never infer or guess numbers that are not there.',
      messages: [
        { role: 'user', content: `Community: ${entry.name} (${entry.community})\n\nPage text:\n${pageText}` },
      ],
      tools: [EXTRACT_TOOL],
      tool_choice: { type: 'tool', name: 'record_snapshot' },
    }),
  });
  if (!res.ok) throw new Error(`Claude extraction failed: ${await res.text()}`);
  const data = await res.json();
  const toolUse = data.content.find((b) => b.type === 'tool_use');
  return toolUse?.input || { incentiveSummary: '', basePriceMentions: '', lotsAvailableMentions: '', confidence: 'low' };
}

function hasMeaningfulChange(prev, current) {
  return (
    prev.incentiveSummary !== current.incentiveSummary ||
    prev.basePriceMentions !== current.basePriceMentions ||
    prev.lotsAvailableMentions !== current.lotsAvailableMentions
  );
}

async function sendDigest(env, changes, errors) {
  if (!env.RESEND_API_KEY || !env.RESEND_FROM || !env.RESEND_TO) return;

  const changeHtml = changes.map(({ entry, prev, current }) => `
    <h3>${escapeHtml(entry.name)} (${escapeHtml(entry.community)})</h3>
    <p><a href="${entry.url}">${entry.url}</a></p>
    <table cellpadding="6" style="border-collapse:collapse;font-size:14px">
      <tr><td><strong>Incentives</strong></td><td>was: ${escapeHtml(prev.incentiveSummary || '—')}<br/>now: ${escapeHtml(current.incentiveSummary || '—')}</td></tr>
      <tr><td><strong>Base price</strong></td><td>was: ${escapeHtml(prev.basePriceMentions || '—')}<br/>now: ${escapeHtml(current.basePriceMentions || '—')}</td></tr>
      <tr><td><strong>Availability</strong></td><td>was: ${escapeHtml(prev.lotsAvailableMentions || '—')}<br/>now: ${escapeHtml(current.lotsAvailableMentions || '—')}</td></tr>
    </table>
    ${current.confidence === 'low' ? '<p style="color:#B5502E">Low confidence — this page may need a manual check (JS-heavy site?).</p>' : ''}
  `).join('<hr/>');

  const errorHtml = errors.length
    ? `<h3>Couldn't check ${errors.length} page(s)</h3><ul>${errors.map((e) => `<li>${escapeHtml(e.entry.name)}: ${escapeHtml(e.error)}</li>`).join('')}</ul>`
    : '';

  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: [env.RESEND_TO],
      subject: `Incentive watch: ${changes.length} change(s), ${errors.length} error(s)`,
      html: `<div style="font-family:sans-serif;color:#1C2430">${changeHtml || '<p>No incentive changes today.</p>'}${errorHtml}</div>`,
    }),
  });
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}
