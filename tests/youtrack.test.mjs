import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JiraClient } from '../src/jira.mjs';
import { YouTrackClient, YouTrackHttpError } from '../src/youtrack.mjs';
import { routeIssueTrackers } from '../src/issue-trackers.mjs';
import { buildJiraIssueCard } from '../src/cards.mjs';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const YT = 'https://youtrack.example.test';
const JIRA = 'https://jira.example.test';

const ISSUE = {
  idReadable: 'NEW-7',
  summary: 'Move the thing',
  resolved: null,
  customFields: [
    { name: 'State', value: { name: 'In Progress', isResolved: false } },
    { name: 'Assignee', value: { fullName: 'Alice Example', login: 'alice' } },
    { name: 'Priority', value: { name: 'Major' } },
    { name: 'Type', value: { name: 'Bug' } },
  ],
};

function serve(routes) {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    const path = String(url).replace(/^https?:\/\/[^/]+\//, '');
    const hit = Object.entries(routes).find(([prefix]) => path.startsWith(prefix));
    const [status, body] = hit ? hit[1] : [404, {}];
    return { ok: status < 300, status, text: async () => JSON.stringify(body), json: async () => body };
  };
  return calls;
}

function clients() {
  const youtrack = new YouTrackClient({ url: YT, token: 'yt' });
  const jira = new JiraClient({ url: JIRA, token: 'jira' });
  return { youtrack, jira, router: routeIssueTrackers(jira, youtrack) };
}

test('without a configured YouTrack the router is the Jira client', () => {
  const jira = new JiraClient({ url: JIRA, token: 'jira' });
  assert.equal(routeIssueTrackers(jira, new YouTrackClient({})), jira);
});

test('YouTrack finds its own issue links, with or without slug or board parameter', () => {
  const { youtrack } = clients();
  const text = `see ${YT}/issue/new-7/some-title, ${YT}/agiles/1-2/current?issue=NEW-8 and ${JIRA}/browse/OLD-1`;
  assert.deepEqual(youtrack.findIssueLinks(text), [
    { key: 'NEW-7', url: `${YT}/issue/NEW-7`, tracker: 'youtrack' },
    { key: 'NEW-8', url: `${YT}/issue/NEW-8`, tracker: 'youtrack' },
  ]);
});

test('getIssue maps YouTrack fields to the Jira shape', async () => {
  serve({ 'api/issues/NEW-7': [200, ISSUE] });
  const { youtrack } = clients();
  assert.deepEqual(await youtrack.getIssue('new-7'), {
    key: 'NEW-7',
    summary: 'Move the thing',
    status: 'In Progress',
    statusCategory: 'indeterminate',
    assignee: 'Alice Example',
    priority: 'Major',
    issueType: 'Bug',
    url: `${YT}/issue/NEW-7`,
    tracker: 'youtrack',
  });
});

test('an unreadable YouTrack issue is an issue access error, not an auth alarm', async () => {
  serve({ 'api/issues/': [403, {}] });
  const alarms = [];
  const youtrack = new YouTrackClient({ url: YT, token: 'yt', onAuthError: (e) => alarms.push(e) });
  const err = await youtrack.getIssue('NEW-1').catch((e) => e);
  assert.ok(err instanceof YouTrackHttpError);
  assert.equal(err.isIssueAccessError, true);
  assert.deepEqual(alarms, []);
});

test('the router sends keys of YouTrack projects to YouTrack and the rest to Jira', async () => {
  const calls = serve({
    'api/admin/projects': [200, [{ shortName: 'NEW' }]],
    'api/issues/NEW-7': [200, ISSUE],
    'rest/api/2/issue/OLD-1': [200, { key: 'OLD-1', fields: { summary: 'Old', status: { name: 'Open' } } }],
  });
  const { router } = clients();
  assert.equal((await router.getIssue('NEW-7')).url, `${YT}/issue/NEW-7`);
  assert.equal((await router.getIssue('OLD-1')).url, `${JIRA}/browse/OLD-1`);
  assert.equal(calls.filter((c) => c.includes('admin/projects')).length, 1);

  // Links of both servers; a Jira link to a project that moved now opens YouTrack.
  const links = router.findIssueLinks(`${JIRA}/browse/OLD-1 ${YT}/issue/NEW-7 ${JIRA}/browse/NEW-9`);
  assert.deepEqual(links, [
    { key: 'NEW-7', url: `${YT}/issue/NEW-7`, tracker: 'youtrack' },
    { key: 'OLD-1', url: `${JIRA}/browse/OLD-1` },
    { key: 'NEW-9', url: `${YT}/issue/NEW-9`, tracker: 'youtrack' },
  ]);

  // Merge request branches and titles name the ticket the same way for both trackers.
  assert.deepEqual(router.findAssociatedIssue({ source_branch: 'feature/NEW-12-thing' }), { key: 'NEW-12', url: `${YT}/issue/NEW-12`, tracker: 'youtrack' });
  assert.deepEqual(router.findAssociatedIssue({ title: '[OLD-3] fix' }), { key: 'OLD-3', url: `${JIRA}/browse/OLD-3` });
  assert.equal(router.issueUrl('NEW-1'), `${YT}/issue/NEW-1`);
  assert.equal(router.baseUrl, JIRA);
});

test('a YouTrack ticket card says YouTrack in its header, a Jira one Jira', () => {
  const issue = { key: 'NEW-7', summary: 'S', status: 'Open', url: `${YT}/issue/NEW-7` };
  const yt = JSON.stringify(buildJiraIssueCard({ ...issue, tracker: 'youtrack' }));
  assert.match(yt, /YouTrack/);
  assert.doesNotMatch(yt, /Jira/);
  assert.match(JSON.stringify(buildJiraIssueCard(issue)), /Jira/);
});

test('a visitor\'s own YouTrack token: as() reads with it, keeps the project list, never raises the auth alert', async () => {
  const alerts = [];
  const youtrack = new YouTrackClient({ url: YT, token: 'bot-token', onAuthError: (e) => alerts.push(e) });
  youtrack.projects = { at: Date.now(), keys: new Set(['NEW']) };
  assert.equal(youtrack.as(''), youtrack, 'no token: the shared client');
  const mine = youtrack.as('perm:mine');
  assert.ok(mine.ownsKey('NEW-7'), 'the bot\'s project list still decides the tracker');
  const auth = [];
  globalThis.fetch = async (url, options) => {
    auth.push(options.headers.Authorization);
    return String(url).includes('NEW-8')
      ? { ok: false, status: 401, text: async () => 'no' }
      : { ok: true, status: 200, json: async () => ISSUE };
  };
  await mine.getIssueDetails('NEW-7');
  await assert.rejects(mine.getIssueDetails('NEW-8'));
  assert.deepEqual(auth, ['Bearer perm:mine', 'Bearer perm:mine']);
  assert.equal(alerts.length, 0, 'a refused personal token is not the service\'s auth problem');
  assert.equal(youtrack.token, 'bot-token');

  const jira = new JiraClient({ url: JIRA, token: 'jira' });
  const routed = routeIssueTrackers(jira, youtrack).as('jira-mine', 'perm:mine');
  assert.equal(routed.youtrack.token, 'perm:mine');
  assert.equal(routed.token, 'jira-mine');
  assert.equal(routeIssueTrackers(jira, youtrack).as('jira-mine').youtrack, youtrack, 'each tracker falls back to the shared token on its own');
});
