// Project types: EM (electrical/mechanical) and Software. The rules, the routes, and which tabs each type shows.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectData, buildProjectPatch, HttpError, PROJECT_TYPES } from '../../server/logic.js';
import { tabsFor, viewFor, projectType, moveTargets, typeChangeMessage, PROJECT_TYPE_LABEL } from '../../public/js/core.js';
import { startHarness } from './helpers/app-harness.js';

const student = { id: 1, username: 'sam', display_name: 'Sam Student', role: 'student', password_hash: 'x' };
const mentor = { id: 3, username: 'mo', display_name: 'Mo Mentor', role: 'mentor', password_hash: 'x' };
const throws400 = (fn, message) => assert.throws(fn, (err) => err instanceof HttpError && err.status === 400 && err.message === message);

describe('project type rules', () => {
  it('has exactly two types, EM and Software', () => {
    assert.deepEqual(PROJECT_TYPES, ['em', 'software']);
    assert.deepEqual(Object.keys(PROJECT_TYPE_LABEL), PROJECT_TYPES);
  });

  it('makes a new project EM when no type is given', () => {
    assert.equal(buildProjectData({ name: 'X' }).type, 'em');
    assert.equal(buildProjectData({ name: 'X', type: '' }).type, 'em');
  });

  it('accepts Software, in any case', () => {
    assert.equal(buildProjectData({ name: 'X', type: 'software' }).type, 'software');
    assert.equal(buildProjectData({ name: 'X', type: 'Software' }).type, 'software');
  });

  it('refuses a type that is not EM or Software', () => {
    throws400(() => buildProjectData({ name: 'X', type: 'cad' }), 'Project type must be EM or Software');
    throws400(() => buildProjectPatch({ type: 'cad' }), 'Project type must be EM or Software');
  });

  it('a patch changes the type only when one is sent', () => {
    assert.deepEqual(buildProjectPatch({ type: 'software' }), { type: 'software' });
    assert.deepEqual(buildProjectPatch({ name: 'Y' }), { name: 'Y' });
  });
});

describe('tabs by project type', () => {
  const em = { id: 1, type: 'em' };
  const sw = { id: 2, type: 'software' };

  it('gives an EM project every tab', () => {
    assert.deepEqual(tabsFor(em), ['board', 'tasks', 'orders', 'inventory', 'carts', 'budget', 'settings']);
  });

  it('gives a Software project the board, My tasks, Bugs, Feature Requests and Settings', () => {
    assert.deepEqual(tabsFor(sw), ['board', 'tasks', 'bugs', 'features', 'settings']);
  });

  it('treats a project with no or an unknown type as EM', () => {
    assert.equal(projectType({ id: 3 }), 'em');
    assert.equal(projectType({ id: 3, type: 'cad' }), 'em');
    assert.equal(projectType(undefined), 'em');
  });

  it('keeps the open tab when the project has it', () => {
    assert.equal(viewFor(em, 'orders'), 'orders');
    assert.equal(viewFor(sw, 'tasks'), 'tasks');
  });

  it('switches to the board when the project has no such tab', () => {
    assert.equal(viewFor(sw, 'orders'), 'board');
    assert.equal(viewFor(sw, 'budget'), 'board');
  });
});

describe('where orders and parts can be moved', () => {
  const projects = [{ id: 1, type: 'em' }, { id: 2, type: 'software' }, { id: 3, type: 'em' }];

  it('offers every other project for custom parts', () => {
    assert.deepEqual(moveTargets(projects, 1).map((p) => p.id), [2, 3]);
  });

  it('offers only EM projects when orders are being moved', () => {
    assert.deepEqual(moveTargets(projects, 1, { withOrders: true }).map((p) => p.id), [3]);
  });
});

describe('the question before changing a type', () => {
  it('says what a Software project hides and that nothing is deleted', () => {
    const text = typeChangeMessage({ name: '2026 Robot' }, 'software');
    assert.match(text, /"2026 Robot" a Software project/);
    assert.match(text, /Orders, Inventory, Carts and Budget tabs will be hidden/);
    assert.match(text, /Nothing is deleted/);
  });

  it('says what an EM project gets', () => {
    assert.match(typeChangeMessage({ name: 'Code' }, 'em'), /"Code" an EM project\? It gets the Orders/);
  });
});

describe('project type routes', () => {
  let h;
  before(async () => {
    h = await startHarness({
      storeOptions: {
        users: [student, mentor],
        projects: [{ id: 1, name: '2026 Robot', sort: 0 }, { id: 2, name: 'Code', sort: 1, type: 'software' }],
        columns: [{ id: 1, name: 'Design' }],
        mechanisms: [{ id: 10, name: 'Intake', project_id: 1 }],
        orders: [{ id: 100, name: 'Roller', project_id: 1 }],
        customParts: [{ id: 200, name: 'Vision pipeline', column_id: 1, sort: 0, project_id: 1 }],
      },
    });
  });
  after(() => h.close());

  it('creates an EM project with the current mechanisms when no type is sent', async () => {
    const res = await h.call('POST', '/api/projects', { user: mentor, body: { name: '2027 Robot' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.type, 'em');
    assert.deepEqual(h.store.listMechanisms(res.json.id).map((m) => m.name), ['Intake']);
  });

  it('creates a Software project with the usual code subsystems instead of copying mechanisms', async () => {
    const res = await h.call('POST', '/api/projects', { user: mentor, body: { name: 'Vision', type: 'software' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.type, 'software');
    assert.deepEqual(h.store.listMechanisms(res.json.id).map((m) => m.name), ['Drivetrain', 'Intake', 'Shooter', 'Vision', 'Autonomous', 'Dashboard', 'Controls']);
  });

  it('refuses an unknown type when creating', async () => {
    const res = await h.call('POST', '/api/projects', { user: mentor, body: { name: 'Odd', type: 'cad' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Project type must be EM or Software');
  });

  it('lets a mentor change a project\'s type', async () => {
    const res = await h.call('PATCH', '/api/projects/2', { user: mentor, body: { type: 'em' } });
    assert.equal(res.status, 200);
    assert.equal(h.store.getProject(2).type, 'em');
    await h.call('PATCH', '/api/projects/2', { user: mentor, body: { type: 'software' } });
    assert.equal(h.store.getProject(2).type, 'software');
  });

  it('does not let a student change a project\'s type', async () => {
    const res = await h.call('PATCH', '/api/projects/1', { user: student, body: { type: 'software' } });
    assert.equal(res.status, 403);
    assert.equal(h.store.getProject(1).type, 'em');
  });

  it('refuses to move orders into a Software project', async () => {
    const res = await h.call('POST', '/api/projects/2/move', { user: mentor, body: { order_ids: [100] } });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /Software projects don't have orders/);
    assert.equal(h.store.getOrder(100).project_id, 1);
  });

  it('still moves custom parts into a Software project', async () => {
    const res = await h.call('POST', '/api/projects/2/move', { user: mentor, body: { part_ids: [200] } });
    assert.equal(res.status, 200);
    assert.equal(res.json.parts, 1);
  });
});
