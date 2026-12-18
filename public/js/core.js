// Shared helpers, app state, modals and rendering.

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  const spelling = spellcheckAttr(tag, attrs);
  if (spelling) el.setAttribute('spellcheck', spelling);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false || k === 'spellcheck') continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

// Whether a field underlines misspelled words: 'true', 'false', or null to leave it to the browser. Browsers
// don't agree on one-line boxes (Firefox never checks them on its own), so every box people write words in asks
// for it. Boxes for codes (part numbers, usernames, branch names) pass spellcheck: false.
export function spellcheckAttr(tag, attrs) {
  const asked = attrs?.spellcheck;
  if (asked != null) return asked === false || asked === 'false' ? 'false' : 'true';
  if (tag === 'textarea') return 'true';
  if (tag === 'input' && (!attrs?.type || attrs.type === 'text')) return 'true';
  return null;
}

// replaceChildren() that skips null/false children.
export function fill(el, ...children) {
  el.replaceChildren(...children.flat(Infinity).filter((c) => c != null && c !== false));
}

let onUnauthorized = () => {};
export function setUnauthorizedHandler(fn) {
  onUnauthorized = fn;
}

// Every request says which project it's for (the one picked in the header), so orders, custom parts and
// mechanisms come from, and are added to, that project.
// Hooks that undo.js plugs into, so this module needn't import it: `change` sees every request that changes data
// (and records how to undo it), `loaded` runs after the data reloads, `projectChanging` before switching projects.
export const hooks = { change: null, loaded: null, projectChanging: null };

export async function api(method, url, body) {
  if (method !== 'GET' && hooks.change) return hooks.change(method, url, body);
  return send(method, url, body);
}

// The request itself, without undo recording. undo.js uses it to replay and reverse changes.
export async function send(method, url, body) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (state.project) headers['X-Project'] = String(state.project);
  const res = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/login') && !url.startsWith('/api/setup')) {
    onUnauthorized();
    throw new Error('Please log in again.');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

export const money = (cents) => (cents == null || Number.isNaN(cents) ? '—' : `${cents < 0 ? '-' : ''}$${(Math.abs(cents) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
export const toCents = (dollars) => (dollars === '' || dollars == null ? null : Math.round(Number(dollars) * 100));
export const fromCents = (cents) => (cents == null || cents === '' ? '' : (Number(cents) / 100).toFixed(2));
export const lineTotal = (o) => (o.unit_price_cents || 0) * (o.quantity || 0);
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

let toastTimer;
let toastOffer = null;

// Puts a button (Undo, Redo) on the next toast, if one shows within a moment. Errors never get one.
export function offerToastAction(label, onClick, hint = '') {
  toastOffer = { label, onClick, hint, at: Date.now() };
}

export function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  const offer = !isError && toastOffer && Date.now() - toastOffer.at < 2000 ? toastOffer : null;
  toastOffer = null;
  el.replaceChildren(h('span', {}, msg));
  if (offer) {
    el.append(h('button', { type: 'button', class: 'toast-action', onclick: () => {
      clearTimeout(toastTimer);
      el.hidden = true;
      offer.onClick();
    } }, offer.label, offer.hint ? h('kbd', {}, offer.hint) : null));
  }
  // Reset the class and force a reflow so the slide-in plays again even if a toast is already showing.
  el.className = 'toast';
  el.hidden = false;
  void el.offsetWidth;
  el.className = 'toast entering' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.add('leaving');
    toastTimer = setTimeout(() => (el.hidden = true), 160);
  }, isError || offer ? 5000 : 2500);
}

// Runs an async action and shows its error as a toast instead of failing silently.
export async function attempt(fn, success) {
  try {
    const out = await fn();
    if (success) toast(success);
    return out;
  } catch (err) {
    toast(err.message, true);
    return undefined;
  }
}

export const prefs = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem('pt.' + key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem('pt.' + key, JSON.stringify(value));
    } catch {
      // storage unavailable (private window); preferences just won't stick
    }
  },
};

// ---------------------------------------------------------------------------
// State

export const state = {
  view: prefs.get('view', 'board'),
  user: null,
  suppliers: [],
  project: prefs.get('project', null), // id of the project being worked on (saved per browser)
  projects: [],
  mechanisms: [], // the current project's
  allMechanisms: [], // every project's (shared inventory can be tagged with any)
  settings: {},
  orders: [],
  inventory: [],
  users: [],
  vendors: [],
  customParts: [],
  columns: [],
  team: [],
  softwareTasks: [], // the current project's software board
  featureRequests: [],
  software: { stages: [], workTypes: [], priorities: [], prStates: [], requestStatuses: [] }, // fixed lists from the server
  selected: new Set(),
  ui: {
    // Which side of the project is open: mechanical (parts, orders, budget) or software (tasks, bugs, requests).
    workspace: prefs.get('workspace', 'mechanical') === 'software' ? 'software' : 'mechanical',
    swView: prefs.get('swView', 'board'), // board | list
    swSubsystem: '',
    swPerson: '',
    swType: '',
    swQuery: '',
    swBacklogOpen: prefs.get('swBacklogOpen', false),
    orderGroup: prefs.get('orderGroup', 'mechanism'),
    // Older saved tabs (open/needed/all) map to Approved.
    orderStatus: ['pending', 'approved', 'ordered', 'arrived', 'mine'].includes(prefs.get('orderStatus')) ? prefs.get('orderStatus') : 'approved',
    orderSort: prefs.get('orderSort', 'newest'),
    orderSupplier: '',
    orderMechanism: '',
    orderQuery: '',
    invGroup: prefs.get('invGroup', 'none'),
    invQuery: '',
    invLowOnly: false,
    boardMode: prefs.get('boardMode', 'custom'), // custom | cots
    boardView: prefs.get('boardView', 'board'), // board | list
    boardMech: '',
    boardPerson: '',
    boardProcess: '',
    boardSort: prefs.get('boardSort', 'board'), // board | tasks | due (order of cards within a column)
    boardQuery: '',
  },
};

export const STATUS_LABEL = { needed: 'Needed', ordered: 'Ordered', arrived: 'Arrived' };
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'];
export const ROLE_LABEL = { student: 'Student', mentor: 'Mentor', admin: 'Admin' };
const ROLE_RANK = { student: 0, mentor: 1, admin: 2 };

export const can = (role) => !!state.user && ROLE_RANK[state.user.role] >= ROLE_RANK[role];
export const isMentor = () => can('mentor');
// Students may edit their own requests until they're ordered.
export const canEditOrder = (o) => isMentor() || (o.created_by === state.user?.id && o.status === 'needed');

export const supplierByKey = (k) => state.suppliers.find((s) => s.key === k) ||
  (k ? state.suppliers.find((s) => s.custom && s.key.toLowerCase() === String(k).toLowerCase()) : undefined);
export const supplierName = (k) => supplierByKey(k)?.name || k || 'No supplier';
export const mechById = (id) => state.mechanisms.find((m) => m.id === id) || state.allMechanisms.find((m) => m.id === id);
export const currentProject = () => state.projects.find((p) => p.id === state.project) || null;
export const projectName = (id) => state.projects.find((p) => p.id === id)?.name || '';
// A mechanism's name, with its project added when it belongs to a different project than the one open.
export function mechLabel(m) {
  if (!m) return '';
  return m.project_id && m.project_id !== state.project && projectName(m.project_id) ? `${m.name} (${projectName(m.project_id)})` : m.name;
}
// Query string for plain links (downloads) that can't send the X-Project header.
export const projectQuery = () => (state.project ? `project=${state.project}` : '');

// Switch the whole app to another project and reload its orders, board and budget.
export async function setProject(id) {
  await hooks.projectChanging?.();
  state.project = Number(id);
  prefs.set('project', state.project);
  state.selected.clear();
  state.ui.boardMech = '';
  state.ui.orderMechanism = '';
  await refresh();
}
// The tabs each side of a project has. Tabs not listed for a side are hidden there.
export const WORKSPACE_VIEWS = {
  mechanical: ['board', 'tasks', 'orders', 'inventory', 'carts', 'budget', 'settings'],
  software: ['board', 'tasks', 'bugs', 'requests', 'settings'],
};
// The name next to the logo in the top bar: the side you're on. Clicking it opens the menu that switches sides.
export const brandName = () => (state.ui.workspace === 'software' ? 'Software' : 'Mechanical');

// Switch between the mechanical and software sides. A tab the other side doesn't have falls back to Board.
// The side to open on: your subgroup if you've picked one in Settings → Account, otherwise the side you used last.
export function startingWorkspace(user, lastUsed) {
  const sides = Object.keys(WORKSPACE_VIEWS);
  if (sides.includes(user?.subgroup)) return user.subgroup;
  return sides.includes(lastUsed) ? lastUsed : 'mechanical';
}

// Called when the app opens (or you sign in): go to your subgroup's side, keeping the last page if that side has it.
export function openOnSubgroup(user) {
  state.ui.workspace = startingWorkspace(user, state.ui.workspace);
  prefs.set('workspace', state.ui.workspace);
  if (!WORKSPACE_VIEWS[state.ui.workspace].includes(state.view)) {
    state.view = 'board';
    prefs.set('view', 'board');
  }
}

export function setWorkspace(ws) {
  state.ui.workspace = ws === 'software' ? 'software' : 'mechanical';
  prefs.set('workspace', state.ui.workspace);
  if (!WORKSPACE_VIEWS[state.ui.workspace].includes(state.view)) {
    state.view = 'board';
    prefs.set('view', 'board');
  }
  render();
}
export const subsystemList = () => (state.settings.software_subsystems || '').split('\n').map((s) => s.trim()).filter(Boolean);
export const approvalRequired = () => state.settings.require_approval === '1';
export const personName = (id) => state.team.find((u) => u.id === id)?.display_name || null;
export const processList = () => (state.settings.processes || '').split('\n').map((p) => p.trim()).filter(Boolean);
export const initials = (name) => (name || '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

export function variantUrl(product, variant) {
  const s = supplierByKey(product.supplier);
  if (s?.platform === 'shopify' && product.variants.length > 1 && variant?.id) return `${product.url}?variant=${variant.id}`;
  return product.url;
}

// How many of a product the team already has on the shelf.
export function inventoryFor({ supplier, variant_id, sku, name, product_id }, { productLevel = false } = {}) {
  const lower = (s) => (s || '').toLowerCase();
  const matches = state.inventory.filter((i) => {
    if (productLevel && supplier && product_id) return i.supplier === supplier && i.product_id === String(product_id);
    if (supplier && variant_id && i.supplier === supplier && i.variant_id === String(variant_id)) return true;
    if (sku && lower(i.sku) === lower(sku)) return true;
    if (!sku && !variant_id && name && lower(i.name) === lower(name)) return true;
    return false;
  });
  return { qty: matches.reduce((n, i) => n + i.quantity, 0), items: matches };
}

export const isLowStock = (i) => i.min_quantity > 0 && i.quantity < i.min_quantity;

// Open requests already covering an inventory item (so we don't suggest reordering twice).
export function openOrdersFor(item) {
  return state.orders.filter((o) => o.status !== 'arrived' && o.approval !== 'rejected' && inventoryFor(o).items.some((x) => x.id === item.id));
}

export function stockPill(match) {
  if (!match.items.length) return null;
  const where = [...new Set(match.items.map((i) => i.location).filter(Boolean))].join(', ');
  return h('span', { class: 'pill ' + (match.qty > 0 ? 'stock-ok' : 'stock-none'), title: where ? `Location: ${where}` : 'In inventory' },
    match.qty > 0 ? `Have ${match.qty}` : 'Out of stock');
}

export function supplierPill(key) {
  const s = supplierByKey(key);
  // The name sits in its own span so a narrow column can end it with "…"; the title shows the whole name.
  if (!s) return key ? h('span', { class: 'pill', title: key }, h('span', { class: 'pill-text' }, key)) : '—';
  return h('span', { class: 'pill', title: s.name }, h('span', { class: 'dot', style: { background: s.color } }), h('span', { class: 'pill-text' }, s.name));
}

export function mechPill(id) {
  const m = mechById(id);
  return m ? h('span', { class: 'pill', title: m.name }, h('span', { class: 'dot', style: { background: m.color } }), h('span', { class: 'pill-text' }, m.name)) : '—';
}

// ---------------------------------------------------------------------------
// Shipment tracking links

const CARRIERS = {
  UPS: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}`,
  FedEx: (n) => `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}`,
  USPS: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}`,
  DHL: (n) => `https://www.dhl.com/us-en/home/tracking.html?tracking-id=${encodeURIComponent(n)}`,
};
export const CARRIER_NAMES = Object.keys(CARRIERS);

export function detectCarrier(num) {
  const n = String(num || '').replace(/\s+/g, '').toUpperCase();
  if (/^1Z[0-9A-Z]{16}$/.test(n)) return 'UPS';
  if (/^(94|93|92|95)\d{18,20}$/.test(n) || /^[A-Z]{2}\d{9}US$/.test(n)) return 'USPS';
  if (/^(\d{12}|\d{15})$/.test(n)) return 'FedEx';
  if (/^\d{10}$/.test(n)) return 'DHL';
  return null;
}

export function trackingLink(o) {
  if (!o.tracking_number) return null;
  const carrier = o.carrier || detectCarrier(o.tracking_number);
  const url = CARRIERS[carrier]?.(o.tracking_number.replace(/\s+/g, ''));
  const label = `${carrier ? carrier + ' ' : ''}${o.tracking_number}`;
  return url ? h('a', { href: url, target: '_blank', rel: 'noopener' }, label) : label;
}

// ---------------------------------------------------------------------------
// Data loading + rendering

const views = {};
export function registerView(name, fn) {
  views[name] = fn;
}

export async function loadAll() {
  const [meta, orders, inventory, customParts, softwareTasks, featureRequests] = await Promise.all([
    api('GET', '/api/meta'), api('GET', '/api/orders'), api('GET', '/api/inventory'), api('GET', '/api/custom-parts'),
    api('GET', '/api/software-tasks'), api('GET', '/api/feature-requests'),
  ]);
  state.softwareTasks = softwareTasks;
  state.featureRequests = featureRequests;
  state.software = meta.software || state.software;
  state.user = meta.user;
  state.vendors = meta.vendors || [];
  state.suppliers = meta.suppliers.concat(state.vendors.map((v) => ({
    key: v.name, name: v.name, website: v.website, color: v.color, platform: 'manual',
    custom: true, vendorId: v.id, searchable: false, cartMode: null,
  })));
  // The server falls back to the first open project when the saved one is gone, so take its answer.
  state.project = meta.project.id;
  prefs.set('project', state.project);
  state.projects = meta.projects;
  state.mechanisms = meta.mechanisms;
  state.allMechanisms = meta.allMechanisms || meta.mechanisms;
  state.settings = meta.settings;
  state.orders = orders;
  state.inventory = inventory;
  state.customParts = customParts;
  state.columns = meta.columns;
  state.team = meta.team;
  state.onshapeConnected = meta.onshapeConnected;
  state.users = isMentor() ? await api('GET', '/api/users') : [];
  hooks.loaded?.();
}

export async function refresh() {
  await loadAll();
  render();
}

// The project switcher in the top bar: a button that slides a menu open (a native <select> can't be styled or
// animated). Archived projects stay reachable under their own heading. Keyboard: arrows move, Enter picks,
// Escape closes; clicking anywhere else closes it too.
let closeProjectMenu = null;
function renderProjectSwitcher() {
  const box = document.getElementById('project-box');
  if (!box) return;
  closeProjectMenu?.();
  const current = currentProject();
  const open = state.projects.filter((p) => !p.archived);
  const archived = state.projects.filter((p) => p.archived);

  const hadFocus = box.contains(document.activeElement); // keep keyboard focus here when the switcher is redrawn
  const button = h('button', { type: 'button', class: 'project-btn', 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
    'aria-label': `Project: ${current?.name || 'none'}`,
    title: 'Switch project. Orders, board and budget are kept per project; inventory is shared.' },
  h('span', { class: 'project-btn-name' }, current?.name || 'Project'),
  h('span', { class: 'project-chev', 'aria-hidden': 'true' }));

  const item = (p) => h('li', { role: 'option', class: 'project-opt', tabindex: -1, 'data-id': p.id, 'aria-selected': String(p.id === state.project) },
    h('span', { class: 'project-check', 'aria-hidden': 'true' }, p.id === state.project ? '✓' : ''),
    h('span', { class: 'project-opt-name' }, p.name));
  const manage = h('button', { type: 'button', class: 'project-manage', tabindex: -1 }, 'Manage projects…');
  const menu = h('div', { class: 'project-menu' },
    h('ul', { role: 'listbox', 'aria-label': 'Projects' },
      open.map(item),
      archived.length ? h('li', { class: 'project-group', role: 'presentation' }, 'Archived') : null,
      archived.map(item)),
    manage);

  const options = () => [...menu.querySelectorAll('.project-opt'), manage];
  const isOpen = () => box.classList.contains('open');
  function onOutside(e) {
    if (!box.contains(e.target)) close();
  }
  function close(focusButton = false) {
    if (!isOpen()) return;
    box.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside);
    closeProjectMenu = null;
    if (focusButton) button.focus();
  }
  function openMenu() {
    closeSideMenu?.();
    box.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', onOutside);
    closeProjectMenu = close;
    (menu.querySelector('[aria-selected="true"]') || options()[0])?.focus({ preventScroll: true });
  }
  function pick(id) {
    close(true);
    if (Number(id) !== state.project) attempt(() => setProject(id));
  }

  button.addEventListener('click', () => (isOpen() ? close() : openMenu()));
  button.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && !isOpen()) {
      e.preventDefault();
      openMenu();
    }
  });
  menu.addEventListener('click', (e) => {
    const opt = e.target.closest('.project-opt');
    if (opt) pick(opt.dataset.id);
  });
  manage.addEventListener('click', () => {
    close();
    prefs.set('settingsSection', 'projects');
    state.view = 'settings';
    prefs.set('view', 'settings');
    render();
  });
  menu.addEventListener('keydown', (e) => {
    const list = options();
    const at = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      list[(at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      list[e.key === 'Home' ? 0 : list.length - 1].focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      document.activeElement.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close();
    }
  });

  box.replaceChildren(button, menu);
  if (hadFocus) button.focus({ preventScroll: true });
}

// The counts on the software side's Bugs and Feature Requests tabs: bugs not yet done, and requests still
// waiting on a decision (new or under review).
export const openBugCount = (tasks) => tasks.filter((t) => t.work_type === 'bug' && t.stage !== 'done').length;
export const waitingRequestCount = (requests) => requests.filter((r) => r.status === 'new' || r.status === 'review').length;

// Phones show the tabs in a bar along the bottom with room for `slots` buttons. When a side has more tabs than
// that, the first ones stay in the bar and the rest go in a More menu (taking the last slot). `moreActive` says
// whether the open tab is one of those, so the More button can show as selected.
export function phoneTabs(views, active, slots = 5) {
  if (views.length <= slots) return { bar: views, more: [], moreActive: false };
  const more = views.slice(slots - 1);
  return { bar: views.slice(0, slots - 1), more, moreActive: more.includes(active) };
}

// The two sides of a project. The side switches the whole app, so it's chosen from the brand at the top left.
export const WORKSPACES = [['mechanical', 'Mechanical'], ['software', 'Software']];
const SIDE_DESCRIPTIONS = { mechanical: 'Parts, orders, inventory and budget', software: 'Tasks, bugs and feature requests' };

// What the side menu lists: each side, what's on it, and whether it's the one you're on.
export function sideOptions(current) {
  return WORKSPACES.map(([key, name]) => ({ key, name, desc: SIDE_DESCRIPTIONS[key], checked: key === current }));
}

// The brand ("1073 Software") is a button that opens the side menu. It's built once and then updated, so the name
// can fade from one side to the other. Keyboard: arrows move, Enter picks, Escape closes; clicking elsewhere closes it.
let closeSideMenu = null;
function renderSideMenu() {
  const box = document.getElementById('brand-box');
  if (!box) return;
  let button = box.querySelector('.brand-btn');
  if (!button) {
    const name = box.querySelector('.brand-name') || h('span', { class: 'brand-name' }, brandName());
    button = h('button', { type: 'button', class: 'brand-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' },
      // The space keeps "1073" and the side apart when it's read out ("1073 Software", not "1073Software").
      box.querySelector('.logo') || h('span', { class: 'logo' }, '1073'), ' ', name, h('span', { class: 'brand-chev', 'aria-hidden': 'true' }));
    const menu = h('div', { class: 'project-menu side-menu', role: 'menu', 'aria-label': 'Switch side' });
    box.replaceChildren(button, menu);
    wireSideMenu(box, button, menu);
  }
  // The spoken name starts with the words on the button ("1073 Software"), so voice control can find it by them.
  button.setAttribute('aria-label', `1073 ${brandName()}: switch side`);
  const menu = box.querySelector('.side-menu');
  menu.replaceChildren(
    h('div', { class: 'project-group', role: 'presentation' }, 'Side'),
    ...sideOptions(state.ui.workspace).map((o) => h('div', { role: 'menuitemradio', class: 'side-opt', tabindex: -1, 'data-side': o.key, 'aria-checked': String(o.checked) },
      h('span', { class: 'project-check', 'aria-hidden': 'true' }, o.checked ? '✓' : ''),
      h('span', { class: 'side-opt-text' }, h('span', { class: 'side-opt-name' }, o.name), h('span', { class: 'side-opt-desc' }, o.desc)))),
    h('button', { type: 'button', class: 'project-manage side-subgroup', tabindex: -1 }, 'Set the side that opens first…'));
}

function wireSideMenu(box, button, menu) {
  const items = () => [...menu.querySelectorAll('.side-opt, .side-subgroup')];
  const isOpen = () => box.classList.contains('open');
  const onOutside = (e) => { if (!box.contains(e.target)) close(); };
  function close(focusButton = false) {
    if (!isOpen()) return;
    box.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside);
    closeSideMenu = null;
    if (focusButton) button.focus();
  }
  function openMenu() {
    closeProjectMenu?.();
    box.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', onOutside);
    closeSideMenu = close;
    (menu.querySelector('[aria-checked="true"]') || items()[0])?.focus({ preventScroll: true });
  }
  button.addEventListener('click', () => {
    if (document.querySelector('.topbar.signed-out')) return;
    return isOpen() ? close() : openMenu();
  });
  button.addEventListener('keydown', (e) => {
    if (['ArrowDown', 'ArrowUp'].includes(e.key) && !isOpen()) {
      e.preventDefault();
      openMenu();
    }
  });
  menu.addEventListener('click', (e) => {
    const opt = e.target.closest('.side-opt');
    if (opt) {
      close(true);
      if (opt.dataset.side !== state.ui.workspace) setWorkspace(opt.dataset.side);
      return;
    }
    if (e.target.closest('.side-subgroup')) {
      close();
      prefs.set('settingsSection', 'account');
      state.view = 'settings';
      prefs.set('view', 'settings');
      render();
    }
  });
  menu.addEventListener('keydown', (e) => {
    const list = items();
    const at = list.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      list[(at + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length].focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      document.activeElement.click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close();
    }
  });
}

// How the tab bar should move when switching sides: tabs on both sides glide from where they were (dx, in px),
// and tabs that weren't there fade in, one after another (index). `before` and `after` map a tab's view to its left
// edge, in tab order.
export function tabMotion(before, after) {
  const out = [];
  let entering = 0;
  for (const [view, left] of after) {
    if (before.has(view)) {
      const dx = before.get(view) - left;
      if (Math.abs(dx) >= 1) out.push({ view, kind: 'move', dx });
    } else {
      out.push({ view, kind: 'enter', index: entering++ });
    }
  }
  return out;
}

// What moves in the top bar when the side changes: the project picker (the side's name before it changes width)
// and every visible tab. Keyed so tabMotion() can match them up before and after.
const topbarParts = (buttons) => [
  ...['project-box'].map((id) => [`#${id}`, document.getElementById(id)]),
  ...buttons.filter((b) => !b.hidden).map((b) => [b.dataset.view, b]),
].filter(([, el]) => el);
const lefts = (parts) => new Map(parts.map(([k, el]) => [k, el.getBoundingClientRect().left]));
const reducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
let lastWorkspace = null;

// Plays tabMotion() on the top bar, so swapping sides doesn't make anything jump.
function animateTopbar(buttons, before) {
  if (!before || reducedMotion()) return;
  const parts = topbarParts(buttons);
  const byKey = new Map(parts);
  for (const m of tabMotion(before, lefts(parts))) {
    const el = byKey.get(m.view);
    if (m.kind === 'move') {
      el.animate([{ transform: `translateX(${m.dx}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.16,1,.3,1)' });
    } else {
      el.animate([{ opacity: 0, transform: 'translateX(-6px)' }, { opacity: 1, transform: 'none' }],
        { duration: 260, delay: 40 + m.index * 35, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
    }
  }
}

export function render() {
  // Measure the top bar before anything in it changes, so switching sides can glide it into place.
  const tabButtons = [...document.querySelectorAll('#tabs > button[data-view]')];
  const switched = lastWorkspace !== null && lastWorkspace !== state.ui.workspace;
  const topbarBefore = switched ? lefts(topbarParts(tabButtons)) : null;
  lastWorkspace = state.ui.workspace;
  renderProjectSwitcher();
  renderSideMenu();
  const software = state.ui.workspace === 'software';
  if (!WORKSPACE_VIEWS[state.ui.workspace].includes(state.view)) state.view = 'board';
  const topbar = document.querySelector('.topbar');
  const brand = topbar?.querySelector('.brand');
  const brandEl = brand?.querySelector('.brand-name');
  if (brandEl && !topbar.classList.contains('signed-out') && brandEl.textContent !== brandName()) {
    brandEl.textContent = brandName();
    // Mechanical ↔ Software: fade the new name in rather than swapping it.
    if (switched && !reducedMotion()) {
      brandEl.animate([{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.16,1,.3,1)' });
    }
  }
  const pending = state.orders.filter((o) => o.approval === 'pending').length;
  tabButtons.forEach((b) => {
    b.hidden = !WORKSPACE_VIEWS[state.ui.workspace].includes(b.dataset.view);
    b.classList.toggle('active', b.dataset.view === state.view);
    if (b.dataset.view === 'tasks' && software) {
      // My tasks on the software side: open software tasks assigned to you, plus reviews waiting on you.
      b.querySelector('.badge')?.remove();
      const me = state.user?.id;
      const onIt = (t) => (t.assignees || (t.assigned_to ? [t.assigned_to] : [])).includes(me);
      const reviewing = (t) => (t.reviewers || (t.reviewer ? [t.reviewer] : [])).includes(me);
      const mine = state.softwareTasks.filter((t) => t.stage !== 'done' && (onIt(t) || (reviewing(t) && t.stage === 'review'))).length;
      if (mine) b.append(h('span', { class: 'badge quiet', title: 'Open software tasks and reviews for you' }, mine));
      return;
    }
    if (software && (b.dataset.view === 'bugs' || b.dataset.view === 'requests')) {
      b.querySelector('.badge')?.remove();
      const bugs = b.dataset.view === 'bugs';
      const count = bugs ? openBugCount(state.softwareTasks) : waitingRequestCount(state.featureRequests);
      if (count) b.append(h('span', { class: 'badge quiet', title: bugs ? 'Open bugs' : 'Requests waiting for a decision' }, count));
      return;
    }
    if (b.dataset.view === 'orders') {
      b.querySelector('.badge')?.remove();
      if (isMentor() && pending) b.append(h('span', { class: 'badge', title: 'Awaiting approval' }, pending));
    }
    // My tasks: how many open board tasks are assigned to you in this project.
    if (b.dataset.view === 'tasks') {
      b.querySelector('.badge')?.remove();
      const mine = state.customParts.reduce((n, p) => n + (p.tasks || []).filter((t) => t.assigned_to === state.user?.id && !t.done).length, 0);
      if (mine) b.append(h('span', { class: 'badge quiet', title: 'Open tasks assigned to you' }, mine));
    }
  });
  renderTabMore(tabButtons);
  animateTopbar(tabButtons, topbarBefore);
  // The software side has its own Board and My tasks, registered as sw-board and sw-tasks.
  const name = software && views['sw-' + state.view] ? 'sw-' + state.view : state.view;
  const root = document.getElementById('view');
  root.replaceChildren((views[name] || views.board)());
  animateView(root, `${name}:${state.project ?? ''}`);
}

// Phones: tabs past the bottom bar's slots are hidden there and listed in the More menu instead. The menu's
// entries carry the tab's data-view, so the tab bar's own click handler (js/main.js) opens them.
function renderTabMore(tabButtons) {
  const more = document.querySelector('#tabs .tab-more');
  const menu = document.querySelector('#tabs .tab-more-menu');
  if (!more || !menu) return;
  const shown = tabButtons.filter((b) => !b.hidden);
  const split = phoneTabs(shown.map((b) => b.dataset.view), state.view);
  for (const b of tabButtons) b.classList.toggle('tab-overflow', split.more.includes(b.dataset.view));
  more.hidden = !split.more.length;
  more.classList.toggle('active', split.moreActive);
  // Any count on a hidden tab shows as a dot on More.
  more.classList.toggle('has-badge', shown.some((b) => split.more.includes(b.dataset.view) && b.querySelector('.badge')));
  setTabMoreOpen(false);
  menu.replaceChildren(...shown.filter((b) => split.more.includes(b.dataset.view)).map((b) => {
    const item = b.cloneNode(true);
    item.className = 'tab-more-item' + (b.dataset.view === state.view ? ' active' : '');
    item.setAttribute('role', 'menuitem');
    return item;
  }));
}

export function setTabMoreOpen(open) {
  const more = document.querySelector('#tabs .tab-more');
  const menu = document.querySelector('#tabs .tab-more-menu');
  if (!more || !menu) return;
  if (more.hidden) open = false;
  menu.hidden = !open;
  more.setAttribute('aria-expanded', String(open));
  more.classList.toggle('open', open);
}

// Motion, Linear style: short, small and only when something actually changed. render() rebuilds the page on every
// update (typing in a filter, saving), so the page only fades in when you land on a different page or project, and
// only the thing you just added pops in: whoever creates it calls markNew() with its data-anim key before refreshing.
let lastViewKey = null;
const justAdded = new Set();

export function markNew(...keys) {
  for (const k of keys) justAdded.add(k);
}

function animateView(root, key) {
  // The class goes on the page element itself, so the next redraw (a fresh element) doesn't replay it.
  if (key !== lastViewKey) root.firstElementChild?.classList.add('view-enter');
  lastViewKey = key;
  if (!justAdded.size) return;
  for (const el of root.querySelectorAll('[data-anim]')) {
    if (justAdded.has(el.dataset.anim)) playOnce(el, 'item-new', 1200);
  }
  justAdded.clear();
}

// Adds a class that runs a CSS animation, then takes it off so it can run again next time.
// A timer rather than animationend, so it also clears when reduced motion turns the animation off.
export function playOnce(el, className, ms) {
  el.classList.remove(className);
  void el.offsetWidth;
  el.classList.add(className);
  setTimeout(() => el.classList.remove(className), ms);
}

export function seg(options, current, onPick) {
  return h('div', { class: 'seg' },
    options.map(([value, label]) =>
      h('button', { class: value === current ? 'active' : '', onclick: () => onPick(value) }, label)));
}

export function groupItems(items, key) {
  const groups = new Map();
  for (const it of items) {
    let gk, label, color;
    if (key === 'mechanism') {
      const m = mechById(it.mechanism_id);
      gk = m ? 'm' + m.id : 'none';
      label = m ? mechLabel(m) : 'Unassigned';
      color = m?.color || '#94a3b8';
    } else if (key === 'supplier') {
      gk = it.supplier || 'none';
      label = supplierName(it.supplier);
      color = supplierByKey(it.supplier)?.color || '#94a3b8';
    } else if (key === 'status') {
      gk = it.status;
      label = STATUS_LABEL[it.status];
      color = `var(--${it.status})`;
    } else if (key === 'location') {
      gk = it.location || 'none';
      label = it.location || 'No location';
      color = '#94a3b8';
    } else {
      gk = 'all';
      label = null;
    }
    if (!groups.has(gk)) groups.set(gk, { key: gk, label, color, items: [] });
    groups.get(gk).items.push(it);
  }
  const mechOrder = [...state.mechanisms, ...state.allMechanisms.filter((m) => m.project_id !== state.project)];
  const order = key === 'mechanism' ? mechOrder.map((m) => 'm' + m.id) : key === 'status' ? ['needed', 'ordered', 'arrived'] : null;
  return [...groups.values()].sort((a, b) => {
    if (a.key === 'none') return 1;
    if (b.key === 'none') return -1;
    if (order) return order.indexOf(a.key) - order.indexOf(b.key);
    return String(a.label).localeCompare(String(b.label));
  });
}

// Keeps typing smooth in a filter box that triggers a re-render.
export function rerenderKeepingFocus(input) {
  const pos = input.selectionStart;
  const placeholder = input.placeholder;
  render();
  const again = [...document.querySelectorAll('#view input[type=search]')].find((i) => i.placeholder === placeholder);
  if (again) {
    again.focus();
    again.setSelectionRange(pos, pos);
  }
}

// The page's filter box: it sits next to the page's add button and shows its keyboard shortcut (/) inside, until
// you click in or type. Escape clears it, or leaves it when it's already empty.
export const FILTER_SHORTCUT = '/';

// The page's search box: a magnifying glass, "Search…", and the / shortcut shown at the right edge.
// `label` names what it searches for screen readers ("Search tasks").
export function filterBox({ label = 'Search', placeholder = 'Search…', value, onInput }) {
  const glass = h('span', { class: 'filter-icon', 'aria-hidden': 'true' });
  glass.innerHTML = '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="7" cy="7" r="4.75"/><path d="M10.5 10.5 14 14"/></svg>';
  const input = h('input', {
    type: 'search', class: 'filter-input', placeholder, value, 'aria-label': label,
    'aria-keyshortcuts': FILTER_SHORTCUT,
    oninput: (e) => { onInput(e.target.value); rerenderKeepingFocus(e.target); },
    onkeydown: (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (!e.target.value) return e.target.blur();
      onInput('');
      rerenderKeepingFocus(e.target);
    },
  });
  return h('div', { class: 'filter-box' }, glass, input,
    h('kbd', { class: 'filter-kbd', 'aria-hidden': 'true', title: `Press ${FILTER_SHORTCUT} to search` }, FILTER_SHORTCUT));
}

// Single-key shortcuts only count when no Cmd, Ctrl or Alt is held (so Cmd+C still copies), nothing else has handled
// the key, no window is open, and you aren't typing in a field.
const isTyping = (t) => !!(t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)));
const isBareKey = (e, modalOpen) => !(e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || modalOpen || isTyping(e.target));

// Drag and drop. The slot a card dragged to height `y` lands in: before the first card whose middle is below it
// (`mids` are the cards' vertical middles, top to bottom), or at the end.
export function dropSlot(mids, y) {
  const i = mids.findIndex((m) => y < m);
  return i === -1 ? mids.length : i;
}

// Whether a dragleave really left `el`, rather than moving onto something inside it (a card in a column, the text
// in a drop box). Some browsers don't say where the pointer went; then it counts as left only once it's outside.
export function dragLeft(el, e) {
  if (e.relatedTarget) return !el.contains(e.relatedTarget);
  const r = el.getBoundingClientRect();
  return !(e.clientX >= r.left && e.clientX < r.right && e.clientY >= r.top && e.clientY < r.bottom);
}

// Whether a key press should jump to the page's filter box.
export function isFilterShortcut(e, { modalOpen = false } = {}) {
  return e.key === FILTER_SHORTCUT && isBareKey(e, modalOpen);
}

// Any of these creates something new on the page you're on (a part, an order, a task, a bug...). Shift doesn't
// matter (n and N both work); holding a key down opens one.
export const NEW_TASK_KEYS = ['n', 'c', 't'];
// Spread into the props of a page's main "create" control. A button is clicked; a text field (Settings' "new
// mechanism" box and the like) gets the cursor.
export const NEW_SHORTCUT = { 'data-new-task': '', 'aria-keyshortcuts': 'N C T' };
// What N / C / T does: use the page's create control, if it has one. Pages without one (My Tasks, Carts...) do
// nothing, and neither does Settings on the Software side.
export function newShortcutAction(control, { software = false, view = '' } = {}) {
  if (!control || (software && view === 'settings')) return null;
  return /^(INPUT|TEXTAREA|SELECT)$/.test(control.tagName) ? 'focus' : 'click';
}
export function isNewTaskShortcut(e, { modalOpen = false } = {}) {
  return NEW_TASK_KEYS.includes(String(e.key).toLowerCase()) && !e.repeat && isBareKey(e, modalOpen);
}

export function stat(label, value, extraClass = '') {
  return h('div', { class: `stat ${extraClass}` }, h('div', { class: 'k' }, label), h('div', { class: 'v' }, value));
}

export const field = (label, input, cls = '') => h('label', { class: `field ${cls}` }, h('span', {}, label), input);

// A button that opens a small menu of actions (More, the account menu). items: [{ label, onClick } | { label, href }].
// Clicking outside, pressing Escape or picking an item closes it; arrow keys move between items.
export function menuButton(label, items, { className = 'btn', ariaLabel = null, align = 'right' } = {}) {
  const box = h('div', { class: `menu-box align-${align}` });
  const button = h('button', { type: 'button', class: className, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': ariaLabel }, label);
  const close = (focusButton = false) => {
    if (!box.classList.contains('open')) return;
    box.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', onOutside);
    if (focusButton) button.focus();
  };
  function onOutside(e) {
    if (!box.contains(e.target)) close();
  }
  const entries = items.filter(Boolean).map((it) => {
    const attrs = { role: 'menuitem', class: 'menu-item' + (it.danger ? ' danger' : ''), tabindex: -1 };
    return it.href
      ? h('a', { ...attrs, href: it.href, onclick: () => close() }, it.label)
      : h('button', { ...attrs, type: 'button', onclick: () => { close(); it.onClick(); } }, it.label);
  });
  const menu = h('div', { class: 'menu-pop', role: 'menu' }, entries);
  button.addEventListener('click', () => {
    if (box.classList.contains('open')) return close();
    box.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', onOutside);
    entries[0]?.focus({ preventScroll: true });
  });
  menu.addEventListener('keydown', (e) => {
    const at = entries.indexOf(document.activeElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      entries[(at + (e.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length].focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close(true);
    } else if (e.key === 'Tab') {
      close();
    }
  });
  box.append(button, menu);
  return box;
}

// ---------------------------------------------------------------------------
// Modals

export function openModal(title, body, footer = [], size = '') {
  const root = document.getElementById('modal-root');
  const backdrop = h('div', { class: 'backdrop', onmousedown: (e) => e.target === backdrop && closeModal() },
    h('div', { class: `modal ${size}`, role: 'dialog', 'aria-label': title },
      h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { class: 'btn icon', onclick: closeModal, 'aria-label': 'Close' }, '✕')),
      h('div', { class: 'modal-body' }, body),
      footer.filter(Boolean).length ? h('div', { class: 'modal-foot' }, footer) : null));
  root.replaceChildren(backdrop);
  document.addEventListener('keydown', escClose);
}

function escClose(e) {
  if (e.key === 'Escape') closeModal();
}

export function closeModal() {
  document.removeEventListener('keydown', escClose);
  // Fade and shrink out, then remove. A window opened meanwhile replaces this one at once, so only remove this one.
  const backdrop = document.getElementById('modal-root').querySelector('.backdrop:not(.closing)');
  if (!backdrop) return;
  backdrop.classList.add('closing');
  setTimeout(() => backdrop.remove(), 140);
}

// ---------------------------------------------------------------------------
// Photos: shrink in the browser (max 1200px, JPEG) and upload. Returns the photo's URL.

export async function uploadImage(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('That file is not an image.');
  let blob = file;
  if (file.type !== 'image/gif') {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // transparent PNGs get a white background instead of black
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  }
  const res = await fetch('/api/uploads', { method: 'POST', headers: { 'Content-Type': blob.type }, body: blob });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Upload failed');
  return data.url;
}

// A photo box: Paste / Upload / Remove, plus drag-and-drop.
// While its dialog is open, Ctrl+V anywhere on the page pastes an image into it: a copied picture,
// a screenshot, or a copied image link (the server downloads it). getUrl/setUrl read and write the photo URL.
export function photoPicker({ getUrl, setUrl, label = 'Photo' }) {
  const input = h('input', { type: 'file', accept: 'image/*', hidden: true });
  const box = h('div', { class: 'photo-picker' });
  let busy = false;

  async function run(status, work) {
    if (busy) return;
    busy = true;
    draw(status);
    try {
      setUrl(await work());
    } catch (err) {
      toast(err.message, true);
    }
    busy = false;
    draw();
  }
  const take = (file) => file && run('Uploading…', () => uploadImage(file));
  const takeUrl = (url) => url && run('Getting image…', async () => (await api('POST', '/api/uploads/from-url', { url })).url);

  // Pull an image (a file, an <img> in copied HTML, or an image link) out of a paste or drop.
  const isImageLink = (t) => /^https?:\/\/\S+$/i.test(t) &&
    (/\.(jpe?g|png|webp|gif)(\?|#|$)/i.test(t) || /cdn\.shopify\.com|bigcommerce\.com|\/images?\//i.test(t));
  function fromTransfer(dt, { allowPlainLink }) {
    const file = [...(dt?.files || [])].find((f) => f.type.startsWith('image/')) ||
      [...(dt?.items || [])].find((i) => i.kind === 'file' && i.type.startsWith('image/'))?.getAsFile();
    if (file) return { file };
    const html = dt?.getData('text/html') || '';
    const src = html && new DOMParser().parseFromString(html, 'text/html').querySelector('img[src]')?.getAttribute('src');
    if (src && /^https?:/i.test(src)) return { url: src };
    const uri = (dt?.getData('text/uri-list') || '').split('\n').find((l) => l && !l.startsWith('#'))?.trim();
    if (uri && isImageLink(uri)) return { url: uri };
    const text = (dt?.getData('text/plain') || '').trim();
    if (allowPlainLink && isImageLink(text)) return { url: text };
    return null;
  }

  // "Paste image" button: reads the clipboard directly (browsers allow this on localhost and https).
  async function pasteFromClipboard() {
    try {
      for (const item of await navigator.clipboard.read()) {
        const type = item.types.find((t) => t.startsWith('image/'));
        if (type) return take(new File([await item.getType(type)], 'pasted', { type }));
      }
      const text = (await navigator.clipboard.readText()).trim();
      if (/^https?:\/\//i.test(text)) return takeUrl(text);
      toast('No image on the clipboard. Right-click a picture and choose "Copy image" first.', true);
    } catch {
      toast('Your browser blocked the Paste button. Press Ctrl+V (Cmd+V on Mac) instead.', true);
    }
  }

  function draw(status) {
    const url = getUrl();
    fill(box,
      url ? h('img', { src: url, alt: '' }) : h('div', { class: 'photo-empty' }, '📷'),
      h('div', { class: 'photo-actions' },
        h('div', { class: 'part-sub' }, status || (url ? label : `${label}: copy a picture anywhere and press Ctrl+V, or drop one here`)),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn small', disabled: busy, onclick: pasteFromClipboard }, 'Paste image'),
          h('button', { type: 'button', class: 'btn small', disabled: busy, onclick: () => input.click() }, url ? 'Upload another' : 'Upload file'),
          url ? h('button', { type: 'button', class: 'btn small danger', disabled: busy, onclick: () => { setUrl(null); draw(); } }, 'Remove') : null)),
      input);
  }

  input.addEventListener('change', () => {
    take(input.files[0]);
    input.value = '';
  });
  box.addEventListener('dragover', (e) => {
    e.preventDefault();
    box.classList.add('over');
  });
  box.addEventListener('dragleave', (e) => { if (dragLeft(box, e)) box.classList.remove('over'); });
  box.addEventListener('drop', (e) => {
    e.preventDefault();
    box.classList.remove('over');
    const got = fromTransfer(e.dataTransfer, { allowPlainLink: true });
    if (got?.file) take(got.file);
    else if (got?.url) takeUrl(got.url);
    else toast('Drop an image, or drag a picture from another tab.', true);
  });

  // Page-wide paste while this box is on screen. Plain text pasted into a text box is left alone;
  // a bare image link only counts when you're not typing in a field.
  // The listener removes itself once the dialog holding this box has closed.
  const onPaste = (e) => {
    if (!box.isConnected) {
      if (opened) document.removeEventListener('paste', onPaste);
      return;
    }
    const inField = e.target instanceof HTMLElement && e.target.matches('input, textarea, [contenteditable]');
    const got = fromTransfer(e.clipboardData, { allowPlainLink: !inField });
    if (!got) return;
    e.preventDefault();
    if (got.file) take(got.file);
    else takeUrl(got.url);
  };
  let opened = false; // the box is built before its dialog opens
  requestAnimationFrame(() => (opened = box.isConnected));
  document.addEventListener('paste', onPaste);

  draw();
  box.redraw = draw;
  return box;
}

// Light / dark / follow the computer. Saved per browser; index.html applies it before the page draws.
export function setTheme(t) {
  prefs.set('theme', t);
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
}

// How big everything is drawn: auto (scales with the screen) / small / normal / large. Same idea as the theme.
export function setSize(s) {
  prefs.set('size', s);
  if (s === 'auto') delete document.documentElement.dataset.size;
  else document.documentElement.dataset.size = s;
}

// ---------------------------------------------------------------------------
// Moving orders and custom parts to another project (mentors)

export const canMoveBetweenProjects = () => isMentor() && state.projects.length > 1;

// What a move did, in words: "Moved 3 orders and 1 part to 2027 Robot. 2 lost their mechanism..."
export function moveSummary(result, projectLabel) {
  const what = [result.orders && plural(result.orders, 'order'), result.parts && plural(result.parts, 'part')].filter(Boolean).join(' and ');
  if (!what) return `Nothing to move: already in ${projectLabel}.`;
  const lost = result.unassigned
    ? ` ${result.unassigned} ${result.unassigned === 1 ? 'is' : 'are'} now Unassigned (${projectLabel} has no mechanism with the same name).` : '';
  return `Moved ${what} to ${projectLabel}.${lost}`;
}

// Dialog: pick the project to move these orders / custom parts to. `label` says what is being moved.
export function openMoveToProject(label, { orderIds = [], partIds = [] }) {
  const others = state.projects.filter((p) => p.id !== state.project);
  const target = h('select', { 'aria-label': 'Move to project' },
    others.filter((p) => !p.archived).map((p) => h('option', { value: p.id }, p.name)),
    others.some((p) => p.archived) ? h('optgroup', { label: 'Archived' }, others.filter((p) => p.archived).map((p) => h('option', { value: p.id }, p.name))) : null);
  openModal('Move to another project', h('div', { class: 'form' },
    h('p', { class: 'full' }, h('strong', {}, label)),
    field('Move to', target, 'full'),
    h('p', { class: 'full note' }, 'Each one keeps its mechanism if the other project has one with the same name; otherwise it becomes Unassigned. Custom parts keep their stage and go to the bottom of that column.')), [
    h('button', { class: 'btn', onclick: closeModal }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: async () => {
      const project = state.projects.find((p) => p.id === Number(target.value));
      const result = await attempt(() => api('POST', `/api/projects/${project.id}/move`, { order_ids: orderIds, part_ids: partIds }));
      if (!result) return;
      closeModal();
      toast(moveSummary(result, project.name));
      refresh();
    } }, 'Move'),
  ], 'narrow');
  target.focus();
}
