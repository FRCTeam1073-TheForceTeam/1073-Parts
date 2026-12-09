// Part search: the app's own index of each store's catalog, word matching, the other sizes of a part, and
// picking the size a search asked for. Network is stubbed.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  searchWords, matchScore, searchIndex, mergeResults, indexItem, search, siblings, sizeSiblings, clearCache, getSupplier,
} from '../../server/suppliers.js';
import { sizeWords, variantForQuery } from '../../public/js/item-modal.js';

const wcp = getSupplier('wcp');
const shopifyProduct = (id, title, { sku = `WCP-${id}`, price = '6.99', tags = ['IGNORE'], type = '' } = {}) => ({
  id, handle: sku.toLowerCase(), title, product_type: type, vendor: 'WCP', tags,
  variants: [{ id: id * 10, title: 'Default Title', sku, price, available: true }], images: [],
});
const BELTS = [
  shopifyProduct(623, '90t x 9mm Wide Timing Belt (HTD 5mm)'),
  shopifyProduct(622, '85t x 9mm Wide Timing Belt (HTD 5mm)'),
  shopifyProduct(624, '95t x 9mm Wide Timing Belt (HTD 5mm)'),
  shopifyProduct(640, '190t x 9mm Wide Timing Belt (HTD 5mm)'),
  shopifyProduct(672, '90t x 9mm Wide Timing Belt (GT2 3mm)'),
  shopifyProduct(530, '90t x 15mm Wide Timing Belt (HTD 5mm)'),
  shopifyProduct(900, 'HTD Timing Belts, 9mm Width', { sku: 'WCP-0900', tags: [] }),
];
const item = (title, extra = {}) => indexItem(wcp, shopifyProduct(1, title, extra));
const json = (body) => ({ status: 200, ok: true, headers: new Headers(), text: async () => JSON.stringify(body) });

describe('searchWords', () => {
  it('lowercases and drops punctuation and filler words like "x"', () => {
    assert.deepEqual(searchWords('90t x 9mm Wide Timing Belt (HTD 5mm)'), ['90t', '9mm', 'wide', 'timing', 'belt', 'htd', '5mm']);
  });

  it('writes tooth counts, millimetres and inches the same way however they are typed', () => {
    assert.deepEqual(searchWords('90 tooth 9 mm'), ['90t', '9mm']);
    assert.deepEqual(searchWords('90 Teeth'), ['90t']);
    assert.deepEqual(searchWords('1/2" hex'), ['1/2in', 'hex']);
    assert.deepEqual(searchWords('1/2 in hex'), ['1/2in', 'hex']);
  });

  it('splits sizes written together, like 90tx9mm', () => {
    assert.deepEqual(searchWords('90tx9mm belt'), ['90t', '9mm', 'belt']);
  });
});

describe('matchScore', () => {
  it('matches a size only as a whole word, so 90t never finds a 190t belt', () => {
    assert.ok(matchScore(item('90t x 9mm Wide Timing Belt (HTD 5mm)'), searchWords('90t belt')) > 0);
    assert.equal(matchScore(item('190t x 9mm Wide Timing Belt (HTD 5mm)'), searchWords('90t belt')), 0);
  });

  it('lets a bare number find the size with a unit (90 finds 90t, not 905)', () => {
    assert.ok(matchScore(item('90t x 9mm Wide Timing Belt'), searchWords('90 belt')) > 0);
    assert.equal(matchScore(item('905 Bracket'), searchWords('90 bracket')), 0);
  });

  it('needs every word of the search', () => {
    assert.equal(matchScore(item('90t x 15mm Wide Timing Belt (HTD 5mm)'), searchWords('90t 9mm belt')), 0);
  });

  it('matches plurals and the start of a word', () => {
    assert.ok(matchScore(item('Aluminum Hex Bore Gear'), searchWords('gears')) > 0);
    assert.ok(matchScore(item('Aluminum Hex Bore Gear'), searchWords('alum gear')) > 0);
  });

  it('finds a part by its SKU', () => {
    assert.ok(matchScore(item('90t x 9mm Wide Timing Belt', { sku: 'WCP-0623' }), searchWords('wcp-0623')) > 0);
  });

  it('still matches a word inside a longer word, like wheel in Flywheels', () => {
    assert.ok(matchScore(item('Steel Flywheels'), searchWords('wheel')) > 0);
  });

  it('matches a short word at the start of a longer one, like fx in FXS', () => {
    assert.ok(matchScore(item('Talon FXS Motor Controller'), searchWords('talon fx')) > 0);
  });

  it('never drops a match because its name is long or it is sold out', () => {
    const long = { ...item('Intake Wheels ' + 'bundle size pack '.repeat(30)), available: false };
    assert.ok(matchScore(long, searchWords('wheel')) > 0);
  });

  it('matches words found only in the type, tags or option names', () => {
    assert.ok(matchScore(item('Timing Belt', { type: 'Belts', tags: ['htd'] }), searchWords('htd belt')) > 0);
  });
});

describe('searchIndex', () => {
  const items = BELTS.map((p) => indexItem(wcp, p));

  it('puts exact matches first and leaves out parts missing a word', () => {
    const titles = searchIndex(items, '90t x 9mm', 10).map((r) => r.title);
    assert.deepEqual(titles.sort(), ['90t x 9mm Wide Timing Belt (GT2 3mm)', '90t x 9mm Wide Timing Belt (HTD 5mm)']);
  });

  it('returns plain search results without the matching fields', () => {
    const [r] = searchIndex(items, '90t 9mm htd', 1);
    assert.equal(r.title, '90t x 9mm Wide Timing Belt (HTD 5mm)');
    assert.equal(r.priceCents, 699);
    assert.equal(r.url, 'https://wcproducts.com/products/wcp-623');
    assert.equal(r.titleWords, undefined);
    assert.equal(r.skus, undefined);
  });

  it('stops at the limit', () => {
    assert.equal(searchIndex(items, 'belt', 3).length, 3);
  });
});

describe('mergeResults', () => {
  const ranked = (titles) => titles.map((t, i) => ({ item: indexItem(wcp, shopifyProduct(100 + i, t)), score: 6 }));

  it('moves up catalog matches the store also ranks highly', () => {
    const list = ranked(['Kraken Sticker', 'Kraken X60 Motor']);
    const out = mergeResults(list, [{ handle: 'wcp-101', title: 'Kraken X60 Motor' }], 5);
    assert.deepEqual(out.map((r) => r.title), ['Kraken X60 Motor', 'Kraken Sticker']);
  });

  it('adds store results that missed a word after the catalog matches, up to the limit', () => {
    const out = mergeResults(ranked(['90t Belt']), [{ handle: 'x1', title: '80t Belt' }, { handle: 'x2', title: '85t Belt' }], 2);
    assert.deepEqual(out.map((r) => r.title), ['90t Belt', '80t Belt']);
  });
});

describe('searching a Shopify store', () => {
  let realFetch;
  let calls;
  beforeEach(() => {
    realFetch = globalThis.fetch;
    calls = [];
    clearCache();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    clearCache();
  });
  const suggestion = (handle, title) => ({ id: 1, handle, title, price: '4.99', available: true });

  it('finds a part the store\'s own search box misses, from its catalog', async () => {
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      if (String(url).includes('/products.json')) return json({ products: BELTS });
      return json({ resources: { results: { products: [suggestion('wcp-1048', '80t x 9mm Wide Timing Belt (GT2 3mm)')] } } });
    };
    const { results, errors } = await search('90t x 9mm', ['wcp']);
    assert.deepEqual(errors, []);
    assert.deepEqual(results.slice(0, 2).map((r) => r.handle).sort(), ['wcp-623', 'wcp-672']);
    assert.equal(results[2].handle, 'wcp-1048', "the store's own suggestions come after");
  });

  it('does not repeat a part found both ways', async () => {
    globalThis.fetch = async (url) => (String(url).includes('/products.json')
      ? json({ products: BELTS })
      : json({ resources: { results: { products: [suggestion('wcp-623', '90t x 9mm Wide Timing Belt (HTD 5mm)')] } } }));
    const { results } = await search('90t 9mm htd', ['wcp']);
    assert.equal(results.filter((r) => r.handle === 'wcp-623').length, 1);
  });

  it("falls back to the store's own search when the catalog can't be loaded", async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('/products.json')) throw new Error('offline');
      return json({ resources: { results: { products: [suggestion('wcp-1048', '80t x 9mm Wide Timing Belt (GT2 3mm)')] } } });
    };
    const { results, errors } = await search('9mm belt', ['wcp']);
    assert.deepEqual(errors, []);
    assert.deepEqual(results.map((r) => r.handle), ['wcp-1048']);
  });

  it('loads the catalog once and reuses it for the next search', async () => {
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return String(url).includes('/products.json') ? json({ products: BELTS }) : json({ resources: { results: { products: [] } } });
    };
    await search('90t', ['wcp']);
    await search('95t', ['wcp']);
    assert.equal(calls.filter((u) => u.includes('/products.json')).length, 1);
  });

  it('reads every catalog page until a short one', async () => {
    const full = Array.from({ length: 250 }, (_, i) => shopifyProduct(5000 + i, `Spacer ${i}`));
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      if (String(url).includes('page=1')) return json({ products: full });
      if (String(url).includes('page=2')) return json({ products: BELTS });
      return json({ resources: { results: { products: [] } } });
    };
    const { results } = await search('90t 9mm htd', ['wcp']);
    assert.equal(results[0].handle, 'wcp-623');
    assert.equal(calls.filter((u) => u.includes('/products.json')).length, 2);
  });

  it("never downloads VBeltGuys' catalog, which is too big to index", async () => {
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return json({ resources: { results: { products: [] } } });
    };
    await search('a36 belt', ['vbeltguys']);
    assert.ok(calls.length && calls.every((u) => !u.includes('/products.json')));
  });
});

describe('sizeSiblings', () => {
  const candidates = BELTS.map((p) => ({ handle: p.handle, title: p.title, priceCents: 699, sku: p.variants[0].sku }));

  it('lists every tooth count of the same belt, sorted by size, with this one marked', () => {
    const out = sizeSiblings('wcp-623', '90t x 9mm Wide Timing Belt (HTD 5mm)', candidates);
    assert.deepEqual(out.map((x) => x.label), ['85t', '90t', '95t', '190t']);
    assert.deepEqual(out.filter((x) => x.current).map((x) => x.handle), ['wcp-623']);
  });

  it('leaves out a different belt profile (GT2 instead of HTD)', () => {
    const out = sizeSiblings('wcp-623', '90t x 9mm Wide Timing Belt (HTD 5mm)', candidates);
    assert.ok(!out.some((x) => x.handle === 'wcp-672'));
  });

  it('follows the size with the most choices when parts also vary in another place (width)', () => {
    const out = sizeSiblings('wcp-623', '90t x 9mm Wide Timing Belt (HTD 5mm)', candidates);
    assert.ok(!out.some((x) => x.handle === 'wcp-530'), 'the 15mm-wide belt is a different family here');
  });

  it('returns nothing when no other size exists', () => {
    assert.deepEqual(sizeSiblings('x', 'Robot Cart', candidates), []);
  });
});

describe('siblings from the catalog', () => {
  let realFetch;
  beforeEach(() => {
    realFetch = globalThis.fetch;
    clearCache();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    clearCache();
  });

  it('offers every size in the store, not just what its search returns', async () => {
    globalThis.fetch = async (url) => (String(url).includes('/products.json')
      ? json({ products: BELTS })
      : json({ resources: { results: { products: [] } } }));
    const out = await siblings('wcp', 'wcp-623', '90t x 9mm Wide Timing Belt (HTD 5mm)', '623');
    assert.deepEqual(out.map((x) => x.label), ['85t', '90t', '95t', '190t']);
    assert.equal(out.find((x) => x.label === '95t').priceCents, 699);
  });
});

describe('picking the size a search asked for', () => {
  const ttbBelt = [
    { id: '1', title: '85 Tooth - 425-5M-09' },
    { id: '2', title: '90 Tooth - 450-5M-09' },
    { id: '3', title: '95 Tooth - 475-5M-09' },
  ];

  it('normalizes sizes the same way in searches and option names', () => {
    assert.deepEqual(sizeWords('90t x 9mm belt'), ['90t', '9mm']);
    assert.deepEqual(sizeWords('90 Tooth - 450-5M-09'), ['90t', '450-5m-09']);
  });

  it('picks the option with the tooth count from the search', () => {
    assert.equal(variantForQuery(ttbBelt, '90t 9mm htd belt').id, '2');
  });

  it('picks nothing when the search has no size or no option matches', () => {
    assert.equal(variantForQuery(ttbBelt, 'htd belt'), undefined);
    assert.equal(variantForQuery(ttbBelt, '300t belt'), undefined);
  });
});
