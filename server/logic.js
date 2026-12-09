// Pure business rules used by the HTTP routes. No database, no network, no globals.
// Errors that map to a client response carry a `status` property (see wrap() in app.js).
import net from 'node:net';
import path from 'node:path';
import { isAtLeast } from './auth-core.js';

export const ORDER_FIELDS = [
  'name', 'description', 'supplier', 'sku', 'url', 'image', 'product_id', 'variant_id', 'variant_title',
  'unit_price_cents', 'quantity', 'mechanism_id', 'status', 'priority', 'requested_by', 'notes',
  'order_number', 'tracking_number', 'carrier',
];
// Fields a student may set on their own request.
export const STUDENT_ORDER_FIELDS = [
  'name', 'description', 'supplier', 'sku', 'url', 'image', 'product_id', 'variant_id', 'variant_title',
  'unit_price_cents', 'quantity', 'mechanism_id', 'priority', 'notes',
];
// Changing any of these on an approved request sends it back for approval.
export const APPROVAL_SENSITIVE = ['quantity', 'unit_price_cents', 'variant_id', 'product_id', 'supplier', 'sku'];
export const INVENTORY_FIELDS = [
  'name', 'description', 'supplier', 'sku', 'url', 'image', 'product_id', 'variant_id', 'variant_title',
  'unit_price_cents', 'quantity', 'location', 'mechanism_id', 'notes', 'min_quantity',
];
export const CUSTOM_FIELDS = [
  'name', 'part_number', 'cad_url', 'mechanism_id', 'quantity', 'quantity_done', 'material', 'process',
  'column_id', 'priority', 'assigned_to', 'designer', 'due_date', 'notes', 'image',
];
export const STATUSES = ['needed', 'ordered', 'arrived'];
export const VENDOR_COLORS = ['#0ea5e9', '#a855f7', '#f43f5e', '#22c55e', '#eab308', '#14b8a6', '#f97316', '#6366f1'];
export const FILE_TYPES = ['step', 'stp', 'stl', '3mf', 'obj', 'dxf', 'dwg', 'gcode', 'bgcode', 'f3d', 'sldprt', 'pdf'];
export const MAX_FILE_MB = 100;
export const IMAGE_TYPES = {
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 },
  'image/png': { ext: 'png', magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  'image/webp': { ext: 'webp', magic: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' },
  'image/gif': { ext: 'gif', magic: (b) => b.toString('ascii', 0, 3) === 'GIF' },
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Copy the known fields from a request body. '' becomes null; absent keys are left out.
export function pick(body, fields) {
  const out = {};
  for (const f of fields) if (f in body) out[f] = body[f] === '' ? null : body[f];
  return out;
}

// Does a new request from this user need a mentor's OK?
export function needsApproval(user, data, settings) {
  if (isAtLeast(user, 'mentor')) return false;
  if (settings.require_approval !== '1') return false;
  const threshold = Number(settings.approval_threshold_cents) || 0;
  const total = (Number(data.unit_price_cents) || 0) * (Number(data.quantity) || 0);
  return total > threshold || data.unit_price_cents == null;
}

// Validate and shape a new order from a request body. Does not write anything.
// Returns the row data for insertOrder, including approval and a forced 'needed' status while pending.
export function buildOrderData(user, body, settings) {
  const fields = isAtLeast(user, 'mentor') ? ORDER_FIELDS : STUDENT_ORDER_FIELDS;
  const data = pick(body, fields);
  if (!data.name) throw new HttpError(400, 'Part name required');
  if (data.status && !STATUSES.includes(data.status)) data.status = 'needed';
  data.created_by = user.id;
  if (!data.requested_by) data.requested_by = user.display_name;
  data.approval = needsApproval(user, data, settings) ? 'pending' : 'approved';
  if (data.approval === 'pending') data.status = 'needed';
  return data;
}

// Validate a student's edit to an order. Returns the data to write, plus a flag saying the
// order must be re-approved (a sensitive field changed, or it was rejected and is being resubmitted).
export function buildOrderPatch(user, order, body, isMentor, settings) {
  const data = pick(body, isMentor ? ORDER_FIELDS : STUDENT_ORDER_FIELDS);
  if (data.status && !STATUSES.includes(data.status)) throw new HttpError(400, 'Bad status');
  if (data.status && data.status !== 'needed' && order.approval !== 'approved' && !('approval' in body)) {
    throw new HttpError(400, 'This request has not been approved yet.');
  }
  if (!isMentor) {
    const merged = { ...order, ...data };
    const changed = APPROVAL_SENSITIVE.some((k) => k in data && String(data[k] ?? '') !== String(order[k] ?? ''));
    if ((changed || order.approval === 'rejected') && needsApproval(user, merged, settings)) {
      Object.assign(data, { approval: 'pending', approved_by: null, approved_at: null, rejection_reason: null });
    }
  }
  return data;
}

// Next sort value for a card dropped in a column. `cards` are the other cards in the column, sorted.
// beforeId = the card it lands in front of; missing or unknown means the end of the column.
export function computeCardSort(cards, beforeId) {
  const beforeIdx = beforeId ? cards.findIndex((c) => c.id === Number(beforeId)) : -1;
  if (beforeIdx < 0) return (cards.at(-1)?.sort ?? 0) + 1;
  if (beforeIdx === 0) return cards[0].sort - 1;
  return (cards[beforeIdx - 1].sort + cards[beforeIdx].sort) / 2;
}

const CSV_COLUMNS = ['id', 'status', 'approval', 'name', 'supplier', 'sku', 'quantity', 'unit_price', 'total', 'mechanism', 'priority',
  'requested_by', 'approved_by', 'order_number', 'tracking_number', 'url', 'notes', 'created_at', 'ordered_at', 'arrived_at'];

const csvEscape = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

// Orders as CSV. `mechanisms` maps mechanism id -> name. Prices are stored in cents.
export function ordersToCsv(rows, mechanisms) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    const unit = r.unit_price_cents != null ? (r.unit_price_cents / 100).toFixed(2) : '';
    const total = r.unit_price_cents != null ? ((r.unit_price_cents * r.quantity) / 100).toFixed(2) : '';
    lines.push(CSV_COLUMNS.map((c) => csvEscape(
      c === 'unit_price' ? unit : c === 'total' ? total : c === 'mechanism' ? mechanisms[r.mechanism_id] : r[c],
    )).join(','));
  }
  return lines.join('\n');
}

// Uploaded part-file name: basename only, control characters and quotes removed, max 200 characters.
// Returns { name, ext } or null when the extension isn't an allowed part-file type.
export function parsePartFileName(raw) {
  const name = path.basename(String(raw || '')).replace(/[\u0000-\u001f"]/g, '').slice(0, 200);
  if (!name) return null;
  const ext = name.split('.').pop().toLowerCase();
  return FILE_TYPES.includes(ext) ? { name, ext } : null;
}

// Detect the image type from its first bytes (don't trust the name or header).
export function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
  return Object.values(IMAGE_TYPES).find((t) => t.magic(buf)) || null;
}

// True for addresses on this machine or the local network (the image-link fetcher must not reach them).
export function isPrivateAddress(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v6 = ip.toLowerCase();
  if (v6.startsWith('::ffff:')) return isPrivateAddress(v6.slice(7));
  return v6 === '::1' || v6 === '::' || v6.startsWith('fc') || v6.startsWith('fd') || v6.startsWith('fe80');
}

// A supplier is "built in" if its key or name matches (case-insensitive).
export function isBuiltInSupplier(name, builtIn) {
  const n = name.toLowerCase();
  return builtIn.some((s) => s.key === n || s.name.toLowerCase() === n);
}

// ---------------------------------------------------------------------------
// Checklist tasks on custom parts

export const TASK_TEXT_MAX = 200;

// Task text: trimmed, required, and short enough to read on a card.
function taskText(value) {
  const text = String(value ?? '').trim();
  if (!text) throw new HttpError(400, 'Task text is required');
  if (text.length > TASK_TEXT_MAX) throw new HttpError(400, `Keep a task under ${TASK_TEXT_MAX} characters`);
  return text;
}

// A team member id from a request, or null for "nobody". Anything else is a 400.
function personId(value) {
  if (value == null || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Unknown team member');
  return id;
}

// A board stage id from a request, or null for "not given". Anything else is a 400.
function stageId(value) {
  if (value == null || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Unknown stage');
  return id;
}

// A new task from a request body: { text, assigned_to, column_id }. column_id is the stage the task belongs to;
// null means "the stage the part is in now", filled in by the route.
export function buildTaskData(body = {}) {
  return { text: taskText(body.text), assigned_to: personId(body.assigned_to), column_id: stageId(body.column_id) };
}

// Changes to a task: any of text, done, assigned_to, column_id. Keys not in the body are left out.
export function buildTaskPatch(body = {}) {
  const out = {};
  if ('text' in body) out.text = taskText(body.text);
  if ('done' in body) out.done = body.done ? 1 : 0;
  if ('assigned_to' in body) out.assigned_to = personId(body.assigned_to);
  if ('column_id' in body) {
    out.column_id = stageId(body.column_id);
    if (out.column_id == null) throw new HttpError(400, 'Unknown stage');
  }
  return out;
}

// Mentors, whoever added the task, and whoever added the part can delete a task.
export function canDeleteTask(user, task, part) {
  return isAtLeast(user, 'mentor') || task.created_by === user.id || part?.created_by === user.id;
}

// ---------------------------------------------------------------------------
// Projects (one per robot or season). Orders, custom parts, mechanisms and the budget belong to a project;
// inventory, board stages, the team and suppliers are shared by all of them.

export const PROJECT_NAME_MAX = 60;

// The project a request works in: the one asked for (by id) if it exists, otherwise the first project that
// isn't archived, otherwise the first one. Archived projects can still be opened by asking for them by id.
// `projects` is in display order. Returns undefined only when there are no projects at all.
export function pickProject(projects, requestedId) {
  const id = Number(requestedId);
  return (Number.isInteger(id) && projects.find((p) => p.id === id)) || projects.find((p) => !p.archived) || projects[0];
}

function projectName(value) {
  const name = String(value ?? '').trim();
  if (!name) throw new HttpError(400, 'Project name is required');
  if (name.length > PROJECT_NAME_MAX) throw new HttpError(400, `Keep a project name under ${PROJECT_NAME_MAX} characters`);
  return name;
}

// Budget in cents: a whole number of cents, zero or more, or null for "no budget set".
function budgetCents(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'Budget must be zero or more');
  return n;
}

// Project types: EM (electrical/mechanical: parts, orders, inventory, budget) and Software.
export const PROJECT_TYPES = ['em', 'software'];

function projectType(value) {
  if (value == null || value === '') return 'em';
  const type = String(value).toLowerCase();
  if (!PROJECT_TYPES.includes(type)) throw new HttpError(400, 'Project type must be EM or Software');
  return type;
}

// A new project from a request body: { name, budget_cents, type }. Type defaults to EM.
export function buildProjectData(body = {}) {
  return { name: projectName(body.name), budget_cents: budgetCents(body.budget_cents), type: projectType(body.type) };
}

// Changes to a project: any of name, budget_cents, archived, type. Keys not in the body are left out.
export function buildProjectPatch(body = {}) {
  const out = {};
  if ('name' in body) out.name = projectName(body.name);
  if ('budget_cents' in body) out.budget_cents = budgetCents(body.budget_cents);
  if ('archived' in body) out.archived = body.archived ? 1 : 0;
  if ('type' in body) out.type = projectType(body.type);
  if ('github_repo' in body) out.github_repo = parseGithubRepo(body.github_repo);
  if ('linked_project_id' in body) out.linked_project_id = optionalId(body.linked_project_id, 'Paired project');
  return out;
}

// Why a project can't be archived or deleted, or null when it can. `projects` is every project.
// The team always keeps at least one project that isn't archived, and only an empty project can be deleted.
export function projectChangeBlocked(projects, project, change, { orders = 0, parts = 0, tasks = 0, requests = 0 } = {}) {
  const othersActive = projects.some((p) => p.id !== project.id && !p.archived);
  if (change === 'archive' && !project.archived && !othersActive) return 'Keep at least one project open. Add the next one before archiving this.';
  if (change === 'delete') {
    if (projects.length <= 1) return 'The team needs at least one project.';
    if (!project.archived && !othersActive) return 'Keep at least one project open. Add the next one before deleting this.';
    if (orders || parts || tasks || requests) {
      const what = [
        orders && `${orders} order${orders === 1 ? '' : 's'}`,
        parts && `${parts} custom part${parts === 1 ? '' : 's'}`,
        tasks && `${tasks} software task${tasks === 1 ? '' : 's'}`,
        requests && `${requests} bug report${requests === 1 ? '' : 's'} or feature request${requests === 1 ? '' : 's'}`,
      ].filter(Boolean).join(' and ');
      return `This project still has ${what}. Archive it instead, or delete those first.`;
    }
  }
  return null;
}

// Moving an order or part to another project: it keeps its mechanism when the other project has one with the
// same name (ignoring case and spaces at the ends), otherwise it becomes Unassigned. Returns the id or null.
export function matchMechanism(mechanism, targetMechanisms) {
  if (!mechanism) return null;
  const key = (m) => String(m.name || '').trim().toLowerCase();
  return targetMechanisms.find((m) => key(m) === key(mechanism))?.id ?? null;
}

// ---------------------------------------------------------------------------
// Software projects: GitHub repository, pairing, and the tasks on the software board

// "owner/name" from what someone typed: owner/name, a github.com link, or a clone URL. Empty means none.
export function parseGithubRepo(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const m = raw.match(/^(?:https?:\/\/)?(?:www\.)?(?:github\.com[/:]|git@github\.com:)?([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/);
  if (!m || /^\.+$/.test(m[2])) throw new HttpError(400, 'Enter the repository as owner/name, e.g. FRCTeam1073-TheForceTeam/Robot2027');
  return `${m[1]}/${m[2]}`;
}

// Whether a project can be paired with another for the board's Software / Mechanical switch. Returns why not, or null.
// A software project pairs with an EM project (not itself, not another software project).
export function pairingBlocked(project, other) {
  if (!other) return 'That project does not exist.';
  if (other.id === project.id) return 'A project cannot be paired with itself.';
  if ((project.type || 'em') !== 'software') return 'Only a software project can be paired with an EM project.';
  if ((other.type || 'em') !== 'em') return 'Pair a software project with an EM project.';
  return null;
}

function optionalId(value, label) {
  if (value == null || value === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `${label} is not valid`);
  return n;
}

export const WORK_TYPES = ['Feature', 'Bug', 'PID tuning', 'Refactor', 'Testing', 'Docs'];

// The subsystems a new software project starts with: [name, color].
export const DEFAULT_SUBSYSTEMS = [
  ['Drivetrain', '#3b82f6'], ['Intake', '#22c55e'], ['Shooter', '#f97316'], ['Vision', '#8b5cf6'],
  ['Autonomous', '#14b8a6'], ['Dashboard', '#eab308'], ['Controls', '#ec4899'],
];
export const SOFTWARE_TITLE_MAX = 120;
export const SOFTWARE_NOTE_MAX = 80;

function softwareTitle(value) {
  const title = String(value ?? '').trim();
  if (!title) throw new HttpError(400, 'Task title is required');
  if (title.length > SOFTWARE_TITLE_MAX) throw new HttpError(400, `Keep a task title under ${SOFTWARE_TITLE_MAX} characters`);
  return title;
}

function workType(value) {
  if (value == null || value === '') return 'Feature';
  const found = WORK_TYPES.find((t) => t.toLowerCase() === String(value).trim().toLowerCase());
  if (!found) throw new HttpError(400, `Work type must be one of: ${WORK_TYPES.join(', ')}`);
  return found;
}

function shortNote(value) {
  const note = String(value ?? '').trim();
  if (note.length > SOFTWARE_NOTE_MAX) throw new HttpError(400, `Keep the status note under ${SOFTWARE_NOTE_MAX} characters`);
  return note || null;
}

// A git branch name typed by hand: no spaces or characters git refuses. Empty means "find it by task number".
export function branchName(value) {
  const name = String(value ?? '').trim();
  if (!name) return null;
  if (name.length > 200 || !/^[A-Za-z0-9._\/-]+$/.test(name) || /\.\.|^[/.-]|[/.]$|\/\/|\.lock$/.test(name)) {
    throw new HttpError(400, 'That is not a valid branch name (letters, numbers, - _ . / only, no spaces)');
  }
  return name;
}

const SOFTWARE_TASK_RULES = {
  title: softwareTitle,
  subsystem_id: (v) => optionalId(v, 'Subsystem'),
  work_type: workType,
  stage_id: (v) => optionalId(v, 'Stage'), // null = Backlog
  assigned_to: (v) => optionalId(v, 'Assignee'),
  status_note: shortNote,
  branch: branchName,
  description: (v) => (String(v ?? '').trim().slice(0, 5000) || null),
};

// A new software task from a request body. Anything not sent gets its default.
export function buildSoftwareTaskData(body = {}) {
  const out = {};
  for (const [key, rule] of Object.entries(SOFTWARE_TASK_RULES)) out[key] = rule(body[key]);
  return out;
}

// ---------------------------------------------------------------------------
// Bug reports and feature requests

export const REQUEST_KINDS = ['bug', 'feature'];
export const BUG_SEVERITIES = ['Low', 'Medium', 'High', 'Critical'];
// The statuses each kind moves through. The last two of each are closed.
export const REQUEST_STATUSES = {
  bug: ['New', 'Confirmed', 'Fixed', "Won't fix"],
  feature: ['New', 'Under review', 'Accepted', 'Done', 'Declined'],
};
const CLOSED_STATUSES = { bug: ['Fixed', "Won't fix"], feature: ['Done', 'Declined'] };
export const requestIsOpen = (r) => !CLOSED_STATUSES[r.kind]?.includes(r.status);
// The status a request gets when it is turned into a task on the board.
export const ACCEPTED_STATUS = { bug: 'Confirmed', feature: 'Accepted' };

function pickFrom(list, value, label, fallback) {
  if (value == null || value === '') return fallback;
  const found = list.find((x) => x.toLowerCase() === String(value).trim().toLowerCase());
  if (!found) throw new HttpError(400, `${label} must be one of: ${list.join(', ')}`);
  return found;
}

const requestRules = (kind) => ({
  title: (v) => {
    const title = String(v ?? '').trim();
    if (!title) throw new HttpError(400, kind === 'bug' ? 'Say what the bug is' : 'Say what the feature is');
    if (title.length > SOFTWARE_TITLE_MAX) throw new HttpError(400, `Keep the title under ${SOFTWARE_TITLE_MAX} characters`);
    return title;
  },
  description: (v) => (String(v ?? '').trim().slice(0, 5000) || null),
  subsystem_id: (v) => optionalId(v, 'Subsystem'),
  severity: (v) => (kind === 'bug' ? pickFrom(BUG_SEVERITIES, v, 'Severity', 'Medium') : null),
  status: (v) => pickFrom(REQUEST_STATUSES[kind], v, 'Status', 'New'),
  requester: (v) => {
    const who = String(v ?? '').trim();
    if (who.length > 60) throw new HttpError(400, 'Keep who asked under 60 characters');
    return who || null;
  },
});

export function requestKind(value) {
  const kind = String(value ?? '').trim().toLowerCase();
  if (!REQUEST_KINDS.includes(kind)) throw new HttpError(400, 'Choose a bug report or a feature request');
  return kind;
}

// A new bug report or feature request. Anything not sent gets its default.
export function buildRequestData(kind, body = {}) {
  const out = { kind };
  for (const [key, rule] of Object.entries(requestRules(kind))) out[key] = rule(body[key]);
  return out;
}

// Changes to one: only the keys sent. The kind can't change.
export function buildRequestPatch(kind, body = {}) {
  const out = {};
  for (const [key, rule] of Object.entries(requestRules(kind))) if (key in body) out[key] = rule(body[key]);
  return out;
}

// Changes to a software task: only the keys sent.
export function buildSoftwareTaskPatch(body = {}) {
  const out = {};
  for (const [key, rule] of Object.entries(SOFTWARE_TASK_RULES)) if (key in body) out[key] = rule(body[key]);
  return out;
}
