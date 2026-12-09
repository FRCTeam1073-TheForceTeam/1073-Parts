// GitHub logic with no database import: linking software tasks to branches and pull requests, and a read-only
// API client that takes its token and fetch as parameters. github.js wires the client to the saved token.

export const API = 'https://api.github.com';
const UA = 'FRC1073-PartsTracker';

// The task number a branch name starts with: "14-vision-pose" -> 14, "feature/14-vision" -> 14, "#14_x" -> 14.
// Null when it doesn't start with one ("main", "vision-14").
export function branchTaskNumber(name) {
  const m = String(name || '').match(/(?:^|\/)#?(\d+)(?:[-_.]|$)/);
  return m ? Number(m[1]) : null;
}

// One word for a pull request: draft, open, merged or closed.
export function prState(pr) {
  if (pr.merged_at) return 'merged';
  if (pr.state === 'closed') return 'closed';
  return pr.draft ? 'draft' : 'open';
}

// Checks on a commit: commit statuses (the "status" API) plus check runs (GitHub Actions). 'failing' if any
// failed, else 'pending' if any is still running, else 'passing'; null when the commit has no checks at all.
export function checksSummary(status, checkRuns) {
  const results = [];
  for (const st of status?.statuses || []) results.push(st.state === 'success' ? 'pass' : st.state === 'pending' ? 'wait' : 'fail');
  for (const run of checkRuns?.check_runs || []) {
    if (run.status !== 'completed') results.push('wait');
    else results.push(['success', 'neutral', 'skipped'].includes(run.conclusion) ? 'pass' : 'fail');
  }
  if (!results.length) return null;
  if (results.includes('fail')) return 'failing';
  if (results.includes('wait')) return 'pending';
  return 'passing';
}

// Where code review stands: each reviewer's latest review counts. Comments alone don't change it.
export function reviewSummary(pr, reviews = []) {
  const latest = new Map();
  for (const r of reviews) {
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(r.state)) continue;
    latest.set(r.user?.login ?? r.id, r.state);
  }
  const states = [...latest.values()];
  if (states.includes('CHANGES_REQUESTED')) return 'changes requested';
  if (states.includes('APPROVED')) return 'approved';
  if ((pr.requested_reviewers || []).length || (pr.requested_teams || []).length) return 'review requested';
  return 'needs reviewer';
}

// The pull request to show for a branch: an open (or draft) one first, then the most recently merged, then closed.
function bestPull(pulls) {
  const rank = { open: 0, draft: 0, merged: 1, closed: 2 };
  return pulls.slice().sort((a, b) => rank[prState(a)] - rank[prState(b)] || String(b.updated_at).localeCompare(String(a.updated_at)))[0] || null;
}

// For each task, its branch and pull request. A task's own branch name (typed by hand) wins; otherwise any branch
// or pull request whose branch name starts with the task number. Merged branches are often deleted, so pull
// requests count even when their branch is gone. Returns { [taskId]: { branch, branchUrl, branchExists, pr } }.
export function linkTasks(tasks, { repo, branches = [], pulls = [] }) {
  const pullsByRef = new Map();
  for (const pr of pulls) pullsByRef.set(pr.head.ref, [...(pullsByRef.get(pr.head.ref) || []), pr]);
  const branchSet = new Set(branches);
  const names = [...new Set([...branches, ...pullsByRef.keys()])];
  const out = {};
  for (const task of tasks) {
    let candidates = task.branch ? [task.branch] : names.filter((n) => branchTaskNumber(n) === task.number);
    if (!candidates.length) { out[task.id] = { branch: null, branchUrl: null, branchExists: false, pr: null }; continue; }
    // Several branches for one task: prefer the one with a pull request, by the same order as bestPull.
    const withPr = candidates.map((name) => ({ name, pr: bestPull(pullsByRef.get(name) || []) }));
    const chosen = withPr.find((c) => c.pr && ['open', 'draft'].includes(prState(c.pr)))
      || withPr.filter((c) => c.pr).sort((a, b) => String(b.pr.updated_at).localeCompare(String(a.pr.updated_at)))[0]
      || withPr.find((c) => branchSet.has(c.name))
      || withPr[0];
    const pr = chosen.pr;
    out[task.id] = {
      branch: chosen.name,
      branchUrl: `https://github.com/${repo}/tree/${chosen.name.split('/').map(encodeURIComponent).join('/')}`,
      branchExists: branchSet.has(chosen.name),
      pr: pr ? {
        number: pr.number,
        url: pr.html_url,
        title: pr.title,
        state: prState(pr),
        base: pr.base?.ref || null,
        checks: pr.checks ?? null,
        review: pr.review ?? null,
      } : null,
    };
  }
  return out;
}

function httpError(message, status) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// A read-only GitHub client. getToken() returns the saved token or ''. Results for a repository are kept for
// cacheMs so a busy board doesn't use up GitHub's hourly allowance (5,000 calls with a token, 60 without).
export function createGithubClient({ getToken, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), cacheMs = 90 * 1000 }) {
  const cache = new Map();

  async function get(pathname) {
    const token = getToken();
    const res = await fetchImpl(`${API}${pathname}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': UA,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
    if (res.ok) return res.json();
    if (res.status === 401) throw httpError('GitHub did not accept the saved token. An admin can paste a new one in Settings, GitHub.', 400);
    if (res.status === 404) throw httpError(token ? "GitHub can't find that repository, or the token can't see it." : "GitHub can't find that repository. If it is private, an admin needs to add a token in Settings, GitHub.", 400);
    if (res.status === 403 || res.status === 429) throw httpError(token ? 'GitHub is limiting requests right now. Try again in a few minutes.' : 'GitHub allows only 60 lookups an hour without a token. An admin can add one in Settings, GitHub.', 400);
    throw httpError(`GitHub responded ${res.status}`, 502);
  }

  async function pages(pathname, max) {
    const all = [];
    for (let page = 1; page <= max; page++) {
      const rows = await get(`${pathname}${pathname.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      all.push(...rows);
      if (rows.length < 100) break;
    }
    return all;
  }

  // Branch names and recent pull requests (with checks and review state for the open ones).
  async function repoActivity(repo) {
    const hit = cache.get(repo);
    if (hit && now() - hit.at < cacheMs) return hit.data;
    const [o, r] = repo.split('/').map(encodeURIComponent);
    const base = `/repos/${o}/${r}`;
    const [branches, pulls] = await Promise.all([
      pages(`${base}/branches`, 3).then((rows) => rows.map((b) => b.name)),
      pages(`${base}/pulls?state=all&sort=updated&direction=desc`, 1),
    ]);
    const open = pulls.filter((pr) => pr.state === 'open').slice(0, 20);
    await Promise.all(open.map(async (pr) => {
      const [status, runs, reviews] = await Promise.all([
        get(`${base}/commits/${pr.head.sha}/status`).catch(() => null),
        get(`${base}/commits/${pr.head.sha}/check-runs?per_page=100`).catch(() => null),
        get(`${base}/pulls/${pr.number}/reviews?per_page=100`).catch(() => []),
      ]);
      pr.checks = checksSummary(status, runs);
      pr.review = reviewSummary(pr, reviews);
    }));
    const data = {
      repo,
      branches,
      pulls: pulls.map((pr) => ({
        number: pr.number, html_url: pr.html_url, title: pr.title, state: pr.state, draft: !!pr.draft, merged_at: pr.merged_at,
        updated_at: pr.updated_at, head: { ref: pr.head?.ref, sha: pr.head?.sha }, base: { ref: pr.base?.ref },
        requested_reviewers: pr.requested_reviewers || [], checks: pr.checks ?? null, review: pr.review ?? null,
      })),
    };
    cache.set(repo, { at: now(), data });
    return data;
  }

  // Check a token: who it belongs to.
  async function testConnection() {
    if (!getToken()) throw httpError('No GitHub token saved.', 400);
    const me = await get('/user');
    return { login: me.login };
  }

  return { repoActivity, testConnection, isConfigured: () => !!getToken(), clearCache: () => cache.clear() };
}
