const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "Content-Type, Authorization" }
});
const now = () => new Date().toISOString();
const b64url = (bytes) => {
  let s = ""; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, "0")).join("");
}
function parseRow(row) {
  if (!row) return null;
  return {
    ...row,
    original_snapshot: JSON.parse(row.original_snapshot),
    review_snapshot: JSON.parse(row.review_snapshot)
  };
}
function ownerAuthorized(request, env) {
  const supplied = request.headers.get("authorization") || "";
  const expected = `Bearer ${env.OWNER_API_KEY || ""}`;
  return Boolean(env.OWNER_API_KEY) && supplied.length === expected.length && supplied === expected;
}
async function handleApi(request, env) {
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON body." }, 400); }
  const action = String(body.action || "");
  const ownerActions = new Set(["create", "list", "detail", "accept", "reject"]);
  if (ownerActions.has(action) && !ownerAuthorized(request, env)) return json({ error: "Owner authorization failed. Check the Worker URL and Owner API key." }, 401);

  try {
    if (action === "create") {
      if (!body.project_name || !body.snapshot || !Array.isArray(body.snapshot.materials) || !Array.isArray(body.snapshot.views))
        return json({ error: "Project name and a valid material-board snapshot are required." }, 400);
      const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
      const tokenHash = await sha256(token);
      const id = crypto.randomUUID(); const stamp = now();
      const snapshot = JSON.stringify(body.snapshot);
      await env.DB.prepare(`INSERT INTO client_reviews
        (id, project_name, client_name, token_hash, status, original_snapshot, review_snapshot, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?)`)
        .bind(id, String(body.project_name).slice(0, 300), String(body.client_name || "").slice(0, 200), tokenHash, snapshot, snapshot, stamp, stamp).run();
      return json({ review: { id, project_name: body.project_name, status: "draft" }, token, client_url: new URL(`/?token=${encodeURIComponent(token)}`, request.url).toString() }, 201);
    }

    if (action === "list") {
      const { results = [] } = await env.DB.prepare(`SELECT id, project_name, client_name, status, created_at, updated_at, submitted_at
        FROM client_reviews ORDER BY created_at DESC LIMIT 200`).all();
      return json({ reviews: results });
    }

    if (action === "detail") {
      const row = await env.DB.prepare("SELECT * FROM client_reviews WHERE id = ?").bind(String(body.review_id || "")).first();
      if (!row) return json({ error: "Review not found." }, 404);
      const r = parseRow(row);
      return json({ review: { ...r, snapshot: r.review_snapshot } });
    }

    if (action === "accept" || action === "reject") {
      const status = action === "accept" ? "closed" : "closed";
      const result = await env.DB.prepare("UPDATE client_reviews SET status = ?, updated_at = ? WHERE id = ? AND status IN ('draft','submitted')")
        .bind(status, now(), String(body.review_id || "")).run();
      if (!result.meta?.changes) return json({ error: "Review not found or already closed." }, 404);
      return json({ ok: true, status });
    }

    if (["open", "save", "submit"].includes(action)) {
      const token = String(body.token || ""); if (!token) return json({ error: "Missing review token." }, 400);
      const hash = await sha256(token);
      const row = await env.DB.prepare("SELECT * FROM client_reviews WHERE token_hash = ?").bind(hash).first();
      if (!row) return json({ error: "This review link is invalid or no longer available." }, 404);
      if (action === "open") {
        const r = parseRow(row);
        return json({ review: { project_name: r.project_name, client_name: r.client_name, client_note: r.client_note, status: r.status, snapshot: r.review_snapshot } });
      }
      if (row.status !== "draft") return json({ error: "This review has already been submitted or closed." }, 409);
      if (action === "save" || action === "submit") {
        if (!body.snapshot || !Array.isArray(body.snapshot.materials) || !Array.isArray(body.snapshot.views)) return json({ error: "Invalid review snapshot." }, 400);
        const status = action === "submit" ? "submitted" : "draft";
        const stamp = now();
        await env.DB.prepare(`UPDATE client_reviews SET review_snapshot = ?, client_note = ?, client_name = ?, status = ?, updated_at = ?, submitted_at = ? WHERE id = ? AND status = 'draft'`)
          .bind(JSON.stringify(body.snapshot), String(body.client_note || "").slice(0, 5000), String(body.client_name || "").slice(0, 200), status, stamp, action === "submit" ? stamp : null, row.id).run();
        return json({ ok: true, status });
      }
    }
    return json({ error: "Unknown action." }, 400);
  } catch (error) {
    return json({ error: error?.message || "Unexpected server error." }, 500);
  }
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "Content-Type, Authorization", "access-control-max-age": "86400" } });
    const url = new URL(request.url);
    if (url.pathname === "/api") return handleApi(request, env);
    if (url.pathname === "/health") return json({ ok: true, service: "Material Studio Client Review", version: "1.0.5" });
    if (env.ASSETS) {
      const asset = await env.ASSETS.fetch(request);
      if (url.pathname === "/" || url.pathname === "/index.html") {
        const headers = new Headers(asset.headers);
        headers.set("cache-control", "no-store, no-cache, must-revalidate, max-age=0");
        headers.set("pragma", "no-cache");
        return new Response(asset.body, { status: asset.status, statusText: asset.statusText, headers });
      }
      return asset;
    }
    return new Response("Not found", { status: 404 });
  }
};
