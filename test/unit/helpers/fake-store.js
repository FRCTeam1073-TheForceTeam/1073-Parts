// In-memory stand-in for server/data.js, covering the calls the route tests make.
// Every write is recorded in `calls` so tests can assert on what the route asked the store to do.
// Projects: rows given without a project_id belong to project 1, the default project.
export const DEFAULT_PROJECT = { id: 1, name: '2026 Robot', budget_cents: null, archived: 0, sort: 0 };

export function makeFakeStore({
  settings = {}, users = [], orders = [], mechanisms = [], inventory = [], columns = [], customParts = [], tasks = [],
  projects = [DEFAULT_PROJECT], softwareStages = [], softwareTasks = [], softwareRequests = [],
} = {}) {
  const s = {
    projects: projects.map((p) => ({ archived: 0, budget_cents: null, type: 'em', ...p })),
    settings: { require_approval: '0', approval_threshold_cents: '0', processes: '', ...settings },
    users: users.map((u) => ({ disabled: 0, ...u })),
    orders: orders.map((o) => ({ ...o })),
    mechanisms: mechanisms.map((m) => ({ ...m })),
    inventory: inventory.map((i) => ({ ...i })),
    columns: columns.map((c) => ({ ...c })),
    customParts: customParts.map((p) => ({ ...p })),
    partFiles: [],
    tasks: tasks.map((t) => ({ done: 0, ...t })),
    softwareStages: softwareStages.map((x) => ({ ...x })),
    softwareTasks: softwareTasks.map((t) => ({ stage_id: null, sort: 0, ...t })),
    softwareRequests: softwareRequests.map((r) => ({ status: 'New', task_id: null, ...r })),
    calls: [],
    lastId: 500,
  };
  const nextId = () => ++s.lastId;
  const byId = (list, id) => list.find((x) => x.id === Number(id)) ?? null;
  const record = (op, ...args) => s.calls.push({ op, args });
  const inProject = (row, projectId) => (row.project_id ?? 1) === Number(projectId ?? 1);

  const store = {
    APPROVED_NOW: 'approved_at = NOW',
    UPDATED_NOW: 'updated_at = NOW',
    statusTimestamps: (status) => (status ? `${status}_at = NOW` : ''),
    columnTimestamps: (columnId) => `column_at(${columnId}) = NOW`,
    transaction: (fn) => fn(),

    getSettings: () => ({ ...s.settings }),
    saveSettings: (body) => {
      Object.assign(s.settings, body);
      return { ...s.settings };
    },

    countUsers: () => s.users.length,
    getUser: (id) => byId(s.users, id),
    findUserByUsername: (name) => s.users.find((u) => u.username === name) ?? null,
    listUsers: () => s.users.slice(),
    listTeam: () => s.users.map((u) => ({ id: u.id, display_name: u.display_name })),
    createUser: (data) => {
      const u = { id: nextId(), disabled: 0, created_at: '2026-01-01', ...data };
      s.users.push(u);
      record('createUser', data);
      return u;
    },
    updateUser: (id, data) => {
      const u = byId(s.users, id);
      if (u) Object.assign(u, data);
      record('updateUser', id, data);
      return u;
    },
    countActiveAdmins: (exceptId) => s.users.filter((u) => u.role === 'admin' && !u.disabled && u.id !== exceptId).length,
    deleteUser: (id) => {
      s.users = s.users.filter((u) => u.id !== Number(id));
      record('deleteUser', id);
    },

    listProjects: () => s.projects.slice().sort((a, b) => a.sort - b.sort || a.id - b.id),
    getProject: (id) => byId(s.projects, id),
    nextProjectSort: () => Math.max(0, ...s.projects.map((p) => p.sort)) + 1,
    createProject: (data) => {
      const row = { id: nextId(), archived: 0, ...data };
      s.projects.push(row);
      record('createProject', data);
      return row;
    },
    updateProject: (id, data) => {
      const p = byId(s.projects, id);
      Object.assign(p, data);
      record('updateProject', id, data);
      return p;
    },
    projectCounts: (id) => ({
      orders: s.orders.filter((o) => inProject(o, id)).length,
      parts: s.customParts.filter((p) => inProject(p, id)).length,
      tasks: s.softwareTasks.filter((t) => inProject(t, id)).length,
      requests: s.softwareRequests.filter((r) => inProject(r, id)).length,
    }),
    deleteProject: (id) => {
      s.mechanisms = s.mechanisms.filter((m) => !inProject(m, id));
      s.projects = s.projects.filter((p) => p.id !== Number(id));
      record('deleteProject', id);
    },
    copyMechanisms: (fromId, toId) => {
      for (const m of s.mechanisms.filter((x) => inProject(x, fromId))) s.mechanisms.push({ id: nextId(), name: m.name, color: m.color, sort: m.sort, project_id: Number(toId) });
      record('copyMechanisms', fromId, toId);
    },

    listMechanisms: (projectId) => s.mechanisms.filter((m) => inProject(m, projectId)),
    listAllMechanisms: () => s.mechanisms.slice(),
    getMechanism: (id) => byId(s.mechanisms, id),
    findMechanismByName: (projectId, name) => s.mechanisms.find((m) => inProject(m, projectId) && m.name === name) ?? null,
    nextMechanismSort: (projectId) => Math.max(0, ...s.mechanisms.filter((m) => inProject(m, projectId)).map((m) => m.sort || 0)) + 1,
    createMechanism: (data) => {
      const row = { id: nextId(), ...data };
      s.mechanisms.push(row);
      record('createMechanism', data);
      return row;
    },
    updateMechanism: (id, data) => {
      const m = byId(s.mechanisms, id);
      Object.assign(m, data);
      record('updateMechanism', id, data);
      return m;
    },

    getOrder: (id) => byId(s.orders, id),
    listOrders: (projectId) => s.orders.filter((o) => inProject(o, projectId)),
    listOrdersBySupplier: (projectId) => s.orders.filter((o) => inProject(o, projectId)).sort((a, b) => String(a.supplier).localeCompare(String(b.supplier))),
    ordersByIds: (ids) => s.orders.filter((o) => ids.includes(o.id)),
    ordersNeededFor: (supplier, projectId) => s.orders.filter((o) => o.supplier === supplier && o.status === 'needed' && inProject(o, projectId)),
    insertOrder: (data) => {
      const row = { id: nextId(), status: 'needed', ...data };
      s.orders.push(row);
      record('insertOrder', data);
      return row;
    },
    updateOrder: (id, data, extra = '') => {
      const o = byId(s.orders, id);
      if (!o) return null;
      Object.assign(o, data);
      record('updateOrder', id, data, extra);
      return o;
    },

    deleteOrder: (id) => {
      s.orders = s.orders.filter((o) => o.id !== Number(id));
      record('deleteOrder', id);
    },

    findInventoryMatch: (order) => s.inventory.find((i) => i.name === order.name) ?? null,
    getInventory: (id) => byId(s.inventory, id),
    addToInventory: (id, qty, extra = {}) => {
      const item = byId(s.inventory, id);
      item.quantity += qty;
      Object.assign(item, extra);
      record('addToInventory', id, qty, extra);
      return item;
    },
    updateInventory: (id, data) => {
      const item = byId(s.inventory, id);
      Object.assign(item, data);
      record('updateInventory', id, data);
      return item;
    },
    insertInventory: (data) => {
      const row = { id: nextId(), quantity: 0, ...data };
      s.inventory.push(row);
      record('insertInventory', data);
      return row;
    },

    listBoardColumns: () => s.columns.slice(),

    // Software board. softwareDoneSql returns a marker the tests can look for instead of SQL.
    listSoftwareStages: () => s.softwareStages.slice().sort((a, b) => a.sort - b.sort || a.id - b.id),
    nextSoftwareStageSort: () => Math.max(0, ...s.softwareStages.map((x) => x.sort)) + 1,
    createSoftwareStage: (data) => {
      const row = { id: nextId(), ...data };
      s.softwareStages.push(row);
      record('createSoftwareStage', data);
      return row;
    },
    updateSoftwareStage: (id, data) => {
      const row = byId(s.softwareStages, id);
      if (row) Object.assign(row, data);
      record('updateSoftwareStage', id, data);
      return row;
    },
    deleteSoftwareStage: (id, fallbackId) => {
      for (const t of s.softwareTasks) if (t.stage_id === Number(id)) t.stage_id = fallbackId;
      s.softwareStages = s.softwareStages.filter((x) => x.id !== Number(id));
      record('deleteSoftwareStage', id, fallbackId);
    },
    listSoftwareTasks: (projectId) => s.softwareTasks.filter((t) => inProject(t, projectId)).sort((a, b) => a.sort - b.sort || a.id - b.id),
    getSoftwareTask: (id) => byId(s.softwareTasks, id),
    insertSoftwareTask: (data) => {
      const mine = s.softwareTasks.filter((t) => inProject(t, data.project_id));
      const number = Math.max(0, ...mine.map((t) => t.number || 0)) + 1;
      const sort = Math.max(0, ...mine.filter((t) => (t.stage_id ?? null) === (data.stage_id ?? null)).map((t) => t.sort)) + 1;
      const row = { id: nextId(), ...data, number, sort };
      s.softwareTasks.push(row);
      record('insertSoftwareTask', data);
      return row;
    },
    updateSoftwareTask: (id, data, extraSql = '') => {
      const row = byId(s.softwareTasks, id);
      if (row) Object.assign(row, data);
      if (row && extraSql) row.lastExtra = extraSql;
      record('updateSoftwareTask', id, data, extraSql);
      return row;
    },
    deleteSoftwareTask: (id) => {
      s.softwareTasks = s.softwareTasks.filter((t) => t.id !== Number(id));
      record('deleteSoftwareTask', id);
    },
    softwareTasksInStage: (projectId, stageId, exceptId) => s.softwareTasks
      .filter((t) => inProject(t, projectId) && (t.stage_id ?? null) === (stageId ?? null) && t.id !== Number(exceptId))
      .sort((a, b) => a.sort - b.sort || a.id - b.id).map(({ id, sort }) => ({ id, sort })),
    listSoftwareRequests: (projectId) => s.softwareRequests.filter((r) => inProject(r, projectId)),
    getSoftwareRequest: (id) => byId(s.softwareRequests, id),
    insertSoftwareRequest: (data) => {
      const row = { id: nextId(), task_id: null, ...data };
      s.softwareRequests.push(row);
      record('insertSoftwareRequest', data);
      return row;
    },
    updateSoftwareRequest: (id, data) => {
      const row = byId(s.softwareRequests, id);
      if (row) Object.assign(row, data);
      record('updateSoftwareRequest', id, data);
      return row;
    },
    deleteSoftwareRequest: (id) => {
      s.softwareRequests = s.softwareRequests.filter((r) => r.id !== Number(id));
      record('deleteSoftwareRequest', id);
    },
    finishRequestsForTask: (taskId) => {
      for (const r of s.softwareRequests) {
        if (r.task_id === Number(taskId) && !['Fixed', 'Done', "Won't fix", 'Declined'].includes(r.status)) r.status = r.kind === 'bug' ? 'Fixed' : 'Done';
      }
      record('finishRequestsForTask', taskId);
    },
    softwareDoneSql: (stageId) => `done(${stageId ?? 'backlog'})`,
    nextCardSort: (columnId, projectId) => {
      const sorts = s.customParts.filter((p) => p.column_id === Number(columnId) && inProject(p, projectId)).map((p) => p.sort);
      return sorts.length ? Math.max(...sorts) + 1 : 1;
    },
    cardsInColumn: (columnId, excludeId, projectId) => s.customParts
      .filter((p) => p.column_id === Number(columnId) && p.id !== Number(excludeId) && inProject(p, projectId))
      .sort((a, b) => a.sort - b.sort),
    getCustomPart: (id) => byId(s.customParts, id),
    insertCustomPart: (data) => {
      const row = { id: nextId(), ...data };
      s.customParts.push(row);
      record('insertCustomPart', data);
      return row;
    },
    updateCustomPart: (id, data, extra = '') => {
      const p = byId(s.customParts, id);
      Object.assign(p, data);
      record('updateCustomPart', id, data, extra);
      return p;
    },
    listCustomParts: (projectId) => s.customParts.filter((p) => inProject(p, projectId)),
    listAttachedPartFiles: () => [],
    listPartFilesFor: () => [],
    attachPartFile: (partId, fileId, userId) => record('attachPartFile', partId, fileId, userId),
    insertPartFile: (data) => {
      const row = { id: nextId(), ...data };
      s.partFiles.push(row);
      return row;
    },
    getPartFile: (id) => byId(s.partFiles, id),
    deletePartFile: (id) => {
      s.partFiles = s.partFiles.filter((f) => f.id !== Number(id));
    },

    listTasksFor: (partId) => s.tasks.filter((t) => t.custom_part_id === Number(partId)).sort((a, b) => a.sort - b.sort),
    listAllTasks: () => s.tasks.slice().sort((a, b) => a.custom_part_id - b.custom_part_id || a.sort - b.sort),
    getTask: (id) => byId(s.tasks, id),
    nextTaskSort: (partId) => {
      const sorts = s.tasks.filter((t) => t.custom_part_id === Number(partId)).map((t) => t.sort);
      return sorts.length ? Math.max(...sorts) + 1 : 1;
    },
    insertTask: (data) => {
      const row = { id: nextId(), done: 0, ...data };
      s.tasks.push(row);
      record('insertTask', data);
      return row;
    },
    updateTask: (id, data, extra = '') => {
      const t = byId(s.tasks, id);
      Object.assign(t, data);
      record('updateTask', id, data, extra);
      return t;
    },
    taskDoneTimestamps: (done) => (done ? 'done_at = NOW' : 'done_at = NULL, done_by = NULL'),
    deleteTask: (id) => {
      s.tasks = s.tasks.filter((t) => t.id !== Number(id));
      record('deleteTask', id);
    },

    listVendors: () => [],
    findVendorByName: () => null,
    countVendors: () => 0,
    createVendor: (data) => ({ id: nextId(), ...data }),
  };

  return { store, state: s };
}
