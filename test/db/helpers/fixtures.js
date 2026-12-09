// Row builders for tests. Names are made unique so tests never collide with each other.
let counter = 0;
export const uniq = (prefix) => `${prefix}-${++counter}`;

export const makeUser = (data, overrides = {}) => data.createUser({
  username: uniq('user'), display_name: 'Test Person', password_hash: 'not-a-real-hash', role: 'student', ...overrides,
});

export const makeProject = (data, name = uniq('project'), overrides = {}) => data.createProject({ name, sort: data.nextProjectSort(), ...overrides });

// The project rows go in when a test doesn't say: the first project, made if the table is empty.
export const homeProject = (data) => data.listProjects()[0] || makeProject(data, 'Home');

export const makeOrder = (data, overrides = {}) => data.insertOrder({ name: uniq('part'), quantity: 1, project_id: homeProject(data).id, ...overrides });

export const makeInventory = (data, overrides = {}) => data.insertInventory({ name: uniq('item'), quantity: 0, ...overrides });

export const makeColumn = (data, name = uniq('column')) => data.createBoardColumn({ name, sort: data.nextBoardColumnSort() });

export const makeMechanism = (data, name = uniq('mechanism'), project = homeProject(data)) =>
  data.createMechanism({ name, sort: data.nextMechanismSort(project.id), project_id: project.id });

// A custom part at the end of the given column.
export const makePart = (data, column, overrides = {}) => {
  const projectId = overrides.project_id ?? homeProject(data).id;
  return data.insertCustomPart({
    name: uniq('part'), quantity: 1, column_id: column.id, sort: data.nextCardSort(column.id, projectId), project_id: projectId, ...overrides,
  });
};

export const makeSoftwareStage = (data, name = uniq('stage')) => data.createSoftwareStage({ name, sort: data.nextSoftwareStageSort() });

// A software task in a software project (made if not given), at the end of its stage (null = Backlog).
export const makeSoftwareTask = (data, project, overrides = {}) =>
  data.insertSoftwareTask({ title: uniq('task'), project_id: project.id, ...overrides });
