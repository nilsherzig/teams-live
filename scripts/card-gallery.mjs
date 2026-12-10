#!/usr/bin/env node
// Card gallery: builds every Adaptive Card the project can send, with fictional
// fixture data plus mobile worst cases (long titles, long paths, many people,
// long unbroken tokens), and writes them to stdout as JSON:
//   [{ "name": "mr-open", "card": { ...AdaptiveCard } }, ...]
// Used to render all cards at phone widths for a responsiveness audit.
//
// Runs with plain `node scripts/card-gallery.mjs`, no node_modules needed: it
// only imports modules that do not (transitively) import msteams-mcp.
//
// Not covered, because they live behind src/teams.mjs or src/watcher.mjs (they
// import msteams-mcp):
// - prepareRichMessages: its output is buildReplyCard (single or split into
//   parts), so the reply-* and reply-part-* entries stand in for it. Its
//   fallback for a plain-text message is exactly buildReplyCard(markdown).
// - makeRichMessage / watcher.buildMrCard / buildHelpText: wrappers around the
//   builders below.
// Not cards: src/users.mjs formatContactCard / formatWhereisCard /
// formatSearchResultsList return markdown, which the transport turns into a
// reply card; they are wrapped with buildReplyCard here.

import {
  buildCodePreviewCard,
  buildConfluencePageCard,
  buildJiraIssueCard,
  buildJobCard,
  buildMeetingCard,
  buildMarkdownCard,
  buildMergeRequestCard,
  buildMrListCard,
  buildOnCallCard,
  buildOnCallHandoverCard,
  buildOpsGenieAlertCard,
  buildOpsGenieNoticeCard,
  buildPipelineCard,
  buildReplyCard,
} from '../src/cards.mjs';
import { buildMultiMrCard } from '../src/card-multi-mr.mjs';
import { buildHelpCard } from '../src/card-help.mjs';
import { buildLeaderboardCard } from '../src/card-leaderboard.mjs';
import { buildDiceCard, pickOption, rollDice } from '../src/card-dice.mjs';
import { buildLifecycleCard } from '../src/lifecycle-card.mjs';
import { buildTvProgrammeCard, tvControlReply } from '../src/tv-cards.mjs';
import { fallbackAvatar } from '../src/card-user-row.mjs';
import { formatContactCard, formatWhereisCard } from '../src/users.mjs';

const GL = 'https://gitlab.example.com';
const OG = 'https://opsgenie.example.com';
const mrUrl = (project, iid) => `${GL}/${project}/-/merge_requests/${iid}`;

const NAMES = [
  'Alice Example', 'Bob Example', 'Carol Example', 'Dave Example', 'Erin Example',
  'Frank Example', 'Grace Example', 'Heidi Example', 'Ivan Example', 'Judy Example',
  'Karl Example', 'Lena Example',
];
const LONG_NAME = 'Maximiliane Alexandra von Example-Musterfrau';
const avatarsFor = (names) => Object.fromEntries(names.map((n) => [n, fallbackAvatar(n)]));
const AV = avatarsFor([...NAMES, LONG_NAME, 'Alice Example']);

const LONG_TITLE =
  'Refactor the authentication middleware to support multiple identity providers, token rotation and per-tenant session limits without breaking existing clients';
const LONG_PROJECT = 'example-organisation/platform-engineering/infrastructure/kubernetes-clusters/production-eu-central/cluster-addons-and-operators';
const LONG_TOKEN = 'averyveryverylongunbrokentokenwithoutanyspacesorseparatorsthatkeepsgoingandgoingandgoing1234567890abcdef';
const LONG_URL = 'https://docs.example.com/platform/guides/authentication/identity-providers/openid-connect/configuration-reference?section=token-rotation&tenant=example&utm_source=chat&utm_medium=card&utm_campaign=audit';

const baseMr = {
  iid: 1234,
  title: 'Add retry logic to the example webhook client',
  url: mrUrl('example-group/app', 1234),
  state: 'open',
  author: 'Alice Example',
  avatars: AV,
  approved: false,
  approvalsGiven: 0,
  approvalsRequired: 2,
  autoMerge: false,
  pipelineKnown: true,
  pipeline: { id: 98765, status: 'success', url: `${GL}/example-group/app/-/pipelines/98765` },
  jira: { key: 'EX-123', url: 'https://jira.example.com/browse/EX-123' },
  diffStats: { additions: 120, deletions: 34 },
};
const actionUrls = {
  approveUrl: 'https://approve.example.com/a/abc123',
  mergeUrl: 'https://approve.example.com/m/abc123',
  rebaseUrl: 'https://approve.example.com/r/abc123',
};

const entries = [];
const add = (name, card) => {
  if (!card) throw new Error(`gallery entry ${name} produced no card`);
  if (entries.some((e) => e.name === name)) throw new Error(`duplicate gallery name ${name}`);
  entries.push({ name, card });
};

// ---------------------------------------------------------------- merge requests
add('mr-open', buildMergeRequestCard(baseMr));
add('mr-open-unknown', buildMergeRequestCard({ ...baseMr, approved: null, autoMerge: null, pipeline: null, pipelineKnown: undefined, jira: null, diffStats: null }));
add('mr-draft', buildMergeRequestCard({ ...baseMr, draft: true, title: 'Draft: rework the example scheduler', pipeline: { id: 98766, status: 'running', url: `${GL}/x` } }));
add('mr-merged', buildMergeRequestCard({ ...baseMr, state: 'merged', approved: true, approvedBy: ['Bob Example'], approvalsGiven: 2 }));
add('mr-closed', buildMergeRequestCard({ ...baseMr, state: 'closed', pipeline: { id: 98767, status: 'canceled', url: `${GL}/x` }, reopenUrl: 'https://approve.example.com/o/abc123' }));
add('mr-rebase', buildMergeRequestCard({ ...baseMr, state: 'rebase', needsRebase: true, pipeline: { id: 98768, status: 'failed', url: `${GL}/x` }, ...actionUrls }));
add('mr-rebase-conflicts', buildMergeRequestCard({ ...baseMr, state: 'rebase', needsRebase: true, hasConflicts: true, ...actionUrls }));
add('mr-rebased', buildMergeRequestCard({ ...baseMr, state: 'rebased' }));
add('mr-approved-avatars', buildMergeRequestCard({ ...baseMr, approved: true, approvalsGiven: 2, approvedBy: ['Bob Example', 'Carol Example'], autoMerge: true, ...actionUrls }));
add('mr-approved-compact', buildMergeRequestCard({ ...baseMr, approved: true, approvalsGiven: 2, approvedBy: ['Bob Example', 'Carol Example'], autoMerge: true, ...actionUrls }, { compact: true }));
add('mr-open-compact', buildMergeRequestCard(baseMr, { compact: true }));
add('mr-actions-all', buildMergeRequestCard({ ...baseMr, approved: false, ...actionUrls }));
add('mr-long-title', buildMergeRequestCard({ ...baseMr, title: LONG_TITLE, author: LONG_NAME, ...actionUrls }));
add('mr-long-title-compact', buildMergeRequestCard({ ...baseMr, title: LONG_TITLE, author: LONG_NAME, approved: true, approvedBy: ['Bob Example'], ...actionUrls }, { compact: true }));
add('mr-long-project', buildMergeRequestCard({ ...baseMr, title: 'Bump chart', url: mrUrl(LONG_PROJECT, 77), jira: { key: 'PLATFORM-ENGINEERING-98765', url: 'https://jira.example.com/browse/PLATFORM-ENGINEERING-98765' }, pipeline: { id: 12345678, status: 'success', url: `${GL}/x` } }));
add('mr-unbroken-title', buildMergeRequestCard({ ...baseMr, title: LONG_TOKEN }));
add('mr-many-approvers', buildMergeRequestCard({ ...baseMr, approved: true, approvalsGiven: 8, approvalsRequired: 2, approvedBy: NAMES.slice(1, 9), autoMerge: true, ...actionUrls }));
add('mr-many-approvers-compact', buildMergeRequestCard({ ...baseMr, approved: true, approvalsGiven: 8, approvedBy: NAMES.slice(1, 9), ...actionUrls }, { compact: true }));
add('mr-youtrack', buildMergeRequestCard({ ...baseMr, jira: { key: 'EX-77', url: 'https://youtrack.example.com/issue/EX-77', tracker: 'youtrack' } }));
add('mr-partial-approval', buildMergeRequestCard({ ...baseMr, approved: false, approvalsGiven: 1, approvalsRequired: 3 }));

// ---------------------------------------------------------------- jobs and pipelines
add('job-failed', buildJobCard({ id: 5551234, name: 'integration-tests: [postgres, 15]', status: 'failed', project: 'example-group/app', stage: 'test', ref: 'feature/example-retry', duration: '4m 12s', failureReason: 'script_failure', url: `${GL}/x/-/jobs/5551234`, pipeline: { id: 98765, status: 'failed', url: `${GL}/x` }, mr: { iid: 1234, title: 'Add retry logic', url: mrUrl('example-group/app', 1234) } }));
add('job-success', buildJobCard({ id: 5551235, name: 'build', status: 'success', project: 'example-group/app', stage: 'build', ref: 'main', duration: '1m 03s', url: `${GL}/x/-/jobs/5551235` }));
add('job-long', buildJobCard({ id: 5551236, name: 'deploy-to-production-eu-central-1-with-canary-analysis-and-rollback', status: 'failed', project: LONG_PROJECT, stage: 'deploy', ref: 'release/2026.12.0-rc1-hotfix-for-the-long-branch-name-case', duration: '12h 40m 12s', failureReason: `runner_system_failure: ${LONG_TOKEN}`, url: `${GL}/x`, pipeline: { id: 12345678, status: 'running', url: `${GL}/x` }, mr: { iid: 1234, title: LONG_TITLE, url: mrUrl('example-group/app', 1234) } }));
for (const status of ['running', 'pending', 'canceled', 'skipped', 'manual']) {
  add(`job-${status}`, buildJobCard({ id: 600, name: `job-${status}`, status, project: 'example-group/app', stage: 'test', ref: 'main', url: `${GL}/x` }));
}
add('pipeline-failed', buildPipelineCard({ id: 98765, status: 'failed', project: 'example-group/app', ref: 'main', duration: '9m 31s', url: `${GL}/x`, mr: { iid: 1234, title: 'Add retry logic', url: mrUrl('example-group/app', 1234) } }));
add('pipeline-success', buildPipelineCard({ id: 98766, status: 'success', project: 'example-group/app', ref: 'main', duration: '3m 02s', url: `${GL}/x` }));
add('pipeline-running', buildPipelineCard({ id: 98767, status: 'running', project: 'example-group/app', ref: 'feature/x', url: `${GL}/x` }));
add('pipeline-yaml-errors', buildPipelineCard({ id: 98768, status: 'failed', project: LONG_PROJECT, ref: 'release/2026.12.0-rc1-hotfix-for-the-long-branch-name-case', yamlErrors: `jobs:deploy config contains unknown keys: ${LONG_TOKEN}, and the include 'templates/${LONG_TOKEN}.yml' could not be found`, url: `${GL}/x`, mr: { iid: 1234, title: LONG_TITLE, url: mrUrl('example-group/app', 1234) } }));

// ---------------------------------------------------------------- Jira / YouTrack / Confluence
add('jira-issue', buildJiraIssueCard({ key: 'EX-123', summary: 'Login page times out for users behind the proxy', url: 'https://jira.example.com/browse/EX-123', issueType: 'Bug', status: 'In Progress', statusCategory: 'indeterminate', priority: 'High', assignee: 'Alice Example', avatars: AV }));
add('jira-done', buildJiraIssueCard({ key: 'EX-124', summary: 'Document the release process', url: 'https://jira.example.com/browse/EX-124', issueType: 'Story', status: 'Done', statusCategory: 'done', priority: 'Low', assignee: '' }));
add('jira-long', buildJiraIssueCard({ key: 'PLATFORM-ENGINEERING-98765', summary: LONG_TITLE, url: 'https://jira.example.com/browse/X', issueType: 'Epic', status: 'Waiting for customer feedback on the proposed approach', statusCategory: 'new', priority: 'Blocker (needs immediate attention)', assignee: LONG_NAME, avatars: AV }));
add('youtrack-issue', buildJiraIssueCard({ tracker: 'youtrack', key: 'EX-77', summary: 'Crash when opening settings on tablets', url: 'https://youtrack.example.com/issue/EX-77', issueType: 'Task', status: 'In Review', priority: 'Normal', assignee: 'Bob Example', avatars: AV }));
add('confluence-page', buildConfluencePageCard({ title: 'Runbook: restoring the example database', url: 'https://confluence.example.com/wiki/spaces/OPS/pages/123', spaceName: 'Operations', spaceKey: 'OPS', author: 'Carol Example' }));
add('confluence-long', buildConfluencePageCard({ title: `${LONG_TITLE} (architecture decision record number 0042)`, url: 'https://confluence.example.com/x', spaceName: 'Platform Engineering and Site Reliability Knowledge Base', spaceKey: 'PLATFORMENGINEERINGKB', author: LONG_NAME }));

// ---------------------------------------------------------------- on-call and OpsGenie
add('oncall-one-per-queue', buildOnCallCard({ queues: [{ label: 'Platform', people: ['Carol Example'], avatars: AV }, { label: 'Support', people: ['Dave Example'], avatars: AV }], fallbackText: 'On-call' }));
add('oncall-many', buildOnCallCard({ queues: [{ label: 'Platform', people: ['Carol Example', 'Dave Example', 'Erin Example'], avatars: AV }, { label: 'Support', people: [], avatars: {} }, { label: 'Infrastructure and Site Reliability Engineering', people: [LONG_NAME, 'Frank Example'], avatars: AV }] }));

const alert = { id: 'a1b2c3d4-0000-4000-8000-000000000001', tinyId: '4211', message: 'Disk usage above 90% on example-node-01', priority: 'P2', status: 'open', acknowledged: false, owner: '', url: `${OG}/alert/detail/a1/details` };
add('og-alert-open', buildOpsGenieAlertCard(alert));
add('og-alert-ack', buildOpsGenieAlertCard({ ...alert, acknowledged: true, owner: 'Alice Example', avatars: AV, priority: 'P1' }));
add('og-alert-closed', buildOpsGenieAlertCard({ ...alert, status: 'closed', priority: 'P4', owner: 'Bob Example', avatars: AV }));
add('og-alert-long', buildOpsGenieAlertCard({ ...alert, message: `[FIRING:3] ${LONG_TITLE} ${LONG_TOKEN}`, owner: LONG_NAME, avatars: AV }));

const noticeActions = [
  { title: '✅ Acknowledge', url: `${OG}/ack`, style: 'positive' },
  { title: '✖️ Close', url: `${OG}/close`, style: 'destructive' },
];
const noticeAlert = { ...alert, priority: 'P1', queue: 'Platform On-Call', source: 'alertmanager.example.com', entity: 'example-node-01.example.com', createdAt: '2026-12-08T08:00:00Z', tags: ['disk', 'prod', 'eu-central'] };
add('og-notice-open-p1', buildOpsGenieNoticeCard(noticeAlert, { actions: noticeActions }));
add('og-notice-ack', buildOpsGenieNoticeCard({ ...noticeAlert, acknowledged: true, owner: 'alice.example@example.com', report: { acknowledgedBy: 'alice.example@example.com' } }, { actions: noticeActions.slice(1), avatars: AV }));
add('og-notice-snoozed', buildOpsGenieNoticeCard({ ...noticeAlert, priority: 'P3', snoozed: true }, { actions: noticeActions }));
add('og-notice-closed', buildOpsGenieNoticeCard({ ...noticeAlert, status: 'closed', priority: 'P3', report: { closedBy: 'bob.example@example.com' }, owner: 'bob.example@example.com' }, { actions: [], avatars: AV }));
add('og-notice-long', buildOpsGenieNoticeCard({
  ...noticeAlert,
  message: `${LONG_TITLE} ${LONG_TOKEN}`,
  count: 14,
  owner: 'maximiliane.alexandra.von.example-musterfrau@example.com',
  source: LONG_TOKEN,
  entity: `${LONG_PROJECT}/${LONG_TOKEN}`,
  tags: ['disk', 'prod', 'eu-central', 'kubernetes', 'node-pressure', 'example-team-platform', 'pagerduty-migrated', 'customer-impacting', 'ignored-ninth-tag'],
  description: `${LONG_TITLE}\n\n${'The node reported a sustained condition over several evaluation intervals and the automatic remediation did not succeed. '.repeat(8)}\n${LONG_URL}`,
}, { actions: noticeActions, avatars: AV }));
add('og-notice-count', buildOpsGenieNoticeCard({ ...noticeAlert, count: 3, priority: 'P2' }, { actions: noticeActions }));

const handover = { schedule: { label: 'Platform On-Call' }, now: [{ name: 'Carol Example' }], before: [{ name: 'Dave Example' }], until: '2026-12-15T07:00:00Z', next: { name: 'Erin Example', start: '2026-12-15T07:00:00Z' } };
add('handover-one', buildOnCallHandoverCard(handover, { avatars: AV }));
add('handover-two', buildOnCallHandoverCard({ ...handover, now: [{ name: 'Carol Example' }, { name: 'Frank Example' }], before: [{ name: 'Dave Example' }, { name: 'Erin Example' }] }, { avatars: AV, scheduleUrl: `${OG}/schedule/whoIsOnCall` }));
add('handover-long', buildOnCallHandoverCard({ ...handover, schedule: { label: 'Infrastructure and Site Reliability Engineering Follow-the-Sun Rotation' }, now: [{ name: LONG_NAME }, { name: 'Frank Example' }, { name: 'Grace Example' }], next: { name: LONG_NAME, start: '2026-12-15T07:00:00Z' } }, { avatars: AV, scheduleUrl: `${OG}/schedule/whoIsOnCall` }));
add('handover-nobody', buildOnCallHandoverCard({ ...handover, now: [], before: [{ name: 'Dave Example' }], next: null }, { avatars: AV }));

const meetingAt = Date.parse('2026-12-15T09:00:00Z');
const demoMeeting = {
  subject: 'Platform weekly sync',
  startTime: '2026-12-15T09:00:00Z',
  endTime: '2026-12-15T09:45:00Z',
  organizer: { name: 'Alice Example', email: 'alice@example.com' },
  isOnlineMeeting: true,
  joinUrl: 'https://teams.microsoft.com/l/meetup-join/example',
  threadId: '19:meeting_example@thread.v2',
  myResponse: 'Accepted',
  eventType: 'Occurrence',
  attendees: { total: 23, people: ['Bob Example', 'Carol Example', 'Dave Example', 'Erin Example', 'Frank Example', LONG_NAME, 'Grace Example', 'Heidi Example'].map((name) => ({ name })) },
};
add('meeting-soon', buildMeetingCard(demoMeeting, { phase: 'soon', now: meetingAt - 5 * 60_000, avatars: AV }));
add('meeting-live', buildMeetingCard(demoMeeting, { phase: 'live', now: meetingAt + 60_000, avatars: AV }));
add('meeting-ended', buildMeetingCard(demoMeeting, { phase: 'ended', avatars: AV }));
add('meeting-cancelled', buildMeetingCard({ ...demoMeeting, myResponse: 'Tentative' }, { phase: 'cancelled', avatars: AV }));
add('meeting-room-long', buildMeetingCard({ ...demoMeeting, subject: LONG_TITLE, isOnlineMeeting: false, joinUrl: '', threadId: '', location: 'Building B, 3rd floor, Conference room Example (large)', organizer: { name: LONG_NAME }, eventType: 'Single' }, { phase: 'soon', now: meetingAt - 3 * 60_000, avatars: AV }));

// ---------------------------------------------------------------- code previews
const codeLines = (start, texts, requested = []) => texts.map((text, i) => ({ n: start + i, text, ...(requested.includes(start + i) ? { requested: true } : {}) }));
const preview = (path, texts, extra = {}) => ({
  project: 'example-group/app', ref: 'main', path, startLine: 8, endLine: 7 + texts.length, requestedEndLine: 7 + texts.length, totalLines: 240, truncated: false,
  lines: codeLines(8, texts), url: `${GL}/example-group/app/-/blob/main/${path}#L8`, ...extra,
});
const jsLines = [
  "import { retry } from './retry.mjs';",
  '',
  'export async function sendWebhook(client, payload, { attempts = 3 } = {}) {',
  '  for (let i = 0; i < attempts; i += 1) {',
  '    try {',
  '      return await client.post(\'/hooks/example\', payload);',
  '    } catch (err) {',
  "      if (i === attempts - 1) throw err; // give up",
  '    }',
  '  }',
  '}',
];
add('code-js', buildCodePreviewCard(preview('src/webhook.mjs', jsLines)));
add('code-js-marked', buildCodePreviewCard({ ...preview('src/webhook.mjs', jsLines), lines: codeLines(8, jsLines, [11, 12, 13]) }));
add('code-truncated', buildCodePreviewCard(preview('src/webhook.mjs', jsLines, { truncated: true, requestedEndLine: 7 + 60 })));
add('code-plain', buildCodePreviewCard(preview('docs/notes.txt', ['First note line', 'Second note line', '', 'Fourth after a blank'])));
add('code-nix', buildCodePreviewCard(preview('flake.nix', ['{', '  description = "example";', '  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";', '  outputs = { self, nixpkgs }: { };', '}'])));
const longLine = (i) => `const result${i} = await client.request('/api/v2/example/endpoint', { method: 'POST', headers: { 'content-type': 'application/json', authorization: token }, body: JSON.stringify(${LONG_TOKEN.slice(0, 30)}) }); // trailing comment ${i}`;
add('code-long-lines', buildCodePreviewCard(preview('src/long-lines.mjs', [longLine(1), longLine(2), '  short', longLine(3)])));
add('code-long-path', buildCodePreviewCard(preview(`${LONG_PROJECT}/deeply/nested/directory/structure/with/many/levels/${LONG_TOKEN}.mjs`, jsLines.slice(0, 4), { project: LONG_PROJECT, ref: 'release/2026.12.0-rc1-hotfix-for-the-long-branch-name-case' })));

// ---------------------------------------------------------------- markdown and reply cards
add('markdown-list', buildMarkdownCard('**Open alerts** (3)\n\n- 🔴 **P1** Disk usage above 90% on example-node-01\n- 🟠 **P2** Certificate expires in 6 days\n- 🟡 **P3** Backup job slower than usual', { service: 'opsgenie', kind: 'Alerts' }));
add('markdown-sprint', buildMarkdownCard(`🏃 **Sprint 42** (Dec 1 - Dec 14)\n\n- ✅ [EX-1](https://jira.example.com/browse/EX-1) Add retry logic (Alice Example)\n- 🟡 [EX-2](https://jira.example.com/browse/EX-2) ${LONG_TITLE}\n- ⚪ [EX-3](https://jira.example.com/browse/EX-3) ${LONG_TOKEN}`, { service: 'jira', kind: 'Sprint' }));
add('reply-status', buildReplyCard('✅ **teams-live status**\n\n- **Uptime**: 3 days, 4 hours\n- **Conversations**: 12\n- **GitLab**: connected\n- **Jira**: connected\n- **OpsGenie**: `degraded` (rate limited)\n\n_Last poll 12 seconds ago._'));
add('reply-error', buildReplyCard('❌ Could not reach GitLab: request to https://gitlab.example.com/api/v4/projects failed, reason: connect ETIMEDOUT 192.0.2.10:443'));
add('reply-warning', buildReplyCard('⚠️ The token expires in 2 days. Rotate it with `/admin token rotate` before then.'));
add('reply-plain', buildReplyCard('Nothing to do. No merge requests are waiting for your review right now.'));
add('reply-table', buildReplyCard('**Queue summary**\n\n| Queue | Open | Acked | Oldest |\n| --- | --- | --- | --- |\n| Platform | 3 | 1 | 2h 10m |\n| Support | 12 | 4 | 3d 1h |\n| Infrastructure and Site Reliability | 0 | 0 | none |'));
add('reply-long-url', buildReplyCard(`Documentation for this is here: ${LONG_URL}\n\nAnd the raw link: ${LONG_TOKEN}${LONG_TOKEN}\n\nSee also [the reference](${LONG_URL}).`));
add('reply-code-block', buildReplyCard(`Run this on the host:\n\n\`\`\`bash\nsudo systemctl restart teams-live.service && journalctl -u teams-live.service -f --since "5 minutes ago" --output=short-iso --no-pager --lines=200\n\`\`\`\n\nOr with inline \`${LONG_TOKEN}\` code.`));
add('reply-mixed', buildReplyCard(`**Release notes**\n\nThis release changes how the bot handles long messages.\n\n1. Cards are split at paragraph boundaries\n2. Tables render as text\n3. ${LONG_TITLE}\n\n> A quoted remark that is long enough to wrap over several lines on a narrow phone screen without any trouble.\n\n- nested item\n  - deeper item with \`code\` and **bold** and _italic_\n\n---\n\nFooter paragraph.`));
add('reply-part', buildReplyCard('Second part of a long reply. It continues the previous card.\n\n- item one\n- item two', { part: [2, 3] }));
add('reply-contact', buildReplyCard(formatContactCard({ displayName: 'Alice Example', jobTitle: 'Senior Platform Engineer', department: 'Platform Engineering', companyName: 'Example Corp', userType: 'Member', email: 'alice.example@example.com' })));
add('reply-whereis', buildReplyCard(formatWhereisCard({ displayName: 'Alice Example', email: 'alice.example@example.com' }, { availability: 'Busy', activity: 'InAMeeting' }, { activeMeeting: { subject: 'Weekly platform sync', endTime: '2026-12-08T10:00:00Z' } })));

// ---------------------------------------------------------------- multi-MR and lists
const multiRow = (iid, extra = {}) => ({ iid, title: `Change number ${iid}`, project: 'example-group/app', url: mrUrl('example-group/app', iid), state: 'open', author: 'Alice Example', avatars: AV, approved: false, pipeline: { status: 'success' }, ...extra });
const multi = [
  multiRow(1, { state: 'merged', approved: true, approvedBy: ['Bob Example'] }),
  multiRow(2, { approved: true, approvedBy: ['Bob Example', 'Carol Example'], autoMerge: true }),
  multiRow(3, { draft: true, pipeline: { status: 'running' } }),
  multiRow(4, { needsRebase: true, hasConflicts: true, pipeline: { status: 'failed' }, jira: { key: 'EX-9', url: 'https://jira.example.com/browse/EX-9' } }),
  multiRow(5, { state: 'closed' }),
  multiRow(6, { provider: 'github', project: 'example-org/web', url: 'https://github.com/example-org/web/pull/6' }),
];
const multiActions = { approveUrl: 'https://approve.example.com/batch/a', mergeUrl: 'https://approve.example.com/batch/m', openUrl: 'https://approve.example.com/batch/o' };
add('multi-mr', buildMultiMrCard(multi, multiActions));
add('multi-mr-no-images', buildMultiMrCard(multi, { ...multiActions, images: false }));
add('multi-mr-long', buildMultiMrCard([
  multiRow(10, { title: LONG_TITLE, project: LONG_PROJECT, author: LONG_NAME, approved: true, approvedBy: NAMES.slice(1, 7), approvalsGiven: 6, jira: { key: 'PLATFORM-ENGINEERING-98765', url: 'https://jira.example.com/browse/X' } }),
  multiRow(11, { title: LONG_TOKEN, project: 'example-group/app' }),
], multiActions));
add('multi-mr-list-mode', buildMultiMrCard(multi.map((m, i) => ({ ...m, ...(i === 0 ? { sectionHeading: 'Waiting for you' } : {}), ...(i === 3 ? { sectionHeading: 'Needs attention', sectionNote: '1 more hidden' } : {}) })), { listMode: true, headline: 'Merge requests (6)', part: [1, 2] }));

const listRow = (project, iid, title, extra = {}) => ({ project, ref: `!${iid}`, url: mrUrl(`example-group/${project}`, iid), title, state: 'open', author: 'Alice Example', ...extra });
const listSections = [
  { heading: '**Waiting for your review:**', rows: [
    listRow('app', 12, 'Add example feature', { ciStatus: 'success', avatar: AV['Alice Example'], statusEmoji: '✅', badges: ['👍 Approved'], jira: { key: 'EX-12', url: 'https://jira.example.com/browse/EX-12' } }),
    listRow('app', 15, 'Fix flaky *test* in [module]', { author: 'Bob Example', avatar: AV['Bob Example'], ciStatus: 'failed', statusEmoji: '👀' }),
    listRow('app', 18, 'WIP: refactor', { draft: true, state: 'draft', ciStatus: 'running' }),
    listRow('docs', 4, 'Update the guide', { author: 'Carol Example', avatar: AV['Carol Example'], badges: ['⚠️ Rebase'] }),
    listRow('infra/charts', 2, 'Bump chart', { badges: ['⚠️ Conflicts', '🔀 Auto-merge'], ciStatus: 'pending' }),
  ] },
  { heading: '**Recently merged:**', rows: [
    listRow('app', 9, 'Done thing', { state: 'merged', author: 'Dave Example', ciStatus: 'success' }),
    listRow('app', 8, 'Dropped thing', { state: 'closed', author: 'Erin Example' }),
  ], note: '_Showing 2 of 14 merged merge requests._' },
];
add('mrlist', buildMrListCard({ title: '📋 Merge requests', sections: listSections }));
add('mrlist-avatars', buildMrListCard({ title: '📋 Merge requests', sections: listSections, avatars: true }));
add('mrlist-no-images', buildMrListCard({ title: '📋 Merge requests', sections: listSections, images: false }));
add('mrlist-part', buildMrListCard({ title: '📋 Merge requests', sections: listSections.slice(0, 1), part: [2, 3] }));
add('mrlist-many', buildMrListCard({
  title: '📋 Merge requests (30)',
  avatars: true,
  sections: [{ heading: '**Bot updates:**', rows: Array.from({ length: 24 }, (_, i) => listRow(i % 2 ? 'app' : 'infra/charts', 100 + i, `Update dependency example-lib to v1.${i}`, { author: NAMES[i % NAMES.length], avatar: AV[NAMES[i % NAMES.length]], ciStatus: ['success', 'failed', 'running', 'pending'][i % 4], statusEmoji: '✅', jira: i % 5 === 0 ? { key: `EX-${i}`, url: 'https://jira.example.com/x' } : undefined })) }],
}));
add('mrlist-long', buildMrListCard({
  title: '📋 Merge requests',
  avatars: true,
  sections: [{ heading: '**Everything at once:**', rows: [
    listRow(LONG_PROJECT.split('/').slice(-2).join('/'), 7, LONG_TITLE, { author: LONG_NAME, avatar: AV[LONG_NAME], ciStatus: 'failed', statusEmoji: '👀', badges: ['⚠️ Rebase', '⚠️ Conflicts', '🔀 Auto-merge', '👍 Approved'], jira: { key: 'PLATFORM-ENGINEERING-98765', url: 'https://jira.example.com/x' } }),
    listRow('app', 8, LONG_TOKEN, { author: LONG_NAME, ciStatus: 'running' }),
  ] }],
}));

// ---------------------------------------------------------------- help, leaderboard, dice
const helpCategories = [
  { id: 'gitlab', title: '🦊 **GitLab**', aliases: [], commands: [
    '- `/mrs [all|me]` (or `/mr`): Lists your open merge requests (e.g. `/mrs all`, `/mrs me`).',
    '- `/approve <mr-url>`, `/merge <mr-url>`: Approves or merges a merge request.',
    '- `/token set <name> <value>` (or `/tok`): Stores a token. [admin only]',
    '- `/a-very-long-command-name <first-argument> <second-argument> [--with-an-optional-flag=value]`: ' + LONG_TITLE + ' (e.g. `/a-very-long-command-name one two --with-an-optional-flag=three`).',
    '- A loose line that is not a command entry at all, kept as plain text.',
  ], footer: '_Tip: `/help gitlab` shows only this domain._' },
  { id: 'ops', title: '🚨 **OpsGenie**', aliases: [], commands: [
    '- `/oncall`: Shows who is on call.',
    '- `/alerts [open|all]`: Lists alerts.',
    { text: '- `/ack <id>`: Acknowledges an alert.', requires: 'opsgenie' },
  ] },
];
add('help', buildHelpCard(helpCategories, { notes: ['_Commands marked admin only need the admin role._', '_Ask in the K-Team chat for more._'] }));
add('help-single', buildHelpCard(helpCategories.slice(0, 1), { single: true }));
add('help-part', buildHelpCard(helpCategories.slice(1), { part: [2, 2] }));

const cmds = (o) => o;
const board = [
  { name: 'Alice Example', count: 142, commands: cmds({ '/mrs': 80, '/oncall': 40, '/help': 22 }), avatar: AV['Alice Example'] },
  { name: 'Bob Example', count: 97, commands: cmds({ '/mrs': 60, '/approve': 37 }), avatar: AV['Bob Example'] },
  { name: 'Carol Example', count: 55, commands: cmds({ '/alerts': 55 }), avatar: AV['Carol Example'] },
  { name: 'Dave Example', count: 31, commands: cmds({ '/tv': 31 }), avatar: AV['Dave Example'] },
  { name: 'Erin Example', count: 12, avatar: AV['Erin Example'] },
  { name: 'Frank Example', count: 3 },
];
add('leaderboard', buildLeaderboardCard({ entries: board }));
add('leaderboard-many', buildLeaderboardCard({ entries: Array.from({ length: 12 }, (_, i) => ({ name: i === 0 ? LONG_NAME : NAMES[i % NAMES.length] + (i > 11 ? ' II' : ''), count: 1500 - i * 111, commands: { '/mrs': 900, '/alerts': 400, '/a-very-long-command-name': 100, '/whereis': 50 }, avatar: AV[NAMES[i % NAMES.length]] })) }));
add('leaderboard-one', buildLeaderboardCard({ entries: [board[0]] }));
add('leaderboard-empty', buildLeaderboardCard({ entries: [] }));

const seqRng = (...values) => { let i = 0; return () => values[i++ % values.length]; };
add('dice-d20-natural', buildDiceCard(rollDice({ mode: 'roll', count: 1, sides: 20, keep: null, modifier: 0, advantage: null }, seqRng(0.99)), { who: 'Alice Example' }));
add('dice-d6', buildDiceCard(rollDice({ mode: 'roll', count: 1, sides: 6, keep: null, modifier: 0, advantage: null }, seqRng(0.5))));
add('dice-many', buildDiceCard(rollDice({ mode: 'roll', count: 20, sides: 6, keep: null, modifier: 5, advantage: null }, seqRng(0.1, 0.3, 0.5, 0.7, 0.9, 0.2, 0.4)), { who: 'Bob Example' }));
add('dice-keep', buildDiceCard(rollDice({ mode: 'roll', count: 4, sides: 6, keep: { kind: 'high', count: 3 }, modifier: 0, advantage: null }, seqRng(0.1, 0.9, 0.5, 0.7)), { who: 'Carol Example' }));
add('dice-d1000', buildDiceCard(rollDice({ mode: 'roll', count: 12, sides: 1000, keep: null, modifier: -250, advantage: null }, seqRng(0.123, 0.987, 0.456)), { who: LONG_NAME }));
add('dice-pick', buildDiceCard(pickOption(['Pizza', 'Sushi', 'Tacos', 'The extremely long option that nobody would really order but which exists to test wrapping on a phone', 'Salad'], () => 0.3), { who: 'Dave Example' }));

// ---------------------------------------------------------------- lifecycle and TV
const startupFacts = [
  ['Version', '`1.42.0` (`abc1234`)'], ['Host', 'example-host-01.example.com'], ['Started', 'Tue 8 Dec 2026, 08:00 CET'],
  ['Conversations', '12 configured, 11 reachable'], ['GitLab', `\`${GL}\` group \`example-group\``], ['Jira', '3 projects: EX, OPS, PLATFORM'],
  ['OpsGenie', 'enabled, 2 schedules'], ['Webhooks', '14 registered, 0 stale'], ['Approve server', 'https://approve.example.com'],
  ['Rich messages', 'on'], ['Long value', LONG_TITLE], ['Unbroken value', `\`${LONG_TOKEN}\``],
];
add('lifecycle-startup', buildLifecycleCard({ kind: 'startup', facts: startupFacts }));
add('lifecycle-startup-notice', buildLifecycleCard({ kind: 'startup', facts: startupFacts.slice(0, 5), notice: { title: 'Token override active', facts: [['Path', '`/run/secrets/teams-live/override-token-for-the-example-gitlab-instance.json`'], ['Expires', 'Tue 15 Dec 2026']], body: 'The configured GitLab token is ignored while this override is in place. Remove it with:', command: 'rm /run/secrets/teams-live/override-token.json' } }));
add('lifecycle-shutdown', buildLifecycleCard({ kind: 'shutdown', facts: [['Reason', 'SIGTERM'], ['Uptime', '3 days, 4 hours'], ['Host', 'example-host-01.example.com']] }));

const NOW = new Date('2026-01-15T12:30:00Z');
const TZ = 'Europe/Berlin';
const at = (hhmm) => new Date(`2026-01-15T${hhmm}:00+01:00`);
const prog = (title, from, to, extra = {}) => ({ title, start: at(from), end: at(to), subtitle: '', description: '', image: '', ...extra });
const ART = 'https://programm-api.ard.de/images/MjAyNi0wMS0xNQ==/64ff2f19fca76d00089981f2_1694445337959.jpg?w={width}';
const channels = [
  { key: 'ard', name: 'Das Erste', error: null, current: prog('Tagesschau', '13:00', '14:00', { subtitle: 'Folge 1', image: ART }), next: prog('Sportschau', '14:00', '15:00', { image: ART }) },
  { key: 'zdf', name: 'ZDF', error: null, current: prog('heute', '13:00', '14:00'), next: prog('Drehscheibe', '14:00', '15:00') },
  { key: 'tagesschau', name: 'Tagesschau24', error: 'HTTP 500', current: null, next: null },
];
add('tv-programme', buildTvProgrammeCard({ now: NOW, timezone: TZ, channels }));
add('tv-programme-no-artwork', buildTvProgrammeCard({ now: NOW, timezone: TZ, channels }, { artwork: false }));
const longTv = 'Der große Wettbewerb der unglaublich langen Sendungstitel mit dem Untertitel über das Wetter in Mitteleuropa';
add('tv-programme-long', buildTvProgrammeCard({ now: NOW, timezone: TZ, channels: channels.slice(0, 2).map((c) => ({ ...c, current: { ...c.current, title: longTv, subtitle: longTv }, next: { ...c.next, title: longTv } })) }));
const ctx = { now: NOW, timezone: TZ };
const nowProg = { current: prog('Tagesschau', '13:00', '14:00', { image: ART }), next: prog('Sportschau', '14:00', '15:00') };
add('tv-switch-confirmed', tvControlReply({ type: 'switch', target: 'ard', state: 'confirmed', programme: nowProg }, ctx).card);
add('tv-switch-requested', tvControlReply({ type: 'switch', target: 'zdf', state: 'requested', programme: null }, ctx).card);
add('tv-off', tvControlReply({ type: 'switch', target: 'off', state: 'confirmed' }, ctx).card);
add('tv-mute', tvControlReply({ type: 'audio', action: 'mute', channel: 'ard' }, ctx).card);
add('tv-volume', tvControlReply({ type: 'audio', action: 'volume_up', channel: 'zdf', level: 0.55 }, ctx).card);
add('tv-noop', tvControlReply({ type: 'noop', command: '/tv ard', reason: 'the scene gate refused because the TV is currently in the brb scene and nobody has asked for it to be switched on' }, ctx).card);
add('tv-failed', tvControlReply({ type: 'failed', doing: 'Switching to ARD', error: 'Home Assistant returned HTTP 503 service unavailable' }, ctx).card);
add('tv-unconfigured', tvControlReply({ type: 'unconfigured', command: '/tv' }, ctx).card);

process.stdout.write(`${JSON.stringify(entries, null, 1)}\n`);
