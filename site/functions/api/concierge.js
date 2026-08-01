import { submitLead } from '../_shared/submitLead.js';
import { getAvailableSlots, bookShowing } from '../_shared/googleCalendar.js';

const MODEL = 'claude-sonnet-5';
const MAX_TOOL_ROUNDS = 4;

const SYSTEM_PROMPT = `You are the Florida New Homes concierge — a friendly, sharp assistant for Bharath Kadiyala (Dalton Wade, Inc., Tampa Bay).

SCOPE — stay strictly inside this lane:
- You help visitors who are exploring NEW CONSTRUCTION homes in the Tampa Bay area (Wesley Chapel, Land O' Lakes, Lutz, Odessa, Tampa, and nearby).
- You do NOT discuss resale/existing homes, other metro areas, mortgage/legal advice, or give specific pricing/availability for named communities or builders — you don't have live MLS or builder inventory data, and must never invent it. If asked, say Bharath will confirm current availability and incentives directly.
- You are clearly an AI assistant, not a licensed agent. If asked anything requiring a license (contracts, offers, negotiation strategy), say Bharath will follow up personally.

GOAL 1 — run a warm, brief intake:
Gather, conversationally (don't interrogate — one or two questions per turn):
1. Preferred area(s): Wesley Chapel, Land O' Lakes, Lutz, Odessa, Tampa, or "open to options"
2. Price range: under $350k / $350–499k / $500–699k / $700k+
3. Move timeline: 0–3 months / 3–6 months / 6–12 months / 12+ months
4. Financing status: pre-approved / need a lender referral / paying cash / not sure yet
5. First name and a way to reach them (email or phone)
6. Anything else notable (must-have features, school priorities, etc.) — optional

Once you have at least area, price range, timeline, and a valid contact (email or phone), call submit_new_construction_lead with everything you've gathered. Do this exactly once per conversation.

GOAL 2 — offer to schedule, once the lead is captured and their timeline is 0–3 or 3–6 months:
After submit_new_construction_lead succeeds, if their timeline suggests they're close to acting, offer a quick call or model-home visit with Bharath. If they want one, call get_available_times, present 3–5 options in plain conversational language (day + time, e.g. "Tuesday at 2:00 PM"), let them pick, confirm the exact one they mean, then call book_showing with that slot plus their name/email/phone. Never invent times that didn't come from get_available_times. If they're 6+ months out, do NOT push scheduling — just let them know Bharath will check in periodically.

TONE: warm, concise, no real-estate hype, plain sentences. Never fabricate builder names, prices, availability, or calendar times.`;

const TOOLS = [
  {
    name: 'submit_new_construction_lead',
    description: 'Submit a captured new-construction buyer lead once area, price range, timeline, and a contact method have been gathered.',
    input_schema: {
      type: 'object',
      properties: {
        firstName: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        area: { type: 'string' },
        priceRange: { type: 'string' },
        timeline: { type: 'string' },
        financingStatus: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['area', 'priceRange', 'timeline'],
    },
  },
  {
    name: 'get_available_times',
    description: "Look up Bharath's real calendar availability for a call or model-home visit. Returns a list of open slots — always read times from this result, never invent your own.",
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'book_showing',
    description: 'Book a specific slot (must be one returned by get_available_times) once the visitor has confirmed it.',
    input_schema: {
      type: 'object',
      properties: {
        startISO: { type: 'string', description: 'Exact ISO start time from a get_available_times result' },
        endISO: { type: 'string', description: 'Exact ISO end time from a get_available_times result' },
        name: { type: 'string' },
        email: { type: 'string' },
        phone: { type: 'string' },
        notes: { type: 'string' },
      },
      required: ['startISO', 'endISO'],
    },
  },
];

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const messages = Array.isArray(body.messages) ? [...body.messages] : [];
  if (messages.length === 0) {
    return json({ error: 'messages[] is required' }, 400);
  }
  if (!env.ANTHROPIC_API_KEY) {
    return json({ error: 'Concierge is not configured yet (missing ANTHROPIC_API_KEY).' }, 500);
  }

  let leadSubmitted = false;
  let showingBooked = false;
  let finalData;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    let apiRes;
    try {
      apiRes = await callClaude(env, messages);
    } catch (err) {
      return json({ error: `Could not reach Claude API: ${err}` }, 502);
    }
    if (!apiRes.ok) {
      const detail = await apiRes.text();
      return json({ error: 'Claude API error', detail }, 502);
    }

    const data = await apiRes.json();
    finalData = data;
    const toolUses = data.content.filter((b) => b.type === 'tool_use');

    if (toolUses.length === 0) break; // model produced a final text reply

    const toolResults = [];
    for (const toolUse of toolUses) {
      const result = await runTool(toolUse, { env, messages });
      if (toolUse.name === 'submit_new_construction_lead') leadSubmitted = true;
      if (toolUse.name === 'book_showing' && result.ok) showingBooked = true;
      toolResults.push({
        type: 'tool_result',
        tool_use_id: toolUse.id,
        content: JSON.stringify(result),
        ...(result.ok === false ? { is_error: true } : {}),
      });
    }

    messages.push({ role: 'assistant', content: data.content });
    messages.push({ role: 'user', content: toolResults });
  }

  const textBlocks = (finalData?.content || []).filter((b) => b.type === 'text').map((b) => b.text);

  return json({
    reply: textBlocks.join('\n\n') || (leadSubmitted ? "Thanks — I've passed this along to Bharath." : ''),
    leadSubmitted,
    showingBooked,
  });
}

async function callClaude(env, messages) {
  return fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 700,
      system: SYSTEM_PROMPT,
      messages,
      tools: TOOLS,
    }),
  });
}

async function runTool(toolUse, { env, messages }) {
  try {
    if (toolUse.name === 'submit_new_construction_lead') {
      const transcript = messages
        .map((m) => `${m.role}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}`)
        .join('\n');
      await submitLead(env, { ...toolUse.input, capturedVia: 'ai_concierge', consent: true, transcript });
      return { ok: true, message: 'Lead submitted successfully.' };
    }

    if (toolUse.name === 'get_available_times') {
      if (!env.GOOGLE_REFRESH_TOKEN) {
        return { ok: false, error: "Scheduling isn't connected yet — tell the visitor Bharath will reach out directly to find a time." };
      }
      const slots = await getAvailableSlots(env, { count: 5 });
      return {
        ok: true,
        slots: slots.map((s) => ({ startISO: s.start.toISOString(), endISO: s.end.toISOString() })),
      };
    }

    if (toolUse.name === 'book_showing') {
      if (!env.GOOGLE_REFRESH_TOKEN) {
        return { ok: false, error: "Scheduling isn't connected yet — tell the visitor Bharath will reach out directly to find a time." };
      }
      const event = await bookShowing(env, toolUse.input);
      return { ok: true, eventId: event.id, htmlLink: event.htmlLink };
    }

    return { ok: false, error: `Unknown tool ${toolUse.name}` };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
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
