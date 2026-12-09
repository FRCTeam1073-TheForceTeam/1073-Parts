// Upgrading a database from when a software task had one assignee and one reviewer (software_tasks.assigned_to and
// .reviewer): each moves into software_task_assignees / software_task_reviewers, once, and the old columns are cleared.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

let dir;
let db;
const dbModule = new URL('../../server/db.js', import.meta.url).href;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-assignees-'));
  // Build a current database in another process, then take it back to the one-assignee layout.
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `const { db } = await import(${JSON.stringify(dbModule)}); db.close();`],
    { env: { ...process.env, DATA_DIR: dir } });
  const old = new DatabaseSync(path.join(dir, 'parts.db'));
  old.exec(`
    DROP TABLE software_task_assignees;
    DROP TABLE software_task_reviewers;
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (5, 'maya', 'Maya', 'x', 'student');
    INSERT INTO users (id, username, display_name, password_hash, role) VALUES (6, 'mo', 'Mo', 'x', 'mentor');
    INSERT INTO software_tasks (id, project_id, number, title, assigned_to, reviewer, pr_number) VALUES
      (1, (SELECT id FROM projects LIMIT 1), 1, 'Assigned', 5, 6, 12),
      (2, (SELECT id FROM projects LIMIT 1), 2, 'Nobody', NULL, NULL, NULL);
  `);
  old.close();
  process.env.DATA_DIR = dir;
  ({ db } = await import('../../server/db.js'));
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('each task keeps its old assignee', () => {
  const rows = db.prepare('SELECT task_id, user_id FROM software_task_assignees ORDER BY task_id').all();
  assert.deepEqual(rows.map((r) => [r.task_id, r.user_id]), [[1, 5]]);
});

test('the old single-assignee column is cleared so it cannot drift', () => {
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM software_tasks WHERE assigned_to IS NOT NULL').get().n, 0);
});

test('each task keeps its old reviewer', () => {
  const rows = db.prepare('SELECT task_id, user_id FROM software_task_reviewers ORDER BY task_id').all();
  assert.deepEqual(rows.map((r) => [r.task_id, r.user_id]), [[1, 6]]);
});

test('the old single-reviewer column is cleared too', () => {
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM software_tasks WHERE reviewer IS NOT NULL').get().n, 0);
});
