// Browser helpers for the software board: branch names, stage steps, stats, filters, sorting, PR text and pairing.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  slug, suggestedBranch, stageStep, softwareStats, filterSoftwareTasks, sortSoftwareTasks, prSummary, mySoftwareTasks, isDone,
} from '../../public/js/software.js';
import { pairedProject } from '../../public/js/core.js';

const stages = [{ id: 1, name: 'To-do' }, { id: 2, name: 'In progress' }, { id: 3, name: 'Code review' }, { id: 4, name: 'Robot testing' }, { id: 5, name: 'Done' }];
const task = (over) => ({ id: 1, number: 1, title: 't', work_type: 'Feature', stage_id: 1, sort: 1, assigned_to: null, ...over });

describe('branch names', () => {
  it('turns a title into lowercase words joined by dashes', () => {
    assert.equal(slug('Show battery voltage!'), 'show-battery-voltage');
    assert.equal(slug('  Café  PID -- tuning '), 'cafe-pid-tuning');
  });
  it('cuts a long title at a word', () => {
    assert.equal(slug('aaaa bbbb cccc dddd', 12), 'aaaa-bbbb');
  });
  it('starts the suggested branch with the task number', () => {
    assert.equal(suggestedBranch({ number: 17, title: 'Vision pose' }), '17-vision-pose');
    assert.equal(suggestedBranch({ number: 4, title: '!!!' }), '4');
  });
});

describe('stages', () => {
  it('counts the Backlog as step 0', () => assert.deepEqual(stageStep(task({ stage_id: null }), stages), { step: 0, total: 5, name: 'Backlog' }));
  it('numbers stages from 1', () => assert.deepEqual(stageStep(task({ stage_id: 3 }), stages), { step: 3, total: 5, name: 'Code review' }));
  it('treats only the last stage as done', () => {
    assert.equal(isDone(task({ stage_id: 5 }), stages), true);
    assert.equal(isDone(task({ stage_id: null }), stages), false);
  });
});

describe('softwareStats', () => {
  it('counts open tasks, review, robot testing and open bugs', () => {
    const tasks = [
      task({ id: 1, stage_id: 3 }), task({ id: 2, stage_id: 4 }), task({ id: 3, stage_id: null, work_type: 'Bug' }),
      task({ id: 4, stage_id: 5, work_type: 'Bug' }),
    ];
    assert.deepEqual(softwareStats(tasks, stages), { open: 3, review: 1, robot: 1, bugs: 1 });
  });
});

describe('filterSoftwareTasks', () => {
  const tasks = [
    task({ id: 1, number: 14, title: 'Vision pose', subsystem_id: 20, assigned_to: 7 }),
    task({ id: 2, number: 2, title: 'Auto path', work_type: 'Bug', branch: 'auto/fix' }),
  ];
  const ids = (f, links) => filterSoftwareTasks(tasks, f, 7, links).map((t) => t.id);
  it('finds by #number or text', () => {
    assert.deepEqual(ids({ query: '#14' }), [1]);
    assert.deepEqual(ids({ query: 'auto/' }), [2]);
  });
  it('finds by the branch GitHub linked', () => assert.deepEqual(ids({ query: '14-vision' }, { 1: { branch: '14-vision' } }), [1]));
  it('filters by subsystem, person and work type', () => {
    assert.deepEqual(ids({ subsystem: '20' }), [1]);
    assert.deepEqual(ids({ subsystem: 'none' }), [2]);
    assert.deepEqual(ids({ person: 'me' }), [1]);
    assert.deepEqual(ids({ person: 'nobody' }), [2]);
    assert.deepEqual(ids({ type: 'Bug' }), [2]);
  });
});

describe('sortSoftwareTasks', () => {
  const tasks = [task({ id: 1, number: 9, sort: 2, updated_at: '2026-01-01' }), task({ id: 2, number: 3, sort: 1, updated_at: '2026-02-01' })];
  it('sorts by board order, number or last change', () => {
    assert.deepEqual(sortSoftwareTasks(tasks, 'board').map((t) => t.id), [2, 1]);
    assert.deepEqual(sortSoftwareTasks(tasks, 'number').map((t) => t.id), [2, 1]);
    assert.deepEqual(sortSoftwareTasks(tasks, 'updated').map((t) => t.id), [2, 1]);
    assert.deepEqual(sortSoftwareTasks([tasks[1], tasks[0]], 'nope').map((t) => t.id), [2, 1]);
  });
});

describe('prSummary', () => {
  it('is null without a pull request', () => assert.equal(prSummary({ pr: null }), null));
  it('describes an open pull request by its checks and review', () => {
    assert.deepEqual(prSummary({ pr: { state: 'open', checks: 'passing', review: 'needs reviewer' } }), { label: 'Open', state: 'open', detail: 'Checks passing · needs reviewer' });
  });
  it('leaves review out of a draft', () => {
    assert.equal(prSummary({ pr: { state: 'draft', checks: 'pending', review: 'needs reviewer' } }).detail, 'Checks running');
  });
  it('says where a merged one went', () => {
    assert.deepEqual(prSummary({ pr: { state: 'merged', base: 'main' } }), { label: 'Merged', state: 'merged', detail: 'Merged into main' });
  });
});

describe('mySoftwareTasks', () => {
  it('lists my open tasks furthest along first, and my done ones apart', () => {
    const tasks = [task({ id: 1, stage_id: 1, assigned_to: 7 }), task({ id: 2, stage_id: 3, assigned_to: 7 }), task({ id: 3, stage_id: 5, assigned_to: 7 }), task({ id: 4, assigned_to: 8 })];
    const mine = mySoftwareTasks(tasks, stages, 7);
    assert.deepEqual(mine.open.map((t) => t.id), [2, 1]);
    assert.deepEqual(mine.done.map((t) => t.id), [3]);
  });
});

describe('pairedProject', () => {
  const projects = [
    { id: 1, type: 'em' }, { id: 2, type: 'software', linked_project_id: 1 }, { id: 3, type: 'software', linked_project_id: 1, archived: 1 },
    { id: 4, type: 'em' },
  ];
  it('takes a software project to its EM project', () => assert.equal(pairedProject(projects[1], projects).id, 1));
  it('takes an EM project to the open software project paired with it', () => assert.equal(pairedProject(projects[0], projects).id, 2));
  it('is null when there is no pair', () => {
    assert.equal(pairedProject(projects[3], projects), null);
    assert.equal(pairedProject(null, projects), null);
  });
});
