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
  const clean = s => plain(s).replace(/\bair ?fry(?:ing)?\b/g, "air fryer").replace(/\b(?:wi-fi|air fryer|board game|best buy|sport chek|home depot|canada computers)\b/g, x => x.replace(/[- ]/g, ""));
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
    if (d.used) terms.add("used");  // some stores say it only in the address
    // Camel cuts the middle out of a long Amazon name ("Mome...fe"): keep the two broken ends.
    const cut = [...plain(d.t).matchAll(/([\p{L}\p{N}]*)(?:\.{3}|…)([\p{L}\p{N}]*)/gu)].map(m => [m[1], m[2]]);
    // "Snowblower" and "snow blower", "air fryer" and "airfryer": neighbours also count as one word, but only as the whole word.
    const row = tokens(clean(d.t)), joined = new Set();
    for (let i = 1; i < row.length; i++) if (row[i - 1].length > 2 && row[i].length > 2 && !/\d/.test(row[i - 1] + row[i])) joined.add(stem(row[i - 1] + row[i]));
    return { ...d, group, terms, cut, joined, place: place(d.u) };
  };

  // A store writes the address of one item in many ways. Its number there is always the same: "bestbuy.ca:17630645". Empty if it has none we know.
  const NUMBER = { "amazon.ca": /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?![A-Z0-9])/i, "bestbuy.ca": /\/product\/(?:[^/]+\/)*(\d{6,})$/, "walmart.ca": /\/ip\/(?:[^/]+\/)*([a-z0-9]{6,})$/i,
    "canadacomputers.com": /\/[^/]+\/(\d+)\/[^/]+$/, "canadiantire.ca": /-(\d{7})p?$/i, "homedepot.ca": /\/product\/(?:[^/]+\/)*(\d{6,})$/, "newegg.ca": /\/p\/(?:[^/]+\/)*([a-z0-9-]{6,})$/i,
    "staples.ca": /\/products\/(\d{4,})/, "visions.ca": /\/(\d{5,})$/ };
  function place(url) {
    const m = /^https:\/\/(?:www\.)?([a-z0-9.-]+)(\/[^?#\s]*)/i.exec(url || ""), host = m?.[1].toLowerCase();
    const n = m && Object.hasOwn(NUMBER, host) ? NUMBER[host].exec(m[2].replace(/\/+$/, "").replace(/\.html?$/i, "")) : null;
    return n ? host + ":" + n[1].toLowerCase() : "";
  }
  // The item's name as it stands in its address: "sony wh 1000xm5 wireless headphones". Empty if there is none.
  function title(url) {
    const path = /^https?:\/\/[^/?#\s]+\/([^?#\s]*)/i.exec(url || "")?.[1] || "";
    const parts = path.split("/").map(x => { try { return decodeURIComponent(x); } catch { return x; } }).map(x => x.replace(/\.html?$/i, "").replace(/-\d{7}p$/i, ""));
    const named = parts.map(x => x.split(/[-_+\s]+/).filter(Boolean)).filter(x => x.length > 1 && x.filter(y => /[a-z]{3}/i.test(y)).length);
    return (named.sort((a, b) => b.length - a.length)[0] || []).slice(0, 14).join(" ").toLowerCase();
  }
  // Letters and digits together, or a long number: a model. "120v", "500ml", "4k" and "7-in-1" are not.
  const UNIT = /^\d+(?:mm|cm|m|in|inch|ft|oz|ml|l|g|kg|lbs?|w|v|k|hz|[gm]hz|[gmt]b|mah|p|pcs?|pk|pack|ct|count|x|st|nd|rd|th|psi|qt|btu|hp|piece|pieces|sheets|rolls|in\d+)$/;
  const isModel = t => t.length >= 4 && /\d/.test(t) && (/[a-z]/.test(t) ? !UNIT.test(t) : t.length >= 5);
  // What to search another store for: the maker and the model. Without a model its first words.
  function core(name) {
    const t = plain(name).replace(/\([^)]*\)/g, " ").match(/[a-z0-9][a-z0-9.'-]*/g) || [], i = t.findIndex(x => isModel(x.replace(/[-.']/g, "")));
    if (i < 0) return t.filter(x => x.length > 1 && !["the", "and", "for", "with", "of", "qt", "oz", "ml", "lb", "lbs", "kg", "cm", "mm", "in", "ft", "pack", "pcs", "ct"].includes(x)).slice(0, 5).join(" ");
    return [...new Set([t[0], i > 1 && /^[a-z]{1,3}$/.test(t[i - 1]) ? t[i - 1] : "", t[i]])].filter(Boolean).join(" ");
  }
  // "Case for Sony WH-1000XM5" has all the words, and is not the headphones. Only asked when somebody looks for a model.
  const PART = /\b(?:cases?|covers?|skins?|sleeves?|pouch|straps?|screen protectors?|protectors?|ear ?(?:pads?|tips?)|cushions?|chargers?|cables?|cords?|adapters?|docks?|stands?(?! mixer)|mounts?|brackets?|holders?|filters?|batter(?:y|ies)|remotes?)\b/;
  function accessory(text, models) {
    const t = plain(text).split(/\b(?:with|includ\w*|plus)\b|\bw\//)[0];
    const at = models.map(m => t.search(new RegExp(m.split("").join("[-. ]?")))).filter(i => i >= 0), before = at.length ? t.slice(0, Math.min(...at)) : t;
    return /\b(?:replacement|compatible|aftermarket)\b/.test(t) || /\b(?:for|fits?)(?:\s+\S+){0,4}\s*$/.test(before) || PART.test(before);
  }

  // "Air purifier" is not "Replacement filter for air purifiers", "laptop" not "laptop stand". Only asked when somebody looks for a kind of thing.
  const EXTRA = "(?:filters?|liners?|refills?|covers?|cases?|sleeves?|skins?|straps?|chargers?|cables?|cords?|adapters?|stands?|mounts?|brackets?|holders?|batter(?:y|ies)|remotes?|accessor(?:y|ies)|parts?|bags?|baskets?|racks?|hoses?|heads?|attachments?|cookbooks?|protectors?|cartridges?|toners?|inks?|pads?|blades?|belts?|controllers?|keyboards?)";
  const extra = new RegExp("\\b" + EXTRA + "\\b");
  function spare(text, words) {
    const t = plain(text).split(/\b(?:with|includ\w*|plus)\b|\bw\//)[0], cutAt = t.search(/\b(?:for|fits?)\b/), head = cutAt > 0 ? t.slice(0, cutAt) : t;
    if (/\b(?:replacement|compatible|aftermarket|spare|refills?)\b/.test(t)) return true;
    const said = tokens(clean(head)).map(stem), last = words[words.length - 1];
    if (cutAt > 0 && !words.some(w => said.includes(w))) return true;
    return new RegExp("\\b" + last + "(?:e?s)?(?: [a-z]+)? " + EXTRA + "\\b(?! (?:set|kit|combo))").test(clean(head).replace(/[^a-z0-9 ]+/g, " ").replace(/ +/g, " "));
  }

  // ---- what a pack really costs: per 100 g and pound, per 100 mL, per 100 sheets, for each one ----
  // Read from the item's name. Nothing is guessed: no size in the name, no unit price. Only for what is used up: a 5.7 L air fryer is not bought by the litre.
  const LASTS = /\b(?:air ?fryer|fryer|kettle|cooker|pressure|blender|mixer|bottle set|water bottle|tumbler|thermos|cooler|bin|bins|container|containers|vacuum|purifier|humidifier|dehumidifier|diffuser|pots?|pans?|cookware|tank|backpack|luggage|dumbbells?|kettlebells?|weights?|scale|freezer|fridge|refrigerator|washer|heater|dispenser|jug|pitcher|canister|mugs?|cups? set|pump|compressor|generator|mower|tv|monitor|laptop|tent|bag chair|mattress|topper|rack|shelf|shelves|cart|oven|microwave|toaster|maker|machine|jacket|boots?|shoes?|socks?|shirts?|toy|lego|puzzle|cards?|screws?|drill|bits?|cable|charger|blanket)\b/;
  const SHEETS = /\b(?:toilet (?:paper|tissue)|bathroom tissue|bath tissue|paper towels?|facial tissues?|tissues?|napkins?|paper hankies)\b/;
  const EACH = "(?:pods?|pacs|tabs|tablets?|caplets?|capsules?|softgels?|gummies|diapers?|training pants|pull-ups|pads|liners|tampons|wipes|tea ?bags|k-?cups?|bags|batter(?:y|ies)|blades|cartridges|eggs|bars|sachets|packets|strips|cans|bottles|pouches|sheets|loads|washes)";
  const WEIGHT = { kg: 1000, kilo: 1000, g: 1, gram: 1, lb: 453.592, pound: 453.592, oz: 28.3495, ounce: 28.3495 }, VOLUME = { ml: 1, millilitre: 1, milliliter: 1, l: 1000, litre: 1000, liter: 1000, "fl oz": 29.5735, gal: 3785.41, gallon: 3785.41 };
  const MEASURE = "(\\d+(?:\\.\\d+)?)[ -]?(kg|kilo|g|gram|lb|pound|fl\\.? ?oz|oz|ounce|ml|millilitre|milliliter|l|litre|liter|gal|gallon)s?\\b";
  function size(title) {
    const t = plain(title).replace(/(\d),(\d{3})\b/g, "$1$2").replace(/(\d),(\d)(?= ?(?:kg|g|l|ml)\b)/g, "$1.$2").replace(/×/g, "x").replace(/fl\.? ?oz/g, "fl oz");
    const num = r => { const m = r.exec(t); return m ? +m[1] : 0; };
    if (SHEETS.test(t)) {
      // "12 mega rolls = 48 regular rolls": only what is really in the pack counts.
      const real = t.replace(/(?:=|\bequals?\b|\bequal to\b)[^,;()|]*/g, " "), get = r => { const m = r.exec(real); return m ? +m[1] : 0; };
      const rolls = get(/\b(\d+) ?(?:[a-z+-]+ ){0,3}(?:rolls?|boxes|box)\b/) || get(/\bpack of (\d+)\b/) || get(/\b(\d+)[ -]?(?:pack|pk|count|ct)\b/) || 1;
      const sheets = get(/\b(\d+) ?(?:[a-z0-9]-?ply )?(?:sheets?|tissues|napkins)\b/), ply = get(/\b(\d)[ -]?ply\b/);
      if (!sheets) return { kind: "sheet", n: 0, rolls, ply };
      const total = /\b(?:total|in all)\b/.test(real) || (/napkin/.test(t) && rolls === 1) || sheets > 1500 ? sheets : rolls * sheets;
      return { kind: "sheet", n: total, ply };
    }
    if (LASTS.test(t)) return null;
    const unit = u => u.replace(/s$/, ""), many = new RegExp("\\b(\\d+) ?x ?" + MEASURE).exec(t), one = new RegExp("\\b" + MEASURE).exec(t);
    const found = many ? [+many[1], +many[2], unit(many[3])] : one ? [num(/\bpack of (\d+)\b/) || num(/\b(\d+)[ -]?(?:pack|pk|count|ct|cans|bottles|pouches|boxes|bags)\b/) || 1, +one[1], unit(one[2])] : null;
    if (found && found[1] > 0) {
      const g = WEIGHT[found[2]], ml = VOLUME[found[2]], n = found[0] * found[1] * (g || ml || 0);
      if (n >= 5 && n <= 60000) return { kind: g ? "g" : "ml", n };
    }
    const count = num(new RegExp("\\b(\\d+)[ -]?(?:[a-z]+ ){0,2}" + EACH + "\\b")) || (new RegExp("\\b" + EACH + "\\b").test(t) ? num(/\b(\d+)[ -]?(?:count|ct|pack|pk|pcs|pieces)\b/) || num(/\bpack of (\d+)\b/) : 0);
    return count > 1 && count <= 5000 ? { kind: "each", n: count } : null;
  }
  // { kind, value, text }: `value` compares within one kind. `missing`: paper whose name does not say how many sheets.
  function unit(d) {
    if (d.k !== "drop" || !(d.p > 0)) return null;
    const s = size(d.t);
    if (!s) return null;
    if (!s.n) return { kind: s.kind, missing: true, text: "The name doesn’t say how many sheets, so it can’t be compared" };
    const per = n => d.p / s.n * n, say = x => x < 0.995 ? (100 * x).toFixed(x < 0.1 ? 1 : 0) + "¢" : dollars(x);
    const text = { g: () => (per(100) < 0.5 ? dollars(per(1000)) + "/kg" : dollars(per(100)) + "/100 g") + " (" + dollars(per(453.592)) + "/lb)", ml: () => per(100) < 0.5 ? dollars(per(1000)) + "/L" : dollars(per(100)) + "/100 mL",
      sheet: () => say(per(100)) + "/100 sheets" + (s.ply ? ", " + s.ply + "-ply" : ""), each: () => say(per(1)) + " each" }[s.kind]();
    return { kind: s.kind, value: per(1), text };
  }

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
    const store = q.match(/^https:\/\/(?:www\.)?(?:walmart\.ca|homedepot\.ca|rona\.ca|shoppersdrugmart\.ca|bestbuy\.ca|canadacomputers\.com|newegg\.ca|costco\.ca|princessauto\.com|staples\.ca|sportchek\.ca|visions\.ca|londondrugs\.com|canadiantire\.ca|indigo\.ca|mastermindtoys\.com)\/[A-Za-z0-9_.%~/-]+(?=[?#\s]|$)/i);
    return store && !store[0].includes("..") ? store[0] : "";
  }
  function rule(input) {
    const { q = "", id = "", group = "", shop = "", kind = "", top = "", off = 0, from = "" } =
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
    return { id, yes, no, group, shop, kind, cap, min, exact, from, place: place(exact), part: PART.test(s) || extra.test(s), model: exact || PART.test(s) ? [] : yes.filter(isModel) };
  }
  // Two letters are only enough when the search has other words that fit too ("laptop desk" is not "Laptop De...").
  const broken = (x, cut = [], least) => cut.some(([a, b]) => (a.length >= least && a.length < x.length && x.startsWith(a)) || (b.length > 2 && b.length < x.length && x.endsWith(b)));
  // A kind of thing ("air purifier under 150") on My list means: on sale. One particular thing counts at any price.
  const loose = w => !w.exact && !w.id && !w.model.length && w.kind !== "used";
  const offered = (w, d) => !loose(w) || d.k !== "drop" || !!d.used || d.d > 0 || d.fell > d.p || d.regular > d.p;
  // The price with its shipping, as far as that is known to come on top.
  const whole = d => d.p + (d.ship > 0 && !d.over ? d.ship : 0);
  const useful = w => !!(w.id || w.exact || w.yes.length || w.group || w.shop || w.min >= 30);
  function fits(w, d) {
    // "drop" means new items. What is not new has a place of its own, but a search for one particular thing finds it in either.
    const kind = d.k === "drop" && d.used ? "used" : d.k;
    if ((w.kind && w.kind !== kind && !(w.kind === d.k && (w.id || w.exact))) || (w.group && w.group !== d.group) || (w.shop && w.shop !== d.s)) return false;
    if (!w.kind && !w.yes.length && d.k !== "drop") return false;
    if (w.from && (d.k !== "drop" || w.from !== (!d.seller ? "" : d.seller === 1 ? "store" : "market"))) return false;
    if ((d.d || 0) < w.min || (w.cap !== Infinity && !(whole(d) <= w.cap))) return false;
    const same = !!w.place && !!d.same?.includes(w.place) && (!d.used || w.kind !== "drop");  // found at another store by its model (track.py)
    if (w.id) return same || w.id === d.id || w.id === d.alias || (w.exact && w.exact === d.alias);
    if (w.exact) return same || w.exact === d.u || w.exact === d.alias || w.exact === d.id || (!!w.place && w.place === d.place);
    if (w.no.some(t => d.terms.has(t)) || (w.model.length && accessory(d.t, w.model))) return false;
    if (d.k === "drop" && w.yes.length && !w.model.length && !w.part && spare(d.t, w.yes)) return false;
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
  // Who sells an item and what it costs to have it sent, in words (scanner.py, terms). What nobody has said is called not known.
  // `extra` is what comes on top of the price, or may come.
  const dollars = x => "$" + x.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function terms(d) {
    if (d.k !== "drop" || !(d.p > 0)) return { seller: "", ship: "", extra: false };
    const own = d.seller === 1, market = !!d.seller && !own;
    const seller = own ? "Sold by the store itself" : market ? "Marketplace seller" + (typeof d.seller === "string" ? ": " + d.seller : "") : "Seller not known";
    const from = d.over ? ", free over $" + d.over + (d.s === "Amazon.ca" ? " or with Prime" : "") : "";
    const ship = d.ship === 0 ? "free shipping" : d.ship > 0 ? "+ " + dollars(d.ship) + " shipping" + from : d.over ? "plus shipping" + from : market ? "shipping set by the seller" : "shipping not known";
    return { seller, ship: ship + (d.over && !own ? ", if the store itself sells it" : ""), extra: d.ship !== 0 };
  }
  // What a saved search asks a store for: its words without the price, the percentage and what it leaves out.
  const words = q => q.replace(/(?:\b(?:under|below|less than|at most|max|up to)|<=?)\s*\$?\s*\d+(?:[.,]\d+)*\s*(?:\$|dollars?\b|cad\b)?/gi, " ")
    .replace(/(?:\b(?:at least|over|min)\s*)?\b\d{1,2}\s*(?:%|percent\b)(?:\s*(?:off|or more)\b)?|\bhalf price\b/gi, " ").replace(/(^|\s)-[\p{L}\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
  return { categories, index, rule, useful, fits, product, score, terms, place, title, core, words, whole, loose, offered, unit };
})();
