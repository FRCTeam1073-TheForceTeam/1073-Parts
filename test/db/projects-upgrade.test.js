// Upgrading a database from before projects existed: everything moves into a first project named after the old
// season, keeping its budget, and mechanism names stop having to be unique across the whole team.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let dir;
let db;

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'parts-upgrade-'));
  // The tables as they were before projects, with a little data in them.
  const old = new DatabaseSync(path.join(dir, 'parts.db'));
  old.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE mechanisms (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, color TEXT NOT NULL DEFAULT '#64748b', sort INTEGER NOT NULL DEFAULT 0, budget_cents INTEGER);
    CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, supplier TEXT, quantity INTEGER NOT NULL DEFAULT 1,
      mechanism_id INTEGER REFERENCES mechanisms(id) ON DELETE SET NULL, status TEXT NOT NULL DEFAULT 'needed', created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE inventory (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT, supplier TEXT, sku TEXT, url TEXT,
      image TEXT, product_id TEXT, variant_id TEXT, variant_title TEXT, unit_price_cents INTEGER, quantity INTEGER NOT NULL DEFAULT 0,
      location TEXT, mechanism_id INTEGER REFERENCES mechanisms(id) ON DELETE SET NULL, notes TEXT, updated_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO mechanisms (id, name, color, sort, budget_cents) VALUES (7, 'Intake', '#16a34a', 0, 12000), (9, 'Drive', '#2563eb', 1, NULL);
    INSERT INTO orders (name, mechanism_id) VALUES ('Roller', 7);
    INSERT INTO inventory (name, quantity, mechanism_id) VALUES ('Bearing', 4, 9);
    INSERT INTO settings (key, value) VALUES ('season_name', '2026 Reefscape'), ('season_budget_cents', '450000');
  `);
  old.close();
  process.env.DATA_DIR = dir;
  ({ db } = await import('../../server/db.js'));
});

after(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('the first project takes the old season name and budget', () => {
  const projects = db.prepare('SELECT * FROM projects').all();
  assert.equal(projects.length, 1);
  assert.equal(projects[0].name, '2026 Reefscape');
  assert.equal(projects[0].budget_cents, 450000);
});

test('existing orders and mechanisms are put in the first project', () => {
  const { id } = db.prepare('SELECT id FROM projects').get();
  assert.deepEqual(db.prepare('SELECT DISTINCT project_id FROM orders').all().map((r) => r.project_id), [id]);
  assert.deepEqual(db.prepare('SELECT DISTINCT project_id FROM mechanisms').all().map((r) => r.project_id), [id]);
});

test('mechanisms keep their ids, budgets and links from orders and inventory', () => {
  assert.equal(db.prepare('SELECT budget_cents FROM mechanisms WHERE id = 7').get().budget_cents, 12000);
  assert.equal(db.prepare("SELECT mechanism_id FROM orders WHERE name = 'Roller'").get().mechanism_id, 7);
  assert.equal(db.prepare("SELECT mechanism_id FROM inventory WHERE name = 'Bearing'").get().mechanism_id, 9);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('after the upgrade another project can have a mechanism with the same name', () => {
  const second = db.prepare("INSERT INTO projects (name, sort) VALUES ('2027 Robot', 1)").run().lastInsertRowid;
  db.prepare("INSERT INTO mechanisms (name, project_id) VALUES ('Intake', ?)").run(second);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM mechanisms WHERE name = 'Intake'").get().n, 2);
  const first = db.prepare('SELECT id FROM projects ORDER BY id LIMIT 1').get().id;
  assert.throws(() => db.prepare("INSERT INTO mechanisms (name, project_id) VALUES ('Intake', ?)").run(first), /UNIQUE/);
});

test('deleting a mechanism still clears it from orders after the table was rebuilt', () => {
  db.prepare('DELETE FROM mechanisms WHERE id = 7').run();
  assert.equal(db.prepare("SELECT mechanism_id FROM orders WHERE name = 'Roller'").get().mechanism_id, null);
});
