import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export const dataDir = process.env.DATA_DIR || path.resolve('data');
mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(dataDir, 'parts.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS mechanisms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,             -- unique within a project (see the projects section below)
    color TEXT NOT NULL DEFAULT '#64748b',
    sort INTEGER NOT NULL DEFAULT 0
  );

  -- A part request: something the team needs to order.
  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    supplier TEXT,              -- supplier key (wcp, rev, ...) or free text
    sku TEXT,
    url TEXT,
    image TEXT,
    product_id TEXT,            -- supplier product id
    variant_id TEXT,            -- supplier variant id (used for cart building)
    variant_title TEXT,
    unit_price_cents INTEGER,
    quantity INTEGER NOT NULL DEFAULT 1,
    mechanism_id INTEGER REFERENCES mechanisms(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'needed', -- needed | ordered | arrived
    priority TEXT NOT NULL DEFAULT 'normal', -- low | normal | high | urgent
    requested_by TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    ordered_at TEXT,
    arrived_at TEXT
  );

  -- What the team already has on the shelf.
  CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    supplier TEXT,
    sku TEXT,
    url TEXT,
    image TEXT,
    product_id TEXT,
    variant_id TEXT,
    variant_title TEXT,
    unit_price_cents INTEGER,
    quantity INTEGER NOT NULL DEFAULT 0,
    location TEXT,
    mechanism_id INTEGER REFERENCES mechanisms(id) ON DELETE SET NULL,
    notes TEXT,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'student', -- admin | mentor | student
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_inventory_sku ON inventory(supplier, sku);
  CREATE INDEX IF NOT EXISTS idx_inventory_variant ON inventory(supplier, variant_id);
`);

// Add columns introduced after the first version, so existing databases keep working.
function addColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

addColumn('mechanisms', 'budget_cents', 'INTEGER');
addColumn('inventory', 'min_quantity', 'INTEGER NOT NULL DEFAULT 0');
addColumn('orders', 'created_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
addColumn('orders', 'approval', "TEXT NOT NULL DEFAULT 'approved'"); // pending | approved | rejected
addColumn('orders', 'approved_by', 'TEXT');
addColumn('orders', 'approved_at', 'TEXT');
addColumn('orders', 'rejection_reason', 'TEXT');
addColumn('orders', 'order_number', 'TEXT');
addColumn('orders', 'tracking_number', 'TEXT');
addColumn('orders', 'carrier', 'TEXT');

// Custom (made in-house) parts and the board columns they move through.
db.exec(`
  CREATE TABLE IF NOT EXISTS board_columns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#64748b',
    sort INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS custom_parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    part_number TEXT,
    cad_url TEXT,                -- Onshape (or other CAD) link
    mechanism_id INTEGER REFERENCES mechanisms(id) ON DELETE SET NULL,
    quantity INTEGER NOT NULL DEFAULT 1,
    quantity_done INTEGER NOT NULL DEFAULT 0,
    material TEXT,
    process TEXT,
    column_id INTEGER REFERENCES board_columns(id) ON DELETE SET NULL,
    sort REAL NOT NULL DEFAULT 0, -- position within its column
    priority TEXT NOT NULL DEFAULT 'normal',
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    designer INTEGER REFERENCES users(id) ON DELETE SET NULL,
    due_date TEXT,
    notes TEXT,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    started_at TEXT,
    done_at TEXT
  );
`);

// Vendors that aren't built-in suppliers (local shops, Amazon, Misumi…). Orders store the vendor's name.
db.exec(`
  CREATE TABLE IF NOT EXISTS vendors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    website TEXT,
    color TEXT NOT NULL DEFAULT '#64748b'
  );
`);

if (db.prepare('SELECT COUNT(*) AS n FROM board_columns').get().n === 0) {
  const cols = [
    ['Design', '#8b5cf6'],
    ['Ready', '#0ea5e9'],
    ['Manufacturing', '#f59e0b'],
    ['Done', '#16a34a'],
  ];
  const ins = db.prepare('INSERT INTO board_columns (name, color, sort) VALUES (?, ?, ?)');
  cols.forEach(([name, color], i) => ins.run(name, color, i));
}

const mechCount = db.prepare('SELECT COUNT(*) AS n FROM mechanisms').get().n;
if (mechCount === 0) {
  const defaults = [
    ['Drivetrain', '#2563eb'],
    ['Intake', '#16a34a'],
    ['Shooter', '#dc2626'],
    ['Turret', '#ea580c'],
    ['Elevator', '#9333ea'],
    ['Climber', '#0891b2'],
    ['Electrical', '#ca8a04'],
    ['Spares', '#64748b'],
  ];
  const ins = db.prepare('INSERT INTO mechanisms (name, color, sort) VALUES (?, ?, ?)');
  defaults.forEach(([name, color], i) => ins.run(name, color, i));
}

// ---------------------------------------------------------------------------
// Team settings (budget, approval rules)

export const SETTING_DEFAULTS = {
  season_name: String(new Date().getFullYear() + (new Date().getMonth() >= 6 ? 1 : 0)) + ' Season',
  season_budget_cents: '',
  require_approval: '0',
  approval_threshold_cents: '0', // student requests at or under this line total skip approval
  // Manufacturing processes offered on custom parts, one per line.
  processes: ['CNC router', 'Mill', 'Lathe', '3D print', 'Laser cut', 'Waterjet', 'Bandsaw / manual', 'Sheet metal bend', 'Outsourced'].join('\n'),
  // Subsystems offered on software tasks and feature requests, one per line.
  software_subsystems: ['Drivetrain', 'Intake', 'Shooter', 'Vision', 'Autonomous', 'Controls', 'Dashboard'].join('\n'),
  // Renamed or recolored software board stages, as JSON: { "review": { "name": "Code review", "color": "#eab308" } }.
  // Empty means the built-in names and colors. The stages themselves (and their order) are fixed.
  software_stages: '',
  // The branch pull requests merge into ("Merged into main").
  software_main_branch: 'main',
};

// Settings are read and written through data.js (getSettings / saveSettings).

// Photo for custom parts (uploaded, same as part photos on orders).
addColumn('custom_parts', 'image', 'TEXT');

// Files attached to custom parts (STEP, STL, 3MF, DXF…). Stored on disk under data/files.
db.exec(`
  CREATE TABLE IF NOT EXISTS part_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    custom_part_id INTEGER REFERENCES custom_parts(id) ON DELETE CASCADE,
    name TEXT NOT NULL,          -- original file name, shown to people
    stored_name TEXT NOT NULL,   -- random name on disk
    size INTEGER NOT NULL,
    uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_part_files_part ON part_files(custom_part_id);
`);

// Checklist tasks on custom parts ("Cut plate", "Tap holes"), checked off as the part gets made.
db.exec(`
  CREATE TABLE IF NOT EXISTS part_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    custom_part_id INTEGER NOT NULL REFERENCES custom_parts(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    sort REAL NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    done_at TEXT,
    done_by INTEGER REFERENCES users(id) ON DELETE SET NULL
  );
  CREATE INDEX IF NOT EXISTS idx_part_tasks_part ON part_tasks(custom_part_id);
`);

// Each task belongs to a board stage (Design, Manufacturing, ...). Tasks made before stages existed are put in
// the stage their part was in at the time, once, when the column is first added.
if (!db.prepare('PRAGMA table_info(part_tasks)').all().some((c) => c.name === 'column_id')) {
  addColumn('part_tasks', 'column_id', 'INTEGER REFERENCES board_columns(id) ON DELETE SET NULL');
  db.exec('UPDATE part_tasks SET column_id = (SELECT column_id FROM custom_parts WHERE custom_parts.id = part_tasks.custom_part_id)');
}

// ---------------------------------------------------------------------------
// Projects: one per robot or season, each with its own orders, custom parts, mechanisms and budget.
// Inventory, board stages, the team and suppliers are shared by every project.
db.exec(`
  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    budget_cents INTEGER,
    archived INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// The first project takes over the old team-wide season name and budget, so nothing is lost on upgrade.
if (db.prepare('SELECT COUNT(*) AS n FROM projects').get().n === 0) {
  const saved = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  const budget = saved('season_budget_cents');
  db.prepare('INSERT INTO projects (name, budget_cents, sort) VALUES (?, ?, 0)')
    .run(saved('season_name') || SETTING_DEFAULTS.season_name, budget === undefined || budget === '' ? null : Number(budget));
}

addColumn('orders', 'project_id', 'INTEGER REFERENCES projects(id)');
addColumn('custom_parts', 'project_id', 'INTEGER REFERENCES projects(id)');
addColumn('mechanisms', 'project_id', 'INTEGER REFERENCES projects(id)');

// Mechanism names used to be unique across the whole team; now they only need to be unique within a project
// (the 2025 and 2026 robots can both have an "Intake"). SQLite can't drop a UNIQUE constraint, so the table is
// rebuilt once, keeping every id so orders, parts and inventory still point at the same mechanisms.
const mechSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'mechanisms'").get().sql;
if (/name\s+TEXT\s+NOT\s+NULL\s+UNIQUE/i.test(mechSql)) {
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec(`
      BEGIN;
      CREATE TABLE mechanisms_rebuild (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#64748b',
        sort INTEGER NOT NULL DEFAULT 0,
        budget_cents INTEGER,
        project_id INTEGER REFERENCES projects(id)
      );
      INSERT INTO mechanisms_rebuild (id, name, color, sort, budget_cents, project_id)
        SELECT id, name, color, sort, budget_cents, project_id FROM mechanisms;
      DROP TABLE mechanisms;
      ALTER TABLE mechanisms_rebuild RENAME TO mechanisms;
      COMMIT;
    `);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// Rows from before projects existed (and the seeded mechanisms) belong to the first project.
{
  const first = db.prepare('SELECT id FROM projects ORDER BY sort, id LIMIT 1').get().id;
  for (const table of ['orders', 'custom_parts', 'mechanisms']) {
    db.prepare(`UPDATE ${table} SET project_id = ? WHERE project_id IS NULL`).run(first);
  }
}
db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_mechanisms_project_name ON mechanisms(project_id, name);
  CREATE INDEX IF NOT EXISTS idx_orders_project ON orders(project_id);
  CREATE INDEX IF NOT EXISTS idx_custom_parts_project ON custom_parts(project_id);
`);

// ---------------------------------------------------------------------------
// Software: each project also has a software board (tasks with a branch and pull request) and a list of
// feature requests. Stages, work types and PR states are fixed lists in logic.js.
addColumn('projects', 'repo_url', 'TEXT'); // GitHub repository for this season's robot code
addColumn('users', 'subgroup', 'TEXT'); // mechanical | software | null: the side the app opens on for them

db.exec(`
  CREATE TABLE IF NOT EXISTS software_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    number INTEGER NOT NULL,            -- #17: counts up within a project
    title TEXT NOT NULL,
    subsystem TEXT,
    work_type TEXT NOT NULL DEFAULT 'feature',
    stage TEXT NOT NULL DEFAULT 'todo',
    sort REAL NOT NULL DEFAULT 0,       -- position within its stage
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    note TEXT,                          -- one line shown on the card
    description TEXT,
    branch TEXT,
    pr_number INTEGER,
    pr_state TEXT,                      -- draft | open | merged | closed
    checks TEXT,                        -- running | passing | failing
    reviewer INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    done_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_software_tasks_number ON software_tasks(project_id, number);

  CREATE TABLE IF NOT EXISTS feature_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    title TEXT NOT NULL,
    subsystem TEXT,
    requested_by TEXT,                  -- free text: a person or a group ("Drive team")
    description TEXT,
    status TEXT NOT NULL DEFAULT 'new', -- new | review | accepted | declined | done
    task_id INTEGER REFERENCES software_tasks(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_feature_requests_project ON feature_requests(project_id);
`);

// A software task can be assigned to several people. This replaced software_tasks.assigned_to (one person):
// the first time the table is made, each task's old assignee is copied in and the old column is cleared.
{
  const existed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'software_task_assignees'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS software_task_assignees (
      task_id INTEGER NOT NULL REFERENCES software_tasks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_software_task_assignees_user ON software_task_assignees(user_id);
  `);
  if (!existed) {
    db.exec(`
      INSERT OR IGNORE INTO software_task_assignees (task_id, user_id)
        SELECT id, assigned_to FROM software_tasks WHERE assigned_to IS NOT NULL;
      UPDATE software_tasks SET assigned_to = NULL WHERE assigned_to IS NOT NULL;
    `);
  }
}

// The same for reviewers (usually one, but a pull request can have several). Replaced software_tasks.reviewer.
{
  const existed = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'software_task_reviewers'").get();
  db.exec(`
    CREATE TABLE IF NOT EXISTS software_task_reviewers (
      task_id INTEGER NOT NULL REFERENCES software_tasks(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_software_task_reviewers_user ON software_task_reviewers(user_id);
  `);
  if (!existed) {
    db.exec(`
      INSERT OR IGNORE INTO software_task_reviewers (task_id, user_id)
        SELECT id, reviewer FROM software_tasks WHERE reviewer IS NOT NULL;
      UPDATE software_tasks SET reviewer = NULL WHERE reviewer IS NOT NULL;
    `);
  }
}

// How urgent a software task is (low | normal | high | urgent). Tasks from before this was added are Normal.
addColumn('software_tasks', 'priority', "TEXT NOT NULL DEFAULT 'normal'");
