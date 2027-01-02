"use strict";
// Shared matcher, text-only rendering. Passwords are used only by Web Crypto on this device.
const $ = id => document.getElementById(id), STEP = 40, all = s => document.querySelectorAll(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const read = (k, or) => { try { return JSON.parse(localStorage.getItem(k)) ?? or; } catch { return or; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const { categories, index, rule, useful, fits, product, score } = DealSearch;
const { merge, newer, live, put, old, clean, join, ahead } = DealSync;
const bytes = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
const b64 = b => btoa(Array.from(new Uint8Array(b), c => String.fromCharCode(c)).join(""));
const encode = s => new TextEncoder().encode(s);
const ROUNDS = 600000, WATCH = "deals.watch", DEVICE = "deals.signout", HERE = "deals.list2";
const now = () => Math.floor(Date.now() / 1000);
// Where the locked list is: beside this page, or on the branch named in the published page (pi/export.py).
const FROM = document.querySelector('meta[name="deals-from"]')?.content || "";
let keys = null, revision = 0, reading = false, saving = Promise.resolve(), watchLocked = false;
// The saved list with its times, what the admin has asked for and not seen done yet, and what the home machine last said.
// Home is null while the scanner at home is an older version: then the list stays on this device, as before.
const ELSE = ["off", "set", "push", "marks"];  // what else travels with the list: switched-off sources, alerts, browsers, thumbs
let list = {}, more = {}, asks = {}, home = null, seenOld = "", timer = 0, sending = false, again = false;
const me = () => keys?.id || "main";
async function keyFrom(password, salt) {
  const raw = await crypto.subtle.importKey("raw", encode(password.normalize("NFC").trim()), "PBKDF2", false, ["deriveKey"]);
  const derive = (s, uses) => crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: s, iterations: ROUNDS },
    raw, { name: "AES-GCM", length: 256 }, false, uses);
  const [page, watch] = await Promise.all([
    derive(Uint8Array.from(salt.match(/../g), x => parseInt(x, 16)), ["decrypt"]),
    derive(encode("watch:" + salt), ["encrypt", "decrypt"])
  ]);
  return { page, watch, salt, id: "main" };
}
// A profile's password opens a door, and behind it are two keys: for the deals, and for this profile's own list.
async function doorBytes(password, salt) {
  const raw = await crypto.subtle.importKey("raw", encode(password.normalize("NFC").trim()), "PBKDF2", false, ["deriveBits"]);
  return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: encode("door:" + salt), iterations: ROUNDS }, raw, 256);
}
const aes = (raw, uses) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, uses);
async function openDoor(password, people) {
  const door = await aes(await doorBytes(password, people.salt), ["decrypt"]);
  for (const box of people.doors) {
    const found = await unshut(door, box, "deals:door").catch(() => null);
    if (found) return { page: await aes(bytes(found.page), ["decrypt"]), watch: await aes(bytes(found.key), ["encrypt", "decrypt"]), salt: people.salt, id: found.id };
  }
  return null;
}
async function shut(k, what, label) {
  const iv = crypto.getRandomValues(new Uint8Array(12)), text = JSON.stringify(what);
  const d = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encode(label) }, k, encode(text.padEnd(Math.ceil(text.length / 2048) * 2048)));
  return { iv: b64(iv), d: b64(d) };
}
const unshut = async (k, box, label) => JSON.parse(new TextDecoder().decode(
  await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(box.iv), additionalData: encode(label) }, k, bytes(box.d))));
function valid(box) {
  return box && box.v === 1 && box.n === ROUNDS && typeof box.salt === "string" && /^[a-f0-9]{32}$/.test(box.salt) &&
    typeof box.iv === "string" && /^[A-Za-z0-9+/]{16}$/.test(box.iv) &&
    typeof box.d === "string" && box.d.length >= 24 && box.d.length <= 16000000;
}
async function unlock(k, box) {
  if (!valid(box)) throw Error("Invalid file");
  const text = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(box.iv) }, k, bytes(box.d));
  // z: packed before it was locked. Written that way only once every page out there can read it.
  return JSON.parse(box.z ? await new Response(new Blob([text]).stream().pipeThrough(new DecompressionStream("gzip"))).text() : new TextDecoder().decode(text));
}
// GitHub's file address shows a new list up to five minutes late, its interface at once. The interface answers 60 questions an hour for one
// connection, so after a no the file address is used for an hour.
const LIVE = document.querySelector('meta[name="deals-live"]')?.content || "";
let rest = 0;
async function file(name) {
  if (LIVE && Date.now() > rest) {
    try {
      const r = await fetch(LIVE + name + "?ref=deals", { cache: "no-store", redirect: "error", headers: { Accept: "application/vnd.github.raw+json" }, signal: AbortSignal.timeout(8000) });
      if (r.ok || r.status === 404) return r;
    } catch { /* the other way */ }
    rest = Date.now() + 3600000;
  }
  return fetch(FROM + name + "?t=" + Date.now(), { cache: "no-store", redirect: "error" });
}
async function fetchBox() {
  const r = await file("deals.json");
  if (!r.ok) throw Error();
  const box = await r.json();
  if (!valid(box)) throw Error();
  return box;
}
// The profiles' locked boxes. Null if there are none: an older scanner at home, or no connection.
async function fetchPeople() {
  try {
    const r = await file("people.json");
    const p = r.ok ? await r.json() : null;
    return p && p.v === 1 && /^[a-f0-9]{32}$/.test(p.salt) && Array.isArray(p.doors) && p.boxes && typeof p.boxes === "object" ? p : null;
  } catch { return null; }
}
// Optional remembered sign-in. Only non-exportable keys are stored. Other scripts on this origin could use them.
const store = (mode, f) => new Promise((yes, no) => {
  const r = indexedDB.open("deals", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("key");
  r.onerror = r.onblocked = () => no(Error());
  r.onsuccess = () => {
    const db = r.result;
    try {
      const t = db.transaction("key", mode);
      t.onerror = t.onabort = () => { db.close(); no(Error()); };
      const q = f(t.objectStore("key"));
      t.oncomplete = () => { db.close(); yes(q.result); };
    } catch (e) { db.close(); no(e); }
  };
});
const kept = () => store("readonly", s => s.get("key")).catch(() => null);
const forget = () => store("readwrite", s => s.delete("key")).then(() => true, () => false);

let data = { at: 0, deals: [], from: [] }, n = STEP, lines = [];
let want = { k: "drop", d: 20, group: "", shop: "", top: "", sort: "best", ...read("deals.view", {}) };
if (location.hash === "#mine") want.k = "mine";
const before = read("deals.seen", 0);
const money = x => "$" + x.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ago = t => { const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60)); return m < 2 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + (m < 2160 ? " day ago" : " days ago"); };
const note = text => { $("notice").textContent = text; };
const door = why => { $("in").hidden = true; $("door").hidden = false; $("no").textContent = why || ""; };
function clearSession(why) {
  revision++; keys = null; lines = []; data = { at: 0, deals: [], from: [] };
  list = {}; more = {}; asks = {}; home = null; seenOld = handed = ""; sending = again = false; clearTimeout(timer);
  for (const id of ["lines", "list", "foot", "notice", "feedStatus", "count", "when", "people", "me", "kept", "madeText", "howMany"]) $(id).replaceChildren();
  for (const id of ["line", "q", "password", "personName", "personWord"]) $(id).value = "";
  $("profiles").hidden = $("made").hidden = $("tellMe").hidden = $("askGoogle").hidden = true; geminiKey = ""; $("g-key").value = ""; if ($("google").open) $("google").close(); emptyGoogle(); $("profiles").open = false; lesson = {}; showHidden = false;
  $("shop").replaceChildren(new Option("All stores", ""));
  $("sync").textContent = ""; $("mine").textContent = "My list"; $("keep").checked = false;
  door(why);
}
const spot = () => HERE + (me() === "main" ? "" : "." + me());
function persist() {
  const current = keys, text = JSON.stringify(lines), kept = { list, asks, ...more }, where = spot(), id = me();
  saving = saving.then(async was => {
    let box = null;
    if (id === "main") {  // also the way older versions of this page keep it, so going back loses nothing
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const d = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, current.watch, encode(text));
      box = { v: 1, salt: current.salt, n: ROUNDS, iv: b64(iv), d: b64(d) };
      if (!write(WATCH, box)) throw Error();
      localStorage.removeItem("deals.list");
      if (current === keys) { seenOld = box.iv; syncStatus(box); }
    }
    if (!write(where, await shut(current.watch, { ...kept, old: box ? box.iv : "" }, "deals:here:" + id))) throw Error();
    return box || was;
  }).catch(() => { note("Couldn’t save on this device. Keep this page open."); return null; });
}
function syncStatus(box) {
  $("sync").textContent = !data.watchRef ? "No list linked" :
    (box && box.iv === data.watchRef ? "List linked" : "Different copy linked");
}
function change(next) {
  if (watchLocked) return note("A different password protects your earlier list. See password changes in the README.");
  if (next.length > 100 || encode(JSON.stringify(next)).length > 30000) return note("List full. Remove a search before adding another.");
  list = put(list, next, now()); lines = live(list); persist(); draw();
  note(home ? "Saved." : data.watchRef ? "Saved here. Copy again to update phone alerts." : "Saved on this device. Set up alerts in My list.");
  soon(1200);
}

// ---- the way home ----
// What is saved here goes to the scanner at home, locked, over Home Assistant Cloud. The answer is the next people.json: only what
// stands there has arrived. Until then it waits here and is sent again whenever the page is open.
const HOOK = /^https:\/\/[a-z0-9-]+\.ui\.nabu\.casa\/api\/webhook\/[0-9a-f]{32}$/;
const waiting = () => !!home && (newer(list, home.list) || ELSE.some(n => ahead(more[n], home[n])) || Object.keys(asks).length > 0);
// Keeps one thing of the other kinds and sends it home.
function keep(kind, key, what) {
  if (watchLocked) return;
  more = { ...more, [kind]: { ...more[kind], [key]: [Math.max(now(), (more[kind]?.[key]?.[0] || 0) + 1), what] } };
  persist(); soon(1200);
}
const soon = ms => { clearTimeout(timer); if (waiting()) timer = setTimeout(send, ms); told(); };
function told() {
  const box = $("kept");
  box.classList.toggle("wait", waiting());
  box.textContent = !home ? "Saved on this device only, encrypted. The scanner at home doesn’t take lists yet." :
    sending === "sent" ? "Sent home. The answer can take up to 5 minutes, you don’t have to wait." :
    sending ? "Sending to the scanner at home…" :
    waiting() ? "Saved on this device. Waiting for the scanner at home." :
    "Saved at home" + (home.at ? ", " + ago(home.at) : "") + ". The same on every device where you sign in.";
  $("alerts").hidden = !!home || me() !== "main";
}
async function send() {
  if (sending) { again = true; return; }  // changed meanwhile: once more, with the newest
  if (!keys || !waiting() || !HOOK.test(home.hook || "")) return told();
  const current = keys, rev = revision, id = me();
  sending = true; again = false; told();
  let there = false;
  try {
    const box = await shut(current.watch, { list, ...more, ...(id === "main" ? { ask: asks } : {}) }, "deals:up:" + id);
    there = (await fetch(home.hook, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ p: id, ...box }),
      credentials: "omit", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000) })).ok;
  } catch { /* away: it is tried again */ }
  // Home Assistant says yes even when the scanner itself is off. So look whether it has really been taken in.
  // GitHub shows a new file after up to five minutes, whatever is asked, so the looks get rarer.
  if (there) { sending = "sent"; told(); }
  for (const s of there ? [8, 12, 20, 40, 60, 60, 60, 60, 60] : []) {
    await new Promise(r => setTimeout(r, s * 1000));
    if (rev !== revision) return;
    await absorb(await fetchPeople());
    if (rev !== revision) return;
    if (!waiting() || again) break;
  }
  if (rev !== revision) return;
  sending = false; told();
  if (again) soon(500); else soon(there ? 600000 : 60000);  // away: every minute while the page is open
}
// Takes in what the home machine says about this profile. Two devices that were both changed end up with both changes.
async function absorb(people) {
  if (!people || !keys) return;
  const id = me(), rev = revision, box = Object.hasOwn(people.boxes, id) ? people.boxes[id] : null;
  const said = box && await unshut(keys.watch, box, "deals:down:" + id).catch(() => null);
  if (rev !== revision) return;
  if (!said) {
    if (id === "main") return;
    if (!box) localStorage.removeItem(spot());
    clearSession(box ? "This profile has a new password. Please sign in again." : "This profile no longer exists.");
    return void await forget();
  }
  if (home && said.at < home.at) return;  // an older copy from GitHub's cache
  home = { at: said.at, list: clean(said.list, now()), hook: said.hook, people: said.people || {}, name: said.name || "", ...Object.fromEntries(ELSE.map(n => [n, said[n] || {}])) };
  home.alerts = said.alerts || null;
  for (const n of ELSE) more = { ...more, [n]: join(more[n], home[n]) };
  for (const [who, w] of Object.entries(asks)) if (home.people[who]?.at >= w.at) delete asks[who];
  const both = clean(merge(list, home.list), now()), changed = newer(both, list);
  list = both; lines = live(list); learn();
  persist();
  $("me").textContent = home.name;
  drawPeople(); drawAlerts();
  if (changed) draw();
  told();
}

// ---- alerts of this profile ----
const START = { on: 0, ways: { app: 1, push: 1, mail: 0, text: 0 }, list: 1, best: 1, claims: 40, quiet: null, most: 20, mail: "", phone: "" };
const wishes = () => ({ ...START, on: home?.alerts?.start || 0, ...(more.set?.alerts?.[1] || {}) });
const box = id => $("a-" + id);
for (const id of ["from", "to"]) for (let h = 0; h < 24; h++) box(id).add(new Option((h % 12 || 12) + (h < 12 ? " am" : " pm"), h));
const handOf = async sub => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(sub.endpoint))).slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
const number = text => { const d = text.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? "1" + d : ""; };
function drawAlerts() {
  const known = home?.alerts, v = wishes(), typing = $("tellMe").contains(document.activeElement) && /^(email|tel|text)$/.test(document.activeElement.type);
  $("tellMe").hidden = want.k !== "mine" || !known;
  if (!known || typing) return;
  box("on").checked = !!v.on; $("a-all").hidden = !v.on;
  for (const w of ["app", "push", "mail", "text"]) box(w).checked = !!v.ways[w];
  for (const w of ["list", "best"]) box(w).checked = !!v[w];
  box("claims").checked = v.claims > 0; box("quiet").checked = !!v.quiet; $("a-hours").hidden = !v.quiet;
  box("from").value = v.quiet?.[0] ?? 22; box("to").value = v.quiet?.[1] ?? 7; box("most").value = v.most;
  $("w-app").hidden = me() !== "main" || !known.can.includes("app");
  for (const w of ["mail", "text"]) $("w-" + w).hidden = !known.can.includes(w) && !v.ways[w];
  box("mailto").hidden = !v.ways.mail; box("mailto").value = v.mail;
  box("phone").hidden = !v.ways.text; box("phone").value = v.phone.replace(/^1(\d{3})(\d{3})(\d{4})$/, "$1 $2 $3");
  const open = [["mail", "mail"], ["text", "phone"]].filter(([w, f]) => v.ways[w] && v[f] && known.ok[f] !== v[f]);
  $("a-code").hidden = !open.length;
  const browsers = Object.values(more.push || {}).filter(x => x[1]).length;
  $("a-ways").textContent = [v.ways.push ? (browsers ? browsers + (browsers === 1 ? " browser gets" : " browsers get") + " notifications." : "No browser has allowed notifications yet.") : "",
    ...open.map(([w, f]) => (known.asked[f] === v[f] ? "A code is on its way to your " : "You will get a code by ") + (w === "mail" ? "e-mail" : "phone") + ". Type it here."),
    !known.can.includes("mail") && me() === "main" ? "E-mail and texts are switched on in the app’s Configuration at home." : ""].filter(Boolean).join(" ");
  $("tellState").textContent = !v.on ? "off" : v.quiet ? "on, with silent hours" : "on, day and night";
}
const setAlerts = x => { keep("set", "alerts", { ...wishes(), ...x }); drawAlerts(); };
const setWay = (w, on) => setAlerts({ ways: { ...wishes().ways, [w]: on ? 1 : 0 } });
async function allow() {  // this browser
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) { note("This browser can’t get notifications. On an iPhone add the page to the Home Screen first."); return false; }
  if (await Notification.requestPermission() !== "granted") { note("Notifications are blocked for this page. Allow them in the browser’s settings."); return false; }
  const reg = await navigator.serviceWorker.register("sw.js");
  await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription(), ours = home.alerts.vapid;
  if (old && b64u(old.options.applicationServerKey) !== ours) await old.unsubscribe();
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: ours });
  keep("push", await handOf(sub), { e: sub.endpoint, p: b64u(sub.getKey("p256dh")), a: b64u(sub.getKey("auth")) });
  return true;
}
const b64u = b => b ? b64(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") : "";
box("on").onchange = async e => { const on = e.target.checked; setAlerts({ on: on ? 1 : 0 }); if (on && wishes().ways.push) await allow().catch(() => note("This browser could not be added.")); drawAlerts(); };
box("push").onchange = async e => {
  const on = e.target.checked;
  if (!on) {  // only this browser, others of this profile stay
    const sub = await navigator.serviceWorker?.getRegistration().then(r => r?.pushManager.getSubscription()).catch(() => null);
    if (sub) { keep("push", await handOf(sub), 0); await sub.unsubscribe().catch(() => 0); }
    setWay("push", Object.values(more.push || {}).some(x => x[1]));
  } else if (await allow().catch(() => false)) setWay("push", 1); else drawAlerts();
};
for (const w of ["app", "mail", "text"]) box(w).onchange = e => setWay(w, e.target.checked);
for (const w of ["list", "best"]) box(w).onchange = e => setAlerts({ [w]: e.target.checked ? 1 : 0 });
box("claims").onchange = e => setAlerts({ claims: e.target.checked ? 40 : 0 });
const hours = () => setAlerts({ quiet: box("quiet").checked ? [+box("from").value, +box("to").value] : null });
for (const w of ["quiet", "from", "to"]) box(w).onchange = hours;
box("most").onchange = e => setAlerts({ most: +e.target.value });
box("mailto").onchange = e => { const t = e.target.value.trim(); e.target.blur(); if (t && !/^[^\s@<>",;:\\]+@[a-z0-9.-]+\.[a-z]{2,24}$/i.test(t)) return note("That is not an e-mail address."); setAlerts({ mail: t }); };
box("phone").onchange = e => { const t = number(e.target.value), some = e.target.value.trim(); e.target.blur(); if (some && !t) return note("A number in Canada or the US, with its area code."); setAlerts({ phone: t }); };
$("a-codeok").onclick = () => {
  const code = $("a-codein").value.trim(), v = wishes(), known = home.alerts;
  if (!/^\d{6}$/.test(code)) return note("The code has six digits.");
  for (const [w, f] of [["mail", "mail"], ["text", "phone"]]) if (v.ways[w] && v[f] && known.ok[f] !== v[f]) keep("set", f + "code", code);
  $("a-codein").value = ""; note("Sent. It is checked at home, that takes a minute or two.");
};
$("a-test").onclick = () => { keep("set", "test", 1); note("A test is on its way. It takes about a minute."); };
$("tellMe").onsubmit = e => e.preventDefault();

// ---- asking Google, only when somebody presses the button ----
// This device asks Google directly with the person's own key. Google's terms: the answer is for the person who asked, is shown as it came
// with its suggestions, and is not kept, mixed into the list or used for anything else. So nothing here is saved, sent home or counted but the presses.
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/", MODELS = ["gemini-3.1-flash-lite", "gemini-2.5-flash-lite"], PRESSES = 30;
const keySpot = () => "deals.google." + me();
let geminiKey = "", asking = null;
const today = () => new Date().toLocaleDateString("en-CA");
const pressed = () => { const [day, n] = read("deals.asked", ["", 0]); return day === today() ? n : 0; };
async function findKey() {
  const box = read(keySpot(), null), rev = revision;
  const key = box && keys ? (await unshut(keys.watch, box, "deals:google:" + me()).catch(() => null))?.key || "" : "";
  if (rev === revision) { geminiKey = key; drawGoogle(); draw(); }
}
function drawGoogle() {
  $("askGoogle").hidden = want.k !== "mine" || watchLocked;
  $("g-state").textContent = geminiKey ? "on, " + (PRESSES - pressed()) + " left today" : "off";
  $("g-drop").hidden = !geminiKey;
}
$("g-save").onclick = async () => {
  const key = $("g-key").value.trim();
  if (!/^[\x21-\x7e]{20,200}$/.test(key)) return note("That does not look like a key.");
  const box = await shut(keys.watch, { key }, "deals:google:" + me());
  if (!write(keySpot(), box)) return note("This browser could not keep the key.");
  geminiKey = key; $("g-key").value = ""; drawGoogle(); draw(); note("Saved on this device. “Ask Google” now stands in My list and behind the three dots.");
};
$("g-drop").onclick = () => { localStorage.removeItem(keySpot()); geminiKey = ""; drawGoogle(); draw(); note("Removed from this device."); };
function emptyGoogle() { asking?.abort(); asking = null; for (const id of ["g-what", "g-text", "g-from", "g-more"]) $(id).replaceChildren(); }
$("g-close").onclick = () => { $("google").close(); emptyGoogle(); };
$("google").onclose = () => { if (!$("google").open) emptyGoogle(); };  // also after Escape or "back"
async function askGoogle(what) {
  if (!geminiKey) return note("First save a Gemini key under My list, Ask Google.");
  if (pressed() >= PRESSES) return note("That was the last question for today on this device.");
  emptyGoogle(); const mine = asking = new AbortController(), say = text => { if (asking === mine) $("g-text").textContent = text; };
  write("deals.asked", [today(), pressed() + 1]); drawGoogle();
  $("g-what").textContent = what; say("Asking Google…"); $("google").showModal();
  const body = JSON.stringify({ tools: [{ google_search: {} }], contents: [{ role: "user", parts: [{ text:
    "Search for today's price in Canada, in Canadian dollars, of: " + what.slice(0, 200) + "\nName up to six Canadian stores, cheapest first, one per line: store, price, price before if it is on sale, promo code and last day if there are any, and how recent the price is. " +
    "Say so if you find no current price. Never guess a price. Plain text, no introduction." }] }] });
  let r = null;
  try {
    for (const model of MODELS) {  // the newer one searches only with a paid key, the older one also with a free key
      r = await fetch(GEMINI + model + ":generateContent", { method: "POST", body, redirect: "error", cache: "no-store", signal: AbortSignal.any([mine.signal, AbortSignal.timeout(60000)]),
        headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey } });
      if (r.ok || ![403, 404, 429].includes(r.status)) break;
    }
    if (!r.ok) return say(r.status === 429 ? "Google says the limit of this key is reached. Try again later." : [400, 401, 403].includes(r.status) ? "Google does not accept this key for searches." : "Google has no answer right now (" + r.status + ").");
    const answer = (await r.json()).candidates?.[0], from = answer?.groundingMetadata, links = (from?.groundingChunks || []).map(c => c.web).filter(w => /^https:\/\//.test(w?.uri || ""));
    if (asking !== mine) return;
    if (!links.length) return say("Google found no page to back this up, so the answer is not shown.");
    say((answer.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("").trim() || "No answer.");
    $("g-from").replaceChildren(...links.map(w => { const li = el("li"), a = el("a", "", w.title || "Source"); a.href = w.uri; a.target = "_blank"; a.rel = "noopener noreferrer"; li.append(a); return li; }));
    // Google's own search suggestions have to stand there as they came. Scripts in them can't run here, and what could lead elsewhere is taken out.
    if (from.searchEntryPoint?.renderedContent) {
      const frame = el("div"), inside = frame.attachShadow({ mode: "open" }), page = new DOMParser().parseFromString(from.searchEntryPoint.renderedContent, "text/html");
      page.querySelectorAll("script,iframe,object,embed,form,meta,base,link").forEach(x => x.remove());
      page.querySelectorAll("a").forEach(a => { a.target = "_blank"; a.rel = "noopener noreferrer"; });
      inside.append(...page.head.childNodes, ...page.body.childNodes); $("g-more").replaceChildren(frame);
    }
  } catch { say("Google could not be reached."); }
}

// ---- thumbs and hiding. They stay in this profile; "sold out", "wrong price" and "no real sale" also help everybody. ----
const nameOf = d => d.id || d.alias || d.u;
const FLAGS = { gone: "Reported sold out", wrong: "Reported wrong price", fake: "Reported as no real sale" };
const markOf = d => more.marks?.[nameOf(d)]?.[1] || null;
let showHidden = false, lesson = {};
// What the thumbs teach: each one moves its category and its store a little, never to nothing, and only from three on.
function learn() {
  lesson = {};
  const since = now() - 180 * 86400;
  for (const [at, v] of Object.values(more.marks || {})) {
    if (!v || at < since || !(v.v === "up" || (v.v === "down" && ["taste", "price"].includes(v.r)))) continue;
    for (const k of ["g:" + v.g, "s:" + v.s]) { const l = lesson[k] ||= [0, 0]; l[0] += v.v === "up" ? 1 : -1; l[1]++; }
  }
}
function taste(d) {
  const part = k => lesson[k]?.[1] >= 3 ? Math.max(-4, Math.min(4, lesson[k][0])) * 0.1 : 0;
  return (d.group === "Other" ? 1 : 1 + part("g:" + d.group)) * (1 + part("s:" + d.s) / 2);
}
function mark(d, v, r) {
  keep("marks", nameOf(d), v ? { v, ...(r ? { r } : {}), g: d.group, s: d.s } : 0);
  learn(); draw();
  note(!v ? "Undone." : v === "up" ? "Noted: more like this." : v === "hide" ? "Hidden. Find it again under Filters, Show hidden." : "Noted and hidden.");
}
function judge(d, li) {
  const old = li.querySelector(".say"); if (old) return old.remove();
  const bar = el("div", "say"), add = (text, v, r) => { const b = el("button", "", text); b.type = "button"; b.onclick = () => mark(d, v, r); bar.append(b); };
  if (geminiKey && d.k === "drop") { const b = el("button", "", "Ask Google"); b.type = "button"; b.onclick = () => askGoogle(d.t); bar.append(b); }
  if (markOf(d)) add("Undo", "");
  add("👍 More like this", "up"); add("Hide", "hide"); add("Not for me", "down", "taste"); add("Have it", "down", "have"); add("Too expensive", "down", "price");
  add("No real sale", "down", "fake"); add("Sold out", "down", "gone"); add("Wrong price", "down", "wrong");
  li.append(bar);
}

// ---- profiles, for the admin ----
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
function suggest() {  // 20 of 31 letters and digits, by chance: about 99 bits
  const out = [];
  while (out.length < 20) for (const b of crypto.getRandomValues(new Uint8Array(32))) if (b < 248 && out.length < 20) out.push(LETTERS[b % 31]);
  return out.join("").replace(/(.{4})(?=.)/g, "$1-");
}
let handed = "", renewing = "";
function drawPeople() {
  const box = $("profiles");
  box.hidden = want.k !== "mine" || !home || me() !== "main";
  if (!home || me() !== "main") return;
  const all = { ...home.people, ...asks };
  const rows = Object.entries(all).filter(([, p]) => !p.gone).sort((a, b) => a[1].name.localeCompare(b[1].name));
  $("howMany").textContent = rows.length ? "(" + rows.length + ")" : "";
  $("people").replaceChildren(...rows.map(([id, p]) => {
    const li = el("li"), name = el("span", "", p.name), word = el("button", "", "New password"), x = el("button", "", "Delete");
    name.append(el("small", p.why ? "bad" : "", p.why ? "Another profile has this password. Give it a new one." : asks[id] ? "Waiting for the scanner at home" :
      p.seen ? "List last changed " + ago(p.seen) : "Not used yet"));
    word.type = x.type = "button";
    word.setAttribute("aria-label", "New password for " + p.name); x.setAttribute("aria-label", "Delete " + p.name);
    word.onclick = () => { renewing = id; $("personName").value = p.name; $("personWord").value = suggest(); $("makePerson").textContent = "Save password"; $("made").hidden = true; $("personWord").focus(); };
    x.onclick = () => {
      if (!x.classList.contains("sure")) { x.className = "sure"; x.textContent = "Delete for good?"; return; }
      asks = { ...asks, [id]: { at: Math.max(now(), (p.at || 0) + 1), gone: 1 } };
      persist(); drawPeople(); soon(300);
    };
    li.append(name, word, x); return li;
  }));
}
function fresh() { renewing = ""; $("personName").value = ""; $("personWord").value = suggest(); $("makePerson").textContent = "Make profile"; }
$("profiles").ontoggle = () => { if ($("profiles").open && !$("personWord").value) fresh(); };
$("suggest").onclick = () => { $("personWord").value = suggest(); };
$("addPerson").onsubmit = async e => {
  e.preventDefault();
  const name = $("personName").value.trim(), word = $("personWord").value.normalize("NFC").trim(), rev = revision;
  const all = { ...home.people, ...asks }, id = renewing || Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, "0")).join("");
  if (!name) return note("Give the profile a name.");
  if ([...word].length < 16) return note("At least 16 letters. Anyone can download the locked file, so a short password could be guessed.");
  if (Object.entries(all).some(([i, p]) => i !== id && !p.gone && p.name.toLowerCase() === name.toLowerCase())) return note("There is a profile with this name already.");
  if (!renewing && Object.values(all).filter(p => !p.gone).length >= 20) return note("20 profiles are the most.");
  $("makePerson").disabled = true;
  try {
    const mine = await keyFrom(word, keys.salt);
    if (await fetchBox().then(b => unlock(mine.page, b)).then(() => true, () => false)) return note("That is your own password. Choose another one.");
    const door = b64(await doorBytes(word, keys.salt));
    if (rev !== revision) return;
    asks = { ...asks, [id]: { at: Math.max(now(), (all[id]?.at || 0) + 1), name, door } };
    handed = location.origin + location.pathname + "\nPassword: " + word;
    $("madeText").textContent = "For " + name + ": " + location.host + location.pathname + " with the password " + word + ". It is shown only now. It works about 5 minutes from now, once the scanner at home has it.";
    $("made").hidden = false; note("");
    persist(); fresh(); drawPeople(); soon(300);
  } catch { note("That didn’t work. Check the connection and try again."); }
  finally { $("makePerson").disabled = false; }
};
$("copyMade").onclick = async () => {
  try { await navigator.clipboard.writeText(handed); note("Copied. Send it only to that person."); }
  catch { getSelection().selectAllChildren($("madeText")); note("Selected, now copy."); }
};
$("copy").onclick = async () => {
  try {
    const box = await saving;
    if (!box || !keys || watchLocked) return note("Add a search first, or check device storage.");
    await navigator.clipboard.writeText(JSON.stringify(box));
    note("Encrypted copy ready. Update DEAL_WATCH on your scanner.");
  } catch { note("Clipboard unavailable. Allow copying in your browser and try again."); }
};

const preferred = ["Amazon.ca", "Walmart Canada", "Home Depot Canada", "RONA", "Shoppers Drug Mart", "Best Buy Canada"];
const savingOf = d => d.w ? d.w - d.p : 0;
const worth = d => {
  if (!d.p) return d.d || 0;
  if (!d.w) return 0;
  const reference = Math.min(d.w, d.regular ?? d.typical ?? d.w);
  // A claim nobody has checked counts for three quarters: 15 of 19 such claims at Best Buy held up (NOTES.md, 1 Jan 2027).
  const claim = (d.via || d.basis === "listed") && !(d.regular ?? d.typical) ? 0.75 : 1;
  return taste(d) * 100 * Math.max(0, (reference - d.p) / reference) * Math.log2(1 + Math.max(0, reference - d.p)) * (d.least ? 0.5 : claim);
};
// Best deals: first what the recorded prices call good, then claims and fair prices, last what they call no deal.
const tier = d => { if (d.used || d.flag) return 0; const s = score(d); return s == null ? 1 : s >= 65 ? 2 : s >= 50 ? 1 : 0; };
function past(url, text) { const a = el("a", "past", text); a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; }
// Manual second opinions. Nothing goes to a tracker by itself. Only a tap on "Price history" tells it which item.
const trackers = new Map([
  ["Home Depot Canada", "home-depot"], ["RONA", "rona"], ["Princess Auto", "princess-auto"], ["Staples Canada", "staples"],
  ["Sport Chek", "sport-chek"], ["Visions Electronics", "visions"], ["Walmart Canada", "walmart"],
  ["Best Buy Canada", "best-buy"], ["Canada Computers", "canada-computers"], ["Costco Canada", "costco"]
].map(([name, slug]) => [name, ["ShelfAware", "https://shelfaware.ca/retailers/" + slug]]));
trackers.set("Newegg Canada", ["Lowvyn", "https://lowvyn.com/"]);
trackers.set("Shoppers Drug Mart", ["Price Dropper", "https://www.pricedropper.ca/retailer/shoppersdrugmart"]);
trackers.set("London Drugs", ["Price Dropper", "https://www.pricedropper.ca/retailer/london-drugs"]);
const day = t => new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: "America/Toronto", month: "short", day: "numeric",
  ...(Math.abs(Date.now() / 1000 - t) > 300 * 86400 ? { year: "numeric" } : {}) });
// Lowvyn opens at the item itself for these stores, free and without an account.
function exact(d) {
  const m = d.via && /^https:\/\/dealscanner\.ca\/deal\/(bestbuy|newegg)\/([A-Za-z0-9_.-]+)$/.exec(d.alias || d.u);
  const item = m ? { bestbuy: "https://www.bestbuy.ca/en-ca/product/", newegg: "https://www.newegg.ca/p/" }[m[1]] + m[2] :
    /^https:\/\/www\.canadacomputers\.com\/en\/[^?#]*\/\d+\//.test(d.u) ? d.u : "";
  return item && "https://lowvyn.com/check-deal?url=" + encodeURIComponent(item);
}
// What the recorded prices say, in two words. Without them the discount is only the store's claim.
function verdict(d) {
  if (d.k !== "drop" || !d.p) return null;
  const s = score(d);
  return s == null ? ["", d.least ? "Not lowest" : "Not proven"] : s >= 80 ? ["good", "Great deal"] : s >= 65 ? ["good", "Good deal"] :
    s >= 50 ? ["", "Fair price"] : s >= 30 ? ["warn", "Better wait"] : ["warn", "Not a deal"];
}
// The big sale days of the year, for lack of anything better. They say nothing about one item.
const nth = (y, month, weekday, n) => new Date(Date.UTC(y, month, 1 + (weekday - new Date(Date.UTC(y, month, 1)).getUTCDay() + 7) % 7 + 7 * (n - 1), 12)) / 1000;
const SALES = [["the Super Bowl", y => nth(y, 1, 0, 2), ["Electronics"]], ["Father’s Day", y => nth(y, 5, 0, 3), ["Tools & auto", "Outdoors & sports"]],
  ["Black Friday", y => nth(y, 10, 4, 4) + 86400], ["Boxing Day", y => Date.UTC(y, 11, 26, 12) / 1000]];
function bigSale(group, now = Date.now() / 1000) {
  if (["Food & household", "Pets", "Health & beauty"].includes(group)) return null;
  const year = new Date(now * 1000).getUTCFullYear();
  return [year, year + 1].flatMap(y => SALES.filter(s => !s[2] || s[2].includes(group)).map(s => [s[0], s[1](y)]))
    .filter(s => s[1] > now + 3 * 86400).sort((a, b) => a[1] - b[1])[0];
}
// A promo code: tap to copy. Nothing is sent anywhere, and only the store can say whether it still works.
function codeRow(d) {
  const li = el("li"), a = el("a"), off = el("span", "off"), r = el("span"), copy = el("button", "copy"), word = el("span", "", "Copy");
  a.href = /^https:\/\//.test(d.u) ? d.u : "#"; a.target = "_blank"; a.rel = "noopener noreferrer";
  if (d.d) off.append(el("small", "", "code"), d.d + "%"); else off.append(el("small", "", "Code"));
  const about = el("div", "about");
  if (before && d.first > before) about.append(el("b", "", "New"), " · ");
  about.append([d.until ? "Last day " + day(d.until - 43200) : "No end date given", d.fresh ? "new customers only" : "", "posted " + ago(d.at), "via " + d.by].filter(Boolean).join(" · "));
  r.append(el("b", "name", d.s), el("div", "", d.t), about); a.append(off, r);
  copy.type = "button"; copy.append(el("b", "", d.c), word); copy.setAttribute("aria-label", "Copy the code " + d.c + " for " + d.s);
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(d.c); word.textContent = "Copied"; }
    catch { getSelection().selectAllChildren(copy.firstChild); word.textContent = "Selected, now copy"; }
    setTimeout(() => { word.textContent = "Copy"; }, 2500);
  };
  li.append(a, copy);
  return li;
}
function row(d) {
  if (d.k === "code") return codeRow(d);
  const points = score(d);
  const li = el("li"), a = el("a"), off = el("span", "off" + (points >= 80 ? " big" : "")), r = el("span"), about = el("div", "about");
  a.href = /^https:\/\//.test(d.u) ? d.u : "#"; a.target = "_blank"; a.rel = "noopener noreferrer";
  if (d.k === "sale") off.append(el("small", "", d.d ? "up to" : ""), d.d ? d.d + "%" : "Sale");
  else if (points != null) {
    off.append(el("small", "", "Score"), String(points));
    off.title = "Deal score " + points + " of 100";
  } else {
    if (d.via || d.basis) off.append(el("small", "", d.basis === "observed" ? "observed" : "claimed"));
    if (d.d) off.append(d.d + "%");
    else off.append(el("small", "", d.origin?.includes("flyer") || d.origin === "Flyer" ? "Flyer" : "Price"));
  }
  const says = verdict(d);
  if (says) { off.append(el("small", "verdict", says[1])); if (says[0]) off.classList.add(says[0]); }
  r.append(el("span", "name", d.t));
  if (d.p) {
    const p = el("div", "price", money(d.p)); if (d.w) p.append(el("s", "", money(d.w))); r.append(p);
    const poor = points != null && points < 50;
    if (d.regular) {
      const gap = Math.round(100 * (d.regular - d.p)) / 100;
      const label = gap ? money(Math.abs(gap)) + (gap > 0 ? " below" : " above") : "Same as";
      r.append(el("span", "estimate" + (poor ? " warn" : ""), label + " its usual price of " + money(d.regular)));
    } else if (d.typical) {
      const diff = Math.round(100 * (d.typical - d.p)) / 100;
      r.append(el("span", "estimate" + (poor ? " warn" : ""), (diff === 0 ? "Same as" : money(Math.abs(diff)) + (diff > 0 ? " below" : " above")) +
        " its usual sale price of " + money(d.typical)));
    } else if (d.k === "drop" && !d.least) r.append(el("span", "estimate", d.w && (d.via || d.direct) ? "Only the store’s claim so far" : "Too little history to judge"));
  }
  if (d.least) about.append(el("b", "was", "Has been " + money(d.least) + (d.leastAt ? " on " + day(d.leastAt) : "")), " · ");
  else if (d.last) about.append(el("b", "", "Last this low " + day(d.last)), " · ");
  else if (d.low) about.append(el("b", "", "Lowest yet, before that " + money(d.low[1]) + " on " + day(d.low[0])), " · ");
  else if (d.since && d.at - d.since >= 7 * 86400) about.append(el("b", "", "Lowest seen on this feed since " + new Date(d.since * 1000).toLocaleDateString("en-CA")), " · ");
  if (d.again * 1000 > Date.now()) about.append(el("b", "", "Likely again by " + day(d.again)), " · ");
  if (d.flag) about.append(el("b", "was", FLAGS[d.flag]), " · ");
  const slant = want.sort === "best" && d.k === "drop" ? taste(d) : 1;
  if (slant <= 0.8) about.append(el("b", "was", "Lower because of your thumbs"), " · "); else if (slant >= 1.2) about.append(el("b", "", "Higher because of your thumbs"), " · ");
  if (d.used) about.append(el("b", "was", "Not new: open box, display or used"), " · ");
  if (before && d.first > before) about.append(el("b", "", "New"), " · ");
  about.append([d.s, d.origin, d.checked ? "checked " + ago(d.checked) : ago(d.at), d.via ? "via " + d.via : "", d.ad ? "sponsored post" : "", want.sort === "group" ? d.group : ""].filter(Boolean).join(" · "));
  r.append(about); a.append(off, r); li.append(a);
  if (!watchLocked) { const b = el("button", "more", "⋯"); b.type = "button"; b.setAttribute("aria-label", "Hide or rate " + d.t); b.onclick = () => judge(d, li); li.append(b); }
  if (markOf(d) && markOf(d).v !== "up") li.classList.add("hid");
  if (/^https:\/\/ca\.camelcamelcamel\.com\/product\//.test(d.h)) li.append(past(d.h, "Price history"));
  const found = exact(d), tracker = !found && (d.via || d.direct) && trackers.get(d.s);
  if (found) li.append(past(found, "Price history"));
  const name = d.alias || d.u;
  if (d.k === "drop" && (d.direct || product(name) === name)) {
    const details = el("details"); details.dataset.key = d.id || name;
    const saved = lines.find(x => x.item && (x.id ? x.id === d.id || x.q === d.alias : x.q === d.u || x.q === d.alias));
    const label = saved ? "Watching ≤ " + money(+saved.top) : "Watch item";
    details.append(el("summary", "", label + (tracker ? " & history" : d.trail?.length ? " & prices" : "")));
    const form = el("form", "target"), amount = el("input"), button = el("button", "", saved ? "Update" : "Save");
    amount.type = "number"; amount.min = amount.step = "0.01"; amount.max = "9999999.99";
    amount.inputMode = "decimal"; amount.required = true;
    amount.placeholder = "Price";
    amount.value = saved?.top || "";
    amount.setAttribute("aria-label", "Maximum price in dollars for " + d.t);
    form.append(el("span", "", "Watch at or below ($)"), amount, button);
    form.onsubmit = event => {
      event.preventDefault(); details.open = false;
      const watch = { q: d.direct ? d.u : name, id: d.id, item: d.t.slice(0, 120) + " · " + d.s, kind: "drop", top: amount.valueAsNumber.toFixed(2) };
      change([watch, ...lines.filter(x => x !== saved)]);
    };
    details.append(form);

    if (d.direct) details.append(el("p", "hint", "Store code " + d.sku + (d.regular ? " · Median on " + d.days + " earlier non-sale dates in 90 days." : " · Only prices this scanner saw.")));
    for (const [days, low] of Object.entries(d.lows || {}))
      details.append(el("p", "hint", "Earlier low in " + days + " days · " + money(low)));
    if (d.lv) details.append(el("p", "hint", "Usual price: the middle one of " + d.days + " days in the last 90, recorded by Lowvyn." + (d.lvs != null ? " Lowvyn’s own score: " + d.lvs + " of 100." : "")));
    if (points != null) details.append(el("p", "hint", "Score " + points + " of 100: how this price compares with the " + d.days + " earlier days recorded and with its lowest. In a test on old grocery sales, a score of 80 or more was beaten within three months 7 times in 100, one below 30 59 times in 100."));
    const next = bigSale(d.group);
    if (d.least && d.last) details.append(el("p", "hint", "Last this low: " + day(d.last)));
    if (d.again * 1000 > Date.now()) details.append(el("p", "hint", "Likely this low again by " + day(d.again) + ". A guess from its last " + d.times + " sales. On old grocery prices such guesses were right 7 times in 10."));
    else if (next) details.append(el("p", "hint", "Too few sales of this item to guess the next one. The next big sale day is " + next[0] + ", " + day(next[1]) + "."));
    if (d.typical) details.append(el("p", "hint", "The usual sale price is the middle one of its deals on " + d.days + " earlier days in the last 90. Its ordinary price is not known here."));
    for (const [t, p, ordinary] of [...(d.trail || [])].reverse()) {
      const line = el("div");
      line.append(new Date(t * 1000).toISOString().slice(0, 10) + (ordinary === true ? " · regular" : ""), el("b", "", money(p)));
      details.append(line);
    }
    if (tracker) {
      details.append(el("p", "hint", "Look up the same model or paste its store link. History may be limited."),
        past(tracker[1], "Open " + tracker[0]));
    }
    li.append(details);
  }
  return li;
}
const describe = x => typeof x === "string" ? x : [x.item || x.q, x.group, x.shop, x.off ? x.off + "%+" : "", x.top ? "up to $" + x.top : "", x.kind === "sale" ? "store sales" : x.kind === "code" ? "promo codes" : "item prices"].filter(Boolean).join(" · ");
// Start browsing at 20%. An item search starts at any price, unless a percentage was deliberately selected.
const minimum = () => !want.explicit && ($("q").value.trim() || want.shop || want.group || want.top) ? 0 : want.d;
const current = () => ({ q: $("q").value.trim(), kind: want.k, off: minimum(), top: want.k === "drop" ? want.top : "", group: want.group, shop: want.shop });
// A new list must not close what is being read, or lose a price that is being typed.
const opened = () => new Map([...all("#list details[open]")].map(x => [x.dataset.key, x.querySelector("input")?.value]));
function reopen(was) {
  for (const x of all("#list details")) if (was.has(x.dataset.key)) {
    x.open = true;
    const input = x.querySelector("input"); if (input) input.value = was.get(x.dataset.key);
  }
}
// The scanner works every half hour, day and night. Say so when it has gone quiet.
function quiet(now = Date.now()) {
  return data.at && now / 1000 - data.at > 75 * 60 ? "No new list for a while (last one " + ago(data.at) + "). The scanner may be off. " : "";
}
// The line at the top counts itself, from what is in the list right now. The share of false sales only once enough of them can be judged.
function pitch() {
  const items = data.deals.filter(d => d.k === "drop"), stores = new Set(items.map(d => d.s)).size;
  const judged = items.filter(d => d.w && score(d) != null), false_ = judged.filter(d => score(d) < 50).length;
  const first = judged.length >= 50 && false_ ? "1 in " + Math.max(2, Math.round(judged.length / false_)) + " ‘sales’ here isn’t a real deal. We show you which." : "Spots the fake sales. Finds the real ones.";
  return [first, "Watching " + items.length.toLocaleString("en-CA") + " items at " + stores + (stores === 1 ? " store" : " stores") + " from " + data.from.length + " sources, day and night."];
}
function draw() {
  const was = opened();
  $("pitch").replaceChildren(el("b", "", pitch()[0]), " " + pitch()[1]);
  const mine = want.k === "mine", code = want.k === "code", sale = want.k === "sale" || code, query = rule(current());
  const wishes = lines.map(rule).filter(useful);
  const item = mine ? "" : query.exact;
  const onList = data.deals.filter(d => wishes.some(w => fits(w, d)));
  const gone = d => { const m = markOf(d); return m && m.v !== "up"; }, all_ = mine ? onList : data.deals.filter(d => fits(query, d));
  const hidden = all_.filter(gone).length, hit = showHidden ? all_ : all_.filter(d => !gone(d));
  $("hidden").hidden = !hidden && !showHidden; $("hidden").textContent = showHidden ? "Hide them again" : "Show " + hidden + " hidden";
  const by = { best: (a, b) => tier(b) - tier(a) || worth(b) - worth(a), at: (a, b) => b.at - a.at, d: (a, b) => (b.d || 0) - (a.d || 0),
    saving: (a, b) => savingOf(b) - savingOf(a), score: (a, b) => (score(b) ?? -1) - (score(a) ?? -1), p: (a, b) => a.p - b.p, group: (a, b) => a.group.localeCompare(b.group) }[mine ? "best" : want.sort];
  hit.sort((a, b) => (by && by(a, b)) || b.at - a.at);
  all("[data-k]").forEach(b => b.setAttribute("aria-pressed", b.dataset.k === want.k));
  all("[data-d]").forEach(b => b.setAttribute("aria-pressed", +b.dataset.d === minimum()));
  $("mine").textContent = "My list" + (onList.length ? " (" + onList.length + ")" : "");
  $("filters").hidden = mine; $("add").hidden = !mine;
  drawPeople(); drawAlerts(); drawGoogle(); told();
  $("priceFilter").hidden = sale;
  for (const opt of $("sort").options) opt.disabled = opt.hidden = sale && ["p", "saving", "score"].includes(opt.value);
  for (const id of ["group", "shop", "sort", "top"]) $(id).value = want[id];
  $("summary").textContent = [want.group, want.shop, minimum() ? minimum() + "%+" : "", !sale && want.top ? "≤ $" + want.top : "",
    want.sort === "best" ? "" : $("sort").selectedOptions[0]?.text].filter(Boolean).join(" · ");
  $("save").disabled = !useful(query);
  $("lines").replaceChildren(...lines.map((l, i) => {
    const li = el("li"), x = el("button", "", "Remove");
    x.type = "button"; x.setAttribute("aria-label", "Remove " + describe(l));
    x.onclick = () => change(lines.filter((_, j) => j !== i));
    li.append(el("span", "", describe(l)));
    if (geminiKey) { const g = el("button", "", "Ask Google"); g.type = "button"; g.onclick = () => askGoogle(describe(l)); li.append(g); }
    li.append(x); return li;
  }));
  $("count").textContent = mine && !lines.length ? "" : hit.length + (mine ? " on your list now" : (code ? " promo code" : sale ? " store sale" : hit.some(d => d.direct) ? " item price" : " price drop") + (hit.length === 1 ? "" : "s"));
  $("when").textContent = data.at ? "Updated " + ago(data.at) : "";
  const none = el("li", "none", mine ? (lines.length ? "No current matches." : "Add a search here or use Save search on a results page.") : code && !data.deals.some(d => d.k === "code") ? "No codes right now." : "Nothing fits. Try fewer words or clear the filters.");
  if (!mine && !hit.length) {
    const reset = el("button", "", "Clear filters");
    reset.onclick = clearFilters;
    none.append(el("br"), reset);
  }
  const coverage = el("details", "sources");
  coverage.append(el("summary", "", "Where prices came from"));
  for (const name of [...preferred, ...[...trackers.keys()].filter(x => !preferred.includes(x))]) {
    const prices = data.deals.filter(d => d.s === name && d.p);
    const groups = new Map();
    for (const d of prices) {
      const source = d.origin || d.via || "Camel";
      groups.set(source, (groups.get(source) || 0) + 1);
    }
    const item = el("p", "", name + " · " + ([...groups].map(([k, v]) => v + " " + k).join(", ") || "No item prices"));
    if (!prices.length && trackers.has(name)) item.append(" ", past(trackers.get(name)[1], "Check manually"));
    coverage.append(item);
  }
  // The sources themselves, for the admin with a switch.
  const admin = home && me() === "main", table = el("ul");
  table.id = "switches";
  for (const f of data.from) {
    const off = more.off?.[f.n] ? more.off[f.n][1] : f.off, li = el("li"), name = el("span", "", f.n);
    name.append(el("small", "", off ? "Switched off" : f.why || (f.ok ? "last answer " + ago(f.ok) : "not asked yet")));
    li.append(name);
    if (admin && !/ flyer$| feed$|^Direct|^Item/.test(f.n)) {
      const b = el("button", "", off ? "Switch on" : "Switch off");
      b.type = "button"; b.onclick = () => { const open = coverage.open; keep("off", f.n, off ? 0 : 1); draw(); $("foot").querySelector("details").open = open; };
      li.append(b);
    }
    table.append(li);
  }
  coverage.append(el("p", "hint", "Sources"), table);
  const issues = data.from.filter(f => f.why);
  $("feedStatus").textContent = quiet() + (issues.length ? "Some prices may be stale. See source status below." : "");
  $("foot").replaceChildren(el("p", "", "Prices include only items checked here. A claimed discount is the store’s own word. An observed one uses earlier non-sale prices seen here. DealScanner.ca listings are delayed. Confirm price and stock at the store."), coverage,
    ...issues.map(f => el("p", "", f.n + ": " + f.why + (f.ok ? ", last answer " + ago(f.ok) : ""))));
  if (item.startsWith("https://www.amazon.ca/dp/")) {
    const li = el("li", "none", "From the link you pasted:"), a = past("https://ca.camelcamelcamel.com/product/" + item.split("/").pop(), "See this item's price history");
    a.className = "check"; li.append(el("br"), a, el("p", "hint", "Save search to watch this item in the feeds."));
    $("list").replaceChildren(li, ...hit.slice(0, n).map(row)); reopen(was); $("more").hidden = hit.length <= n; $("count").textContent = "";
    return;
  }
  $("list").replaceChildren(...(hit.length ? hit.slice(0, n).map(row) : [none])); reopen(was);
  $("more").hidden = hit.length <= n;
}
const set = x => {
  want = { ...want, ...x }; n = STEP;
  write("deals.view", { k: want.k, d: want.d, top: want.top, sort: want.sort, explicit: want.explicit });
  note(""); draw();
};
const posts = k => k === "sale" || k === "code";
function clearFilters() { $("q").value = ""; set({ d: 0, explicit: false, group: "", shop: "", top: "", sort: posts(want.k) ? "at" : "best" }); }
for (const group of categories) $("group").add(new Option(group, group));
all("[data-k]").forEach(b => b.onclick = () => {
  if (location.hash) history.replaceState(null, "", location.pathname);
  const k = b.dataset.k;
  if (k === want.k) return;
  set({ k, ...(k === "mine" ? {} : { d: posts(k) ? 0 : 20, explicit: false, sort: posts(k) ? "at" : "best", shop: "" }) });
});
all("[data-d]").forEach(b => b.onclick = () => set({ d: +b.dataset.d, explicit: true }));
for (const id of ["group", "shop", "top", "sort"]) $(id).onchange = e => set({ [id]: e.target.value });
$("reset").onclick = clearFilters;
$("hidden").onclick = () => { showHidden = !showHidden; draw(); };
$("q").oninput = () => { n = STEP; note(""); draw(); };
$("more").onclick = () => { n += STEP; draw(); };
function add(x) {
  const text = typeof x === "string" ? x : x.q;
  if (/https?:\/\//i.test(text) && !product(text)) return note("Use a supported Canadian item link or type its model number.");
  if (typeof x === "string") x = product(x) || x;
  else if (product(x.q)) x = { q: product(x.q), kind: "drop", top: x.top, off: x.off };
  if (!useful(rule(x))) { $("count").textContent = "That would fit everything. Add a word, or a discount of 30% or more."; return; }
  if (lines.some(y => describe(x) === describe(y) && y.id === x.id)) return note("Already on My list.");
  change([x, ...lines]);
}
$("save").onclick = () => add(current());
$("add").onsubmit = e => {
  e.preventDefault();
  const l = $("line").value.trim();
  if (l) { add(l); $("line").value = ""; }
};
function update(d) {
  data = { at: d.at, from: d.from || [], deals: [...d.deals, ...(d.codes || []).filter(x => !x.until || x.until * 1000 > Date.now())].map(index), watchRef: d.watchRef };
  syncStatus(read(WATCH, null));
  const shops = new Set(data.deals.map(x => x.s));
  // Let a person set up a watch before the first result arrives from that store.
  for (const name of trackers.keys()) shops.add(name);
  for (const name of preferred) shops.delete(name);
  if (want.shop && !preferred.includes(want.shop)) shops.add(want.shop);
  $("shop").replaceChildren(new Option("All stores", ""), ...[...preferred, ...[...shops].sort()].map(x => new Option(x, x)));
  write("deals.seen", data.at);
  draw();
}
async function enter(k, d, rev, people) {
  const main = (k.id || "main") === "main", at = HERE + (main ? "" : "." + k.id);
  const box = main ? read(WATCH, null) : null, mine = read(at, null);
  const earlier = box ? await unlock(k.watch, box).catch(() => null) : main ? read("deals.list", []) : [];
  const kept = mine && await unshut(k.watch, mine, "deals:here:" + (k.id || "main")).catch(() => null);
  if (rev !== revision) return;
  keys = k;
  watchLocked = !Array.isArray(earlier);
  // After a new main password the list on this device stays locked, but the home machine has it too: go on with that one.
  const mineAtHome = watchLocked && people && await unshut(k.watch, people.boxes.main || {}, "deals:down:main").then(() => true, () => false);
  if (rev !== revision) return;
  if (mineAtHome) { write(WATCH + ".before", box); localStorage.removeItem(WATCH); watchLocked = false; }
  list = kept ? kept.list : {}; asks = kept?.asks || {}; more = Object.fromEntries(ELSE.map(n => [n, kept?.[n] || {}])); home = null; seenOld = kept?.old || "";
  // The list of an older version of this page: the first time all of it, later what was changed there.
  const moved = main && !watchLocked && (!kept || (box && box.iv !== seenOld));
  if (moved && !mineAtHome) list = kept ? put(list, earlier, now()) : old(earlier);
  lines = live(list); learn(); findKey();
  saving = Promise.resolve(watchLocked ? null : box);
  if (watchLocked) note("An older list is still locked. See password changes in the README.");
  else if (moved && (kept || lines.length)) persist();
  update(d);
  $("door").hidden = true; $("in").hidden = false; $("password").value = "";
  if (!watchLocked) await absorb(people);
  if (rev === revision) soon(0);
}
$("door").onsubmit = async e => {
  e.preventDefault();
  const rev = ++revision;
  $("open").disabled = true; $("no").textContent = "";
  try {
    const word = $("password").value, [box, people] = await Promise.all([fetchBox(), fetchPeople()]);
    let k = await keyFrom(word, box.salt), d = await unlock(k.page, box).catch(() => null);
    if (!d && people?.doors.length) {
      const own = await openDoor(word, people);
      if (own) { k = own; d = await unlock(k.page, box).catch(() => null); }
    }
    if (rev !== revision) return;
    if (!d) { $("no").textContent = "That password doesn't open it."; return; }
    if ($("keep").checked) await store("readwrite", s => s.put(k, "key")).catch(() => note("This browser couldn’t remember your sign-in."));
    else await forget();
    await enter(k, d, rev, people);
  } catch { $("no").textContent = "The list can't be reached. Check the connection and try again."; }
  finally { $("open").disabled = false; $("password").value = ""; }
};
$("lock").onclick = async () => {
  clearSession();
  write(DEVICE, Date.now());
  if (!await forget()) door("Couldn’t clear a remembered sign-in. Clear site data before leaving this device.");
};
window.addEventListener("storage", e => { if (e.key === DEVICE || e.key === null) clearSession(); });
async function look() {
  if (!keys || reading || document.hidden) return;
  const rev = revision, current = keys;
  reading = true;
  try {
    const box = await fetchBox();
    const d = await unlock(current.page, box).catch(() => null);
    if (rev !== revision) return;
    if (!d) { clearSession("The password was changed or the file is damaged. Please sign in again."); await forget(); }
    else {
      if (d.at >= data.at) update(d);
      if (!sending && !watchLocked) { await absorb(await fetchPeople()); if (rev === revision) soon(0); }
    }
  } catch { $("feedStatus").textContent = "Couldn’t refresh. Showing the last downloaded list."; }
  finally { reading = false; }
}
(async () => {
  const rev = revision, people = fetchPeople();
  let box;
  try { box = await fetchBox(); } catch { return door("The list can't be reached right now."); }
  const k = await kept();
  if (rev !== revision) return;
  if (!k) return door();
  const d = await unlock(k.page, box).catch(() => null);
  if (rev !== revision) return;
  if (d) return enter(k, d, rev, await people);
  await forget(); door("The password was changed or the file is damaged. Please sign in again.");
})();
setInterval(look, 600000);
document.addEventListener("visibilitychange", look);
window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
