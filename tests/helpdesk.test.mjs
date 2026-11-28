import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LAYOUT, dashboardPeople, helpdeskSection } from '../src/dashboard.mjs';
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
