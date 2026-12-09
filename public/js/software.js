// Software board: tasks in a software project, by stage (To-do, In progress, Code review...), with a Backlog,
// and each task's GitHub branch and pull request. Also the software side of the My tasks tab.
import {
  h, api, attempt, toast, prefs, state, render, refresh, seg, stat, rerenderKeepingFocus, isMentor, personName,
  mechById, openModal, closeModal, field, plural, currentProject, pairedProject, setProject,
} from './core.js';
import { makeColumn, makeCard } from './board.js';

// ---------------------------------------------------------------------------
// Pure helpers (unit tested)

// Lowercase words joined by dashes, for a branch name: "Show battery voltage!" -> "show-battery-voltage".
export function slug(text, max = 40) {
  const s = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.length > max ? s.slice(0, max).replace(/-[^-]*$/, '') || s.slice(0, max) : s;
}

// The branch name to use for a task, so GitHub links it by number: "17-show-battery-voltage".
export const suggestedBranch = (task) => [task.number, slug(task.title)].filter(Boolean).join('-');

export const isDone = (task, stages) => task.stage_id != null && task.stage_id === stages.at(-1)?.id;

// Where a task is on the board: { step, total, name }; the Backlog is step 0.
export function stageStep(task, stages) {
  const idx = stages.findIndex((s) => s.id === task.stage_id);
  return idx < 0 ? { step: 0, total: stages.length, name: 'Backlog' } : { step: idx + 1, total: stages.length, name: stages[idx].name };
}

// The four numbers over the board. Review and robot counts follow the stages named for them, so renaming
// "Code review" to "Review" still counts.
export function softwareStats(tasks, stages, requests = []) {
  const inStage = (re) => {
    const ids = stages.filter((s) => re.test(s.name)).map((s) => s.id);
    return tasks.filter((t) => ids.includes(t.stage_id)).length;
  };
  return {
    open: tasks.filter((t) => !isDone(t, stages)).length,
    review: inStage(/review/i),
    robot: inStage(/robot|test/i),
    bugs: openBugCount(tasks, stages, requests),
  };
}

// The tasks the toolbar's search and menus leave showing.
export function filterSoftwareTasks(tasks, { query = '', subsystem = '', person = '', type = '' } = {}, userId, links = {}) {
  const q = query.trim().toLowerCase().replace(/^#/, '');
  return tasks.filter((t) => {
    if (subsystem && String(t.subsystem_id ?? 'none') !== subsystem) return false;
    if (person === 'me' && t.assigned_to !== userId) return false;
    if (person === 'nobody' && t.assigned_to) return false;
    if (person && !['me', 'nobody'].includes(person) && String(t.assigned_to) !== person) return false;
    if (type && t.work_type !== type) return false;
    if (q && !(String(t.number) === q || [t.title, t.status_note, t.description, t.branch, links[t.id]?.branch]
      .some((f) => (f || '').toLowerCase().includes(q)))) return false;
    return true;
  });
}

// Open bug reports, plus open Bug tasks that weren't made from a report (so one bug isn't counted twice).
const CLOSED_BUG = ['Fixed', "Won't fix"];
export function openBugCount(tasks, stages, requests = []) {
  const bugs = requests.filter((r) => r.kind === 'bug');
  const fromReports = new Set(bugs.map((r) => r.task_id).filter(Boolean));
  return bugs.filter((r) => !CLOSED_BUG.includes(r.status)).length
    + tasks.filter((t) => t.work_type === 'Bug' && !isDone(t, stages) && !fromReports.has(t.id)).length;
}

// Links to GitHub pages for a branch: the branch, and the page that opens a pull request from it.
const branchPath = (name) => String(name).split('/').map(encodeURIComponent).join('/');
export const compareUrl = (repo, branch) => `https://github.com/${repo}/compare/${branchPath(branch)}?expand=1`;

export const SOFTWARE_SORTS = [['board', 'Board order'], ['number', 'Task number'], ['updated', 'Recently changed']];

export function sortSoftwareTasks(tasks, mode) {
  const byBoard = (a, b) => a.sort - b.sort || a.id - b.id;
  const cmp = {
    number: (a, b) => a.number - b.number,
    updated: (a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')) || byBoard(a, b),
  }[mode] || byBoard;
  return tasks.slice().sort(cmp);
}

const CHECKS_TEXT = { passing: 'Checks passing', failing: 'Checks failing', pending: 'Checks running' };

// What the card says about a task's pull request: { label, state, detail } or null when there is none.
export function prSummary(link) {
  const pr = link?.pr;
  if (!pr) return null;
  const label = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' }[pr.state] || pr.state;
  let detail = '';
  if (pr.state === 'merged') detail = `Merged into ${pr.base || 'main'}`;
  else if (pr.state === 'closed') detail = 'Closed without merging';
  else detail = [CHECKS_TEXT[pr.checks], pr.state === 'draft' ? null : pr.review].filter(Boolean).join(' · ');
  return { label, state: pr.state, detail };
}

// The software tasks assigned to someone that aren't done, in board order: the first stage's first.
export function mySoftwareTasks(tasks, stages, userId) {
  const order = (t) => (t.stage_id == null ? -1 : stages.findIndex((s) => s.id === t.stage_id));
  const mine = tasks.filter((t) => t.assigned_to === userId);
  return {
    open: mine.filter((t) => !isDone(t, stages)).sort((a, b) => order(b) - order(a) || a.number - b.number),
    done: mine.filter((t) => isDone(t, stages)),
  };
}

// ---------------------------------------------------------------------------
// GitHub status for the open project, fetched when the board shows and kept for a minute.

const GITHUB_FRESH_MS = 60 * 1000;
let githubFor = null; // project id the current status belongs to

export function loadGithub(force = false) {
  const project = currentProject();
  const gh = state.github;
  if (!project?.github_repo) { state.github = { repo: null, links: {}, error: null, at: 0 }; return; }
  if (gh?.loading) return;
  if (!force && githubFor === project.id && gh?.at && Date.now() - gh.at < GITHUB_FRESH_MS) return;
  state.github = { ...(githubFor === project.id ? gh : { links: {} }), loading: true };
  githubFor = project.id;
  api('GET', '/api/github/status')
    .then((res) => { state.github = { ...res, at: Date.now(), loading: false }; })
    .catch((err) => { state.github = { repo: project.github_repo, links: {}, error: err.message, at: Date.now(), loading: false }; })
    .finally(() => { if (state.project === project.id) render(); });
}

const links = () => state.github?.links || {};

// ---------------------------------------------------------------------------
// Small pieces

const SVG = 'http://www.w3.org/2000/svg';
function icon(kind) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'gh-icon');
  svg.setAttribute('aria-hidden', 'true');
  const shapes = kind === 'branch'
    ? [['circle', { cx: 4.5, cy: 3.5, r: 1.6 }], ['circle', { cx: 4.5, cy: 12.5, r: 1.6 }], ['circle', { cx: 11.5, cy: 4.5, r: 1.6 }],
      ['path', { d: 'M4.5 5.1v5.8M11.5 6.1c0 3-7 2.4-7 4.8' }]]
    : [['circle', { cx: 4.5, cy: 3.5, r: 1.6 }], ['circle', { cx: 4.5, cy: 12.5, r: 1.6 }], ['circle', { cx: 11.5, cy: 12.5, r: 1.6 }],
      ['path', { d: 'M4.5 5.1v5.8M11.5 10.9V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6' }]];
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}

const typeClass = (type) => `wt wt-${slug(type)}`;
const stop = (e) => e.stopPropagation();

async function copyText(text) {
  await attempt(async () => { await navigator.clipboard.writeText(text); toast(`Copied ${text}`); });
}

// The card's GitHub lines: the branch (a link), then its pull request with state and checks, or a link to open one.
function githubLines(task, { compact = false } = {}) {
  const repo = state.github?.repo;
  if (!repo) return null;
  const link = links()[task.id];
  const loading = state.github?.loading && !link;
  const branch = link?.branch;
  const pr = prSummary(link);
  const ext = (href, cls, title, ...kids) => h('a', { class: cls, href, target: '_blank', rel: 'noopener', onclick: stop, title }, ...kids);

  let branchRow;
  if (branch) {
    branchRow = [
      ext(link.branchUrl, 'kbranch', link.branchExists ? `Open ${branch} on GitHub` : 'This branch was deleted on GitHub', branch),
      link.branchExists ? null : h('span', { class: 'kgit-none' }, 'deleted'),
    ];
  } else if (loading) {
    branchRow = [h('span', { class: 'kgit-none' }, 'Checking GitHub…')];
  } else {
    const name = suggestedBranch(task);
    branchRow = [h('span', { class: 'kgit-none' }, 'No branch yet'),
      compact ? null : h('button', { type: 'button', class: 'linkish kgit-copy', title: `Copy the branch name ${name}`, onclick: (e) => { stop(e); copyText(name); } }, 'Copy name')];
  }

  let prRow = null;
  if (pr) {
    prRow = [ext(link.pr.url, 'kpr', link.pr.title, `PR #${link.pr.number}`), h('span', { class: `pr-pill pr-${pr.state}` }, pr.label)];
  } else if (branch && link.branchExists) {
    prRow = [ext(compareUrl(repo, branch), 'kpr-open', 'Open a pull request for this branch on GitHub', 'Open pull request ↗')];
  } else if (branch) {
    prRow = [h('span', { class: 'kgit-none' }, 'No pull request')];
  }

  const checks = link?.pr?.checks && ['open', 'draft'].includes(pr?.state);
  return h('div', { class: 'kgit' + (compact ? ' compact' : '') },
    h('div', { class: 'kgit-row' }, icon('branch'), ...branchRow),
    prRow ? h('div', { class: 'kgit-row' }, icon('pr'), ...prRow) : null,
    pr?.detail && !compact ? (checks
      ? ext(`${link.pr.url}/checks`, `kgit-detail checks-${link.pr.checks}`, 'See the checks on GitHub', pr.detail)
      : h('div', { class: 'kgit-detail' }, pr.detail)) : null);
}

function tags(task) {
  const sub = mechById(task.subsystem_id);
  return h('div', { class: 'ktags' },
    sub ? h('span', { class: 'ktag' }, sub.name) : null,
    h('span', { class: `ktag ${typeClass(task.work_type)}` }, task.work_type));
}

// ---------------------------------------------------------------------------
// Board

function setUi(key, value, persist = false) {
  state.ui[key] = value;
  if (persist) prefs.set(key, value);
  render();
}

const ui = () => {
  const u = state.ui;
  u.swQuery ??= '';
  u.swSubsystem ??= '';
  u.swPerson ??= '';
  u.swType ??= '';
  u.swView ??= prefs.get('swView', 'board');
  u.swSort ??= prefs.get('swSort', 'board');
  u.swBacklogOpen ??= prefs.get('swBacklogOpen', false);
  return u;
};

async function moveTask(id, stageId, beforeId) {
  const task = state.softwareTasks.find((t) => t.id === id);
  if (!task) return;
  const updated = await attempt(() => api('POST', `/api/software-tasks/${id}/move`, { stage_id: stageId, before_id: beforeId }));
  if (!updated) return refresh();
  Object.assign(task, updated);
  render();
}

function taskCard(task, stages) {
  const step = stageStep(task, stages);
  const color = stages[step.step - 1]?.color;
  const who = personName(task.assigned_to);
  const pct = step.total ? Math.round((step.step / step.total) * 100) : 0;
  return makeCard(task.id, 'software', true, () => openSoftwareTaskModal(task), [
    tags(task),
    h('div', { class: 'kcard-title' }, h('span', { class: 'knum' }, `#${task.number} `), task.title),
    step.step ? h('div', { class: 'kprogress', title: `Stage ${step.step} of ${step.total}: ${step.name}` },
      h('span', { class: 'klabel' }, 'Stage'),
      h('div', { class: 'kbar stage' }, h('div', { style: { width: pct + '%', background: color } })),
      h('span', { class: 'kcount-n' }, `${step.step}/${step.total}`)) : null,
    task.status_note ? h('div', { class: 'knote' }, task.status_note) : null,
    h('div', { class: 'kwho' + (who ? '' : ' none') }, who || 'Unassigned'),
    githubLines(task),
  ]);
}

function backlogColumn(tasks) {
  const u = ui();
  if (!u.swBacklogOpen) {
    const strip = h('button', { type: 'button', class: 'kbacklog-strip', title: 'Show the Backlog', 'aria-label': `Show the Backlog (${tasks.length})`,
      onclick: () => setUi('swBacklogOpen', true, true) },
    h('span', { class: 'kbacklog-chev', 'aria-hidden': 'true' }, '›'), h('span', { class: 'kbacklog-name' }, 'Backlog'), h('span', { class: 'kcount' }, tasks.length));
    // Cards can still be dropped on the folded Backlog.
    strip.addEventListener('dragover', (e) => { e.preventDefault(); strip.classList.add('over'); });
    strip.addEventListener('dragleave', () => strip.classList.remove('over'));
    strip.addEventListener('drop', (e) => {
      e.preventDefault();
      strip.classList.remove('over');
      const id = Number(e.dataTransfer.getData('text/plain'));
      if (id) moveTask(id, null, null);
    });
    return strip;
  }
  const col = makeColumn({
    id: 'backlog', name: 'Backlog', color: 'var(--faint)', cards: tasks.map((t) => taskCard(t, state.softwareStages)),
    onDrop: (id, before) => moveTask(id, null, ui().swSort === 'board' ? before : null),
    footer: h('button', { class: 'kadd', onclick: () => openSoftwareTaskModal(null, { stage_id: null }) }, '+ Add to backlog'),
  });
  col.classList.add('kbacklog');
  const head = col.querySelector('.kcol-head');
  head.prepend(h('button', { type: 'button', class: 'kbacklog-fold', title: 'Fold the Backlog away', 'aria-label': 'Fold the Backlog away',
    onclick: () => setUi('swBacklogOpen', false, true) }, '‹'));
  head.querySelector('.dot')?.remove();
  return col;
}

function board(tasks) {
  const stages = state.softwareStages;
  const sorted = (list) => sortSoftwareTasks(list, ui().swSort);
  return h('div', { class: 'kboard software' },
    backlogColumn(sorted(tasks.filter((t) => t.stage_id == null))),
    stages.map((s, i) => makeColumn({
      id: s.id, name: s.name, color: s.color,
      cards: sorted(tasks.filter((t) => t.stage_id === s.id)).map((t) => taskCard(t, stages)),
      onDrop: (id, before) => moveTask(id, s.id, ui().swSort === 'board' ? before : null),
      footer: i === 0 ? h('button', { class: 'kadd', onclick: () => openSoftwareTaskModal(null, { stage_id: s.id }) }, '+ Add') : null,
    })));
}

function list(tasks) {
  const stages = state.softwareStages;
  const groups = [{ id: null, name: 'Backlog', color: 'var(--faint)' }, ...stages];
  return groups.map((g) => {
    const rows = sortSoftwareTasks(tasks.filter((t) => (t.stage_id ?? null) === g.id), ui().swSort);
    if (!rows.length) return null;
    return h('section', { class: 'group' },
      h('div', { class: 'group-head' }, h('h3', {}, h('span', { class: 'dot', style: { background: g.color } }), g.name), h('span', { class: 'meta' }, plural(rows.length, 'task'))),
      h('table', { class: 'plain board-list' },
        h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '#'), h('th', {}, 'Task'), h('th', {}, 'Subsystem'), h('th', {}, 'Type'),
          h('th', {}, 'Assigned'), h('th', {}, 'Branch / pull request'), h('th', {}, 'Stage'))),
        h('tbody', {}, rows.map((t) => h('tr', {},
          h('td', { class: 'num' }, t.number),
          h('td', {}, h('button', { class: 'linkish part-name', onclick: () => openSoftwareTaskModal(t) }, t.title), t.status_note ? h('div', { class: 'part-sub' }, t.status_note) : null),
          h('td', {}, mechById(t.subsystem_id)?.name || '—'),
          h('td', {}, h('span', { class: `ktag ${typeClass(t.work_type)}` }, t.work_type)),
          h('td', {}, personName(t.assigned_to) || '—'),
          h('td', {}, githubLines(t, { compact: true }) || '—'),
          h('td', {}, h('select', { 'aria-label': 'Stage', onchange: (e) => moveTask(t.id, e.target.value ? Number(e.target.value) : null, null) },
            h('option', { value: '', selected: t.stage_id == null }, 'Backlog'),
            stages.map((s) => h('option', { value: s.id, selected: s.id === t.stage_id }, s.name)))))))));
  });
}

// Software / Mechanical: jump to the paired project's board.
export function pairSwitch(project) {
  const other = pairedProject(project, state.projects);
  if (!other) return null;
  const software = project.type === 'software';
  return seg([['software', 'Software'], ['mechanical', 'Mechanical']], software ? 'software' : 'mechanical', (v) => {
    if ((v === 'software') !== software) attempt(() => setProject(other.id));
  });
}

function githubBar() {
  const gh = state.github;
  const project = currentProject();
  if (!project?.github_repo) {
    return h('p', { class: 'note gh-bar' }, isMentor()
      ? h('span', {}, 'Link this project to its GitHub repository to see each task\'s branch and pull request. ',
        h('button', { type: 'button', class: 'linkish', onclick: () => { prefs.set('settingsSection', 'software'); state.view = 'settings'; render(); } }, 'Set it up in Settings'))
      : 'Ask a mentor to link this project to its GitHub repository to see branches and pull requests here.');
  }
  const ago = gh?.at ? Math.max(0, Math.round((Date.now() - gh.at) / 60000)) : null;
  return h('p', { class: 'note gh-bar' + (gh?.error ? ' bad' : '') },
    h('a', { href: `https://github.com/${project.github_repo}`, target: '_blank', rel: 'noopener' }, project.github_repo), ' · ',
    gh?.loading ? 'checking GitHub…' : gh?.error ? gh.error : ago == null ? '' : ago < 1 ? 'updated just now' : `updated ${ago} min ago`,
    gh?.loading ? null : h('button', { type: 'button', class: 'linkish gh-refresh', onclick: () => loadGithub(true) }, 'Refresh'));
}

export function renderSoftwareBoard() {
  const u = ui();
  const project = currentProject();
  loadGithub();
  const stages = state.softwareStages;
  const all = state.softwareTasks;
  const tasks = filterSoftwareTasks(all, { query: u.swQuery, subsystem: u.swSubsystem, person: u.swPerson, type: u.swType }, state.user.id, links());
  const counts = softwareStats(all, stages, state.softwareRequests);

  const stats = h('div', { class: 'stats' },
    stat('Open tasks', counts.open),
    stat('Awaiting review', counts.review),
    stat('Needs robot', counts.robot),
    stat('Open bugs', counts.bugs, counts.bugs ? 'attn' : ''));
  stats.lastChild.classList.add('clickable');
  stats.lastChild.title = 'Open the Bugs tab';
  stats.lastChild.addEventListener('click', () => { state.view = 'bugs'; render(); });

  const toolbar = h('div', { class: 'toolbar' },
    pairSwitch(project),
    seg([['board', 'Board'], ['list', 'List']], u.swView, (v) => setUi('swView', v, true)),
    h('input', { type: 'search', placeholder: 'Filter… (or #14)', value: u.swQuery, oninput: (e) => { u.swQuery = e.target.value; rerenderKeepingFocus(e.target); } }),
    h('select', { 'aria-label': 'Subsystem', onchange: (e) => setUi('swSubsystem', e.target.value) },
      h('option', { value: '' }, 'All subsystems'),
      state.mechanisms.map((m) => h('option', { value: String(m.id), selected: u.swSubsystem === String(m.id) }, m.name)),
      h('option', { value: 'none', selected: u.swSubsystem === 'none' }, 'No subsystem')),
    h('select', { 'aria-label': 'Person', onchange: (e) => setUi('swPerson', e.target.value) },
      h('option', { value: '' }, 'Everyone'),
      h('option', { value: 'me', selected: u.swPerson === 'me' }, 'Assigned to me'),
      h('option', { value: 'nobody', selected: u.swPerson === 'nobody' }, 'Not assigned'),
      state.team.map((p) => h('option', { value: String(p.id), selected: u.swPerson === String(p.id) }, p.display_name))),
    h('select', { 'aria-label': 'Work type', onchange: (e) => setUi('swType', e.target.value) },
      h('option', { value: '' }, 'All work types'),
      state.workTypes.map((t) => h('option', { value: t, selected: u.swType === t }, t))),
    h('select', { 'aria-label': 'Sort tasks', onchange: (e) => setUi('swSort', e.target.value, true) },
      SOFTWARE_SORTS.map(([v, l]) => h('option', { value: v, selected: u.swSort === v }, `Sort: ${l}`))),
    h('div', { class: 'grow' }),
    h('button', { class: 'btn primary', onclick: () => openSoftwareTaskModal(null, { stage_id: stages[0]?.id ?? null }) }, '+ Software task'));

  // A new project still shows its columns (the list view has nothing to list), with a tip on how tasks link to GitHub.
  const tip = all.length ? null : h('p', { class: 'note sw-tip' },
    'No software tasks yet. Click "+ Software task" or "+ Add" to add the first one. Name its branch starting with the task number (for #1: 1-short-name) and it links to GitHub on its own.');
  return h('div', {}, stats, toolbar, githubBar(), tip, u.swView === 'list' && all.length ? list(tasks) : board(tasks));
}

// ---------------------------------------------------------------------------
// Add / edit a task

export function openSoftwareTaskModal(task, defaults = {}) {
  const src = task || { title: '', work_type: 'Feature', stage_id: state.softwareStages[0]?.id ?? null, ...defaults };
  const stages = state.softwareStages;
  const title = h('input', { type: 'text', value: src.title || '', required: true, maxlength: 120, placeholder: 'e.g. AprilTag pose estimate' });
  const subsystem = h('select', {},
    h('option', { value: '' }, 'No subsystem'),
    state.mechanisms.map((m) => h('option', { value: m.id, selected: m.id === src.subsystem_id }, m.name)));
  const type = h('select', {}, state.workTypes.map((t) => h('option', { value: t, selected: t === src.work_type }, t)));
  const stage = h('select', {},
    h('option', { value: '', selected: src.stage_id == null }, 'Backlog'),
    stages.map((s) => h('option', { value: s.id, selected: s.id === src.stage_id }, s.name)));
  const person = h('select', {},
    h('option', { value: '' }, 'Unassigned'),
    state.team.map((p) => h('option', { value: p.id, selected: p.id === src.assigned_to }, p.display_name)));
  const note = h('input', { type: 'text', value: src.status_note || '', maxlength: 80, placeholder: 'e.g. Needs robot time, Blocked by: sensor mount' });
  const branch = h('input', { type: 'text', value: src.branch || '', spellcheck: false, class: 'mono' });
  const description = h('textarea', { rows: 4, placeholder: 'What needs doing, how to test it, links…' }, src.description || '');

  // Which branch GitHub will link, and the name to give a new one.
  const link = task ? links()[task.id] : null;
  const pr = prSummary(link);
  const nameHint = h('div', { class: 'note' });
  const syncHint = () => {
    const num = task?.number;
    const suggestion = suggestedBranch({ number: num, title: title.value });
    branch.placeholder = num ? suggestion : 'Found by the task number once saved';
    nameHint.replaceChildren(num
      ? h('span', {}, 'Leave empty to link any branch starting with ', h('code', {}, `${num}-`), '. Name a new one ',
        h('code', {}, suggestion), ' ',
        h('button', { type: 'button', class: 'linkish', onclick: () => attempt(async () => { await navigator.clipboard.writeText(suggestion); toast('Branch name copied'); }) }, 'Copy'))
      : 'After saving, this task gets a number. A branch named starting with that number (like 17-short-name) links to it automatically.');
  };
  title.addEventListener('input', syncHint);
  syncHint();

  const gitInfo = task && state.github?.repo ? h('div', { class: 'full gh-modal' },
    h('div', { class: 'gh-modal-title' }, 'GitHub'),
    githubLines(task) || h('span', { class: 'note' }, 'No branch yet')) : null;

  const body = h('div', { class: 'form' },
    field('Title', title, 'full'),
    field('Subsystem', subsystem),
    field('Work type', type),
    field('Stage', stage),
    field('Assigned to', person),
    field('Status note', note, 'full'),
    field('Branch', branch, 'full'), h('div', { class: 'full' }, nameHint),
    gitInfo,
    field('Description', description, 'full'));

  const save = async () => {
    if (!title.value.trim()) return title.focus();
    const payload = {
      title: title.value,
      subsystem_id: subsystem.value ? Number(subsystem.value) : null,
      work_type: type.value,
      stage_id: stage.value ? Number(stage.value) : null,
      assigned_to: person.value ? Number(person.value) : null,
      status_note: note.value,
      branch: branch.value,
      description: description.value,
    };
    const saved = await attempt(() => (task ? api('PATCH', `/api/software-tasks/${task.id}`, payload) : api('POST', '/api/software-tasks', payload)),
      task ? 'Saved' : null);
    if (!saved) return;
    if (!task) toast(`Added #${saved.number}. Branch name: ${suggestedBranch(saved)}`);
    closeModal();
    await refresh();
    loadGithub(true);
  };
  const canDelete = task && (isMentor() || task.created_by === state.user.id);
  openModal(task ? `#${task.number} ${task.title}` : 'New software task', body, [
    canDelete ? h('button', { class: 'btn danger', onclick: async () => {
      if (!confirm(`Delete #${task.number} "${task.title}"? This can't be undone.`)) return;
      if (await attempt(() => api('DELETE', `/api/software-tasks/${task.id}`), 'Task deleted')) { closeModal(); refresh(); }
    } }, 'Delete') : null,
    h('div', { class: 'grow' }),
    pr ? h('a', { class: 'btn', href: link.pr.url, target: '_blank', rel: 'noopener' }, `Open PR #${link.pr.number}`) : null,
    h('button', { class: 'btn', onclick: closeModal }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: save }, task ? 'Save' : 'Add task'),
  ]);
  title.focus();
}

// ---------------------------------------------------------------------------
// My tasks, for a software project

export function renderMySoftwareTasks() {
  loadGithub();
  const stages = state.softwareStages;
  const { open, done } = mySoftwareTasks(state.softwareTasks, stages, state.user.id);
  const showDone = prefs.get('myTasksShowDone', false);
  const toolbar = h('div', { class: 'toolbar' },
    h('h2', { class: 'page-title' }, 'My tasks'),
    h('div', { class: 'grow' }),
    done.length ? h('label', { class: 'check-label' },
      h('input', { type: 'checkbox', checked: showDone, onchange: (e) => { prefs.set('myTasksShowDone', e.target.checked); render(); } }),
      'Show done') : null);
  const row = (t) => {
    const step = stageStep(t, stages);
    const pr = prSummary(links()[t.id]);
    return h('li', { class: 'mytask sw' },
      h('div', { class: 'mytask-main' },
        h('button', { type: 'button', class: 'linkish mytask-text', onclick: () => openSoftwareTaskModal(t) }, h('span', { class: 'knum' }, `#${t.number} `), t.title),
        h('div', { class: 'mytask-meta' },
          mechById(t.subsystem_id) ? h('span', {}, mechById(t.subsystem_id).name) : null,
          h('span', {}, t.work_type),
          h('span', {}, step.name),
          t.status_note ? h('span', {}, t.status_note) : null)),
      pr ? h('span', { class: `pr-pill pr-${pr.state}` }, `PR #${links()[t.id].pr.number} · ${pr.label}`) : null);
  };
  if (!open.length && !done.length) {
    return h('div', {}, toolbar, h('div', { class: 'empty' }, 'Nothing assigned to you yet. Open a task on the Board and pick yourself under "Assigned to".'));
  }
  return h('div', { class: 'mytasks' }, toolbar,
    h('div', { class: 'stats' }, stat('Open', open.length), stat('In review', open.filter((t) => /review/i.test(stageStep(t, stages).name)).length), stat('Done', done.length)),
    open.length ? h('section', { class: 'mytasks-section' }, h('ul', { class: 'mytasks-list' }, open.map(row)))
      : h('div', { class: 'empty' }, `All caught up: ${plural(done.length, 'task')} done.`),
    showDone && done.length ? h('section', { class: 'mytasks-section' }, h('div', { class: 'mytasks-head' }, h('h3', {}, 'Done')),
      h('ul', { class: 'mytasks-list' }, done.map(row))) : null);
}
