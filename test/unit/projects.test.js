// Projects: the pure rules in server/logic.js and the routes, against an in-memory store.
// Orders, custom parts, mechanisms and the budget belong to a project; inventory is shared by all of them.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickProject, buildProjectData, buildProjectPatch, projectChangeBlocked, HttpError, PROJECT_NAME_MAX,
} from '../../server/logic.js';
import { startHarness } from './helpers/app-harness.js';

const student = { id: 1, username: 'sam', display_name: 'Sam Student', role: 'student', password_hash: 'x' };
const mentor = { id: 3, username: 'mo', display_name: 'Mo Mentor', role: 'mentor', password_hash: 'x' };

const throws400 = (fn, message) => assert.throws(fn, (err) => err instanceof HttpError && err.status === 400 && err.message === message);

describe('project rules', () => {
  const projects = [{ id: 1, archived: 1 }, { id: 2, archived: 0 }, { id: 3, archived: 0 }];

  it('works in the project asked for when it exists, archived or not', () => {
    assert.equal(pickProject(projects, '3').id, 3);
    assert.equal(pickProject(projects, 1).id, 1);
  });

  it('falls back to the first open project when none or an unknown one is asked for', () => {
    assert.equal(pickProject(projects, undefined).id, 2);
    assert.equal(pickProject(projects, '99').id, 2);
    assert.equal(pickProject(projects, 'abc').id, 2);
  });

  it('falls back to the first project when every project is archived', () => {
    assert.equal(pickProject([{ id: 5, archived: 1 }, { id: 6, archived: 1 }]).id, 5);
  });

  it('has nothing to pick when there are no projects', () => {
    assert.equal(pickProject([], 1), undefined);
  });

  it('trims a new project\'s name and keeps an empty budget as none', () => {
    assert.deepEqual(buildProjectData({ name: '  2027 Robot ', budget_cents: '' }), { name: '2027 Robot', budget_cents: null, type: 'em' });
    assert.deepEqual(buildProjectData({ name: 'X', budget_cents: '250000' }), { name: 'X', budget_cents: 250000, type: 'em' });
  });

  it('refuses a project with no name or too long a name', () => {
    throws400(() => buildProjectData({ name: '  ' }), 'Project name is required');
    throws400(() => buildProjectData({ name: 'x'.repeat(PROJECT_NAME_MAX + 1) }), `Keep a project name under ${PROJECT_NAME_MAX} characters`);
  });

  it('refuses a negative or fractional budget', () => {
    throws400(() => buildProjectData({ name: 'X', budget_cents: -1 }), 'Budget must be zero or more');
    throws400(() => buildProjectPatch({ budget_cents: 10.5 }), 'Budget must be zero or more');
  });

  it('a patch keeps only the fields that were sent and turns archived into 1 or 0', () => {
    assert.deepEqual(buildProjectPatch({ archived: true, other: 'ignored' }), { archived: 1 });
    assert.deepEqual(buildProjectPatch({ archived: false, name: ' New ' }), { archived: 0, name: 'New' });
    assert.deepEqual(buildProjectPatch({}), {});
  });

  it('will not archive the last open project', () => {
    const list = [{ id: 1, archived: 0 }, { id: 2, archived: 1 }];
    assert.match(projectChangeBlocked(list, list[0], 'archive'), /Keep at least one project open/);
    assert.equal(projectChangeBlocked([...list, { id: 3, archived: 0 }], list[0], 'archive'), null);
  });

  it('will not delete the only project, or the last open one', () => {
    assert.match(projectChangeBlocked([{ id: 1, archived: 0 }], { id: 1, archived: 0 }, 'delete'), /at least one project/);
    const list = [{ id: 1, archived: 0 }, { id: 2, archived: 1 }];
    assert.match(projectChangeBlocked(list, list[0], 'delete'), /Keep at least one project open/);
  });

  it('only deletes an empty project, saying what is still in it', () => {
    const list = [{ id: 1, archived: 0 }, { id: 2, archived: 0 }];
    assert.equal(projectChangeBlocked(list, list[1], 'delete', { orders: 0, parts: 0 }), null);
    assert.match(projectChangeBlocked(list, list[1], 'delete', { orders: 3, parts: 1 }), /3 orders and 1 custom part/);
    assert.match(projectChangeBlocked(list, list[1], 'delete', { orders: 1, parts: 0 }), /still has 1 order\. Archive it instead/);
  });
});

describe('project routes', () => {
  let h;
  const robot26 = { id: 1, name: '2026 Robot', sort: 0 };
  const robot27 = { id: 2, name: '2027 Robot', sort: 1 };
  const old = { id: 3, name: '2025 Robot', sort: 2, archived: 1 };
  const as27 = { 'x-project': '2' };

  before(async () => {
    h = await startHarness({
      storeOptions: {
        users: [student, mentor],
        projects: [robot26, robot27, old],
        columns: [{ id: 1, name: 'Design' }],
        mechanisms: [
          { id: 10, name: 'Intake', color: '#16a34a', sort: 1, project_id: 1 },
          { id: 11, name: 'Drive', color: '#2563eb', sort: 2, project_id: 1 },
          { id: 20, name: 'Intake', color: '#16a34a', sort: 1, project_id: 2 },
        ],
        orders: [
          { id: 100, name: 'Roller 2026', supplier: 'wcp', status: 'needed', approval: 'approved', project_id: 1 },
          { id: 101, name: 'Roller 2027', supplier: 'wcp', status: 'needed', approval: 'approved', project_id: 2 },
        ],
        customParts: [
          { id: 200, name: 'Plate 2026', column_id: 1, sort: 1, project_id: 1 },
          { id: 201, name: 'Plate 2027', column_id: 1, sort: 1, project_id: 2 },
        ],
        inventory: [{ id: 300, name: 'Bearing', quantity: 4, mechanism_id: 10 }],
      },
    });
  });
  after(() => h.close());

  it('lists only the asked-for project\'s orders and custom parts', async () => {
    const orders = await h.call('GET', '/api/orders', { user: student, headers: as27 });
    assert.deepEqual(orders.json.map((o) => o.id), [101]);
    const parts = await h.call('GET', '/api/custom-parts', { user: student, headers: as27 });
    assert.deepEqual(parts.json.map((p) => p.id), [201]);
  });

  it('uses the first open project when no project is asked for', async () => {
    const orders = await h.call('GET', '/api/orders', { user: student });
    assert.deepEqual(orders.json.map((o) => o.id), [100]);
  });

  it('meta says which project is open, lists every project, and its mechanisms plus everyone\'s', async () => {
    const res = await h.call('GET', '/api/meta', { user: student, headers: as27 });
    assert.equal(res.json.project.id, 2);
    assert.deepEqual(res.json.projects.map((p) => p.id), [1, 2, 3]);
    assert.deepEqual(res.json.mechanisms.map((m) => m.id), [20]);
    assert.deepEqual(res.json.allMechanisms.map((m) => m.id), [10, 11, 20]);
  });

  it('an archived project can still be opened by asking for it', async () => {
    const res = await h.call('GET', '/api/meta', { user: student, headers: { 'x-project': '3' } });
    assert.equal(res.json.project.id, 3);
  });

  it('inventory is shared: every project sees the same items', async () => {
    const a = await h.call('GET', '/api/inventory', { user: student });
    const b = await h.call('GET', '/api/inventory', { user: student, headers: as27 });
    assert.deepEqual(a.json, b.json);
  });

  it('a new order goes into the project it was added in', async () => {
    const res = await h.call('POST', '/api/orders', { user: mentor, headers: as27, body: { name: 'Bolt', quantity: 2 } });
    assert.equal(res.json.project_id, 2);
  });

  it('a new custom part goes onto the board of the project it was added in', async () => {
    const res = await h.call('POST', '/api/custom-parts', { user: student, headers: as27, body: { name: 'Gusset' } });
    assert.equal(res.json.project_id, 2);
  });

  it('a bulk import puts every order and part in the open project', async () => {
    const orders = await h.call('POST', '/api/orders/bulk', { user: mentor, headers: as27, body: { orders: [{ name: 'A' }, { name: 'B' }] } });
    assert.deepEqual(orders.json.map((o) => o.project_id), [2, 2]);
    const parts = await h.call('POST', '/api/custom-parts/bulk', { user: mentor, headers: as27, body: { parts: [{ name: 'C' }] } });
    assert.deepEqual(parts.json.map((p) => p.project_id), [2]);
  });

  it('a restock from shared inventory becomes an order in the open project', async () => {
    const res = await h.call('POST', '/api/inventory/reorder', { user: mentor, headers: as27, body: { items: [{ id: 300, quantity: 2 }] } });
    assert.equal(res.json[0].project_id, 2);
  });

  it('the CSV export holds only the asked-for project\'s orders and is named after it', async () => {
    const res = await h.call('GET', '/api/orders.csv?project=1', { user: mentor });
    assert.match(res.text, /Roller 2026/);
    assert.doesNotMatch(res.text, /Roller 2027/);
    assert.match(res.headers.get('content-disposition'), /orders-2026-robot\.csv/);
  });

  it('a supplier cart is built from the open project\'s orders only', async () => {
    const res = await h.call('POST', '/api/cart', { user: mentor, headers: as27, body: { supplier: 'wcp' } });
    assert.ok(res.json.orderIds.includes(101));
    assert.ok(!res.json.orderIds.includes(100));
  });

  it('students cannot add, change or delete projects', async () => {
    assert.equal((await h.call('POST', '/api/projects', { user: student, body: { name: 'Mine' } })).status, 403);
    assert.equal((await h.call('PATCH', '/api/projects/2', { user: student, body: { name: 'Mine' } })).status, 403);
    assert.equal((await h.call('DELETE', '/api/projects/3', { user: student })).status, 403);
  });

  it('a new project starts with the open project\'s mechanisms', async () => {
    const res = await h.call('POST', '/api/projects', { user: mentor, body: { name: ' 2028 Robot ', budget_cents: 300000 } });
    assert.equal(res.json.name, '2028 Robot');
    assert.equal(res.json.budget_cents, 300000);
    const meta = await h.call('GET', '/api/meta', { user: mentor, headers: { 'x-project': String(res.json.id) } });
    assert.deepEqual(meta.json.mechanisms.map((m) => m.name), ['Intake', 'Drive']);
  });

  it('a new project can start with no mechanisms', async () => {
    const res = await h.call('POST', '/api/projects', { user: mentor, body: { name: 'Offseason', copy_mechanisms: false } });
    const meta = await h.call('GET', '/api/meta', { user: mentor, headers: { 'x-project': String(res.json.id) } });
    assert.deepEqual(meta.json.mechanisms, []);
  });

  it('refuses a new project with no name', async () => {
    const res = await h.call('POST', '/api/projects', { user: mentor, body: { name: '' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Project name is required');
  });

  it('a mentor renames and sets the budget of a project', async () => {
    const res = await h.call('PATCH', '/api/projects/2', { user: mentor, body: { name: '2027 Robot (Reefscape)', budget_cents: 400000 } });
    assert.equal(res.json.name, '2027 Robot (Reefscape)');
    assert.equal(res.json.budget_cents, 400000);
  });

  it('refuses to change a project that does not exist', async () => {
    assert.equal((await h.call('PATCH', '/api/projects/999', { user: mentor, body: { name: 'X' } })).status, 404);
  });

  it('refuses to delete a project that still has orders or parts', async () => {
    const res = await h.call('DELETE', '/api/projects/1', { user: mentor });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /still has/);
    assert.ok(h.store.getProject(1));
  });

  it('deletes an empty project', async () => {
    const res = await h.call('DELETE', '/api/projects/3', { user: mentor });
    assert.deepEqual(res.json, { ok: true });
    assert.equal(h.store.getProject(3), null);
  });

  it('treats deleting a project that is already gone as done', async () => {
    assert.deepEqual((await h.call('DELETE', '/api/projects/999', { user: mentor })).json, { ok: true });
  });
});

describe('archiving the last open project', () => {
  let h;
  before(async () => {
    h = await startHarness({ storeOptions: { users: [mentor], projects: [{ id: 1, name: 'Only', sort: 0 }] } });
  });
  after(() => h.close());

  it('is refused, so the team always has a project to work in', async () => {
    const res = await h.call('PATCH', '/api/projects/1', { user: mentor, body: { archived: true } });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /Keep at least one project open/);
  });
});

describe('mechanisms per project', () => {
  let h;
  before(async () => {
    h = await startHarness({
      storeOptions: {
        users: [student, mentor],
        projects: [{ id: 1, name: '2026 Robot', sort: 0 }, { id: 2, name: '2027 Robot', sort: 1 }],
        mechanisms: [{ id: 10, name: 'Intake', sort: 1, project_id: 1 }, { id: 11, name: 'Drive', sort: 2, project_id: 1 }],
      },
    });
  });
  after(() => h.close());

  it('a new mechanism goes into the open project, at the end of its list', async () => {
    const res = await h.call('POST', '/api/mechanisms', { user: mentor, headers: { 'x-project': '2' }, body: { name: 'Hood' } });
    assert.equal(res.json.project_id, 2);
    assert.equal(res.json.sort, 1);
  });

  it('another project can have a mechanism with a name already used elsewhere', async () => {
    const res = await h.call('POST', '/api/mechanisms', { user: mentor, headers: { 'x-project': '2' }, body: { name: 'Intake' } });
    assert.equal(res.status, 200);
  });

  it('refuses a second mechanism with the same name in one project', async () => {
    const res = await h.call('POST', '/api/mechanisms', { user: mentor, headers: { 'x-project': '1' }, body: { name: 'Intake' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, '2026 Robot already has a mechanism called Intake.');
  });

  it('refuses renaming a mechanism to a name its project already uses', async () => {
    const res = await h.call('PATCH', '/api/mechanisms/11', { user: mentor, body: { name: 'Intake' } });
    assert.equal(res.status, 400);
  });

  it('lets a mechanism keep its own name when other fields change', async () => {
    const res = await h.call('PATCH', '/api/mechanisms/10', { user: mentor, body: { name: 'Intake', color: '#000000' } });
    assert.equal(res.json.color, '#000000');
  });

  it('refuses renaming a mechanism to nothing', async () => {
    const res = await h.call('PATCH', '/api/mechanisms/10', { user: mentor, body: { name: '  ' } });
    assert.equal(res.status, 400);
  });

  it('refuses changing a mechanism that does not exist', async () => {
    assert.equal((await h.call('PATCH', '/api/mechanisms/999', { user: mentor, body: { color: '#fff' } })).status, 404);
  });

  it('students cannot add mechanisms', async () => {
    assert.equal((await h.call('POST', '/api/mechanisms', { user: student, body: { name: 'Arm' } })).status, 403);
  });
});
