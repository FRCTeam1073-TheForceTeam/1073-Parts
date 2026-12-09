// The software board: stages shared by software projects, tasks numbered within their project, and done_at.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestDb } from './helpers/db.js';
import { makeMechanism, makeProject, makeSoftwareStage, makeSoftwareTask, makeUser } from './helpers/fixtures.js';

let t;
before(async () => { t = await openTestDb(); });
after(() => t.close());

test('a new database has the five software stages in order', () => {
  assert.deepEqual(t.data.listSoftwareStages().map((s) => s.name), ['To-do', 'In progress', 'Code review', 'Robot testing', 'Done']);
});

test('projects gain a repository and a paired project, empty by default', () => {
  const p = t.data.listProjects()[0];
  assert.equal(p.github_repo, null);
  assert.equal(p.linked_project_id, null);
});

test('tasks are numbered from 1 within each project', () => {
  t.reset();
  const a = makeProject(t.data, 'Code A', { type: 'software' });
  const b = makeProject(t.data, 'Code B', { type: 'software' });
  assert.equal(makeSoftwareTask(t.data, a).number, 1);
  assert.equal(makeSoftwareTask(t.data, a).number, 2);
  assert.equal(makeSoftwareTask(t.data, b).number, 1);
});

test('a task number never repeats within a project', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  makeSoftwareTask(t.data, p);
  assert.throws(() => t.db.prepare('INSERT INTO software_tasks (project_id, number, title) VALUES (?, 1, ?)').run(p.id, 'dup'), /UNIQUE/);
});

test('a new task goes to the end of its stage, and Backlog tasks are ordered on their own', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const stage = makeSoftwareStage(t.data, 'To-do');
  const first = makeSoftwareTask(t.data, p, { stage_id: stage.id });
  const second = makeSoftwareTask(t.data, p, { stage_id: stage.id });
  const backlog = makeSoftwareTask(t.data, p, { stage_id: null });
  assert.ok(second.sort > first.sort);
  assert.equal(backlog.sort, 1);
  assert.deepEqual(t.data.softwareTasksInStage(p.id, stage.id, first.id).map((r) => r.id), [second.id]);
  assert.deepEqual(t.data.softwareTasksInStage(p.id, null, 0).map((r) => r.id), [backlog.id]);
});

test('done_at is set in the last stage and cleared when the task moves back', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const todo = makeSoftwareStage(t.data, 'To-do');
  const done = makeSoftwareStage(t.data, 'Done');
  const task = makeSoftwareTask(t.data, p, { stage_id: todo.id });
  assert.ok(t.data.updateSoftwareTask(task.id, { stage_id: done.id }, t.data.softwareDoneSql(done.id)).done_at);
  assert.equal(t.data.updateSoftwareTask(task.id, { stage_id: todo.id }, t.data.softwareDoneSql(todo.id)).done_at, null);
  assert.equal(t.data.softwareDoneSql(null), 'done_at = NULL', 'the Backlog is never done');
});

test('deleting a stage moves its tasks to the fallback stage', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const keep = makeSoftwareStage(t.data, 'Keep');
  const gone = makeSoftwareStage(t.data, 'Gone');
  const task = makeSoftwareTask(t.data, p, { stage_id: gone.id });
  t.data.deleteSoftwareStage(gone.id, keep.id);
  assert.equal(t.data.getSoftwareTask(task.id).stage_id, keep.id);
});

test('deleting a subsystem or a person leaves the task, unassigned', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const vision = makeMechanism(t.data, 'Vision', p);
  const person = makeUser(t.data);
  const task = makeSoftwareTask(t.data, p, { subsystem_id: vision.id, assigned_to: person.id });
  t.data.deleteMechanism(vision.id);
  t.db.prepare('DELETE FROM users WHERE id = ?').run(person.id);
  const after = t.data.getSoftwareTask(task.id);
  assert.equal(after.subsystem_id, null);
  assert.equal(after.assigned_to, null);
});

test('a project with software tasks is counted as not empty', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  makeSoftwareTask(t.data, p);
  assert.equal(t.data.projectCounts(p.id).tasks, 1);
});

test('deleting a project unpairs the software project that pointed at it', () => {
  t.reset();
  const em = makeProject(t.data, '2027 Robot');
  const sw = makeProject(t.data, '2027 Code', { type: 'software', linked_project_id: em.id });
  t.data.deleteProject(em.id);
  assert.equal(t.data.getProject(sw.id).linked_project_id, null);
});

test('a request closes when finishRequestsForTask runs, but a declined one stays declined', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const task = makeSoftwareTask(t.data, p);
  const bug = t.data.insertSoftwareRequest({ project_id: p.id, kind: 'bug', title: 'Dies', status: 'Confirmed', task_id: task.id });
  const feat = t.data.insertSoftwareRequest({ project_id: p.id, kind: 'feature', title: 'Rumble', status: 'Accepted', task_id: task.id });
  const declined = t.data.insertSoftwareRequest({ project_id: p.id, kind: 'feature', title: 'No', status: 'Declined', task_id: task.id });
  t.data.finishRequestsForTask(task.id);
  assert.equal(t.data.getSoftwareRequest(bug.id).status, 'Fixed');
  assert.equal(t.data.getSoftwareRequest(feat.id).status, 'Done');
  assert.equal(t.data.getSoftwareRequest(declined.id).status, 'Declined');
});

test('a request only takes the kinds bug and feature', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  assert.throws(() => t.data.insertSoftwareRequest({ project_id: p.id, kind: 'idea', title: 'x' }), /CHECK/);
});

test('deleting a task keeps its request, unlinked; deleting the project removes requests', () => {
  t.reset();
  const em = makeProject(t.data, 'Robot');
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const task = makeSoftwareTask(t.data, p);
  const r = t.data.insertSoftwareRequest({ project_id: p.id, kind: 'bug', title: 'Dies', task_id: task.id });
  t.data.deleteSoftwareTask(task.id);
  assert.equal(t.data.getSoftwareRequest(r.id).task_id, null);
  assert.equal(t.data.projectCounts(p.id).requests, 1);
  t.data.deleteProject(p.id);
  assert.equal(t.data.getSoftwareRequest(r.id), undefined);
  assert.ok(em);
});

test('a transaction inside another joins it, and a failure rolls both back', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const made = t.data.transaction(() => makeSoftwareTask(t.data, p));
  assert.equal(made.number, 1, 'insertSoftwareTask works inside an open transaction');
  assert.throws(() => t.data.transaction(() => {
    makeSoftwareTask(t.data, p);
    throw new Error('stop');
  }), /stop/);
  assert.equal(t.data.listSoftwareTasks(p.id).length, 1);
  assert.equal(t.db.isTransaction, false);
});

test('making a task from a request inside a transaction works end to end', () => {
  t.reset();
  const p = makeProject(t.data, 'Code', { type: 'software' });
  const r = t.data.insertSoftwareRequest({ project_id: p.id, kind: 'bug', title: 'Dies' });
  const out = t.data.transaction(() => {
    const task = t.data.insertSoftwareTask({ project_id: p.id, title: r.title, work_type: 'Bug' });
    return t.data.updateSoftwareRequest(r.id, { task_id: task.id, status: 'Confirmed' });
  });
  assert.equal(out.status, 'Confirmed');
  assert.ok(out.task_id);
});
