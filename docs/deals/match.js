"use strict";
// One matching engine for search, My list and the scheduled job. No external query service.
globalThis.DealSearch = (() => {
  const plain = s => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const tokens = s => plain(s).match(/[\p{L}\p{N}]+/gu) || [];
  const stem = w => {
    if (/ies$/.test(w)) return w.slice(0, -3) + "y";
    return w.length > 3 && /[^s]s$/.test(w) && !/\d/.test(w) ? w.slice(0, -1) : w;
  };
  const topics = {
    "Electronics": "tv television monitor projector laptop computer tablet phone smartphone iphone android ipad galaxy speaker soundbar headphone headset earbud airpod camera charger usb ssd gaming gpu rtx wifi router playstation xbox nintendo smartwatch bluetooth",
    "Tools & auto": "tool drill saw wrench driver socket ratchet hammer sander dewalt milwaukee ryobi compressor inflator tire truck automotive oil toolbox snowblower screwdriver grinder impact car mechanic",
    "Home & kitchen": "home kitchen kettle mixer blender coffee fridge oven appliance pan pot vacuum purifier filter fan pillow sheet mattress bed lamp rug chair table desk furniture cookware towel laundry humidifier airfryer refrigerator",
    "Outdoors & sports": "sport outdoor camping tent kayak hockey golf ski snowboard bike bicycle treadmill running fitness garden patio bbq grill mower hiking exercise",
    "Clothing & shoes": "clothing apparel shirt jacket pant jean sweater hoodie coat dress shoe sneaker boot sock glove sandal parka",
    "Toys & games": "toy lego doll puzzle plush playset rc hovercraft helicopter boardgame",
    "Pets": "pet dog cat kitten puppy litter kibble feline canine",
    "Food & household": "grocery cereal food snack chocolate milk butter cheese soda detergent tissue diaper paper cleaner soap",
    "Health & beauty": "health beauty skincare shampoo cream serum makeup vitamin toothbrush sunscreen hair fragrance razor"
  };
  const aliases = [
    ["tv", "television"], ["headphone", "headset", "earbud", "airpod"],
    ["laptop", "notebook"], ["fridge", "refrigerator"], ["bike", "bicycle"],
    ["phone", "smartphone", "iphone"], ["vacuum", "hoover"], ["bbq", "barbecue", "grill"],
    ["shoe", "sneaker"], ["pet", "dog", "cat", "puppy", "kitten"]
  ];
  const sets = Object.entries(topics).map(([name, terms]) => [name, new Set(terms.split(" "))]);
  const categories = [...Object.keys(topics), "Other"];
  const clean = s => plain(s).replace(/\b(?:wi-fi|air fryer|board game|best buy|sport chek|home depot|canada computers)\b/g, x => x.replace(/[- ]/g, ""));
  const category = title => {
    const t = tokens(clean(title.replace(/([a-z])([A-Z][a-z]{2,})/g, "$1 $2"))).map(stem);
    if (/\b(cat litter|dog food|cat food|pet supplies|litter box)\b/.test(clean(title))) return "Pets";
    if (/\b(rc |radio controlled |lego |toy )/.test(clean(title))) return "Toys & games";
    let best = "Other", score = 0;
    for (const [name, group] of sets) {
      const points = t.filter(x => group.has(x)).length;
      if (points > score) { best = name; score = points; }
    }
    return best;
  };
  const modelWords = s => (plain(s).match(/[a-z0-9]+(?:[-.][a-z0-9]+)+/g) || [])
    .filter(x => /\d/.test(x)).map(x => x.replace(/[-.]/g, ""));
  const index = d => {
    const text = [d.t, d.t.replace(/([a-z])([A-Z][a-z]{2,})/g, "$1 $2"), d.s, d.sku || "", d.c || ""].join(" ");
    const group = category(d.t);
    const terms = new Set([...tokens(text), ...tokens(clean(text)), ...modelWords(text), ...tokens(group)].map(stem));
    for (const [general, ...related] of aliases) {
      if (related.some(x => terms.has(x))) terms.add(general);
      if (related.length === 1 && terms.has(general)) terms.add(related[0]);
    }
    if (group === "Pets") terms.add("supply");
    // Camel cuts the middle out of a long Amazon name ("Mome...fe"): keep the two broken ends.
    const cut = [...plain(d.t).matchAll(/([\p{L}\p{N}]*)(?:\.{3}|…)([\p{L}\p{N}]*)/gu)].map(m => [m[1], m[2]]);
    // "Snowblower" and "snow blower", "air fryer" and "airfryer": neighbours also count as one word, but only as the whole word.
    const row = tokens(clean(d.t)), joined = new Set();
    for (let i = 1; i < row.length; i++) if (row[i - 1].length > 2 && row[i].length > 2 && !/\d/.test(row[i - 1] + row[i])) joined.add(stem(row[i - 1] + row[i]));
    return { ...d, group, terms, cut, joined };
  };

  function product(q) {
    const asin = q.match(/(?:^|\s|https?:\/\/)(?:www\.)?amazon\.ca\/(?:[^\s?]*\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})(?![A-Z0-9])/i);
    if (asin) return "https://www.amazon.ca/dp/" + asin[1].toUpperCase();
    const card = q.match(/^https:\/\/dealscanner\.ca\/deal\/[a-z0-9]+\/[A-Za-z0-9_.-]{1,96}(?=[?#\s]|$)/);
    if (card) return card[0];
    const sdm = q.match(/^https:\/\/www\.shoppersdrugmart\.ca\/[a-z0-9-]+\/p\/BB_(\d{8,14})(?=[?#\s]|$)/);
    if (sdm) {
      const codes = new URLSearchParams(q.split(/\s/)[0].split("#")[0].split("?").slice(1).join("?")).getAll("variantCode");
      return codes.some(code => code !== sdm[1]) ? "" : sdm[0] + "?variantCode=" + sdm[1];
    }
    // Accept clean Canadian item links as identifiers. The browser does not fetch them.
    const store = q.match(/^https:\/\/(?:www\.)?(?:walmart\.ca|homedepot\.ca|rona\.ca|shoppersdrugmart\.ca|bestbuy\.ca|canadacomputers\.com|newegg\.ca|costco\.ca|princessauto\.com|staples\.ca|sportchek\.ca|visions\.ca|londondrugs\.com)\/[A-Za-z0-9_.%~/-]+(?=[?#\s]|$)/i);
    return store && !store[0].includes("..") ? store[0] : "";
  }
  function rule(input) {
    const { q = "", id = "", group = "", shop = "", kind = "", top = "", off = 0 } =
      typeof input === "string" ? { q: input } : input;
    const exact = product(q);
    let s = clean(q).replace(/(\d),(\d{3})\b/g, "$1$2");
    let cap = top ? +top : Infinity, min = +off;
    s = s.replace(/(?:\b(?:under|below|less than|at most|max|up to)|<=?)\s*\$?\s*(\d+(?:\.\d{1,2})?)(?!\s*%|\d)\s*(?:\$|dollars?\b|cad\b)?/,
      (_, p) => { cap = Math.min(cap, +p); return " "; });
    s = s.replace(/(?:\b(?:at least|over|min)\s*)?\b(\d{1,2})\s*(?:%|percent\b)(?:\s*(?:off|or more)\b)?|\bhalf price\b/,
      (_, p) => { min = Math.max(min, +(p || 50)); return " "; });
    // "24 inch monitor" also has to find 24" and 24-in: the number is what counts.
    s = s.replace(/\b(\d{1,3}(?:\.\d+)?)\s*-?\s*(?:inch(?:es)?|in)\b/g, "$1 ");
    const no = [...s.matchAll(/(?:^|\s)-([\p{L}\p{N}]+)/gu)].map(x => stem(x[1]));
    s = s.replace(/(^|\s)-[\p{L}\p{N}]+/gu, " ");
    s = s.replace(/\b[a-z0-9]+(?:-[a-z0-9]+)+\b/g, w => /\d/.test(w) ? w.replace(/-/g, "") : w);
    const yes = tokens(s).filter(w => !["any", "anything", "everything", "a", "an", "the", "or", "and", "for"].includes(w)).map(stem);
    return { id, yes, no, group, shop, kind, cap, min, exact };
  }
  // Two letters are only enough when the search has other words that fit too ("laptop desk" is not "Laptop De...").
  const broken = (x, cut = [], least) => cut.some(([a, b]) => (a.length >= least && a.length < x.length && x.startsWith(a)) || (b.length > 2 && b.length < x.length && x.endsWith(b)));
  const useful = w => !!(w.id || w.exact || w.yes.length || w.group || w.shop || w.min >= 30);
  function fits(w, d) {
    if ((w.kind && w.kind !== d.k) || (w.group && w.group !== d.group) || (w.shop && w.shop !== d.s)) return false;
    if (!w.kind && !w.yes.length && d.k !== "drop") return false;
    if ((d.d || 0) < w.min || (w.cap !== Infinity && !(d.p <= w.cap))) return false;
    if (w.id) return w.id === d.id || w.id === d.alias || (w.exact && w.exact === d.alias);
    if (w.exact) return w.exact === d.u || w.exact === d.alias || w.exact === d.id;
    if (w.no.some(t => d.terms.has(t))) return false;
    const pair = i => d.terms.has(w.yes[i] + w.yes[i + 1]) || d.terms.has(stem(w.yes[i] + w.yes[i + 1]));
    return w.yes.every((x, i) => d.terms.has(x) || d.joined?.has(x) || (i + 1 < w.yes.length && pair(i)) || (i > 0 && pair(i - 1)) ||
      (x.length >= 4 && !/\d/.test(x) && ([...d.terms].some(y => y.startsWith(x)) || broken(x, d.cut, w.yes.length > 2 ? 2 : 3))));
  }
  // How good a price is, 0 to 100, from recorded prices only. No claim of a store and no AI goes in. Null while there are too few.
  // Tried on 57,363 grocery sales of 2026 (NOTES.md): cheaper again within 90 days at 80 and more 7 %, 65 up 12 %, 50 up 21 %, 30 up 37 %, below 59 %.
  const ramp = (x, points) => {
    const i = points.findIndex(p => x < p[0]);
    if (i === 0) return points[0][1];
    if (i < 0) return points.at(-1)[1];
    const [a, b] = [points[i - 1], points[i]];
    return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]);
  };
  const REGULAR = [[-0.2, 0], [0, 25], [0.1, 45], [0.25, 70], [0.5, 90], [0.7, 100]];  // against its ordinary price
  const SALE = [[-0.3, 5], [0, 55], [0.15, 78], [0.3, 92], [0.5, 100]];                // against what it costs when on sale
  function score(d) {
    const usual = d.regular ?? d.typical, known = d.regular != null;
    if (d.k !== "drop" || !(d.p > 0) || !(usual > 0)) return null;
    const over = d.least ? d.p / d.least - 1 : 0;
    const rest = over <= 0.01 ? (known ? 8 : 5) : -Math.min(known ? 30 : 25, (known ? 100 : 60) * over);
    return Math.round(Math.max(0, Math.min(100, ramp(1 - d.p / usual, known ? REGULAR : SALE) + rest)));
  }
  return { categories, index, rule, useful, fits, product, score };
})();
