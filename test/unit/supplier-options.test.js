// Store pages that list sizes as add-on options (WCP's gears by tooth count, through the Itoris "Dynamic Product
// Options" app) instead of Shopify variants: reading those options, and offering them on a product. Network is stubbed.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseItorisOptions, product, clearCache } from '../../server/suppliers.js';
import { choiceForQuery } from '../../public/js/item-modal.js';

// Trimmed from the HTML WCP's options app sends for "Aluminum 1/2" Hex Bore Gears".
const OPTIONS_HTML = `
<div id="itoris_dynamicproductoptions_configuration" style="display: none;"><ul>
<div id="dynamic_option_id_1001" class="field">
  <label >Aluminum 3/8&quot; Hex Bore Gears</label>
  <div class="control"><div class="options-list" id="options-1001-list">
    <div class="field choice">
      <input type="checkbox" class="checkbox product-custom-option" name="options[1001][]" id="options_1001_2" value="10001"  price="10.99"  product-sku="WCP-0680" />
      <label class="label admin__field-label" for="options_1001_2"><span>14t Aluminum Spur Gear (20 DP, 3/8&quot; Hex Bore)</span><span class="price-notice" data-amount="10.99">+$10.99</span></label>
    </div>
  </div></div>
</div>
<div id="dynamic_option_id_1002" class="field">
  <label >Aluminum 1/2&quot; Hex Bore Gears</label>
  <div class="control"><div class="options-list" id="options-1002-list">
    <div class="field choice">
      <input type="checkbox" class="checkbox product-custom-option" name="options[1002][]" id="options_1002_2" value="20001"  price="10.99"  product-sku="WCP-0700" />
      <label class="label admin__field-label" for="options_1002_2"><span>18t Aluminum Spur Gear (20 DP, 1/2&quot; Hex Bore)</span><span class="price-notice">+$10.99</span></label>
    </div>
    <div class="field choice">
      <input type="checkbox" class="checkbox product-custom-option" name="options[1002][]" id="options_1002_9" value="20008"  price="14.99"  product-sku="WCP-0712" />
      <label class="label admin__field-label" for="options_1002_9"><span>42t Aluminum Spur Gear (20 DP, 1/2&quot; Hex Bore)</span><span class="price-notice">+$14.99</span></label>
    </div>
  </div></div>
</div>
<div id="dynamic_option_id_1003" class="field">
  <label >Notes for WCP</label>
  <div class="control"><input type="text" name="options[1003]" id="options_1003_text" /></div>
</div>
<div id="dynamic_option_id_1004" class="field">
  <label >Spacer length</label>
  <select name="options[1004]"><option value="">-- Please Select --</option>
    <option value="1" price="1.50" product-sku="WCP-0300">0.125in long +$1.50</option>
  </select>
</div>
</ul></div>`;

describe('reading a store\'s add-on options', () => {
  it('reads every choice with its name, part number and price, grouped as on the page', () => {
    const groups = parseItorisOptions(OPTIONS_HTML);
    assert.deepEqual(groups.map((g) => g.group), ['Aluminum 3/8" Hex Bore Gears', 'Aluminum 1/2" Hex Bore Gears', 'Spacer length']);
    assert.deepEqual(groups[1].choices[1], { label: '42t Aluminum Spur Gear (20 DP, 1/2" Hex Bore)', sku: 'WCP-0712', priceCents: 1499 });
  });

  it('puts the group named like the product first', () => {
    const groups = parseItorisOptions(OPTIONS_HTML, 'Aluminum 1/2" Hex Bore Gears');
    assert.equal(groups[0].group, 'Aluminum 1/2" Hex Bore Gears');
  });

  it('reads choices from a drop-down list, without the price suffix in the name', () => {
    const spacer = parseItorisOptions(OPTIONS_HTML).find((g) => g.group === 'Spacer length');
    assert.deepEqual(spacer.choices, [{ label: '0.125in long', sku: 'WCP-0300', priceCents: 150 }]);
  });

  it('leaves out fields with no part numbers, like a notes box', () => {
    assert.ok(!parseItorisOptions(OPTIONS_HTML).some((g) => g.group === 'Notes for WCP'));
  });

  it('finds nothing in an empty or unrelated page', () => {
    assert.deepEqual(parseItorisOptions(''), []);
    assert.deepEqual(parseItorisOptions('<div>no options here</div>'), []);
  });
});

describe('picking the size a search asked for', () => {
  const groups = parseItorisOptions(OPTIONS_HTML, 'Aluminum 1/2" Hex Bore Gears');

  it('finds the tooth count typed in the search', () => {
    assert.equal(choiceForQuery(groups, '42t 1/2 Hex Bore Gear').sku, 'WCP-0712');
    assert.equal(choiceForQuery(groups, '42 tooth gear').sku, 'WCP-0712');
  });

  it('prefers the product\'s own bore when both bores have that count', () => {
    const both = [{ group: '1/2"', choices: [{ label: '14t gear 1/2', sku: 'A' }] }, { group: '3/8"', choices: [{ label: '14t gear 3/8', sku: 'B' }] }];
    assert.equal(choiceForQuery(both, '14t').sku, 'A');
  });

  it('does not match 4t inside 14t, or pick anything without a tooth count', () => {
    assert.equal(choiceForQuery(groups, '4t gear'), undefined);
    assert.equal(choiceForQuery(groups, 'hex bore gear'), undefined);
  });
});

describe('a WCP product with add-on options', () => {
  let realFetch;
  let calls;
  const respond = (body) => ({ status: 200, ok: true, headers: new Headers(), text: async () => body });
  const productJs = JSON.stringify({
    id: 5568237764768, handle: 'aluminum-hex-bore-gears', title: 'Aluminum 1/2" Hex Bore Gears', description: '<p>Gears</p>',
    featured_image: '//wcproducts.com/cdn/gear.png',
    variants: [{ id: 35965846749344, title: 'Default Title', public_title: null, sku: '', price: 1599, available: true }],
  });
  beforeEach(() => {
    realFetch = globalThis.fetch;
    calls = [];
    clearCache();
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    clearCache();
  });

  it('comes with its options, asked for by product and variant', async () => {
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return respond(String(url).includes('itoris') ? OPTIONS_HTML : productJs);
    };
    const p = await product('wcp', 'aluminum-hex-bore-gears');
    assert.equal(p.choices[0].group, 'Aluminum 1/2" Hex Bore Gears');
    const optionsCall = calls.find((u) => u.includes('itoris'));
    assert.match(optionsCall, /controller=GetOptionConfig/);
    assert.match(optionsCall, /shop=wcp-robotics\.myshopify\.com/);
    assert.match(optionsCall, /product_id=5568237764768/);
    assert.match(optionsCall, /variant_id=35965846749344/);
  });

  it('still loads, without options, when the options server is down', async () => {
    globalThis.fetch = async (url) => {
      if (String(url).includes('itoris')) throw new Error('offline');
      return respond(productJs);
    };
    const p = await product('wcp', 'aluminum-hex-bore-gears');
    assert.equal(p.title, 'Aluminum 1/2" Hex Bore Gears');
    assert.equal(p.choices, undefined);
  });

  it('does not ask for options at stores without the options app', async () => {
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return respond(productJs);
    };
    await product('ttb', 'some-belt');
    assert.ok(!calls.some((u) => u.includes('itoris')));
  });
});
