// The software side of a project: software tasks (numbered per project) and feature requests, against real SQL.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from './helpers/db.js';
import { makeProject, makeUser, homeProject } from './helpers/fixtures.js';

let t;
before(async () => { t = await openTestDb(); });
after(() => t.close());
beforeEach(() => t.reset());

// A task at the end of its stage with the project's next number, the way the route adds one.
const addTask = (project, fields = {}) => {
  const stage = fields.stage || 'todo';
  return t.data.insertSoftwareTask({
    title: 'Task', project_id: project.id, number: t.data.nextSoftwareNumber(project.id),
    sort: t.data.nextSoftwareSort(project.id, stage), stage, ...fields,
  });
};

test('a new database has the software subsystems setting and a repo_url column on projects', () => {
  assert.match(t.data.getSettings().software_subsystems, /Vision/);
  const p = makeProject(t.data, 'P');
  assert.equal(t.data.updateProject(p.id, { repo_url: 'https://github.com/t/r' }).repo_url, 'https://github.com/t/r');
});

test('each project numbers its software tasks from 1', () => {
  const a = makeProject(t.data, 'A');
  const b = makeProject(t.data, 'B');
  addTask(a);
  addTask(a);
  assert.equal(t.data.nextSoftwareNumber(a.id), 3);
  assert.equal(t.data.nextSoftwareNumber(b.id), 1);
});

test('two tasks in one project cannot share a number', () => {
  const p = homeProject(t.data);
  addTask(p, { number: 5 });
  assert.throws(() => t.data.insertSoftwareTask({ title: 'Dup', project_id: p.id, number: 5 }), /UNIQUE/);
});

test('listSoftwareTasks returns only that project\'s tasks, in board order', () => {
  const a = makeProject(t.data, 'A');
  const b = makeProject(t.data, 'B');
  const second = addTask(a, { sort: 2 });
  const first = addTask(a, { sort: 1 });
  addTask(b);
  assert.deepEqual(t.data.listSoftwareTasks(a.id).map((x) => x.id), [first.id, second.id]);
});

test('nextSoftwareSort counts only the given stage of the given project', () => {
  const p = homeProject(t.data);
  addTask(p, { stage: 'review', sort: 4 });
  addTask(p, { stage: 'todo', sort: 9 });
  assert.equal(t.data.nextSoftwareSort(p.id, 'review'), 5);
  assert.equal(t.data.nextSoftwareSort(p.id, 'testing'), 1);
});

test('softwareTasksInStage leaves out the task being moved', () => {
  const p = homeProject(t.data);
  const a = addTask(p, { stage: 'review' });
  const b = addTask(p, { stage: 'review' });
  assert.deepEqual(t.data.softwareTasksInStage(p.id, 'review', a.id).map((x) => x.id), [b.id]);
});

test('moving into Done stamps done_at once, and leaving Done clears it', () => {
  const p = homeProject(t.data);
  const task = addTask(p);
  const done = t.data.updateSoftwareTask(task.id, { stage: 'done' }, t.data.softwareStageTimestamps('done'));
  assert.ok(done.done_at);
  t.db.prepare("UPDATE software_tasks SET done_at = '2026-01-01 00:00:00' WHERE id = ?").run(task.id);
  assert.equal(t.data.updateSoftwareTask(task.id, {}, t.data.softwareStageTimestamps('done')).done_at, '2026-01-01 00:00:00');
  assert.equal(t.data.updateSoftwareTask(task.id, { stage: 'testing' }, t.data.softwareStageTimestamps('testing')).done_at, null);
});

test('deleting a task keeps the feature request it came from, without the link', () => {
  const p = homeProject(t.data);
  const task = addTask(p);
  const request = t.data.insertFeatureRequest({ title: 'Rumble', project_id: p.id, task_id: task.id });
  t.data.deleteSoftwareTask(task.id);
  assert.equal(t.data.getFeatureRequest(request.id).task_id, null);
});

test('deleting a user unassigns their tasks and clears them as reviewer', () => {
  const p = homeProject(t.data);
  const u = makeUser(t.data);
  const task = addTask(p, { assigned_to: u.id, reviewer: u.id, pr_number: 3, pr_state: 'open' });
  t.data.deleteUser(u.id);
  const after = t.data.getSoftwareTask(task.id);
  assert.equal(after.assigned_to, null);
  assert.equal(after.reviewer, null);
});

test('feature requests are listed per project, newest first, and updates stamp updated_at', () => {
  const a = makeProject(t.data, 'A');
  const b = makeProject(t.data, 'B');
  const older = t.data.insertFeatureRequest({ title: 'Old', project_id: a.id, created_at: '2026-01-01 00:00:00', updated_at: '2026-01-01 00:00:00' });
  const newer = t.data.insertFeatureRequest({ title: 'New', project_id: a.id, created_at: '2026-02-01 00:00:00' });
  t.data.insertFeatureRequest({ title: 'Other', project_id: b.id });
  assert.deepEqual(t.data.listFeatureRequests(a.id).map((r) => r.id), [newer.id, older.id]);
  assert.notEqual(t.data.updateFeatureRequest(older.id, { status: 'review' }).updated_at, '2026-01-01 00:00:00');
});

test('projectCounts counts software tasks and feature requests together', () => {
  const p = homeProject(t.data);
  addTask(p);
  t.data.insertFeatureRequest({ title: 'Idea', project_id: p.id });
  t.data.insertFeatureRequest({ title: 'Idea 2', project_id: p.id });
  assert.equal(t.data.projectCounts(p.id).software, 3);
});

test('a task can have several assignees, returned in the order they were added', () => {
  const p = homeProject(t.data);
  const a = makeUser(t.data, { display_name: 'A' });
  const b = makeUser(t.data, { display_name: 'B' });
  const task = addTask(p);
  assert.deepEqual(task.assignees, []);
  t.data.setSoftwareAssignees(task.id, [b.id, a.id]);
  assert.deepEqual(t.data.getSoftwareTask(task.id).assignees, [b.id, a.id]);
  assert.deepEqual(t.data.listSoftwareTasks(p.id).find((x) => x.id === task.id).assignees, [b.id, a.id]);
});

test('setting assignees replaces the old list', () => {
  const p = homeProject(t.data);
  const a = makeUser(t.data, { display_name: 'A' });
  const b = makeUser(t.data, { display_name: 'B' });
  const task = addTask(p);
  t.data.setSoftwareAssignees(task.id, [a.id, b.id]);
  t.data.setSoftwareAssignees(task.id, [b.id]);
  assert.deepEqual(t.data.getSoftwareTask(task.id).assignees, [b.id]);
  t.data.setSoftwareAssignees(task.id, []);
  assert.deepEqual(t.data.getSoftwareTask(task.id).assignees, []);
});

test('updating a task returns its assignees', () => {
  const p = homeProject(t.data);
  const a = makeUser(t.data);
  const task = addTask(p);
  t.data.setSoftwareAssignees(task.id, [a.id]);
  assert.deepEqual(t.data.updateSoftwareTask(task.id, { title: 'Renamed' }).assignees, [a.id]);
});

test('deleting a user takes them off every task but leaves the other assignees', () => {
  const p = homeProject(t.data);
  const a = makeUser(t.data, { display_name: 'A' });
  const b = makeUser(t.data, { display_name: 'B' });
  const task = addTask(p);
  t.data.setSoftwareAssignees(task.id, [a.id, b.id]);
  t.data.deleteUser(a.id);
  assert.deepEqual(t.data.getSoftwareTask(task.id).assignees, [b.id]);
});

test('deleting a task removes its assignee rows', () => {
  const p = homeProject(t.data);
  const a = makeUser(t.data);
  const task = addTask(p);
  t.data.setSoftwareAssignees(task.id, [a.id]);
  t.data.deleteSoftwareTask(task.id);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM software_task_assignees').get().n, 0);
});

test('a task can have several reviewers, kept separately from its assignees', () => {
  const p = homeProject(t.data);
  const a = makeUser(t.data, { display_name: 'A' });
  const b = makeUser(t.data, { display_name: 'B' });
  const task = addTask(p, { pr_number: 4, pr_state: 'open' });
  t.data.setSoftwareAssignees(task.id, [a.id]);
  t.data.setSoftwareReviewers(task.id, [b.id, a.id]);
  const got = t.data.getSoftwareTask(task.id);
  assert.deepEqual(got.assignees, [a.id]);
  assert.deepEqual(got.reviewers, [b.id, a.id]);
  assert.deepEqual(t.data.listSoftwareTasks(p.id).find((x) => x.id === task.id).reviewers, [b.id, a.id]);
});

test('deleting a user takes them off as a reviewer and keeps the others', () => {
  const p = homeProject(t.data);
  const a = makeUser(t.data, { display_name: 'A' });
  const b = makeUser(t.data, { display_name: 'B' });
  const task = addTask(p, { pr_number: 4, pr_state: 'open' });
  t.data.setSoftwareReviewers(task.id, [a.id, b.id]);
  t.data.deleteUser(a.id);
  assert.deepEqual(t.data.getSoftwareTask(task.id).reviewers, [b.id]);
});

test('a software task is Normal priority unless given one, and keeps the one it is given', () => {
  const p = homeProject(t.data);
  assert.equal(addTask(p).priority, 'normal');
  const urgent = addTask(p, { priority: 'urgent' });
  assert.equal(t.data.getSoftwareTask(urgent.id).priority, 'urgent');
  assert.equal(t.data.updateSoftwareTask(urgent.id, { priority: 'low' }).priority, 'low');
});
