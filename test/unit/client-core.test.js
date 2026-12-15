// Browser-side helpers in public/js/core.js. They run in Node: core.js touches the DOM only inside functions.
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  tabMotion, WORKSPACES, startingWorkspace, sideOptions, brandName, dropSlot, dragLeft, openBugCount, waitingRequestCount, phoneTabs, newShortcutAction, NEW_SHORTCUT,
  money, toCents, fromCents, lineTotal, plural, initials, detectCarrier, trackingLink, variantUrl,
  inventoryFor, isLowStock, groupItems, can, canEditOrder, processList, state, mechById, mechLabel, projectQuery, moveSummary,
  isFilterShortcut, FILTER_SHORTCUT, isNewTaskShortcut, NEW_TASK_KEYS, spellcheckAttr,
} from '../../public/js/core.js';

// Give each test a clean slice of the shared state object, then restore it.
let saved;
beforeEach(() => {
  saved = structuredClone({
    user: state.user, suppliers: state.suppliers, mechanisms: state.mechanisms, inventory: state.inventory, settings: state.settings,
    project: state.project, projects: state.projects, allMechanisms: state.allMechanisms,
  });
});
afterEach(() => {
  Object.assign(state, saved);
});

describe('money', () => {
  it('formats cents as dollars with two decimals', () => {
    assert.match(money(12345), /\$123\.45$/);
    assert.match(money(99), /\$0\.99$/);
    assert.match(money(0), /\$0\.00$/);
  });

  it('puts the minus sign before the dollar sign for refunds and credits', () => {
    assert.match(money(-500), /^-\$5\.00$/);
  });

  it('shows an em dash when there is no amount', () => {
    assert.equal(money(null), '—');
    assert.equal(money(NaN), '—');
  });
});

describe('cents and dollars', () => {
  it('reads dollars into whole cents without floating point drift', () => {
    assert.equal(toCents('12.34'), 1234);
    assert.equal(toCents('0.29'), 29);
    assert.equal(toCents(''), null);
    assert.equal(toCents(null), null);
  });

  it('writes cents as a two-decimal dollar string', () => {
    assert.equal(fromCents(1234), '12.34');
    assert.equal(fromCents(5), '0.05');
    assert.equal(fromCents(null), '');
    assert.equal(fromCents(''), '');
  });

  it('works out a line total from the unit price and quantity', () => {
    assert.equal(lineTotal({ unit_price_cents: 250, quantity: 4 }), 1000);
    assert.equal(lineTotal({ unit_price_cents: null, quantity: 4 }), 0);
    assert.equal(lineTotal({}), 0);
  });
});

describe('text helpers', () => {
  it('adds an s for anything but exactly one', () => {
    assert.equal(plural(1, 'part'), '1 part');
    assert.equal(plural(0, 'part'), '0 parts');
    assert.equal(plural(5, 'part'), '5 parts');
  });

  it('makes initials from the first two words', () => {
    assert.equal(initials('ada lovelace'), 'AL');
    assert.equal(initials('Grace'), 'G');
    assert.equal(initials('  a  b  c '), 'AB');
    assert.equal(initials(''), '');
    assert.equal(initials(undefined), '');
  });

  it('turns the saved process list into trimmed, non-empty lines', () => {
    state.settings = { processes: 'CNC\n\n  Laser \n' };
    assert.deepEqual(processList(), ['CNC', 'Laser']);
    state.settings = {};
    assert.deepEqual(processList(), []);
  });
});

describe('shipment tracking', () => {
  it('recognises UPS, USPS, FedEx and DHL tracking numbers', () => {
    assert.equal(detectCarrier('1Z999AA10123456784'), 'UPS');
    assert.equal(detectCarrier('9400 1118 9922 3856 9312 47'), 'USPS');
    assert.equal(detectCarrier('AB123456789US'), 'USPS');
    assert.equal(detectCarrier('123456789012'), 'FedEx');
    assert.equal(detectCarrier('123456789012345'), 'FedEx');
    assert.equal(detectCarrier('1234567890'), 'DHL');
  });

  it('gives up on numbers it does not recognise', () => {
    assert.equal(detectCarrier('hello'), null);
    assert.equal(detectCarrier(''), null);
    assert.equal(detectCarrier(undefined), null);
  });

  it('shows plain text when there is no link to make', () => {
    assert.equal(trackingLink({}), null);
    assert.equal(trackingLink({ tracking_number: 'HELLO' }), 'HELLO');
  });
});

describe('variant links', () => {
  beforeEach(() => {
    state.suppliers = [{ key: 'wcp', platform: 'shopify' }, { key: 'rev', platform: 'bigcommerce' }];
  });

  it('adds the variant to a Shopify link when the product has several variants', () => {
    const product = { supplier: 'wcp', url: 'https://wcproducts.com/products/gear', variants: [{ id: 1 }, { id: 2 }] };
    assert.equal(variantUrl(product, { id: 2 }), 'https://wcproducts.com/products/gear?variant=2');
  });

  it('keeps the plain link for a single-variant product or another platform', () => {
    assert.equal(variantUrl({ supplier: 'wcp', url: 'u', variants: [{ id: 1 }] }, { id: 1 }), 'u');
    assert.equal(variantUrl({ supplier: 'rev', url: 'u', variants: [{ id: 1 }, { id: 2 }] }, { id: 2 }), 'u');
  });
});

describe('what the team has on the shelf', () => {
  beforeEach(() => {
    state.inventory = [
      { id: 1, supplier: 'wcp', variant_id: '111', sku: null, name: 'Gear', product_id: '9', quantity: 3 },
      { id: 2, supplier: 'wcp', variant_id: '111', sku: null, name: 'Gear', product_id: '9', quantity: 2 },
      { id: 3, supplier: 'other', variant_id: '111', sku: null, name: 'Other', product_id: '8', quantity: 9 },
    ];
  });

  it('adds up matching rows by supplier and variant', () => {
    const match = inventoryFor({ supplier: 'wcp', variant_id: '111', name: 'x' });
    assert.equal(match.qty, 5);
    assert.deepEqual(match.items.map((i) => i.id), [1, 2]);
  });

  it('matches by product when asked to, not just by variant', () => {
    const match = inventoryFor({ supplier: 'wcp', product_id: '9' }, { productLevel: true });
    assert.equal(match.qty, 5);
  });

  it('matches by name only when there is no supplier variant or SKU to go on', () => {
    assert.equal(inventoryFor({ name: 'gear' }).qty, 5);
    assert.equal(inventoryFor({ name: 'Nothing' }).qty, 0);
  });

  it('flags stock below its minimum, and only when a minimum is set', () => {
    assert.equal(isLowStock({ quantity: 4, min_quantity: 5 }), true);
    assert.equal(isLowStock({ quantity: 0, min_quantity: 0 }), false);
    assert.equal(isLowStock({ quantity: 6, min_quantity: 5 }), false);
  });
});

describe('grouping items', () => {
  beforeEach(() => {
    state.mechanisms = [{ id: 1, name: 'Drive', color: '#f00' }, { id: 2, name: 'Arm', color: '#0f0' }];
  });

  it('groups by mechanism in the mechanism order, with unassigned last', () => {
    const groups = groupItems([{ mechanism_id: 2 }, { mechanism_id: 1 }, { mechanism_id: null }], 'mechanism');
    assert.deepEqual(groups.map((g) => g.key), ['m1', 'm2', 'none']);
    assert.deepEqual(groups.map((g) => g.label), ['Drive', 'Arm', 'Unassigned']);
  });

  it('groups by status in the order needed, ordered, arrived', () => {
    const groups = groupItems([{ status: 'arrived' }, { status: 'needed' }, { status: 'arrived' }], 'status');
    assert.deepEqual(groups.map((g) => g.key), ['needed', 'arrived']);
    assert.equal(groups[1].items.length, 2);
  });

  it('groups by location alphabetically with no location last', () => {
    const groups = groupItems([{ location: null }, { location: 'Shelf B' }, { location: 'Bin 1' }], 'location');
    assert.deepEqual(groups.map((g) => g.label), ['Bin 1', 'Shelf B', 'No location']);
  });

  it('puts everything in one group when there is no grouping', () => {
    const groups = groupItems([{}, {}], 'none');
    assert.equal(groups.length, 1);
    assert.equal(groups[0].items.length, 2);
  });
});

describe('who may do what', () => {
  it('ranks students below mentors below admins', () => {
    state.user = { id: 5, role: 'student' };
    assert.equal(can('student'), true);
    assert.equal(can('mentor'), false);
    state.user = { id: 5, role: 'admin' };
    assert.equal(can('mentor'), true);
  });

  it('is false for everything when nobody is signed in', () => {
    state.user = null;
    assert.equal(can('student'), false);
  });

  it('lets a student edit only their own unordered requests', () => {
    state.user = { id: 5, role: 'student' };
    assert.equal(canEditOrder({ created_by: 5, status: 'needed' }), true);
    assert.equal(canEditOrder({ created_by: 5, status: 'ordered' }), false);
    assert.equal(canEditOrder({ created_by: 6, status: 'needed' }), false);
  });

  it('lets a mentor edit any request', () => {
    state.user = { id: 5, role: 'mentor' };
    assert.equal(canEditOrder({ created_by: 6, status: 'arrived' }), true);
  });
});

describe('projects', () => {
  beforeEach(() => {
    state.project = 2;
    state.projects = [{ id: 1, name: '2026 Robot' }, { id: 2, name: '2027 Robot' }];
    state.mechanisms = [{ id: 20, name: 'Intake', project_id: 2 }];
    state.allMechanisms = [{ id: 10, name: 'Intake', project_id: 1 }, { id: 20, name: 'Intake', project_id: 2 }];
  });

  it('finds a mechanism from any project, so shared inventory keeps its tag', () => {
    assert.equal(mechById(10).project_id, 1);
    assert.equal(mechById(20).project_id, 2);
  });

  it('names a mechanism plainly when it belongs to the open project', () => {
    assert.equal(mechLabel(mechById(20)), 'Intake');
  });

  it('adds the project to a mechanism from another project', () => {
    assert.equal(mechLabel(mechById(10)), 'Intake (2026 Robot)');
  });

  it('gives nothing for no mechanism', () => {
    assert.equal(mechLabel(undefined), '');
  });

  it('puts the open project on plain download links', () => {
    assert.equal(projectQuery(), 'project=2');
    state.project = null;
    assert.equal(projectQuery(), '');
  });

  it('groups inventory by mechanism with the open project\'s mechanisms first and others labeled', () => {
    const groups = groupItems([{ mechanism_id: 10 }, { mechanism_id: 20 }, { mechanism_id: null }], 'mechanism');
    assert.deepEqual(groups.map((g) => g.label), ['Intake', 'Intake (2026 Robot)', 'Unassigned']);
  });
});

describe('moving to another project', () => {
  it('says what moved', () => {
    assert.equal(moveSummary({ orders: 3, parts: 1, unassigned: 0 }, '2027 Robot'), 'Moved 3 orders and 1 part to 2027 Robot.');
  });

  it('says how many lost their mechanism', () => {
    assert.match(moveSummary({ orders: 1, parts: 0, unassigned: 1 }, '2027 Robot'), /1 is now Unassigned \(2027 Robot has no mechanism with the same name\)/);
  });

  it('says when nothing needed moving', () => {
    assert.equal(moveSummary({ orders: 0, parts: 0, unassigned: 0 }, '2027 Robot'), 'Nothing to move: already in 2027 Robot.');
  });
});

describe('isFilterShortcut', () => {
  const press = (extra = {}) => ({ key: '/', target: { tagName: 'BODY' }, ...extra });

  it('uses / as the shortcut shown in the filter box', () => {
    assert.equal(FILTER_SHORTCUT, '/');
  });

  it('jumps to the filter when / is pressed on the page', () => {
    assert.equal(isFilterShortcut(press()), true);
  });

  it('ignores other keys', () => {
    assert.equal(isFilterShortcut(press({ key: 'f' })), false);
  });

  it('lets / be typed into a text field, text area or select', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(isFilterShortcut(press({ target: { tagName } })), false, tagName);
  });

  it('lets / be typed into an editable element', () => {
    assert.equal(isFilterShortcut(press({ target: { tagName: 'DIV', isContentEditable: true } })), false);
  });

  it('ignores / with Cmd, Ctrl or Alt held', () => {
    for (const mod of ['metaKey', 'ctrlKey', 'altKey']) assert.equal(isFilterShortcut(press({ [mod]: true })), false, mod);
  });

  it('does nothing while a window is open', () => {
    assert.equal(isFilterShortcut(press(), { modalOpen: true }), false);
  });

  it('does nothing when another handler already used the key', () => {
    assert.equal(isFilterShortcut(press({ defaultPrevented: true })), false);
  });
});

describe('workspace switch', () => {
  it('lists Mechanical before Software', () => {
    assert.deepEqual(WORKSPACES.map(([v]) => v), ['mechanical', 'software']);
  });
});

describe('tabMotion', () => {
  const lefts = (pairs) => new Map(pairs);

  it('glides a tab on both sides from its old spot', () => {
    const before = lefts([['board', 0], ['tasks', 60], ['orders', 140], ['settings', 420]]);
    const after = lefts([['board', 0], ['tasks', 60], ['bugs', 170], ['settings', 360]]);
    assert.deepEqual(tabMotion(before, after).find((m) => m.view === 'settings'), { view: 'settings', kind: 'move', dx: 60 });
  });

  it('leaves a tab that did not move alone', () => {
    const before = lefts([['board', 0], ['orders', 80]]);
    const after = lefts([['board', 0], ['bugs', 80]]);
    assert.equal(tabMotion(before, after).some((m) => m.view === 'board'), false);
  });

  it('fades in new tabs one after another, in tab order', () => {
    const before = lefts([['board', 0], ['orders', 80], ['inventory', 150]]);
    const after = lefts([['board', 0], ['bugs', 80], ['requests', 140]]);
    assert.deepEqual(tabMotion(before, after), [
      { view: 'bugs', kind: 'enter', index: 0 },
      { view: 'requests', kind: 'enter', index: 1 },
    ]);
  });

  it('ignores a shift under a pixel', () => {
    assert.deepEqual(tabMotion(lefts([['settings', 100.4]]), lefts([['settings', 100]])), []);
  });
});

describe('startingWorkspace', () => {
  it('opens on your subgroup', () => {
    assert.equal(startingWorkspace({ subgroup: 'software' }, 'mechanical'), 'software');
  });

  it('opens where you left off when you have no subgroup', () => {
    assert.equal(startingWorkspace({ subgroup: null }, 'software'), 'software');
  });

  it('falls back to Mechanical when nothing is known', () => {
    assert.equal(startingWorkspace(null, undefined), 'mechanical');
  });

  it('ignores a subgroup the app does not have', () => {
    assert.equal(startingWorkspace({ subgroup: 'electrical' }, 'software'), 'software');
  });
});

describe('isNewTaskShortcut', () => {
  const press = (extra = {}) => ({ key: 'n', target: { tagName: 'BODY' }, ...extra });

  it('opens a new task with N, C or T', () => {
    assert.deepEqual(NEW_TASK_KEYS, ['n', 'c', 't']);
    for (const key of ['n', 'c', 't']) assert.equal(isNewTaskShortcut(press({ key })), true, key);
  });

  it('works with or without Shift', () => {
    for (const key of ['N', 'C', 'T']) assert.equal(isNewTaskShortcut(press({ key, shiftKey: true })), true, key);
  });

  it('ignores other keys', () => {
    assert.equal(isNewTaskShortcut(press({ key: 'x' })), false);
    assert.equal(isNewTaskShortcut(press({ key: '/' })), false);
  });

  it('leaves Cmd+C, Ctrl+C and Alt combinations alone', () => {
    for (const mod of ['metaKey', 'ctrlKey', 'altKey']) assert.equal(isNewTaskShortcut(press({ key: 'c', [mod]: true })), false, mod);
  });

  it('lets the letters be typed into a field', () => {
    for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(isNewTaskShortcut(press({ target: { tagName } })), false, tagName);
    assert.equal(isNewTaskShortcut(press({ target: { tagName: 'DIV', isContentEditable: true } })), false);
  });

  it('does nothing while a window is open', () => {
    assert.equal(isNewTaskShortcut(press(), { modalOpen: true }), false);
  });

  it('opens only one task when the key is held down', () => {
    assert.equal(isNewTaskShortcut(press({ repeat: true })), false);
  });
});

describe('side menu', () => {
  it('lists Mechanical then Software, each with what is on it', () => {
    assert.deepEqual(sideOptions('software').map((o) => [o.key, o.name, o.desc]), [
      ['mechanical', 'Mechanical', 'Parts, orders, inventory and budget'],
      ['software', 'Software', 'Tasks, bugs and feature requests'],
    ]);
  });

  it('ticks only the side you are on', () => {
    assert.deepEqual(sideOptions('mechanical').map((o) => o.checked), [true, false]);
    assert.deepEqual(sideOptions('software').map((o) => o.checked), [false, true]);
  });

  it('names the side you are on next to the logo', () => {
    const was = state.ui.workspace;
    try {
      state.ui.workspace = 'software';
      assert.equal(brandName(), 'Software');
      state.ui.workspace = 'mechanical';
      assert.equal(brandName(), 'Mechanical');
    } finally {
      state.ui.workspace = was;
    }
  });
});

describe('dropSlot', () => {
  const mids = [100, 160, 220];

  it('drops before the first card whose middle is below the pointer', () => {
    assert.equal(dropSlot(mids, 90), 0);
    assert.equal(dropSlot(mids, 130), 1);
    assert.equal(dropSlot(mids, 219), 2);
  });

  it('drops at the end below the last card, and into an empty column', () => {
    assert.equal(dropSlot(mids, 400), 3);
    assert.equal(dropSlot([], 50), 0);
  });

  it('gives the same slot for every point between two middles, so the placeholder holds still', () => {
    const slots = new Set([101, 120, 140, 159].map((y) => dropSlot(mids, y)));
    assert.deepEqual([...slots], [1]);
  });
});

describe('dragLeft', () => {
  const child = {};
  const column = {
    contains: (el) => el === child,
    getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 400 }),
  };

  it('is not leaving when the pointer moves onto a card inside the column', () => {
    assert.equal(dragLeft(column, { relatedTarget: child, clientX: 50, clientY: 50 }), false);
  });

  it('is leaving when the pointer moves onto something outside', () => {
    assert.equal(dragLeft(column, { relatedTarget: {}, clientX: 50, clientY: 50 }), true);
  });

  it('when the browser does not say where the pointer went, counts as leaving only once it is outside', () => {
    assert.equal(dragLeft(column, { relatedTarget: null, clientX: 50, clientY: 50 }), false);
    assert.equal(dragLeft(column, { relatedTarget: null, clientX: 250, clientY: 50 }), true);
  });
});

describe('software tab counts', () => {
  it('counts bugs that are not done, and nothing else', () => {
    const tasks = [
      { work_type: 'bug', stage: 'todo' }, { work_type: 'bug', stage: 'review' },
      { work_type: 'bug', stage: 'done' }, { work_type: 'feature', stage: 'todo' },
    ];
    assert.equal(openBugCount(tasks), 2);
    assert.equal(openBugCount([]), 0);
  });

  it('counts feature requests that are new or under review', () => {
    const requests = ['new', 'review', 'accepted', 'declined', 'done', 'new'].map((status) => ({ status }));
    assert.equal(waitingRequestCount(requests), 3);
  });
});

describe('phoneTabs', () => {
  const mech = ['board', 'tasks', 'orders', 'inventory', 'carts', 'budget', 'settings'];
  const soft = ['board', 'tasks', 'bugs', 'requests', 'settings'];

  it('puts every tab in the bar when they fit', () => {
    assert.deepEqual(phoneTabs(soft, 'board'), { bar: soft, more: [], moreActive: false });
  });

  it('keeps the first four in the bar and moves the rest into More when there are too many', () => {
    const split = phoneTabs(mech, 'board');
    assert.deepEqual(split.bar, ['board', 'tasks', 'orders', 'inventory']);
    assert.deepEqual(split.more, ['carts', 'budget', 'settings']);
  });

  it('marks More as selected when the open tab is inside it', () => {
    assert.equal(phoneTabs(mech, 'budget').moreActive, true);
    assert.equal(phoneTabs(mech, 'orders').moreActive, false);
  });

  it('uses the number of slots it is given', () => {
    assert.deepEqual(phoneTabs(soft, 'board', 4).bar, ['board', 'tasks', 'bugs']);
  });
});

describe('newShortcutAction', () => {
  const button = { tagName: 'BUTTON' };

  it('clicks the page\'s create button', () => {
    assert.equal(newShortcutAction(button, { view: 'orders' }), 'click');
  });

  it('puts the cursor in a "new" text box instead of clicking it', () => {
    assert.equal(newShortcutAction({ tagName: 'INPUT' }, { view: 'settings' }), 'focus');
  });

  it('does nothing on a page with no create button, on either side', () => {
    assert.equal(newShortcutAction(null, { software: true, view: 'tasks' }), null);
    assert.equal(newShortcutAction(null, { software: false, view: 'tasks' }), null);
  });

  it('does nothing in Settings on the Software side, even next to a "new" box', () => {
    assert.equal(newShortcutAction({ tagName: 'INPUT' }, { software: true, view: 'settings' }), null);
    assert.equal(newShortcutAction(button, { software: true, view: 'settings' }), null);
  });

  it('still works in Settings on the Mechanical side', () => {
    assert.equal(newShortcutAction(button, { software: false, view: 'settings' }), 'click');
  });

  it('marks a control with the attribute the handler looks for and its keys', () => {
    assert.deepEqual(NEW_SHORTCUT, { 'data-new-task': '', 'aria-keyshortcuts': 'N C T' });
  });
});

describe('spellcheckAttr', () => {
  it('turns spell check on for a one-line text box', () => {
    assert.equal(spellcheckAttr('input', { type: 'text' }), 'true');
  });

  it('treats an input with no type as a text box', () => {
    assert.equal(spellcheckAttr('input', {}), 'true');
  });

  it('turns spell check on for a multi-line box', () => {
    assert.equal(spellcheckAttr('textarea', { rows: 3 }), 'true');
  });

  it('turns spell check off when a field asks with false', () => {
    assert.equal(spellcheckAttr('input', { type: 'text', spellcheck: false }), 'false');
  });

  it('turns spell check off when a field asks with the string "false"', () => {
    assert.equal(spellcheckAttr('textarea', { spellcheck: 'false' }), 'false');
  });

  it('leaves links, numbers, search boxes and other elements to the browser', () => {
    for (const type of ['url', 'number', 'search', 'password', 'checkbox']) assert.equal(spellcheckAttr('input', { type }), null, type);
    assert.equal(spellcheckAttr('div', {}), null);
  });

  it('copes with no attributes at all', () => {
    assert.equal(spellcheckAttr('textarea', null), 'true');
  });
});
