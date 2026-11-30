// Moving orders and custom parts from one project to another: the mechanism rule and the route.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { matchMechanism } from '../../server/logic.js';
import { startHarness } from './helpers/app-harness.js';

const student = { id: 1, username: 'sam', display_name: 'Sam Student', role: 'student', password_hash: 'x' };
const mentor = { id: 3, username: 'mo', display_name: 'Mo Mentor', role: 'mentor', password_hash: 'x' };

describe('matching a mechanism in the other project', () => {
  const target = [{ id: 20, name: 'Intake' }, { id: 21, name: 'Drive Train' }];

  it('finds the mechanism with the same name', () => {
    assert.equal(matchMechanism({ id: 10, name: 'Intake' }, target), 20);
  });

  it('ignores case and spaces at the ends', () => {
    assert.equal(matchMechanism({ id: 11, name: '  drive train ' }, target), 21);
  });

  it('gives null when the other project has no mechanism with that name', () => {
    assert.equal(matchMechanism({ id: 12, name: 'Turret' }, target), null);
  });

  it('gives null for no mechanism', () => {
    assert.equal(matchMechanism(undefined, target), null);
  });
});

describe('moving orders and parts to another project', () => {
  let h;
  before(async () => {
    h = await startHarness({
      storeOptions: {
        users: [student, mentor],
        projects: [{ id: 1, name: '2026 Robot', sort: 0 }, { id: 2, name: '2027 Robot', sort: 1 }],
        columns: [{ id: 1, name: 'Design' }, { id: 2, name: 'Done' }],
        mechanisms: [
          { id: 10, name: 'Intake', project_id: 1 },
          { id: 11, name: 'Turret', project_id: 1 },
          { id: 20, name: 'Intake', project_id: 2 },
        ],
        orders: [
          { id: 100, name: 'Roller', mechanism_id: 10, project_id: 1 },
          { id: 101, name: 'Ring gear', mechanism_id: 11, project_id: 1 },
          { id: 102, name: 'Bolt', mechanism_id: null, project_id: 1 },
          { id: 103, name: 'Already there', project_id: 2 },
        ],
        customParts: [
          { id: 200, name: 'Side plate', column_id: 2, sort: 4, mechanism_id: 10, project_id: 1 },
          { id: 201, name: 'Existing 2027 part', column_id: 2, sort: 7, project_id: 2 },
        ],
      },
    });
  });
  after(() => h.close());

  it('needs a mentor', async () => {
    const res = await h.call('POST', '/api/projects/2/move', { user: student, body: { order_ids: [102] } });
    assert.equal(res.status, 403);
    assert.equal(h.store.getOrder(102).project_id, 1);
  });

  it('refuses a project that does not exist', async () => {
    const res = await h.call('POST', '/api/projects/999/move', { user: mentor, body: { order_ids: [102] } });
    assert.equal(res.status, 404);
  });

  it('moves an order and keeps a mechanism the other project also has', async () => {
    const res = await h.call('POST', '/api/projects/2/move', { user: mentor, body: { order_ids: [100] } });
    assert.deepEqual(res.json, { orders: 1, parts: 0, unassigned: 0 });
    assert.equal(h.store.getOrder(100).project_id, 2);
    assert.equal(h.store.getOrder(100).mechanism_id, 20);
  });

  it('leaves an order Unassigned when the other project has no mechanism with that name, and says so', async () => {
    const res = await h.call('POST', '/api/projects/2/move', { user: mentor, body: { order_ids: [101, 102] } });
    assert.deepEqual(res.json, { orders: 2, parts: 0, unassigned: 1 });
    assert.equal(h.store.getOrder(101).mechanism_id, null);
  });

  it('moves a custom part to the bottom of the same column on the other board', async () => {
    const res = await h.call('POST', '/api/projects/2/move', { user: mentor, body: { part_ids: [200] } });
    assert.deepEqual(res.json, { orders: 0, parts: 1, unassigned: 0 });
    const part = h.store.getCustomPart(200);
    assert.equal(part.project_id, 2);
    assert.equal(part.column_id, 2);
    assert.equal(part.mechanism_id, 20);
    assert.equal(part.sort, 8);
  });

  it('skips ids that are already in that project or do not exist', async () => {
    const res = await h.call('POST', '/api/projects/2/move', { user: mentor, body: { order_ids: [103, 999, 'x'], part_ids: [201] } });
    assert.deepEqual(res.json, { orders: 0, parts: 0, unassigned: 0 });
  });

  it('moves things back the same way', async () => {
    const res = await h.call('POST', '/api/projects/1/move', { user: mentor, body: { order_ids: [100] } });
    assert.equal(res.json.orders, 1);
    assert.equal(h.store.getOrder(100).mechanism_id, 10);
  });
});
