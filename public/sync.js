"use strict";
// One way of putting saved lists together, for the page and for the scanner. A list is { search as text: when }, and a minus
// before the time means "removed then". The newest word on each search wins, so it does not matter which device was offline,
// in which order the changes arrive, or whether one arrives twice.
globalThis.DealSync = (() => {
  const FIELDS = ["q", "id", "item", "group", "shop", "kind", "top", "off", "from", "hold", "paid", "bought"];
  const MOST = 100, TEXT = 300, GONE = 180 * 86400;  // searches in a list, letters in one, how long a removal is remembered
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // The same search always gives the same text, so two devices that save it do not make two of it.
  function key(x) {
    if (typeof x === "string") return JSON.stringify(x);
    const out = {};
    for (const f of FIELDS) if (own(x, f) && x[f] !== "" && x[f] !== 0 && x[f] != null) out[f] = x[f];
    return JSON.stringify(out);
  }
  function good(text) {
    try {
      const x = JSON.parse(text);
      if (typeof x === "string") return x.length > 0 && x.length <= TEXT && key(x) === text;
      return !!x && typeof x === "object" && !Array.isArray(x) && key(x) === text && text.length > 2 &&
        Object.values(x).every(v => typeof v === "string" ? v.length <= TEXT : Number.isFinite(v));
    } catch { return false; }
  }
  const beats = (a, b) => b === undefined || Math.abs(a) > Math.abs(b) || (a === -b && a < 0);
  function merge(a, b) {
    const out = { ...a };
    for (const [k, at] of Object.entries(b)) if (beats(at, own(out, k) ? out[k] : undefined)) out[k] = at;
    return out;
  }
  // Does a know something that b does not?
  const newer = (a, b) => Object.entries(a).some(([k, at]) => beats(at, own(b, k) ? b[k] : undefined));
  const live = list => Object.entries(list).filter(([, at]) => at > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([k]) => JSON.parse(k));
  // What is looked for right now. `hold`: paused. `bought`, `paid`: for 30 days only a price at least 5% below what was paid counts.
  const KEEP = 30 * 86400;
  const wanted = (lines, now) => lines.flatMap(x => {
    if (typeof x === "string") return [x];
    if (x.hold || (x.bought && now - x.bought > KEEP)) return [];
    return [x.bought ? { ...x, off: "", kind: "drop", top: (0.95 * x.paid).toFixed(2) } : x];
  });
  // The list after the page shows `next`: what is missing there has been removed, what is new has been added.
  function put(list, next, now) {
    const out = { ...list }, want = new Set(next.map(key));
    const at = k => Math.max(now, Math.abs(own(out, k) ? out[k] : 0) + 1);
    for (const k of Object.keys(out)) if (out[k] > 0 && !want.has(k)) out[k] = -at(k);
    // What is new comes after everything before it, also within the same second, so the newest stands on top.
    let last = Object.values(out).reduce((m, t) => Math.max(m, Math.abs(t)), now - 1);
    for (const k of [...want].reverse()) if (!(own(out, k) && out[k] > 0)) out[k] = ++last;
    return out;
  }
  // A list from before this existed has an order, newest first, and no times. Any device makes the same of it.
  const old = lines => Object.fromEntries(lines.map((x, i) => [key(x), lines.length - i]));
  // What the scanner takes from a message, and what it keeps.
  function clean(list, now) {
    if (!list || typeof list !== "object" || Array.isArray(list)) return {};
    const rows = Object.entries(list).filter(([k, at]) => Number.isSafeInteger(at) && at !== 0 && Math.abs(at) < now + 86400 && good(k) && (at > 0 || now + at < GONE));
    const newest = (a, b) => Math.abs(b[1]) - Math.abs(a[1]) || (a[0] < b[0] ? -1 : 1);  // the same cut everywhere
    return Object.fromEntries([...rows.filter(r => r[1] > 0).sort(newest).slice(0, MOST), ...rows.filter(r => r[1] < 0).sort(newest).slice(0, 2 * MOST)]);
  }
  // Other things a profile keeps, each as [when, what]: the newer one counts, and of two at the same time always the same one.
  const wins = (a, b) => b === undefined || a[0] > b[0] || (a[0] === b[0] && JSON.stringify(a[1]) > JSON.stringify(b[1]));
  function join(a, b) {
    const out = { ...a };
    for (const [k, v] of Object.entries(b || {})) if (wins(v, own(out, k) ? out[k] : undefined)) out[k] = v;
    return out;
  }
  const ahead = (a, b) => Object.entries(a || {}).some(([k, v]) => wins(v, b && own(b, k) ? b[k] : undefined));
  return { key, good, merge, newer, live, wanted, put, old, clean, join, ahead, MOST };
})();
