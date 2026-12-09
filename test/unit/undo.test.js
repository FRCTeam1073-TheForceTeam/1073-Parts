// Undo and redo rules in public/js/undo.js. The module loads in Node: it touches the page only in installUndo().
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseChange, changedValues, positionOf, createUndoStack, undoShortcut, shortcutHint, createDeferredDeletes,
  COLLECTIONS, UNDO_LIMIT,
} from '../../public/js/undo.js';

describe('parseChange', () => {
  it('treats an edit to a task, part, order or inventory item as undoable', () => {
    for (const c of ['software-tasks', 'custom-parts', 'orders', 'inventory', 'feature-requests', 'tasks']) {
      assert.deepEqual(parseChange('PATCH', `/api/${c}/7`), { kind: 'edit', collection: c, id: 7 }, c);
    }
  });

  it('treats creating a task, part, order or inventory item as undoable', () => {
    for (const c of ['software-tasks', 'custom-parts', 'orders', 'inventory', 'feature-requests']) {
      assert.deepEqual(parseChange('POST', `/api/${c}`), { kind: 'create', collection: c }, c);
    }
  });

  it('treats adding a checklist item to a part as creating it', () => {
    assert.deepEqual(parseChange('POST', '/api/custom-parts/4/tasks'), { kind: 'create', collection: 'tasks', parentId: 4 });
  });

  it('treats dragging a card on either board as a move', () => {
    assert.deepEqual(parseChange('POST', '/api/software-tasks/3/move'), { kind: 'move', collection: 'software-tasks', id: 3 });
    assert.deepEqual(parseChange('POST', '/api/custom-parts/9/move'), { kind: 'move', collection: 'custom-parts', id: 9 });
  });

  it('holds back deletes of work items so they can be undone', () => {
    assert.deepEqual(parseChange('DELETE', '/api/orders/12'), { kind: 'delete', collection: 'orders', id: 12 });
    assert.deepEqual(parseChange('DELETE', '/api/tasks/5'), { kind: 'delete', collection: 'tasks', id: 5 });
  });

  it('leaves deletes of mechanisms, stages, suppliers and projects alone', () => {
    for (const c of ['mechanisms', 'board-columns', 'vendors', 'projects']) assert.equal(parseChange('DELETE', `/api/${c}/2`), null, c);
  });

  it('still records renames in those lists', () => {
    assert.equal(parseChange('PATCH', '/api/mechanisms/2').kind, 'edit');
    assert.equal(parseChange('PATCH', '/api/projects/1').kind, 'edit');
  });

  it('does not offer to undo creating a project', () => {
    assert.equal(parseChange('POST', '/api/projects'), null);
  });

  it('records bulk status changes and imports', () => {
    assert.deepEqual(parseChange('POST', '/api/orders/bulk-status'), { kind: 'bulk-status', collection: 'orders' });
    assert.deepEqual(parseChange('POST', '/api/custom-parts/bulk'), { kind: 'bulk-create', collection: 'custom-parts' });
  });

  it('never records accounts, settings, Onshape keys or signing in and out', () => {
    for (const [m, u] of [['PATCH', '/api/users/3'], ['DELETE', '/api/users/3'], ['POST', '/api/users'], ['PATCH', '/api/me'],
      ['PUT', '/api/settings'], ['PUT', '/api/onshape/keys'], ['DELETE', '/api/onshape/keys'], ['POST', '/api/login'], ['POST', '/api/logout']]) {
      assert.equal(parseChange(m, u), null, `${m} ${u}`);
    }
  });

  it('ignores the query string', () => {
    assert.equal(parseChange('PATCH', '/api/orders/3?project=2').kind, 'edit');
  });

  it('knows every collection it records', () => {
    for (const c of Object.values(COLLECTIONS)) assert.equal(typeof c.noun, 'string');
  });
});

describe('changedValues', () => {
  it('keeps the old and new value of each field that changes', () => {
    assert.deepEqual(changedValues({ id: 1, title: 'Old', stage: 'todo' }, { title: 'New', stage: 'todo' }),
      { before: { title: 'Old' }, after: { title: 'New' } });
  });

  it('returns null when a save changes nothing, so it is not recorded', () => {
    assert.equal(changedValues({ title: 'Same', note: null }, { title: 'Same', note: '' }), null);
  });

  it('skips fields the row does not have', () => {
    assert.deepEqual(changedValues({ name: 'A' }, { name: 'B', tasks: [] }), { before: { name: 'A' }, after: { name: 'B' } });
  });

  it('remembers an empty old value as null', () => {
    assert.deepEqual(changedValues({ assigned_to: undefined, note: 'x' }, { assigned_to: 4 }).before, { assigned_to: null });
  });

  it('treats a number and the same number as text as unchanged', () => {
    assert.equal(changedValues({ quantity: 3 }, { quantity: '3' }), null);
  });

  it('returns null without a row to compare against', () => {
    assert.equal(changedValues(undefined, { title: 'x' }), null);
  });
});

describe('positionOf', () => {
  const tasks = [
    { id: 1, stage: 'todo', sort: 1 }, { id: 2, stage: 'todo', sort: 2 }, { id: 3, stage: 'todo', sort: 3 }, { id: 4, stage: 'done', sort: 1 },
  ];
  const byStage = (t) => t.stage;

  it('finds the card right below', () => {
    assert.deepEqual(positionOf(tasks, 2, byStage), { group: 'todo', beforeId: 3 });
  });

  it('gives null for the bottom card', () => {
    assert.deepEqual(positionOf(tasks, 3, byStage), { group: 'todo', beforeId: null });
  });

  it('only looks within the same column', () => {
    assert.deepEqual(positionOf(tasks, 4, byStage), { group: 'done', beforeId: null });
  });

  it('follows board order, not list order', () => {
    const shuffled = [{ id: 5, stage: 'a', sort: 3 }, { id: 6, stage: 'a', sort: 1 }];
    assert.deepEqual(positionOf(shuffled, 6, byStage), { group: 'a', beforeId: 5 });
  });

  it('returns null for a card that is not there', () => {
    assert.equal(positionOf(tasks, 99, byStage), null);
  });
});

describe('createUndoStack', () => {
  const entry = (log, name) => ({ name, undo: async () => log.push(`undo ${name}`), redo: async () => log.push(`redo ${name}`) });

  it('undoes the most recent change first', async () => {
    const log = [];
    const s = createUndoStack();
    s.push(entry(log, 'a'));
    s.push(entry(log, 'b'));
    await s.undo();
    await s.undo();
    assert.deepEqual(log, ['undo b', 'undo a']);
  });

  it('redoes what was undone, in order', async () => {
    const log = [];
    const s = createUndoStack();
    s.push(entry(log, 'a'));
    s.push(entry(log, 'b'));
    await s.undo();
    await s.undo();
    await s.redo();
    await s.redo();
    assert.deepEqual(log.slice(2), ['redo a', 'redo b']);
  });

  it('returns null when there is nothing to undo or redo', async () => {
    const s = createUndoStack();
    assert.equal(await s.undo(), null);
    assert.equal(await s.redo(), null);
  });

  it('clears redo when a new change is made', async () => {
    const s = createUndoStack();
    s.push(entry([], 'a'));
    await s.undo();
    s.push(entry([], 'b'));
    assert.equal(await s.redo(), null);
  });

  it('keeps only the most recent changes', () => {
    const s = createUndoStack(2);
    for (const n of ['a', 'b', 'c']) s.push(entry([], n));
    assert.deepEqual(s.sizes, { undo: 2, redo: 0 });
  });

  it('remembers 50 changes by default', () => {
    assert.equal(UNDO_LIMIT, 50);
  });

  it('drops an entry whose undo fails and passes the error on', async () => {
    const s = createUndoStack();
    s.push({ undo: async () => { throw new Error('gone'); }, redo: async () => {} });
    await assert.rejects(s.undo(), /gone/);
    assert.deepEqual(s.sizes, { undo: 0, redo: 0 });
  });

  it('forgets a dropped entry', async () => {
    const s = createUndoStack();
    const e = entry([], 'a');
    s.push(e);
    s.drop(e);
    assert.equal(await s.undo(), null);
  });

  it('clears everything', () => {
    const s = createUndoStack();
    s.push(entry([], 'a'));
    s.clear();
    assert.deepEqual(s.sizes, { undo: 0, redo: 0 });
  });
});

describe('undoShortcut', () => {
  const key = (extra = {}) => ({ key: 'z', metaKey: true, target: { tagName: 'BODY' }, ...extra });

  it('reads Cmd+Z and Ctrl+Z as undo', () => {
    assert.equal(undoShortcut(key()), 'undo');
    assert.equal(undoShortcut(key({ metaKey: false, ctrlKey: true })), 'undo');
  });

  it('reads Cmd+Shift+Z and Ctrl+Shift+Z as redo', () => {
    assert.equal(undoShortcut(key({ key: 'Z', shiftKey: true })), 'redo');
    assert.equal(undoShortcut(key({ key: 'Z', metaKey: false, ctrlKey: true, shiftKey: true })), 'redo');
  });

  it('reads Ctrl+Y as redo', () => {
    assert.equal(undoShortcut(key({ key: 'y', metaKey: false, ctrlKey: true })), 'redo');
  });

  it('ignores Z without Cmd or Ctrl', () => {
    assert.equal(undoShortcut(key({ metaKey: false })), null);
  });

  it('leaves text undo to text boxes and text areas', () => {
    assert.equal(undoShortcut(key({ target: { tagName: 'INPUT', type: 'text' } })), null);
    assert.equal(undoShortcut(key({ target: { tagName: 'TEXTAREA' } })), null);
    assert.equal(undoShortcut(key({ target: { tagName: 'DIV', isContentEditable: true } })), null);
  });

  it('still works from a dropdown or checkbox that has focus', () => {
    assert.equal(undoShortcut(key({ target: { tagName: 'SELECT' } })), 'undo');
    assert.equal(undoShortcut(key({ target: { tagName: 'INPUT', type: 'checkbox' } })), 'undo');
  });

  it('does nothing while a window is open', () => {
    assert.equal(undoShortcut(key(), { modalOpen: true }), null);
  });

  it('ignores Alt combinations and keys another handler used', () => {
    assert.equal(undoShortcut(key({ altKey: true })), null);
    assert.equal(undoShortcut(key({ defaultPrevented: true })), null);
  });
});

describe('shortcutHint', () => {
  it('shows ⌘Z on a Mac and Ctrl+Z elsewhere', () => {
    assert.equal(shortcutHint(true), '⌘Z');
    assert.equal(shortcutHint(false), 'Ctrl+Z');
  });

  it('shows the redo keys for redo', () => {
    assert.equal(shortcutHint(true, true), '⇧⌘Z');
    assert.equal(shortcutHint(false, true), 'Ctrl+Y');
  });
});

describe('createDeferredDeletes', () => {
  // Fake timers: run() fires everything still waiting.
  const fakeTimers = () => {
    const timers = new Map();
    let n = 0;
    return {
      setTimer: (fn, ms) => { timers.set(++n, { fn, ms }); return n; },
      clearTimer: (id) => timers.delete(id),
      run: () => [...timers.values()].map((t) => t.fn()),
      delays: () => [...timers.values()].map((t) => t.ms),
    };
  };

  it('waits before sending a delete', () => {
    const sent = [];
    const t = fakeTimers();
    const d = createDeferredDeletes({ sendDelete: async (u) => sent.push(u), ...t });
    d.schedule('orders:1', '/api/orders/1', {});
    assert.deepEqual(sent, []);
    assert.deepEqual(t.delays(), [10000]);
  });

  it('sends the delete once the wait is over', async () => {
    const sent = [];
    const t = fakeTimers();
    const committed = [];
    const d = createDeferredDeletes({ sendDelete: async (u) => sent.push(u), onCommitted: (i) => committed.push(i), ...t });
    d.schedule('orders:1', '/api/orders/1', { id: 1 });
    await Promise.all(t.run());
    assert.deepEqual(sent, ['/api/orders/1']);
    assert.deepEqual(committed, [{ id: 1 }]);
    assert.equal(d.has('orders:1'), false);
  });

  it('never sends a delete that was undone', async () => {
    const sent = [];
    const t = fakeTimers();
    const d = createDeferredDeletes({ sendDelete: async (u) => sent.push(u), ...t });
    d.schedule('orders:1', '/api/orders/1', {});
    assert.equal(d.cancel('orders:1'), true);
    await Promise.all(t.run());
    assert.deepEqual(sent, []);
  });

  it('sends everything waiting at once when flushed', async () => {
    const sent = [];
    const d = createDeferredDeletes({ sendDelete: async (u) => sent.push(u), ...fakeTimers() });
    d.schedule('a:1', '/api/orders/1', {});
    d.schedule('b:2', '/api/software-tasks/2', {});
    await d.flush();
    assert.deepEqual(sent.sort(), ['/api/orders/1', '/api/software-tasks/2']);
    assert.deepEqual(d.items(), []);
  });

  it('reports a delete the server refused', async () => {
    const failed = [];
    const t = fakeTimers();
    const d = createDeferredDeletes({ sendDelete: async () => { throw new Error('nope'); }, onFailed: (i, e) => failed.push([i, e.message]), ...t });
    d.schedule('orders:1', '/api/orders/1', { id: 1 });
    await Promise.all(t.run());
    assert.deepEqual(failed, [[{ id: 1 }, 'nope']]);
  });

  it('hands every waiting delete to a closing page without waiting', () => {
    const fired = [];
    const d = createDeferredDeletes({ sendDelete: async () => {}, ...fakeTimers() });
    d.schedule('a:1', '/api/orders/1', {});
    d.drain((u) => fired.push(u));
    assert.deepEqual(fired, ['/api/orders/1']);
    assert.equal(d.has('a:1'), false);
  });

  it('lists what is waiting, so those rows stay hidden', () => {
    const d = createDeferredDeletes({ sendDelete: async () => {}, ...fakeTimers() });
    d.schedule('a:1', '/api/orders/1', { ref: 'x' });
    assert.deepEqual(d.items(), [{ ref: 'x' }]);
  });
});
