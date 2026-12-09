// Software settings: renaming and recoloring the software board's stages, and the main branch name. The pure rules
// in server/logic.js, the settings and meta routes against an in-memory store, and the pull request line.
import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  softwareStageOverrides, softwareStagesFrom, mainBranchName, buildSettingsPatch, SOFTWARE_STAGES,
} from '../../server/logic.js';
import { prSummary } from '../../public/js/software.js';
import { startHarness } from './helpers/app-harness.js';

const student = { id: 1, username: 'sam', display_name: 'Sam Student', role: 'student', password_hash: 'x' };
const mentor = { id: 3, username: 'mo', display_name: 'Mo Mentor', role: 'mentor', password_hash: 'x' };
const badRequest = (message) => ({ status: 400, message });

describe('software stage names and colors', () => {
  it('keeps a renamed and recolored stage', () => {
    assert.deepEqual(softwareStageOverrides({ review: { name: ' Peer review ', color: '#3B82F6' } }), { review: { name: 'Peer review', color: '#3b82f6' } });
  });

  it('reads the saved JSON form', () => {
    assert.deepEqual(softwareStageOverrides('{"done":{"name":"Shipped","color":"#22c55e"}}'), { done: { name: 'Shipped', color: '#22c55e' } });
  });

  it('drops stages left at their built-in name and color', () => {
    const all = Object.fromEntries(SOFTWARE_STAGES.map((s) => [s.key, { name: s.name, color: s.color }]));
    all.todo.name = 'Up next';
    assert.deepEqual(softwareStageOverrides(all), { todo: { name: 'Up next', color: '#ef4444' } });
  });

  it('treats nothing as no changes', () => {
    assert.deepEqual(softwareStageOverrides(''), {});
    assert.deepEqual(softwareStageOverrides(null), {});
  });

  it('refuses a stage that does not exist', () => {
    assert.throws(() => softwareStageOverrides({ deploy: { name: 'Deploy' } }), badRequest('Unknown stage'));
  });

  it('refuses a blank or overly long stage name', () => {
    assert.throws(() => softwareStageOverrides({ todo: { name: '  ' } }), badRequest('Every stage needs a name'));
    assert.throws(() => softwareStageOverrides({ todo: { name: 'x'.repeat(31) } }), badRequest('Keep stage names to 30 characters'));
  });

  it('refuses a color that is not a hex color', () => {
    assert.throws(() => softwareStageOverrides({ todo: { color: 'red' } }), badRequest('Pick a color like #22c55e'));
  });

  it('refuses something that is not a list of stages', () => {
    assert.throws(() => softwareStageOverrides('not json'), badRequest('Stage changes must be a list of names and colors'));
    assert.throws(() => softwareStageOverrides([1]), badRequest('Stage changes must be a list of names and colors'));
  });

  it('applies saved names and colors to the board stages, keeping their order and keys', () => {
    const stages = softwareStagesFrom('{"review":{"name":"Peer review","color":"#3b82f6"}}');
    assert.deepEqual(stages.map((s) => s.key), SOFTWARE_STAGES.map((s) => s.key));
    assert.deepEqual(stages.find((s) => s.key === 'review'), { key: 'review', name: 'Peer review', color: '#3b82f6' });
  });

  it('ignores a damaged saved value instead of breaking the board', () => {
    assert.deepEqual(softwareStagesFrom('{oops'), SOFTWARE_STAGES);
    assert.deepEqual(softwareStagesFrom('{"nope":{}}'), SOFTWARE_STAGES);
  });
});

describe('main branch name', () => {
  it('keeps a valid branch name', () => {
    assert.equal(mainBranchName(' develop '), 'develop');
  });

  it('goes back to main when left blank', () => {
    assert.equal(mainBranchName(''), 'main');
  });

  it('refuses a name git would not accept', () => {
    assert.throws(() => mainBranchName('my branch'), badRequest('Branch names can only use letters, numbers and . _ / -'));
  });

  it('names the main branch in the line under a merged pull request', () => {
    assert.equal(prSummary({ pr_number: 4, pr_state: 'merged' }, { mainBranch: 'develop' }), 'Merged into develop');
    assert.equal(prSummary({ pr_number: 4, pr_state: 'merged' }), 'Merged into main');
  });
});

describe('settings patch', () => {
  it('stores stage changes as JSON, and no changes as blank', () => {
    assert.equal(buildSettingsPatch({ software_stages: { done: { name: 'Shipped' } } }).software_stages, '{"done":{"name":"Shipped","color":"#22c55e"}}');
    assert.equal(buildSettingsPatch({ software_stages: '' }).software_stages, '');
  });

  it('passes other settings through unchanged', () => {
    assert.deepEqual(buildSettingsPatch({ require_approval: '1' }), { require_approval: '1' });
  });
});

describe('software settings routes', () => {
  let app;
  after(() => app?.close());
  const start = async () => {
    await app?.close();
    app = await startHarness({ storeOptions: { users: [student, mentor] } });
  };

  it('a mentor renames a stage and the board gets the new name', async () => {
    await start();
    const saved = await app.call('PUT', '/api/settings', { user: mentor, body: { software_stages: { review: { name: 'Peer review', color: '#3b82f6' } } } });
    assert.equal(saved.status, 200);
    const meta = await app.call('GET', '/api/meta', { user: student });
    assert.equal(meta.json.software.stages.find((s) => s.key === 'review').name, 'Peer review');
  });

  it('a student cannot change the software stages', async () => {
    await start();
    const res = await app.call('PUT', '/api/settings', { user: student, body: { software_stages: { review: { name: 'Mine' } } } });
    assert.equal(res.status, 403);
  });

  it('refuses a bad stage change with a 400 and saves nothing', async () => {
    await start();
    const res = await app.call('PUT', '/api/settings', { user: mentor, body: { software_main_branch: 'dev', software_stages: { todo: { color: 'blue' } } } });
    assert.equal(res.status, 400);
    assert.equal(res.json.error, 'Pick a color like #22c55e');
    assert.equal(app.state.calls.some((c) => c.op === 'saveSettings'), false);
  });

  it('saves the main branch, and a blank one goes back to main', async () => {
    await start();
    assert.equal((await app.call('PUT', '/api/settings', { user: mentor, body: { software_main_branch: 'develop' } })).json.software_main_branch, 'develop');
    assert.equal((await app.call('PUT', '/api/settings', { user: mentor, body: { software_main_branch: '' } })).json.software_main_branch, 'main');
  });
});
