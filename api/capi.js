const PIXEL_ID = "1055869617545984";
const ALLOWED = ["PageView", "ViewContent", "InitiateCheckout"];

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  const token = process.env.META_CAPI_TOKEN;
  if (!token) return res.status(500).json({ error: "no token" });
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  b = b || {};
  if (!ALLOWED.includes(b.event_name) || !b.event_id) return res.status(400).json({ error: "bad event" });

  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || undefined;
  const user_data = { client_ip_address: ip, client_user_agent: req.headers["user-agent"] };
  if (b.fbp) user_data.fbp = String(b.fbp).slice(0, 200);
  if (b.fbc) user_data.fbc = String(b.fbc).slice(0, 500);

  const event = {
    event_name: b.event_name,
    event_time: Math.floor(Date.now() / 1000),
    event_id: String(b.event_id).slice(0, 100),
    action_source: "website",
    event_source_url: String(b.event_source_url || "").slice(0, 1000),
    user_data,
  };
  if (b.custom_data && typeof b.custom_data === "object") {
    const c = b.custom_data, cd = {};
    if (typeof c.value === "number") cd.value = c.value;
    if (c.currency === "EUR") cd.currency = "EUR";
    if (typeof c.content_name === "string") cd.content_name = c.content_name.slice(0, 100);
    event.custom_data = cd;
  }
  const payload = { data: [event] };
  if (process.env.META_TEST_CODE) payload.test_event_code = process.env.META_TEST_CODE;

  try {
    const r = await fetch(`https://graph.facebook.com/v23.0/${PIXEL_ID}/events?access_token=${encodeURIComponent(token)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const j = await r.json();
    return res.status(r.ok ? 200 : 502).json(r.ok ? { ok: true, received: j.events_received } : { ok: false, error: j.error && j.error.message });
  } catch (e) {
    return res.status(502).json({ ok: false, error: "fetch failed" });
  }
};
