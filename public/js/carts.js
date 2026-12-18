// Carts tab + "Generate cart": fill a supplier's cart with every approved, needed part.
import {
  h, api, money, lineTotal, plural, toast, state, supplierByKey, groupItems,
  openModal, closeModal, isMentor, approvalRequired, prefs, render,
} from './core.js';
import { openPlacedOrderModal } from './orders.js';

// Can this order be put in the supplier's cart automatically?
export function cartable(s, o) {
  return { shopify: !!o.variant_id, bigcommerce: !!o.product_id, swyft: !!o.url, mcmaster: !!o.sku }[s.platform] ?? false;
}

// Not every part from a supplier is ordered at once. A mentor unticks the parts left for later; the rest are "chosen"
// and are the only ones the cart, the total and "Mark ordered" use. `skipped` holds the unticked order ids.
export function cartPick(approved, skipped, s) {
  const chosen = approved.filter((o) => !skipped.has(o.id));
  const auto = s?.cartMode ? chosen.filter((o) => cartable(s, o)) : [];
  return { chosen, total: chosen.reduce((n, o) => n + lineTotal(o), 0), auto, manual: chosen.length - auto.length };
}

// The unticked parts are remembered on this browser until they're ordered (or no longer needed): ids that aren't
// waiting any more are dropped, so the list doesn't grow forever.
export function pruneSkipped(skipped, waitingIds) {
  const waiting = new Set(waitingIds);
  return new Set([...skipped].filter((id) => waiting.has(id)));
}

const loadSkipped = () => new Set(prefs.get('cartSkipped', []));
function saveSkipped(skipped) {
  prefs.set('cartSkipped', [...skipped]);
  render();
}

export function renderCarts() {
  const needed = state.orders.filter((o) => o.status === 'needed' && o.approval !== 'rejected');
  if (!needed.length) return h('div', { class: 'empty' }, 'Nothing is marked "Needed" right now, so there are no carts to build.');
  const mentor = isMentor();
  const skipped = pruneSkipped(loadSkipped(), needed.map((o) => o.id));

  return h('div', {},
    h('p', { class: 'note' }, mentor
      ? 'Every "Needed" part, grouped by supplier. "Generate cart" fills that supplier\'s cart on their website so you can check out there. Untick the parts you\'re not ordering this time; they stay here for later.'
      : 'Every "Needed" part, grouped by supplier. A mentor places the orders.'),
    h('div', { class: 'cards' }, groupItems(needed, 'supplier').map((g) => {
      const s = supplierByKey(g.key);
      const approved = g.items.filter((o) => o.approval === 'approved');
      const pending = g.items.filter((o) => o.approval === 'pending');
      const { chosen, total, auto, manual } = cartPick(approved, skipped, s);
      const ids = chosen.map((o) => o.id);
      const partial = chosen.length < approved.length;
      // Mentors tick the approved parts going into this order; parts awaiting approval can't be ordered yet.
      const line = (o) => {
        const text = `${o.quantity} × ${o.name}${o.approval === 'pending' ? ' (awaiting approval)' : ''}`;
        if (!mentor || o.approval !== 'approved') return h('li', { class: o.approval === 'pending' ? 'muted' : '' }, text);
        const on = !skipped.has(o.id);
        return h('li', { class: on ? '' : 'left-out' }, h('label', {},
          h('input', { type: 'checkbox', checked: on, onchange: (e) => {
            if (e.target.checked) skipped.delete(o.id);
            else skipped.add(o.id);
            saveSkipped(skipped);
          } }),
          h('span', {}, text)));
      };
      const setAll = (on) => {
        for (const o of approved) on ? skipped.delete(o.id) : skipped.add(o.id);
        saveSkipped(skipped);
      };
      return h('div', { class: 'card' },
        h('h3', {}, h('span', { class: 'dot', style: { background: g.color } }), g.label),
        h('div', { class: 'row' }, h('span', { class: 'total' }, money(total)),
          h('span', { class: 'note' }, partial ? `${chosen.length} of ${plural(approved.length, 'line')}` : plural(approved.length, 'line')),
          mentor && approved.length > 1 ? h('span', { class: 'cart-bulk' },
            h('button', { type: 'button', class: 'chip chip-all', disabled: !partial, onclick: () => setAll(true) }, 'Select all'),
            h('button', { type: 'button', class: 'chip chip-all', disabled: !chosen.length, onclick: () => setAll(false) }, 'Deselect all')) : null),
        h('ul', { class: mentor ? 'cart-lines' : '' }, g.items.map(line)),
        pending.length && approvalRequired() ? h('div', { class: 'note' }, `${pending.length} awaiting approval won't be added until a mentor approves them.`) : null,
        s?.cartMode && manual ? h('div', { class: 'warn-box' }, `${manual} part(s) were entered by hand and can't be added automatically.`) : null,
        mentor ? h('div', { class: 'row' },
          s?.cartMode ? h('button', { class: 'btn primary', disabled: !auto.length, onclick: () => generateCart(s.key, ids) }, 'Generate cart')
            : h('span', { class: 'note' }, 'No automatic cart for this supplier.'),
          approved.length ? h('button', { class: 'btn', disabled: !chosen.length, onclick: () => openPlacedOrderModal(ids, g.label) },
            !chosen.length ? 'Mark ordered…' : partial ? `Mark ${chosen.length} ordered…` : 'Mark all ordered…') : null) : null);
    })));
}

export async function generateCart(supplierKey, orderIds) {
  let cart;
  try {
    cart = await api('POST', '/api/cart', { supplier: supplierKey, orderIds });
  } catch (err) {
    return toast(err.message, true);
  }
  const s = supplierByKey(supplierKey);
  const added = cart.orderIds.filter((id) => !cart.skipped.some((x) => x.orderIds.includes(id)));
  const skippedBox = cart.skipped.length
    ? h('div', { class: 'warn-box' }, 'Not added (no supplier product link): ', cart.skipped.map((x) => x.name).join(', '), '. Add these on the website yourself.')
    : null;

  let body;
  if (cart.mode === 'permalink') {
    body = h('div', { class: 'steps' },
      h('p', {}, `Opens ${s.name} with ${plural(added.length, 'part')} in the cart.`),
      h('p', { class: 'note' }, `Heads up: this link replaces whatever is already in your ${s.name} cart on this browser.`),
      skippedBox,
      h('div', {}, h('a', { class: 'btn primary', href: cart.url, target: '_blank', rel: 'noopener' }, `Open ${s.name} cart ↗`)));
  } else if (cart.mode === 'paste') {
    const text = h('textarea', { rows: Math.min(12, cart.text.split('\n').length + 1), readonly: true, class: 'mono', spellcheck: false }, cart.text);
    body = h('div', { class: 'steps' },
      h('p', {}, `${s.name} can't be filled by a link. Copy this list, open ${s.name}'s order page, click "Paste part numbers and quantities", and paste it there.`),
      text,
      skippedBox,
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', onclick: async () => {
          try {
            await navigator.clipboard.writeText(cart.text);
            toast('Copied');
          } catch {
            text.select();
            toast('Press Ctrl+C to copy');
          }
        } }, 'Copy list'),
        h('a', { class: 'btn', href: cart.cartUrl, target: '_blank', rel: 'noopener' }, `Open ${s.name} order page ↗`)));
  } else {
    const sequential = cart.mode === 'sequential';
    const steps = cart.steps.map((st) => {
      const row = h('div', { class: 'step' },
        h('span', { class: 'grow' }, `${st.quantity} × ${st.name}`),
        h('button', { class: 'btn small primary', onclick: () => {
          // Re-use one named tab so every add lands in the same session/cart.
          window.open(st.url, `${s.key}-cart`);
          row.classList.add('done');
        } }, sequential ? 'Add' : 'Open'));
      return row;
    });
    body = h('div', { class: 'steps' },
      h('p', {}, sequential
        ? `${s.name} only lets sites add one product at a time. Click "Add" on each line, in order; they all open in the same ${s.name} tab.`
        : `${s.name} doesn't support adding to the cart from another site. "Open" shows each product page in the same tab; pick the quantity and add it there.`),
      steps,
      skippedBox,
      h('div', {}, h('a', { class: 'btn', href: cart.cartUrl, target: `${s.key}-cart` }, `View ${s.name} cart ↗`)));
  }

  openModal(`Generate ${s.name} cart`, body, [
    h('button', { class: 'btn', onclick: closeModal }, 'Close'),
    added.length ? h('button', { class: 'btn primary', onclick: () => { closeModal(); openPlacedOrderModal(added, s.name); } }, 'I placed the order…') : null,
  ], 'narrow');
}
