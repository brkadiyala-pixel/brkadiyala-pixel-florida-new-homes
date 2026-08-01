/**
 * Shared lead-delivery helper used by both:
 *  - /api/lead        (the on-page "Get My Free Home Plan" form)
 *  - /api/concierge    (the AI concierge, once it has gathered enough info)
 *
 * Two things always happen when a lead comes in:
 *  1. It's pushed to BoldTrail (kvCORE) so it lands in the CRM/drip campaigns.
 *  2. Bharath gets an email notification via Resend so nothing sits unseen.
 *
 * BOLDTRAIL_WEBHOOK_URL / BOLDTRAIL_API_KEY are placeholders until the real
 * BoldTrail lead-capture endpoint and key are issued — see README.md.
 */

export async function submitLead(env, lead) {
  const results = { boldtrail: null, email: null, stored: null };

  // --- 0. Persist to KV (powers the nurture agent + manual review-request lookups) ---
  if (env.LEADS_KV) {
    try {
      const id = lead.id || crypto.randomUUID();
      const record = {
        id,
        firstName: lead.firstName || '',
        lastName: lead.lastName || '',
        email: lead.email || '',
        phone: lead.phone || '',
        area: lead.area || '',
        priceRange: lead.priceRange || '',
        timeline: lead.timeline || '',
        financingStatus: lead.financingStatus || '',
        notes: lead.notes || '',
        capturedVia: lead.capturedVia || 'website_form',
        createdAt: lead.createdAt || new Date().toISOString(),
        lastContactedAt: lead.createdAt || new Date().toISOString(),
        status: lead.status || 'new', // new | nurturing | closed | opted_out
      };
      await env.LEADS_KV.put(`lead:${id}`, JSON.stringify(record));
      results.stored = { ok: true, id };
      lead.id = id;
    } catch (err) {
      results.stored = { ok: false, error: String(err) };
    }
  }

  // --- 1. Forward to BoldTrail -------------------------------------------
  if (env.BOLDTRAIL_WEBHOOK_URL) {
    try {
      const res = await fetch(env.BOLDTRAIL_WEBHOOK_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // BoldTrail's actual auth header name/scheme depends on your
          // account setup (API key header vs. bearer token vs. webhook
          // secret). Confirm with BoldTrail support and adjust below.
          ...(env.BOLDTRAIL_API_KEY ? { Authorization: `Bearer ${env.BOLDTRAIL_API_KEY}` } : {}),
        },
        body: JSON.stringify({
          source: 'floridanewhomes.info',
          lead_type: 'new_construction_buyer',
          first_name: lead.firstName || '',
          last_name: lead.lastName || '',
          email: lead.email || '',
          phone: lead.phone || '',
          area: lead.area || '',
          price_range: lead.priceRange || '',
          timeline: lead.timeline || '',
          financing_status: lead.financingStatus || '',
          notes: lead.notes || '',
          consent: !!lead.consent,
          captured_via: lead.capturedVia || 'website_form', // 'website_form' | 'ai_concierge'
          transcript: lead.transcript || null,
        }),
      });
      results.boldtrail = { ok: res.ok, status: res.status };
    } catch (err) {
      results.boldtrail = { ok: false, error: String(err) };
    }
  } else {
    results.boldtrail = { ok: false, error: 'BOLDTRAIL_WEBHOOK_URL not configured yet' };
  }

  // --- 2. Notify the agent via Resend --------------------------------------
  if (env.RESEND_API_KEY && env.RESEND_FROM && env.RESEND_TO) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
        },
        body: JSON.stringify({
          from: env.RESEND_FROM,
          to: [env.RESEND_TO],
          reply_to: lead.email || undefined,
          subject: `New lead: ${lead.firstName || 'Unknown'} — ${lead.area || 'area TBD'} (${lead.capturedVia || 'website_form'})`,
          html: renderLeadEmail(lead),
        }),
      });
      results.email = { ok: res.ok, status: res.status };
    } catch (err) {
      results.email = { ok: false, error: String(err) };
    }
  } else {
    results.email = { ok: false, error: 'Resend env vars not configured yet' };
  }

  return results;
}

function esc(s) {
  return String(s ?? '').replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
}

function renderLeadEmail(lead) {
  return `
    <div style="font-family:sans-serif;font-size:15px;color:#1C2430">
      <h2 style="margin:0 0 12px">New new-construction lead</h2>
      <table cellpadding="6" style="border-collapse:collapse">
        <tr><td><strong>Name</strong></td><td>${esc(lead.firstName)} ${esc(lead.lastName)}</td></tr>
        <tr><td><strong>Email</strong></td><td>${esc(lead.email)}</td></tr>
        <tr><td><strong>Phone</strong></td><td>${esc(lead.phone)}</td></tr>
        <tr><td><strong>Area</strong></td><td>${esc(lead.area)}</td></tr>
        <tr><td><strong>Price range</strong></td><td>${esc(lead.priceRange)}</td></tr>
        <tr><td><strong>Timeline</strong></td><td>${esc(lead.timeline)}</td></tr>
        <tr><td><strong>Financing</strong></td><td>${esc(lead.financingStatus)}</td></tr>
        <tr><td><strong>Source</strong></td><td>${esc(lead.capturedVia)}</td></tr>
      </table>
      ${lead.notes ? `<p><strong>Notes:</strong> ${esc(lead.notes)}</p>` : ''}
      ${lead.transcript ? `<details><summary>Concierge transcript</summary><pre style="white-space:pre-wrap;font-size:13px">${esc(lead.transcript)}</pre></details>` : ''}
    </div>
  `;
}
