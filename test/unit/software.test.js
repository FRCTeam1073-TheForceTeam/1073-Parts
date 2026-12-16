// The software side of a project: the pure rules in server/logic.js, the routes against an in-memory store,
// and the browser helpers in public/js/software.js.
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  HttpError, buildSoftwareTaskData, buildSoftwareTaskPatch, canDeleteSoftwareItem, buildFeatureRequestData,
  buildFeatureRequestPatch, buildProjectPatch, projectChangeBlocked, SOFTWARE_STAGES, SOFTWARE_PRIORITIES, SOFTWARE_TITLE_MAX, SOFTWARE_ASSIGNEES_MAX,
} from '../../server/logic.js';
import {
  stageStep, prSummary, softwareStats, filterSoftwareTasks, boardOrder, repoLink, branchSuggestion,
  softwareMyTasks, sortFeatureRequests, bugSections, priorityRank, requestSections, shortDay, assigneesOf, isAssigned, peopleLabel, reviewersOf, isReviewer,
} from '../../public/js/software.js';
import { startHarness } from './helpers/app-harness.js';

const student = { id: 1, username: 'sam', display_name: 'Sam Student', role: 'student', password_hash: 'x' };
const otherStudent = { id: 2, username: 'pat', display_name: 'Pat Student', role: 'student', password_hash: 'x' };
const mentor = { id: 3, username: 'mo', display_name: 'Mo Mentor', role: 'mentor', password_hash: 'x' };
const users = [student, otherStudent, mentor];

const throwsStatus = (fn, status, message) => assert.throws(fn, (err) => err instanceof HttpError && err.status === status && err.message === message);

describe('software task rules', () => {
  it('a new task starts in To-do as a Normal priority Feature, with no pull request', () => {
    assert.deepEqual(buildSoftwareTaskData({ title: '  Swerve heading hold ' }), {
      title: 'Swerve heading hold', work_type: 'feature', stage: 'todo', priority: 'normal', pr_state: null, reviewers: [],
    });
  });

  it('refuses a task with no title', () => {
    throwsStatus(() => buildSoftwareTaskData({ title: '   ' }), 400, 'A title is required');
    throwsStatus(() => buildSoftwareTaskData({}), 400, 'A title is required');
  });

  it(`refuses a title longer than ${SOFTWARE_TITLE_MAX} characters`, () => {
    throwsStatus(() => buildSoftwareTaskData({ title: 'x'.repeat(SOFTWARE_TITLE_MAX + 1) }), 400, `Keep the title under ${SOFTWARE_TITLE_MAX} characters`);
  });

  it('refuses an unknown stage or work type', () => {
    throwsStatus(() => buildSoftwareTaskData({ title: 'A', stage: 'shipped' }), 400, 'Unknown stage');
    throwsStatus(() => buildSoftwareTaskData({ title: 'A', work_type: 'magic' }), 400, 'Unknown work type');
  });

  it('refuses a branch name with spaces or symbols that would break a link', () => {
    throwsStatus(() => buildSoftwareTaskData({ title: 'A', branch: 'my branch' }), 400, 'Branch names can only use letters, numbers and . _ / -');
    assert.equal(buildSoftwareTaskData({ title: 'A', branch: ' feature/8-heading_hold.v2 ' }).branch, 'feature/8-heading_hold.v2');
  });

  it('reads a pull request number written with a # and marks the PR open when no state is given', () => {
    const data = buildSoftwareTaskData({ title: 'A', pr_number: '#12' });
    assert.equal(data.pr_number, 12);
    assert.equal(data.pr_state, 'open');
  });

  it('refuses a pull request number that is not a positive whole number', () => {
    throwsStatus(() => buildSoftwareTaskData({ title: 'A', pr_number: 'twelve' }), 400, 'The pull request number must be a whole number, like 12');
    throwsStatus(() => buildSoftwareTaskData({ title: 'A', pr_number: 0 }), 400, 'The pull request number must be a whole number, like 12');
  });

  it('drops the PR state and reviewers of a new task with no PR number', () => {
    const data = buildSoftwareTaskData({ title: 'A', pr_state: 'merged', reviewer: 3 });
    assert.equal(data.pr_state, null);
    assert.deepEqual(data.reviewers, []);
  });

  it('a patch keeps only the fields that were sent', () => {
    assert.deepEqual(buildSoftwareTaskPatch({}, { note: ' Needs robot time ', extra: 'ignored' }), { note: 'Needs robot time' });
  });

  it('a patch that clears the PR number clears its state and reviewers too', () => {
    assert.deepEqual(buildSoftwareTaskPatch({ pr_number: 12, pr_state: 'open' }, { pr_number: '' }), {
      pr_number: null, pr_state: null, reviewers: [],
    });
  });

  it('a patch that adds the first PR number marks it open; one that changes the number leaves the state alone', () => {
    assert.equal(buildSoftwareTaskPatch({ pr_number: null }, { pr_number: 4 }).pr_state, 'open');
    assert.equal('pr_state' in buildSoftwareTaskPatch({ pr_number: 4, pr_state: 'draft' }, { pr_number: 5 }), false);
  });

  it('mentors and whoever added a task can delete it, nobody else', () => {
    const task = { created_by: student.id };
    assert.equal(canDeleteSoftwareItem(student, task), true);
    assert.equal(canDeleteSoftwareItem(mentor, task), true);
    assert.equal(canDeleteSoftwareItem(otherStudent, task), false);
  });
});

describe('feature request rules', () => {
  it('a student\'s new request starts as New, even if they ask for another status', () => {
    assert.equal(buildFeatureRequestData(student, { title: 'Auto selector', status: 'accepted' }).status, 'new');
  });

  it('a mentor can file a request with a status', () => {
    assert.equal(buildFeatureRequestData(mentor, { title: 'Auto selector', status: 'review' }).status, 'review');
  });

  it('"requested by" defaults to the person making the request', () => {
    assert.equal(buildFeatureRequestData(student, { title: 'Rumble' }).requested_by, 'Sam Student');
    assert.equal(buildFeatureRequestData(student, { title: 'Rumble', requested_by: 'Drive team' }).requested_by, 'Drive team');
  });

  it('refuses a request with no title, or an unknown status', () => {
    throwsStatus(() => buildFeatureRequestData(student, {}), 400, 'A title is required');
    throwsStatus(() => buildFeatureRequestData(mentor, { title: 'A', status: 'maybe' }), 400, 'Unknown status');
  });

  it('the person who made a request can edit its words', () => {
    assert.deepEqual(buildFeatureRequestPatch(student, { created_by: student.id, status: 'new' }, { title: 'Better title' }), { title: 'Better title' });
  });

  it('the person who made a request cannot change its status', () => {
    throwsStatus(() => buildFeatureRequestPatch(student, { created_by: student.id, status: 'new' }, { status: 'accepted' }), 403, "Only mentors can change a request's status.");
  });

  it('sending the unchanged status back with an edit is fine', () => {
    assert.deepEqual(buildFeatureRequestPatch(student, { created_by: student.id, status: 'new' }, { title: 'B', status: 'new' }), { title: 'B' });
  });

  it('someone else\'s request cannot be edited by a student', () => {
    throwsStatus(() => buildFeatureRequestPatch(otherStudent, { created_by: student.id }, { title: 'Mine now' }), 403, 'Only mentors or the person who made this request can change it.');
  });
});

describe('project rules for the software side', () => {
  it('keeps a repository link without its trailing slash or .git', () => {
    assert.equal(buildProjectPatch({ repo_url: ' https://github.com/team/robot.git ' }).repo_url, 'https://github.com/team/robot');
    assert.equal(buildProjectPatch({ repo_url: 'https://github.com/team/robot/' }).repo_url, 'https://github.com/team/robot');
  });

  it('a blank repository link clears it', () => {
    assert.equal(buildProjectPatch({ repo_url: '' }).repo_url, null);
  });

  it('refuses a repository link that is not a web address', () => {
    assert.throws(() => buildProjectPatch({ repo_url: 'github.com/team/robot' }), (e) => e.status === 400);
    assert.throws(() => buildProjectPatch({ repo_url: 'javascript:alert(1)' }), (e) => e.status === 400 && /https/.test(e.message));
  });

  it('a project with software tasks or requests cannot be deleted', () => {
    const projects = [{ id: 1, archived: 0 }, { id: 2, archived: 1 }];
    assert.equal(projectChangeBlocked(projects, projects[1], 'delete', { software: 2 }),
      'This project still has 2 software items. Archive it instead, or delete those first.');
  });

  it('lists every kind of thing left in a project that cannot be deleted', () => {
    const projects = [{ id: 1, archived: 0 }, { id: 2, archived: 1 }];
    assert.equal(projectChangeBlocked(projects, projects[1], 'delete', { orders: 1, parts: 2, software: 1 }),
      'This project still has 1 order, 2 custom parts and 1 software item. Archive it instead, or delete those first.');
  });
});

describe('software board helpers (browser)', () => {
  const stages = SOFTWARE_STAGES;

  it('counts board steps without the Backlog: To-do is 1 of 5 and Done is 5 of 5', () => {
    assert.deepEqual(stageStep('todo', stages), { step: 1, total: 5 });
    assert.deepEqual(stageStep('done', stages), { step: 5, total: 5 });
  });

  it('a task in the Backlog has no board step', () => {
    assert.equal(stageStep('backlog', stages), null);
  });

  it('says nothing about a pull request that does not exist', () => {
    assert.equal(prSummary({ pr_number: null }), null);
  });

  it('describes a merged pull request as merged into main', () => {
    assert.equal(prSummary({ pr_number: 9, pr_state: 'merged' }), 'Merged into main');
  });

  it('an open PR with no reviewer needs a reviewer', () => {
    assert.equal(prSummary({ pr_number: 12, pr_state: 'open' }), 'Needs reviewer');
  });

  it('names the reviewer of an open PR', () => {
    assert.equal(prSummary({ pr_number: 12, pr_state: 'open', reviewer: 3 }, { personName: () => 'Mo Mentor' }), 'Review: Mo Mentor');
  });

  it('a draft PR with nothing else to say has no summary line', () => {
    assert.equal(prSummary({ pr_number: 13, pr_state: 'draft' }), null);
  });

  it('counts open tasks, reviews, robot testing and open bugs for the stats row', () => {
    const tasks = [
      { stage: 'backlog', work_type: 'feature' }, { stage: 'progress', work_type: 'bug' }, { stage: 'review', work_type: 'feature' },
      { stage: 'testing', work_type: 'tuning' }, { stage: 'done', work_type: 'bug' },
    ];
    assert.deepEqual(softwareStats(tasks), { open: 4, review: 1, robot: 1, bugs: 1 });
  });

  describe('filters', () => {
    const tasks = [
      { id: 1, number: 7, title: 'Shooter velocity PID', subsystem: 'Shooter', work_type: 'tuning', assigned_to: null },
      { id: 2, number: 14, title: 'AprilTag pose estimate', subsystem: 'Vision', work_type: 'feature', assigned_to: 1, branch: '14-vision-pose' },
      { id: 3, number: 15, title: 'Intake jam detection', subsystem: null, work_type: 'bug', assigned_to: 2 },
    ];
    const ids = (list) => list.map((t) => t.id);

    it('keeps one subsystem, or the tasks with none', () => {
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { subsystem: 'Vision' })), [2]);
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { subsystem: 'none' })), [3]);
    });

    it('keeps the tasks assigned to me, or to nobody', () => {
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { person: 'me' }, 1)), [2]);
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { person: 'nobody' }, 1)), [1]);
    });

    it('keeps one work type', () => {
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { type: 'bug' })), [3]);
    });

    it('finds a task by its number, with or without the #', () => {
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { query: '#14' })), [2]);
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { query: '7' })), [1]);
    });

    it('finds a task by its branch name', () => {
      assert.deepEqual(ids(filterSoftwareTasks(tasks, { query: 'vision-pose' })), [2]);
    });
  });

  it('puts tasks in their drag-and-drop order, oldest first when two share a spot', () => {
    const tasks = [
      { id: 1, number: 3, sort: 2 },
      { id: 2, number: 1, sort: 1 },
      { id: 4, number: 4, sort: 3 },
      { id: 3, number: 2, sort: 3 },
    ];
    assert.deepEqual(boardOrder(tasks).map((t) => t.id), [2, 1, 3, 4]);
  });

  it('leaves the list it was given alone', () => {
    const tasks = [{ id: 1, sort: 2 }, { id: 2, sort: 1 }];
    boardOrder(tasks);
    assert.deepEqual(tasks.map((t) => t.id), [1, 2]);
  });

  it('links a branch and a pull request into the repository', () => {
    assert.equal(repoLink('https://github.com/t/r', 'branch', 'feature/8 hold'), 'https://github.com/t/r/tree/feature/8%20hold');
    assert.equal(repoLink('https://github.com/t/r', 'pr', 12), 'https://github.com/t/r/pull/12');
  });

  it('makes no link when the project has no repository', () => {
    assert.equal(repoLink(null, 'pr', 12), null);
  });

  it('suggests a branch name from the task number and the main words of its title', () => {
    assert.equal(branchSuggestion(17, 'Show battery voltage on the dashboard'), '17-battery-voltage-dashboard');
    assert.equal(branchSuggestion(undefined, 'Swerve heading hold'), 'swerve-heading-hold');
  });

  it('groups my software work: reviews waiting on me, my open tasks by stage, and my finished ones', () => {
    const tasks = [
      { id: 1, sort: 1, stage: 'progress', assigned_to: 1 },
      { id: 2, sort: 2, stage: 'review', assigned_to: 2, reviewer: 1 },
      { id: 3, sort: 3, stage: 'done', assigned_to: 1, done_at: '2026-01-01' },
      { id: 4, sort: 4, stage: 'todo', assigned_to: 2 },
    ];
    const mine = softwareMyTasks(tasks, 1);
    assert.deepEqual(mine.reviews.map((t) => t.id), [2]);
    assert.deepEqual(Object.keys(mine.byStage), ['progress']);
    assert.deepEqual(mine.done.map((t) => t.id), [3]);
  });

  it('lists feature requests new first, then under review, accepted, done and declined', () => {
    const statuses = ['new', 'review', 'accepted', 'declined', 'done'].map((key) => ({ key }));
    const requests = [
      { id: 1, status: 'declined' }, { id: 2, status: 'accepted' }, { id: 3, status: 'new' }, { id: 4, status: 'done' }, { id: 5, status: 'review' },
    ];
    assert.deepEqual(sortFeatureRequests(requests, statuses).map((r) => r.id), [3, 5, 2, 4, 1]);
  });
});

describe('software routes', () => {
  let app;
  const second = { id: 2, name: '2027 season', sort: 1 };
  beforeEach(async () => {
    await app?.close();
    app = await startHarness({ storeOptions: {
      users,
      projects: [{ id: 1, name: '2026 season', sort: 0 }, second],
      softwareTasks: [
        { id: 10, project_id: 1, number: 1, title: 'Clean up CAN IDs', stage: 'done', sort: 1, created_by: student.id },
        { id: 11, project_id: 1, number: 2, title: 'Swerve heading hold', stage: 'review', sort: 1, created_by: student.id },
        { id: 12, project_id: 1, number: 3, title: 'Shooter PID', stage: 'review', sort: 2, created_by: student.id },
        { id: 20, project_id: 2, number: 1, title: 'Next season task', stage: 'todo', sort: 1, created_by: student.id },
      ],
      featureRequests: [
        { id: 30, project_id: 1, title: 'Auto selector', subsystem: 'Dashboard', requested_by: 'Drive team', status: 'new', created_by: student.id },
      ],
    } });
  });
  after(() => app?.close());

  it('lists only the open project\'s software tasks', async () => {
    const res = await app.call('GET', '/api/software-tasks', { user: student, headers: { 'x-project': '2' } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.map((t) => t.id), [20]);
  });

  it('a new task gets the next number in its project and goes to the end of its stage', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Intake jam detection', stage: 'review' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.number, 4);
    assert.equal(res.json.project_id, 1);
    assert.equal(res.json.sort, 3);
    assert.equal(res.json.created_by, student.id);
  });

  it('numbers each project\'s tasks separately', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Two' }, headers: { 'x-project': '2' } });
    assert.equal(res.json.number, 2);
  });

  it('a task added straight into Done is stamped done', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Already done', stage: 'done' } });
    const stamp = app.state.calls.find((c) => c.op === 'updateSoftwareTask' && c.args[0] === res.json.id);
    assert.equal(stamp.args[2], 'done_at = NOW');
  });

  it('creates a task with several assignees', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Pair task', assignees: [student.id, mentor.id] } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.assignees, [student.id, mentor.id]);
    assert.equal('assignees' in app.state.calls.findLast((c) => c.op === 'insertSoftwareTask').args[0], false);
  });

  it('refuses a list with someone not on the team in it', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'A', assignees: [student.id, 99] } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Unknown team member');
  });

  it('replaces the assignees when a task is edited', async () => {
    const made = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Swap', assignees: [student.id] } });
    const res = await app.call('PATCH', `/api/software-tasks/${made.json.id}`, { user: student, body: { assignees: [mentor.id] } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.assignees, [mentor.id]);
  });

  it('leaves the assignees alone when an edit does not mention them', async () => {
    const made = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Keep', assignees: [student.id, mentor.id] } });
    const before = app.state.calls.filter((c) => c.op === 'setSoftwareAssignees').length;
    const res = await app.call('PATCH', `/api/software-tasks/${made.json.id}`, { user: student, body: { title: 'Keep it' } });
    assert.deepEqual(res.json.assignees, [student.id, mentor.id]);
    assert.equal(app.state.calls.filter((c) => c.op === 'setSoftwareAssignees').length, before);
  });

  it('unassigns everyone with an empty list', async () => {
    const made = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Clear', assignees: [student.id] } });
    const res = await app.call('PATCH', `/api/software-tasks/${made.json.id}`, { user: student, body: { assignees: [] } });
    assert.deepEqual(res.json.assignees, []);
  });

  it('creates a task with two reviewers on its pull request', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Reviewed', pr_number: 9, reviewers: [mentor.id, student.id] } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.reviewers, [mentor.id, student.id]);
    assert.equal('reviewers' in app.state.calls.findLast((c) => c.op === 'insertSoftwareTask').args[0], false);
  });

  it('refuses a reviewer who is not on the team', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'A', pr_number: 9, reviewers: [99] } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Unknown team member');
  });

  it('clears the reviewers when the pull request number is removed', async () => {
    const made = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'PR', pr_number: 9, reviewers: [mentor.id] } });
    const res = await app.call('PATCH', `/api/software-tasks/${made.json.id}`, { user: student, body: { pr_number: '' } });
    assert.deepEqual(res.json.reviewers, []);
  });

  it('leaves the reviewers alone when an edit does not mention them', async () => {
    const made = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'PR', pr_number: 9, reviewers: [mentor.id] } });
    const res = await app.call('PATCH', `/api/software-tasks/${made.json.id}`, { user: student, body: { title: 'PR two' } });
    assert.deepEqual(res.json.reviewers, [mentor.id]);
  });

  it('refuses a task assigned to someone not on the team', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'A', assigned_to: 99 } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Unknown team member');
  });

  it('refuses a new task with no title', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: '' } });
    assert.equal(res.status, 400);
  });

  it('editing a missing task is a 404', async () => {
    const res = await app.call('PATCH', '/api/software-tasks/999', { user: student, body: { title: 'x' } });
    assert.equal(res.status, 404);
  });

  it('changing the stage in an edit moves the task to the end of that stage and updates its done time', async () => {
    const res = await app.call('PATCH', '/api/software-tasks/11', { user: otherStudent, body: { stage: 'done' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.stage, 'done');
    assert.equal(res.json.sort, 2);
    const call = app.state.calls.find((c) => c.op === 'updateSoftwareTask');
    assert.match(call.args[2], /done_at = NOW/);
  });

  it('dragging a task in front of another puts it between that task and the one before', async () => {
    const res = await app.call('POST', '/api/software-tasks/10/move', { user: student, body: { stage: 'review', before_id: 12 } });
    assert.equal(res.status, 200);
    assert.equal(res.json.stage, 'review');
    assert.equal(res.json.sort, 1.5);
    assert.match(app.state.calls.at(-1).args[2], /done_at = NULL/);
  });

  it('refuses a move to a stage that does not exist', async () => {
    const res = await app.call('POST', '/api/software-tasks/10/move', { user: student, body: { stage: 'shipped' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Unknown stage');
  });

  it('a student cannot delete someone else\'s task', async () => {
    const res = await app.call('DELETE', '/api/software-tasks/11', { user: otherStudent });
    assert.equal(res.status, 403);
    assert.ok(app.store.getSoftwareTask(11));
  });

  it('a mentor can delete any task', async () => {
    const res = await app.call('DELETE', '/api/software-tasks/11', { user: mentor });
    assert.equal(res.status, 200);
    assert.equal(app.store.getSoftwareTask(11), null);
  });

  it('meta sends the fixed software lists to the browser', async () => {
    const res = await app.call('GET', '/api/meta', { user: student });
    assert.deepEqual(res.json.software.stages.map((s) => s.key), ['backlog', 'todo', 'progress', 'review', 'testing', 'done']);
    assert.ok(res.json.software.workTypes.some((w) => w.key === 'bug'));
  });

  it('anyone can file a feature request in the open project', async () => {
    const res = await app.call('POST', '/api/feature-requests', { user: student, body: { title: 'Vision status light', subsystem: 'Vision' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.project_id, 1);
    assert.equal(res.json.status, 'new');
    assert.equal(res.json.requested_by, 'Sam Student');
  });

  it('a student changing a request\'s status gets a 403', async () => {
    const res = await app.call('PATCH', '/api/feature-requests/30', { user: student, body: { status: 'accepted' } });
    assert.equal(res.status, 403);
    assert.equal(app.store.getFeatureRequest(30).status, 'new');
  });

  it('a mentor can change a request\'s status', async () => {
    const res = await app.call('PATCH', '/api/feature-requests/30', { user: mentor, body: { status: 'review' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'review');
  });

  it('a student cannot delete someone else\'s request', async () => {
    const res = await app.call('DELETE', '/api/feature-requests/30', { user: otherStudent });
    assert.equal(res.status, 403);
  });

  it('a mentor turns a request into a Backlog feature task and marks it accepted', async () => {
    const res = await app.call('POST', '/api/feature-requests/30/task', { user: mentor });
    assert.equal(res.status, 200);
    assert.equal(res.json.task.stage, 'backlog');
    assert.equal(res.json.task.work_type, 'feature');
    assert.equal(res.json.task.subsystem, 'Dashboard');
    assert.match(res.json.task.description, /Requested by Drive team/);
    assert.equal(res.json.request.status, 'accepted');
    assert.equal(res.json.request.task_id, res.json.task.id);
  });

  it('a request already on the board cannot be added again', async () => {
    await app.call('POST', '/api/feature-requests/30/task', { user: mentor });
    const res = await app.call('POST', '/api/feature-requests/30/task', { user: mentor });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'This request is already on the board.');
  });

  it('a student cannot turn a request into a task', async () => {
    const res = await app.call('POST', '/api/feature-requests/30/task', { user: student });
    assert.equal(res.status, 403);
  });

  it('a mentor can set the project\'s repository link', async () => {
    const res = await app.call('PATCH', '/api/projects/1', { user: mentor, body: { repo_url: 'https://github.com/team/robot/' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.repo_url, 'https://github.com/team/robot');
  });

  it('a project with software tasks cannot be deleted', async () => {
    const res = await app.call('DELETE', '/api/projects/2', { user: mentor });
    assert.equal(res.status, 400);
    assert.match(res.json.error, /1 software item/);
  });
});

describe('error statuses', () => {
  it('an error carrying another site\'s status (an Onshape 401) reaches the browser as a 400, not a sign-out', async () => {
    const onshape = {
      isConfigured: () => true, saveKeys() {}, testConnection: async () => ({}),
      fetchParts: async () => { throw Object.assign(new Error('Onshape refused the keys'), { status: 401 }); },
    };
    const app = await startHarness({ storeOptions: { users }, onshape });
    try {
      const res = await app.call('POST', '/api/onshape/bom', { user: student, body: { url: 'https://cad.onshape.com/documents/x' } });
      assert.equal(res.status, 400);
      assert.equal(res.json.error, 'Onshape refused the keys');
    } finally {
      await app.close();
    }
  });
});

describe('software stage colors', () => {
  const hue = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (!d) return null;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };

  it('run from red at To-do to green at Done', () => {
    const working = SOFTWARE_STAGES.filter((s) => s.key !== 'backlog').map((s) => hue(s.color));
    assert.ok(working[0] < 15, `To-do should be red, hue ${working[0]}`);
    assert.ok(working.at(-1) > 100 && working.at(-1) < 160, `Done should be green, hue ${working.at(-1)}`);
    for (let i = 1; i < working.length; i++) assert.ok(working[i] > working[i - 1], 'each stage is further toward green');
  });

  it('keep the Backlog grey, since nothing has started', () => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(SOFTWARE_STAGES[0].color.slice(i, i + 2), 16));
    assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 20, 'Backlog has no strong hue');
  });
});

describe('shortDay', () => {
  // Noon local time, so the UTC database times below land on predictable local days.
  const now = new Date(2027, 0, 14, 12, 0, 0);
  const utc = (y, m, d, hh = 12) => new Date(y, m, d, hh).toISOString().replace('T', ' ').slice(0, 19);

  it('says Today for a time earlier today', () => {
    assert.equal(shortDay(utc(2027, 0, 14, 9), now), 'Today');
  });

  it('says Yesterday for the day before', () => {
    assert.equal(shortDay(utc(2027, 0, 13), now), 'Yesterday');
  });

  it('gives the month and day for an older date this year', () => {
    assert.equal(shortDay(utc(2027, 0, 3), now), 'Jan 3');
  });

  it('adds the year for a date from another year', () => {
    assert.equal(shortDay(utc(2026, 11, 20), now), 'Dec 20, 2026');
  });

  it('reads database times as UTC', () => {
    const d = new Date('2027-01-10T23:30:00Z');
    assert.equal(shortDay('2027-01-10 23:30:00', now), `${['Jan'][0]} ${d.getDate()}`);
  });

  it('returns nothing for a missing or unreadable date', () => {
    assert.equal(shortDay(null, now), '');
    assert.equal(shortDay('not a date', now), '');
  });
});

describe('several assignees', () => {
  it('turns an assignee list into unique team member ids', () => {
    assert.deepEqual(buildSoftwareTaskData({ title: 'A', assignees: [3, '4', 3, ''] }).assignees, [3, 4]);
  });

  it('still accepts a single assigned_to as a one-person list', () => {
    assert.deepEqual(buildSoftwareTaskData({ title: 'A', assigned_to: 5 }).assignees, [5]);
    assert.deepEqual(buildSoftwareTaskPatch({}, { assigned_to: null }).assignees, []);
  });

  it('leaves assignees out of an edit that does not mention them', () => {
    assert.equal('assignees' in buildSoftwareTaskPatch({}, { title: 'B' }), false);
  });

  it('refuses assignees that are not a list', () => {
    assert.throws(() => buildSoftwareTaskData({ title: 'A', assignees: 3 }), { status: 400, message: 'Assignees must be a list of team members' });
  });

  it('refuses an id that is not a person', () => {
    assert.throws(() => buildSoftwareTaskData({ title: 'A', assignees: ['abc'] }), { status: 400, message: 'Unknown team member' });
  });

  it(`refuses more than ${SOFTWARE_ASSIGNEES_MAX} people`, () => {
    const ids = Array.from({ length: SOFTWARE_ASSIGNEES_MAX + 1 }, (_, i) => i + 1);
    assert.throws(() => buildSoftwareTaskData({ title: 'A', assignees: ids }), { status: 400 });
  });

  it('reads the people on a task, including older single-assignee tasks', () => {
    assert.deepEqual(assigneesOf({ assignees: [1, 2] }), [1, 2]);
    assert.deepEqual(assigneesOf({ assigned_to: 3 }), [3]);
    assert.deepEqual(assigneesOf({}), []);
  });

  it('knows whether someone is on a task', () => {
    assert.equal(isAssigned({ assignees: [1, 2] }, 2), true);
    assert.equal(isAssigned({ assignees: [1, 2] }, 3), false);
    assert.equal(isAssigned({ assignees: [] }, null), false);
  });

  it('labels up to two names, then a count', () => {
    assert.equal(peopleLabel([]), '');
    assert.equal(peopleLabel(['Maya Chen']), 'Maya Chen');
    assert.equal(peopleLabel(['Maya Chen', 'Sam Patel']), 'Maya Chen, Sam Patel');
    assert.equal(peopleLabel(['Maya Chen', 'Sam Patel', 'Jordan Reyes', 'Alex Kim']), 'Maya Chen, Sam Patel +2');
  });

  it('filters by any of a task\'s assignees', () => {
    const tasks = [{ id: 1, assignees: [1, 2] }, { id: 2, assignees: [] }, { id: 3, assignees: [3] }];
    assert.deepEqual(filterSoftwareTasks(tasks, { person: '2' }).map((t) => t.id), [1]);
    assert.deepEqual(filterSoftwareTasks(tasks, { person: 'me' }, 2).map((t) => t.id), [1]);
    assert.deepEqual(filterSoftwareTasks(tasks, { person: 'nobody' }).map((t) => t.id), [2]);
  });

  it('finds a task by the name of its second assignee', () => {
    const tasks = [{ id: 1, title: 'X', assignees: [1, 2] }];
    const names = { 1: 'Maya', 2: 'Sam' };
    assert.deepEqual(filterSoftwareTasks(tasks, { query: 'sam' }, null, (id) => names[id]).map((t) => t.id), [1]);
  });

  it('puts a shared task on everyone\'s My Tasks', () => {
    const tasks = [{ id: 1, sort: 1, stage: 'progress', assignees: [1, 2] }];
    assert.equal(softwareMyTasks(tasks, 1).byStage.progress.length, 1);
    assert.equal(softwareMyTasks(tasks, 2).byStage.progress.length, 1);
  });

  it('does not list a review for someone who is also working on the task', () => {
    const tasks = [{ id: 1, sort: 1, stage: 'review', assignees: [1, 2], reviewer: 2 }];
    assert.deepEqual(softwareMyTasks(tasks, 2).reviews, []);
  });
});

describe('several reviewers', () => {
  it('turns a reviewer list into unique team member ids', () => {
    assert.deepEqual(buildSoftwareTaskData({ title: 'A', pr_number: 3, reviewers: [4, '4', 5] }).reviewers, [4, 5]);
  });

  it('still accepts a single reviewer as a one-person list', () => {
    assert.deepEqual(buildSoftwareTaskData({ title: 'A', pr_number: 3, reviewer: 4 }).reviewers, [4]);
    assert.deepEqual(buildSoftwareTaskPatch({ pr_number: 3 }, { reviewer: '' }).reviewers, []);
  });

  it('refuses reviewers that are not a list', () => {
    assert.throws(() => buildSoftwareTaskData({ title: 'A', pr_number: 3, reviewers: 4 }), { status: 400, message: 'Reviewers must be a list of team members' });
  });

  it(`refuses more than ${SOFTWARE_ASSIGNEES_MAX} reviewers`, () => {
    const ids = Array.from({ length: SOFTWARE_ASSIGNEES_MAX + 1 }, (_, i) => i + 1);
    assert.throws(() => buildSoftwareTaskData({ title: 'A', pr_number: 3, reviewers: ids }), { status: 400, message: `Add at most ${SOFTWARE_ASSIGNEES_MAX} reviewers to one task` });
  });

  it('reads the reviewers of a task, including older single-reviewer tasks', () => {
    assert.deepEqual(reviewersOf({ reviewers: [1, 2] }), [1, 2]);
    assert.deepEqual(reviewersOf({ reviewer: 3 }), [3]);
    assert.deepEqual(reviewersOf({}), []);
  });

  it('knows whether someone is reviewing a task', () => {
    assert.equal(isReviewer({ reviewers: [1, 2] }, 2), true);
    assert.equal(isReviewer({ reviewers: [1] }, 2), false);
  });

  it('names every reviewer in the pull request line', () => {
    const names = { 3: 'Mo Mentor', 4: 'Sam' };
    assert.equal(prSummary({ pr_number: 12, pr_state: 'open', reviewers: [3, 4] }, { personName: (id) => names[id] }), 'Review: Mo Mentor, Sam');
  });

  it('lists a review for each of its reviewers', () => {
    const tasks = [{ id: 1, sort: 1, stage: 'review', assignees: [9], reviewers: [1, 2] }];
    assert.equal(softwareMyTasks(tasks, 1).reviews.length, 1);
    assert.equal(softwareMyTasks(tasks, 2).reviews.length, 1);
  });
});

describe('no CI checks', () => {
  it('ignores a checks value sent by an older page', () => {
    assert.equal('checks' in buildSoftwareTaskData({ title: 'A', pr_number: 3, checks: 'passing' }), false);
    assert.equal('checks' in buildSoftwareTaskPatch({ pr_number: 3 }, { checks: 'failing' }), false);
  });

  it('leaves a stored checks value out of the pull request line', () => {
    assert.equal(prSummary({ pr_number: 12, pr_state: 'open', checks: 'failing', reviewers: [3] }, { personName: () => 'Mo' }), 'Review: Mo');
  });
});

describe('Bugs page sections', () => {
  const bug = (number, stage, extra = {}) => ({ id: number, number, title: `Bug ${number}`, work_type: 'bug', stage, assignees: [], ...extra });

  it('groups open bugs by stage, newest first', () => {
    const { byStage } = bugSections([bug(1, 'todo'), bug(3, 'todo'), bug(2, 'progress')]);
    assert.deepEqual(byStage.todo.map((t) => t.number), [3, 1]);
    assert.deepEqual(byStage.progress.map((t) => t.number), [2]);
  });

  it('leaves out tasks that are not bugs', () => {
    const { byStage, counts } = bugSections([bug(1, 'todo'), { ...bug(2, 'todo'), work_type: 'feature' }]);
    assert.deepEqual(byStage.todo.map((t) => t.number), [1]);
    assert.equal(counts.open, 1);
  });

  it('lists fixed bugs apart, most recently fixed first', () => {
    const { byStage, fixed } = bugSections([
      bug(1, 'done', { done_at: '2026-12-01 10:00:00' }),
      bug(2, 'done', { done_at: '2026-12-05 10:00:00' }),
      bug(3, 'review'),
    ]);
    assert.deepEqual(fixed.map((t) => t.number), [2, 1]);
    assert.equal(byStage.done, undefined);
  });

  it('counts open, unassigned, being fixed and fixed bugs', () => {
    const { counts } = bugSections([
      bug(1, 'backlog'),
      bug(2, 'progress', { assignees: [4] }),
      bug(3, 'testing', { assignees: [4] }),
      bug(4, 'done'),
    ]);
    assert.deepEqual(counts, { open: 3, unassigned: 1, active: 2, fixed: 1 });
  });
});

describe('Feature Requests page sections', () => {
  const req = (id, status, created_at = `2026-12-0${id} 09:00:00`) => ({ id, title: `Request ${id}`, status, created_at });

  it('groups requests by status, newest first', () => {
    const { byStatus } = requestSections([req(1, 'new'), req(3, 'new'), req(2, 'accepted')]);
    assert.deepEqual(byStatus.new.map((r) => r.id), [3, 1]);
    assert.deepEqual(byStatus.accepted.map((r) => r.id), [2]);
  });

  it('counts New, Under review and Accepted as open and Done and Declined as closed', () => {
    const { open, closed } = requestSections([req(1, 'new'), req(2, 'review'), req(3, 'accepted'), req(4, 'done'), req(5, 'declined')]);
    assert.equal(open, 3);
    assert.equal(closed, 2);
  });

  it('breaks a tie in date by the newer request', () => {
    const { byStatus } = requestSections([req(1, 'new', '2026-12-01'), req(2, 'new', '2026-12-01')]);
    assert.deepEqual(byStatus.new.map((r) => r.id), [2, 1]);
  });
});

describe('software task priority', () => {
  it('offers Low, Normal, High and Urgent', () => {
    assert.deepEqual(SOFTWARE_PRIORITIES.map((p) => p.name), ['Low', 'Normal', 'High', 'Urgent']);
  });

  it('keeps the priority a new task is given', () => {
    assert.equal(buildSoftwareTaskData({ title: 'A', priority: 'urgent' }).priority, 'urgent');
  });

  it('treats a blank priority as Normal', () => {
    assert.equal(buildSoftwareTaskData({ title: 'A', priority: '' }).priority, 'normal');
    assert.equal(buildSoftwareTaskPatch({}, { priority: null }).priority, 'normal');
  });

  it('refuses an unknown priority', () => {
    throwsStatus(() => buildSoftwareTaskData({ title: 'A', priority: 'asap' }), 400, 'Priority must be Low, Normal, High or Urgent');
  });

  it('a change that leaves out the priority does not touch it', () => {
    assert.equal('priority' in buildSoftwareTaskPatch({}, { title: 'B' }), false);
  });

  it('ranks Urgent, High, Normal, then Low, with a missing priority as Normal', () => {
    assert.deepEqual(['low', 'normal', 'urgent', 'high'].sort((a, b) => priorityRank(a) - priorityRank(b)), ['urgent', 'high', 'normal', 'low']);
    assert.equal(priorityRank(undefined), priorityRank('normal'));
    assert.equal(priorityRank('weird'), priorityRank('normal'));
  });

  it('lists the most urgent bugs first in each stage, then the newest', () => {
    const bug = (number, priority) => ({ id: number, number, title: `Bug ${number}`, work_type: 'bug', stage: 'todo', priority, assignees: [] });
    const { byStage } = bugSections([bug(1, 'urgent'), bug(2, 'normal'), bug(3, 'low'), bug(4, 'normal'), bug(5, 'high')]);
    assert.deepEqual(byStage.todo.map((t) => t.number), [1, 5, 4, 2, 3]);
  });
});

describe('software task priority routes', () => {
  let app;
  beforeEach(async () => {
    await app?.close();
    app = await startHarness({ storeOptions: {
      users,
      softwareTasks: [{ id: 11, project_id: 1, number: 1, title: 'Swerve heading hold', stage: 'todo', priority: 'normal', sort: 1, created_by: student.id }],
    } });
  });
  after(() => app?.close());

  it('saves the priority of a new task', async () => {
    const res = await app.call('POST', '/api/software-tasks', { user: student, body: { title: 'Brownout on climb', priority: 'urgent' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.priority, 'urgent');
  });

  it('changes the priority of a task', async () => {
    const res = await app.call('PATCH', '/api/software-tasks/11', { user: student, body: { priority: 'high' } });
    assert.equal(res.status, 200);
    assert.equal(res.json.priority, 'high');
  });

  it('refuses an unknown priority with a 400', async () => {
    const res = await app.call('PATCH', '/api/software-tasks/11', { user: student, body: { priority: 'asap' } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Priority must be Low, Normal, High or Urgent');
  });

  it('sends the list of priorities to the page', async () => {
    const res = await app.call('GET', '/api/meta', { user: student });
    assert.deepEqual(res.json.software.priorities.map((p) => p.key), ['low', 'normal', 'high', 'urgent']);
  });
});
