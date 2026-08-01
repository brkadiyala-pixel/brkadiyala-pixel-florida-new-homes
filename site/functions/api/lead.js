import { submitLead } from '../_shared/submitLead.js';

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON body' }, 400);
  }

  if (!body.email && !body.phone) {
    return json({ ok: false, error: 'An email or phone number is required.' }, 400);
  }
  if (!body.consent) {
    return json({ ok: false, error: 'Consent is required to submit this form.' }, 400);
  }

  const result = await submitLead(env, { ...body, capturedVia: 'website_form' });
  return json({ ok: true, result });
}

export async function onRequestOptions() {
  return new Response(null, { headers: corsHeaders() });
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  });
}
