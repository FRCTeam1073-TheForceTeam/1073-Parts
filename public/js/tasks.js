// My tasks tab: the checklist tasks on the board's custom parts that are assigned to you, in the open project.
import { h, api, attempt, plural, prefs, state, mechById, render, stat } from './core.js';
import { openCustomPartModal } from './custom-modal.js';
import { stageOf, today } from './board.js';

// Sort and group one person's tasks. Each entry is { task, part, stage, stageIndex, partStageIndex }.
//   now:     not done, for the stage the part is in now (what to work on)
//   later:   not done, for a stage the part hasn't reached yet
//   behind:  not done, for a stage the part has already moved past (easy to forget)
//   done:    checked off, most recently done first
// Within a group: soonest part due date first (undated last), then board stage, then board order.
export function myTasks(parts, columns, userId) {
  const index = new Map(columns.map((c, i) => [c.id, i]));
  const at = (id) => index.get(id) ?? 0;
  const entries = [];
  for (const part of parts) {
    for (const task of part.tasks || []) {
      if (task.assigned_to !== userId) continue;
      const stage = stageOf(task, columns);
      entries.push({ task, part, stage, stageIndex: at(stage), partStageIndex: at(stageOf(part, columns)) });
    }
  }
  const due = (e) => (e.part.due_date ? Date.parse(e.part.due_date) : Infinity);
  const byUrgency = (a, b) => due(a) - due(b) || a.stageIndex - b.stageIndex || a.part.sort - b.part.sort || a.task.sort - b.task.sort;
  const open = entries.filter((e) => !e.task.done);
  return {
    now: open.filter((e) => e.stageIndex === e.partStageIndex).sort(byUrgency),
    later: open.filter((e) => e.stageIndex > e.partStageIndex).sort(byUrgency),
    behind: open.filter((e) => e.stageIndex < e.partStageIndex).sort(byUrgency),
    done: entries.filter((e) => e.task.done).sort((a, b) => String(b.task.done_at || '').localeCompare(String(a.task.done_at || ''))),
  };
}

async function toggle(entry, done) {
  const saved = await attempt(() => api('PATCH', `/api/tasks/${entry.task.id}`, { done }), done ? 'Task done' : 'Task reopened');
  if (saved) Object.assign(entry.task, saved);
  render();
}

// One task. On a wide screen the part, stage and process sit in columns under the page's header; on a narrow one
// they're hidden and the one-line summary under the task (.mt-narrow) shows instead.
function taskRow(entry, columns) {
  const { task, part } = entry;
  const m = mechById(part.mechanism_id);
  const stage = columns.find((c) => c.id === entry.stage);
  const overdue = !task.done && part.due_date && part.due_date < today();
  const partLink = () => h('button', { type: 'button', class: 'linkish mytask-part', title: 'Open this part', onclick: () => openCustomPartModal(part) }, part.name);
  return h('li', { class: 'mytask' + (task.done ? ' done' : '') },
    h('input', { type: 'checkbox', checked: !!task.done, 'aria-label': `Done: ${task.text}`, onchange: (e) => toggle(entry, e.target.checked) }),
    h('div', { class: 'mytask-main' },
      h('div', { class: 'mytask-text' }, task.text),
      h('div', { class: 'mytask-meta mt-narrow' },
        m ? h('span', { class: 'dot', style: { background: m.color }, title: m.name }) : null,
        partLink(),
        h('span', {}, stage?.name || ''),
        part.process ? h('span', {}, part.process) : null)),
    h('span', { class: 'mt-cell mt-part' }, m ? h('span', { class: 'dot', style: { background: m.color }, title: m.name }) : null, partLink()),
    h('span', { class: 'mt-cell' }, stage ? [h('span', { class: 'dot', style: { background: stage.color } }), stage.name] : '—'),
    h('span', { class: `mt-cell${part.process ? '' : ' none'}` }, part.process || '—'),
    part.due_date ? h('span', { class: 'mytask-due' + (overdue ? ' overdue' : '') },
      `${overdue ? 'Overdue · ' : 'Due '}${new Date(part.due_date + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`)
      : h('span', { class: 'mytask-due none' }, '—'));
}

// Column labels for taskRow(), shown once above the sections on a wide screen.
export function myTasksHead(labels) {
  return h('div', { class: 'mytasks-cols', 'aria-hidden': 'true' }, labels.map((l) => h('span', {}, l)));
}

function section(title, hint, entries, columns) {
  if (!entries.length) return null;
  return h('section', { class: 'mytasks-section' },
    h('div', { class: 'mytasks-head' }, h('h3', {}, title), h('span', { class: 'meta' }, String(entries.length)), hint ? h('span', { class: 'note' }, hint) : null),
    h('ul', { class: 'mytasks-list' }, entries.map((e) => taskRow(e, columns))));
}

export function renderMyTasks() {
  const columns = state.columns;
  const groups = myTasks(state.customParts, columns, state.user.id);
  const showDone = prefs.get('myTasksShowDone', false);
  const overdue = groups.now.concat(groups.behind, groups.later).filter((e) => e.part.due_date && e.part.due_date < today()).length;
  const open = groups.now.length + groups.later.length + groups.behind.length;

  const stats = h('div', { class: 'stats' },
    stat('To do now', groups.now.length),
    stat('Coming up', groups.later.length),
    stat('Overdue', overdue, overdue ? 'bad' : ''),
    stat('Done', groups.done.length));

  const toolbar = h('div', { class: 'toolbar' },
    h('h2', { class: 'page-title' }, 'My Tasks'),
    h('div', { class: 'grow' }),
    groups.done.length ? h('label', { class: 'check-label' },
      h('input', { type: 'checkbox', checked: showDone, onchange: (e) => { prefs.set('myTasksShowDone', e.target.checked); render(); } }),
      'Show done') : null);

  if (!open && !groups.done.length) {
    return h('div', { class: 'mytasks mytasks-mech' }, toolbar, h('div', { class: 'empty' },
      'Nothing assigned to you yet. Tasks are added in a custom part\'s checklist on the Board; pick a person next to a task to assign it.'));
  }
  return h('div', { class: 'mytasks mytasks-mech' }, toolbar, stats,
    open ? null : h('div', { class: 'empty' }, `All caught up: ${plural(groups.done.length, 'task')} done.`),
    open || showDone ? myTasksHead(['', 'Task', 'Part', 'Stage', 'Process', 'Due']) : null,
    section('Now', 'For the stage each part is in', groups.now, columns),
    section('Earlier stages', 'Still open, but the part has moved on', groups.behind, columns),
    section('Coming up', 'For stages the part hasn\'t reached yet', groups.later, columns),
    showDone ? section('Done', null, groups.done, columns) : null);
}
