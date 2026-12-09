// GitHub, wired to the team's saved read-only token. The logic lives in github-core.js.
// The token is stored in the settings table and is never sent back to the browser.
import * as data from './data.js';
import { createGithubClient, linkTasks } from './github-core.js';

export { linkTasks };

const KEY_TOKEN = 'github_token';

const client = createGithubClient({ getToken: () => data.getSetting(KEY_TOKEN) || '' });

export const isConfigured = client.isConfigured;
export const testConnection = client.testConnection;
export const repoActivity = client.repoActivity;

export function saveToken(token) {
  data.setSetting(KEY_TOKEN, String(token || '').trim());
  client.clearCache();
}
