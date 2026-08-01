const MODEL = 'claude-sonnet-5';

// How often (days) to touch a lead who isn't ready yet.
const TOUCH_INTERVAL_DAYS = 21;
// Only nurture leads whose stated timeline is this long or longer.
const NURTURE_TIMELINES = ['6–12 months', '12+ months'];

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runNurture(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/run' && request.headers.get('X-Admin-Token') === env.ADMIN_TOKEN) {
      const summary = await runNurture(env);
      return new Response(JSON.stringify(summary, null, 2), { headers: { 'Content-Type': 'application/json' } });
    }
    return new Response('Lead nurture agent is running on a schedule. See README for manual-run instructions.', { status: 200 });
  },
};

async function runNurture(env) {
  if (!env.LEADS_KV) return { error: 'LEADS_KV not bound' };

  const list = await env.LEADS_KV.list({ prefix: 'lead:' });
  const dueLeads = [];
  const now = Date.now();

  for (const key of list.keys) {
    const raw = await env.LEADS_KV.get(key.name);
    if (!raw) continue;
    const lead = JSON.parse(raw);

    if (lead.status === 'closed' || lead.status === 'opted_out') continue;
    if (!NURTURE_TIMELINES.includes(lead.timeline)) continue;
    if (!lead.email) continue; // nurture emails only for now

    const daysSinceContact = (now - new Date(lead.lastContactedAt).getTime()) / 86400000;
    if (daysSinceContact >= TOUCH_INTERVAL_DAYS) {
      dueLeads.push(lead);
    }
  }

  const results = [];
  for (const lead of dueLeads) {
    try {
      const draft = await draftCheckIn(env, lead);
      const autoSend = String(env.AUTO_SEND_NURTURE).toLowerCase() === 'true';

      if (autoSend) {
        await sendToLead(env, lead, draft);
      } else {
        await sendDraftForReview(env, lead, draft);
      }

      lead.lastContactedAt = new Date().toISOString();
      lead.status = 'nurturing';
      await env.LEADS_KV.put(`lead:${lead.id}`, JSON.stringify(lead));
      results.push({ id: lead.id, sent: autoSend ? 'to_lead' : 'drafted_for_review' });
    } catch (err) {
      results.push({ id: lead.id, error: String(err) });
    }
  }

  return { checked: list.keys.length, due: dueLeads.length, results };
}

async function draftCheckIn(env, lead) {
  const prompt = `Write a short (under 100 words), warm, non-pushy check-in email from Bharath Kadiyala to ${lead.firstName || 'a prospective buyer'}, who is exploring new-construction homes in ${lead.area || 'Tampa Bay'} with a ${lead.timeline || 'flexible'} timeline and a budget around ${lead.priceRange || 'to be determined'}. Reference their stated notes if useful: "${lead.notes || ''}". Do not pressure them — just note anything genuinely new worth mentioning in general terms (e.g. new communities releasing, rate environment shifts) and ask if their timeline or priorities have changed. Sign off as Bharath. Plain text only, no markdown, no subject line, no fabricated specific prices or community names beyond what's given above.`;

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({ model: MODEL, max_tokens: 300, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error(`Claude draft failed: ${await res.text()}`);
  const data = await res.json();
  return data.content.find((b) => b.type === 'text')?.text || '';
}

async function sendToLead(env, lead, draft) {
  return fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: [lead.email],
      reply_to: env.RESEND_TO,
      subject: `Checking in, ${lead.firstName || 'there'}`,
      html: renderBody(draft, true),
    }),
  });
}

async function sendDraftForReview(env, lead, draft) {
  return fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: [env.RESEND_TO],
      subject: `Nurture draft ready: ${lead.firstName || 'lead'} (${lead.email})`,
      html: `<p style="font-family:sans-serif">Draft for <strong>${lead.firstName || ''} &lt;${lead.email}&gt;</strong> — forward it yourself, or set <code>AUTO_SEND_NURTURE=true</code> to send these automatically going forward.</p>` + renderBody(draft, false),
    }),
  });
}

function renderBody(draft, includeUnsubscribe) {
  const paragraphs = draft.split('\n').filter(Boolean).map((p) => `<p>${escapeHtml(p)}</p>`).join('');
  const footer = includeUnsubscribe
    ? '<p style="font-size:12px;color:#93a0ab">If you\'d rather not receive periodic check-ins, just reply and let us know.</p>'
    : '';
  return `<div style="font-family:sans-serif;font-size:15px;line-height:1.5;color:#1C2430">${paragraphs}${footer}</div>`;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}
