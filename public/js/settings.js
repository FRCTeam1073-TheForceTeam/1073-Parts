// Settings tab: your account, team members, approval rules, mechanisms, suppliers.
import {
  h, api, money, toCents, fromCents, attempt, state, ROLE_LABEL, refresh, can, isMentor,
  openModal, closeModal, field, toast, prefs, setTheme, setSize, seg, render, currentProject, setProject,
  PROJECT_TYPE_LABEL, projectType, isEmProject, typeChangeMessage,
} from './core.js';

function accountCard() {
  const name = h('input', { type: 'text', value: state.user.display_name });
  const current = h('input', { type: 'password', autocomplete: 'current-password' });
  const next = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters' });
  return h('div', { class: 'card' },
    h('h3', {}, 'My account'),
    h('p', { class: 'note' }, `Signed in as ${state.user.username} · ${ROLE_LABEL[state.user.role]}`),
    h('div', { class: 'form' },
      field('Display name', name, 'full'),
      field('Current password', current),
      field('New password', next)),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
      const body = { display_name: name.value.trim() };
      if (next.value) Object.assign(body, { current_password: current.value, new_password: next.value });
      const ok = await attempt(() => api('PATCH', '/api/me', body), next.value ? 'Password changed' : 'Saved');
      if (ok) refresh();
    } }, 'Save')));
}

function userRow(u) {
  const self = u.id === state.user.id;
  const role = h('select', { disabled: self, 'aria-label': 'Role', onchange: (e) => attempt(() => api('PATCH', `/api/users/${u.id}`, { role: e.target.value }), 'Role updated').then(refresh) },
    Object.entries(ROLE_LABEL).map(([v, l]) => h('option', { value: v, selected: u.role === v }, l)));
  return h('tr', { class: u.disabled ? 'muted' : '' },
    h('td', {}, h('div', { class: 'part-name' }, u.display_name, self ? ' (you)' : ''), h('div', { class: 'part-sub' }, u.username)),
    h('td', {}, can('admin') ? role : ROLE_LABEL[u.role]),
    h('td', { class: 'actions' }, can('admin') && !self ? [
      h('button', { class: 'btn small', onclick: () => resetPassword(u) }, 'Reset password'), ' ',
      h('button', { class: 'btn small', onclick: () => attempt(() => api('PATCH', `/api/users/${u.id}`, { disabled: !u.disabled }), u.disabled ? 'Re-enabled' : 'Disabled').then(refresh) },
        u.disabled ? 'Enable' : 'Disable'), ' ',
      h('button', { class: 'btn small danger', onclick: async () => {
        if (!confirm(`Delete ${u.display_name}'s account? Their part requests stay.`)) return;
        await attempt(() => api('DELETE', `/api/users/${u.id}`), 'Account deleted');
        refresh();
      } }, 'Delete'),
    ] : null));
}

function resetPassword(u) {
  const pw = h('input', { type: 'text', placeholder: 'At least 8 characters', autocomplete: 'off' });
  openModal(`New password for ${u.display_name}`, h('div', {},
    field('Temporary password', pw),
    h('p', { class: 'note' }, 'Give it to them in person; they can change it under Settings → My account. This signs them out everywhere.')), [
    h('button', { class: 'btn', onclick: closeModal }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: async () => {
      const ok = await attempt(() => api('PATCH', `/api/users/${u.id}`, { password: pw.value }), 'Password reset');
      if (ok) closeModal();
    } }, 'Set password'),
  ], 'narrow');
  pw.focus();
}

function addUserModal() {
  const display = h('input', { type: 'text', placeholder: 'e.g. Jordan Lee' });
  const username = h('input', { type: 'text', placeholder: 'e.g. jlee', autocomplete: 'off' });
  const pw = h('input', { type: 'text', placeholder: 'At least 8 characters', autocomplete: 'off' });
  const role = h('select', {}, Object.entries(ROLE_LABEL).map(([v, l]) => h('option', { value: v }, l)));
  display.addEventListener('input', () => {
    if (!username.dataset.touched) username.value = display.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
  });
  username.addEventListener('input', () => (username.dataset.touched = '1'));
  openModal('Add team member', h('div', { class: 'form' },
    field('Name', display), field('Username', username), field('Temporary password', pw), field('Role', role),
    h('p', { class: 'full note' }, 'Students can request parts and update inventory. Mentors also approve requests, place orders and manage budgets. Admins also manage accounts.')), [
    h('button', { class: 'btn', onclick: closeModal }, 'Cancel'),
    h('button', { class: 'btn primary', onclick: async () => {
      const ok = await attempt(() => api('POST', '/api/users', { display_name: display.value, username: username.value, password: pw.value, role: role.value }), 'Account created');
      if (!ok) return;
      closeModal();
      refresh();
    } }, 'Create account'),
  ], 'narrow');
  display.focus();
}

function teamCard() {
  return h('div', { class: 'card wide' },
    h('div', { class: 'row between' }, h('h3', {}, 'Team members'),
      can('admin') ? h('button', { class: 'btn primary small', onclick: addUserModal }, '+ Add member') : null),
    h('table', { class: 'plain' }, h('tbody', {}, state.users.map(userRow))));
}

function approvalCard() {
  const s = state.settings;
  const on = h('input', { type: 'checkbox', checked: s.require_approval === '1' });
  const threshold = h('input', { type: 'number', min: 0, step: '1', value: fromCents(s.approval_threshold_cents) || '0' });
  return h('div', { class: 'card' },
    h('h3', {}, 'Approval'),
    h('label', { class: 'check-label' }, on, 'Student requests need a mentor\'s approval'),
    field('…unless the line total is at or under ($)', threshold),
    h('p', { class: 'note' }, 'Set to 0 to approve every student request. Approved requests are the only ones that go into carts. Mentor requests never need approval.'),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
      await attempt(() => api('PUT', '/api/settings', { require_approval: on.checked ? '1' : '0', approval_threshold_cents: toCents(threshold.value) || 0 }), 'Saved');
      refresh();
    } }, 'Save')));
}

// Projects: one per robot or season. Each has its own board, orders, mechanisms and budget; inventory is shared.
// EM / Software picker used when adding a project and on each project row.
function typeSelect(value, { disabled = false, label, onchange }) {
  return h('select', { class: 'project-type', disabled, 'aria-label': label, title: 'Project type', onchange },
    Object.entries(PROJECT_TYPE_LABEL).map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
}

function projectsCard() {
  const mentor = isMentor();
  const rows = state.projects.map((p) => h('div', { class: 'project-row' + (p.archived ? ' archived' : '') },
    h('input', { type: 'text', value: p.name, disabled: !mentor, 'aria-label': 'Project name',
      onchange: (e) => attempt(() => api('PATCH', `/api/projects/${p.id}`, { name: e.target.value }), 'Renamed').then(refresh) }),
    typeSelect(projectType(p), {
      disabled: !mentor,
      label: `Type of ${p.name}`,
      onchange: async (e) => {
        const type = e.target.value;
        if (!confirm(typeChangeMessage(p, type))) { e.target.value = projectType(p); return; }
        if (await attempt(() => api('PATCH', `/api/projects/${p.id}`, { type }), `${p.name} is now ${PROJECT_TYPE_LABEL[type]}`)) refresh();
        else e.target.value = projectType(p);
      },
    }),
    p.id === state.project ? h('span', { class: 'pill' }, 'Open now')
      : h('button', { class: 'btn small', onclick: () => attempt(() => setProject(p.id)) }, 'Open'),
    p.archived ? h('span', { class: 'pill' }, 'Archived') : null,
    mentor ? h('button', { class: 'btn small', title: p.archived ? 'Show it in the project list again' : 'Hide it from the project list; nothing is deleted',
      onclick: () => attempt(() => api('PATCH', `/api/projects/${p.id}`, { archived: !p.archived }), p.archived ? 'Restored' : 'Archived').then(refresh) },
    p.archived ? 'Restore' : 'Archive') : null,
    mentor ? h('button', { class: 'btn small danger', title: 'Only an empty project can be deleted', onclick: async () => {
      if (!confirm(`Delete the project "${p.name}" and its mechanisms? This can't be undone.`)) return;
      if (await attempt(() => api('DELETE', `/api/projects/${p.id}`), 'Project deleted')) refresh();
    } }, 'Delete') : null));

  const newName = h('input', { type: 'text', placeholder: 'e.g. 2027 Robot', 'aria-label': 'New project name' });
  const copy = h('input', { type: 'checkbox', checked: true });
  // Only offered from an EM project (it has mechanisms to copy) when the new project is EM too.
  const copyLabel = h('label', { class: 'check-label', hidden: !isEmProject() }, copy, `Start with the same mechanisms as ${currentProject()?.name || 'this project'}`);
  const newType = typeSelect('em', { label: 'New project type', onchange: () => { copyLabel.hidden = newType.value !== 'em' || !isEmProject(); } });
  const add = async () => {
    const name = newName.value.trim();
    if (!name) return newName.focus();
    const created = await attempt(() => api('POST', '/api/projects', { name, type: newType.value, copy_mechanisms: copy.checked }), `Added ${name}`);
    if (created) await attempt(() => setProject(created.id));
  };
  newName.addEventListener('keydown', (e) => e.key === 'Enter' && add());

  return h('div', { class: 'card' }, h('h3', {}, 'Projects'),
    h('p', { class: 'note' }, 'One per robot, season or team. Each project has its own board, orders, mechanisms and budget. Inventory, board stages and the team are shared. Switch projects from the menu next to the logo.'),
    h('p', { class: 'note' }, 'EM projects (electrical and mechanical) have every tab. Software projects have the board and My tasks.'),
    rows,
    mentor ? h('div', { class: 'project-add' },
      h('div', { class: 'mech-row' }, newName, newType, h('button', { class: 'btn primary small', onclick: add }, 'Add project')),
      copyLabel) : null);
}

function mechanismsCard() {
  const mentor = isMentor();
  const mechList = h('div', {}, state.mechanisms.map((m) => h('div', { class: 'mech-row' },
    h('input', { type: 'color', value: m.color, disabled: !mentor, 'aria-label': 'Color', onchange: (e) => attempt(() => api('PATCH', `/api/mechanisms/${m.id}`, { color: e.target.value })).then(refresh) }),
    h('input', { type: 'text', value: m.name, disabled: !mentor, 'aria-label': 'Name', onchange: (e) => attempt(() => api('PATCH', `/api/mechanisms/${m.id}`, { name: e.target.value })).then(refresh) }),
    h('span', { class: 'note mech-budget' }, m.budget_cents != null ? money(m.budget_cents) : ''),
    mentor ? h('button', { class: 'btn small danger', onclick: async () => {
      if (!confirm(`Remove "${m.name}"? ${em ? 'Parts' : 'Tasks'} in it become Unassigned.`)) return;
      await attempt(() => api('DELETE', `/api/mechanisms/${m.id}`));
      refresh();
    } }, 'Remove') : null)));

  const em = isEmProject();
  const newName = h('input', { type: 'text', placeholder: em ? 'New mechanism (e.g. Hood)' : 'New subsystem (e.g. Vision)' });
  const newColor = h('input', { type: 'color', value: '#0ea5e9', 'aria-label': 'Color' });
  const add = async () => {
    if (!newName.value.trim()) return;
    await attempt(() => api('POST', '/api/mechanisms', { name: newName.value.trim(), color: newColor.value }));
    refresh();
  };
  newName.addEventListener('keydown', (e) => e.key === 'Enter' && add());

  return h('div', { class: 'card' }, h('h3', {}, `${em ? 'Mechanisms' : 'Subsystems'} · ${currentProject()?.name || ''}`),
    h('p', { class: 'note' }, em
      ? 'Each project has its own mechanisms. Used to group parts and inventory. Set per-mechanism budgets on the Budget tab.'
      : 'The parts of the robot code tasks are filed under (Drivetrain, Vision, Autonomous...). Each software project has its own list.'),
    mechList,
    mentor ? h('div', { class: 'mech-row' }, newColor, newName, h('button', { class: 'btn primary small', onclick: add }, 'Add')) : null);
}

const CART_TEXT = {
  permalink: 'search · one-click cart',
  sequential: 'search · step-by-step cart',
  links: 'search · opens product pages',
  paste: 'paste part links · copy/paste cart',
};

function suppliersCard() {
  return h('div', { class: 'card' }, h('h3', {}, 'Suppliers'),
    h('p', { class: 'note' }, 'You can still add parts from any other supplier by typing them in.'),
    h('ul', { class: 'supplier-list' }, state.suppliers.filter((s) => !s.custom).map((s) => h('li', {},
      h('span', { class: 'dot', style: { background: s.color } }), ' ',
      h('a', { href: `https://${s.domain}`, target: '_blank', rel: 'noopener' }, s.name),
      h('span', { class: 'note' }, ` · ${CART_TEXT[s.cartMode]}${s.searchHint ? ` (${s.searchHint})` : ''}`)))));
}

// Manufacturing board columns (stages) and the list of processes offered on custom parts.
// Rows for editing a board's stages: color, name, move up/down, remove. base is the API path for the stages.
function stageRows(list, base, countFor, unit) {
  const swap = async (i, j) => {
    const order = [...list];
    [order[i], order[j]] = [order[j], order[i]];
    await attempt(() => Promise.all(order.map((c, k) => api('PATCH', `${base}/${c.id}`, { sort: k }))));
    refresh();
  };
  return list.map((c, i) => h('div', { class: 'mech-row' },
    h('input', { type: 'color', value: c.color, 'aria-label': 'Color', onchange: (e) => attempt(() => api('PATCH', `${base}/${c.id}`, { color: e.target.value })).then(refresh) }),
    h('input', { type: 'text', value: c.name, 'aria-label': 'Stage name', onchange: (e) => attempt(() => api('PATCH', `${base}/${c.id}`, { name: e.target.value })).then(refresh) }),
    h('button', { class: 'btn small icon', disabled: i === 0, title: 'Move left', 'aria-label': 'Move earlier', onclick: () => swap(i, i - 1) }, '↑'),
    h('button', { class: 'btn small icon', disabled: i === list.length - 1, title: 'Move right', 'aria-label': 'Move later', onclick: () => swap(i, i + 1) }, '↓'),
    h('button', { class: 'btn small danger', disabled: list.length === 1, onclick: async () => {
      const count = countFor(c);
      if (!confirm(`Remove the "${c.name}" stage?${count ? ` Its ${count} ${unit}(s) move to "${list.find((x) => x.id !== c.id).name}".` : ''}`)) return;
      await attempt(() => api('DELETE', `${base}/${c.id}`));
      refresh();
    } }, 'Remove')));
}

// Stages software tasks move through (shared by every software project). The Backlog is always there, before them.
function softwareStagesCard() {
  const list = state.softwareStages;
  const newName = h('input', { type: 'text', placeholder: 'New stage (e.g. Ready to merge)' });
  const newColor = h('input', { type: 'color', value: '#64748b', 'aria-label': 'Color' });
  const add = async () => {
    if (!newName.value.trim()) return;
    await attempt(() => api('POST', '/api/software-stages', { name: newName.value.trim(), color: newColor.value }));
    refresh();
  };
  newName.addEventListener('keydown', (e) => e.key === 'Enter' && add());
  return h('div', { class: 'card' }, h('h3', {}, 'Software board'),
    h('p', { class: 'note' }, 'Stages software tasks move through, left to right, after the Backlog. The last stage counts as done. Shared by every software project; the manufacturing board has its own stages.'),
    stageRows(list, '/api/software-stages', (c) => state.softwareTasks.filter((t) => t.stage_id === c.id).length, 'task'),
    h('div', { class: 'mech-row' }, newColor, newName, h('button', { class: 'btn primary small', onclick: add }, 'Add')));
}

// A software project's GitHub repository and the EM project it pairs with (mentors edit).
function softwareProjectCard() {
  const project = currentProject();
  const mentor = isMentor();
  const repo = h('input', { type: 'text', value: project.github_repo || '', disabled: !mentor, spellcheck: false, class: 'mono',
    placeholder: 'FRCTeam1073-TheForceTeam/Robot2027' });
  const ems = state.projects.filter((p) => projectType(p) === 'em');
  const pair = h('select', { disabled: !mentor },
    h('option', { value: '' }, 'Not paired'),
    ems.map((p) => h('option', { value: p.id, selected: p.id === project.linked_project_id }, p.name + (p.archived ? ' (archived)' : ''))));
  const save = async () => {
    const res = await attempt(() => api('PATCH', `/api/projects/${project.id}`, { github_repo: repo.value, linked_project_id: pair.value ? Number(pair.value) : null }), 'Saved');
    if (res) { state.github = null; refresh(); }
  };
  return h('div', { class: 'card' }, h('h3', {}, 'Repository'),
    h('p', { class: 'note' }, 'The GitHub repository this project\'s code is in. Each task then shows its branch and pull request: a branch whose name starts with the task number (',
      h('code', {}, '14-vision-pose'), ' for #14) is linked on its own.'),
    state.githubConnected ? null : h('p', { class: 'note' }, can('admin')
      ? 'No GitHub token is saved yet, so only a public repository can be read (60 lookups an hour). Add a read-only token under System, GitHub.'
      : 'No GitHub token is saved yet, so only a public repository can be read. An admin can add one.'),
    h('div', { class: 'form' },
      field('Repository (owner/name or link)', repo, 'full'),
      field('Paired EM project', pair, 'full'),
      h('p', { class: 'note full' }, 'The board\'s Software / Mechanical switch jumps between this project and its paired EM project.')),
    mentor ? h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: save }, 'Save')) : null);
}

// The team's read-only GitHub token (admins). Never shown again once saved.
function githubCard() {
  const token = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'github_pat_…', spellcheck: false });
  return h('div', { class: 'card' }, h('h3', {}, 'GitHub'),
    h('p', { class: state.githubConnected ? 'ok-box' : 'note' },
      state.githubConnected ? 'Connected. Software boards show branches, pull requests and checks.' : 'Not connected. Public repositories still work, with GitHub\'s limit of 60 lookups an hour.'),
    h('p', { class: 'note' }, 'Create a fine-grained token at ',
      h('a', { href: 'https://github.com/settings/personal-access-tokens/new', target: '_blank', rel: 'noopener' }, 'github.com/settings/personal-access-tokens'),
      '. Choose the team\'s organization as the owner, pick the robot code repositories, and give it read-only access to Contents, Pull requests, Commit statuses and Checks. Nothing else is needed: this site never changes anything on GitHub. The token stays on this server and is never shown again.'),
    h('div', { class: 'form' }, field('Token', token, 'full')),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: async () => {
        const res = await attempt(() => api('PUT', '/api/github/token', { token: token.value }));
        if (res) { toast(`Connected to GitHub as ${res.login}`); state.github = null; refresh(); }
      } }, state.githubConnected ? 'Replace token' : 'Connect'),
      state.githubConnected ? h('button', { class: 'btn danger', onclick: async () => {
        if (!confirm('Disconnect GitHub? Private repositories will stop showing branches and pull requests.')) return;
        await attempt(() => api('DELETE', '/api/github/token'), 'Disconnected');
        state.github = null;
        refresh();
      } }, 'Disconnect') : null));
}

function boardCard() {
  const cols = state.columns;
  const rows = stageRows(cols, '/api/board-columns', (c) => state.customParts.filter((p) => p.column_id === c.id).length, 'part');

  const newName = h('input', { type: 'text', placeholder: 'New stage (e.g. Powder coat)' });
  const newColor = h('input', { type: 'color', value: '#64748b', 'aria-label': 'Color' });
  const add = async () => {
    if (!newName.value.trim()) return;
    await attempt(() => api('POST', '/api/board-columns', { name: newName.value.trim(), color: newColor.value }));
    refresh();
  };
  newName.addEventListener('keydown', (e) => e.key === 'Enter' && add());

  const processes = h('textarea', { rows: 6 }, state.settings.processes || '');
  return h('div', { class: 'card' }, h('h3', {}, 'Manufacturing board'),
    h('p', { class: 'note' }, 'Stages custom parts move through, left to right. The last stage counts as done.'),
    rows,
    h('div', { class: 'mech-row' }, newColor, newName, h('button', { class: 'btn primary small', onclick: add }, 'Add')),
    field('Processes (one per line)', processes),
    h('div', { class: 'row' }, h('button', { class: 'btn primary', onclick: async () => {
      await attempt(() => api('PUT', '/api/settings', { processes: processes.value.split('\n').map((p) => p.trim()).filter(Boolean).join('\n') }), 'Saved');
      refresh();
    } }, 'Save processes')));
}

// Admins connect the team's Onshape account so BOMs load straight from a document link.
function onshapeCard() {
  const access = h('input', { type: 'text', autocomplete: 'off', placeholder: 'Access key' });
  const secret = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Secret key' });
  const status = h('p', { class: state.onshapeConnected ? 'ok-box' : 'note' },
    state.onshapeConnected ? 'Connected. BOM import can load parts from Onshape links.' : 'Not connected.');
  return h('div', { class: 'card' }, h('h3', {}, 'Onshape'),
    status,
    h('p', { class: 'note' },
      'Create API keys at ', h('a', { href: 'https://dev-portal.onshape.com/keys', target: '_blank', rel: 'noopener' }, 'dev-portal.onshape.com/keys'),
      ' (sign in with an account that can see the team\'s documents, and give the key "Read" permission only). Paste both keys here. They stay on this server and are never shown again.'),
    h('div', { class: 'form' }, field('Access key', access), field('Secret key', secret)),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', onclick: async () => {
        const res = await attempt(() => api('PUT', '/api/onshape/keys', { access_key: access.value, secret_key: secret.value }));
        if (res) {
          toast(`Connected to Onshape as ${res.name}`);
          refresh();
        }
      } }, state.onshapeConnected ? 'Replace keys' : 'Connect'),
      state.onshapeConnected ? h('button', { class: 'btn danger', onclick: async () => {
        if (!confirm('Disconnect Onshape? BOM import will go back to CSV only.')) return;
        await attempt(() => api('DELETE', '/api/onshape/keys'), 'Disconnected');
        refresh();
      } }, 'Disconnect') : null));
}

// Vendors that aren't built in. Parts from them are tracked normally; they just can't be searched or carted.
function vendorsCard() {
  const mentor = isMentor();
  const rows = state.vendors.map((v) => h('div', { class: 'mech-row' },
    h('input', { type: 'color', value: v.color, disabled: !mentor, 'aria-label': 'Color', onchange: (e) => attempt(() => api('PATCH', `/api/vendors/${v.id}`, { color: e.target.value })).then(refresh) }),
    h('input', { type: 'text', value: v.name, disabled: !mentor, 'aria-label': 'Vendor name', onchange: (e) => attempt(() => api('PATCH', `/api/vendors/${v.id}`, { name: e.target.value }), 'Renamed (existing parts updated too)').then(refresh) }),
    h('input', { type: 'url', value: v.website || '', disabled: !mentor, placeholder: 'Website (optional)', 'aria-label': 'Website', onchange: (e) => attempt(() => api('PATCH', `/api/vendors/${v.id}`, { website: e.target.value.trim() || null })).then(refresh) }),
    mentor ? h('button', { class: 'btn small danger', onclick: async () => {
      if (!confirm(`Remove "${v.name}" from the vendor list? Parts already ordered from it keep the name.`)) return;
      await attempt(() => api('DELETE', `/api/vendors/${v.id}`));
      refresh();
    } }, 'Remove') : null));
  const name = h('input', { type: 'text', placeholder: 'Vendor name (e.g. Misumi, Amazon, local metal shop)' });
  const site = h('input', { type: 'url', placeholder: 'Website (optional)' });
  const add = async () => {
    if (!name.value.trim()) return name.focus();
    const ok = await attempt(() => api('POST', '/api/vendors', { name: name.value.trim(), website: site.value.trim() }), 'Vendor added');
    if (ok) refresh();
  };
  name.addEventListener('keydown', (e) => e.key === 'Enter' && add());
  return h('div', { class: 'card' }, h('h3', {}, 'Other vendors'),
    h('p', { class: 'note' }, 'Suppliers that aren\'t built in. Pick them from the Supplier list when adding a part; anyone can also add one there with "+ Other vendor…".'),
    rows.length ? rows : h('p', { class: 'note' }, 'None yet.'),
    h('div', { class: 'mech-row' }, name, site, h('button', { class: 'btn primary small', onclick: add }, 'Add')));
}

function appearanceCard() {
  return h('div', { class: 'card' }, h('h3', {}, 'Appearance'),
    h('p', { class: 'note' }, 'Saved on this browser only. Auto follows your computer\'s light/dark setting.'),
    seg([['auto', '◐ Auto'], ['light', '☀ Light'], ['dark', '☾ Dark']], prefs.get('theme', 'auto'), (t) => {
      setTheme(t);
      render();
    }),
    h('p', { class: 'note', style: { marginTop: '12px' } }, 'Size: Auto makes things a little bigger on large screens.'),
    seg([['auto', 'Auto'], ['small', 'Small'], ['normal', 'Normal'], ['large', 'Large']], prefs.get('size', 'auto'), (s) => {
      setSize(s);
      render();
    }));
}

function backupCard() {
  return h('div', { class: 'card' }, h('h3', {}, 'Backup'),
    h('p', { class: 'note' }, 'Downloads everything (orders, inventory, custom parts, accounts, photos and part files) as one .tar file. Keep a copy somewhere safe, like the team Google Drive.'),
    h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '/api/admin/backup' }, 'Download backup')));
}

// Settings: a side menu of sections (grouped by what they're about) and one section shown at a time.
// Each section is made of the cards above; only sections this person may use are listed.
const SETTINGS_SECTIONS = [
  { group: 'You', items: [
    { id: 'account', label: 'Account', cards: () => [accountCard()] },
    { id: 'appearance', label: 'Appearance', cards: () => [appearanceCard()] },
  ] },
  { group: 'Project', items: [
    { id: 'projects', label: 'Projects', cards: () => [projectsCard()] },
    { id: 'software', label: 'GitHub repository', show: () => !isEmProject(), title: () => `GitHub for ${currentProject()?.name || 'this project'}`, cards: () => [softwareProjectCard()] },
    { id: 'mechanisms', label: 'Mechanisms', labelFn: () => (isEmProject() ? 'Mechanisms' : 'Subsystems'),
      title: () => `${isEmProject() ? 'Mechanisms' : 'Subsystems'} for ${currentProject()?.name || 'this project'}`, cards: () => [mechanismsCard()] },
    { id: 'board', label: 'Board stages', show: isMentor, cards: () => [isEmProject() ? boardCard() : softwareStagesCard()] },
  ] },
  { group: 'Team', items: [
    { id: 'team', label: 'Members', show: isMentor, cards: () => [teamCard()] },
    { id: 'approvals', label: 'Approvals', show: isMentor, cards: () => [approvalCard()] },
  ] },
  { group: 'Buying', items: [
    { id: 'suppliers', label: 'Suppliers', cards: () => [suppliersCard(), vendorsCard()] },
  ] },
  { group: 'System', items: [
    { id: 'onshape', label: 'Onshape', show: () => can('admin'), cards: () => [onshapeCard()] },
    { id: 'github', label: 'GitHub', show: () => can('admin'), cards: () => [githubCard()] },
    { id: 'backup', label: 'Backup', show: () => can('admin'), cards: () => [backupCard()] },
  ] },
];

export function renderSettings() {
  const groups = SETTINGS_SECTIONS
    .map((g) => ({ ...g, items: g.items.filter((s) => !s.show || s.show()) }))
    .filter((g) => g.items.length);
  const all = groups.flatMap((g) => g.items);
  const current = all.find((s) => s.id === prefs.get('settingsSection', 'account')) || all[0];

  const nav = h('nav', { class: 'settings-nav', 'aria-label': 'Settings sections' },
    groups.map((g) => h('div', { class: 'settings-nav-group' },
      h('div', { class: 'settings-nav-title' }, g.group),
      g.items.map((s) => h('button', {
        type: 'button', class: 'settings-nav-item' + (s === current ? ' active' : ''), 'aria-current': s === current ? 'page' : null,
        onclick: () => { prefs.set('settingsSection', s.id); render(); },
      }, s.labelFn?.() || s.label)))));

  return h('div', { class: 'settings-layout' },
    nav,
    h('div', { class: 'settings-content' },
      h('h1', { class: 'settings-title' }, current.title?.() || current.labelFn?.() || current.label),
      current.cards()));
}
