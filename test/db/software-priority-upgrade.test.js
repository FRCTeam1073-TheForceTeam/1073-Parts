// Upgrading a database from before software tasks had a priority: the column is added and every task is Normal.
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-priority-'));
  // Build a current database in another process, then take it back to the layout without a priority.
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', `const { db } = await import(${JSON.stringify(dbModule)}); db.close();`],
    { env: { ...process.env, DATA_DIR: dir } });
  const old = new DatabaseSync(path.join(dir, 'parts.db'));
  old.exec(`
    ALTER TABLE software_tasks DROP COLUMN priority;
    INSERT INTO software_tasks (id, project_id, number, title) VALUES (1, (SELECT id FROM projects LIMIT 1), 1, 'Older task');
  `);
  old.close();
  process.env.DATA_DIR = dir;
  ({ db } = await import('../../server/db.js'));
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('an older task comes back as Normal priority', () => {
  assert.equal(db.prepare('SELECT priority FROM software_tasks WHERE id = 1').get().priority, 'normal');
});

test('a task added after the upgrade is Normal unless told otherwise', () => {
  db.prepare("INSERT INTO software_tasks (project_id, number, title) VALUES ((SELECT id FROM projects LIMIT 1), 2, 'New')").run();
  assert.equal(db.prepare('SELECT priority FROM software_tasks WHERE number = 2').get().priority, 'normal');
});
