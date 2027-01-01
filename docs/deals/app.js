"use strict";
// Shared matcher, text-only rendering. Passwords are used only by Web Crypto on this device.
const $ = id => document.getElementById(id), STEP = 40, all = s => document.querySelectorAll(s);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const read = (k, or) => { try { return JSON.parse(localStorage.getItem(k)) ?? or; } catch { return or; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };
const { categories, index, rule, useful, fits, product } = DealSearch;
const bytes = b => Uint8Array.from(atob(b), c => c.charCodeAt(0));
const b64 = b => btoa(Array.from(new Uint8Array(b), c => String.fromCharCode(c)).join(""));
const encode = s => new TextEncoder().encode(s);
const ROUNDS = 600000, WATCH = "deals.watch", DEVICE = "deals.signout";
// Where the locked list is: beside this page, or on the branch named in the published page (pi/export.py).
const FROM = document.querySelector('meta[name="deals-from"]')?.content || "";
let keys = null, revision = 0, reading = false, saving = Promise.resolve(), watchLocked = false;
async function keyFrom(password, salt) {
  const raw = await crypto.subtle.importKey("raw", encode(password.normalize("NFC").trim()), "PBKDF2", false, ["deriveKey"]);
  const derive = (s, uses) => crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: s, iterations: ROUNDS },
    raw, { name: "AES-GCM", length: 256 }, false, uses);
  const [page, watch] = await Promise.all([
    derive(Uint8Array.from(salt.match(/../g), x => parseInt(x, 16)), ["decrypt"]),
    derive(encode("watch:" + salt), ["encrypt", "decrypt"])
  ]);
  return { page, watch, salt };
}
function valid(box) {
  return box && box.v === 1 && box.n === ROUNDS && typeof box.salt === "string" && /^[a-f0-9]{32}$/.test(box.salt) &&
    typeof box.iv === "string" && /^[A-Za-z0-9+/]{16}$/.test(box.iv) &&
    typeof box.d === "string" && box.d.length >= 24 && box.d.length <= 16000000;
}
async function unlock(k, box) {
  if (!valid(box)) throw Error("Invalid file");
  const text = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(box.iv) }, k, bytes(box.d));
  return JSON.parse(new TextDecoder().decode(text));
}
async function fetchBox() {
  const r = await fetch(FROM + "deals.json?t=" + Date.now(), { cache: "no-store", redirect: "error" });
  if (!r.ok) throw Error();
  const box = await r.json();
  if (!valid(box)) throw Error();
  return box;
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
  for (const id of ["lines", "list", "foot", "notice", "feedStatus", "count", "when"]) $(id).replaceChildren();
  for (const id of ["line", "q", "password"]) $(id).value = "";
  $("shop").replaceChildren(new Option("All stores", ""));
  $("sync").textContent = ""; $("mine").textContent = "My list"; $("keep").checked = false;
  door(why);
}
function persist() {
  const current = keys, text = JSON.stringify(lines);
  saving = saving.then(async () => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const d = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, current.watch, encode(text));
    const box = { v: 1, salt: current.salt, n: ROUNDS, iv: b64(iv), d: b64(d) };
    if (!write(WATCH, box)) throw Error();
    localStorage.removeItem("deals.list");
    if (current === keys) syncStatus(box);
    return box;
  }).catch(() => { note("Couldn’t save on this device. Keep this page open."); return null; });
}
function syncStatus(box) {
  $("sync").textContent = !data.watchRef ? "No list linked" :
    (box && box.iv === data.watchRef ? "List linked" : "Different copy linked");
}
function change(next) {
  if (watchLocked) return note("A different password protects your earlier list. See password changes in the README.");
  if (next.length > 100 || encode(JSON.stringify(next)).length > 30000) return note("List full. Remove a search before adding another.");
  lines = next; persist(); draw();
  note(data.watchRef ? "Saved here. Copy again to update phone alerts." : "Saved on this device. Set up alerts in My list.");
}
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
  return 100 * Math.max(0, (reference - d.p) / reference) * Math.log2(1 + Math.max(0, reference - d.p)) * (d.least ? 0.5 : 1);
};
function past(url, text) { const a = el("a", "past", text); a.href = url; a.target = "_blank"; a.rel = "noopener noreferrer"; return a; }
// Manual second opinions. Never send an item identifier or search to the tracker automatically.
const trackers = new Map([
  ["Home Depot Canada", "home-depot"], ["RONA", "rona"], ["Princess Auto", "princess-auto"], ["Staples Canada", "staples"],
  ["Sport Chek", "sport-chek"], ["Visions Electronics", "visions"], ["Walmart Canada", "walmart"],
  ["Best Buy Canada", "best-buy"], ["Canada Computers", "canada-computers"], ["Costco Canada", "costco"]
].map(([name, slug]) => [name, ["ShelfAware", "https://shelfaware.ca/retailers/" + slug]]));
trackers.set("Newegg Canada", ["Lowvyn", "https://lowvyn.com/"]);
trackers.set("Shoppers Drug Mart", ["Price Dropper", "https://www.pricedropper.ca/retailer/shoppersdrugmart"]);
trackers.set("London Drugs", ["Price Dropper", "https://www.pricedropper.ca/retailer/london-drugs"]);
const day = t => new Date(t * 1000).toLocaleDateString("en-CA", { timeZone: "America/Toronto", month: "short", day: "numeric" });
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
  const usual = d.regular ?? d.typical;
  const highlight = d.d >= 50 && !d.least && usual && d.p <= usual / 2;  // only with prices of our own to back it
  const li = el("li"), a = el("a"), off = el("span", "off" + (highlight ? " big" : "")), r = el("span"), about = el("div", "about");
  a.href = /^https:\/\//.test(d.u) ? d.u : "#"; a.target = "_blank"; a.rel = "noopener noreferrer";
  if (d.k === "sale") off.append(el("small", "", d.d ? "up to" : ""), d.d ? d.d + "%" : "Sale");
  else {
    if (d.via || d.basis) off.append(el("small", "", d.basis || "listed"));
    if (d.d) off.append(d.d + "%");
    else off.append(el("small", "", d.origin?.includes("flyer") || d.origin === "Flyer" ? "Flyer" : "Price"));
  }
  r.append(el("span", "name", d.t));
  if (d.p) {
    const p = el("div", "price", money(d.p)); if (d.w) p.append(el("s", "", money(d.w))); r.append(p);
    if (d.regular) {
      const gap = Math.round(100 * (d.regular - d.p)) / 100;
      const label = gap ? money(Math.abs(gap)) + (gap > 0 ? " below" : " above") : "Same as";
      r.append(el("span", "estimate" + (gap <= 0 ? " warn" : ""), label + " the usual observed price of " + money(d.regular)));
    } else if (d.direct && !d.least) {
      r.append(el("span", "estimate", "Building price history"));
    } else if (d.typical) {
      const diff = Math.round(100 * (d.typical - d.p)) / 100;
      r.append(el("span", "estimate" + (diff <= 0 ? " warn" : ""), (diff === 0 ? "Same as" : money(Math.abs(diff)) + (diff > 0 ? " below" : " above")) +
        " the typical deal price of " + money(d.typical)));
    } else if (d.k === "drop" && !d.least) r.append(el("span", "estimate", "Too little history to judge"));
  }
  if (d.since && d.at - d.since >= 7 * 86400) about.append(el("b", "", "Lowest seen on this feed since " + new Date(d.since * 1000).toLocaleDateString("en-CA")), " · ");
  if (d.least) about.append(el("b", "was", "Has been " + money(d.least)), " · ");
  if (before && d.first > before) about.append(el("b", "", "New"), " · ");
  about.append([d.s, d.origin, d.checked ? "checked " + ago(d.checked) : ago(d.at), d.via ? "via " + d.via : "", d.ad ? "sponsored post" : "", want.sort === "group" ? d.group : ""].filter(Boolean).join(" · "));
  r.append(about); a.append(off, r); li.append(a);
  if (/^https:\/\/ca\.camelcamelcamel\.com\/product\//.test(d.h)) li.append(past(d.h, "Price history"));
  const tracker = (d.via || d.direct) && trackers.get(d.s);
  if (d.k === "drop" && (d.direct || product(d.u) === d.u)) {
    const details = el("details"); details.dataset.key = d.id || d.u;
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
      const watch = { q: d.u, id: d.id, item: d.t.slice(0, 120) + " · " + d.s, kind: "drop", top: amount.valueAsNumber.toFixed(2) };
      change([watch, ...lines.filter(x => x !== saved)]);
    };
    details.append(form);

    if (d.direct) details.append(el("p", "hint", "Store code " + d.sku + (d.regular ? " · Median on " + d.days + " earlier non-sale dates in 90 days." : " · Only prices this scanner saw.")));
    for (const [days, low] of Object.entries(d.lows || {}))
      details.append(el("p", "hint", "Earlier low in " + days + " days · " + money(low)));
    if (d.typical) details.append(el("p", "hint", "Typical is the median of deals on " + d.days + " earlier dates in the last 90 days. Regular prices may differ."));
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
// The scanner works 6 am to 10:37 pm Toronto. Say so when it has gone quiet.
function quiet(now = Date.now()) {
  const hour = +new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", hour: "numeric", hourCycle: "h23" }).format(now);
  return data.at && hour >= 7 && hour <= 22 && now / 1000 - data.at > 75 * 60 ? "No new list for a while (last one " + ago(data.at) + "). The scanner may be off. " : "";
}
function draw() {
  const was = opened();
  const mine = want.k === "mine", code = want.k === "code", sale = want.k === "sale" || code, query = rule(current());
  const wishes = lines.map(rule).filter(useful);
  const item = mine ? "" : query.exact;
  const onList = data.deals.filter(d => wishes.some(w => fits(w, d)));
  const hit = mine ? onList : data.deals.filter(d => fits(query, d));
  const by = { best: (a, b) => worth(b) - worth(a), at: (a, b) => b.at - a.at, d: (a, b) => (b.d || 0) - (a.d || 0),
    saving: (a, b) => savingOf(b) - savingOf(a), p: (a, b) => a.p - b.p, group: (a, b) => a.group.localeCompare(b.group) }[mine ? "best" : want.sort];
  hit.sort((a, b) => (by && by(a, b)) || b.at - a.at);
  all("[data-k]").forEach(b => b.setAttribute("aria-pressed", b.dataset.k === want.k));
  all("[data-d]").forEach(b => b.setAttribute("aria-pressed", +b.dataset.d === minimum()));
  $("mine").textContent = "My list" + (onList.length ? " (" + onList.length + ")" : "");
  $("filters").hidden = mine; $("add").hidden = !mine;
  $("priceFilter").hidden = sale;
  for (const opt of $("sort").options) opt.disabled = opt.hidden = sale && ["p", "saving"].includes(opt.value);
  for (const id of ["group", "shop", "sort", "top"]) $(id).value = want[id];
  $("summary").textContent = [want.group, want.shop, minimum() ? minimum() + "%+" : "", !sale && want.top ? "≤ $" + want.top : "",
    want.sort === "best" ? "" : $("sort").selectedOptions[0]?.text].filter(Boolean).join(" · ");
  $("save").disabled = !useful(query);
  $("lines").replaceChildren(...lines.map((l, i) => {
    const li = el("li"), x = el("button", "", "Remove");
    x.type = "button"; x.setAttribute("aria-label", "Remove " + describe(l));
    x.onclick = () => change(lines.filter((_, j) => j !== i));
    li.append(el("span", "", describe(l)), x); return li;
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
  const issues = data.from.filter(f => f.why);
  $("feedStatus").textContent = quiet() + (issues.length ? "Some prices may be stale. See source status below." : "");
  $("foot").replaceChildren(el("p", "", "Prices include only items checked here. Listed discounts use the advertised comparison. Observed discounts use earlier non-sale prices. DealScanner.ca listings are delayed. Confirm price and stock at the store."), coverage,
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
async function enter(k, d, rev) {
  const box = read(WATCH, null);
  const list = box ? await unlock(k.watch, box).catch(() => null) : read("deals.list", []);
  if (rev !== revision) return;
  keys = k;
  watchLocked = !Array.isArray(list);
  lines = watchLocked ? [] : list;
  saving = Promise.resolve(watchLocked ? null : box);
  if (watchLocked) note("An older list is still locked. See password changes in the README.");
  if (!box && lines.length) persist();
  update(d);
  $("door").hidden = true; $("in").hidden = false; $("password").value = "";
}
$("door").onsubmit = async e => {
  e.preventDefault();
  const rev = ++revision;
  $("open").disabled = true; $("no").textContent = "";
  try {
    const box = await fetchBox();
    const k = await keyFrom($("password").value, box.salt), d = await unlock(k.page, box).catch(() => null);
    if (rev !== revision) return;
    if (!d) { $("no").textContent = "That password doesn't open it."; return; }
    if ($("keep").checked) await store("readwrite", s => s.put(k, "key")).catch(() => note("This browser couldn’t remember your sign-in."));
    else await forget();
    await enter(k, d, rev);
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
    else if (d.at >= data.at) update(d);
  } catch { $("feedStatus").textContent = "Couldn’t refresh. Showing the last downloaded list."; }
  finally { reading = false; }
}
(async () => {
  const rev = revision;
  let box;
  try { box = await fetchBox(); } catch { return door("The list can't be reached right now."); }
  const k = await kept();
  if (rev !== revision) return;
  if (!k) return door();
  const d = await unlock(k.page, box).catch(() => null);
  if (rev !== revision) return;
  if (d) return enter(k, d, rev);
  await forget(); door("The password was changed or the file is damaged. Please sign in again.");
})();
setInterval(look, 600000);
document.addEventListener("visibilitychange", look);
window.addEventListener("pageshow", e => { if (e.persisted) location.reload(); });
