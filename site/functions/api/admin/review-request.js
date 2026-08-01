const MODEL = 'claude-sonnet-5';

/**
 * Triggered manually by Bharath (via /admin.html) after a closing.
 * Drafts a short, warm, specific review-request email with Claude, then
 * sends it via Resend with the direct Google review link.
 */
export async function onRequestPost({ request, env }) {
  if (!checkAuth(request, env)) return json({ error: 'Unauthorized' }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const { clientFirstName, clientEmail, community, builder, notes } = body;
  if (!clientFirstName || !clientEmail) {
    return json({ error: 'clientFirstName and clientEmail are required' }, 400);
  }
  if (!env.GOOGLE_REVIEW_LINK) {
    return json({ error: 'GOOGLE_REVIEW_LINK is not configured yet.' }, 500);
  }

  const prompt = `Write a short (under 120 words), warm email from Bharath Kadiyala to a client named ${clientFirstName} who just closed on a new-construction home${community ? ` in ${community}` : ''}${builder ? ` with ${builder}` : ''}. Thank them, mention something specific and genuine about the experience if these notes are useful: "${notes || ''}", and ask if they'd share a quick Google review. Sign off as Bharath. Do not include a subject line or the review link itself — those are added separately. Plain text only, no markdown.`;

  let draft;
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: MODEL, max_tokens: 300, messages: [{ role: 'user', content: prompt }] }),
    });
    const data = await res.json();
    draft = data.content?.find((b) => b.type === 'text')?.text || '';
  } catch (err) {
    return json({ error: `Draft generation failed: ${err}` }, 502);
  }

  const html = `<div style="font-family:sans-serif;font-size:15px;line-height:1.5;color:#1C2430">
    ${draft.split('\n').filter(Boolean).map((p) => `<p>${escapeHtml(p)}</p>`).join('')}
    <p><a href="${env.GOOGLE_REVIEW_LINK}" style="background:#E3A130;color:#1C2430;padding:10px 18px;border-radius:4px;text-decoration:none;font-weight:600;">Leave a Google review</a></p>
  </div>`;

  let sendResult = { ok: false, error: 'Resend not configured' };
  if (env.RESEND_API_KEY && env.RESEND_FROM) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.RESEND_API_KEY}` },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: [clientEmail],
        reply_to: env.RESEND_TO,
        subject: `Thank you, ${clientFirstName}!`,
        html,
      }),
    });
    sendResult = { ok: res.ok, status: res.status };
  }

  return json({ ok: true, draft, sendResult });
}

function checkAuth(request, env) {
  return !!env.ADMIN_TOKEN && request.headers.get('X-Admin-Token') === env.ADMIN_TOKEN;
}

function escapeHtml(s) {
  return s.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}
