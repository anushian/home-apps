"use strict";
// Shared matcher, text-only rendering. Passwords are used only by Web Crypto on this device.
const $ = id => document.getElementById(id), all = s => document.querySelectorAll(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const read = (k, or) => { try { return JSON.parse(localStorage.getItem(k)) ?? or; } catch { return or; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const { categories, index, rule, useful, fits, product, score, terms, place, title, core, words, whole, loose, offered, unit } = DealSearch;
const { key: same, merge, newer, live, wanted, put, old, clean, join, ahead } = DealSync;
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
const ELSE = ["off", "set", "push", "marks", "saved"];  // what else travels with the list: switched-off sources, alerts, browsers, thumbs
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

let data = { at: 0, deals: [], from: [] }, page = 0, lines = [];
let want = { k: "drop", d: 20, group: "", shop: "", top: "", from: "", only: "", sort: "best", per: 20, l: "track", ...read("deals.view", {}) };
if (location.hash === "#mine") want.k = "mine";
// Shared from a store's app or from the browser (Android, once the page is installed): it waits in the field on My list until Track it is pressed.
const shared = ["title", "text", "url"].map(k => new URLSearchParams(location.search).get(k) || "").filter((x, i, a) => x && !a.slice(0, i).some(y => y.includes(x))).join(" ").slice(0, 1000);
if (shared) { want.k = "mine"; history.replaceState(null, "", location.pathname); }
const before = read("deals.seen", 0);
const money = x => "$" + x.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ago = t => { const m = Math.max(0, Math.round((Date.now() / 1000 - t) / 60)); return m < 2 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + (m < 2160 ? " day ago" : " days ago"); };
const note = text => { $("notice").textContent = text; };
const door = why => { $("in").hidden = true; $("door").hidden = false; $("no").textContent = why || ""; };
function clearSession(why) {
  revision++; keys = null; lines = []; data = { at: 0, deals: [], from: [] };
  list = {}; more = {}; asks = {}; home = null; seenOld = handed = ""; sending = again = false; clearTimeout(timer);
  for (const id of ["lines", "list", "foot", "notice", "feedStatus", "count", "when", "people", "me", "kept", "madeText", "howMany"]) $(id).replaceChildren();
  for (const id of ["line", "cap", "called", "q", "password", "personName", "personWord"]) $(id).value = "";
  $("profiles").hidden = $("made").hidden = $("tellMe").hidden = $("askGoogle").hidden = true; useKey(""); $("g-key").value = ""; if ($("google").open) $("google").close(); emptyGoogle(); $("profiles").open = false; lesson = {}; showHidden = false;
  $("shop").replaceChildren(new Option("All stores", "")); picks.clear(); ended_ = null; if ($("compare").open) $("compare").close(); $("c-table").replaceChildren(); $("c-found").replaceChildren(); drawPicked();
  $("sync").textContent = ""; $("mineText").textContent = "My list"; $("keep").checked = false;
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
  note(home ? "Saved." : data.watchRef ? "Saved here. Copy again to update phone alerts." : "Saved on this device. Set up alerts in Settings.");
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
  box.textContent = !lines.length && !waiting() ? "" : !home ? "Saved on this device only." : sending === "sent" ? "Saved. The scanner starts looking within minutes." : sending ? "Saving…" :
    waiting() ? "Saved on this device. It goes to the scanner once that can be reached." : "✓ Saved" ;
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
  home.google = typeof said.google === "string" ? said.google : "";
  const other = useKey(ownKey);
  for (const n of ELSE) more = { ...more, [n]: join(more[n], home[n]) };
  for (const [who, w] of Object.entries(asks)) if (home.people[who]?.at >= w.at) delete asks[who];
  const both = clean(merge(list, home.list), now()), changed = newer(both, list);
  list = both; lines = live(list); learn();
  persist();
  $("me").textContent = home.name;
  drawPeople(); drawAlerts();
  if (changed || other) draw();
  told();
}

// ---- alerts of this profile ----
const START = { on: 0, ways: { app: 1, push: 1, mail: 0, text: 0 }, list: 1, best: 1, claims: 40, quiet: null, most: 20, mail: "", phone: "" };
const wishes = () => {
  const v = { ...START, on: home?.alerts?.start || 0, ...(more.set?.alerts?.[1] || {}) };
  return me() === "main" ? v : { ...v, ways: { ...v.ways, app: 0 } };  // Home Assistant belongs to the main profile alone
};
const box = id => $("a-" + id);
for (const id of ["from", "to"]) for (let h = 0; h < 24; h++) box(id).add(new Option((h % 12 || 12) + (h < 12 ? " am" : " pm"), h));
const handOf = async sub => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(sub.endpoint))).slice(0, 8), b => b.toString(16).padStart(2, "0")).join("");
const number = text => { const d = text.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""); return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? "1" + d : ""; };
function drawAlerts() {
  const known = home?.alerts, v = wishes(), typing = $("tellMe").contains(document.activeElement) && /^(email|tel|text)$/.test(document.activeElement.type);
  $("tellMe").hidden = want.k !== "set" || !known;
  $("nudge").hidden = !known || !!v.on || !lines.length || want.k !== "mine";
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
  // What has become of a code: on its way, right, or not. Home's answer comes back with the next copy of the list.
  const said = [], name = w => w === "mail" ? "e-mail" : "phone";
  let bad = false;
  for (const [w, f] of [["mail", "mail"], ["text", "phone"]]) if (v.ways[w] && v[f]) {
    const typed = more.set?.[f + "code"]?.[0] || 0, no = known.no?.[f];
    if (known.ok[f] === v[f]) said.push("✓ Your " + name(w) + " is confirmed. Alerts go to " + (w === "mail" ? v.mail : box("phone").value) + ".");
    else if (no && no[0] === typed) { bad = true; said.push("That code was not right. " + (no[1] ? no[1] + (no[1] === 1 ? " try" : " tries") + " left." : "No tries left, a new code comes tomorrow.")); }
    else if (typed > (home.set?.[f + "code"]?.[0] || 0)) said.push("Checking your code. The answer can take up to 5 minutes, you can close the page.");
  }
  $("a-said").textContent = said.join(" "); $("a-said").classList.toggle("bad", bad);
  const browsers = Object.values(more.push || {}).filter(x => x[1]).length;
  $("a-ways").textContent = [v.ways.push ? (browsers ? browsers + (browsers === 1 ? " device gets" : " devices get") + " notifications." : "No device has allowed notifications yet.") : "",
    ...open.map(([w, f]) => (known.asked[f] === v[f] ? "A code is on its way to your " : "You will get a code by ") + (w === "mail" ? "e-mail" : "phone") + ". Type it here."),
    !known.can.includes("mail") && me() === "main" ? "To get e-mail or texts, fill them in once in the app’s Configuration at home." : ""].filter(Boolean).join(" ");
  $("tellState").textContent = !v.on ? "off" : v.quiet ? "on, quiet at night" : "on";
}
const setAlerts = x => { note(""); keep("set", "alerts", { ...wishes(), ...x }); drawAlerts(); };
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
  note(""); $("a-codein").value = ""; $("a-codein").blur(); drawAlerts();
};
$("wake").onclick = async () => { setAlerts({ on: 1 }); if (await allow().catch(() => false)) setWay("push", 1); drawAlerts(); note($("a-ways").textContent.includes("No device") && me() !== "main" ? "Alerts are on, but this device doesn’t allow notifications. Add your e-mail under Settings, Alerts." : "Alerts are on. Settings has more choices."); };
$("a-test").onclick = () => { keep("set", "test", 1); note("A test is on its way. It takes about a minute."); };
$("tellMe").onsubmit = e => e.preventDefault();

// ---- asking Google, only when somebody presses the button ----
// This device asks Google directly with the person's own key. Google's terms: the answer is for the person who asked, is shown as it came
// with its suggestions, and is not kept, mixed into the list or used for anything else. So nothing here is saved, sent home or counted but the presses.
const GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/", MODELS = ["gemini-3.1-flash-lite", "gemini-2.5-flash-lite"], PRESSES = 30;
const keySpot = () => "deals.google." + me();
// The key typed on this device comes first, then the one from the scanner at home, which is only held while the page is open.
let ownKey = "", geminiKey = "", asking = null;
const useKey = own => { const before = geminiKey; ownKey = own; geminiKey = own || home?.google || ""; return geminiKey !== before; };
const today = () => new Date().toLocaleDateString("en-CA");
// How many questions are left. What a day leaves over is added to the next ones, until the month ends.
const presses = () => {
  const now = today(), had = read("deals.asked", {}), same = had.month === now.slice(0, 7), day = +now.slice(8), from = same ? had.from : had.month ? 1 : day, n = same ? had.n : 0;
  return { month: now.slice(0, 7), from, n, left: Math.max(0, PRESSES * (day - from + 1) - n) };
};
async function findKey() {
  const box = read(keySpot(), null), rev = revision;
  const key = box && keys ? (await unshut(keys.watch, box, "deals:google:" + me()).catch(() => null))?.key || "" : "";
  if (rev === revision) { useKey(key); drawGoogle(); draw(); }
}
function drawGoogle() {
  $("askGoogle").hidden = want.k !== "set" || watchLocked;
  $("g-state").textContent = geminiKey ? "on, " + presses().left + " left today" : "off";
  $("g-where").textContent = ownKey ? "This device uses the key typed here." : geminiKey ? "The key comes from the app’s Configuration at home." : "No key yet.";
  $("g-drop").hidden = !ownKey;
}
$("g-save").onclick = async () => {
  const key = $("g-key").value.trim();
  if (!/^[\x21-\x7e]{20,200}$/.test(key)) return note("That does not look like a key.");
  const box = await shut(keys.watch, { key }, "deals:google:" + me());
  if (!write(keySpot(), box)) return note("This browser could not keep the key.");
  useKey(key); $("g-key").value = ""; drawGoogle(); draw(); note("Saved on this device. “Ask Google” now stands beside your searches and behind the three dots.");
};
$("g-drop").onclick = () => { localStorage.removeItem(keySpot()); useKey(""); drawGoogle(); draw(); note("Removed from this device." + (geminiKey ? " The one from home is used." : "")); };
function emptyGoogle() { asking?.abort(); asking = null; for (const id of ["g-what", "g-text", "g-from", "g-more"]) $(id).replaceChildren(); }
$("g-close").onclick = () => { $("google").close(); emptyGoogle(); };
$("google").onclose = () => { if (!$("google").open) emptyGoogle(); };  // also after Escape or "back"
async function askGoogle(what) {
  if (!geminiKey) return note("First a Gemini key is needed, see Settings, Ask Google.");
  const count = presses();
  if (!count.left) return note("That was the last question for today on this device.");
  emptyGoogle(); const mine = asking = new AbortController(), say = text => { if (asking === mine) $("g-text").textContent = text; };
  write("deals.asked", { month: count.month, from: count.from, n: count.n + 1 }); drawGoogle();
  $("g-what").textContent = what; say("Asking Google…"); $("google").showModal();
  const body = JSON.stringify({ tools: [{ google_search: {} }], contents: [{ role: "user", parts: [{ text:
    "Search for today's price in Canada, in Canadian dollars, of: " + what.slice(0, 200) + "\nName up to six offers in Canada, cheapest first with shipping to Ontario counted, one per line: store, whether the store itself or a marketplace seller sells it and that seller's name, price, shipping cost, price before if it is on sale, promo code and last day if there are any, and how recent the price is. " +
    "Look at the marketplaces of Best Buy Canada, Walmart Canada and Amazon.ca too. Say 'not stated' where the page does not say who sells it or what shipping costs. " +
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
  const old = li.querySelector(".say:not(.ways)"); if (old) return old.remove();
  const bar = el("div", "say"), add = (text, v, r) => { const b = el("button", "", text); b.type = "button"; b.onclick = () => mark(d, v, r); bar.append(b); };
  if (geminiKey && d.k === "drop") { const b = el("button", "", "Ask Google"); b.type = "button"; b.onclick = () => askGoogle(d.t); bar.append(b); }
  if (markOf(d)) add("Undo", "");
  add("👍 More like this", "up"); add("Hide", "hide"); add("Not for me", "down", "taste"); add("Have it", "down", "have"); add("Too expensive", "down", "price");
  add("No real sale", "down", "fake"); add("Sold out", "down", "gone"); add("Wrong price", "down", "wrong");
  li.append(bar);
}

// ---- passing a deal on ----
// What another person gets to read: the thing, its price, the store and the store's plain link. Nothing of the list, the profile or this page.
function told_(d) {
  if (d.k === "code") return "Promo code " + d.c + " at " + d.s + (d.d ? ", " + d.d + "% off" : "") + (d.until ? ", until " + day(d.until - 43200) : "") + ". Not tried.";
  if (!d.p) return d.t + " · " + d.s;
  const t = terms(d);
  return d.t + ": " + money(d.p) + " at " + d.s + (d.used ? ", not new" : "") + (d.regular > d.p ? ", usually " + money(d.regular) : "") + "." + (d.ship >= 0 ? " " + t.ship[0].toUpperCase() + t.ship.slice(1) + "." : "") +
    (d.seller && d.seller !== 1 ? " " + t.seller + "." : "") + " Seen " + day(d.checked || d.at) + ".";
}
async function pass(d, li) {
  const text = told_(d), url = /^https:\/\//.test(d.u) ? d.u : "", title = (d.k === "code" ? d.s + " code" : d.t).slice(0, 120);
  if (navigator.share) {
    try { return void await navigator.share({ title, text, ...(url ? { url } : {}) }); }  // the phone's own menu: WhatsApp, texts, mail and whatever else is there
    catch (e) { if (e.name === "AbortError") return; }  // closed again without choosing
  }
  const old = li.querySelector(".ways"); if (old) return old.remove();
  const bar = el("div", "say ways"), all_ = encodeURIComponent(text + (url ? "\n" + url : ""));
  for (const [name, to] of [["E-mail", "mailto:?subject=" + encodeURIComponent(title) + "&body=" + all_], ["Text", "sms:?&body=" + all_], ["WhatsApp", "https://wa.me/?text=" + all_]]) {
    const a = el("a", "", name); a.href = to; a.rel = "noopener noreferrer"; if (to.startsWith("https")) a.target = "_blank"; bar.append(a);
  }
  const copy = press("Copy", async () => { try { await navigator.clipboard.writeText(text + (url ? "\n" + url : "")); copy.textContent = "Copied"; } catch { note("This browser doesn’t allow copying."); } });
  bar.append(copy); li.append(bar);
}
function sharer(d, li) {
  const b = press("", () => pass(d, li), "share");
  b.setAttribute("aria-label", "Share " + (d.k === "code" ? "the code for " + d.s : d.t)); b.append(icon("M21 5a3 3 0 1 1-6 0a3 3 0 1 1 6 0M9 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0M21 19a3 3 0 1 1-6 0a3 3 0 1 1 6 0M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"));
  return b;
}
function icon(path, cls) {
  const at = "http://www.w3.org/2000/svg", s = document.createElementNS(at, "svg"), p = document.createElementNS(at, "path");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); if (cls) s.setAttribute("class", cls);
  p.setAttribute("d", path); s.append(p);
  return s;
}
// One small picture for each category, so that cards and buttons can be told apart without reading.
const ICONS = { "Electronics": "M3 5h18v11H3zM9 20h6M12 16v4", "Tools & auto": "M14.5 6.5a4 4 0 0 1 5-4l-2.5 2.5 1.5 2 2.5-1a4 4 0 0 1-5.5 4.5L6 20a2 2 0 0 1-3-3l9.5-9.5",
  "Home & kitchen": "M4 10h13v6a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4zM17 12h2a2 2 0 0 1 0 5h-2M8 7c0-2 2-2 2-4M13 7c0-2 2-2 2-4", "Outdoors & sports": "M2 20L10 5l4 7 2-3 6 11zM10 5v0",
  "Clothing & shoes": "M8 3L2 7l2.5 4L7 9.5V21h10V9.5l2.5 1.5L22 7l-6-4a4 4 0 0 1-8 0z", "Toys & games": "M3 9h18v11H3zM6 9V5h4v4M14 9V5h4v4", "Pets": "M12 12c-3 0-5.5 3-5.5 5.5S9 20.5 12 19.5s5.5 0 5.5-2S15 12 12 12zM6.5 11a1.5 2 0 1 1-.1 0M17.5 11a1.5 2 0 1 1 .1 0M9.5 7a1.5 2 0 1 1-.1 0M14.5 7a1.5 2 0 1 1 .1 0",
  "Food & household": "M12 8c-5-3-9 0-8 6 1 5 4 7 8 6 4 1 7-1 8-6 1-6-3-9-8-6zM12 8c0-3 1-4 3-5", "Health & beauty": "M8 9h8v12H8zM10 9V6h4v3M10 3h4v3h-4zM8 14h8", "Books & stationery": "M4 4h7a2 2 0 0 1 2 2v14a2 2 0 0 0-2-2H4zM20 4h-5a2 2 0 0 0-2 2v14a2 2 0 0 1 2-2h5z", "Other": "M3 11V4a1 1 0 0 1 1-1h7l10 10-8 8zM8.5 7.5a1 1 0 1 1-2 0a1 1 0 1 1 2 0" };
const FOOD = "Food & household", SHORT = { "Food & household": "Groceries" };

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
  box.hidden = want.k !== "set" || !home || me() !== "main";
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
    word.onclick = () => { renewing = id; $("personName").value = p.name; $("personWord").value = suggest(); $("makePerson").textContent = "Make new and send"; $("made").hidden = true; $("makePerson").focus(); };
    x.onclick = () => {
      if (!x.classList.contains("sure")) { x.className = "sure"; x.textContent = "Delete for good?"; return; }
      asks = { ...asks, [id]: { at: Math.max(now(), (p.at || 0) + 1), gone: 1 } };
      persist(); drawPeople(); soon(300);
    };
    li.append(name, word, x); return li;
  }));
}
function fresh() { renewing = ""; $("personName").value = ""; $("personWord").value = suggest(); $("makePerson").textContent = "Make and send"; $("ownWord").open = false; }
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
    handed = { title: "Anu’s Hot Deals", text: "Hi " + name + ", here is your own deal list. Tap the link to open it. It works in about 5 minutes and is only for you, so please don’t pass it on.", url: location.origin + location.pathname + "#in=" + encodeURIComponent(word) };
    $("madeText").textContent = name + " can open it with the link, or with the password " + word + ". Both are shown only now, and work in about 5 minutes.";
    $("made").hidden = false; note("");
    persist(); fresh(); drawPeople(); soon(300);
    invite();
  } catch { note("That didn’t work. Check the connection and try again."); }
  finally { $("makePerson").disabled = false; }
};
async function invite() {
  if (!handed) return;
  if (navigator.share) try { return void await navigator.share(handed); } catch (e) { if (e.name === "AbortError") return; }
  if ($("copyMade") !== document.activeElement) return;  // right after making one the browser may want another press
  try { await navigator.clipboard.writeText(handed.text + "\n" + handed.url); note("Copied. Send it only to that person."); }
  catch { getSelection().selectAllChildren($("madeText")); note("Selected, now copy."); }
}
$("copyMade").onclick = invite;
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
// The coloured end of a card: how much, compared with what, and a picture of the category.
function stub(cls, over, n, under, group) {
  const s = el("div", "stub" + (cls ? " " + cls : ""));
  s.append(el("i")); if (over) s.append(el("span", "", over)); if (n) s.append(el("b", "", n)); if (under) s.append(el("span", "", under));
  s.append(icon(ICONS[group] || ICONS.Other, "ico"));
  return s;
}
const corner = (...x) => { const c = el("div", "corner"); c.append(...x.filter(Boolean)); return c; };
const open_ = u => { const a = el("a", "go"); if (/^https:\/\//.test(u || "")) { a.href = u; a.target = "_blank"; a.rel = "noopener noreferrer"; } return a; };
// A promo code: tap to copy. Nothing is sent anywhere, and only the store can say whether it still works.
function codeRow(d) {
  const li = el("li"), a = open_(d.u), r = el("div", "body"), copy = el("button", "copy"), word = el("span", "", "Copy"), about = el("div", "about");
  if (before && d.first > before) about.append(el("b", "", "New"), ". ");
  about.append([d.until ? "Last day " + day(d.until - 43200) : "No end date given", d.fresh ? "new customers only" : "", "posted " + ago(d.at), "via " + d.by].filter(Boolean).join(", "));
  r.append(el("span", "off", "Promo code"), el("b", "name", d.s), el("div", "", d.t), about); a.append(stub("", "", d.d ? d.d + "%" : "", d.d ? "with a code" : "Code", d.group), r);
  copy.type = "button"; copy.append(el("b", "", d.c), word); copy.setAttribute("aria-label", "Copy the code " + d.c + " for " + d.s);
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText(d.c); word.textContent = "Copied"; }
    catch { getSelection().selectAllChildren(copy.firstChild); word.textContent = "Selected, now copy"; }
    setTimeout(() => { word.textContent = "Copy"; }, 2500);
  };
  li.append(a, corner(sharer(d, li)), copy);
  return li;
}
// What the recorded prices say, in words anybody knows: [look, words, the big number, what it is measured by, a word above it]. Without them the discount is only the store's word.
function verdict(d) {
  if (d.k === "sale") return ["", "Store sale", d.d ? d.d + "%" : "", d.d ? "off" : "Sale", d.d ? "up to" : ""];
  if (d.basis === "new") return ["", "Used price at Amazon", d.d + "%", "below a new one"];
  const s = score(d), usual = d.regular ?? d.typical, below = usual ? Math.round(100 * (usual - d.p) / usual) : 0;
  const how = below > 0 ? [below + "%", "below usual"] : below < 0 ? [-below + "%", "above usual"] : ["", "usual price"];
  if (s == null) return d.d ? ["claim", "Not proven yet", d.d + "%", "off, says the store"] : ["claim", usual ? "Usual price" : "No price history yet", "", ""];
  return s >= 80 ? ["good big", "Great deal", ...how] : s >= 65 ? ["good", "Good deal", ...how] : s >= 50 ? ["fair", "Fair price", ...how] : s >= 30 ? ["warn", "Better wait", ...how] : ["warn", "Not a deal", ...how];
}
// Shipping on the card only when something is known about it. The details say the rest.
function shipping(d) {
  const t = terms(d), own = d.seller === 1;
  if (d.ship === 0) return ["Free shipping"];
  if (d.ship > 0) return [t.ship[0].toUpperCase() + t.ship.slice(1), !d.over];
  if (d.over && !(d.seller && !own)) return [(d.p >= d.over ? "Free shipping" : "Shipping extra under $" + d.over) + (own ? "" : " if " + d.s + " sells it")];
  return null;
}
// The line on My list that stands for this item, if there is one.
const savedFor = d => lines.find(x => x.item && (x.kind === "used" ? d.used : d.basis !== "new") && (x.id ? x.id === d.id || x.q === d.alias : x.q === d.u || x.q === d.alias || (!!d.place && place(x.q) === d.place))) ||
  (!d.used && d.same && lines.find(x => x.item && x.kind !== "used" && d.same.includes(place(x.q))));  // the line that led here
let bestUnit = null;  // the lowest price per unit of what is shown, when at least two can be compared
function row(d) {
  if (d.k === "code") return codeRow(d);
  const li = el("li"), a = open_(d.u), body = el("div", "body"), [look, says, n, under, over] = verdict(d), name = d.alias || d.u, per = unit(d);
  const line = (text, cls) => body.append(el("span", "note" + (cls ? " " + cls : ""), text));
  a.append(stub(/big/.test(look) ? "great" : look, over, n, under, d.group), body);
  body.append(el("span", "off" + (look && look !== "claim" ? " " + look : ""), says), el("span", "name", d.t));
  if (d.p) {
    const p = el("div", "price", money(d.p));
    if (d.regular > d.p) p.append(el("span", "", "usually " + money(d.regular))); else if (d.w > d.p) p.append(el("s", "", money(d.w)));
    body.append(p);
    if (per && !per.missing) line(per.text + (bestUnit && bestUnit.kind === per.kind && per.value <= bestUnit.value ? ", best value here" : ""), bestUnit && bestUnit.kind === per.kind && per.value <= bestUnit.value ? "best" : "");
  }
  const ship = d.k === "drop" ? shipping(d) : null, seen = d.checked || d.at;
  line(d.s + (d.seller === 1 ? ", sold by the store itself" : "") + (ship && !ship[1] ? ". " + ship[0] : ""), "shop");
  if (ship?.[1]) line(ship[0], "was");
  if (d.seller && d.seller !== 1) line(terms(d).seller, "was");
  if (d.used) line("Not new: open box, refurbished or used", "was");
  if (d.need) line(d.need, "was");
  if (d.flag) line(FLAGS[d.flag], "was");
  if (d.least < d.p) line("Was cheaper: " + money(d.least) + (d.leastAt ? " on " + day(d.leastAt) : ""), "was");
  if (d.k === "drop" && Date.now() / 1000 - seen > 43200) line("Price seen " + ago(seen) + ", check it first", "was");
  const slant = want.sort === "best" && d.k === "drop" ? taste(d) : 1;
  if (slant <= 0.8) line("Lower because of your thumbs"); else if (slant >= 1.2) line("Higher because of your thumbs");
  if (d.k === "sale") line(ago(d.at) + (d.via ? ", from " + d.via : "") + (d.ad ? ", sponsored post" : ""));
  let dots = null;
  if (!watchLocked) { dots = press("⋯", () => judge(d, li), "more"); dots.setAttribute("aria-label", "Hide or rate " + d.t); }
  li.append(a, corner(dots, watchLocked ? null : keeper(d), sharer(d, li)));
  if (markOf(d) && markOf(d).v !== "up") li.classList.add("hid");
  if (d.k !== "drop") return li;

  const acts = el("div", "do"), details = more_(d, name, per);
  if ((d.direct || d.tracked || product(name) === name) && !watchLocked) {
    const saved = savedFor(d), b = press(saved ? "✓ Tracking" + (saved.top ? " to " + money(+saved.top) : "") : "Track price", () => saved ? swap(saved, null, "No longer tracked.") : track(d, name), "track");
    b.setAttribute("aria-pressed", !!saved); b.setAttribute("aria-label", (saved ? "Stop tracking " : "Track the price of ") + d.t); acts.append(b);
  }
  acts.append(versus("now:" + nameOf(d), d));
  const b = press("Details", () => { details.open = !details.open; }, "see");
  b.setAttribute("aria-expanded", "false"); details.ontoggle = () => b.setAttribute("aria-expanded", details.open);
  acts.append(b);
  li.append(acts, details);
  return li;
}

// ---- keeping a deal: a copy of it on that day, in this profile. Prices seen in a shop or a flyer can be typed in and stand beside them. ----
const keyOf = d => nameOf(d).slice(0, 400);
const stored = () => Object.entries(more.saved || {}).filter(([, [, v]]) => v).sort((a, b) => b[1][0] - a[1][0]);
const snap = d => ({ t: d.t.slice(0, 200), p: d.p || 0, s: d.s.slice(0, 60), ...(/^https:\/\//.test(d.u) && d.u.length <= 600 ? { u: d.u } : {}), ...(d.regular > d.p ? { r: d.regular } : {}), ...(d.ship > 0 ? { h: d.ship } : {}), n: now() });
function keeper(d) {
  const key = keyOf(d), on = !!more.saved?.[key]?.[1], b = press("", () => {
    if (!on && stored().length >= 100) return note("That is 100 saved deals. Remove one first.");
    const was = more.saved?.[key]?.[1]; keep("saved", key, on ? 0 : snap(d)); draw();
    $("notice").replaceChildren((on ? "No longer saved." : "Saved. It stands on My list, Saved.") + " ", press("Undo", () => { keep("saved", key, on ? was : 0); note(""); draw(); }));
  }, "keep");
  b.setAttribute("aria-pressed", on); b.setAttribute("aria-label", (on ? "Saved: " : "Save ") + d.t); b.append(icon("M6 3h12v18l-6-4.5L6 21z"));
  return b;
}
const asDeal = (v, extra) => index({ k: "drop", t: v.t, p: v.p, s: v.s || "", u: v.u || "", at: v.n || 0, checked: v.n || 0, ...(v.r ? { regular: v.r } : {}), ...(v.h ? { ship: v.h } : {}), ...extra });
function savedRow([key, [, v]]) {
  const li = el("li"), a = open_(v.u), body = el("div", "body"), today = v.x ? null : data.deals.find(d => keyOf(d) === key), d = asDeal(v), per = unit(d);
  const fell = today?.p ? Math.round(100 * (v.p - today.p)) / 100 : 0, now_ = today?.p;
  const [look, n, under] = v.x ? ["claim", "", "Typed in"] : !today ? ["claim", "", "No longer listed"] : !now_ ? ["claim", "", "Still on"] : fell > 0 ? ["good", "−" + money(fell).replace(/\.00$/, ""), "since then"] : fell < 0 ? ["warn", "+" + money(-fell).replace(/\.00$/, ""), "since then"] : ["fair", "", "Same price"];
  const s = stub(look, "", n, under, d.group), b = s.querySelector("b"); if (b && n.length > 5) b.style.fontSize = "16px";
  a.append(s, body);
  const line = (text, cls) => body.append(el("span", "note" + (cls ? " " + cls : ""), text));
  body.append(el("span", "off", (v.x ? "Seen " : "Saved ") + day(v.n)), el("span", "name", v.t));
  if (v.p) { const p = el("div", "price", money(now_ || v.p)); if (now_ && fell) p.append(el("span", "", "was " + money(v.p))); body.append(p); }
  if (per && !per.missing) line(per.text);
  line(v.s + (v.r ? ". Usually " + money(v.r) : ""), "shop");
  const gone = press("Remove", () => { keep("saved", key, 0); draw(); $("notice").replaceChildren("Removed. ", press("Undo", () => { keep("saved", key, v); note(""); draw(); })); }, "see");
  gone.setAttribute("aria-label", "Remove " + v.t);
  const acts = el("div", "do"); if (v.p) acts.append(versus("saved:" + key, today?.p ? today : d)); acts.append(gone);
  li.append(a, corner(today ? sharer(today, li) : null), acts);
  return li;
}
$("book").onsubmit = e => {
  e.preventDefault();
  const t = $("b-what").value.trim().replace(/\s+/g, " "), p = Math.round(100 * $("b-price").valueAsNumber) / 100;
  if (!t || !(p > 0)) return;
  if (stored().length >= 100) return note("That is 100 saved deals. Remove one first.");
  const at = now(); keep("saved", "own:" + at + ":" + Math.round(Math.random() * 1e6), { t, p, s: $("b-shop").value.trim(), n: at, x: 1 });
  for (const id of ["b-what", "b-price"]) $(id).value = "";
  booked(); document.activeElement?.blur(); draw(); note("Saved.");
};
function booked() {
  const t = $("b-what").value.trim(), p = $("b-price").valueAsNumber, u = t && p > 0 ? unit(asDeal({ t, p, s: "" })) : null;
  $("b-says").textContent = u && !u.missing ? "That is " + u.text + "." : u?.missing || (t && p > 0) ? "Add the size (454 g, 2 L, 12 rolls 200 sheets), then it can be compared fairly." : "Type the size too, then the price per 100 g is worked out.";
}
for (const id of ["b-what", "b-price"]) $(id).oninput = booked;

// ---- comparing: what is on now, what was saved, and what has ended ----
const picks = new Map();
let ended_ = null;  // the ended deals, made ready the first time they are needed
const ended = () => ended_ ||= (data.past || []).map(([t, p, s, at, u, usual, used], i) => index({ k: "drop", t, p, s, u, at, checked: at, over_: i, ...(usual > p ? { regular: usual } : {}), ...(used ? { used: 1 } : {}) }));
const state = key => key.startsWith("past:") ? "Ended" : key.startsWith("saved:") ? "Saved" : "";
function versus(key, d) {
  const b = press(picks.has(key) ? "✓ Compare" : "Compare", () => {
    if (!picks.delete(key)) { if (picks.size >= 4) return note("Four can be compared at once. Take one out first."); picks.set(key, d); }
    drawPicked(); draw();
  }, "vs");
  b.setAttribute("aria-pressed", picks.has(key)); b.setAttribute("aria-label", "Compare " + d.t);
  return b;
}
function drawPicked() {
  $("picked").hidden = !picks.size; $("pickedText").textContent = picks.size === 1 ? "1 picked. Pick another, or find one:" : picks.size + " picked";
  $("pickedGo").textContent = picks.size === 1 ? "Find" : "Compare";
}
const cell = (tag, text, cls) => el(tag, cls || "", text);
function drawCompare() {
  const all_ = [...picks], ds = all_.map(([, d]) => d), table = el("table"), head = el("thead"), body = el("tbody"), units = ds.map(d => { const u = unit(d); return u && !u.missing ? u : null; });
  const top = el("tr"); top.append(el("td"));
  for (const [key, d] of all_) {
    const th = el("th"); th.scope = "col";
    if (/^https:\/\//.test(d.u || "") && !key.startsWith("past:")) th.append(past(d.u, d.t)); else th.append(d.t);
    th.append(el("br"), press("Take out", () => { picks.delete(key); drawPicked(); drawCompare(); }));
    top.append(th);
  }
  head.append(top);
  const add = (name, texts, win) => { if (!texts.some(Boolean)) return; const tr = el("tr"); tr.append(cell("td", name), ...texts.map((x, i) => cell("td", x || "–", win?.(i) ? "win" : ""))); body.append(tr); };
  const sums = ds.map(whole), low = Math.min(...sums), kinds = new Set(units.filter(Boolean).map(u => u.kind)), best = kinds.size === 1 ? Math.min(...units.filter(Boolean).map(u => u.value)) : NaN, many = ds.length > 1;
  add("Price", ds.map(d => money(d.p)), i => many && ds[i].p === Math.min(...ds.map(d => d.p)));
  add("With shipping", ds.map(d => d.ship >= 0 ? money(whole(d)) : ""), i => many && ds[i].ship >= 0 && sums[i] === low);
  add("For the same amount", units.map(u => u?.text), i => many && units[i] && units[i].value === best);
  add("When", all_.map(([key, d]) => (state(key) ? state(key) + ", " : "Now, seen ") + day(d.checked || d.at)));
  add("How good", all_.map(([key, d]) => { if (state(key)) return ""; const [, says, n, under] = verdict(d); return says + (n ? ", " + n + " " + under : ""); }));
  add("Usual price", ds.map(d => d.regular ?? d.typical ? money(d.regular ?? d.typical) : ""));
  add("Cheapest before", ds.map(d => d.least < d.p ? money(d.least) + (d.leastAt ? " on " + day(d.leastAt) : "") : d.days >= 7 ? "Never cheaper in " + d.days + " days" : ""));
  add("Store", ds.map(d => d.s));
  add("Sold by", all_.map(([key, d]) => state(key) ? "" : d.seller === 1 ? "The store itself" : d.seller ? "Marketplace seller" : "Not known"));
  add("Condition", ds.map(d => d.used ? "Not new" : ""));
  table.append(head, body); $("c-table").replaceChildren(...(ds.length ? [table] : []));
  const first = sums.indexOf(low), value = units.findIndex(u => u && u.value === best);
  $("c-says").textContent = !many ? "" : "Cheapest: " + ds[first].t.slice(0, 50) + (ds[first].s ? " at " + ds[first].s : "") + ", " + money(ds[first].p) + "." +
    (value >= 0 && value !== first ? " But better value: " + ds[value].t.slice(0, 50) + ", " + units[value].text + "." : kinds.size > 1 ? " Their amounts are measured differently, so only the prices can be compared." : "");
  suggest_();
}
// What could stand beside it: what is typed, or else what resembles the first one most.
function suggest_() {
  const q = $("c-find").value.trim(), first = [...picks.values()][0], rows = [], has = new Set([...picks.keys()].flatMap(k => [k, k.replace(/^now:/, "saved:"), k.replace(/^saved:/, "now:")]));
  const pool = [...data.deals.filter(d => d.k === "drop" && d.p > 0 && !d.flag).map(d => ["now:" + nameOf(d), d]), ...stored().filter(([, [, v]]) => v.p).map(([k, [, v]]) => ["saved:" + k, asDeal(v)]), ...ended().map(d => ["past:" + d.over_, d])].filter(([k]) => !has.has(k));
  if (q) { const w = rule({ q, kind: "" }); for (const x of pool) if (fits(w, x[1])) rows.push([0, x]); }
  else if (first) {
    // A word that few things share says more than "set" or "black". Two such words, or one that is rare, make them alike.
    const shop = new Set(words_(first.s + " " + first.group)), mine = new Set([...first.terms].filter(x => x.length > 2 && !/^\d+$/.test(x) && !shop.has(x))), seen = {};
    for (const [, d] of pool) for (const w of d.terms) if (mine.has(w)) seen[w] = (seen[w] || 0) + 1;
    for (const x of pool) { let n = 0, hits = 0; for (const w of x[1].terms) if (mine.has(w)) { n += Math.log2(1 + pool.length / seen[w]); hits++; } if (hits > 1 && n >= 9 && x[1].group === first.group) rows.push([-n, x]); }
  }
  rows.sort((a, b) => a[0] - b[0] || a[1][1].p - b[1][1].p);
  $("c-found").replaceChildren(...rows.slice(0, 8).map(([, [key, d]]) => {
    const li = el("li"), what = el("span", "", d.t.slice(0, 90)), u = unit(d);
    what.append(el("small", "", money(d.p) + (d.s ? " at " + d.s : "") + (u && !u.missing ? ", " + u.text : "") + (state(key) ? ". " + state(key) + " " + day(d.checked || d.at) : "")));
    const b = press("Add", () => { if (picks.size >= 4) return; picks.set(key, d); $("c-find").value = ""; drawPicked(); drawCompare(); }); b.disabled = picks.size >= 4; b.setAttribute("aria-label", "Compare with " + d.t);
    li.append(what, b); return li;
  }), ...(q && !rows.length ? [el("li", "", "Nothing found, now or in the past 90 days.")] : []));
}
const words_ = s => s.toLowerCase().match(/[a-z0-9]+/g) || [];
$("pickedGo").onclick = () => { $("c-find").value = ""; drawCompare(); $("compare").showModal(); };
$("pickedClear").onclick = () => { picks.clear(); drawPicked(); draw(); };
$("c-find").oninput = suggest_;
$("c-close").onclick = () => $("compare").close();
$("compare").onclose = () => { if (keys) draw(); };
function lineFor(d, name, top) {
  return { q: d.direct || d.tracked ? d.u : name, id: d.id, item: d.t.slice(0, 120) + " · " + d.s, kind: d.used ? "used" : "drop", ...(top ? { top } : {}) };
}
function track(d, name) {
  const was = lines;
  change([lineFor(d, name), ...lines]);
  undo(hears() ? "Tracking. You’ll hear when it gets cheaper." : "Tracking, see My list.", was);
}
// Everything else that is known about an item, out of the way until somebody asks.
function more_(d, name, per) {
  const details = el("details"), facts = el("ul", "facts"), points = score(d), deal = terms(d), saved = savedFor(d);
  const fact = (text, cls) => facts.append(el("li", cls || "", text));
  details.dataset.key = d.id || name; details.append(el("summary", "", "Details"));
  if (d.direct || d.tracked || product(name) === name) {
    const form = el("form", "target"), amount = el("input"), button = el("button", "", saved ? "Update" : "Save");
    amount.type = "number"; amount.min = amount.step = "0.01"; amount.max = "9999999.99";
    amount.inputMode = "decimal"; amount.required = true;
    amount.placeholder = "Price";
    amount.value = saved?.top || "";
    amount.setAttribute("aria-label", "Top price in dollars for " + d.t);
    form.append(el("span", "", "Only tell me at or below ($)"), amount, button);
    form.onsubmit = event => {
      event.preventDefault(); details.open = false;
      const top = amount.valueAsNumber.toFixed(2);
      change([saved && place(saved.q) && place(saved.q) !== d.place ? { ...saved, top } : lineFor(d, name, top), ...lines.filter(x => x !== saved)]);
    };
    details.append(form);
  }
  details.append(facts);
  if (per?.missing) fact(per.text + ".");
  if (!d.seller) fact(deal.seller + ".");
  if (d.ship == null && !d.over) fact(deal.ship[0].toUpperCase() + deal.ship.slice(1) + ".");
  if (d.over) fact("Shipping: " + deal.ship + ".");
  if (!d.used && d.usedPrice > 0 && d.usedPrice <= 0.9 * d.p) fact("Used from " + money(d.usedPrice) + ", see Warehouse.");
  if (points != null) fact("Deal score " + points + " of 100, from the prices of " + d.days + " earlier days. At 80 or more it was rarely cheaper within three months.");
  if (d.w && !(d.regular > d.p && Math.abs(d.w - d.regular) < 0.01)) fact("The store says it was " + money(d.w) + ".");
  if (d.regular && d.regular <= d.p) fact(money(Math.round(100 * (d.p - d.regular)) / 100) + " above its usual price of " + money(d.regular) + ".");
  if (d.typical) { const diff = Math.round(100 * (d.typical - d.p)) / 100; fact((diff ? money(Math.abs(diff)) + (diff > 0 ? " below" : " above") : "Same as") + " its usual sale price of " + money(d.typical) + ". Its ordinary price is not known here."); }
  if (d.last) fact("Last this low: " + day(d.last) + ".");
  else if (d.low) fact("Lowest yet, before that " + money(d.low[1]) + " on " + day(d.low[0]) + ".");
  else if (!d.least && d.since && d.at - d.since >= 7 * 86400) fact("Lowest seen on this feed since " + new Date(d.since * 1000).toLocaleDateString("en-CA") + ".");
  const next = bigSale(d.group);
  if (d.again * 1000 > Date.now()) fact("Likely this low again by " + day(d.again) + ", a guess from its last " + d.times + " sales.");
  else if (next) fact("The next big sale day is " + next[0] + ", " + day(next[1]) + ".");
  if (d.basis === "new") fact("The lowest used price that Keepa saw at Amazon, without shipping. Compare condition and warranty first.");
  if (d.direct) fact("Store code " + d.sku + ".");
  for (const [days, low] of Object.entries(d.lows || {})) fact("Lowest in " + days + " days: " + money(low) + ".");
  const codes = data.deals.filter(x => x.k === "code" && x.s === d.s).slice(0, 3);
  if (codes.length) fact("Codes for this store, not tried: " + codes.map(x => x.c + (x.d ? " (" + x.d + "%)" : "")).join(", ") + ".");
  fact("Seen " + ago(d.checked || d.at) + (d.origin || d.via ? ", from " + (d.origin || d.via) : "") + "." + (d.tracked && d.origin === "Google Shopping" ? " The link may open Google’s page first." : ""));
  if (d.trail?.length) {
    details.append(el("p", "hint", "Earlier prices"));
    for (const [t, p, ordinary] of [...d.trail].reverse()) {
      const line = el("div");
      line.append(new Date(t * 1000).toISOString().slice(0, 10) + (ordinary === true ? " · regular" : ""), el("b", "", money(p)));
      details.append(line);
    }
  }
  const found = exact(d), tracker = !found && (d.via || d.direct) && trackers.get(d.s);
  if (/^https:\/\/ca\.camelcamelcamel\.com\/product\//.test(d.h)) details.append(past(d.h, "Price history"));
  if (found) details.append(past(found, "Price history"));
  if (tracker) details.append(past(tracker[1], "Look it up at " + tracker[0]));
  return details;
}
// Today's offers of one saved thing, cheapest first. For one particular thing also above its limit, for a kind of thing only what is on sale within it.
function offers(line) {
  const o = typeof line === "string" ? { q: line } : line, own = rule(o), w = loose(own) ? own : { ...rule({ ...o, off: "" }), cap: Infinity, min: 0, from: "" };
  return data.deals.filter(d => d.k === "drop" && d.p > 0 && (w.kind === "used" || !d.used) && !d.flag && fits(w, d) && offered(w, d)).sort((a, b) => whole(a) - whole(b));
}
const capital = s => s && s[0].toUpperCase() + s.slice(1);
const tidy = s => capital(s.split(" ").map((x, i, all) => /^[a-z0-9.-]+$/.test(x) && (/[a-z]\d|\d[a-z]/.test(x) || (/^[a-z]{1,3}$/.test(x) && !/^(?:for|of|to|and|the|with|in|by|x|on|set|new)$/.test(x) && /\d/.test(all[i + 1] || ""))) ? x.toUpperCase() : x).join(" "));
// The name of a line, and in a few words what it looks for.
function label(line) {
  const o = typeof line === "string" ? { q: line } : line, w = rule(o), known = w.exact ? offers(line)[0] : null, asked = w.exact ? "" : words(o.q || "");
  const name = o.item ? o.item.replace(/ · [^·]*$/, "") : known ? known.t : w.exact ? (STORE[place(w.exact).split(":")[0]] || "Store") + " item " + (place(w.exact).split(":")[1] || "").toUpperCase() : asked || w.group || w.shop || (o.q || "").trim();
  const what = o.bought ? "Bought for " + money(+o.paid) + " on " + day(o.bought) + ", watched for 30 days" : w.kind === "sale" ? "Store sales" : w.kind === "code" ? "Promo codes" : w.kind === "used" ? "Open box or used" : loose(w) ? "Any on sale" : "This item, any store";
  return [tidy(name), [what, w.cap !== Infinity && !o.bought ? "up to " + money(w.cap) : "", w.min ? w.min + "% off or more" : "", w.group && name !== w.group ? w.group : "", w.shop && name !== w.shop ? w.shop : "",
    { store: "sold by the store itself", market: "marketplace sellers" }[w.from] || "", w.no.length ? "without " + w.no.join(", ") : ""].filter(Boolean).join(", ")];
}
// What is known right now about one saved thing.
function now_(line) {
  const o = typeof line === "string" ? { q: line } : line, w = rule(o);
  if (w.kind === "sale" || w.kind === "code" || !(w.yes.length || w.exact || w.id || w.group || w.shop)) return "";
  const rows = offers(line), d = rows[0], stores = new Set(rows.map(x => x.s)).size;
  if (!d) return loose(w) ? "None on sale right now. You’ll hear when one is." : w.exact && !title(w.exact) && !o.item ? "No price yet. Press Edit and add its name, then other stores can be searched." : "No price yet.";
  const at = money(d.p) + (whole(d) > d.p ? " + " + money(d.ship) + " shipping" : "") + " at " + d.s + (d.seller && d.seller !== 1 ? " (marketplace seller)" : "");
  if (loose(w)) return rows.length === 1 ? "1 on sale now: " + at + "." : rows.length + " on sale now, from " + at + ".";
  return (stores > 1 ? "Cheapest of " + stores + " stores: " : "") + at + (d.regular ? ", usually " + money(d.regular) : "") + (d.checked ? ", seen " + ago(d.checked) : "") + ".";
}
const describe = x => typeof x === "string" ? x : [x.item || x.q, x.group, x.shop, x.off ? x.off + "%+" : "", x.top ? "up to $" + x.top : "", { sale: "store sales", code: "promo codes", used: "used and open box" }[x.kind] || "item prices", { store: "sold by the store itself", market: "marketplace sellers" }[x.from], x.bought ? "bought for " + money(+x.paid) + " on " + day(x.bought) : ""].filter(Boolean).join(" · ");
// Start browsing at 20%. An item search starts at any price, unless a percentage was deliberately selected.
const minimum = () => !want.explicit && ($("q").value.trim() || want.shop || want.group || want.top || want.from) ? 0 : want.d;
const current = () => ({ q: $("q").value.trim(), kind: want.k === "food" ? "drop" : want.k, off: minimum(), top: posts(want.k) ? "" : want.top, from: posts(want.k) ? "" : want.from, group: want.k === "food" ? FOOD : want.group, shop: want.shop });
// "Show": only what passes. `before` is when this device was here last.
const ONLY = { good: d => score(d) >= 65, low: d => score(d) != null && !(d.least < d.p), new: d => before > 0 && d.first > before, ship: d => d.ship === 0 || (d.over > 0 && d.p >= d.over && !(d.seller && d.seller !== 1)) };
// A new list must not close what is being read, or lose a price that is being typed.
const opened = () => new Map([...all("#list details[open]")].map(x => [x.dataset.key, x.querySelector("input")?.value]));
function reopen(was) {
  for (const x of all("#list details")) if (was.has(x.dataset.key)) {
    x.open = true;
    const input = x.querySelector("input"); if (input) input.value = was.get(x.dataset.key);
  }
}
// At the end of every page: which version this is, since when, and how old its prices are. The server says when the page was last changed.
function about() {
  const stamp = t => new Date(t).toLocaleString("en-CA", { dateStyle: "medium", timeStyle: "short" }), made = Date.parse(document.lastModified), known = made && Date.now() - made > 60000;
  return "Anu’s Hot Deals, version " + document.querySelector("meta[name=version]").content + (known ? ", updated " + stamp(made) : "") + (data.at ? ". Prices checked " + stamp(data.at * 1000) : "");
}
// The scanner works every 15 minutes, day and night. Say so when it has gone quiet.
function quiet(now = Date.now()) {
  return data.at && now / 1000 - data.at > 75 * 60 ? "No new list for a while (last one " + ago(data.at) + "). The scanner may be off. " : "";
}
// The line at the top counts itself, from what is in the list right now. The share of false sales only once enough of them can be judged.
function pitch() {
  const items = data.deals.filter(d => d.k === "drop" && d.basis !== "new"), stores = new Set(items.map(d => d.s)).size;
  const judged = items.filter(d => d.w && score(d) != null), false_ = judged.filter(d => score(d) < 50).length;
  const first = judged.length >= 50 && false_ ? "1 in " + Math.max(2, Math.round(judged.length / false_)) + " ‘sales’ here isn’t a real deal. We show you which." : "Spots the fake sales. Finds the real ones.";
  return [first, "Watching " + items.length.toLocaleString("en-CA") + " items at " + stores + (stores === 1 ? " store" : " stores") + ", day and night."];
}
function draw() {
  const was = opened();
  $("pitch").replaceChildren(el("b", "", pitch()[0]), " " + pitch()[1]); $("pitch").hidden = ["mine", "set"].includes(want.k);
  const mine = want.k === "mine", code = want.k === "code", sale = want.k === "sale" || code, query = rule(current());
  const active = wanted(lines, now()), wishes = active.map(rule).filter(useful);
  const item = mine ? "" : query.exact, food = want.k === "food", keeping = mine && want.l === "saved";
  const onList = data.deals.filter(d => wishes.some(w => fits(w, d) && offered(w, d))), set_ = want.k === "set";
  // Groceries have a place of their own. A search in Items finds them too.
  const typed = query.yes.length || item, apart = d => want.k === "drop" && d.group === FOOD && !typed && !want.shop, passes = ONLY[want.only] && !(sale && want.only !== "new") ? ONLY[want.only] : () => true;
  const posts_ = food ? { ...query, kind: "sale", cap: Infinity, min: 0, from: "" } : null, wide = { ...query, group: food ? FOOD : "" };
  const gone = d => { const m = markOf(d); return m && m.v !== "up"; }, pool = mine ? onList : data.deals.filter(d => (fits(wide, d) || (posts_ && d.k === "sale" && fits(posts_, d))) && !apart(d) && passes(d) &&
    (!d.tracked || query.yes.length || item || onList.includes(d)));  // what was looked for because of somebody's list is not news for the others
  const all_ = mine || food || !want.group ? pool : pool.filter(d => d.group === want.group);
  const hidden = all_.filter(gone).length, hit = showHidden ? all_ : all_.filter(d => !gone(d));
  $("hidden").hidden = keeping || (!hidden && !showHidden); $("hidden").textContent = showHidden ? "Hide them again" : "Show " + hidden + " hidden";
  const by = { best: (a, b) => (a.k === "sale") - (b.k === "sale") || tier(b) - tier(a) || worth(b) - worth(a), at: (a, b) => b.at - a.at, d: (a, b) => (b.d || 0) - (a.d || 0),
    saving: (a, b) => savingOf(b) - savingOf(a), score: (a, b) => (score(b) ?? -1) - (score(a) ?? -1), p: (a, b) => a.p - b.p, unit: (a, b) => perUnit(a) - perUnit(b) || 0, shop: (a, b) => a.s.localeCompare(b.s) }[mine ? "best" : want.sort];
  // Sorted by what most of them are sold by: weight is not compared with sheets.
  const kinds = {}; for (const d of hit) { const u = unit(d); if (u && !u.missing) (kinds[u.kind] ||= []).push(u.value); }
  const most = Object.keys(kinds).sort((a, b) => kinds[b].length - kinds[a].length)[0], perUnit = d => { const u = unit(d); return u && !u.missing && u.kind === most ? u.value : Infinity; };
  bestUnit = most && kinds[most].length > 1 && (query.yes.length || food || want.sort === "unit") && !mine ? { kind: most, value: Math.min(...kinds[most]) } : null;
  hit.sort((a, b) => { const x = by ? by(a, b) : 0; return x || b.at - a.at; });
  // The same thing in another size or colour, same store and price, is one line. Not on My list, there one of them is meant.
  const once = new Set(), twin = d => d.k === "drop" && !mine && !item && !savedFor(d) && [d.t.toLowerCase(), d.s, d.p, d.used].join("|");
  hit.splice(0, hit.length, ...hit.filter(d => { const k = twin(d); return !k || (!once.has(k) && once.add(k)); }));
  document.body.dataset.sec = want.k;
  drawCats(set_ || mine || food || code ? [] : pool, showHidden ? () => false : gone);
  all("[data-k]").forEach(b => b.setAttribute("aria-pressed", b.dataset.k === want.k));
  all("[data-d]").forEach(b => b.setAttribute("aria-pressed", +b.dataset.d === minimum()));
  $("deals").setAttribute("aria-pressed", !mine && !set_);
  $("mineText").textContent = "My list" + (onList.length ? " (" + onList.length + ")" : "");
  $("kinds").hidden = $("filters").hidden = mine || set_; $("lists").hidden = !mine; $("add").hidden = !mine || keeping; $("book").hidden = !keeping; $("end").hidden = !set_;
  all("[data-l]").forEach(b => { b.setAttribute("aria-pressed", b.dataset.l === want.l); b.textContent = b.dataset.l === "saved" ? "Saved" + (stored().length ? " (" + stored().length + ")" : "") : "Tracking" + (active.length ? " (" + active.length + ")" : ""); });
  $("list").hidden = $("head").hidden = set_;
  drawPeople(); drawAlerts(); drawGoogle(); told();
  $("priceFilter").hidden = $("fromFilter").hidden = sale; for (const o of $("only").options) o.hidden = o.disabled = sale && !["", "new"].includes(o.value);
  for (const opt of $("sort").options) opt.disabled = opt.hidden = sale && ["p", "saving", "score"].includes(opt.value);
  if (![...$("sort").options].some(o => o.value === want.sort)) want.sort = "best";
  for (const id of ["shop", "sort", "top", "from", "only", "per"]) $(id).value = want[id];
  $("summary").textContent = [want.shop, minimum() ? minimum() + "% off or more" : "", !sale && want.top ? "≤ $" + want.top : "", !sale && want.from ? $("from").selectedOptions[0]?.text : "",
    want.only ? $("only").selectedOptions[0]?.text : "", want.sort === "best" ? "" : $("sort").selectedOptions[0]?.text].filter(Boolean).join(", ");
  $("save").hidden = !useful(query) || (food && !typed && !want.shop && !want.top); $("save").textContent = "Track " + (query.exact ? "this item" : "“" + (words(query.yes.length ? $("q").value : "") || [want.group, want.shop].filter(Boolean).join(", ") || "this search") + "”" + (query.cap && query.cap !== Infinity ? " up to $" + query.cap : ""));
  drawLines(mine);
  const used = want.k === "used", elsewhere = want.k === "drop" && query.yes.length ? data.deals.filter(d => fits({ ...query, kind: "used" }, d)).length : 0;
  const near = typed && want.k === "food" ? data.deals.filter(d => fits({ ...query, group: "" }, d) && d.group !== FOOD).length : 0;
  $("count").textContent = keeping ? (stored().length ? stored().length + " saved" : "") : mine && !lines.length ? "" : hit.length + (food ? (hit.length === 1 ? " grocery deal" : " grocery deals") : mine ? (hit.length === 1 ? " deal" : " deals") + " for your list now" : (code ? " promo code" : sale ? " store sale" : used ? " used or open-box offer" : typed ? " result" : " price drop") + (hit.length === 1 ? "" : "s"));
  for (const [n, k, name] of [[elsewhere, "used", "Warehouse"], [near, "drop", "Items"]]) if (n) $("count").append(", ", press("and " + n + " under " + name, () => all("[data-k]").forEach(b => b.dataset.k === k && b.click())));
  $("when").textContent = data.at ? "Checked " + ago(data.at) : "";
  $("version").textContent = about();
  const none = el("li", "none", keeping ? "Nothing saved yet. Press the bookmark on a deal to keep it here with today’s price, or type in a price you saw." : food && !data.deals.some(d => d.group === FOOD) ? "No groceries right now." : mine ? (lines.length ? "No deals for your list right now." : "Nothing tracked yet. Add what you want to buy, or press Track price on a deal.") : code && !data.deals.some(d => d.k === "code") ? "No codes right now." : used && !data.deals.some(d => d.used) ? "Nothing used or open-box right now." : useful(query) && !watchLocked && !active.some(l => describe(l) === describe(current())) ? "Nothing on sale for that right now. Press Track above, and you’ll hear when there is." : "Nothing fits. Try fewer words or clear the filters.");
  if (!mine && !hit.length && !(food && !typed && !want.shop && !want.top && !want.only && !want.d)) {
    const reset = el("button", "", "Clear filters");
    reset.onclick = clearFilters;
    none.append(el("br"), reset);
  }
  const coverage = el("details", "sources");
  const issues = data.from.filter(f => f.why), title_ = el("summary", "", "Where prices came from ");
  if (issues.length) title_.append(el("span", "", issues.length + " not answering right now"));
  coverage.append(title_);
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
    name.append(el("small", "", off ? "Switched off" : [f.why, f.ok ? "last answer " + ago(f.ok) : f.why ? "" : "not asked yet"].filter(Boolean).join(", ")));
    li.append(name);
    if (admin && !/ flyer$| feed$|^Direct|^Item/.test(f.n)) {
      const b = el("button", "", off ? "Switch on" : "Switch off");
      b.type = "button"; b.onclick = () => { const open = coverage.open; keep("off", f.n, off ? 0 : 1); draw(); $("foot").querySelector("details").open = open; };
      li.append(b);
    }
    table.append(li);
  }
  coverage.append(el("p", "hint", "Sources"), table);
  $("feedStatus").textContent = quiet();  // one source that missed a turn is no news, Settings says it
  $("foot").replaceChildren(el("p", "", "Prices can change. Check price, seller and stock at the store before you buy."), coverage);
  if (item.startsWith("https://www.amazon.ca/dp/")) {
    const li = el("li", "none", "From the link you pasted:"), a = past("https://ca.camelcamelcamel.com/product/" + item.split("/").pop(), "See this item's price history");
    a.className = "check"; li.append(el("br"), a, el("p", "hint", "Or press Track this item above."));
    $("list").replaceChildren(li, ...hit.slice(0, 20).map(row)); reopen(was); $("pager").hidden = $("perBox").hidden = true; $("count").textContent = "";
    return;
  }
  const show = keeping ? stored() : hit, per = +want.per || 20, pages = Math.max(1, Math.ceil(show.length / per));
  page = Math.min(page, pages - 1);
  $("list").replaceChildren(...(show.length ? show.slice(page * per, (page + 1) * per).map(keeping ? savedRow : row) : [none])); reopen(was);
  $("perBox").hidden = show.length <= 20; $("pager").hidden = pages < 2 || set_; $("pageNo").textContent = "Page " + (page + 1) + " of " + pages; $("prev").disabled = !page; $("next").disabled = page >= pages - 1;
  drawPicked();
}
// The categories of what is shown, with how many there are of each.
function drawCats(pool, gone) {
  const n = {}; for (const d of pool) if (!gone(d)) n[d.group] = (n[d.group] || 0) + 1;
  const names = Object.keys(n).sort((a, b) => (a === "Other") - (b === "Other") || n[b] - n[a]);
  if (want.group && !n[want.group]) names.unshift(want.group);
  $("cats").hidden = names.length < 2 && !want.group;
  const at = $("cats").scrollLeft;
  $("cats").replaceChildren(...[["", "All"], ...names.map(x => [x, SHORT[x] || x])].map(([group, name]) => {
    const b = press("", () => set({ group }));
    if (group) b.append(icon(ICONS[group] || ICONS.Other, "ico"));
    b.append(name); if (group) b.append(el("small", "", n[group] || 0));
    b.setAttribute("aria-pressed", want.group === group); b.dataset.g = group;
    return b;
  }));
  $("cats").scrollLeft = at;
}
// ---- the lines of My list ----
let editing = null;  // { key, step, value }: the line that is open, and what has been typed there
const resting = l => typeof l !== "string" && !wanted([l], now()).length;
// Every change of a line can be taken back.
function undo(said, was) {
  const back = press("Undo", () => change(was));
  $("notice").replaceChildren(said + " ", back);
  setTimeout(() => { if (back.isConnected) note(""); }, 15000);
}
function swap(l, next, said) {
  const was = lines;
  editing = null;
  change(next ? lines.map(x => x === l ? next : x) : lines.filter(x => x !== l));
  undo(said, was);
}
const plain = o => { const x = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== "" && v != null)); return Object.keys(x).length === 1 && x.q ? x.q : x; };
function press(text, go, cls) { const b = el("button", cls || "", text); b.type = "button"; b.onclick = go; return b; }
function editor(l) {
  const box = el("form", "edit"), o = typeof l === "string" ? { q: l } : l, text = typeof l === "string", buys = !["sale", "code"].includes(o.kind), paying = editing.step === "paid";
  const nameless = !text && !o.item && product(o.q || ""), keep_ = editing.value ||= {};
  const field = (id, caption, value, number) => {
    const input = el("input"), lab = el("label", "", caption);
    if (number) { input.type = "number"; input.inputMode = "decimal"; input.min = input.step = "0.01"; input.max = "9999999.99"; input.placeholder = "Any"; } else input.maxLength = 160;
    input.name = id; input.value = keep_[id] ?? value; input.oninput = () => { keep_[id] = input.value; };
    lab.append(input); return [lab, input];
  };
  const row = el("div", "row low"), save = el("button", "main small", "Save");
  const [nameBox, name] = text || nameless ? field("name", text ? "What" : "What is it called?", text ? priceless(l) : "") : [];
  const [priceBox, price] = paying ? field("paid", "You paid ($)", "", true) : field("top", "Top price ($)", text ? (rule(l).cap === Infinity ? "" : rule(l).cap) : o.top || "", true);
  if (paying) price.required = true;
  if (nameBox && !paying) box.append(nameBox);
  row.append(priceBox, save);
  box.onsubmit = e => {
    e.preventDefault();
    if (paying) return swap(l, plain({ ...o, hold: "", paid: price.valueAsNumber, bought: now() }), "For 30 days you hear when it gets at least 5% cheaper.");
    const top = price.value ? price.valueAsNumber : 0, called = name?.value.trim();
    const next = text ? (called || "") + (top ? " under " + top : "") : plain({ ...o, top: top ? top.toFixed(2) : "", ...(nameless && called ? { item: called.slice(0, 120) + " · " + (STORE[place(nameless).split(":")[0]] || "") } : {}) });
    if (!useful(rule(next))) return note("That would fit everything. Add a word, or a discount of 30% or more.");
    if (same(next) === same(l)) { editing = null; return draw(); }
    if (lines.some(x => same(x) === same(next))) return note("Already on My list.");
    swap(l, next, "Changed.");
  };
  if (buys || paying) box.append(row);
  const more = el("div", "row acts");
  if (!paying) {
    more.append(press("Pause", () => swap(l, { ...o, hold: 1 }, "Paused. It waits at the end of your list.")));
    if (buys && !o.bought && o.kind !== "used" && !loose(rule(o))) more.append(press("Bought it", () => { const p = offers(l)[0]?.p; editing = { key: same(l), step: "paid", value: p ? { paid: p.toFixed(2) } : {} }; draw(); }));
    if (geminiKey) more.append(press("Ask Google", () => askGoogle(label(l)[0])));
    more.append(press("Remove", () => swap(l, null, "Removed."), "remove"));
  }
  more.append(press("Close", () => { editing = null; draw(); }));
  // Today's cheapest offer of each store, also above the limit.
  const shops = [...new Map(offers(l).reverse().map(d => [d.s + (d.seller && d.seller !== 1 ? "*" : ""), d])).values()].sort((a, b) => whole(a) - whole(b)).slice(0, 6), places = el("ul");
  for (const d of paying || loose(rule(o)) ? [] : shops) {
    const li = el("li"), t = terms(d);
    li.append(past(d.u, money(d.p) + " at " + d.s + (d.ship > 0 && !d.over ? ", " + t.ship : "") + (d.seller && d.seller !== 1 ? ", marketplace seller" : "") + (d.regular ? ", usually " + money(d.regular) : "")));
    places.append(li);
  }
  box.append(more, places);
  return box;
}
function drawLines(mine) {
  const typing = $("lines").contains(document.activeElement) && document.activeElement.tagName === "INPUT";
  const on = lines.filter(l => !resting(l)), off = lines.filter(resting);
  $("lines").replaceChildren(...on.map(l => {
    const li = el("li"), what = el("span"), [name, kind] = label(l), known = mine ? now_(l) : "", open = editing?.key === same(l);
    what.append(el("b", "", name), el("small", "", kind)); if (known) what.append(el("small", "now", known));
    li.append(what);
    if (!open) { const b = press("Edit", () => { editing = { key: same(l) }; draw(); }); b.setAttribute("aria-label", "Edit " + describe(l)); li.append(b); }
    else li.append(editor(l));
    return li;
  }));
  $("held").hidden = !off.length;
  $("heldCount").textContent = off.length ? "(" + off.length + ")" : "";
  $("resting").replaceChildren(...off.map(l => {
    const li = el("li");
    const what = el("span", "", ""), [name, kind] = label(l); what.append(el("b", "", name), el("small", "", l.hold ? "Paused. " + kind : kind));
    li.append(what, press("Resume", () => swap(l, plain({ ...l, hold: "", paid: "", bought: "" }), "On again.")), press("Remove", () => swap(l, null, "Removed."), "remove"));
    return li;
  }));
  if (typing) $("lines").querySelector("input")?.focus();
}
const set = x => {
  want = { ...want, ...x }; page = 0;
  write("deals.view", { k: want.k, kind, d: want.d, top: want.top, sort: want.sort, explicit: want.explicit, per: want.per, l: want.l });
  note(""); draw();
};
let kind = ["drop", "food", "used", "sale", "code"].includes(want.kind) ? want.kind : "drop";  // what Deals shows when one comes back to it
$("deals").onclick = () => { if (["mine", "set"].includes(want.k)) all("[data-k]").forEach(b => b.dataset.k === kind && b.click()); scrollTo(0, 0); };
const posts = k => k === "sale" || k === "code";
function clearFilters() { $("q").value = ""; set({ d: 0, explicit: false, group: "", shop: "", top: "", from: "", only: "", sort: posts(want.k) ? "at" : "best" }); }
all("[data-k]").forEach(b => b.onclick = () => {
  if (location.hash) history.replaceState(null, "", location.pathname);
  const k = b.dataset.k;
  if (k === want.k) return scrollTo(0, 0);
  const elsewhere = ["mine", "set"], keeps = elsewhere.includes(k) || (elsewhere.includes(want.k) && k === kind);  // Deals looks as it was left
  if (!elsewhere.includes(k)) kind = k;
  scrollTo(0, 0);
  set({ k, ...(keeps ? {} : { d: k === "drop" ? 20 : 0, explicit: false, sort: posts(k) ? "at" : "best", shop: "", from: "", only: "", group: "" }) });
});
all("[data-d]").forEach(b => b.onclick = () => set({ d: +b.dataset.d, explicit: true }));
for (const id of ["shop", "top", "sort", "from", "only"]) $(id).onchange = e => set({ [id]: e.target.value });
all("[data-l]").forEach(b => b.onclick = () => set({ l: b.dataset.l }));
$("per").onchange = e => set({ per: +e.target.value });
const turn = by => { page += by; draw(); $("head").scrollIntoView({ block: "start" }); };
$("prev").onclick = () => turn(-1); $("next").onclick = () => turn(1);
$("reset").onclick = clearFilters;
$("hidden").onclick = () => { showHidden = !showHidden; draw(); };
$("q").oninput = () => { page = 0; note(""); draw(); };
// From what was typed to a line of My list: { line, says, ask }. `says`: what will be looked for, in plain words. `ask`: a link that does not say what it is.
function read_(text, top, called) {
  const link = /https?:\/\/\S+|\b(?:www\.)?amazon\.ca\/\S+/i.exec(text)?.[0], exact = product(text), put = x => top ? { ...x, top: (+top).toFixed(2) } : x, upTo = cap => cap && cap !== Infinity ? " for " + money(+cap) + " or less" : "";
  if (exact) {
    const row_ = data.deals.find(d => d.u === exact || d.alias === exact || (place(exact) && d.place === place(exact))), name = (called || title(link || exact) || row_?.t || "").slice(0, 120), store = STORE[place(exact).split(":")[0]] || new URL(exact).hostname.replace(/^www\./, "");
    if (!name) return { ask: "This link doesn’t say what it is. Type its name too, then it can be found at every store.", line: put({ q: exact, kind: "drop" }) };
    const model = rule(core(name)).model.length > 0;
    return { line: put({ q: exact, kind: "drop", item: name + " · " + store }), says: "This exact item, at " + store + (model ? " and every other store that has it" : " only. With a model number it could be found at other stores too") + upTo(top) + "." };
  }
  let said = text.trim();
  if (link) {
    // What a store's app shares is often a short link with the name beside it.
    const beside = text.replace(link, " ").replace(/\b[a-z]+\.(?:ca|com)\b/gi, " ").replace(/\b(?:check (?:this|it) out|check out(?: this)?(?: product)?|i (?:found|saw) this|look at this|have a look|(?:on|at|from|via) (?:amazon|walmart|best ?buy|the \w+ app)(?:\.ca)?(?: canada)?)\b[:!,.]?/gi, " ").trim();
    const about = called || (beside.split(/\s+/).filter(w => w.length > 1).length > 1 ? beside : title(link));
    if (!about) return { ask: "This link doesn’t say what it is. Type its name, for example Levoit Core 300S." };
    said = core(about);
  }
  if (!said) return {};
  const own = rule(said), cap = top || own.cap, line = top ? priceless(said) + " under " + (+top).toString() : said, w = rule(line), name = tidy(words(said) || said);
  if (!useful(w)) return { says: "", line, all: true };
  return { line, says: (w.model.length ? "Exactly “" + name + "”, at every store" : "Any “" + name + "” on sale" + (w.min ? " at " + w.min + "% off or more" : "")) + upTo(cap) + "." + (link ? " That store can’t be read, so the others are searched." : "") };
}
// A typed search without its price.
const priceless = q => q.replace(/(?:\b(?:under|below|less than|at most|max|up to)|<=?)\s*\$?\s*\d+(?:[.,]\d+)*\s*(?:\$|dollars?\b|cad\b)?/gi, " ").replace(/\s+/g, " ").trim();
function plan() {
  const x = read_($("line").value, $("cap").value, $("called").value.trim());
  $("nameless").hidden = !x.ask && !$("called").value;
  $("plan").textContent = x.ask || x.says || ($("line").value.trim() ? "" : "“Air purifier” finds any on sale. “Levoit Core 300S” finds exactly that one.");
  return x;
}
for (const id of ["line", "cap", "called"]) $(id).oninput = plan;
const hears = () => !$("a-on") || $("a-on").checked;  // whether this profile's alerts are on
function add(x) {
  if (!useful(rule(x))) { $("count").hidden = false; return note("That would fit everything. Add a word, or a discount of 30% or more."); }
  if (same(x).length > 300) return note("That is too long. Type the name or the model number instead.");
  if (lines.some(y => describe(x) === describe(y) && y.id === x.id)) return note("Already on My list.");
  const was = lines;
  change([x, ...lines]);
  undo(hears() ? "Tracking. You’ll hear when there’s a good price." : "Added to My list.", was);
  return true;
}
const STORE = { "amazon.ca": "Amazon.ca", "bestbuy.ca": "Best Buy Canada", "walmart.ca": "Walmart Canada", "canadacomputers.com": "Canada Computers", "canadiantire.ca": "Canadian Tire", "homedepot.ca": "Home Depot Canada",
  "newegg.ca": "Newegg Canada", "staples.ca": "Staples Canada", "visions.ca": "Visions Electronics" };
$("save").onclick = () => { const x = product($("q").value) ? read_($("q").value, want.top, "").line : current(); if (x) add(x); };
$("add").onsubmit = e => {
  e.preventDefault();
  const x = plan();
  if (x.ask) return $("called").focus();  // the page asks for the name first
  if (x.line && add(x.line)) { for (const id of ["line", "cap", "called"]) $(id).value = ""; plan(); document.activeElement?.blur(); }  // the keyboard goes away, the list can be seen
};
function update(d) {
  ended_ = null;
  data = { at: d.at, past: Array.isArray(d.past) ? d.past : [], from: d.from || [], deals: [...d.deals, ...(d.codes || []).filter(x => !x.until || x.until * 1000 > Date.now())].map(index), watchRef: d.watchRef };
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
  if (shared && !$("line").value) $("line").value = shared;
  plan();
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
  const rev = revision, people = fetchPeople(), asked = /^#in=(.+)$/.exec(location.hash)?.[1];
  if (asked) history.replaceState(null, "", location.pathname);  // it is a password: not in the address bar any longer than needed
  let box;
  try { box = await fetchBox(); } catch { return door("The list can't be reached right now."); }
  const k = await kept();
  if (rev !== revision) return;
  if (!k) {
    door();
    if (asked) {
      let word = ""; try { word = decodeURIComponent(asked); } catch { /* not ours */ }
      $("password").value = word; $("keep").checked = true;
      // A new profile opens once the scanner at home has made it: until then the page tries again by itself.
      for (let i = 0; i < 24 && word && !$("door").hidden && $("password").value === word; i++) {
        await $("door").onsubmit({ preventDefault() {} });
        if (keys) return;
        $("password").value = word; $("no").textContent = "Your list is being set up. This page opens by itself in a few minutes.";
        await new Promise(r => setTimeout(r, 20000));
      }
    }
    return;
  }
  const d = await unlock(k.page, box).catch(() => null);
  if (rev !== revision) return;
  if (d) return enter(k, d, rev, await people);
  await forget(); door("The password was changed or the file is damaged. Please sign in again.");
})();
setInterval(look, 600000);
document.addEventListener("visibilitychange", look);
window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
