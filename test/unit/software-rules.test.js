// Software board rules: repository names, branch names, task validation and project pairing.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  HttpError, parseGithubRepo, branchName, buildSoftwareTaskData, buildSoftwareTaskPatch, pairingBlocked,
  projectChangeBlocked, buildProjectPatch, WORK_TYPES, DEFAULT_SUBSYSTEMS,
} from '../../server/logic.js';

const throws400 = (fn, message) => assert.throws(fn, (err) => err instanceof HttpError && err.status === 400 && (!message || err.message === message));
const REPO_MSG = 'Enter the repository as owner/name, e.g. FRCTeam1073-TheForceTeam/Robot2027';

describe('parseGithubRepo', () => {
  it('accepts owner/name', () => assert.equal(parseGithubRepo('FRCTeam1073-TheForceTeam/Robot2027'), 'FRCTeam1073-TheForceTeam/Robot2027'));
  it('accepts a GitHub link, with or without .git and a trailing slash', () => {
    assert.equal(parseGithubRepo('https://github.com/acme/robot'), 'acme/robot');
    assert.equal(parseGithubRepo('https://github.com/acme/robot.git'), 'acme/robot');
    assert.equal(parseGithubRepo('github.com/acme/robot/'), 'acme/robot');
  });
  it('accepts an SSH clone address', () => assert.equal(parseGithubRepo('git@github.com:acme/robot.git'), 'acme/robot'));
  it('treats an empty value as no repository', () => {
    assert.equal(parseGithubRepo(''), null);
    assert.equal(parseGithubRepo(null), null);
  });
  it('refuses something that is not a repository', () => {
    throws400(() => parseGithubRepo('robot'), REPO_MSG);
    throws400(() => parseGithubRepo('https://gitlab.com/acme/robot'), REPO_MSG);
    throws400(() => parseGithubRepo('acme/robot/tree/main'), REPO_MSG);
    throws400(() => parseGithubRepo('acme/..'), REPO_MSG);
  });
  it('is applied to a project patch', () => {
    assert.deepEqual(buildProjectPatch({ github_repo: 'https://github.com/acme/robot' }), { github_repo: 'acme/robot' });
    throws400(() => buildProjectPatch({ github_repo: 'nope' }), REPO_MSG);
  });
});

describe('branchName', () => {
  it('keeps a normal branch name', () => {
    assert.equal(branchName('14-vision-pose'), '14-vision-pose');
    assert.equal(branchName('feature/14_vision.v2'), 'feature/14_vision.v2');
  });
  it('treats empty as "find it by number"', () => assert.equal(branchName('  '), null));
  it('refuses names git would refuse', () => {
    for (const bad of ['has space', 'a..b', '/lead', 'trail/', 'x.lock', 'a//b', '-x', 'emoji😀']) throws400(() => branchName(bad));
  });
});

describe('software task data', () => {
  it('fills in defaults for a new task', () => {
    assert.deepEqual(buildSoftwareTaskData({ title: '  Pose estimate ' }), {
      title: 'Pose estimate', subsystem_id: null, work_type: 'Feature', stage_id: null, assigned_to: null,
      status_note: null, branch: null, description: null,
    });
  });
  it('needs a title', () => throws400(() => buildSoftwareTaskData({ title: ' ' }), 'Task title is required'));
  it('limits the title and the status note', () => {
    throws400(() => buildSoftwareTaskData({ title: 'x'.repeat(121) }));
    throws400(() => buildSoftwareTaskData({ title: 'ok', status_note: 'x'.repeat(81) }));
  });
  it('matches a work type in any case, and refuses an unknown one', () => {
    assert.equal(buildSoftwareTaskData({ title: 't', work_type: 'pid TUNING' }).work_type, 'PID tuning');
    throws400(() => buildSoftwareTaskData({ title: 't', work_type: 'Dance' }));
    assert.ok(WORK_TYPES.includes('Bug'));
  });
  it('refuses ids that are not whole numbers', () => {
    throws400(() => buildSoftwareTaskData({ title: 't', stage_id: 'abc' }), 'Stage is not valid');
    throws400(() => buildSoftwareTaskData({ title: 't', assigned_to: -1 }), 'Assignee is not valid');
  });
  it('a patch holds only the keys sent, and null stage means Backlog', () => {
    assert.deepEqual(buildSoftwareTaskPatch({ stage_id: null }), { stage_id: null });
    assert.deepEqual(buildSoftwareTaskPatch({ branch: '', status_note: 'Needs robot time' }), { branch: null, status_note: 'Needs robot time' });
  });
});

describe('pairing projects', () => {
  const sw = { id: 1, type: 'software' };
  const em = { id: 2, type: 'em' };
  it('pairs a software project with an EM project', () => assert.equal(pairingBlocked(sw, em), null));
  it('refuses a missing project', () => assert.equal(pairingBlocked(sw, null), 'That project does not exist.'));
  it('refuses pairing with itself', () => assert.equal(pairingBlocked(sw, sw), 'A project cannot be paired with itself.'));
  it('refuses pairing from an EM project', () => assert.equal(pairingBlocked(em, sw), 'Only a software project can be paired with an EM project.'));
  it('refuses pairing two software projects', () => assert.equal(pairingBlocked(sw, { id: 3, type: 'software' }), 'Pair a software project with an EM project.'));
});

describe('changing a project with software tasks', () => {
  it('counts software tasks as things the project still holds', () => {
    const projects = [{ id: 1, archived: 1 }, { id: 2, archived: 0 }];
    assert.equal(projectChangeBlocked(projects, projects[0], 'delete', { orders: 1, parts: 0, tasks: 2 }),
      'This project still has 1 order and 2 software tasks. Archive it instead, or delete those first.');
    assert.equal(projectChangeBlocked(projects, projects[0], 'delete', { tasks: 0 }), null);
  });
});

describe('default subsystems', () => {
  it('gives a software project the usual code subsystems with colors', () => {
    assert.deepEqual(DEFAULT_SUBSYSTEMS.map(([n]) => n), ['Drivetrain', 'Intake', 'Shooter', 'Vision', 'Autonomous', 'Dashboard', 'Controls']);
    for (const [, color] of DEFAULT_SUBSYSTEMS) assert.match(color, /^#[0-9a-f]{6}$/);
  });
});
