// Supplier integrations: product search, product/variant lookup, SKU matching and cart links.
//
// Shopify stores expose public JSON endpoints:
//   /search/suggest.json   -> product search (also matches variant SKUs)
//   /products.json         -> whole catalog (used when a store disables search)
//   /products/<handle>.js  -> full product incl. every variant (id, title, sku, price)
//   /cart/<variantId>:<qty>,<variantId>:<qty>  -> cart permalink that fills the cart
// REV runs on BigCommerce, which has no public JSON API, so we read its HTML.
// Swyft is a custom storefront; its product data is embedded in the page.
// McMaster-Carr can't be searched; parts are entered by hand and the cart is filled by pasting.

export const SUPPLIERS = [
  // WCP lists many parts (gears by tooth count, spacers by length...) as checkboxes on one page through the
  // Itoris "Dynamic Product Options" app, not as Shopify variants. optionsShop is the shop id that app uses.
  { key: 'wcp', name: 'WCP', domain: 'wcproducts.com', platform: 'shopify', color: '#f59e0b', skuPattern: /^WCP-\d+/i, optionsShop: 'wcp-robotics.myshopify.com' },
  { key: 'rev', name: 'REV Robotics', domain: 'www.revrobotics.com', platform: 'bigcommerce', color: '#ef4444', skuPattern: /^REV-\d/i },
  { key: 'andymark', name: 'AndyMark', domain: 'www.andymark.com', platform: 'shopify', color: '#3b82f6', skuPattern: /^am-\d+/i },
  { key: 'ttb', name: 'The Thrifty Bot', domain: 'www.thethriftybot.com', platform: 'shopify', color: '#10b981', skuPattern: /^TTB-\d+/i },
  { key: 'ctre', name: 'CTR Electronics', domain: 'store.ctr-electronics.com', platform: 'shopify', color: '#8b5cf6' },
  { key: 'redux', name: 'Redux Robotics', domain: 'shop.reduxrobotics.com', platform: 'shopify', searchMode: 'catalog', color: '#e11d48' },
  { key: 'swyft', name: 'Swyft Robotics', domain: 'swyftrobotics.com', platform: 'swyft', color: '#0ea5e9', skuPattern: /^SR-/i },
  { key: 'lastanvil', name: 'Last Anvil', domain: 'lastanvil.com', platform: 'shopify', color: '#f97316', skuPattern: /^\d{6}$/ },
  { key: 'sds', name: 'Swerve Drive Specialties', domain: 'www.swervedrivespecialties.com', platform: 'shopify', color: '#14b8a6' },
  { key: 'vbeltguys', name: 'VBeltGuys', domain: 'www.vbeltguys.com', platform: 'shopify', color: '#84cc16', catalogIndex: false }, // ~10,000 products: too many to index
  { key: 'bbman', name: 'B&B Manufacturing', domain: 'www.bbman.com', platform: 'bigcommerce', color: '#64748b', searchHint: 'search by part number, e.g. 300-5M-15', skuPattern: /^\d+-\d+(M|MX|GT)-?\d+/i }, // belts/pulleys: 300-5M-15, 18-5M15-6FA3
  { key: 'mcmaster', name: 'McMaster-Carr', domain: 'www.mcmaster.com', platform: 'mcmaster', color: '#a3a3a3', skuPattern: /^\d{4,5}[A-Z]\d{1,4}$/i },
];

// How each platform's "Generate cart" works, for the UI.
export const CART_MODES = { shopify: 'permalink', bigcommerce: 'sequential', swyft: 'links', mcmaster: 'paste' };
export const SEARCHABLE = (s) => s.platform !== 'mcmaster';

const byKey = Object.fromEntries(SUPPLIERS.map((s) => [s.key, s]));

export function getSupplier(key) {
  return byKey[key];
}

export function publicSuppliers() {
  return SUPPLIERS.map(({ skuPattern, ...s }) => ({ ...s, cartMode: CART_MODES[s.platform], searchable: SEARCHABLE(s) }));
}

export function supplierForUrl(url) {
  let host;
  try {
    host = new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return undefined;
  }
  return SUPPLIERS.find((s) => s.domain.replace(/^www\./, '') === host);
}

export function supplierForSku(sku) {
  return SUPPLIERS.find((s) => s.skuPattern?.test(String(sku || '').trim()));
}

// ---------------------------------------------------------------------------
// HTTP with a small cache and polite retry (Shopify rate-limits aggressively).

const cache = new Map();
const CACHE_MS = 10 * 60 * 1000;
const UA = 'Mozilla/5.0 (compatible; FRC1073-PartsTracker/0.2)';

export async function fetchText(url, { retries = 2, cacheMs = CACHE_MS } = {}) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < cacheMs) return hit.body;

  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, redirect: 'follow' });
    if (res.status === 429 && attempt < retries) {
      const wait = Number(res.headers.get('retry-after')) * 1000 || 1500 * (attempt + 1);
      await new Promise((r) => setTimeout(r, Math.min(wait, 5000)));
      continue;
    }
    if (!res.ok) {
      const err = new Error(`${new URL(url).hostname} responded ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const body = await res.text();
    if (cacheMs > 0) cache.set(url, { at: Date.now(), body });
    return body;
  }
}

async function fetchJson(url, opts) {
  return JSON.parse(await fetchText(url, opts));
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decode(str = '') {
  return str
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return String.fromCodePoint(code);
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .trim();
}

export function stripTags(html = '') {
  return decode(html.replace(/<br\s*\/?>/gi, ', ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
}

export function toCents(value) {
  if (value == null || value === '') return null;
  const n = Number(String(value).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && String(value).match(/\d/) ? Math.round(n * 100) : null;
}

export function absUrl(domain, u) {
  if (!u) return null;
  if (u.startsWith('//')) return 'https:' + u;
  if (u.startsWith('/')) return `https://${domain}${u}`;
  return u;
}

export const sameSku = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

// The part name that goes on an order: product title plus the chosen variant.
export function variantName(productTitle, variantTitle) {
  if (!variantTitle || /^default( title)?$/i.test(variantTitle)) return productTitle;
  return `${productTitle} - ${variantTitle}`;
}

// ---------------------------------------------------------------------------
// Matching search words against product names. Store search boxes are unreliable for sized parts: WCP's
// Shopify search never returns "90t x 9mm Wide Timing Belt (HTD 5mm)" however it is asked. So the app keeps
// its own index of each store's catalog and requires every word of the query, with sizes matched exactly.

const FILLER = new Set(['x', 'and', 'the', 'for', 'with', 'of', 'a', 'an', '-', '&', '+']);

// Lowercased words of a title or query. "90 tooth"/"90 teeth" -> "90t", "9 mm" -> "9mm", 1/2" -> "1/2in",
// "90tx9mm" -> "90t 9mm"; punctuation and filler words ("x", "and"...) are dropped.
export function searchWords(text) {
  return decode(String(text || '')).toLowerCase()
    .replace(/(\d)\s*(?:tooth|teeth)\b/g, '$1t')
    .replace(/(\d)\s*(?:"|''|”|inch(?:es)?\b)/g, '$1in')
    .replace(/(\d)\s+(mm|in|t|cm|m)\b/g, '$1$2')
    .replace(/(\d[a-z]*)x(\d)/g, '$1 $2')
    .split(/[^a-z0-9./#-]+/)
    .map((w) => w.replace(/^[.\-/#]+|[.\-/#]+$/g, ''))
    .filter((w) => w && !FILLER.has(w));
}

const stem = (w) => (w.length > 3 && w.endsWith('s') && !/\d/.test(w) ? w.slice(0, -1) : w);

// How well an indexed product matches the query words; 0 = it doesn't (every word must be found).
// Words with a number must match a whole word ("90t" finds "90t", never "190t"); a bare number finds
// a number with a unit ("90" finds "90t"). Other words match whole words, plurals, or the start of a word.
export function matchScore(item, queryWords) {
  if (!queryWords.length) return 0;
  let score = 0;
  for (const q of queryWords) {
    if (/\d/.test(q)) {
      if (item.skus.some((k) => k === q || k.endsWith(`-${q}`))) score += 6;
      else if (item.titleWords.includes(q)) score += 4;
      else if (/^\d+(\.\d+)?$/.test(q) && item.titleWords.some((w) => w.startsWith(q) && /^[a-z]/.test(w.slice(q.length)))) score += 2;
      else if (item.extraWords.includes(q)) score += 1;
      else return 0;
    } else {
      const sq = stem(q);
      if (item.titleWords.some((w) => w === q || stem(w) === sq)) score += 3;
      else if (q.length >= 2 && item.titleWords.some((w) => w.startsWith(q))) score += 2;
      else if (item.extraWords.some((w) => w === q || stem(w) === sq || (q.length >= 3 && w.startsWith(q)))) score += 1;
      else if (q.length >= 4 && [item.titleWords, item.extraWords, item.skus].some((ws) => ws.some((w) => w.includes(sq)))) score += 0.5;
      else return 0;
    }
  }
  // Among equal matches, names that are mostly the query come first, and in-stock beats sold out. Neither can
  // push a match to 0 (every word scores at least 0.5).
  return score + 1 / (1 + item.titleWords.length) - (item.available ? 0 : 0.25);
}

// The best matches from an index, as search results (without the matching fields).
const asResult = ({ titleWords, extraWords, skus, ...result }) => result;

// Every indexed product that matches, best first, with its score.
function rankIndex(items, query) {
  const words = searchWords(query);
  return items
    .map((item) => ({ item, score: matchScore(item, words) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title));
}

export function searchIndex(items, query, limit) {
  return rankIndex(items, query).slice(0, limit).map(({ item }) => asResult(item));
}

// Combine catalog matches (ranked: [{ item, score }]) with the store's own search results (in its order).
// A catalog match the store also ranks highly moves up, since the store knows which parts are popular
// ("kraken" -> the motors before the stickers). Store results that miss a word of the search go last.
export function mergeResults(ranked, suggested, limit) {
  const storeRank = new Map(suggested.map((r, i) => [r.handle, i]));
  const boosted = ranked.map(({ item, score }) => {
    const i = storeRank.get(item.handle);
    return { item, score: i == null ? score : score + 2 + Math.max(0, 10 - i) * 0.2 };
  }).sort((a, b) => b.score - a.score);
  const out = boosted.slice(0, limit).map(({ item }) => asResult(item));
  const seen = new Set(ranked.map(({ item }) => item.handle));
  for (const r of suggested) {
    if (out.length >= limit) break;
    if (!seen.has(r.handle)) { seen.add(r.handle); out.push(r); }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Shopify

// One catalog product, slimmed down to what search and sizes need.
export function indexItem(s, p) {
  const title = decode(p.title);
  const prices = (p.variants || []).map((v) => toCents(v.price)).filter((n) => n != null);
  const variants = p.variants || [];
  return {
    supplier: s.key,
    handle: p.handle,
    productId: String(p.id),
    title,
    url: `https://${s.domain}/products/${p.handle}`,
    image: p.images?.[0]?.src || null,
    priceCents: prices.length ? Math.min(...prices) : null,
    priceMaxCents: prices.length ? Math.max(...prices) : null,
    available: variants.some((v) => v.available),
    sku: variants.length === 1 ? variants[0].sku || null : null,
    titleWords: searchWords(title),
    skus: variants.map((v) => String(v.sku || '').toLowerCase()).filter(Boolean),
    extraWords: searchWords([p.product_type, p.vendor, ...(Array.isArray(p.tags) ? p.tags : String(p.tags || '').split(',')),
      ...variants.map((v) => v.title)].join(' ')),
  };
}

// Each store's whole catalog (products.json, 250 a page), kept for an hour. A store with more pages than this
// is cut off there; VBeltGuys opts out entirely (catalogIndex: false).
const INDEX_MS = 60 * 60 * 1000;
const INDEX_PAGES = 16;
const INDEX_WAIT_MS = 10 * 1000;
const indexes = new Map();

export function catalogIndex(s) {
  const hit = indexes.get(s.key);
  if (hit && Date.now() - hit.at < INDEX_MS) return hit.promise;
  const promise = (async () => {
    const items = [];
    for (let page = 1; page <= INDEX_PAGES; page++) {
      const data = JSON.parse(await fetchText(`https://${s.domain}/products.json?limit=250&page=${page}`, { cacheMs: 0 }));
      items.push(...(data.products || []).map((p) => indexItem(s, p)));
      if ((data.products || []).length < 250) break;
    }
    return items;
  })();
  indexes.set(s.key, { at: Date.now(), promise });
  promise.catch(() => indexes.delete(s.key)); // try again next time
  return promise;
}

const usesIndex = (s) => s.platform === 'shopify' && s.catalogIndex !== false;

// Load the catalog indexes in the background (at server start), so the first search doesn't wait.
export function warmIndexes() {
  for (const s of SUPPLIERS) if (usesIndex(s)) catalogIndex(s).catch(() => {});
}

// Wait for a catalog index, but not forever: a slow store falls back to its own search box.
function indexWithin(s, ms = INDEX_WAIT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${s.domain} catalog is slow`)), ms); });
  return Promise.race([catalogIndex(s), timeout]).finally(() => clearTimeout(timer));
}

async function shopifySuggest(s, query, limit) {
  const url =
    `https://${s.domain}/search/suggest.json?q=${encodeURIComponent(query)}` +
    `&resources[type]=product&resources[limit]=${Math.min(limit, 10)}&resources[options][unavailable_products]=last` +
    `&resources[options][fields]=title,product_type,variants.title,variants.sku,vendor`;
  const data = await fetchJson(url);
  const products = data?.resources?.results?.products ?? [];
  return products.map((p) => ({
    supplier: s.key,
    handle: p.handle,
    productId: String(p.id),
    title: decode(p.title),
    url: `https://${s.domain}/products/${p.handle}`,
    image: absUrl(s.domain, p.featured_image?.url || p.image),
    priceCents: toCents(p.price_min ?? p.price),
    priceMaxCents: toCents(p.price_max),
    available: p.available,
  }));
}

// Catalog matches (every word found) ranked with help from the store's own search, then whatever else the
// store's search adds (it forgives typos).
async function shopifySearch(s, query, limit) {
  if (!usesIndex(s)) return shopifySuggest(s, query, limit);
  if (s.searchMode === 'catalog') return searchIndex(await catalogIndex(s), query, limit);
  const [fromIndex, fromStore] = await Promise.allSettled([
    indexWithin(s).then((items) => rankIndex(items, query)),
    shopifySuggest(s, query, 10),
  ]);
  if (fromIndex.status === 'rejected' && fromStore.status === 'rejected') throw fromStore.reason;
  return mergeResults(fromIndex.status === 'fulfilled' ? fromIndex.value : [], fromStore.status === 'fulfilled' ? fromStore.value : [], limit);
}

// ---------------------------------------------------------------------------
// Itoris "Dynamic Product Options" (WCP). The product page loads its options as HTML from the app's server:
// sections ("Aluminum 1/2" Hex Bore Gears"), each with checkboxes or a list, and every choice carries its own
// SKU and price. At WCP each choice is also a real product whose handle is the SKU (WCP-0680 -> /products/wcp-0680).

// Parse the app's option HTML into [{ group, choices: [{ label, sku, priceCents }] }], keeping only choices with a
// SKU. The group whose name matches the product title comes first (the 1/2" page lists the 3/8" gears too).
export function parseItorisOptions(html, productTitle = '') {
  const groups = [];
  for (const chunk of String(html || '').split('id="dynamic_option_id_').slice(1)) {
    const group = decode((chunk.match(/<label\s*>([^<]*)<\/label>/) || [])[1] || '');
    const choices = [];
    // Checkboxes and radio buttons: <input ... id="options_1001_2" price="10.99" product-sku="WCP-0680"> + <label for=...>
    for (const m of chunk.matchAll(/<input\b[^>]*>/g)) {
      const tag = m[0];
      const sku = (tag.match(/product-sku="([^"]*)"/) || [])[1];
      const id = (tag.match(/\bid="([^"]*)"/) || [])[1];
      if (!sku || !id) continue;
      const label = chunk.match(new RegExp(`<label[^>]*for="${id}"[^>]*>\\s*<span>([\\s\\S]*?)<\\/span>`));
      choices.push({ label: stripTags(label ? label[1] : sku), sku: decode(sku), priceCents: toCents((tag.match(/\bprice="([^"]*)"/) || [])[1]) });
    }
    // Drop-down lists: <option ... price="..." product-sku="...">Label</option>
    for (const m of chunk.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)) {
      const sku = (m[1].match(/product-sku="([^"]*)"/) || [])[1];
      if (!sku) continue;
      choices.push({ label: stripTags(m[2]).replace(/\s*\+\$[\d.,]+$/, ''), sku: decode(sku), priceCents: toCents((m[1].match(/\bprice="([^"]*)"/) || [])[1]) });
    }
    if (choices.length) groups.push({ group: group || 'Options', choices });
  }
  const title = productTitle.trim().toLowerCase();
  return groups.sort((a, b) => (b.group.trim().toLowerCase() === title) - (a.group.trim().toLowerCase() === title));
}

async function itorisOptions(s, productId, variantId, title) {
  const url = `https://node1.itoris.com/dpo/storefront/include.js?controller=GetOptionConfig&shop=${encodeURIComponent(s.optionsShop)}` +
    `&product_id=${encodeURIComponent(productId)}&variant_id=${encodeURIComponent(variantId || '')}`;
  return parseItorisOptions(await fetchText(url, { cacheMs: 60 * 60 * 1000 }), title);
}

async function shopifyProduct(s, handle) {
  const p = await fetchJson(`https://${s.domain}/products/${encodeURIComponent(handle)}.js`);
  const title = decode(p.title);
  const variants = p.variants.map((v) => {
    const vTitle = decode(v.public_title || v.title);
    return {
      id: String(v.id),
      title: /^default title$/i.test(vTitle) ? null : vTitle,
      name: variantName(title, vTitle),
      sku: v.sku || null,
      priceCents: v.price, // Shopify .js prices are already in cents
      available: v.available,
      image: absUrl(s.domain, v.featured_image?.src) || absUrl(s.domain, p.featured_image),
    };
  });
  // Extra options from the store's options app, if it has one. A failure there just means no extra options.
  let choices = [];
  if (s.optionsShop) {
    try {
      choices = await itorisOptions(s, p.id, p.variants[0]?.id, title);
    } catch {
      choices = [];
    }
  }
  return {
    supplier: s.key,
    handle: p.handle,
    productId: String(p.id),
    title,
    description: stripTags(p.description).slice(0, 500),
    url: `https://${s.domain}/products/${p.handle}`,
    image: absUrl(s.domain, p.featured_image),
    variants,
    ...(choices.length ? { choices } : {}),
  };
}

// ---------------------------------------------------------------------------
// BigCommerce (REV, B&B), HTML

async function bigcommerceSearch(s, query, limit) {
  const html = await fetchText(`https://${s.domain}/search.php?search_query=${encodeURIComponent(query)}&sort=relevance`);
  const results = [];
  // REV's theme: <article class="card"> ... <h3 class="card-title"><a href>Title</a>
  for (const card of html.split(/<article class="card\b/).slice(1)) {
    const link = card.match(/<h3 class="card-title">\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!link) continue;
    const href = decode(link[1]).split('?')[0];
    const sku = card.match(/card-text--sku"[^>]*>\s*([^<]+?)\s*</)?.[1];
    const price = card.match(/data-product-price-without-tax[^>]*>([^<]+)</)?.[1];
    const img = card.match(/<img[^>]+src="([^"]+)"/)?.[1];
    results.push({
      supplier: s.key,
      handle: href,
      productId: card.match(/data-product-id="(\d+)"/)?.[1] || null,
      title: stripTags(link[2]),
      sku: sku ? decode(sku) : null,
      url: href,
      image: img ? decode(img).replace('/stencil/80w/', '/stencil/320w/') : null,
      priceCents: toCents(price),
      available: true,
    });
  }

  // B&B's theme embeds each result as data: atfProductList.push({...});
  if (!results.length) {
    for (const m of html.matchAll(/atfProductList\.push\((\{[\s\S]*?\})\);/g)) {
      let p;
      try {
        p = JSON.parse(m[1]);
      } catch {
        continue;
      }
      const href = String(p.url || '').split('?')[0];
      const price = p.price?.without_tax?.value;
      results.push({
        supplier: s.key,
        handle: href,
        productId: String(p.id),
        title: decode(p.name || ''),
        sku: p.sku || null,
        url: href,
        image: typeof p.image === 'string' ? p.image : p.image?.data?.replace('{:size}', '320x320') || null,
        priceCents: price ? Math.round(price * 100) : null, // $0 means price on request
        available: true,
      });
    }
  }
  return results.slice(0, limit);
}

async function bigcommerceProduct(s, url) {
  const pageUrl = url.startsWith('http') ? url.split('?')[0] : `https://${s.domain}/${url.replace(/^\//, '')}`;
  const html = await fetchText(pageUrl);
  const meta = (prop) => html.match(new RegExp(`<meta property="og:${prop}" content="([^"]*)"`))?.[1];
  const title = decode(meta('title') || html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1] || '');
  const sku = html.match(/data-product-sku="([^"]+)"/)?.[1] || html.match(/data-product-sku[^>]*>\s*([^<]+?)\s*</)?.[1];
  const price = html.match(/data-product-price-without-tax[^>]*>([^<]+)</)?.[1];
  const pid = html.match(/name="product_id" value="(\d+)"/)?.[1];
  const desc = html.match(/<meta name="description" content="([^"]*)"/)?.[1];
  const image = decode(meta('image') || '') || null;

  const combos = pid ? bigcommerceOptionCombos(html) : [];
  let variants;
  if (combos.length) {
    // Each option combination is a variant. Ask the store for its real SKU and price.
    variants = await Promise.all(combos.map(async (combo) => {
      const vTitle = combo.map((c) => c.label).join(' / ');
      const info = await bigcommerceOptionInfo(s, pid, combo).catch(() => null);
      return {
        id: combo.map((c) => `${c.attr}=${c.value}`).join('&'), // attribute selection, used for the cart link
        title: vTitle,
        name: variantName(title, vTitle),
        sku: info?.sku || vTitle.match(/\((REV-[\w-]+)\)/)?.[1] || null,
        priceCents: toCents(info?.price?.without_tax?.value) ?? toCents(price),
        available: info ? info.purchasable !== false && info.instock !== false : true,
        image: info?.image?.data ? info.image.data.replace('{:size}', '320x320') : image,
      };
    }));
  } else {
    variants = [{ id: null, title: null, name: title, sku: sku ? decode(sku) : null, priceCents: toCents(price), available: true, image }];
  }

  return {
    supplier: s.key,
    handle: pageUrl,
    productId: pid || null,
    title,
    description: decode(desc || '').slice(0, 500),
    url: pageUrl,
    image,
    variants,
  };
}

// Read the product's option groups (radio buttons or dropdowns) and expand them into combinations.
export function bigcommerceOptionCombos(html, max = 30) {
  const groups = [];
  const fields = html.split(/<div class="form-field" data-product-attribute="/).slice(1);
  for (const field of fields) {
    const kind = field.slice(0, field.indexOf('"'));
    const body = field.slice(0, 6000);
    const values = [];
    if (kind.startsWith('set-')) {
      if (kind === 'set-select') {
        for (const m of body.matchAll(/<option[^>]*value="(\d+)"[^>]*data-product-attribute-value="\d+"[^>]*>([^<]*)</g)) {
          values.push({ value: m[1], label: decode(m[2]) });
        }
      } else {
        for (const m of body.matchAll(/data-product-attribute-value="(\d+)"[^>]*>([\s\S]*?)<\/label>/g)) {
          values.push({ value: m[1], label: stripTags(m[2]) });
        }
      }
      const attr = body.match(/name="attribute\[(\d+)\]"/)?.[1];
      if (attr && values.length) groups.push(values.map((v) => ({ attr, ...v })));
    }
  }
  if (!groups.length) return [];
  let combos = [[]];
  for (const g of groups) {
    combos = combos.flatMap((c) => g.map((v) => [...c, v]));
    if (combos.length > max) return combos.slice(0, max);
  }
  return combos;
}

async function bigcommerceOptionInfo(s, productId, combo) {
  const key = `bc-opt:${s.key}:${productId}:${combo.map((c) => c.attr + '=' + c.value).join('&')}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.body;
  const form = new URLSearchParams({ action: 'add', product_id: productId, 'qty[]': '1' });
  for (const c of combo) form.append(`attribute[${c.attr}]`, c.value);
  const res = await fetch(`https://${s.domain}/remote/v1/product-attributes/${productId}`, {
    method: 'POST',
    headers: {
      'User-Agent': UA,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded',
      'stencil-config': '{}',
      'stencil-options': '{}',
    },
    body: form,
  });
  if (!res.ok) throw new Error(`${s.name} option lookup ${res.status}`);
  const body = (await res.json()).data;
  cache.set(key, { at: Date.now(), body });
  return body;
}

// ---------------------------------------------------------------------------
// Swyft (custom storefront with product JSON embedded in the page)

// Pull every embedded {"id","slug","sku",...} product object out of a page.
export function swyftExtract(html) {
  // The data lives in JS string literals: self.__next_f.push([1,"..."]). Decode them properly.
  const chunks = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) {
    try {
      chunks.push(JSON.parse(m[1]));
    } catch {
      // ignore malformed chunk
    }
  }
  const text = chunks.join('');
  const products = new Map();
  const re = /\{"id":"[^"]+","slug":"[^"]+","sku":/g;
  let m;
  while ((m = re.exec(text))) {
    let depth = 0;
    let end = -1;
    let inStr = false;
    for (let i = m.index; i < text.length && i < m.index + 200000; i++) {
      const ch = text[i];
      if (inStr) {
        if (ch === '\\') i++;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) continue;
    try {
      const p = JSON.parse(text.slice(m.index, end + 1));
      if (!products.has(p.slug)) products.set(p.slug, p);
    } catch {
      // Not valid JSON on its own (references other chunks); skip it.
    }
  }
  // Map slugs to their real page paths (/kits/<slug>, /electrical/<slug>, ...).
  const paths = new Map();
  for (const h of html.matchAll(/href="(\/[a-z0-9-]+\/([a-z0-9-]+))"/g)) if (!paths.has(h[2])) paths.set(h[2], h[1]);
  return { products: [...products.values()], paths };
}

export function swyftToProduct(s, p, paths) {
  const variants = (Array.isArray(p.variants) && p.variants.length ? p.variants : [{ label: null, priceCents: p.priceCents, sku: p.sku, shopifyVariantId: p.shopifyVariantId, availableForSale: p.availableForSale }])
    .map((v) => ({
      id: v.shopifyVariantId ? String(v.shopifyVariantId).split('/').pop() : null,
      title: v.label || null,
      name: variantName(p.name, v.label),
      sku: v.sku || null,
      priceCents: typeof v.priceCents === 'number' ? v.priceCents : null,
      available: v.availableForSale !== false,
      image: typeof v.image === 'string' ? v.image : null,
    }));
  const image = (Array.isArray(p.images) && typeof p.images[0] === 'string' && p.images[0]) || variants[0]?.image || null;
  const url = `https://${s.domain}${paths.get(p.slug) || `/products/${p.slug}`}`;
  return {
    supplier: s.key,
    handle: p.slug,
    productId: p.shopifyProductId ? String(p.shopifyProductId).split('/').pop() : p.id,
    title: p.name,
    description: typeof p.description === 'string' ? p.description.slice(0, 500) : '',
    url,
    image: image || variants.find((v) => v.image)?.image || null,
    variants: variants.map((v) => ({ ...v, image: v.image || image })),
  };
}

async function swyftCatalog(s) {
  const html = await fetchText(`https://${s.domain}/products`, { cacheMs: 60 * 60 * 1000 });
  const { products, paths } = swyftExtract(html);
  return products.map((p) => swyftToProduct(s, p, paths));
}

async function swyftSearch(s, query, limit) {
  const catalog = await swyftCatalog(s);
  return catalog
    .filter((p) => matchScore({
      titleWords: searchWords(p.title),
      extraWords: searchWords(p.variants.map((v) => v.title || '').join(' ')),
      skus: p.variants.map((v) => String(v.sku || '').toLowerCase()).filter(Boolean),
      available: true,
    }, searchWords(query)) > 0)
    .slice(0, limit)
    .map((p) => {
      const prices = p.variants.map((v) => v.priceCents).filter((n) => n != null);
      return {
        supplier: s.key,
        handle: p.handle,
        productId: p.productId,
        title: p.title,
        url: p.url,
        image: p.image,
        priceCents: prices.length ? Math.min(...prices) : null,
        priceMaxCents: prices.length ? Math.max(...prices) : null,
        sku: p.variants.length === 1 ? p.variants[0].sku : null,
        available: p.variants.some((v) => v.available),
      };
    });
}

async function swyftProduct(s, handle) {
  const slug = String(handle).split('?')[0].replace(/\/$/, '').split('/').pop();
  const found = (await swyftCatalog(s)).find((p) => p.handle === slug);
  if (found) return found;
  // Not on the catalog page: read the product's own page.
  const path = String(handle).startsWith('http') ? new URL(handle).pathname : `/products/${slug}`;
  const html = await fetchText(`https://${s.domain}${path}`);
  const { products, paths } = swyftExtract(html);
  const p = products.find((x) => x.slug === slug);
  if (!p) throw new Error('Could not read that Swyft product.');
  paths.set(slug, path);
  return swyftToProduct(s, p, paths);
}

// ---------------------------------------------------------------------------
// McMaster-Carr: no product data, but the part number is in the URL.

async function mcmasterProduct(s, handle) {
  const pn = String(handle).split('?')[0].replace(/\/$/, '').split('/').pop().toUpperCase();
  return {
    supplier: s.key,
    handle: pn,
    productId: pn,
    title: '',
    description: '',
    url: `https://${s.domain}/${pn}/`,
    image: null,
    needsName: true,
    variants: [{ id: pn, title: null, name: '', sku: pn, priceCents: null, available: true, image: null }],
  };
}

// ---------------------------------------------------------------------------
// Public API

const impl = {
  shopify: { search: shopifySearch, product: shopifyProduct },
  bigcommerce: { search: bigcommerceSearch, product: bigcommerceProduct },
  swyft: { search: swyftSearch, product: swyftProduct },
  mcmaster: { search: async () => [], product: mcmasterProduct },
};

export async function search(query, supplierKeys, limit = 8) {
  const targets = (supplierKeys?.length ? supplierKeys : SUPPLIERS.map((s) => s.key))
    .map(getSupplier)
    .filter((s) => s && SEARCHABLE(s));
  const settled = await Promise.allSettled(targets.map((s) => impl[s.platform].search(s, query, limit)));
  const lists = [];
  const errors = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled') lists.push(r.value);
    else errors.push({ supplier: targets[i].key, message: r.reason?.message || 'failed' });
  });
  // Interleave so each supplier's best matches show near the top.
  const results = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) if (i < l.length) results.push(l[i]);
  }
  return { results, errors };
}

export async function product(supplierKey, handle) {
  const s = getSupplier(supplierKey);
  if (!s) throw new Error(`Unknown supplier ${supplierKey}`);
  return impl[s.platform].product(s, handle);
}

// Many stores (WCP especially) sell each size as its own product: "40t Spur Gear…", "60t Spur Gear…".
// Siblings are products whose names differ from this one only in tokens containing numbers.
export const titleTokens = (t) => String(t).replace(/[(),]/g, ' ').split(/\s+/).filter(Boolean);

// Shopify's "related products" (what the store shows under a product) usually lists the other sizes.
async function shopifyRelated(s, productId) {
  if (!productId) return [];
  const data = await fetchJson(`https://${s.domain}/recommendations/products.json?product_id=${encodeURIComponent(productId)}&limit=10&intent=related`);
  return (data.products || []).map((p) => ({ handle: p.handle, title: decode(p.title), priceCents: typeof p.price === 'number' ? p.price : toCents(p.price) }));
}

// The other sizes of a product among candidates ({ handle, title, priceCents, sku }): products whose names
// differ from this one only in words containing numbers. Most families vary in one place ("85t", "90t", "95t"
// x 9mm belt); when sizes vary in different places (tooth count vs. width) the place with the most sizes wins.
export function sizeSiblings(handle, title, candidates) {
  const mine = titleTokens(title);
  const seen = new Set([handle]);
  const found = [];
  for (const r of candidates) {
    if (!r?.title || seen.has(r.handle)) continue;
    seen.add(r.handle);
    const theirs = titleTokens(r.title);
    if (theirs.length !== mine.length) continue;
    const positions = [];
    for (let i = 0; i < mine.length && positions.length <= 2; i++) {
      if (mine[i].toLowerCase() === theirs[i].toLowerCase()) continue;
      positions.push(/\d/.test(mine[i]) && /\d/.test(theirs[i]) ? i : -1);
    }
    if (!positions.length || positions.length > 2 || positions.includes(-1)) continue;
    found.push({ r, theirs, positions });
  }
  // Prefer products that differ in exactly one number (same belt, other tooth count); fall back to two.
  const single = found.filter((f) => f.positions.length === 1);
  let picked = single.length ? single : found;
  if (!picked.length) return [];
  const key = (f) => f.positions.join(',');
  const counts = new Map();
  for (const f of picked) counts.set(key(f), (counts.get(key(f)) || 0) + 1);
  const best = [...counts].sort((a, b) => b[1] - a[1])[0][0];
  picked = picked.filter((f) => key(f) === best);

  const labelAt = (tokens, positions) => positions.map((i) => tokens[i]).join(' ');
  const varying = picked[0].positions;
  const out = picked.map(({ r, theirs, positions }) => ({
    handle: r.handle, title: r.title, label: labelAt(theirs, positions), priceCents: r.priceCents ?? null, sku: r.sku || null, current: false,
  }));
  out.push({ handle, title, label: labelAt(mine, varying), priceCents: null, sku: null, current: true });
  return out.sort((a, b) => sizeValue(a.label) - sizeValue(b.label) || a.label.localeCompare(b.label));
}

export async function siblings(supplierKey, handle, title, productId) {
  const s = getSupplier(supplierKey);
  if (!s || !SEARCHABLE(s) || !title) return [];
  const mine = titleTokens(title);
  const numbered = mine.map((w, i) => (/\d/.test(w) ? i : -1)).filter((i) => i >= 0);
  if (!numbered.length || mine.length - numbered.length < 2) return []; // nothing size-like to vary

  // Shopify stores: the whole catalog, so every size shows up.
  if (usesIndex(s)) {
    try {
      return sizeSiblings(handle, title, await indexWithin(s));
    } catch { /* fall back to searching */ }
  }
  // Otherwise search with one numbered token left out at a time (the size usually comes first), plus related products.
  const queries = numbered.slice(0, 2).map((skip) => mine.filter((_, i) => i !== skip).slice(0, 9).join(' '));
  const lookups = queries.map((q) => impl[s.platform].search(s, q, 10));
  if (s.platform === 'shopify') lookups.push(shopifyRelated(s, productId));
  const settled = await Promise.allSettled(lookups);
  return sizeSiblings(handle, title, settled.flatMap((r) => (r.status === 'fulfilled' ? r.value : [])));
}

// Numeric value of a size label so variants sort by size: 1/4" < 1" < 1-1/2" < 2"; 20t < 40t.
export function sizeValue(label) {
  const m = String(label).match(/(\d+)(?:-(\d+)\/(\d+)|\/(\d+)|\.(\d+))?/);
  if (!m) return 0;
  if (m[2]) return Number(m[1]) + Number(m[2]) / Number(m[3]);
  if (m[4]) return Number(m[1]) / Number(m[4]);
  return parseFloat(m[0]);
}

// Look up a pasted product URL. Honors Shopify's ?variant=<id> so the chosen variant is preselected.
export async function lookupUrl(rawUrl) {
  const s = supplierForUrl(rawUrl);
  if (!s) return null;
  const u = new URL(rawUrl);
  let handle;
  if (s.platform === 'shopify') {
    handle = u.pathname.match(/\/products\/([^/?#]+)/)?.[1];
    if (!handle) throw new Error('That link does not look like a product page.');
  } else if (s.platform === 'mcmaster') {
    handle = u.pathname.split('/').filter(Boolean)[0];
    if (!handle) throw new Error('That link does not include a McMaster part number.');
  } else {
    handle = `${u.origin}${u.pathname}`;
  }
  const p = await impl[s.platform].product(s, handle);
  p.selectedVariantId = u.searchParams.get('variant') || p.variants[0]?.id || null;
  return p;
}

// Find the exact product + variant for a part number (used by BOM import).
// Returns { product, variantId } or null.
export async function matchSku(sku, { description } = {}) {
  const pn = String(sku || '').trim();
  if (!pn) return null;
  const hinted = supplierForSku(pn);
  if (hinted?.platform === 'mcmaster') {
    const p = await mcmasterProduct(hinted, pn);
    p.title = description || '';
    p.variants[0].name = description || '';
    return { product: p, variantId: p.variants[0].id };
  }
  const targets = hinted ? [hinted] : SUPPLIERS.filter((s) => SEARCHABLE(s));

  for (const s of targets) {
    let results;
    try {
      results = await impl[s.platform].search(s, pn, 4);
    } catch {
      continue;
    }
    // Results that already carry a SKU can be checked without loading the product.
    const direct = results.find((r) => sameSku(r.sku, pn));
    const candidates = direct ? [direct] : results.filter((r) => !r.sku || s.platform !== 'bigcommerce').slice(0, 3);
    for (const r of candidates) {
      try {
        const p = await impl[s.platform].product(s, r.handle);
        const v = p.variants.find((x) => sameSku(x.sku, pn));
        if (v) return { product: p, variantId: v.id };
      } catch {
        // try the next candidate
      }
    }
  }
  return null;
}

// Build what's needed to fill a supplier cart with [{variantId, productId, sku, url, quantity}].
export function buildCart(supplierKey, items) {
  const s = getSupplier(supplierKey);
  if (!s) throw new Error(`Unknown supplier ${supplierKey}`);
  const has = {
    shopify: (i) => i.variantId,
    bigcommerce: (i) => i.productId,
    swyft: (i) => i.url,
    mcmaster: (i) => i.sku,
  }[s.platform];
  const usable = items.filter((i) => has(i) && i.quantity > 0);
  const skipped = items.filter((i) => !usable.includes(i)).map((i) => ({ orderIds: i.orderIds, name: i.name }));

  if (s.platform === 'shopify') {
    // Merge duplicate variants so the permalink quantity is the total.
    const totals = new Map();
    for (const i of usable) totals.set(i.variantId, (totals.get(i.variantId) || 0) + i.quantity);
    const lines = [...totals].map(([v, q]) => `${v}:${q}`).join(',');
    return {
      mode: 'permalink',
      supplier: s.key,
      // storefront=true lands on the cart page (to review) instead of jumping straight to checkout.
      url: lines ? `https://${s.domain}/cart/${lines}?storefront=true` : null,
      skipped,
    };
  }

  if (s.platform === 'mcmaster') {
    const totals = new Map();
    for (const i of usable) totals.set(i.sku.toUpperCase(), (totals.get(i.sku.toUpperCase()) || 0) + i.quantity);
    return {
      mode: 'paste',
      supplier: s.key,
      text: [...totals].map(([pn, q]) => `${pn}\t${q}`).join('\n'),
      cartUrl: `https://${s.domain}/order/`,
      skipped,
    };
  }

  if (s.platform === 'swyft') {
    return {
      mode: 'links',
      supplier: s.key,
      steps: usable.map((i) => ({ orderIds: i.orderIds, name: i.name, quantity: i.quantity, url: i.url })),
      cartUrl: `https://${s.domain}/cart`,
      skipped,
    };
  }

  // BigCommerce adds one product per request, so the UI steps through these links.
  return {
    mode: 'sequential',
    supplier: s.key,
    steps: usable.map((i) => {
      // variantId holds the option selection, e.g. "422=1691&430=2001".
      const attrs = (i.variantId || '')
        .split('&')
        .filter((p) => /^\d+=\d+$/.test(p))
        .map((p) => {
          const [a, v] = p.split('=');
          return `&attribute%5B${a}%5D=${v}`;
        })
        .join('');
      return {
        orderIds: i.orderIds,
        name: i.name,
        quantity: i.quantity,
        url: `https://${s.domain}/cart.php?action=add&product_id=${encodeURIComponent(i.productId)}&qty=${i.quantity}${attrs}`,
      };
    }),
    cartUrl: `https://${s.domain}/cart.php`,
    skipped,
  };
}

// Forget cached supplier responses (used by tests so one case doesn't see another's fake responses).
export function clearCache() {
  indexes.clear();
  cache.clear();
}
