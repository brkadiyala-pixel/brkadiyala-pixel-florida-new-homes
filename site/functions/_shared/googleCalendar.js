/**
 * Minimal Google Calendar integration used by the scheduler tools in
 * functions/api/concierge.js. Auth uses a long-lived OAuth refresh token
 * (one-time setup — see README.md "Showing/consult scheduler" section)
 * rather than a service account, since this calendar is Bharath's own.
 */

async function getAccessToken(env) {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) throw new Error(`Google token refresh failed: ${await res.text()}`);
  const data = await res.json();
  return data.access_token;
}

/**
 * Returns up to `count` open 30-minute slots between 9am-5pm (calendar's own
 * timezone) on the next available weekdays, skipping busy blocks.
 */
export async function getAvailableSlots(env, { count = 5, daysAhead = 10 } = {}) {
  const accessToken = await getAccessToken(env);
  const calendarId = env.GOOGLE_CALENDAR_ID || 'primary';

  const now = new Date();
  const timeMin = now.toISOString();
  const timeMax = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000).toISOString();

  const fbRes = await fetch('https://www.googleapis.com/calendar/v3/freeBusy', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ timeMin, timeMax, items: [{ id: calendarId }] }),
  });
  if (!fbRes.ok) throw new Error(`freeBusy lookup failed: ${await fbRes.text()}`);
  const fbData = await fbRes.json();
  const busy = (fbData.calendars?.[calendarId]?.busy || []).map((b) => ({
    start: new Date(b.start),
    end: new Date(b.end),
  }));

  const slots = [];
  const cursor = new Date(now);
  cursor.setMinutes(0, 0, 0);
  cursor.setHours(cursor.getHours() + 1); // start an hour out

  while (slots.length < count && cursor < new Date(timeMax)) {
    const day = cursor.getUTCDay();
    const hour = cursor.getUTCHours();
    const isWeekday = day !== 0 && day !== 6;
    const inBusinessHours = hour >= 14 && hour < 21; // ~9am-4:30pm ET in UTC; adjust to your timezone

    if (isWeekday && inBusinessHours) {
      const slotEnd = new Date(cursor.getTime() + 30 * 60 * 1000);
      const overlaps = busy.some((b) => cursor < b.end && slotEnd > b.start);
      if (!overlaps) {
        slots.push({ start: new Date(cursor), end: slotEnd });
      }
    }
    cursor.setMinutes(cursor.getMinutes() + 30);
  }

  return slots;
}

export async function bookShowing(env, { startISO, endISO, name, email, phone, notes }) {
  const accessToken = await getAccessToken(env);
  const calendarId = env.GOOGLE_CALENDAR_ID || 'primary';

  const res = await fetch(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        summary: `New-construction consult: ${name || 'Website lead'}`,
        description: [
          `Booked via the AI concierge on floridanewhomes.info`,
          email ? `Email: ${email}` : null,
          phone ? `Phone: ${phone}` : null,
          notes ? `Notes: ${notes}` : null,
        ].filter(Boolean).join('\n'),
        start: { dateTime: startISO },
        end: { dateTime: endISO },
        attendees: email ? [{ email }] : [],
        reminders: { useDefault: true },
      }),
    }
  );
  if (!res.ok) throw new Error(`Calendar event creation failed: ${await res.text()}`);
  return res.json();
}
