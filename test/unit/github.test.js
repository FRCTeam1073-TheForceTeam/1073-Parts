// GitHub linking: which branch and pull request belong to each software task, and the read-only API client.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { branchTaskNumber, prState, checksSummary, reviewSummary, linkTasks, createGithubClient, API } from '../../server/github-core.js';

const pr = (over = {}) => ({
  number: 1, html_url: 'https://github.com/acme/robot/pull/1', title: 'PR', state: 'open', draft: false, merged_at: null,
  updated_at: '2026-12-01T00:00:00Z', head: { ref: 'x' }, base: { ref: 'main' }, ...over,
});

describe('branchTaskNumber', () => {
  it('reads the number a branch starts with', () => {
    assert.equal(branchTaskNumber('14-vision-pose'), 14);
    assert.equal(branchTaskNumber('14_vision'), 14);
    assert.equal(branchTaskNumber('feature/14-vision'), 14);
    assert.equal(branchTaskNumber('#14-vision'), 14);
    assert.equal(branchTaskNumber('14'), 14);
  });
  it('ignores branches that do not start with a number', () => {
    assert.equal(branchTaskNumber('main'), null);
    assert.equal(branchTaskNumber('vision-14'), null);
    assert.equal(branchTaskNumber('2027robot'), null);
  });
});

describe('prState', () => {
  it('names open, draft, merged and closed', () => {
    assert.equal(prState(pr()), 'open');
    assert.equal(prState(pr({ draft: true })), 'draft');
    assert.equal(prState(pr({ state: 'closed', merged_at: '2026-12-02' })), 'merged');
    assert.equal(prState(pr({ state: 'closed' })), 'closed');
  });
});

describe('checksSummary', () => {
  it('is null when a commit has no checks', () => assert.equal(checksSummary({ statuses: [] }, { check_runs: [] }), null));
  it('passes when everything succeeded or was skipped', () => {
    assert.equal(checksSummary({ statuses: [{ state: 'success' }] }, { check_runs: [{ status: 'completed', conclusion: 'skipped' }] }), 'passing');
  });
  it('is pending while something still runs', () => {
    assert.equal(checksSummary(null, { check_runs: [{ status: 'completed', conclusion: 'success' }, { status: 'in_progress' }] }), 'pending');
  });
  it('fails when any check failed, even if others are running', () => {
    assert.equal(checksSummary({ statuses: [{ state: 'failure' }] }, { check_runs: [{ status: 'queued' }] }), 'failing');
  });
});

describe('reviewSummary', () => {
  it('needs a reviewer when nobody is asked and nobody reviewed', () => assert.equal(reviewSummary(pr(), []), 'needs reviewer'));
  it('notes a requested review', () => assert.equal(reviewSummary(pr({ requested_reviewers: [{ login: 'a' }] }), []), 'review requested'));
  it('uses each reviewer\'s latest review', () => {
    const reviews = [{ user: { login: 'a' }, state: 'CHANGES_REQUESTED' }, { user: { login: 'a' }, state: 'APPROVED' }];
    assert.equal(reviewSummary(pr(), reviews), 'approved');
  });
  it('shows requested changes over another approval, and ignores plain comments', () => {
    const reviews = [{ user: { login: 'a' }, state: 'APPROVED' }, { user: { login: 'b' }, state: 'CHANGES_REQUESTED' }, { user: { login: 'b' }, state: 'COMMENTED' }];
    assert.equal(reviewSummary(pr(), reviews), 'changes requested');
  });
});

describe('linkTasks', () => {
  const repo = 'acme/robot';
  it('links a branch by the task number', () => {
    const out = linkTasks([{ id: 7, number: 14 }], { repo, branches: ['main', '14-vision-pose'], pulls: [] });
    assert.deepEqual(out[7], { branch: '14-vision-pose', branchUrl: 'https://github.com/acme/robot/tree/14-vision-pose', branchExists: true, pr: null });
  });
  it('does not confuse task 1 with branch 14', () => {
    assert.equal(linkTasks([{ id: 1, number: 1 }], { repo, branches: ['14-x'] })[1].branch, null);
  });
  it('uses a branch typed on the task over one found by number', () => {
    const out = linkTasks([{ id: 7, number: 14, branch: 'vision/pose' }], { repo, branches: ['14-other', 'vision/pose'] });
    assert.equal(out[7].branch, 'vision/pose');
    assert.equal(out[7].branchUrl, 'https://github.com/acme/robot/tree/vision/pose');
  });
  it('finds the pull request of a merged branch that was deleted', () => {
    const merged = pr({ number: 12, state: 'closed', merged_at: '2026-12-02', head: { ref: '14-vision' }, checks: null, review: 'approved' });
    const out = linkTasks([{ id: 7, number: 14 }], { repo, branches: ['main'], pulls: [merged] });
    assert.equal(out[7].branch, '14-vision');
    assert.equal(out[7].branchExists, false);
    assert.deepEqual(out[7].pr, { number: 12, url: merged.html_url, title: 'PR', state: 'merged', base: 'main', checks: null, review: 'approved' });
  });
  it('prefers the branch with an open pull request when a task has several', () => {
    const open = pr({ number: 20, head: { ref: '14-try-two' }, checks: 'passing', review: 'needs reviewer' });
    const old = pr({ number: 9, state: 'closed', head: { ref: '14-try-one' }, updated_at: '2026-12-05' });
    const out = linkTasks([{ id: 7, number: 14 }], { repo, branches: ['14-try-one', '14-try-two'], pulls: [old, open] });
    assert.equal(out[7].pr.number, 20);
    assert.equal(out[7].pr.checks, 'passing');
  });
  it('gives every task an entry, empty when nothing matches', () => {
    assert.deepEqual(linkTasks([{ id: 3, number: 3 }], { repo }), { 3: { branch: null, branchUrl: null, branchExists: false, pr: null } });
  });
});

// A fake fetch that answers by path and records what was asked.
function fakeFetch(routes) {
  const seen = [];
  const fn = async (url, init) => {
    const path = url.replace(API, '');
    seen.push({ path, auth: init.headers.Authorization });
    const key = Object.keys(routes).find((k) => path.startsWith(k));
    const answer = key ? routes[key] : { status: 404 };
    const status = answer.status ?? 200;
    return { ok: status < 300, status, json: async () => answer.body };
  };
  fn.seen = seen;
  return fn;
}

describe('createGithubClient', () => {
  const routes = {
    '/repos/acme/robot/branches': { body: [{ name: 'main' }, { name: '14-vision' }] },
    '/repos/acme/robot/pulls?': { body: [{ ...pr({ number: 3, head: { ref: '14-vision', sha: 'abc' } }) }] },
    '/repos/acme/robot/commits/abc/status': { body: { statuses: [{ state: 'success' }] } },
    '/repos/acme/robot/commits/abc/check-runs': { body: { check_runs: [] } },
    '/repos/acme/robot/pulls/3/reviews': { body: [] },
    '/user': { body: { login: 'robot-bot' } },
  };

  it('reads branches and pull requests, with checks and review for open ones', async () => {
    const fetchImpl = fakeFetch(routes);
    const gh = createGithubClient({ getToken: () => 'tkn', fetchImpl });
    const data = await gh.repoActivity('acme/robot');
    assert.deepEqual(data.branches, ['main', '14-vision']);
    assert.equal(data.pulls[0].checks, 'passing');
    assert.equal(data.pulls[0].review, 'needs reviewer');
    assert.ok(fetchImpl.seen.every((s) => s.auth === 'Bearer tkn'));
  });

  it('sends no Authorization header without a token', async () => {
    const fetchImpl = fakeFetch(routes);
    await createGithubClient({ getToken: () => '', fetchImpl }).repoActivity('acme/robot');
    assert.ok(fetchImpl.seen.every((s) => s.auth === undefined));
  });

  it('keeps a repository\'s results for the cache time, then asks again', async () => {
    let t = 0;
    const fetchImpl = fakeFetch(routes);
    const gh = createGithubClient({ getToken: () => 'tkn', fetchImpl, now: () => t, cacheMs: 1000 });
    await gh.repoActivity('acme/robot');
    const calls = fetchImpl.seen.length;
    t = 999;
    await gh.repoActivity('acme/robot');
    assert.equal(fetchImpl.seen.length, calls);
    t = 1000;
    await gh.repoActivity('acme/robot');
    assert.equal(fetchImpl.seen.length, calls * 2);
  });

  it('explains a refused token, a missing repository and the hourly limit', async () => {
    const fail = (status, token = 'tkn') => createGithubClient({ getToken: () => token, fetchImpl: fakeFetch({ '/repos': { status } }) }).repoActivity('acme/robot');
    await assert.rejects(fail(401), /did not accept the saved token/);
    await assert.rejects(fail(404), /can't find that repository, or the token can't see it/);
    await assert.rejects(fail(404, ''), /If it is private, an admin needs to add a token/);
    await assert.rejects(fail(403, ''), /only 60 lookups an hour/);
    await assert.rejects(fail(500), /GitHub responded 500/);
  });

  it('tests a token by asking who it belongs to', async () => {
    assert.deepEqual(await createGithubClient({ getToken: () => 'tkn', fetchImpl: fakeFetch(routes) }).testConnection(), { login: 'robot-bot' });
    await assert.rejects(createGithubClient({ getToken: () => '', fetchImpl: fakeFetch(routes) }).testConnection(), /No GitHub token saved/);
  });
});
