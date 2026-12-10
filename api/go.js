// Affiliate tracking redirector — spec: instinct-partner-tracking-spec-2026-12-10.md §5,
// plus Instinct's five fixes (2026-12-10).
// Route: /go/{partner}/{source} (rewritten to /api/go?partner=&source=).
// Decision (documented): empty source /go/{partner} is treated exactly like an
// unknown source — 302 to the partner destination, counted as source "unknown".
// Unknown partner → 404. Destination comes only from config/partners.json;
// the request query is never read for the destination. Config parse failure
// fails closed: every request 404s, no default destination.
// Counts aggregate clicks only: no cookie, IP, UA, referrer. Counting stays
// inert until KV env vars are provisioned; the redirect always works.
// Day keys (clicks:YYYY-MM-DD:...) are UTC days, not Morocco local days —
// Morocco is UTC+0 year-round, so they coincide; if that ever changes,
// stats reads must allow for the offset.
// SWAP-IN CHECKLIST (when a programme is approved): in the SAME edit that
// sets approved:true and fills affiliate_param/affiliate_id/subid_param,
// update dest_host_allowlist to include the new destination host (partner
// links often land on a network/tracking host, not the provider domain) —
// otherwise the allowlist check fails closed and every click 404s. Then
// test the new host end-to-end (/go/{partner}/{source} → 302 to the
// partner URL) before deploying.
function loadPartners() {
  try {
    // require() so Vercel's file tracing bundles the config with the function;
    // a JSON parse failure throws here and is caught below.
    const parsed = require('../config/partners.json');
    // Map, not a plain object: __proto__/constructor lookups can never hit
    // Object.prototype members.
    return new Map(Object.entries(parsed));
  } catch (_) {
    return new Map(); // fail closed
  }
}
const partners = loadPartners();

async function count(partner, source) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return; // counting store not provisioned yet; redirect still works
  const day = new Date().toISOString().slice(0, 10);
  const cmds = [
    ['INCR', `clicks:${day}:${partner}:${source}`],
    ['EXPIRE', `clicks:${day}:${partner}:${source}`, 400 * 24 * 3600],
    ['INCR', `clicks_total:${partner}:${source}`],
  ];
  try {
    await fetch(`${url}/pipeline`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmds),
      signal: AbortSignal.timeout(1000),
    });
  } catch (_) { /* counting must never break the redirect */ }
}

module.exports = async (req, res) => {
  const { partner, source } = req.query || {};
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  const partnerKey = typeof partner === 'string' ? partner.toLowerCase() : undefined;
  const cfg = partnerKey ? partners.get(partnerKey) : undefined;
  if (!cfg) {
    res.status(404).send('Not found');
    return;
  }
  // Known partner always redirects. A source outside the configured list
  // (including empty/missing) is normalised to "unknown" for counting and
  // for the subid value — it never 404s.
  const knownSources = Array.isArray(cfg.sources) ? cfg.sources : [];
  const effectiveSource = knownSources.includes(source) ? source : 'unknown';

  let dest;
  try {
    dest = new URL(cfg.dest_template);
  } catch (_) {
    res.status(404).send('Not found'); // fail closed on bad config
    return;
  }
  if (cfg.approved) {
    // Structure only until a programme is approved: parameter names are
    // per-partner config, blank = disabled. Nothing is invented here.
    if (cfg.affiliate_param && cfg.affiliate_id) {
      dest.searchParams.set(cfg.affiliate_param, cfg.affiliate_id);
    }
    if (cfg.subid_param) {
      dest.searchParams.set(cfg.subid_param, effectiveSource);
    }
  }
  const allowlist = Array.isArray(cfg.dest_host_allowlist) ? cfg.dest_host_allowlist : [];
  if (!allowlist.includes(dest.hostname)) {
    res.status(404).send('Not found'); // fail closed, no default destination
    return;
  }
  // Respond first, count after: the visitor never waits on the counting
  // store. count() is timeout-bounded and swallows its own errors.
  res.setHeader('Location', dest.toString());
  res.status(302).end();
  await count(partnerKey, effectiveSource);
};
