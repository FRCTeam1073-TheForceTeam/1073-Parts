// Undo and redo (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z or Ctrl+Y) for the team's work: tasks, custom parts, orders,
// inventory, feature requests, checklist items, and the mechanisms, stages, suppliers and projects lists.
//
// It hooks into api() in core.js, so every change those pages make is recorded without each page doing anything:
//   - an edit (PATCH) remembers the old values of the fields it changed, and undo puts them back;
//   - a create remembers the new id, and undo deletes it (redo creates it again);
//   - a move remembers the old stage or column and the card it sat above;
//   - a delete is held back for DELETE_DELAY_MS and the item hidden, so undo just cancels it and nothing is lost
//     (photos, files, checklists, numbers and links all survive). Leaving the page sends it at once.
// Accounts, passwords, members, sign-in, Onshape keys and team-wide settings are deliberately not undoable.
//
// The rules (which requests count, what changed, where a card sat, the stack, the shortcut, the delayed deletes)
// are plain functions so the unit tests can check them; installUndo() wires them to the page.
import { state, send, hooks, toast, refresh, offerToastAction } from './core.js';

export const UNDO_LIMIT = 50;
export const DELETE_DELAY_MS = 10000;

// Where each kind of row lives in the browser's state, and how to talk about one.
// `deferDelete`: deletes wait so they can be undone. Lists without it (mechanisms, stages, suppliers, projects)
// delete at once, as before, behind their own confirmations.
export const COLLECTIONS = {
  'software-tasks': { key: 'softwareTasks', noun: 'task', name: (t) => `#${t.number} ${t.title}`, deferDelete: true, group: 'stage' },
  'feature-requests': { key: 'featureRequests', noun: 'request', name: (r) => r.title, deferDelete: true },
  'custom-parts': { key: 'customParts', noun: 'part', name: (p) => p.name, deferDelete: true, group: 'column_id' },
  orders: { key: 'orders', noun: 'order', name: (o) => o.name, deferDelete: true },
  inventory: { key: 'inventory', noun: 'inventory item', name: (i) => i.name, deferDelete: true },
  tasks: { key: null, noun: 'checklist item', name: (t) => t.text, deferDelete: true }, // lives inside each custom part
  mechanisms: { key: 'mechanisms', noun: 'mechanism', name: (m) => m.name },
  'board-columns': { key: 'columns', noun: 'stage', name: (c) => c.name },
  vendors: { key: 'vendors', noun: 'supplier', name: (v) => v.name },
  projects: { key: 'projects', noun: 'project', name: (p) => p.name, noCreate: true },
};

// Which requests can be undone, and how. Anything else returns null and is sent as it is.
export function parseChange(method, url) {
  const path = String(url).split('?')[0];
  let m;
  if (method === 'POST' && (m = path.match(/^\/api\/(software-tasks|custom-parts)\/(\d+)\/move$/))) {
    return { kind: 'move', collection: m[1], id: Number(m[2]) };
  }
  if (method === 'POST' && (m = path.match(/^\/api\/custom-parts\/(\d+)\/tasks$/))) {
    return { kind: 'create', collection: 'tasks', parentId: Number(m[1]) };
  }
  if (method === 'POST' && path === '/api/orders/bulk-status') return { kind: 'bulk-status', collection: 'orders' };
  if (method === 'POST' && (m = path.match(/^\/api\/(orders|custom-parts)\/bulk$/))) return { kind: 'bulk-create', collection: m[1] };
  if ((m = path.match(/^\/api\/([a-z-]+)\/(\d+)$/)) && COLLECTIONS[m[1]]) {
    if (method === 'PATCH') return { kind: 'edit', collection: m[1], id: Number(m[2]) };
    if (method === 'DELETE' && COLLECTIONS[m[1]].deferDelete) return { kind: 'delete', collection: m[1], id: Number(m[2]) };
    return null;
  }
  if (method === 'POST' && (m = path.match(/^\/api\/([a-z-]+)$/)) && COLLECTIONS[m[1]] && !COLLECTIONS[m[1]].noCreate) {
    return { kind: 'create', collection: m[1] };
  }
  return null;
}

// The fields an edit really changes: their old values (to undo) and new values (to redo). Null if nothing changes,
// so saving a window without touching it doesn't fill the undo list. '' and null count as the same empty value.
export function changedValues(entity, body) {
  if (!entity || !body || typeof body !== 'object') return null;
  const norm = (v) => (v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  const before = {};
  const after = {};
  for (const [k, v] of Object.entries(body)) {
    if (!(k in entity) || norm(entity[k]) === norm(v)) continue;
    before[k] = entity[k] ?? null;
    after[k] = v;
  }
  return Object.keys(before).length ? { before, after } : null;
}

// Where a card sits: its stage or column, and the card right below it (null at the bottom), in board order.
export function positionOf(items, id, groupOf) {
  const item = items.find((x) => x.id === id);
  if (!item) return null;
  const group = groupOf(item);
  const column = items.filter((x) => groupOf(x) === group)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.id - b.id);
  const below = column[column.indexOf(item) + 1];
  return { group, beforeId: below ? below.id : null };
}

// The undo and redo lists. Each entry has async undo() and redo(). A new change clears redo; a failed undo or redo
// drops the entry (it would only fail again) and passes the error on.
export function createUndoStack(limit = UNDO_LIMIT) {
  const done = [];
  const undone = [];
  return {
    push(entry) {
      done.push(entry);
      if (done.length > limit) done.shift();
      undone.length = 0;
    },
    async undo() {
      const entry = done.pop();
      if (!entry) return null;
      await entry.undo();
      undone.push(entry);
      return entry;
    },
    async redo() {
      const entry = undone.pop();
      if (!entry) return null;
      await entry.redo();
      done.push(entry);
      return entry;
    },
    // Forget one entry, wherever it is (a delete that has now really happened can't be undone).
    drop(entry) {
      for (const list of [done, undone]) {
        const i = list.indexOf(entry);
        if (i >= 0) list.splice(i, 1);
      }
    },
    clear() {
      done.length = 0;
      undone.length = 0;
    },
    get sizes() {
      return { undo: done.length, redo: undone.length };
    },
  };
}

// Which shortcut a key press is, if any. Typing fields keep their own text undo, and nothing happens behind an
// open window.
const TEXT_INPUTS = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number', 'date', '']);
export function undoShortcut(e, { modalOpen = false } = {}) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented || modalOpen) return null;
  const t = e.target;
  if (t && (t.isContentEditable || t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && TEXT_INPUTS.has(String(t.type || '').toLowerCase())))) return null;
  const key = String(e.key).toLowerCase();
  if (key === 'z') return e.shiftKey ? 'redo' : 'undo';
  if (key === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey) return 'redo';
  return null;
}

// "⌘Z" on a Mac, "Ctrl+Z" elsewhere, for the hint on the toast.
export const shortcutHint = (isMac, redo = false) => (isMac ? (redo ? '⇧⌘Z' : '⌘Z') : (redo ? 'Ctrl+Y' : 'Ctrl+Z'));

// Deletes that wait before they're sent. schedule() starts the wait, cancel() stops it (that's the undo),
// flush() sends everything now (leaving the page, signing out, switching projects).
export function createDeferredDeletes({ sendDelete, delayMs = DELETE_DELAY_MS, setTimer = setTimeout, clearTimer = clearTimeout, onCommitted = () => {}, onFailed = () => {} }) {
  const pending = new Map(); // key -> { url, timer, item }
  const commit = async (key) => {
    const p = pending.get(key);
    if (!p) return;
    pending.delete(key);
    clearTimer(p.timer);
    try {
      await sendDelete(p.url);
      onCommitted(p.item);
    } catch (err) {
      onFailed(p.item, err);
    }
  };
  return {
    schedule(key, url, item) {
      if (pending.has(key)) clearTimer(pending.get(key).timer);
      pending.set(key, { url, item, timer: setTimer(() => commit(key), delayMs) });
    },
    cancel(key) {
      const p = pending.get(key);
      if (!p) return false;
      clearTimer(p.timer);
      pending.delete(key);
      return true;
    },
    has: (key) => pending.has(key),
    items: () => [...pending.values()].map((p) => p.item),
    async flush() {
      await Promise.all([...pending.keys()].map(commit));
    },
    // For a page that's closing: hand every waiting delete to `fire` (a keepalive request) without waiting.
    drain(fire) {
      for (const [key, p] of pending) {
        clearTimer(p.timer);
        pending.delete(key);
        fire(p.url);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Wiring (not unit tested): records changes made through api(), runs the shortcuts, hides waiting deletes.

const stack = createUndoStack();
const refs = new Map(); // "collection:id" -> { collection, id }, shared so a re-created row keeps its entries working
let busy = false;

function refFor(collection, id) {
  const k = `${collection}:${id}`;
  if (!refs.has(k)) refs.set(k, { collection, id });
  return refs.get(k);
}
function moveRef(ref, newId) {
  refs.delete(`${ref.collection}:${ref.id}`);
  ref.id = newId;
  refs.set(`${ref.collection}:${newId}`, ref);
}
const urlOf = (ref) => `/api/${ref.collection}/${ref.id}`;

function rowsOf(collection) {
  if (collection === 'tasks') return state.customParts.flatMap((p) => p.tasks || []);
  const key = COLLECTIONS[collection]?.key;
  return key ? state[key] || [] : [];
}
const findRow = (collection, id) => rowsOf(collection).find((x) => x.id === id);
const nameOf = (collection, row) => (row ? COLLECTIONS[collection].name(row) : '');
const describe = (verb, collection, row) => {
  const name = nameOf(collection, row);
  return `${verb} ${COLLECTIONS[collection].noun}${name ? ` “${name.length > 40 ? name.slice(0, 39) + '…' : name}”` : ''}`;
};

const isMac = () => /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || globalThis.navigator?.userAgent || '');

function record(entry) {
  stack.push(entry);
  // Whatever toast the page shows next (Saved, Task deleted, …) gets an Undo button.
  offerToastAction('Undo', runUndo, shortcutHint(isMac()));
}

const deletes = createDeferredDeletes({
  sendDelete: (url) => send('DELETE', url),
  onCommitted: (item) => stack.drop(item.entry),
  onFailed: (item, err) => {
    stack.drop(item.entry);
    toast(`Couldn't delete ${COLLECTIONS[item.ref.collection].noun}: ${err.message}`, true);
    refresh();
  },
});

// Hide rows whose delete is still waiting, so a reload doesn't bring them back.
function hideWaitingDeletes() {
  for (const { ref } of deletes.items()) {
    if (ref.collection === 'tasks') {
      for (const p of state.customParts) if (p.tasks) p.tasks = p.tasks.filter((t) => t.id !== ref.id);
    } else {
      const key = COLLECTIONS[ref.collection].key;
      state[key] = state[key].filter((x) => x.id !== ref.id);
    }
  }
}

function deferDelete(ref, entry) {
  deletes.schedule(`${ref.collection}:${ref.id}`, urlOf(ref), { ref, entry });
  hideWaitingDeletes();
}

async function onChange(method, url, body) {
  if (url === '/api/logout') await deletes.flush();
  const change = parseChange(method, url);
  if (!change) return send(method, url, body);
  const { kind, collection } = change;
  const spec = COLLECTIONS[collection];

  if (kind === 'edit') {
    const row = findRow(collection, change.id);
    const diff = changedValues(row, body);
    const result = await send(method, url, body);
    if (diff) {
      const ref = refFor(collection, change.id);
      record({ label: describe('edit to', collection, row),
        undo: () => send('PATCH', urlOf(ref), diff.before), redo: () => send('PATCH', urlOf(ref), diff.after) });
    }
    return result;
  }

  if (kind === 'create') {
    const result = await send(method, url, body);
    if (result?.id) {
      const ref = refFor(collection, result.id);
      const parent = change.parentId ? refFor('custom-parts', change.parentId) : null;
      record({ label: describe('adding', collection, result),
        undo: () => send('DELETE', urlOf(ref)),
        redo: async () => moveRef(ref, (await send('POST', parent ? `/api/custom-parts/${parent.id}/tasks` : url, body)).id) });
    }
    return result;
  }

  if (kind === 'bulk-create') {
    const result = await send(method, url, body);
    if (Array.isArray(result) && result.length) {
      const made = result.map((r) => refFor(collection, r.id));
      record({ label: `importing ${made.length} ${spec.noun}${made.length === 1 ? '' : 's'}`,
        undo: () => Promise.all(made.map((ref) => send('DELETE', urlOf(ref)))),
        redo: async () => (await send('POST', url, body)).forEach((r, i) => made[i] && moveRef(made[i], r.id)) });
    }
    return result;
  }

  if (kind === 'move') {
    const firstColumn = state.columns[0]?.id;
    const groupOf = collection === 'custom-parts' ? (p) => p.column_id || firstColumn : (t) => t[spec.group];
    const row = findRow(collection, change.id);
    const was = positionOf(rowsOf(collection), change.id, groupOf);
    const result = await send(method, url, body);
    const moved = was && (String(was.group) !== String(body?.[spec.group]) || (was.beforeId ?? null) !== (body?.before_id ?? null));
    if (moved) {
      const ref = refFor(collection, change.id);
      const below = was.beforeId != null ? refFor(collection, was.beforeId) : null;
      record({ label: describe('moving', collection, row),
        undo: () => send('POST', `${urlOf(ref)}/move`, { [spec.group]: was.group, before_id: below ? below.id : null }),
        redo: () => send('POST', `${urlOf(ref)}/move`, body) });
    }
    return result;
  }

  if (kind === 'bulk-status') {
    const before = (body?.ids || []).map((id) => findRow('orders', id)).filter(Boolean).map((o) => ({ ref: refFor('orders', o.id), status: o.status }));
    const result = await send(method, url, body);
    if (before.length) {
      record({ label: `marking ${before.length} order${before.length === 1 ? '' : 's'} ${body.status}`,
        undo: () => Promise.all(before.map(({ ref, status }) => send('PATCH', urlOf(ref), { status }))),
        redo: () => send('POST', url, { ...body, ids: before.map(({ ref }) => ref.id) }) });
    }
    return result;
  }

  if (kind === 'delete') {
    const row = findRow(collection, change.id);
    const ref = refFor(collection, change.id);
    const entry = { label: describe('deleting', collection, row),
      undo: async () => { deletes.cancel(`${ref.collection}:${ref.id}`); },
      redo: async () => deferDelete(ref, entry) };
    deferDelete(ref, entry);
    record(entry);
    return {};
  }

  return send(method, url, body);
}

async function run(which) {
  if (busy) return;
  busy = true;
  try {
    const entry = await (which === 'undo' ? stack.undo() : stack.redo());
    if (!entry) return toast(which === 'undo' ? 'Nothing to undo' : 'Nothing to redo');
    await refresh();
    if (which === 'undo') offerToastAction('Redo', runRedo, shortcutHint(isMac(), true));
    else offerToastAction('Undo', runUndo, shortcutHint(isMac()));
    toast(`${which === 'undo' ? 'Undid' : 'Redid'} ${entry.label}`);
  } catch (err) {
    toast(`Couldn't ${which}: ${err.message}`, true);
    refresh();
  } finally {
    busy = false;
  }
}
export const runUndo = () => run('undo');
export const runRedo = () => run('redo');

export function installUndo() {
  hooks.change = onChange;
  hooks.loaded = hideWaitingDeletes;
  // Another project's ids mean nothing here: send waiting deletes and start a fresh list.
  hooks.projectChanging = async () => {
    await deletes.flush();
    stack.clear();
  };
  document.addEventListener('keydown', (e) => {
    const which = undoShortcut(e, { modalOpen: !!document.querySelector('#modal-root .backdrop:not(.closing)') });
    if (!which) return;
    e.preventDefault();
    run(which);
  });
  // Closing or leaving the page: send waiting deletes now, with keepalive so they survive the page going away.
  addEventListener('pagehide', () => deletes.drain((url) => fetch(url, {
    method: 'DELETE', keepalive: true, headers: state.project ? { 'X-Project': String(state.project) } : {},
  })));
}
