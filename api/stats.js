// Token-protected aggregate click totals. Set STATS_TOKEN in Vercel env.
// Day keys are UTC days, not Morocco local days (see api/go.js header).
module.exports = async (req, res) => {
  if (!process.env.STATS_TOKEN || req.headers.authorization !== `Bearer ${process.env.STATS_TOKEN}`) {
    res.status(401).json({ error: 'unauthorized' });
    return;
  }
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) { res.status(503).json({ error: 'counting store not provisioned' }); return; }
  const { partner, source } = req.query || {};
  // Validate before building the Upstash path: partner/source go into a URL
  // path segment, so anything outside [a-z0-9-] is rejected outright.
  if (typeof partner !== 'string' || typeof source !== 'string' ||
      !/^[a-z0-9-]+$/.test(partner) || !/^[a-z0-9-]+$/.test(source)) {
    res.status(400).json({ error: 'invalid partner or source' });
    return;
  }
  let data;
  try {
    const r = await fetch(`${url}/get/clicks_total:${partner}:${source}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    data = await r.json();
  } catch (_) {
    res.status(502).json({ error: 'counting store unreachable' });
    return;
  }
  res.status(200).json({ partner, source, total: Number((data && data.result) || 0) });
};
