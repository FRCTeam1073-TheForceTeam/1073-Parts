// Upgrading a database from before project types: every existing project becomes an EM project.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let dir;
let db;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-types-'));
  // The projects table as it was before types, with two projects in it.
  const old = new DatabaseSync(path.join(dir, 'parts.db'));
  old.exec(`
    CREATE TABLE projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, budget_cents INTEGER,
      archived INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    INSERT INTO projects (name, sort) VALUES ('2026 Robot', 0), ('2025 Robot', 1);
  `);
  old.close();
  process.env.DATA_DIR = dir;
  ({ db } = await import('../../server/db.js'));
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('existing projects become EM projects', () => {
  assert.deepEqual(db.prepare('SELECT name, type FROM projects ORDER BY sort').all().map((r) => ({ ...r })), [
    { name: '2026 Robot', type: 'em' },
    { name: '2025 Robot', type: 'em' },
  ]);
});

test('a project added without a type is EM', () => {
  db.prepare("INSERT INTO projects (name, sort) VALUES ('2027 Robot', 2)").run();
  assert.equal(db.prepare("SELECT type FROM projects WHERE name = '2027 Robot'").get().type, 'em');
});
