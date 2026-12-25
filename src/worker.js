// Semáforo de carga: OAuth with Hevy and an adapted copy of a routine.
const HEVY = "https://hevy.com", API = "https://api.hevyapp.com", COPY = "Semáforo – hoy";
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = u => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const key = async env => crypto.subtle.importKey("raw",
  await crypto.subtle.digest("SHA-256", enc.encode("session:" + env.HEVY_CLIENT_SECRET)), "AES-GCM", false, ["encrypt", "decrypt"]);
async function seal(env, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(env), enc.encode(JSON.stringify(data))));
  return b64(iv) + "." + b64(ct);
}
async function open(env, value) {
  try {
    const [iv, ct] = value.split(".").map(unb64);
    return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await key(env), ct)));
  } catch { return null; }
}
const readCookie = (req, name) => (req.headers.get("cookie") || "").split("; ").find(c => c.startsWith(name + "="))?.slice(name.length + 1);
const cookie = (name, value, age) => `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const redirect = (to, cookies = []) => { const h = new Headers({ location: to }); cookies.forEach(c => h.append("set-cookie", c)); return new Response(null, { status: 302, headers: h }); };

async function token(env, params) {
  const r = await fetch(HEVY + "/api/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: env.HEVY_CLIENT_ID, client_secret: env.HEVY_CLIENT_SECRET }) });
  if (!r.ok) return null;
  const t = await r.json();
  return { access: t.access_token, refresh: t.refresh_token, exp: Date.now() + (t.expires_in - 60) * 1000, user: t.username };
}

class HevyError extends Error { constructor(status) { super("Hevy " + status); this.status = status; } }
async function hevy(session, path, method = "GET", body) {
  const r = await fetch(API + path, { method, headers: { authorization: "Bearer " + session.access, ...(body && { "content-type": "application/json" }) }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new HevyError(r.status);
  return r.json();
}
async function routines(session) {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const d = await hevy(session, `/v1/routines?page=${page}&pageSize=10`);
    all.push(...d.routines);
    if (page >= d.page_count) break;
  }
  return all;
}

// Level 1: 10% less weight. Level 2: one set less and 20% less weight.
export function adapt(exercises, level, remove, types) {
  const factor = [1, 0.9, 0.8][level];
  return exercises.filter(e => !remove.includes(e.exercise_template_id)).map(e => {
    let sets = e.sets;
    if (level === 2) {
      const last = sets.map(s => s.type).lastIndexOf("normal");
      if (sets.filter(s => s.type === "normal").length > 1) sets = sets.filter((_, i) => i !== last);
    }
    // On assisted exercises the number is help, so lowering it would make them harder.
    const assisted = (types[e.exercise_template_id] || "").includes("assisted");
    return {
      exercise_template_id: e.exercise_template_id, superset_id: e.superset_id ?? null,
      rest_seconds: e.rest_seconds ?? null, notes: e.notes || null,
      sets: sets.map(s => ({ type: s.type, reps: s.reps ?? null, rep_range: s.rep_range ?? null,
        weight_kg: s.weight_kg == null || assisted ? s.weight_kg ?? null : Math.round(s.weight_kg * factor * 2) / 2,
        distance_meters: s.distance_meters ?? null, duration_seconds: s.duration_seconds ?? null, custom_metric: s.custom_metric ?? null })),
    };
  });
}

const templates = async (session, ids) => Object.fromEntries(await Promise.all([...new Set(ids)].map(async id =>
  [id, await hevy(session, "/v1/exercise_templates/" + encodeURIComponent(id))])));

async function api(req, url, session) {
  if (url.pathname === "/api/routines") {
    const list = (await routines(session)).filter(r => !r.title.startsWith(COPY));
    return json({ user: session.user, routines: list.map(r => ({ id: r.id, title: r.title })) });
  }
  if (url.pathname === "/api/routine") {
    const r = (await routines(session)).find(r => r.id === url.searchParams.get("id"));
    if (!r) return json({ error: "not_found" }, 404);
    const t = await templates(session, r.exercises.map(e => e.exercise_template_id));
    return json({ exercises: r.exercises.map(e => ({ id: e.exercise_template_id, title: e.title,
      muscle: t[e.exercise_template_id].primary_muscle_group, type: t[e.exercise_template_id].type, sets: e.sets })) });
  }
  if (url.pathname === "/api/adapted" && req.method === "POST") {
    if (req.headers.get("origin") !== url.origin) return json({ error: "forbidden" }, 403);
    const { id, level, remove } = await req.json();
    if (![0, 1, 2].includes(level) || !Array.isArray(remove)) return json({ error: "bad_request" }, 400);
    const all = await routines(session);
    const source = all.find(r => r.id === id && !r.title.startsWith(COPY));
    if (!source) return json({ error: "not_found" }, 404);
    const t = await templates(session, source.exercises.map(e => e.exercise_template_id));
    const exercises = adapt(source.exercises, level, remove, Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.type])));
    if (!exercises.length) return json({ error: "empty" }, 400);
    const routine = { title: COPY, notes: "Copia adaptada de: " + source.title, exercises };
    const copy = all.find(r => r.title === COPY);
    if (copy) await hevy(session, "/v1/routines/" + copy.id, "PUT", { routine });
    else await hevy(session, "/v1/routines", "POST", { routine: { ...routine, folder_id: null } });
    return json({ ok: true, title: COPY });
  }
  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), back = url.origin + "/oauth/callback";
    if (url.pathname === "/login") {
      const state = b64(crypto.getRandomValues(new Uint8Array(16)));
      return redirect(`${HEVY}/oauth/authorize?${new URLSearchParams({ client_id: env.HEVY_CLIENT_ID, redirect_uri: back, state })}`, [cookie("state", state, 600)]);
    }
    if (url.pathname === "/oauth/callback") {
      const code = url.searchParams.get("code"), state = url.searchParams.get("state");
      if (!code || !state || state !== readCookie(req, "state")) return redirect("/");
      const session = await token(env, { grant_type: "authorization_code", code });
      if (!session) return redirect("/");
      return redirect("/", [cookie("session", await seal(env, session), 2592000), cookie("state", "", 0)]);
    }
    if (url.pathname === "/logout") return redirect("/", [cookie("session", "", 0)]);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);

    let session = await open(env, readCookie(req, "session") || ""), renewed = null;
    if (session && Date.now() > session.exp) {
      const next = await token(env, { grant_type: "refresh_token", refresh_token: session.refresh });
      session = next && { ...next, user: session.user };
      if (session) renewed = cookie("session", await seal(env, session), 2592000);
    }
    if (!session) return json({ error: "not_connected" }, 401);
    let res;
    try { res = await api(req, url, session); }
    catch (e) { res = json({ error: "hevy", status: e.status || 0 }, 502); }
    if (renewed) res.headers.append("set-cookie", renewed);
    return res;
  },
};
