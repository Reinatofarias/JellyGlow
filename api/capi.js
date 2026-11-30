const PIXEL_ID = "1055869617545984";
const ALLOWED = ["PageView", "ViewContent", "InitiateCheckout"];
const PROD_HOSTS = ["jellyglow.origoprod.com"];
const ALLOWED_HOSTS = process.env.VERCEL_ENV === "production" ? PROD_HOSTS : PROD_HOSTS.concat(["localhost"]);
// Veracidade: os únicos valores de checkout que existem na oferta (2, 3 e 6 frascos)
const CHECKOUT_VALUES = [158, 207, 294];
const BOT_UA = /bot|crawl|spider|slurp|headless|phantom|puppeteer|playwright|selenium|lighthouse|pagespeed|facebookexternalhit|meta-externalagent|preview|scan|monitor|curl|wget|python|httpclient|java\//i;
const EVENT_ID = /^(PageView|ViewContent|InitiateCheckout)-(\d{13})-[a-z0-9]{1,12}$/;
const FBP = /^fb\.\d\.\d{13}\.\d{1,25}$/;
const FBC = /^fb\.\d\.\d{13}\.[A-Za-z0-9_\-]{1,400}$/;
const MAX_AGE_MS = 10 * 60 * 1000;

// Proteção por instância (Fluid Compute reaproveita instâncias): limite por IP e anti-replay.
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 20;
const hits = new Map();
const seen = new Map();
function limited(ip) {
  const now = Date.now();
  if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > RATE_WINDOW_MS) hits.delete(k);
  const h = hits.get(ip);
  if (!h || now - h.t > RATE_WINDOW_MS) { hits.set(ip, { t: now, n: 1 }); return false; }
  h.n++;
  return h.n > RATE_MAX;
}
function replay(id) {
  const now = Date.now();
  if (seen.size > 20000) for (const [k, t] of seen) if (now - t > MAX_AGE_MS) seen.delete(k);
  if (seen.has(id)) return true;
  seen.set(id, now);
  return false;
}
function hostOf(u) { try { return new URL(String(u)).hostname; } catch (e) { return ""; } }

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  if (!String(req.headers["content-type"] || "").startsWith("application/json")) return res.status(415).json({ error: "type" });
  const token = process.env.META_CAPI_TOKEN;
  if (!token) return res.status(500).json({ error: "no token" });

  const ip = String(req.headers["x-real-ip"] || (req.headers["x-forwarded-for"] || "").split(",")[0]).trim() || "";
  const ua = String(req.headers["user-agent"] || "");
  const country = req.headers["x-vercel-ip-country"] || "?";

  // Segurança: só aceita eventos vindos da própria página, por um navegador
  const host = hostOf(req.headers.origin || req.headers.referer || "");
  const fetchSite = req.headers["sec-fetch-site"];
  if (!ALLOWED_HOSTS.includes(host) || (fetchSite && fetchSite !== "same-origin")) {
    console.log(`[capi] recusado origem=${host || "vazia"} site=${fetchSite || "-"} pais=${country}`);
    return res.status(403).json({ error: "origin" });
  }
  if (!ip || limited(ip)) {
    console.log(`[capi] limite excedido ip=${ip || "vazio"} pais=${country}`);
    return res.status(429).json({ error: "rate" });
  }

  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  b = b || {};

  // Veracidade: formato do event_id amarrado ao evento e recente (bloqueia eventos forjados/reenviados)
  const m = EVENT_ID.exec(String(b.event_id || ""));
  if (!ALLOWED.includes(b.event_name) || !m || m[1] !== b.event_name || Math.abs(Date.now() - Number(m[2])) > MAX_AGE_MS) {
    return res.status(400).json({ error: "bad event" });
  }
  if (!ua || BOT_UA.test(ua)) {
    console.log(`[capi] robô ignorado evento=${b.event_name} pais=${country} ua=${ua.slice(0, 120)}`);
    return res.status(200).json({ ok: true, skipped: "bot" });
  }
  if (replay(b.event_id)) return res.status(200).json({ ok: true, skipped: "duplicate" });

  const user_data = { client_ip_address: ip, client_user_agent: ua };
  if (FBP.test(String(b.fbp || ""))) user_data.fbp = b.fbp;
  if (FBC.test(String(b.fbc || ""))) user_data.fbc = b.fbc;

  const event = {
    event_name: b.event_name,
    event_time: Math.floor(Date.now() / 1000),
    event_id: b.event_id,
    action_source: "website",
    user_data,
  };
  if (ALLOWED_HOSTS.includes(hostOf(b.event_source_url))) event.event_source_url = String(b.event_source_url).slice(0, 1000);

  const c = (b.custom_data && typeof b.custom_data === "object") ? b.custom_data : {};
  if (b.event_name === "InitiateCheckout") {
    // Só valores reais da oferta: impede que alguém injete valor falso e distorça o ROAS
    if (!CHECKOUT_VALUES.includes(c.value)) {
      console.log(`[capi] valor inválido recusado valor=${String(c.value).slice(0, 20)} pais=${country}`);
      return res.status(400).json({ error: "bad value" });
    }
    event.custom_data = { value: c.value, currency: "EUR", content_name: "JellyGlow" };
  } else if (b.event_name === "ViewContent") {
    event.custom_data = { content_name: "JellyGlow VSL" };
  }

  const payload = { data: [event], access_token: token };
  if (process.env.META_TEST_CODE) payload.test_event_code = process.env.META_TEST_CODE;

  try {
    const r = await fetch(`https://graph.facebook.com/v23.0/${PIXEL_ID}/events`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const j = await r.json();
    if (!r.ok) console.log(`[capi] erro meta evento=${b.event_name} msg=${j.error && j.error.message}`);
    return res.status(r.ok ? 200 : 502).json(r.ok ? { ok: true, received: j.events_received } : { ok: false });
  } catch (e) {
    return res.status(502).json({ ok: false, error: "fetch failed" });
  }
};
