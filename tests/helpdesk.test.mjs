import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DASHBOARD_CSS, DEFAULT_LAYOUT, dashboardPeople, helpdeskSection, mrDetail } from '../src/dashboard.mjs';
import { JiraClient } from '../src/jira.mjs';

const ctx = { name: 'Bob Example', avatars: {}, now: Date.parse('2026-01-03T00:00:00Z') };

test('getHelpdeskTickets runs the configured query', async (t) => {
  let asked = '';
  t.mock.method(globalThis, 'fetch', async (url) => {
    asked = new URL(url).searchParams.get('jql');
    return Response.json({ total: 60, issues: [{ key: 'HELP-1', fields: { summary: 'Printer <on> fire', status: { name: 'Waiting', statusCategory: { key: 'indeterminate' } }, assignee: null } }] });
  });
  const jira = new JiraClient({ url: 'https://jira.example.com', token: 't', helpdeskJql: 'project = HELP' });
  const data = await jira.getHelpdeskTickets();
  assert.equal(asked, 'project = HELP');
  assert.equal(data.total, 60);
  assert.deepEqual(
    [data.tickets[0].key, data.tickets[0].assignee, data.tickets[0].url],
    ['HELP-1', 'Unassigned', 'https://jira.example.com/browse/HELP-1'],
  );
  const html = helpdeskSection({ data }, ctx);
  assert.match(html, /<li class="hd" [^>]*data-issue="HELP-1" role="button"/);
  assert.match(html, /Printer &lt;on&gt; fire/);
  assert.match(html, /59 more in Jira/);
});

test('helpdeskSection: not configured, failed and empty', () => {
  assert.match(helpdeskSection({ off: true }, ctx), /not configured/);
  assert.match(helpdeskSection({ error: 'Could not read Jira right now.' }, ctx), /Could not read Jira/);
  assert.match(helpdeskSection({ data: { total: 0, tickets: [] } }, ctx), /No open helpdesk tickets/);
});

test('the Helpdesk card is part of the overview and its people are known', () => {
  assert.ok(DEFAULT_LAYOUT.rows.some((r) => r.cols.some((c) => c.cards.includes('helpdesk'))));
  const people = dashboardPeople({ mrs: {}, sprint: {}, alerts: {}, meetings: {}, leave: {}, helpdesk: { data: { tickets: [{ assignee: 'Alice Example', reporter: 'Carol Example' }] } } });
  assert.ok(people.has('Alice Example') && people.has('Carol Example'));
});

test('cachedHelpdeskTickets: served from the cache, refreshed behind, kept across restarts', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helpdesk-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  let fail = false;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    if (fail) return new Response('', { status: 500 });
    return Response.json({ total: 1, issues: [{ key: `HELP-${calls}`, fields: {} }] });
  });
  const options = { url: 'https://jira.example.com', token: 't', helpdeskJql: 'project = HELP', helpdeskCacheFile: path.join(dir, 'cache.json') };
  const jira = new JiraClient(options);
  assert.equal((await jira.cachedHelpdeskTickets()).tickets[0].key, 'HELP-1');
  assert.equal((await jira.cachedHelpdeskTickets()).tickets[0].key, 'HELP-1');
  assert.equal(calls, 1);
  const later = Date.now() + 120_000;
  assert.equal((await jira.cachedHelpdeskTickets({ now: later })).tickets[0].key, 'HELP-1', 'the old list at once');
  await jira.helpdeskLoading;
  assert.equal((await jira.cachedHelpdeskTickets()).tickets[0].key, 'HELP-2');
  fail = true;
  const restarted = new JiraClient(options);
  assert.equal((await restarted.cachedHelpdeskTickets({ now: later })).tickets[0].key, 'HELP-2');
  // Another query does not take this list.
  assert.equal(new JiraClient({ ...options, helpdeskJql: 'project = OTHER' }).helpdesk, null);
});

test('the Ticketing view shows the Helpdesk card', () => {
  const css = [].concat(DASHBOARD_CSS).join('');
  const rules = css.match(/\.dash\[data-view=sprint\] \.box:not\([^{,]*/g);
  assert.ok(rules.length);
  for (const rule of rules) assert.match(rule, /data-sec=helpdesk/);
});

test('findIssueKeys: only keys of existing projects, each once', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([{ key: 'APP' }, { key: 'OPS' }]));
  const jira = new JiraClient({ url: 'https://jira.example.com', token: 't' });
  assert.deepEqual(await jira.findIssueKeys('Closes APP-12, see OPS-3 and APP-12; UTF-8, SHA-256'), ['APP-12', 'OPS-3']);
});

test('the merge request panel: tickets in the header and in the description', () => {
  const mr = { iid: 1, title: 'x', state: 'opened', web_url: 'https://gitlab.example.com/group/app/-/merge_requests/1', description: 'Closes APP-12, not APP-99.\n\n`APP-12` and [APP-12](https://jira.example.com/browse/APP-12)' };
  const { html } = mrDetail({ mr, approvals: {}, jobs: [], diffs: null }, { host: 'gitlab.example.com', avatars: {}, now: 0 }, '', { tickets: ['APP-12'] });
  assert.match(html, /<dt>Ticket<\/dt><dd><span class="dstate"><button type="button" class="tchip" data-issue="APP-12"/);
  assert.equal(html.match(/class="tref" data-issue="APP-12"/g).length, 1, 'not in code or links');
  assert.doesNotMatch(html, /data-issue="APP-99"/);
  assert.match(html, /<code>APP-12<\/code>/);
});
