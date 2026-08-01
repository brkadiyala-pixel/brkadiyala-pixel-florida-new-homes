export async function onRequestPost({ request, env }) {
  if (!env.ADMIN_TOKEN || request.headers.get('X-Admin-Token') !== env.ADMIN_TOKEN) {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (!env.LEADS_KV) {
    return json({ error: 'KV namespace not bound (reusing the LEADS_KV binding for market data too).' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Invalid JSON body' }, 400);
  }

  const record = {
    population: body.population || '',
    populationGrowth: body.populationGrowth || '',
    medianSalePrice: body.medianSalePrice || '',
    medianSalePriceMonth: body.medianSalePriceMonth || '',
    daysOnMarket: body.daysOnMarket || '',
    sourceNote: body.sourceNote || '',
    updatedAt: new Date().toISOString(),
  };
  await env.LEADS_KV.put('market:latest', JSON.stringify(record));

  return json({ ok: true, record });
}

export async function onRequestGet({ request, env }) {
  if (!env.ADMIN_TOKEN || request.headers.get('X-Admin-Token') !== env.ADMIN_TOKEN) {
    return json({ error: 'Unauthorized' }, 401);
  }
  const current = env.LEADS_KV ? await env.LEADS_KV.get('market:latest') : null;
  return json({ ok: true, record: current ? JSON.parse(current) : null });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}
