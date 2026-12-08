import './test-guard.mjs';
import { createLogger } from './logger.mjs';

const log = createLogger('issue-trackers');

/**
 * Jira and YouTrack side by side, while projects move from one to the other: a ticket key belongs to YouTrack
 * once YouTrack has its project (the project list is read from YouTrack every few hours), otherwise to Jira.
 * Links of either server are found in messages, and the cards show the ticket from the tracker that owns it.
 *
 * The result answers like a JiraClient, so the watcher and the dashboard use it unchanged; everything that is
 * Jira only (the sprint board, the helpdesk list, transitions, ranking, personal keys) still goes to Jira.
 * Without a configured YouTrack it is the JiraClient itself.
 */
export function routeIssueTrackers(jira, youtrack) {
  if (!youtrack?.isConfigured?.()) return jira;
  const jiraOn = () => Boolean(jira?.isConfigured?.());
  const trackerFor = (key) => (youtrack.ownsKey(key) || !jiraOn() ? youtrack : jira);
  const remap = (issue) => (trackerFor(issue.key) === youtrack ? { ...issue, url: youtrack.issueUrl(issue.key), tracker: 'youtrack' } : issue);
  const merge = (first, rest) => {
    const seen = new Set(first.map((i) => i.key));
    return [...first, ...rest.filter((i) => !seen.has(i.key) && seen.add(i.key)).map(remap)];
  };

  const overrides = {
    youtrack,
    trackerFor,
    isConfigured: () => jiraOn() || youtrack.isConfigured(),
    issueUrl: (key) => trackerFor(key).issueUrl(key),
    findIssueLinks: (text, options) => merge(youtrack.findIssueLinks(text, options), jira.findIssueLinks(text, options)),
    findAssociatedIssues: (item = {}) => {
      // The key rules (branch, title, "Ticket:" lines) are the same for both trackers; only the URL differs.
      const named = (jira.findAssociatedIssues(item) || []).map(remap);
      return merge(named, youtrack.findIssueLinks(item?.description || '', { allowQuotes: true }));
    },
    findAssociatedIssue: (item = {}) => overrides.findAssociatedIssues(item)[0] || null,
    findIssueKeys: async (text, options) => {
      const [ours, theirs] = await Promise.all([youtrack.findIssueKeys(text), jiraOn() ? jira.findIssueKeys(text, options) : []]);
      return [...new Set([...ours, ...theirs])];
    },
    // The sprint board: Jira's active sprint and, after it, the current sprint of the YouTrack board (see
    // YouTrackClient.getActiveSprintTasks). One tracker failing leaves the other's tickets on the board.
    getActiveSprintTasks: async () => {
      const [ours, theirs] = await Promise.allSettled([
        jiraOn() ? jira.getActiveSprintTasks() : null,
        youtrack.getActiveSprintTasks({ project: jira.project }),
      ]);
      if (ours.status === 'rejected' && (theirs.status === 'rejected' || !theirs.value?.total)) throw ours.reason;
      if (theirs.status === 'rejected' && !ours.value) throw theirs.reason;
      if (theirs.status === 'rejected') log.warn(`Could not read the YouTrack sprint: ${theirs.reason?.message}`);
      // A ticket both list (a project in the middle of its move) is shown once, as YouTrack has it.
      const yt = theirs.status === 'fulfilled' ? theirs.value : null;
      const moved = new Set(['todo', 'inProgress', 'inReview'].flatMap((c) => (yt?.[c] || []).map((t) => t.key)));
      const join = (col) => [...(ours.value?.[col] || []).filter((t) => !moved.has(t.key)), ...(yt?.[col] || [])];
      const out = { todo: join('todo'), inProgress: join('inProgress'), inReview: join('inReview') };
      return { total: out.todo.length + out.inProgress.length + out.inReview.length, ...out };
    },
    getIssue: async (key) => {
      await youtrack.refreshProjects().catch(() => null);
      return trackerFor(key).getIssue(key);
    },
    // A visitor's personal keys: each tracker uses its own when given, else the bot's token.
    as: (token, youtrackToken) => routeIssueTrackers(jira.as(token), youtrack.as?.(youtrackToken) ?? youtrack),
  };

  return new Proxy(jira, {
    get(target, prop, receiver) {
      if (Object.hasOwn(overrides, prop)) return overrides[prop];
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
