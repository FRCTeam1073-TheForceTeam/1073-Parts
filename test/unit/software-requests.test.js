// Bug reports and feature requests: their rules, routes, and the browser helpers for the Bugs and Feature Requests tabs.
import { describe, it, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  HttpError, requestKind, buildRequestData, buildRequestPatch, requestIsOpen, REQUEST_STATUSES, BUG_SEVERITIES, projectChangeBlocked,
} from '../../server/logic.js';
import { filterRequests, requestStats, isOpenRequest, askedBy } from '../../public/js/requests.js';
import { openBugCount, compareUrl } from '../../public/js/software.js';
import { startHarness } from './helpers/app-harness.js';

const throws400 = (fn, message) => assert.throws(fn, (err) => err instanceof HttpError && err.status === 400 && (!message || err.message === message));

describe('request rules', () => {
  it('knows bugs and feature requests only', () => {
    assert.equal(requestKind('Bug'), 'bug');
    assert.equal(requestKind('feature'), 'feature');
    throws400(() => requestKind('idea'), 'Choose a bug report or a feature request');
  });
  it('fills in defaults: a new bug is New and Medium', () => {
    assert.deepEqual(buildRequestData('bug', { title: ' Auto drives backwards ' }), {
      kind: 'bug', title: 'Auto drives backwards', description: null, subsystem_id: null, severity: 'Medium', status: 'New', requester: null,
    });
  });
  it('gives feature requests no severity', () => {
    assert.equal(buildRequestData('feature', { title: 'Rumble', severity: 'High' }).severity, null);
  });
  it('needs a title that says what it is', () => {
    throws400(() => buildRequestData('bug', { title: '' }), 'Say what the bug is');
    throws400(() => buildRequestData('feature', { title: ' ' }), 'Say what the feature is');
  });
  it('takes only the statuses of its own kind', () => {
    assert.equal(buildRequestData('feature', { title: 't', status: 'under review' }).status, 'Under review');
    throws400(() => buildRequestData('bug', { title: 't', status: 'Accepted' }));
    throws400(() => buildRequestPatch('feature', { status: 'Fixed' }));
  });
  it('refuses an unknown severity', () => throws400(() => buildRequestData('bug', { title: 't', severity: 'Spicy' })));
  it('keeps who asked, trimmed, up to 60 characters', () => {
    assert.equal(buildRequestData('feature', { title: 't', requester: ' Drive team ' }).requester, 'Drive team');
    throws400(() => buildRequestData('feature', { title: 't', requester: 'x'.repeat(61) }));
  });
  it('a patch holds only the keys sent', () => assert.deepEqual(buildRequestPatch('bug', { status: 'Fixed' }), { status: 'Fixed' }));
  it('counts the last statuses of each kind as closed', () => {
    assert.deepEqual(REQUEST_STATUSES.bug, ['New', 'Confirmed', 'Fixed', "Won't fix"]);
    assert.deepEqual(BUG_SEVERITIES, ['Low', 'Medium', 'High', 'Critical']);
    assert.equal(requestIsOpen({ kind: 'bug', status: 'Confirmed' }), true);
    assert.equal(requestIsOpen({ kind: 'bug', status: "Won't fix" }), false);
    assert.equal(requestIsOpen({ kind: 'feature', status: 'Declined' }), false);
  });
  it('a project holding requests is not empty', () => {
    const projects = [{ id: 1, archived: 1 }, { id: 2, archived: 0 }];
    assert.equal(projectChangeBlocked(projects, projects[0], 'delete', { requests: 1 }),
      'This project still has 1 bug report or feature request. Archive it instead, or delete those first.');
  });
});

describe('request helpers in the browser', () => {
  const reqs = [
    { id: 1, kind: 'bug', title: 'Low thing', severity: 'Low', status: 'New', created_at: '2026-12-03' },
    { id: 2, kind: 'bug', title: 'Robot dies', severity: 'Critical', status: 'Confirmed', created_at: '2026-12-01', task_id: 9, subsystem_id: 20 },
    { id: 3, kind: 'bug', title: 'Old', severity: 'High', status: 'Fixed', created_at: '2026-11-01' },
    { id: 4, kind: 'feature', title: 'Rumble', status: 'Accepted', created_at: '2026-12-02', description: 'controller' },
    { id: 5, kind: 'feature', title: 'Auto selector', status: 'New', created_at: '2026-12-05' },
  ];
  it('lists open bugs most severe first', () => assert.deepEqual(filterRequests(reqs, 'bug').map((r) => r.id), [2, 1]));
  it('lists closed and all', () => {
    assert.deepEqual(filterRequests(reqs, 'bug', { show: 'closed' }).map((r) => r.id), [3]);
    assert.deepEqual(filterRequests(reqs, 'bug', { show: 'all' }).map((r) => r.id), [2, 3, 1]);
  });
  it('lists feature requests newest first', () => assert.deepEqual(filterRequests(reqs, 'feature').map((r) => r.id), [5, 4]));
  it('filters by subsystem and searches the details', () => {
    assert.deepEqual(filterRequests(reqs, 'bug', { subsystem: '20' }).map((r) => r.id), [2]);
    assert.deepEqual(filterRequests(reqs, 'bug', { subsystem: 'none' }).map((r) => r.id), [1]);
    assert.deepEqual(filterRequests(reqs, 'feature', { query: 'CONTROLLER' }).map((r) => r.id), [4]);
  });
  it('counts each tab\'s numbers', () => {
    assert.deepEqual(requestStats(reqs, 'bug'), { open: 2, urgent: 1, onBoard: 1, closed: 1 });
    assert.deepEqual(requestStats(reqs, 'feature'), { new: 1, review: 0, accepted: 1, closed: 0 });
    assert.equal(isOpenRequest(reqs[2]), false);
  });
  it('says who asked: the group typed in, else whoever filed it', () => {
    const nameOf = (id) => ({ 7: 'Logan' })[id];
    assert.equal(askedBy({ requester: 'Drive team', requested_by: 7 }, nameOf), 'Drive team');
    assert.equal(askedBy({ requester: null, requested_by: 7 }, nameOf), 'Logan');
    assert.equal(askedBy({ requested_by: 99 }, nameOf), 'someone');
  });
  it('counts a bug once on the board: open reports, plus Bug tasks not made from one', () => {
    const stages = [{ id: 1 }, { id: 2 }];
    const tasks = [
      { id: 9, work_type: 'Bug', stage_id: 1 }, { id: 10, work_type: 'Bug', stage_id: 1 }, { id: 11, work_type: 'Bug', stage_id: 2 },
      { id: 12, work_type: 'Feature', stage_id: 1 },
    ];
    assert.equal(openBugCount(tasks, stages, reqs), 3);
    assert.equal(openBugCount(tasks, stages, []), 2);
  });
  it('links to GitHub\'s page for opening a pull request from a branch', () => {
    assert.equal(compareUrl('acme/robot', 'feature/14 x'), 'https://github.com/acme/robot/compare/feature/14%20x?expand=1');
  });
});

const student = { id: 1, username: 'sam', display_name: 'Sam Student', role: 'student', password_hash: 'x' };
const other = { id: 2, username: 'oli', display_name: 'Oli Other', role: 'student', password_hash: 'x' };
const mentor = { id: 3, username: 'mo', display_name: 'Mo Mentor', role: 'mentor', password_hash: 'x' };
const SW = { 'x-project': '2' };

describe('request routes', () => {
  let h;
  beforeEach(async () => {
    if (h) await h.close();
    h = await startHarness({ storeOptions: {
      users: [student, other, mentor],
      projects: [{ id: 1, name: '2026 Robot', sort: 0 }, { id: 2, name: 'Code', sort: 1, type: 'software' }],
      mechanisms: [{ id: 10, name: 'Intake', project_id: 1 }, { id: 20, name: 'Vision', project_id: 2 }],
      softwareStages: [{ id: 1, name: 'To-do', sort: 1 }, { id: 2, name: 'Done', sort: 2 }],
      softwareTasks: [{ id: 50, project_id: 2, number: 1, title: 'Existing', stage_id: 1, sort: 1 }],
      softwareRequests: [
        { id: 70, project_id: 2, kind: 'bug', title: 'Auto dies', severity: 'High', status: 'New', requested_by: other.id },
        { id: 71, project_id: 2, kind: 'feature', title: 'Rumble', status: 'Under review', requested_by: student.id },
      ],
    } });
  });
  after(() => h?.close());

  it('lists the software project\'s requests, and none for an EM project', async () => {
    assert.equal((await h.call('GET', '/api/software-requests', { user: student, headers: SW })).json.length, 2);
    assert.deepEqual((await h.call('GET', '/api/software-requests', { user: student })).json, []);
  });

  it('meta lists the statuses and severities', async () => {
    const meta = (await h.call('GET', '/api/meta', { user: student, headers: SW })).json;
    assert.deepEqual(meta.requestStatuses.feature, ['New', 'Under review', 'Accepted', 'Done', 'Declined']);
    assert.deepEqual(meta.bugSeverities, ['Low', 'Medium', 'High', 'Critical']);
  });

  it('lets anyone file a bug, recorded as theirs', async () => {
    const res = await h.call('POST', '/api/software-requests', { user: student, headers: SW, body: { kind: 'bug', title: 'Camera freezes', subsystem_id: 20, requester: 'Drive team' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.requested_by, student.id);
    assert.equal(res.json.requester, 'Drive team');
    assert.equal(res.json.project_id, 2);
  });

  it('refuses filing in an EM project, a missing kind, or another project\'s subsystem', async () => {
    assert.equal((await h.call('POST', '/api/software-requests', { user: student, body: { kind: 'bug', title: 'x' } })).json.error,
      'Bug reports and feature requests belong to a software project.');
    assert.equal((await h.call('POST', '/api/software-requests', { user: student, headers: SW, body: { title: 'x' } })).status, 400);
    assert.equal((await h.call('POST', '/api/software-requests', { user: student, headers: SW, body: { kind: 'bug', title: 'x', subsystem_id: 10 } })).json.error, 'Unknown subsystem');
  });

  it('updates a request, checking the status against its kind', async () => {
    assert.equal((await h.call('PATCH', '/api/software-requests/71', { user: other, headers: SW, body: { status: 'Accepted' } })).json.status, 'Accepted');
    assert.equal((await h.call('PATCH', '/api/software-requests/71', { user: other, headers: SW, body: { status: 'Fixed' } })).status, 400);
    assert.equal((await h.call('PATCH', '/api/software-requests/999', { user: other, headers: SW, body: { status: 'New' } })).status, 404);
  });

  it('lets whoever filed it or a mentor delete it, nobody else', async () => {
    const res = await h.call('DELETE', '/api/software-requests/70', { user: student, headers: SW });
    assert.equal(res.status, 403);
    assert.equal(res.json.error, 'Only mentors or the person who filed it can delete this.');
    assert.equal((await h.call('DELETE', '/api/software-requests/70', { user: other, headers: SW })).status, 200);
    assert.equal((await h.call('DELETE', '/api/software-requests/71', { user: mentor, headers: SW })).status, 200);
    assert.equal((await h.call('DELETE', '/api/software-requests/71', { user: mentor, headers: SW })).status, 200, 'already gone is fine');
  });

  it('turns a bug into a Bug task in the first stage and marks it Confirmed', async () => {
    const res = await h.call('POST', '/api/software-requests/70/task', { user: student, headers: SW });
    assert.equal(res.status, 200);
    assert.equal(res.json.task.number, 2);
    assert.equal(res.json.task.work_type, 'Bug');
    assert.equal(res.json.task.stage_id, 1);
    assert.equal(res.json.task.title, 'Auto dies');
    assert.equal(res.json.request.task_id, res.json.task.id);
    assert.equal(res.json.request.status, 'Confirmed');
  });

  it('turns a feature request into a Feature task and marks it Accepted', async () => {
    const res = await h.call('POST', '/api/software-requests/71/task', { user: student, headers: SW });
    assert.equal(res.json.task.work_type, 'Feature');
    assert.equal(res.json.request.status, 'Accepted');
  });

  it('refuses a second task for the same request', async () => {
    await h.call('POST', '/api/software-requests/70/task', { user: student, headers: SW });
    const res = await h.call('POST', '/api/software-requests/70/task', { user: student, headers: SW });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'This already has a task on the board.');
  });

  it('closes the request when its task reaches the last stage, by drag or by edit', async () => {
    const made = (await h.call('POST', '/api/software-requests/70/task', { user: student, headers: SW })).json;
    await h.call('POST', `/api/software-tasks/${made.task.id}/move`, { user: student, headers: SW, body: { stage_id: 2 } });
    assert.equal(h.store.getSoftwareRequest(70).status, 'Fixed');
    const feat = (await h.call('POST', '/api/software-requests/71/task', { user: student, headers: SW })).json;
    await h.call('PATCH', `/api/software-tasks/${feat.task.id}`, { user: student, headers: SW, body: { stage_id: 2 } });
    assert.equal(h.store.getSoftwareRequest(71).status, 'Done');
  });

  it('leaves the request open when its task moves anywhere but the last stage', async () => {
    const made = (await h.call('POST', '/api/software-requests/70/task', { user: student, headers: SW })).json;
    await h.call('POST', `/api/software-tasks/${made.task.id}/move`, { user: student, headers: SW, body: { stage_id: null } });
    assert.equal(h.store.getSoftwareRequest(70).status, 'Confirmed');
  });
});
