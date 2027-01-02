// AnuDeal behind Cloudflare. Nobody sees the page, or even the locked files, without having proved an e-mail address that stands on the list
// in Cloudflare Zero Trust (Access). This program checks that proof itself as well: if somebody takes the gate away by mistake, everything stays shut.
//
//   GET /data/deals.json ...   the locked files, from the branch `deals` of the private repository
//   GET anything else          the page (folder public)
//   every ten minutes          has the Pi missed a round? Then GitHub's backup is woken. (Until 1.22.0 that was a workflow in the public repository.)
//
// Secrets, typed in at Cloudflare and nowhere else: TEAM (the first part of ....cloudflareaccess.com), AUD (the application's tag),
// GITHUB_READ (may only read Contents of home-apps), DEAL_START (may only start the backup in general-tools; without it there is no backup).
const REPO = "anushian/home-apps", BACKUP = "anushian/general-tools/actions/workflows/deal-scanner-backup.yml", HOST = "anudeal.ca";
const FILES = new Set(["deals.json", "people.json", "flyers.json"]), KEEP = 15000;
const HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'", "Strict-Transport-Security": "max-age=31536000", "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet",
  "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "geolocation=(), payment=(), usb=(), camera=(self), microphone=(self)",
};
const answer = (body, status = 200, more = {}) => new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...HEADERS, ...more } });
const bytes = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0)), part = s => JSON.parse(new TextDecoder().decode(bytes(s)));

// Cloudflare's own public keys. They change every few weeks, so an unknown one is looked up again, at most once a minute.
let known = { at: 0, from: "", keys: new Map() };
async function keyOf(issuer, kid, now) {
  const old = now - known.at;
  if (known.from !== issuer || old > 3600 || (!known.keys.has(kid) && old > 60)) {
    const r = await fetch(issuer + "/cdn-cgi/access/certs", { redirect: "error" });
    if (!r.ok) throw Error();
    const keys = new Map();
    for (const k of (await r.json()).keys || []) if (k.kty === "RSA" && k.kid) keys.set(k.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: k.n, e: k.e }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
    known = { at: now, from: issuer, keys };
  }
  return known.keys.get(kid);
}
// The e-mail address that Access has checked, or "" for everybody else.
export async function who(request, env, now = Date.now() / 1000) {
  try {
    const token = request.headers.get("Cf-Access-Jwt-Assertion") || "", [head, body, sign, ...rest] = token.split(".");
    if (!sign || rest.length || !/^[a-z0-9-]{1,63}$/.test(env.TEAM || "") || !/^[0-9a-f]{64}$/.test(env.AUD || "")) return "";
    const h = part(head), said = part(body), issuer = "https://" + env.TEAM + ".cloudflareaccess.com";
    if (h.alg !== "RS256" || typeof h.kid !== "string" || said.iss !== issuer || ![said.aud].flat().includes(env.AUD) || !(said.exp > now) || said.nbf > now + 60) return "";
    const key = await keyOf(issuer, h.kid, now);
    if (!key || !await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, bytes(sign), new TextEncoder().encode(head + "." + body))) return "";
    return typeof said.email === "string" ? said.email : "";
  } catch { return ""; }
}

const github = (path, token, more = {}) => fetch("https://api.github.com/repos/" + path, { redirect: "error", ...more,
  headers: { Authorization: "Bearer " + token, "User-Agent": "anudeal", "X-GitHub-Api-Version": "2022-11-28", Accept: "application/vnd.github.raw+json" } });
const read = name => REPO + "/contents/" + name + "?ref=deals";
const held = new Map();  // a few seconds, so that many phones at once are one question at GitHub
async function file(name, env) {
  const h = held.get(name);
  if (h && Date.now() - h.at < KEEP) return h;
  const r = await github(read(name), env.GITHUB_READ), x = { at: Date.now(), status: r.status, text: r.ok ? await r.text() : "" };
  if (r.ok || r.status === 404) held.set(name, x);
  return x;
}

// The same numbers and words as in pi/watch/watch.py.
export function look(status, now) {
  if (now % 1800 < 7 * 60) return "not a time for a round";
  const n = k => typeof status?.[k] === "number" ? status[k] : 0, quiet = now - n("home"), last = now - n("at");
  if (quiet >= 0 && quiet < 35 * 60) return "the home machine is working";
  return last >= 0 && last < 25 * 60 ? "done a moment ago" : "go";
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Cloudflare takes the lock off before it gets here. Nothing of the page goes out without it, and there is only one address.
    if (url.hostname === "www." + HOST || (url.protocol === "http:" && url.hostname === HOST)) return new Response(null, { status: 301, headers: { Location: "https://" + HOST + url.pathname + url.search, ...HEADERS } });
    if (!await who(request, env)) return answer("Nothing here.", 403);
    if (request.method !== "GET" && request.method !== "HEAD") return answer("No.", 405, { Allow: "GET, HEAD" });
    if (url.pathname.startsWith("/data/")) {
      const name = url.pathname.slice(6);
      if (!FILES.has(name)) return answer("Nothing here.", 404);
      try {
        const f = await file(name, env);
        return f.text ? answer(f.text, 200, { "Content-Type": "application/json" }) : answer(f.status === 404 ? "Nothing here." : "GitHub says " + f.status, f.status === 404 ? 404 : 502);
      } catch { return answer("GitHub can't be reached.", 502); }
    }
    const r = await env.ASSETS.fetch(request), headers = new Headers(r.headers);
    for (const [k, v] of Object.entries(HEADERS)) headers.set(k, v);
    headers.set("Cache-Control", "private, no-cache");
    return new Response(r.body, { status: r.status, headers });
  },
  async scheduled(event, env) {
    if (!env.DEAL_START || !env.GITHUB_READ) return console.log("The backup is not set up: a secret is missing.");
    const r = await github(read("status.json"), env.GITHUB_READ);
    if (!r.ok) return console.log("GitHub says " + r.status);
    const said = look(await r.json().catch(() => ({})), Date.now() / 1000);
    console.log(said);
    if (said === "go") console.log("Backup: " + (await github(BACKUP + "/dispatches", env.DEAL_START, { method: "POST", body: JSON.stringify({ ref: "main" }) })).status);
  },
};
