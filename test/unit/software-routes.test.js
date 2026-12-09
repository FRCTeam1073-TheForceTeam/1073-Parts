// Software board routes: tasks, stages, project pairing and the GitHub token and status.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { startHarness } from './helpers/app-harness.js';

const student = { id: 1, username: 'sam', display_name: 'Sam Student', role: 'student', password_hash: 'x' };
const other = { id: 2, username: 'oli', display_name: 'Oli Other', role: 'student', password_hash: 'x' };
const mentor = { id: 3, username: 'mo', display_name: 'Mo Mentor', role: 'mentor', password_hash: 'x' };
const admin = { id: 4, username: 'ada', display_name: 'Ada Admin', role: 'admin', password_hash: 'x' };
const SW = { 'x-project': '2' };

const stages = [
  { id: 1, name: 'To-do', color: '#8b5cf6', sort: 1 },
  { id: 2, name: 'Code review', color: '#f59e0b', sort: 2 },
  { id: 3, name: 'Done', color: '#22c55e', sort: 3 },
];

// A fake github.js: records calls, and answers from `activity` (or throws `fail`).
function fakeGithub() {
  const gh = {
    token: '', activity: { repo: 'acme/robot', branches: [], pulls: [] }, fail: null, badToken: false, asked: [],
    isConfigured: () => !!gh.token,
    saveToken: (t) => { gh.token = t; },
    testConnection: async () => { if (gh.badToken) throw new Error('GitHub did not accept the saved token.'); return { login: 'bot' }; },
    repoActivity: async (repo) => { gh.asked.push(repo); if (gh.fail) throw new Error(gh.fail); return gh.activity; },
  };
  return gh;
}

let h;
let gh;
const storeOptions = () => ({
  users: [student, other, mentor, admin],
  projects: [
    { id: 1, name: '2026 Robot', sort: 0 },
    { id: 2, name: '2026 Code', sort: 1, type: 'software', github_repo: 'acme/robot' },
    { id: 3, name: 'Old code', sort: 2, type: 'software' },
  ],
  mechanisms: [{ id: 10, name: 'Intake', project_id: 1 }, { id: 20, name: 'Vision', project_id: 2 }],
  softwareStages: stages,
  softwareTasks: [
    { id: 50, project_id: 2, number: 1, title: 'Pose estimate', stage_id: 1, sort: 1, created_by: student.id, work_type: 'Feature' },
    { id: 51, project_id: 2, number: 2, title: 'Fix auto', stage_id: 1, sort: 2, created_by: other.id, work_type: 'Bug' },
  ],
});

beforeEach(async () => {
  if (h) await h.close();
  gh = fakeGithub();
  h = await startHarness({ storeOptions: storeOptions(), github: gh });
});
after(() => h?.close());

describe('software tasks', () => {
  it('lists the open software project\'s tasks, and none for an EM project', async () => {
    assert.deepEqual((await h.call('GET', '/api/software-tasks', { user: student, headers: SW })).json.map((t) => t.number), [1, 2]);
    assert.deepEqual((await h.call('GET', '/api/software-tasks', { user: student })).json, []);
  });

  it('meta lists the stages and work types and whether GitHub is connected', async () => {
    const meta = (await h.call('GET', '/api/meta', { user: student, headers: SW })).json;
    assert.deepEqual(meta.softwareStages.map((s) => s.name), ['To-do', 'Code review', 'Done']);
    assert.ok(meta.workTypes.includes('PID tuning'));
    assert.equal(meta.githubConnected, false);
  });

  it('adds a task to the first stage with the next number', async () => {
    const res = await h.call('POST', '/api/software-tasks', { user: student, headers: SW, body: { title: 'Shooter PID', subsystem_id: 20 } });
    assert.equal(res.status, 200);
    assert.equal(res.json.number, 3);
    assert.equal(res.json.stage_id, 1);
    assert.equal(res.json.created_by, student.id);
    assert.equal(res.json.project_id, 2);
  });

  it('puts a task in the Backlog when stage_id is null', async () => {
    const res = await h.call('POST', '/api/software-tasks', { user: student, headers: SW, body: { title: 'Someday', stage_id: null } });
    assert.equal(res.json.stage_id, null);
  });

  it('refuses a task in an EM project', async () => {
    const res = await h.call('POST', '/api/software-tasks', { user: student, body: { title: 'x' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Software tasks belong to a software project.');
  });

  it('refuses a missing title, another project\'s subsystem, an unknown stage or person', async () => {
    const post = (body) => h.call('POST', '/api/software-tasks', { user: student, headers: SW, body });
    assert.equal((await post({ title: '' })).json.error, 'Task title is required');
    assert.equal((await post({ title: 'x', subsystem_id: 10 })).json.error, 'Unknown subsystem');
    assert.equal((await post({ title: 'x', stage_id: 99 })).json.error, 'Unknown stage');
    assert.equal((await post({ title: 'x', assigned_to: 999 })).status, 400);
  });

  it('a stage change sends the task to the end of the new stage and marks it done in the last stage', async () => {
    const res = await h.call('PATCH', '/api/software-tasks/50', { user: student, headers: SW, body: { stage_id: 3 } });
    assert.equal(res.status, 200);
    const call = h.state.calls.filter((c) => c.op === 'updateSoftwareTask').at(-1);
    assert.equal(call.args[2], 'done(3)');
    assert.equal(call.args[1].sort, 1);
  });

  it('an edit that keeps the stage leaves the order and done time alone', async () => {
    await h.call('PATCH', '/api/software-tasks/50', { user: student, headers: SW, body: { title: 'Pose v2' } });
    const call = h.state.calls.filter((c) => c.op === 'updateSoftwareTask').at(-1);
    assert.deepEqual(call.args[1], { title: 'Pose v2' });
    assert.equal(call.args[2], '');
  });

  it('a change to a task that does not exist is a 404', async () => {
    assert.equal((await h.call('PATCH', '/api/software-tasks/999', { user: student, headers: SW, body: { title: 'x' } })).status, 404);
    assert.equal((await h.call('POST', '/api/software-tasks/999/move', { user: student, headers: SW, body: { stage_id: 1 } })).status, 404);
  });

  it('moves a task before another one', async () => {
    const res = await h.call('POST', '/api/software-tasks/51/move', { user: student, headers: SW, body: { stage_id: 1, before_id: 50 } });
    assert.equal(res.status, 200);
    assert.ok(res.json.sort < 1);
  });

  it('moves a task to the Backlog', async () => {
    const res = await h.call('POST', '/api/software-tasks/50/move', { user: student, headers: SW, body: { stage_id: null } });
    assert.equal(res.json.stage_id, null);
    assert.equal(h.state.calls.filter((c) => c.op === 'updateSoftwareTask').at(-1).args[2], 'done(backlog)');
  });

  it('refuses a move to a stage that does not exist', async () => {
    const res = await h.call('POST', '/api/software-tasks/50/move', { user: student, headers: SW, body: { stage_id: 99 } });
    assert.equal(res.status, 400);
  });

  it('lets the person who added a task delete it, and a mentor delete any', async () => {
    assert.equal((await h.call('DELETE', '/api/software-tasks/50', { user: student, headers: SW })).status, 200);
    assert.equal((await h.call('DELETE', '/api/software-tasks/51', { user: mentor, headers: SW })).status, 200);
    assert.equal(h.store.listSoftwareTasks(2).length, 0);
  });

  it('refuses a student deleting someone else\'s task', async () => {
    const res = await h.call('DELETE', '/api/software-tasks/51', { user: student, headers: SW });
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'Only mentors or the person who added it can delete this task.');
  });
});

describe('software stages', () => {
  it('lets a mentor add, rename and remove a stage', async () => {
    const added = await h.call('POST', '/api/software-stages', { user: mentor, body: { name: 'Ready to merge', color: '#000000' } });
    assert.equal(added.status, 200);
    assert.equal((await h.call('PATCH', `/api/software-stages/${added.json.id}`, { user: mentor, body: { name: 'Merge' } })).json.name, 'Merge');
    assert.equal((await h.call('DELETE', `/api/software-stages/${added.json.id}`, { user: mentor })).status, 200);
  });

  it('moves a removed stage\'s tasks to the first remaining stage', async () => {
    await h.call('DELETE', '/api/software-stages/1', { user: mentor });
    assert.equal(h.store.getSoftwareTask(50).stage_id, 2);
  });

  it('keeps at least one stage', async () => {
    await h.call('DELETE', '/api/software-stages/1', { user: mentor });
    await h.call('DELETE', '/api/software-stages/2', { user: mentor });
    const res = await h.call('DELETE', '/api/software-stages/3', { user: mentor });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'The board needs at least one stage.');
  });

  it('refuses an empty stage name', async () => {
    assert.equal((await h.call('POST', '/api/software-stages', { user: mentor, body: { name: ' ' } })).status, 400);
    assert.equal((await h.call('PATCH', '/api/software-stages/1', { user: mentor, body: { name: '' } })).status, 400);
  });

  it('refuses students changing stages', async () => {
    assert.equal((await h.call('POST', '/api/software-stages', { user: student, body: { name: 'x' } })).status, 403);
    assert.equal((await h.call('PATCH', '/api/software-stages/1', { user: student, body: { name: 'x' } })).status, 403);
    assert.equal((await h.call('DELETE', '/api/software-stages/1', { user: student })).status, 403);
  });
});

describe('repository and pairing', () => {
  it('saves a repository from a GitHub link and pairs with an EM project', async () => {
    const res = await h.call('PATCH', '/api/projects/3', { user: mentor, body: { github_repo: 'https://github.com/acme/old.git', linked_project_id: 1 } });
    assert.equal(res.status, 200);
    assert.equal(res.json.github_repo, 'acme/old');
    assert.equal(res.json.linked_project_id, 1);
  });

  it('refuses pairing two software projects', async () => {
    const res = await h.call('PATCH', '/api/projects/3', { user: mentor, body: { linked_project_id: 2 } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Pair a software project with an EM project.');
  });

  it('refuses a repository that is not owner/name', async () => {
    assert.equal((await h.call('PATCH', '/api/projects/3', { user: mentor, body: { github_repo: 'robot' } })).status, 400);
  });

  it('refuses deleting a project that still has software tasks', async () => {
    const res = await h.call('DELETE', '/api/projects/2', { user: mentor });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /2 software tasks/);
  });
});

describe('GitHub token', () => {
  it('saves a token that works, and says whose it is', async () => {
    const res = await h.call('PUT', '/api/github/token', { user: admin, body: { token: ' tkn ' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.login, 'bot');
    assert.equal(gh.token, 'tkn');
  });

  it('throws away a token GitHub refuses', async () => {
    gh.badToken = true;
    const res = await h.call('PUT', '/api/github/token', { user: admin, body: { token: 'bad' } });
    assert.equal(res.status, 400);
    assert.equal(gh.token, '');
  });

  it('asks for a token before saving', async () => {
    assert.equal((await h.call('PUT', '/api/github/token', { user: admin, body: { token: '' } })).json.error, 'Paste a token first.');
  });

  it('removes the token', async () => {
    gh.token = 'tkn';
    assert.equal((await h.call('DELETE', '/api/github/token', { user: admin })).status, 200);
    assert.equal(gh.token, '');
  });

  it('is admin only', async () => {
    assert.equal((await h.call('PUT', '/api/github/token', { user: mentor, body: { token: 't' } })).status, 403);
    assert.equal((await h.call('DELETE', '/api/github/token', { user: mentor })).status, 403);
  });

  it('never sends the token back in settings or meta', async () => {
    await h.call('PUT', '/api/github/token', { user: admin, body: { token: 'secret-token' } });
    const meta = await h.call('GET', '/api/meta', { user: admin, headers: SW });
    assert.ok(!meta.text.includes('secret-token'));
    assert.equal(meta.json.githubConnected, true);
  });
});

describe('GitHub status', () => {
  it('links each task to its branch and pull request', async () => {
    gh.activity = {
      repo: 'acme/robot', branches: ['main', '1-pose'],
      pulls: [{ number: 12, html_url: 'u', title: 'Pose', state: 'open', draft: false, merged_at: null, updated_at: 'x', head: { ref: '1-pose' }, base: { ref: 'main' }, checks: 'passing', review: 'needs reviewer' }],
    };
    const res = await h.call('GET', '/api/github/status', { user: student, headers: SW });
    assert.equal(res.status, 200);
    assert.equal(res.json.repo, 'acme/robot');
    assert.equal(res.json.links[50].branch, '1-pose');
    assert.equal(res.json.links[50].pr.number, 12);
    assert.equal(res.json.links[51].branch, null);
    assert.deepEqual(gh.asked, ['acme/robot']);
  });

  it('asks nothing of GitHub when the project has no repository', async () => {
    const res = await h.call('GET', '/api/github/status', { user: student, headers: { 'x-project': '3' } });
    assert.deepEqual(res.json, { repo: null, links: {}, error: null });
    assert.deepEqual(gh.asked, []);
  });

  it('reports a GitHub problem without failing the request', async () => {
    gh.fail = 'GitHub allows only 60 lookups an hour without a token.';
    const res = await h.call('GET', '/api/github/status', { user: student, headers: SW });
    assert.equal(res.status, 200);
    assert.equal(res.json.error, gh.fail);
    assert.deepEqual(res.json.links, {});
  });
});
