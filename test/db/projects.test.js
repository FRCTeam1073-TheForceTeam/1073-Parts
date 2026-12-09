// Projects: one per robot or season. Orders, custom parts and mechanisms belong to one; inventory is shared.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from './helpers/db.js';
import { makeColumn, makeInventory, makeMechanism, makeOrder, makePart, makeProject, homeProject } from './helpers/fixtures.js';

let t;
before(async () => { t = await openTestDb(); });
after(() => t.close());

test('a new database starts with one open project, holding the seeded mechanisms', () => {
  const projects = t.data.listProjects();
  assert.equal(projects.length, 1);
  assert.equal(projects[0].archived, 0);
  assert.ok(t.data.listMechanisms(projects[0].id).length > 0);
});

test('every row starts in a project: nothing is left without one', () => {
  for (const table of ['orders', 'custom_parts', 'mechanisms']) {
    assert.equal(t.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE project_id IS NULL`).get().n, 0, table);
  }
});

test('projects are listed in their sort order', () => {
  t.reset();
  const b = makeProject(t.data, 'B', { sort: 2 });
  const a = makeProject(t.data, 'A', { sort: 1 });
  assert.deepEqual(t.data.listProjects().map((p) => p.id), [a.id, b.id]);
});

test('updateProject renames, budgets and archives a project', () => {
  t.reset();
  const p = makeProject(t.data, '2026 Robot');
  const got = t.data.updateProject(p.id, { name: '2026 Reefscape', budget_cents: 500000, archived: 1 });
  assert.equal(got.name, '2026 Reefscape');
  assert.equal(got.budget_cents, 500000);
  assert.equal(got.archived, 1);
});

test('projectCounts counts only that project\'s orders and custom parts', () => {
  t.reset();
  const home = homeProject(t.data);
  const other = makeProject(t.data);
  const column = makeColumn(t.data);
  makeOrder(t.data);
  makeOrder(t.data);
  makePart(t.data, column);
  makeOrder(t.data, { project_id: other.id });
  assert.deepEqual(t.data.projectCounts(home.id), { orders: 2, parts: 1, tasks: 0, requests: 0 });
  assert.deepEqual(t.data.projectCounts(other.id), { orders: 1, parts: 0, tasks: 0, requests: 0 });
});

test('copyMechanisms gives a new project the same names and colors, without budgets', () => {
  t.reset();
  const home = homeProject(t.data);
  const drive = makeMechanism(t.data, 'Drive');
  t.data.updateMechanism(drive.id, { color: '#123456', budget_cents: 9000 });
  makeMechanism(t.data, 'Arm');
  const next = makeProject(t.data, '2027 Robot');
  t.data.copyMechanisms(home.id, next.id);
  const copied = t.data.listMechanisms(next.id);
  assert.deepEqual(copied.map((m) => m.name), ['Drive', 'Arm']);
  assert.equal(copied[0].color, '#123456');
  assert.equal(copied[0].budget_cents, null);
  assert.notEqual(copied[0].id, drive.id);
});

test('deleting a project removes its mechanisms and untags inventory, but keeps the inventory', () => {
  t.reset();
  homeProject(t.data);
  const old = makeProject(t.data, '2025 Robot');
  const intake = makeMechanism(t.data, 'Intake', old);
  const keep = makeMechanism(t.data, 'Intake');
  const item = makeInventory(t.data, { mechanism_id: intake.id });
  const other = makeInventory(t.data, { mechanism_id: keep.id });
  t.data.deleteProject(old.id);
  assert.equal(t.data.getProject(old.id), undefined);
  assert.equal(t.data.getMechanism(intake.id), undefined);
  assert.equal(t.data.getInventory(item.id).mechanism_id, null);
  assert.equal(t.data.getInventory(other.id).mechanism_id, keep.id);
});

test('custom part ordering on the board is kept separately for each project', () => {
  t.reset();
  homeProject(t.data);
  const other = makeProject(t.data);
  const column = makeColumn(t.data);
  const a = makePart(t.data, column);
  makePart(t.data, column, { project_id: other.id });
  assert.equal(t.data.nextCardSort(column.id, other.id), 2);
  assert.deepEqual(t.data.cardsInColumn(column.id, 0, homeProject(t.data).id).map((c) => c.id), [a.id]);
  assert.deepEqual(t.data.listCustomParts(other.id).length, 1);
});

test('a project keeps its type, and the type can be changed', () => {
  t.reset();
  const p = t.data.createProject({ name: 'Code', type: 'software', sort: 5 });
  assert.equal(t.data.getProject(p.id).type, 'software');
  assert.equal(t.data.updateProject(p.id, { type: 'em' }).type, 'em');
});
