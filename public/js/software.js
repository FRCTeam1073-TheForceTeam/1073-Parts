// The software side of a project: the software board (Backlog → Done, with each task's branch and pull request),
// My tasks, Bugs and Feature Requests. The pure helpers at the top are exported for tests; the rest builds the page.
import {
  h, api, attempt, toast, prefs, state, render, refresh, seg, stat, isMentor, personName, openModal, closeModal,
  field, currentProject, subsystemList, plural, markNew, filterBox, dragLeft, NEW_SHORTCUT,
} from './core.js';
import { makeColumn, makeCard, draggingCard, clearDragging } from './board.js';
import { myTasksHead } from './tasks.js';

// ---------------------------------------------------------------------------
// Pure helpers

export const nameOf = (list, key) => list.find((x) => x.key === key)?.name || '';

// A database time (UTC, "2027-01-14 18:30:00") as a short day for a list: Today, Yesterday, Jan 14, or Jan 14, 2025
// when it's from another year. Days are counted in the viewer's time zone.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function shortDay(value, now = new Date()) {
  if (!value) return '';
  const d = new Date(String(value).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? '' : 'Z'));
  if (Number.isNaN(d.getTime())) return '';
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === now.getFullYear() ? '' : `, ${d.getFullYear()}`}`;
}

// Where a task is on the board, not counting the Backlog: { step, total }, or null for a task in the Backlog.
// With To-do, In progress, Code review, Robot testing and Done, To-do is 1/5 and Done is 5/5.
export function stageStep(stageKey, stages) {
  const steps = stages.filter((s) => s.key !== 'backlog');
  const i = steps.findIndex((s) => s.key === stageKey);
  return i < 0 ? null : { step: i + 1, total: steps.length };
}

// The line under a task's pull request, or null when there's nothing to say.
//   merged: "Merged into main" (or the team's main branch). closed: "Closed without merging".
//   open or draft: the reviewers ("Review: Sam", "Review: Sam, Mo") or, for an open PR, "needs reviewer".
export function prSummary(task, { personName: nameFor = () => null, mainBranch = 'main' } = {}) {
  if (!task.pr_number) return null;
  if (task.pr_state === 'merged') return `Merged into ${mainBranch || 'main'}`;
  if (task.pr_state === 'closed') return 'Closed without merging';
  const parts = [];
  const reviewer = peopleLabel(reviewersOf(task).map(nameFor));
  if (reviewer) parts.push(`Review: ${reviewer}`);
  else if (task.pr_state !== 'draft') parts.push('needs reviewer');
  if (!parts.length) return null;
  const text = parts.join(' · ');
  return text[0].toUpperCase() + text.slice(1);
}

// The numbers across the top of the software board.
export function softwareStats(tasks) {
  const open = tasks.filter((t) => t.stage !== 'done');
  return {
    open: open.length,
    review: tasks.filter((t) => t.stage === 'review').length,
    robot: tasks.filter((t) => t.stage === 'testing').length,
    bugs: open.filter((t) => t.work_type === 'bug').length,
  };
}

// The people on a task (ids). Tasks from before several assignees were allowed may still carry assigned_to.
export const assigneesOf = (t) => (Array.isArray(t?.assignees) ? t.assignees : t?.assigned_to ? [t.assigned_to] : []);
export const isAssigned = (t, userId) => userId != null && assigneesOf(t).includes(userId);
// The same for reviewers. Usually one person, but a pull request can have several.
export const reviewersOf = (t) => (Array.isArray(t?.reviewers) ? t.reviewers : t?.reviewer ? [t.reviewer] : []);
export const isReviewer = (t, userId) => userId != null && reviewersOf(t).includes(userId);

// Names for a card or row: "Maya Chen", "Maya Chen, Sam Patel", then "Maya Chen, Sam Patel +2" past `max`.
export function peopleLabel(names, max = 2) {
  const list = names.filter(Boolean);
  if (list.length <= max) return list.join(', ');
  return `${list.slice(0, max).join(', ')} +${list.length - max}`;
}

// Toolbar filters. subsystem: '' (all), 'none', or a name. person: '' (everyone), 'me', 'nobody' or a user id.
// type: '' or a work type key. query matches the number (#17 or 17), title, note, branch and assignee.
export function filterSoftwareTasks(tasks, { subsystem = '', person = '', type = '', query = '' } = {}, userId = null, nameFor = () => null) {
  const q = query.trim().toLowerCase().replace(/^#/, '');
  return tasks.filter((t) => {
    if (subsystem === 'none' ? t.subsystem : subsystem && t.subsystem !== subsystem) return false;
    const people = assigneesOf(t);
    if (person === 'me' && !isAssigned(t, userId)) return false;
    if (person === 'nobody' && people.length) return false;
    if (person && !['me', 'nobody'].includes(person) && !people.some((id) => String(id) === person)) return false;
    if (type && t.work_type !== type) return false;
    if (q && String(t.number) !== q && ![t.title, t.note, t.branch, t.subsystem, ...people.map(nameFor)].some((f) => (f || '').toLowerCase().includes(q))) return false;
    return true;
  });
}

// Urgent first, Low last. A missing or unknown priority counts as Normal.
const PRIORITY_ORDER = ['urgent', 'high', 'normal', 'low'];
export function priorityRank(priority) {
  const i = PRIORITY_ORDER.indexOf(priority || 'normal');
  return i < 0 ? PRIORITY_ORDER.indexOf('normal') : i;
}

// Tasks in their drag-and-drop order within a stage. The Software board has no other sort, so a drop always lands
// where it was dropped.
export function boardOrder(tasks) {
  return tasks.slice().sort((a, b) => a.sort - b.sort || a.id - b.id);
}

// A link into the project's repository for a branch or a pull request, or null when no repository is set.
export function repoLink(repo, kind, value) {
  if (!repo || value == null || value === '') return null;
  if (kind === 'branch') return `${repo}/tree/${String(value).split('/').map(encodeURIComponent).join('/')}`;
  if (kind === 'pr') return `${repo}/pull/${Number(value)}`;
  return null;
}

// A branch name for a task: its number and the first words of its title, like "17-battery-voltage-dashboard".
export function branchSuggestion(number, title) {
  const words = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .filter((w) => w && !['a', 'an', 'the', 'on', 'of', 'to', 'for', 'and', 'in', 'show'].includes(w));
  let slug = '';
  for (const w of words) {
    if ((slug + '-' + w).length > 32) break;
    slug = slug ? `${slug}-${w}` : w;
  }
  return [number, slug].filter(Boolean).join('-');
}

// One person's software work: reviews waiting on them, their open tasks by stage, and what they finished.
export function softwareMyTasks(tasks, userId) {
  const sorted = boardOrder(tasks);
  const mine = sorted.filter((t) => isAssigned(t, userId));
  const byStage = {};
  for (const t of mine.filter((x) => x.stage !== 'done')) (byStage[t.stage] ||= []).push(t);
  return {
    reviews: sorted.filter((t) => t.stage === 'review' && isReviewer(t, userId) && !isAssigned(t, userId)),
    byStage,
    done: mine.filter((t) => t.stage === 'done').sort((a, b) => String(b.done_at || '').localeCompare(String(a.done_at || ''))),
  };
}

// The Bugs page: open bugs grouped by board stage (most urgent first, then newest), the fixed ones (most recently fixed first),
// and the counts for the numbers at the top.
export function bugSections(tasks) {
  const bugs = tasks.filter((t) => t.work_type === 'bug').sort((a, b) => b.number - a.number);
  const open = bugs.filter((t) => t.stage !== 'done').sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority));
  const byStage = {};
  for (const t of open) (byStage[t.stage] ||= []).push(t);
  return {
    byStage,
    fixed: bugs.filter((t) => t.stage === 'done').sort((a, b) => String(b.done_at || '').localeCompare(String(a.done_at || '')) || b.number - a.number),
    counts: {
      open: open.length,
      unassigned: open.filter((t) => !assigneesOf(t).length).length,
      active: open.filter((t) => ['progress', 'review', 'testing'].includes(t.stage)).length,
      fixed: bugs.length - open.length,
    },
  };
}

// The Feature Requests page: requests by status, newest first in each. New, Under review and Accepted are still
// open; Done and Declined are closed.
export const OPEN_REQUEST_STATUSES = ['new', 'review', 'accepted'];
export const CLOSED_REQUEST_STATUSES = ['done', 'declined'];
export function requestSections(requests) {
  const byStatus = {};
  const newest = (a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')) || b.id - a.id;
  for (const r of requests.slice().sort(newest)) (byStatus[r.status] ||= []).push(r);
  const count = (keys) => keys.reduce((n, k) => n + (byStatus[k]?.length || 0), 0);
  return { byStatus, open: count(OPEN_REQUEST_STATUSES), closed: count(CLOSED_REQUEST_STATUSES) };
}

// Feature requests in the order they need attention: New, Under review, Accepted, Done, Declined; newest first within each.
export function sortFeatureRequests(requests, statuses) {
  const order = ['new', 'review', 'accepted', 'done', 'declined'].filter((k) => statuses.some((s) => s.key === k));
  const rank = (r) => (order.indexOf(r.status) + 1 || order.length + 1);
  return requests.slice().sort((a, b) => rank(a) - rank(b) || String(b.created_at || '').localeCompare(String(a.created_at || '')) || b.id - a.id);
}

// ---------------------------------------------------------------------------
// Small pieces

const ICONS = {
  // Simple line icons drawn on a 16px grid (not copied from any icon set).
  branch: '<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 6.6c0 2.6-7 2.2-7 4.3"/>',
  pr: '<circle cx="4.5" cy="3.5" r="1.6"/><circle cx="4.5" cy="12.5" r="1.6"/><circle cx="11.5" cy="12.5" r="1.6"/><path d="M4.5 5.1v5.8M11.5 10.9V6.5a2 2 0 0 0-2-2H7.5M9 3 7.5 4.5 9 6"/>',
};
function icon(name) {
  const span = h('span', { class: 'sw-icon', 'aria-hidden': 'true' });
  span.innerHTML = `<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return span;
}

const stages = () => state.software.stages;
const stageColor = (key) => stages().find((s) => s.key === key)?.color || '#71717a';
const repo = () => currentProject()?.repo_url || null;
const canDelete = (item) => isMentor() || item.created_by === state.user?.id;

// A link that opens in a new tab without opening the card, or plain text when there's no link.
function maybeLink(href, cls, text) {
  return href
    ? h('a', { class: cls, href, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, text)
    : h('span', { class: cls }, text);
}

// A task's branch and pull request, linked to the repository when one is set in Settings (plain text otherwise).
const branchLink = (t) => (t.branch ? maybeLink(repoLink(repo(), 'branch', t.branch), 'sw-branch', t.branch) : null);
const prLink = (t, text = `#${t.pr_number}`) => (t.pr_number ? maybeLink(repoLink(repo(), 'pr', t.pr_number), 'sw-pr', text) : null);

function prBadge(task) {
  if (!task.pr_state) return null;
  return h('span', { class: `pr-badge ${task.pr_state}` }, nameOf(state.software.prStates, task.pr_state));
}

function setUi(key, value, persist = false) {
  state.ui[key] = value;
  if (persist) prefs.set(key, value);
  render();
}

// ---------------------------------------------------------------------------
// Board

async function moveTask(id, stage, beforeId) {
  const task = state.softwareTasks.find((t) => t.id === id);
  if (!task) return;
  const updated = await attempt(() => api('POST', `/api/software-tasks/${id}/move`, { stage, before_id: beforeId }));
  if (!updated) return refresh();
  Object.assign(task, updated);
  render();
}

function taskCard(t) {
  const step = stageStep(t.stage, stages());
  const summary = prSummary(t, { personName, mainBranch: state.settings.software_main_branch });
  return makeCard(t.id, 'software', true, () => openSoftwareTaskModal(t), [
    h('div', { class: 'sw-chips' },
      t.subsystem ? h('span', { class: 'sw-chip', title: t.subsystem }, t.subsystem) : null,
      h('span', { class: 'sw-chip type', title: nameOf(state.software.workTypes, t.work_type) }, nameOf(state.software.workTypes, t.work_type)),
      priorityTag(t)),
    h('div', { class: 'sw-title' }, h('span', { class: 'sw-num' }, `#${t.number}`), ' ', t.title),
    step ? h('div', { class: 'kprogress', title: `Stage ${step.step} of ${step.total}: ${nameOf(stages(), t.stage)}` },
      h('span', { class: 'klabel' }, 'Stage'),
      h('div', { class: 'kbar stage' }, h('div', { style: { width: `${Math.round((step.step / step.total) * 100)}%`, background: stageColor(t.stage) } })),
      h('span', { class: 'kcount-n' }, `${step.step}/${step.total}`)) : null,
    t.note ? h('div', { class: 'sw-note' }, t.note) : null,
    peopleChip(assigneesOf(t), 'sw-who'),
    h('div', { class: 'sw-git' },
      t.branch
        ? h('div', { class: 'sw-git-row' }, icon('branch'), maybeLink(repoLink(repo(), 'branch', t.branch), 'sw-branch', t.branch))
        : t.pr_number ? null : h('div', { class: 'sw-git-row sw-muted' }, 'No branch yet'),
      t.pr_number
        ? h('div', { class: 'sw-git-row' }, icon('pr'), maybeLink(repoLink(repo(), 'pr', t.pr_number), 'sw-pr', `PR #${t.pr_number}`), prBadge(t))
        : t.branch ? h('div', { class: 'sw-git-row sw-muted' }, icon('pr'), 'No pull request yet') : null,
      summary ? h('div', { class: 'sw-muted sw-summary' }, summary) : null),
  ]);
}

// The Backlog sits on the left as a narrow rail until it's opened. A task dropped on the rail goes to the end of the Backlog.
let backlogToggled = false; // set by the toggle, so only that redraw slides the backlog in

function backlog(tasks) {
  const enter = backlogToggled;
  backlogToggled = false;
  const cards = boardOrder(tasks).map(taskCard);
  // Opening or closing the backlog slides it in, so it doesn't just jump.
  const toggle = () => {
    backlogToggled = true;
    setUi('swBacklogOpen', !state.ui.swBacklogOpen, true);
  };
  if (!state.ui.swBacklogOpen) {
    const rail = h('button', { type: 'button', class: 'sw-rail', 'aria-expanded': 'false', title: 'Show the backlog', onclick: toggle },
      h('span', { class: 'sw-rail-chev', 'aria-hidden': 'true' }, '›'),
      h('span', { class: 'sw-rail-label' }, 'Backlog'),
      h('span', { class: 'sw-rail-count' }, cards.length));
    rail.addEventListener('dragover', (e) => {
      if (!draggingCard()) return;
      e.preventDefault();
      rail.classList.add('over');
    });
    rail.addEventListener('dragleave', (e) => { if (dragLeft(rail, e)) rail.classList.remove('over'); });
    rail.addEventListener('drop', (e) => {
      e.preventDefault();
      rail.classList.remove('over');
      const d = draggingCard();
      clearDragging();
      if (d) moveTask(d.id, 'backlog', null);
    });
    if (enter) rail.classList.add('slide-in');
    return rail;
  }
  const column = makeColumn({
    id: 'backlog', name: 'Backlog', color: stageColor('backlog'), cards, className: 'sw-backlog',
    // The whole header is the close button, not just the arrow.
    head: h('header', { class: 'kcol-head sw-backlog-head' },
      h('button', { type: 'button', class: 'sw-collapse', 'aria-expanded': 'true', title: 'Hide the backlog', onclick: toggle },
        h('span', { class: 'sw-collapse-chev', 'aria-hidden': 'true' }, '‹'),
        h('span', { class: 'kcol-name' }, 'Backlog'), h('span', { class: 'kcount' }, cards.length))),
    onDrop: (id, before) => moveTask(id, 'backlog', before),
    footer: h('button', { class: 'kadd', onclick: () => openSoftwareTaskModal(null, { stage: 'backlog' }) }, '+ Add'),
  });
  if (enter) column.classList.add('slide-in');
  return column;
}

function softwareBoard(tasks) {
  const inStage = (key) => tasks.filter((t) => t.stage === key);
  return h('div', { class: 'kboard swboard' },
    backlog(inStage('backlog')),
    stages().filter((s) => s.key !== 'backlog').map((s) => makeColumn({
      id: s.key, name: s.name, color: s.color,
      cards: boardOrder(inStage(s.key)).map(taskCard),
      onDrop: (id, before) => moveTask(id, s.key, before),
      footer: s.key === 'todo' ? h('button', { class: 'kadd', onclick: () => openSoftwareTaskModal(null, { stage: 'todo' }) }, '+ Add') : null,
    })));
}

function softwareList(tasks) {
  const groups = stages().map((s) => ({ s, rows: boardOrder(tasks.filter((t) => t.stage === s.key)) })).filter((g) => g.rows.length);
  if (!groups.length) return h('div', { class: 'empty' }, 'No tasks match these filters.');
  return groups.map(({ s, rows }) => h('section', { class: 'group' },
    h('div', { class: 'group-head' }, h('h3', {}, h('span', { class: 'dot', style: { background: s.color } }), s.name), h('span', { class: 'meta' }, plural(rows.length, 'task'))),
    h('table', { class: 'plain sw-list-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Task'), h('th', {}, 'Subsystem'), h('th', {}, 'Type'), h('th', {}, 'Assigned'), h('th', {}, 'Branch'), h('th', {}, 'Pull request'), h('th', {}, 'Stage'))),
      h('tbody', {}, rows.map((t) => h('tr', {},
        h('td', {}, h('button', { class: 'linkish part-name', onclick: () => openSoftwareTaskModal(t) }, h('span', { class: 'sw-num' }, `#${t.number}`), ' ', t.title),
          priorityTag(t, { inline: true }),
          t.note ? h('div', { class: 'part-sub' }, t.note) : null),
        h('td', {}, t.subsystem || '—'),
        h('td', {}, nameOf(state.software.workTypes, t.work_type)),
        h('td', {}, peopleLabel(assigneesOf(t).map(personName), 3) || '—'),
        h('td', {}, t.branch ? maybeLink(repoLink(repo(), 'branch', t.branch), 'sw-branch', t.branch) : '—'),
        h('td', {}, t.pr_number ? h('span', { class: 'sw-git-row' }, maybeLink(repoLink(repo(), 'pr', t.pr_number), 'sw-pr', `#${t.pr_number}`), prBadge(t)) : '—'),
        h('td', {}, h('select', { 'aria-label': 'Stage', onchange: (e) => moveTask(t.id, e.target.value, null) },
          stages().map((st) => h('option', { value: st.key, selected: st.key === t.stage }, st.name))))))))));
}

// Every subsystem in the settings list, plus any a task already uses that has since left the list.
function subsystemOptions(extra = []) {
  return [...new Set([...subsystemList(), ...extra.filter(Boolean)])];
}

export function renderSoftwareBoard() {
  const ui = state.ui;
  const all = state.softwareTasks;
  const s = softwareStats(all);
  const stats = h('div', { class: 'stats' },
    stat('Open tasks', s.open),
    stat('Awaiting review', s.review),
    stat('Needs robot', s.robot),
    stat('Open bugs', s.bugs));

  const toolbar = h('div', { class: 'toolbar sw-toolbar' }, h('div', { class: 'toolbar-filters' },
    seg([['board', 'Board'], ['list', 'List']], ui.swView, (v) => setUi('swView', v, true)),
    h('select', { 'aria-label': 'Subsystem', onchange: (e) => setUi('swSubsystem', e.target.value) },
      h('option', { value: '' }, 'All subsystems'),
      subsystemOptions(all.map((t) => t.subsystem)).map((name) => h('option', { value: name, selected: ui.swSubsystem === name }, name)),
      h('option', { value: 'none', selected: ui.swSubsystem === 'none' }, 'No subsystem')),
    h('select', { 'aria-label': 'Person', onchange: (e) => setUi('swPerson', e.target.value) },
      h('option', { value: '' }, 'Everyone'),
      h('option', { value: 'me', selected: ui.swPerson === 'me' }, 'Assigned to me'),
      h('option', { value: 'nobody', selected: ui.swPerson === 'nobody' }, 'Not assigned'),
      state.team.map((u) => h('option', { value: String(u.id), selected: ui.swPerson === String(u.id) }, u.display_name))),
    h('select', { 'aria-label': 'Work type', onchange: (e) => setUi('swType', e.target.value) },
      h('option', { value: '' }, 'All work types'),
      state.software.workTypes.map((w) => h('option', { value: w.key, selected: ui.swType === w.key }, w.name)))),
    h('div', { class: 'toolbar-actions' },
      filterBox({ label: 'Search tasks', value: ui.swQuery, onInput: (v) => { ui.swQuery = v; } }),
      h('button', { class: 'btn primary', ...NEW_SHORTCUT, onclick: () => openSoftwareTaskModal(null, {
        subsystem: ui.swSubsystem && ui.swSubsystem !== 'none' ? ui.swSubsystem : null, work_type: ui.swType || undefined,
      }) }, '+ Task')));

  const tasks = filterSoftwareTasks(all, { subsystem: ui.swSubsystem, person: ui.swPerson, type: ui.swType, query: ui.swQuery }, state.user.id, personName);
  return h('div', {}, stats, toolbar, ui.swView === 'list' ? softwareList(tasks) : softwareBoard(tasks));
}

// ---------------------------------------------------------------------------
// Task window (new or existing)

export function openSoftwareTaskModal(task, defaults = {}) {
  const t = task || { work_type: 'feature', stage: 'todo', ...defaults };
  const sel = (label, value, options, { blank } = {}) => h('select', { 'aria-label': label },
    blank ? h('option', { value: '' }, blank) : null,
    options.map(([v, l]) => h('option', { value: v, selected: String(value ?? '') === String(v) }, l)));
  const people = state.team.map((u) => [u.id, u.display_name]);

  const title = h('input', { type: 'text', class: 'cp-name', value: t.title || '', placeholder: 'What needs doing? e.g. Show battery voltage on dashboard', maxlength: 120 });
  const subsystem = sel('Subsystem', t.subsystem, subsystemOptions([t.subsystem]).map((n) => [n, n]), { blank: 'None' });
  const workType = sel('Work type', t.work_type, state.software.workTypes.map((w) => [w.key, w.name]));
  const stage = sel('Stage', t.stage, stages().map((s) => [s.key, s.name]));
  const priority = sel('Priority', t.priority || 'normal', state.software.priorities.map((p) => [p.key, p.name]));
  const assigned = assigneePicker(assigneesOf(t), people);
  const note = h('input', { type: 'text', value: t.note || '', maxlength: 120, placeholder: 'One line on the card, e.g. Blocked by: sensor mount' });
  const description = h('textarea', { rows: 4, placeholder: 'Details, links, how to test it…' }, t.description || '');
  const branch = h('input', { type: 'text', class: 'sw-mono-input', value: t.branch || '', placeholder: task ? branchSuggestion(task.number, task.title) : 'e.g. 17-battery-voltage', spellcheck: false, autocapitalize: 'off' });
  const suggest = h('button', { type: 'button', class: 'btn small', title: 'Fill in a branch name from the number and title',
    onclick: () => { branch.value = branchSuggestion(task?.number, title.value); branch.focus(); } }, 'Suggest');
  const prNum = h('input', { type: 'text', spellcheck: false, inputmode: 'numeric', value: t.pr_number || '', placeholder: 'e.g. 12' });
  const prState = sel('Pull request state', t.pr_state, state.software.prStates.map((p) => [p.key, p.name]), { blank: '—' });
  const reviewer = assigneePicker(reviewersOf(t), people, { empty: 'Nobody yet', add: '+ Add reviewer', what: 'reviewer' });
  // A PR's state and reviewers only mean something once it has a number.
  const syncPr = () => {
    prState.disabled = !prNum.value.trim();
    reviewer.setDisabled(!prNum.value.trim());
  };
  prNum.addEventListener('input', syncPr);
  syncPr();

  const save = async () => {
    const body = {
      title: title.value, subsystem: subsystem.value, work_type: workType.value, stage: stage.value, priority: priority.value,
      assignees: assigned.value(), note: note.value, description: description.value,
      branch: branch.value.trim(), pr_number: prNum.value.trim() || null,
      pr_state: prState.value || null, reviewers: reviewer.value(),
    };
    const saved = await attempt(() => (task ? api('PATCH', `/api/software-tasks/${task.id}`, body) : api('POST', '/api/software-tasks', body)),
      task ? 'Saved' : 'Task added');
    if (!saved) return;
    if (!task && saved.id) markNew(`software-${saved.id}`);
    closeModal();
    refresh();
  };
  title.addEventListener('keydown', (e) => e.key === 'Enter' && save());

  const fromRequest = task && state.featureRequests.find((r) => r.task_id === task.id);
  // Same layout as the custom part window: the work on the left, the task's details in a sidebar on the right,
  // so the whole window fits on a laptop screen without scrolling to reach Save.
  title.classList.add('cp-name');
  const group = (heading, ...fields) => h('section', { class: 'cp-group' }, h('h3', {}, heading), ...fields);
  const body = h('div', { class: 'cp-layout sw-task-layout' },
    h('div', { class: 'cp-main' },
      field('Title', title, 'cp-name-field'),
      field('Card note', note),
      field('Description', description, 'cp-notes'),
      fromRequest ? h('p', { class: 'note' }, `From the feature request "${fromRequest.title}", asked for by ${fromRequest.requested_by || 'someone'}.`) : null,
      repo() ? null : h('p', { class: 'note' }, isMentor()
        ? 'Add this project\'s repository in Settings → Software to make branches and pull requests clickable.'
        : 'Branches and pull requests become links once a mentor adds the repository in Settings.')),
    h('aside', { class: 'cp-side' },
      group('Status',
        field('Stage', stage),
        field('Priority', priority),
        field('Work type', workType),
        field('Subsystem', subsystem)),
      group('People',
        h('div', { class: 'field assignee-field' }, h('span', {}, 'Assigned to'), assigned.el),
        h('div', { class: 'field assignee-field' }, h('span', {}, 'Reviewer'), reviewer.el)),
      group('Code',
        field('Branch', h('div', { class: 'inline' }, branch, suggest)),
        field('Pull request #', prNum),
        field('PR state', prState))));
  openModal(task ? `Task #${task.number}` : 'New task', body, [
    task && canDelete(task) ? h('button', { class: 'btn danger', onclick: async () => {
      if (!confirm(`Delete task #${task.number} "${task.title}"? You can undo this right after with Ctrl+Z (⌘Z on a Mac).`)) return;
      const ok = await attempt(() => api('DELETE', `/api/software-tasks/${task.id}`), 'Task deleted');
      if (!ok) return;
      closeModal();
      refresh();
    } }, 'Delete') : null,
    h('span', { class: 'grow' }),
    h('button', { class: 'btn', onclick: closeModal }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: save }, task ? 'Save' : 'Add task'),
  ], 'part-dialog sw-task-dialog');
  if (!task) title.focus();
}

// ---------------------------------------------------------------------------
// My Tasks, Bugs and Feature Requests share one row: the title (with a line under it on a wide screen), columns
// that line up under myTasksHead(), and a status pill. On a narrow screen the columns are hidden and `narrow` (a
// one-line summary of the same things) shows under the title instead. Clicking anywhere on the row opens it, except
// links (a branch or pull request on GitHub). The title is the row's button, for the keyboard.
function pageRow({ anim, title, wide, narrow = [], cells = [], pill, onOpen }) {
  const cell = (content) => h('span', { class: `mt-cell${content ? '' : ' none'}` }, content || '—');
  return h('li', { class: 'mytask sw-mytask', 'data-anim': anim, onclick: (e) => { if (!e.target.closest('a, button')) onOpen(); } },
    h('div', { class: 'mytask-main' },
      h('div', { class: 'mytask-text' }, h('button', { type: 'button', class: 'linkish sw-mytask-title', onclick: onOpen }, title)),
      h('div', { class: 'mytask-meta mt-narrow' }, narrow.filter(Boolean).map((part) => (typeof part === 'string' ? h('span', {}, part) : part))),
      wide ? h('div', { class: 'mytask-meta mt-wide' }, h('span', {}, wide)) : null),
    cells.map(cell),
    h('span', { class: 'sw-cell-pill' }, pill));
}

// A heading with a count, then its rows. Nothing when there are no rows.
function pageSection(title, items, row) {
  if (!items?.length) return null;
  return h('section', { class: 'mytasks-section' },
    h('div', { class: 'mytasks-head' }, h('h3', {}, title), h('span', { class: 'meta' }, String(items.length))),
    h('ul', { class: 'mytasks-list' }, items.map(row)));
}

const initialsOf = (name) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

// The people on a task: overlapping initials, then their names ("Maya Chen, Sam Patel +1"). "Unassigned" for nobody.
function peopleChip(ids, className) {
  const names = ids.map(personName).filter(Boolean);
  if (!names.length) return h('span', { class: `${className} nobody` }, 'Unassigned');
  return h('span', { class: `${className} sw-people`, title: names.join(', ') },
    h('span', { class: 'avatar-stack' }, names.slice(0, 3).map((n) => h('span', { class: 'avatar' }, initialsOf(n)))),
    h('span', { class: 'sw-people-names' }, peopleLabel(names)));
}

// Pick any number of people: each one is a chip you can remove, and the dropdown lists everyone not picked yet.
// Used for assignees and for reviewers (where one is usual, so the empty dropdown simply reads "Nobody yet").
function assigneePicker(initial, people, { empty = 'Unassigned. Add a person…', add: addLabel = '+ Add person', what = 'person' } = {}) {
  let chosen = initial.filter((id) => people.some(([pid]) => pid === id));
  let disabled = false;
  const el = h('div', { class: 'assignee-picker' });
  const draw = () => {
    const left = people.filter(([id]) => !chosen.includes(id));
    el.classList.toggle('disabled', disabled);
    const add = h('select', { class: 'assignee-add', 'aria-label': `Add a ${what}`, disabled: disabled || !left.length,
      onchange: (e) => { if (e.target.value) { chosen = [...chosen, Number(e.target.value)]; draw(); el.querySelector('.assignee-add')?.focus(); } } },
      h('option', { value: '' }, left.length ? (chosen.length ? addLabel : empty) : 'Everyone is on it'),
      left.map(([id, name]) => h('option', { value: id }, name)));
    el.replaceChildren(
      ...chosen.map((id) => {
        const name = people.find(([pid]) => pid === id)?.[1] || 'Someone';
        return h('span', { class: 'assignee-chip' }, h('span', { class: 'avatar' }, initialsOf(name)), name,
          h('button', { type: 'button', class: 'assignee-remove', 'aria-label': `Remove ${name}`, disabled,
            onclick: () => { chosen = chosen.filter((x) => x !== id); draw(); el.querySelector('.assignee-add')?.focus(); } }, '×'));
      }),
      add);
  };
  draw();
  return { el, value: () => [...chosen], setDisabled: (on) => { disabled = !!on; draw(); } };
}

// A task's priority as a small tag: amber for High, red for Urgent, quiet for Low. Nothing for Normal, so only the
// tasks that stand out get one. `inline` puts a little space before it, for after a title.
function priorityTag(t, { inline = false } = {}) {
  const p = t.priority || 'normal';
  if (p === 'normal') return null;
  const name = nameOf(state.software.priorities, p) || p;
  return h('span', { class: `sw-prio prio-${p}${inline ? ' inline' : ''}`, title: `${name} priority` }, name);
}

function stagePill(stageKey) {
  return h('span', { class: 'pill sw-stage-pill' }, h('span', { class: 'dot', style: { background: stageColor(stageKey) } }), nameOf(stages(), stageKey));
}

// Bugs, laid out like My Tasks: the numbers at the top, then open bugs grouped by where they are on the board
// (furthest along first), and the fixed ones when "Show fixed" is on.
const BUG_STAGE_ORDER = ['progress', 'review', 'testing', 'todo', 'backlog'];

function bugRow(t) {
  const people = assigneesOf(t);
  return pageRow({
    anim: `software-${t.id}`,
    title: [h('span', { class: 'sw-num' }, `#${t.number}`), ' ', t.title, priorityTag(t, { inline: true })],
    wide: t.note,
    narrow: [t.subsystem, peopleLabel(people.map(personName)) || 'Unassigned', branchLink(t), t.note],
    cells: [
      t.subsystem,
      people.length ? peopleChip(people, 'sw-person') : null,
      branchLink(t),
      t.pr_number ? h('span', { class: 'sw-code' }, prLink(t), prBadge(t)) : null,
      shortDay(t.created_at),
    ],
    pill: stagePill(t.stage),
    onOpen: () => openSoftwareTaskModal(t),
  });
}

export function renderBugs() {
  const { byStage, fixed, counts } = bugSections(state.softwareTasks);
  const showFixed = prefs.get('swBugsShowFixed', false);
  const toolbar = h('div', { class: 'toolbar' },
    h('h2', { class: 'page-title' }, 'Bugs'),
    h('div', { class: 'grow' }),
    h('div', { class: 'toolbar-actions' },
      fixed.length ? h('label', { class: 'check-label' },
        h('input', { type: 'checkbox', checked: showFixed, onchange: (e) => { prefs.set('swBugsShowFixed', e.target.checked); render(); } }),
        'Show fixed') : null,
      h('button', { class: 'btn primary', ...NEW_SHORTCUT, onclick: () => openSoftwareTaskModal(null, { work_type: 'bug', stage: 'backlog' }) }, '+ Report bug')));
  if (!counts.open && !counts.fixed) {
    return h('div', { class: 'mytasks mytasks-bugs' }, toolbar, h('div', { class: 'empty' },
      'No bugs reported. Click "+ Report bug" when something on the robot misbehaves; it goes into the Backlog on the software board.'));
  }
  const stats = h('div', { class: 'stats' },
    stat('Open bugs', counts.open),
    stat('Unassigned', counts.unassigned, counts.unassigned ? 'attn' : ''),
    stat('Being fixed', counts.active),
    stat('Fixed', counts.fixed));
  return h('div', { class: 'mytasks mytasks-bugs' }, toolbar, stats,
    counts.open ? null : h('div', { class: 'empty' }, `No open bugs: ${plural(counts.fixed, 'bug')} fixed.`),
    counts.open || showFixed ? myTasksHead(['Bug', 'Subsystem', 'Assigned', 'Branch', 'Pull request', 'Reported', 'Stage']) : null,
    BUG_STAGE_ORDER.map((key) => pageSection(nameOf(stages(), key), byStage[key], bugRow)),
    showFixed ? pageSection('Fixed', fixed, bugRow) : null);
}

// Feature Requests, laid out like My Tasks: the numbers at the top, then requests grouped by status. Done and
// Declined show when "Show closed" is on.
function requestRow(r) {
  const statuses = state.software.requestStatuses;
  // The task a request turned into, if any: its number and where it is on the board.
  const t = r.task_id && state.softwareTasks.find((x) => x.id === r.task_id);
  const task = t ? h('span', { class: 'sw-linked' }, h('span', { class: 'sw-num' }, `#${t.number}`),
    h('span', { class: 'dot', style: { background: stageColor(t.stage) } }), nameOf(stages(), t.stage)) : null;
  return pageRow({
    anim: `request-${r.id}`,
    title: r.title,
    wide: r.description ? String(r.description).split('\n')[0] : null,
    narrow: [r.subsystem, `Requested by ${r.requested_by || 'someone'}`, t ? `Task #${t.number}` : null],
    cells: [r.subsystem, r.requested_by, task, shortDay(r.created_at)],
    pill: h('span', { class: `pill req-status ${r.status}` }, nameOf(statuses, r.status)),
    onOpen: () => openFeatureRequestModal(r),
  });
}

export function renderFeatureRequests() {
  const statuses = state.software.requestStatuses;
  const { byStatus, open, closed } = requestSections(state.featureRequests);
  const showClosed = prefs.get('swRequestsShowClosed', false);
  const toolbar = h('div', { class: 'toolbar' },
    h('h2', { class: 'page-title' }, 'Feature Requests'),
    h('div', { class: 'grow' }),
    h('div', { class: 'toolbar-actions' },
      closed ? h('label', { class: 'check-label' },
        h('input', { type: 'checkbox', checked: showClosed, onchange: (e) => { prefs.set('swRequestsShowClosed', e.target.checked); render(); } }),
        'Show closed') : null,
      h('button', { class: 'btn primary', ...NEW_SHORTCUT, onclick: () => openFeatureRequestModal(null) }, '+ Request feature')));
  if (!open && !closed) {
    return h('div', { class: 'mytasks mytasks-requests' }, toolbar, h('div', { class: 'empty' },
      'No feature requests yet. Anyone on the team (drive team, mentors, scouts) can ask the software team for something here.'));
  }
  const count = (key) => byStatus[key]?.length || 0;
  const stats = h('div', { class: 'stats' },
    stat('New', count('new'), count('new') ? 'attn' : ''),
    stat('Under review', count('review')),
    stat('Accepted', count('accepted')),
    stat('Done', count('done')));
  const sectionsFor = (keys) => keys.map((key) => pageSection(nameOf(statuses, key), byStatus[key], requestRow));
  return h('div', { class: 'mytasks mytasks-requests' }, toolbar, stats,
    open ? null : h('div', { class: 'empty' }, `Nothing waiting: ${plural(closed, 'request')} closed.`),
    open || showClosed ? myTasksHead(['Request', 'Subsystem', 'Requested by', 'Task', 'Requested', 'Status']) : null,
    sectionsFor(OPEN_REQUEST_STATUSES),
    showClosed ? sectionsFor(CLOSED_REQUEST_STATUSES) : null);
}

export function openFeatureRequestModal(request) {
  const r = request || {};
  const mentor = isMentor();
  const editable = !request || mentor || request.created_by === state.user.id;
  const title = h('input', { type: 'text', value: r.title || '', maxlength: 120, disabled: !editable, placeholder: 'e.g. Auto selector on the dashboard' });
  const subsystem = h('select', { 'aria-label': 'Subsystem', disabled: !editable }, h('option', { value: '' }, 'None'),
    subsystemOptions([r.subsystem]).map((n) => h('option', { value: n, selected: r.subsystem === n }, n)));
  const requestedBy = h('input', { type: 'text', value: r.requested_by || state.user.display_name, maxlength: 60, disabled: !editable, placeholder: 'A person or group, e.g. Drive team' });
  const description = h('textarea', { rows: 5, disabled: !editable, placeholder: 'What should it do, and why would it help?' }, r.description || '');
  const status = h('select', { 'aria-label': 'Status', disabled: !mentor },
    state.software.requestStatuses.map((s) => h('option', { value: s.key, selected: (r.status || 'new') === s.key }, s.name)));
  const task = r.task_id ? state.softwareTasks.find((t) => t.id === r.task_id) : null;

  const save = async () => {
    const body = { title: title.value, subsystem: subsystem.value, requested_by: requestedBy.value, description: description.value };
    if (mentor) body.status = status.value;
    const saved = await attempt(() => (request ? api('PATCH', `/api/feature-requests/${request.id}`, body) : api('POST', '/api/feature-requests', body)),
      request ? 'Saved' : 'Request sent to the software team');
    if (!saved) return;
    if (!request && saved.id) markNew(`request-${saved.id}`);
    closeModal();
    refresh();
  };

  openModal(request ? 'Feature request' : 'Request a feature', h('div', { class: 'form' },
    field('Title', title, 'full'),
    field('Subsystem', subsystem), field('Requested by', requestedBy),
    field('Description', description, 'full'),
    request ? field('Status', status) : null,
    request && !mentor ? h('p', { class: 'note' }, 'Mentors set the status.') : null,
    task ? h('p', { class: 'full note' }, 'On the software board as ',
      h('button', { type: 'button', class: 'linkish', onclick: () => openSoftwareTaskModal(task) }, `#${task.number} ${task.title}`),
      ` (${nameOf(stages(), task.stage)}).`) : null), [
    request && canDelete(request) ? h('button', { class: 'btn danger', onclick: async () => {
      if (!confirm(`Delete the request "${request.title}"? You can undo this right after with Ctrl+Z (⌘Z on a Mac).`)) return;
      const ok = await attempt(() => api('DELETE', `/api/feature-requests/${request.id}`), 'Request deleted');
      if (!ok) return;
      closeModal();
      refresh();
    } }, 'Delete') : null,
    h('span', { class: 'grow' }),
    request && mentor && !task ? h('button', { class: 'btn', title: 'Accept it and add a Feature task to the Backlog', onclick: async () => {
      const made = await attempt(() => api('POST', `/api/feature-requests/${request.id}/task`));
      if (!made) return;
      closeModal();
      toast(`Accepted: task #${made.task.number} is in the Backlog`);
      refresh();
    } }, 'Add to board') : null,
    h('button', { class: 'btn', onclick: closeModal }, editable ? 'Cancel' : 'Close'),
    editable ? h('button', { class: 'btn primary', onclick: save }, request ? 'Save' : 'Send request') : null,
  ], 'narrow wide-form');
  if (!request) title.focus();
}

// ---------------------------------------------------------------------------
// My tasks (software side)

const MY_STAGE_ORDER = [
  ['progress', 'Working on'],
  ['review', 'In code review'],
  ['testing', 'Robot testing'],
  ['todo', 'Up next'],
  ['backlog', 'Backlog'],
];

// One task. Wide screens: subsystem, type, branch and pull request in columns, with the card's note under the title.
function myRow(t) {
  return pageRow({
    anim: `software-${t.id}`,
    title: [h('span', { class: 'sw-num' }, `#${t.number}`), ' ', t.title, priorityTag(t, { inline: true })],
    wide: t.note,
    narrow: [t.subsystem, nameOf(state.software.workTypes, t.work_type), branchLink(t), prLink(t, `PR #${t.pr_number}`), t.note],
    cells: [
      t.subsystem,
      nameOf(state.software.workTypes, t.work_type),
      branchLink(t),
      t.pr_number ? h('span', { class: 'sw-code' }, prLink(t), prBadge(t)) : null,
    ],
    pill: stagePill(t.stage),
    onOpen: () => openSoftwareTaskModal(t),
  });
}

const mySection = (title, rows) => pageSection(title, rows, myRow);

export function renderSoftwareMyTasks() {
  const mine = softwareMyTasks(state.softwareTasks, state.user.id);
  const showDone = prefs.get('swMyTasksShowDone', false);
  const open = Object.values(mine.byStage).reduce((n, list) => n + list.length, 0);
  const toolbar = h('div', { class: 'toolbar' },
    h('h2', { class: 'page-title' }, 'My Tasks'),
    h('div', { class: 'grow' }),
    mine.done.length ? h('label', { class: 'check-label' },
      h('input', { type: 'checkbox', checked: showDone, onchange: (e) => { prefs.set('swMyTasksShowDone', e.target.checked); render(); } }),
      'Show done') : null);
  const stats = h('div', { class: 'stats' },
    stat('Working on', mine.byStage.progress?.length || 0),
    stat('Reviews for you', mine.reviews.length, mine.reviews.length ? 'attn' : ''),
    stat('Up next', (mine.byStage.todo?.length || 0) + (mine.byStage.backlog?.length || 0)),
    stat('Done', mine.done.length));

  if (!open && !mine.reviews.length && !mine.done.length) {
    return h('div', { class: 'mytasks mytasks-sw' }, toolbar, h('div', { class: 'empty' },
      'Nothing assigned to you on the software board yet. Open a task and add yourself under "Assigned to", or ask a mentor for a starter task.'));
  }
  return h('div', { class: 'mytasks mytasks-sw' }, toolbar, stats,
    open || mine.reviews.length || showDone ? myTasksHead(['Task', 'Subsystem', 'Type', 'Branch', 'Pull request', 'Stage']) : null,
    mySection('Reviews waiting on you', mine.reviews),
    MY_STAGE_ORDER.map(([key, label]) => mySection(label, mine.byStage[key])),
    showDone ? mySection('Done', mine.done) : null);
}
