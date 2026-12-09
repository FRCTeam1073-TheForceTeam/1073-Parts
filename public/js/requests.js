// Bugs and Feature Requests tabs of a software project. Anyone files one; either can become a task on the board,
// and closes on its own when that task reaches Done.
import {
  h, api, attempt, toast, state, render, refresh, seg, stat, rerenderKeepingFocus, isMentor, personName,
  mechById, openModal, closeModal, field,
} from './core.js';
import { openSoftwareTaskModal, stageStep } from './software.js';

// ---------------------------------------------------------------------------
// Pure helpers (unit tested)

export const KIND_TEXT = {
  bug: { tab: 'Bugs', one: 'bug', add: '+ Report a bug', title: 'Report a bug', empty: 'No bugs reported. Found something broken? Click "+ Report a bug".' },
  feature: { tab: 'Feature Requests', one: 'feature request', add: '+ Request a feature', title: 'Request a feature', empty: 'No feature requests yet. Have an idea for the robot code or the dashboard? Click "+ Request a feature".' },
};
const CLOSED = { bug: ['Fixed', "Won't fix"], feature: ['Done', 'Declined'] };
export const isOpenRequest = (r) => !CLOSED[r.kind]?.includes(r.status);
const SEVERITY_RANK = { Critical: 0, High: 1, Medium: 2, Low: 3 };

// The requests the tab shows: one kind, filtered by open/closed, subsystem and search, most urgent first.
export function filterRequests(requests, kind, { show = 'open', subsystem = '', query = '' } = {}) {
  const q = query.trim().toLowerCase();
  return requests
    .filter((r) => r.kind === kind)
    .filter((r) => show === 'all' || (show === 'open') === isOpenRequest(r))
    .filter((r) => !subsystem || String(r.subsystem_id ?? 'none') === subsystem)
    .filter((r) => !q || [r.title, r.description].some((f) => (f || '').toLowerCase().includes(q)))
    .sort((a, b) => (kind === 'bug' ? (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) : 0)
      || String(b.created_at || '').localeCompare(String(a.created_at || '')) || b.id - a.id);
}

// Numbers over each tab.
export function requestStats(requests, kind) {
  const mine = requests.filter((r) => r.kind === kind);
  const open = mine.filter(isOpenRequest);
  return kind === 'bug'
    ? { open: open.length, urgent: open.filter((r) => ['Critical', 'High'].includes(r.severity)).length, onBoard: open.filter((r) => r.task_id).length, closed: mine.length - open.length }
    : { new: open.filter((r) => r.status === 'New').length, review: open.filter((r) => r.status === 'Under review').length, accepted: open.filter((r) => r.status === 'Accepted').length, closed: mine.length - open.length };
}

const statusClass = (s) => `req-status st-${String(s).toLowerCase().replace(/[^a-z]+/g, '-')}`;
const sevClass = (s) => `req-sev sev-${String(s || '').toLowerCase()}`;
// Who asked: the group or person typed in, else whoever filed it.
export const askedBy = (r, nameOf = personName) => r.requester || nameOf(r.requested_by) || 'someone';
const shortDate = (d) => (d ? new Date(d.replace(' ', 'T') + 'Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '');

// ---------------------------------------------------------------------------

function ui(kind) {
  const u = state.ui;
  u.reqShow ??= {};
  u.reqShow[kind] ??= 'open';
  u.reqSubsystem ??= {};
  u.reqQuery ??= {};
  return { show: u.reqShow[kind], subsystem: u.reqSubsystem[kind] || '', query: u.reqQuery[kind] || '' };
}

async function makeTask(r) {
  const res = await attempt(() => api('POST', `/api/software-requests/${r.id}/task`));
  if (!res) return;
  toast(`Added #${res.task.number} to the board`);
  await refresh();
}

function taskChip(r) {
  const task = r.task_id ? state.softwareTasks.find((t) => t.id === r.task_id) : null;
  if (!task) return null;
  return h('button', { type: 'button', class: 'linkish req-task', title: 'Open the task', onclick: (e) => { e.stopPropagation(); openSoftwareTaskModal(task); } },
    `#${task.number} · ${stageStep(task, state.softwareStages).name}`);
}

function row(r) {
  const sub = mechById(r.subsystem_id);
  const task = taskChip(r);
  return h('li', { class: 'req-row' + (isOpenRequest(r) ? '' : ' closed'), tabindex: 0, onclick: () => openRequestModal(r.kind, r),
    onkeydown: (e) => { if (e.key === 'Enter') openRequestModal(r.kind, r); } },
  h('div', { class: 'req-main' },
    h('div', { class: 'req-title' }, r.title),
    h('div', { class: 'req-meta' },
      sub ? h('span', { class: 'ktag' }, sub.name) : null,
      h('span', {}, `${r.kind === 'bug' ? 'Reported' : 'Requested'} by ${askedBy(r)}`),
      h('span', {}, shortDate(r.created_at)))),
  r.kind === 'bug' ? h('span', { class: sevClass(r.severity) }, r.severity) : null,
  h('span', { class: statusClass(r.status) }, r.status),
  h('div', { class: 'req-action' }, task || (isOpenRequest(r)
    ? h('button', { type: 'button', class: 'btn small', onclick: (e) => { e.stopPropagation(); makeTask(r); } }, 'Make task')
    : null)),
  h('span', { class: 'req-chev', 'aria-hidden': 'true' }, '›'));
}

function renderRequests(kind) {
  const text = KIND_TEXT[kind];
  const f = ui(kind);
  const all = state.softwareRequests;
  const list = filterRequests(all, kind, f);
  const n = requestStats(all, kind);
  const stats = kind === 'bug'
    ? h('div', { class: 'stats' }, stat('Open bugs', n.open, n.open ? 'attn' : ''), stat('High or critical', n.urgent, n.urgent ? 'bad' : ''), stat('On the board', n.onBoard), stat('Fixed or closed', n.closed))
    : h('div', { class: 'stats' }, stat('New', n.new), stat('Under review', n.review), stat('Accepted', n.accepted), stat('Done or declined', n.closed));
  const set = (key, value) => { state.ui[key][kind] = value; render(); };
  const toolbar = h('div', { class: 'toolbar' },
    h('h2', { class: 'page-title' }, text.tab),
    seg([['open', 'Open'], ['closed', 'Closed'], ['all', 'All']], f.show, (v) => set('reqShow', v)),
    h('input', { type: 'search', placeholder: 'Search…', value: f.query, oninput: (e) => { state.ui.reqQuery[kind] = e.target.value; rerenderKeepingFocus(e.target); } }),
    h('select', { 'aria-label': 'Subsystem', onchange: (e) => set('reqSubsystem', e.target.value) },
      h('option', { value: '' }, 'All subsystems'),
      state.mechanisms.map((m) => h('option', { value: String(m.id), selected: f.subsystem === String(m.id) }, m.name)),
      h('option', { value: 'none', selected: f.subsystem === 'none' }, 'No subsystem')),
    h('div', { class: 'grow' }),
    h('button', { class: 'btn primary', onclick: () => openRequestModal(kind) }, text.add));
  const mine = all.filter((r) => r.kind === kind);
  const body = !mine.length ? h('div', { class: 'empty' }, text.empty)
    : !list.length ? h('div', { class: 'empty' }, `Nothing ${f.show === 'all' ? 'matches' : f.show === 'open' ? 'open matches' : 'closed matches'}.`)
      : h('ul', { class: 'req-list' }, list.map(row));
  return h('div', {}, stats, toolbar,
    h('p', { class: 'note req-hint' }, kind === 'bug'
      ? 'Click "Make task" to put a bug on the board. It is marked Fixed when that task reaches Done.'
      : 'Click "Make task" to put a request on the board. It is marked Done when that task reaches Done.'),
    body);
}

export const renderBugs = () => renderRequests('bug');
export const renderFeatures = () => renderRequests('feature');

// ---------------------------------------------------------------------------
// File or edit one

export function openRequestModal(kind, r = null) {
  const text = KIND_TEXT[kind];
  const title = h('input', { type: 'text', value: r?.title || '', maxlength: 120, placeholder: kind === 'bug' ? 'e.g. Robot drives backwards in auto' : 'e.g. Show battery voltage on the dashboard' });
  const subsystem = h('select', {},
    h('option', { value: '' }, 'No subsystem'),
    state.mechanisms.map((m) => h('option', { value: m.id, selected: m.id === r?.subsystem_id }, m.name)));
  const severity = kind === 'bug' ? h('select', {}, state.bugSeverities.map((s) => h('option', { value: s, selected: s === (r?.severity || 'Medium') }, s))) : null;
  const requester = h('input', { type: 'text', value: r?.requester || '', maxlength: 60, placeholder: `e.g. Drive team (empty: ${r ? personName(r.requested_by) || 'whoever filed it' : 'you'})` });
  const status = h('select', {}, (state.requestStatuses[kind] || []).map((s) => h('option', { value: s, selected: s === (r?.status || 'New') }, s)));
  const description = h('textarea', { rows: 5, placeholder: kind === 'bug'
    ? 'What happened, what you expected, and how to make it happen again (match, mode, buttons pressed)…'
    : 'What it should do and why it helps…' }, r?.description || '');

  const save = async () => {
    if (!title.value.trim()) return title.focus();
    const payload = {
      title: title.value, description: description.value, subsystem_id: subsystem.value ? Number(subsystem.value) : null,
      status: status.value, requester: requester.value, ...(severity ? { severity: severity.value } : {}),
    };
    const saved = await attempt(() => (r ? api('PATCH', `/api/software-requests/${r.id}`, payload) : api('POST', '/api/software-requests', { kind, ...payload })),
      r ? 'Saved' : kind === 'bug' ? 'Bug reported' : 'Feature requested');
    if (!saved) return;
    closeModal();
    refresh();
  };
  const task = r?.task_id ? state.softwareTasks.find((t) => t.id === r.task_id) : null;
  const canDelete = r && (isMentor() || r.requested_by === state.user.id);
  openModal(r ? r.title : text.title, h('div', { class: 'form' },
    field('Title', title, 'full'),
    field('Subsystem', subsystem),
    severity ? field('Severity', severity) : null,
    r ? field('Status', status) : null,
    field(kind === 'bug' ? 'Reported by' : 'Requested by', requester, r ? '' : 'full'),
    field(kind === 'bug' ? 'What happened' : 'Details', description, 'full'),
    r ? h('p', { class: 'note full' }, `Filed by ${personName(r.requested_by) || 'someone'} on ${shortDate(r.created_at)}.`,
      task ? ' On the board as ' : null,
      task ? h('button', { type: 'button', class: 'linkish', onclick: () => openSoftwareTaskModal(task) }, `#${task.number} ${task.title}`) : null) : null), [
    canDelete ? h('button', { class: 'btn danger', onclick: async () => {
      if (!confirm(`Delete "${r.title}"? This can't be undone.`)) return;
      if (await attempt(() => api('DELETE', `/api/software-requests/${r.id}`), 'Deleted')) { closeModal(); refresh(); }
    } }, 'Delete') : null,
    h('div', { class: 'grow' }),
    r && !task && isOpenRequest(r) ? h('button', { class: 'btn', onclick: async () => { closeModal(); await makeTask(r); } }, 'Make task') : null,
    h('button', { class: 'btn', onclick: closeModal }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: save }, r ? 'Save' : kind === 'bug' ? 'Report bug' : 'Send request'),
  ]);
  title.focus();
}

