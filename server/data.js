// The data layer: every query the app runs (schema and seeding live in db.js).
// Routes, auth and Onshape call these functions and never touch SQL themselves.
import { db, SETTING_DEFAULTS } from './db.js';

// ---------------------------------------------------------------------------
// Shared helpers

// SQLite expression for "now", in the same text format as every other timestamp column.
export const NOW = "datetime('now')";
// Extra SET clauses for UPDATE calls that stamp a time column.
export const APPROVED_NOW = `approved_at = ${NOW}`;
export const UPDATED_NOW = `updated_at = ${NOW}`;

// Run fn in one transaction: commit when it returns, roll back and rethrow when it throws.
// Called inside a transaction that is already open, fn just joins it, so the outer one commits or rolls back
// everything (insertSoftwareTask is used both alone and inside a route's transaction).
export function transaction(fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getById(table, id) {
  return db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
}

// Table names are internal constants, never request input.
function insert(table, data) {
  const keys = Object.keys(data);
  const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
  const { lastInsertRowid } = db.prepare(sql).run(...keys.map((k) => data[k]));
  return getById(table, lastInsertRowid);
}

// extraSql is an optional SET clause (from this module's constants), e.g. APPROVED_NOW.
function update(table, id, data, extraSql = '') {
  const keys = Object.keys(data);
  if (keys.length || extraSql) {
    const sets = keys.map((k) => `${k} = ?`);
    if (extraSql) sets.push(extraSql);
    db.prepare(`UPDATE ${table} SET ${sets.join(', ')} WHERE id = ?`).run(...keys.map((k) => data[k]), id);
  }
  return getById(table, id);
}

function remove(table, id) {
  db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
}

// ---------------------------------------------------------------------------
// Users

export function countUsers() {
  return db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
}

export function findUserByUsername(username) {
  return db.prepare('SELECT * FROM users WHERE username = ?').get(username);
}

export function getUser(id) {
  return getById('users', id);
}

export function listUsers() {
  return db.prepare('SELECT * FROM users ORDER BY role DESC, display_name COLLATE NOCASE').all();
}

// Names shown in assignment pickers (active accounts only).
export function listTeam() {
  return db.prepare('SELECT id, display_name FROM users WHERE disabled = 0 ORDER BY display_name COLLATE NOCASE').all();
}

export function createUser(fields) {
  return insert('users', fields);
}

export function updateUser(id, fields) {
  return update('users', id, fields);
}

export function deleteUser(id) {
  remove('users', id);
}

export function countActiveAdmins(exceptId) {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND disabled = 0 AND id != ?").get(exceptId).n;
}

// ---------------------------------------------------------------------------
// Sessions (cookie handling stays in auth.js; these store only token hashes)

export function createSession(tokenHash, userId, days) {
  db.prepare(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+${Number(days)} days'))`)
    .run(tokenHash, userId);
}

export function findUserBySession(tokenHash) {
  return db.prepare(`
    SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ${NOW} AND u.disabled = 0`).get(tokenHash);
}

export function deleteSession(tokenHash) {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

export function deleteUserSessions(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

// ---------------------------------------------------------------------------
// Team settings (key/value; unknown keys are ignored)

export function getSetting(key) {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function getSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = { ...SETTING_DEFAULTS };
  for (const r of rows) if (r.key in SETTING_DEFAULTS) out[r.key] = r.value;
  return out;
}

export function saveSettings(values) {
  for (const [k, v] of Object.entries(values)) if (k in SETTING_DEFAULTS) setSetting(k, v == null ? '' : String(v));
  return getSettings();
}

// ---------------------------------------------------------------------------
// Projects (one per robot or season)

export function listProjects() {
  return db.prepare('SELECT * FROM projects ORDER BY sort, id').all();
}

export function getProject(id) {
  return db.prepare('SELECT * FROM projects WHERE id = ?').get(Number(id));
}

export function nextProjectSort() {
  return db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM projects').get().s;
}

export function createProject(fields) {
  return insert('projects', fields);
}

export function updateProject(id, fields) {
  return update('projects', Number(id), fields);
}

// How much is filed under a project (an empty project can be deleted).
export function projectCounts(id) {
  return {
    orders: db.prepare('SELECT COUNT(*) AS n FROM orders WHERE project_id = ?').get(Number(id)).n,
    parts: db.prepare('SELECT COUNT(*) AS n FROM custom_parts WHERE project_id = ?').get(Number(id)).n,
    tasks: db.prepare('SELECT COUNT(*) AS n FROM software_tasks WHERE project_id = ?').get(Number(id)).n,
    requests: db.prepare('SELECT COUNT(*) AS n FROM software_requests WHERE project_id = ?').get(Number(id)).n,
  };
}

// Deletes a project and its mechanisms. Inventory tagged with one of those mechanisms keeps the item, untagged.
export function deleteProject(id) {
  return transaction(() => {
    db.prepare('UPDATE inventory SET mechanism_id = NULL WHERE mechanism_id IN (SELECT id FROM mechanisms WHERE project_id = ?)').run(Number(id));
    db.prepare('DELETE FROM mechanisms WHERE project_id = ?').run(Number(id));
    db.prepare('UPDATE projects SET linked_project_id = NULL WHERE linked_project_id = ?').run(Number(id));
    remove('projects', Number(id));
  });
}

// Give a new project the same mechanism names and colors as another (budgets start empty).
export function copyMechanisms(fromProjectId, toProjectId) {
  db.prepare('INSERT INTO mechanisms (name, color, sort, project_id) SELECT name, color, sort, ? FROM mechanisms WHERE project_id = ? ORDER BY sort, id')
    .run(Number(toProjectId), Number(fromProjectId));
}

// ---------------------------------------------------------------------------
// Mechanisms (each project has its own list)

export function listMechanisms(projectId) {
  return db.prepare('SELECT * FROM mechanisms WHERE project_id = ? ORDER BY sort, name').all(Number(projectId));
}

// Every project's mechanisms (shared inventory can be tagged with any of them).
export function listAllMechanisms() {
  return db.prepare('SELECT * FROM mechanisms ORDER BY project_id, sort, name').all();
}

export function getMechanism(id) {
  return getById('mechanisms', Number(id));
}

export function findMechanismByName(projectId, name) {
  return db.prepare('SELECT * FROM mechanisms WHERE project_id = ? AND name = ?').get(Number(projectId), name);
}

export function nextMechanismSort(projectId) {
  return db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM mechanisms WHERE project_id = ?').get(Number(projectId)).s;
}

export function createMechanism(fields) {
  return insert('mechanisms', fields);
}

export function updateMechanism(id, fields) {
  return update('mechanisms', id, fields);
}

export function deleteMechanism(id) {
  remove('mechanisms', id);
}

// ---------------------------------------------------------------------------
// Software board: stages (shared by every software project) and tasks (per project)

export function listSoftwareStages() {
  return db.prepare('SELECT * FROM software_stages ORDER BY sort, id').all();
}

export function nextSoftwareStageSort() {
  return db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM software_stages').get().s;
}

export function createSoftwareStage(fields) {
  return insert('software_stages', fields);
}

export function updateSoftwareStage(id, fields) {
  return update('software_stages', Number(id), fields);
}

// Remove a stage; its tasks move to fallbackId in the same transaction (Backlog tasks stay in the Backlog).
export function deleteSoftwareStage(id, fallbackId) {
  return transaction(() => {
    db.prepare('UPDATE software_tasks SET stage_id = ? WHERE stage_id = ?').run(fallbackId, Number(id));
    remove('software_stages', Number(id));
  });
}

export function listSoftwareTasks(projectId) {
  return db.prepare('SELECT * FROM software_tasks WHERE project_id = ? ORDER BY sort, id').all(Number(projectId));
}

export function getSoftwareTask(id) {
  return db.prepare('SELECT * FROM software_tasks WHERE id = ?').get(Number(id));
}

// A new task gets the next number in its project (#1, #2, ...) and goes to the end of its stage.
export function insertSoftwareTask(fields) {
  return transaction(() => {
    const number = db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM software_tasks WHERE project_id = ?').get(Number(fields.project_id)).n;
    const sort = db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM software_tasks WHERE project_id = ? AND stage_id IS ?')
      .get(Number(fields.project_id), fields.stage_id ?? null).s;
    return insert('software_tasks', { ...fields, number, sort });
  });
}

// extraSql comes from softwareDoneSql below.
export function updateSoftwareTask(id, fields, extraSql = '') {
  return update('software_tasks', Number(id), fields, [UPDATED_NOW, extraSql].filter(Boolean).join(', '));
}

export function deleteSoftwareTask(id) {
  remove('software_tasks', Number(id));
}

// Tasks in one stage (null = Backlog) of a project's board, in board order, leaving out the one being moved.
export function softwareTasksInStage(projectId, stageId, exceptId) {
  return db.prepare('SELECT id, sort FROM software_tasks WHERE project_id = ? AND stage_id IS ? AND id != ? ORDER BY sort, id')
    .all(Number(projectId), stageId ?? null, Number(exceptId));
}

// done_at is set while a task sits in the last stage.
export function softwareDoneSql(stageId) {
  const last = db.prepare('SELECT id FROM software_stages ORDER BY sort DESC, id DESC LIMIT 1').get()?.id;
  return stageId != null && Number(stageId) === last ? `done_at = COALESCE(done_at, ${NOW})` : 'done_at = NULL';
}

// ---------------------------------------------------------------------------
// Bug reports and feature requests

export function listSoftwareRequests(projectId) {
  return db.prepare('SELECT * FROM software_requests WHERE project_id = ? ORDER BY created_at DESC, id DESC').all(Number(projectId));
}

export function getSoftwareRequest(id) {
  return db.prepare('SELECT * FROM software_requests WHERE id = ?').get(Number(id));
}

export function insertSoftwareRequest(fields) {
  return insert('software_requests', fields);
}

export function updateSoftwareRequest(id, fields) {
  return update('software_requests', Number(id), fields, UPDATED_NOW);
}

export function deleteSoftwareRequest(id) {
  remove('software_requests', Number(id));
}

// When a task reaches Done, the bugs and requests it came from close too (Fixed / Done), unless already closed.
export function finishRequestsForTask(taskId) {
  db.prepare(`UPDATE software_requests SET status = CASE kind WHEN 'bug' THEN 'Fixed' ELSE 'Done' END, ${UPDATED_NOW}
    WHERE task_id = ? AND status NOT IN ('Fixed', 'Done', 'Won''t fix', 'Declined')`).run(Number(taskId));
}

// ---------------------------------------------------------------------------
// Board columns and the card ordering used by the board

export function listBoardColumns() {
  return db.prepare('SELECT * FROM board_columns ORDER BY sort, id').all();
}

export function nextBoardColumnSort() {
  return db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM board_columns').get().s;
}

export function createBoardColumn(fields) {
  return insert('board_columns', fields);
}

export function updateBoardColumn(id, fields) {
  return update('board_columns', id, fields);
}

// Remove a column; its cards and the tasks for that stage move to fallbackId in the same transaction.
export function deleteBoardColumn(id, fallbackId) {
  return transaction(() => {
    db.prepare('UPDATE custom_parts SET column_id = ? WHERE column_id = ?').run(fallbackId, id);
    db.prepare('UPDATE part_tasks SET column_id = ? WHERE column_id = ?').run(fallbackId, id);
    remove('board_columns', id);
  });
}

// started_at: first time a part leaves the first column. done_at: while it sits in the last column.
export function columnTimestamps(columnId) {
  const cols = listBoardColumns();
  const idx = cols.findIndex((c) => c.id === Number(columnId));
  const parts = [];
  if (idx > 0) parts.push(`started_at = COALESCE(started_at, ${NOW})`);
  if (idx === cols.length - 1) parts.push(`done_at = COALESCE(done_at, ${NOW})`, 'quantity_done = MAX(quantity_done, quantity)');
  else parts.push('done_at = NULL');
  return parts.join(', ');
}

// ---------------------------------------------------------------------------
// Vendors (suppliers that aren't built in)

export function listVendors() {
  return db.prepare('SELECT * FROM vendors ORDER BY name COLLATE NOCASE').all();
}

export function findVendorByName(name) {
  return db.prepare('SELECT * FROM vendors WHERE name = ?').get(name);
}

export function countVendors() {
  return db.prepare('SELECT COUNT(*) AS n FROM vendors').get().n;
}

export function getVendor(id) {
  return getById('vendors', id);
}

export function createVendor(fields) {
  return insert('vendors', fields);
}

export function updateVendor(id, fields) {
  return update('vendors', id, fields);
}

export function deleteVendor(id) {
  remove('vendors', id);
}

// Rename a vendor and carry the new name onto existing orders and inventory.
export function renameVendor(vendor, fields) {
  return transaction(() => {
    const updated = updateVendor(vendor.id, fields);
    if (fields.name && fields.name !== vendor.name) {
      db.prepare('UPDATE orders SET supplier = ? WHERE supplier = ?').run(fields.name, vendor.name);
      db.prepare('UPDATE inventory SET supplier = ? WHERE supplier = ?').run(fields.name, vendor.name);
    }
    return updated;
  });
}

export function ensureVendor(name) {
  db.prepare('INSERT OR IGNORE INTO vendors (name) VALUES (?)').run(name);
}

// Supplier names already typed on orders or inventory.
export function listSuppliersInUse() {
  return db.prepare("SELECT DISTINCT supplier FROM orders WHERE supplier IS NOT NULL AND supplier != '' UNION SELECT DISTINCT supplier FROM inventory WHERE supplier IS NOT NULL AND supplier != ''").all();
}

// ---------------------------------------------------------------------------
// Orders (part requests)

// SET clause for an order's ordered/arrived timestamps as its status moves.
export function statusTimestamps(status) {
  if (status === 'needed') return 'ordered_at = NULL, arrived_at = NULL';
  if (status === 'ordered') return `ordered_at = COALESCE(ordered_at, ${NOW}), arrived_at = NULL`;
  if (status === 'arrived') return `ordered_at = COALESCE(ordered_at, ${NOW}), arrived_at = COALESCE(arrived_at, ${NOW})`;
  return '';
}

export function listOrders(projectId) {
  return db.prepare('SELECT * FROM orders WHERE project_id = ? ORDER BY created_at DESC, id DESC').all(Number(projectId));
}

// A project's orders, grouped by supplier (CSV export).
export function listOrdersBySupplier(projectId) {
  return db.prepare('SELECT * FROM orders WHERE project_id = ? ORDER BY supplier, id').all(Number(projectId));
}

export function getOrder(id) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(id));
}

export function insertOrder(fields) {
  return insert('orders', fields);
}

export function updateOrder(id, fields, extraSql = '') {
  return update('orders', id, fields, extraSql);
}

export function deleteOrder(id) {
  remove('orders', id);
}

export function ordersByIds(ids) {
  return db.prepare(`SELECT * FROM orders WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
}

export function ordersNeededFor(supplier, projectId) {
  return db.prepare("SELECT * FROM orders WHERE supplier = ? AND status = 'needed' AND project_id = ?").all(supplier, Number(projectId));
}

// ---------------------------------------------------------------------------
// Inventory (what's on the shelf)

export function listInventory() {
  return db.prepare('SELECT * FROM inventory ORDER BY name COLLATE NOCASE').all();
}

export function getInventory(id) {
  return db.prepare('SELECT * FROM inventory WHERE id = ?').get(Number(id));
}

export function insertInventory(fields) {
  return insert('inventory', fields);
}

export function updateInventory(id, fields, extraSql = '') {
  return update('inventory', id, fields, extraSql);
}

// Add qty to an item's count (and optionally update other fields).
export function addToInventory(id, qty, fields = {}) {
  return update('inventory', id, fields, `quantity = quantity + ${Number(qty)}, ${UPDATED_NOW}`);
}

export function deleteInventory(id) {
  remove('inventory', id);
}

// Find the inventory row that represents the same product as an order (or a new inventory line).
export function findInventoryMatch({ supplier, variant_id, sku, name }) {
  if (supplier && variant_id) {
    const r = db.prepare('SELECT * FROM inventory WHERE supplier = ? AND variant_id = ?').get(supplier, String(variant_id));
    if (r) return r;
  }
  if (sku) {
    const r = db.prepare('SELECT * FROM inventory WHERE lower(sku) = lower(?)').get(sku);
    if (r) return r;
  }
  if (name) return db.prepare('SELECT * FROM inventory WHERE lower(name) = lower(?)').get(name);
  return undefined;
}

// ---------------------------------------------------------------------------
// Custom parts (made in-house) on the board

export function listCustomParts(projectId) {
  return db.prepare('SELECT * FROM custom_parts WHERE project_id = ? ORDER BY sort, id').all(Number(projectId));
}

export function getCustomPart(id) {
  return db.prepare('SELECT * FROM custom_parts WHERE id = ?').get(Number(id));
}

// Next position at the end of a column on a project's board.
export function nextCardSort(columnId, projectId) {
  return db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM custom_parts WHERE column_id IS ? AND project_id = ?').get(columnId, Number(projectId)).s;
}

// Cards in a column of a project's board, in board order, leaving out one card (the one being moved).
export function cardsInColumn(columnId, exceptId, projectId) {
  return db.prepare('SELECT id, sort FROM custom_parts WHERE column_id = ? AND id != ? AND project_id = ? ORDER BY sort, id').all(columnId, exceptId, Number(projectId));
}

export function insertCustomPart(fields) {
  return insert('custom_parts', fields);
}

export function updateCustomPart(id, fields, extraSql = '') {
  return update('custom_parts', id, fields, extraSql);
}

// Deletes a part with its file rows and tasks. Returns the stored file names so the caller can remove them from disk.
export function deleteCustomPart(id) {
  const stored = db.prepare('SELECT stored_name FROM part_files WHERE custom_part_id = ?').all(id);
  db.prepare('DELETE FROM part_files WHERE custom_part_id = ?').run(id);
  db.prepare('DELETE FROM part_tasks WHERE custom_part_id = ?').run(id);
  remove('custom_parts', id);
  return stored.map((f) => f.stored_name);
}

// ---------------------------------------------------------------------------
// Files attached to custom parts (the bytes live on disk; these are the records)

const PUBLIC_FILE = 'id, custom_part_id, name, size, uploaded_by, created_at';

export function listPartFilesFor(partId) {
  return db.prepare(`SELECT ${PUBLIC_FILE} FROM part_files WHERE custom_part_id = ? ORDER BY id`).all(partId);
}

export function listAttachedPartFiles() {
  return db.prepare(`SELECT ${PUBLIC_FILE} FROM part_files WHERE custom_part_id IS NOT NULL ORDER BY id`).all();
}

export function insertPartFile(fields) {
  return insert('part_files', fields);
}

// Only attaches an unattached upload made by userId.
export function attachPartFile(partId, fileId, userId) {
  db.prepare('UPDATE part_files SET custom_part_id = ? WHERE id = ? AND custom_part_id IS NULL AND uploaded_by = ?')
    .run(partId, Number(fileId), userId);
}

export function getPartFile(id) {
  return db.prepare('SELECT * FROM part_files WHERE id = ?').get(Number(id));
}

export function deletePartFile(id) {
  remove('part_files', id);
}

// Uploads never attached to a part are deleted; returns their stored names for removal from disk.
export function takeOrphanPartFiles() {
  const rows = db.prepare(`SELECT id, stored_name FROM part_files WHERE custom_part_id IS NULL AND created_at < datetime('now', '-1 day')`).all();
  for (const f of rows) remove('part_files', f.id);
  return rows.map((f) => f.stored_name);
}

// ---------------------------------------------------------------------------
// Checklist tasks on custom parts

export function listTasksFor(partId) {
  return db.prepare('SELECT * FROM part_tasks WHERE custom_part_id = ? ORDER BY sort, id').all(Number(partId));
}

// Every task, grouped by part and in checklist order (the board loads them all at once).
export function listAllTasks() {
  return db.prepare('SELECT * FROM part_tasks ORDER BY custom_part_id, sort, id').all();
}

export function getTask(id) {
  return db.prepare('SELECT * FROM part_tasks WHERE id = ?').get(Number(id));
}

// Next position at the end of a part's checklist.
export function nextTaskSort(partId) {
  return db.prepare('SELECT COALESCE(MAX(sort), 0) + 1 AS s FROM part_tasks WHERE custom_part_id = ?').get(Number(partId)).s;
}

export function insertTask(fields) {
  return insert('part_tasks', fields);
}

// extraSql comes from taskDoneTimestamps().
export function updateTask(id, fields, extraSql = '') {
  return update('part_tasks', Number(id), fields, extraSql);
}

// SET clause for checking a task off (stamp the time once) or un-checking it (clear who and when).
export function taskDoneTimestamps(done) {
  return done ? `done_at = COALESCE(done_at, ${NOW})` : 'done_at = NULL, done_by = NULL';
}

export function deleteTask(id) {
  remove('part_tasks', Number(id));
}
