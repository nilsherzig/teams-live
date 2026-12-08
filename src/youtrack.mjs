import './test-guard.mjs';
import { JiraHttpError } from './jira.mjs';

const PROJECTS_TTL_MS = 6 * 60 * 60 * 1000;
const KEY_RE = /^([a-zA-Z][a-zA-Z0-9_]*)-(\d+)$/;
const ISSUE_FIELDS = 'idReadable,summary,resolved,customFields(name,value(name,fullName,login,isResolved))';
const DETAIL_FIELDS = `${ISSUE_FIELDS},description,created,updated,reporter(fullName,login),tags(name)`;

/**
 * A failed YouTrack HTTP request. It is a JiraHttpError, so code that tells a ticket we may not read from a
 * refused token (`isIssueAccessError`) treats both trackers alike.
 */
export class YouTrackHttpError extends JiraHttpError {
  constructor(message, status, options) {
    super(message, status, options);
    this.name = 'YouTrackHttpError';
  }
}

function customField(issue, name) {
  const lower = name.toLowerCase();
  return (issue?.customFields || []).find((f) => String(f?.name || '').toLowerCase() === lower)?.value ?? null;
}

/**
 * The State values a board's columns stand for, by dashboard column: the first column is "to do", the first one
 * named like progress is "in progress", the first named like review is "in review". Boards grouped by another
 * field than State have none.
 */
function boardColumns(board) {
  const settings = board?.columnSettings;
  if (String(settings?.field?.name || '').toLowerCase() !== 'state') return {};
  const columns = (settings.columns || []).map((c) => ({ name: String(c?.presentation || ''), state: c?.fieldValues?.[0]?.name || '' })).filter((c) => c.state);
  const find = (re, not) => columns.find((c) => re.test(c.name) && !(not && not.test(c.name)))?.state || '';
  return { todo: columns[0]?.state || '', inProgress: find(/progress|doing/i, /review/i), inReview: find(/review/i) };
}

function isoDate(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : '';
}

/**
 * Jira's status categories (`new`, `indeterminate`, `done`), which the cards colour by. YouTrack only says
 * whether a state counts as resolved, so work in progress or in review is told by the state's name.
 */
function statusCategory(issue, state) {
  if (issue?.resolved || state?.isResolved) return 'done';
  return /progress|review|doing|develop|test/i.test(state?.name || '') ? 'indeterminate' : 'new';
}

/**
 * A YouTrack server, answering the same questions as the JiraClient (one ticket, the links to tickets in a
 * text) so that tickets of both trackers look alike in Teams. Which project keys it owns is read from the
 * server and kept for a few hours (`refreshProjects`).
 */
export class YouTrackClient {
  constructor({ url = '', token = '', board = '', onAuthError = null, onSuccess = null } = {}) {
    this.baseUrl = String(url || '').replace(/\/+$/, '');
    this.token = token || '';
    // The agile board whose current sprint the dashboard shows next to Jira's (name or id). Without one, the
    // boards of the Jira sprint's project are used once that project has moved here.
    this.board = String(board || '').trim();
    this.boardColumns = new Map();
    this.onAuthError = onAuthError;
    this.onSuccess = onSuccess;
    this.projects = null;
    this.projectsLoading = null;
    this.currentUser = null;
  }

  isConfigured() {
    return Boolean(this.baseUrl && this.token);
  }

  /**
   * The same server read with a visitor's own token (the dashboard's personal key), for one request: the
   * project list stays the bot's, and a refused token never raises the service-wide auth alert.
   */
  as(token) {
    if (!token) return this;
    const own = Object.create(this);
    Object.assign(own, { token: String(token), currentUser: null, onAuthError: null, onSuccess: null });
    return own;
  }

  /** Whether a ticket key belongs to a project of this server, as of the last project list read. */
  ownsKey(key) {
    const match = String(key || '').trim().match(KEY_RE);
    return Boolean(match && this.projects?.keys.has(match[1].toUpperCase()));
  }

  /** The project keys of the server, read again when older than a few hours; failures keep the old list. */
  async refreshProjects({ now = Date.now(), force = false } = {}) {
    if (!this.isConfigured()) return this.projects;
    if (!force && this.projects && now - this.projects.at < PROJECTS_TTL_MS) return this.projects;
    this.projectsLoading ||= this.request('api/admin/projects?fields=shortName,archived&$top=1000')
      .then((list) => {
        const keys = new Set((Array.isArray(list) ? list : []).map((p) => String(p?.shortName || '').toUpperCase()).filter(Boolean));
        this.projects = { at: Date.now(), keys };
        return this.projects;
      })
      .finally(() => {
        this.projectsLoading = null;
      });
    return this.projectsLoading;
  }

  issueUrl(key) {
    if (!key || !this.baseUrl) return '';
    return `${this.baseUrl}/issue/${String(key).trim().toUpperCase()}`;
  }

  /**
   * Links to tickets of this server in a text: `/issue/KEY-1` (with or without a title slug) and an agile
   * board's `?issue=KEY-1`. Links to other hosts are left to the other trackers.
   */
  findIssueLinks(text, { allowQuotes = false } = {}) {
    const results = [];
    if (!text || !this.baseUrl) return results;
    let base;
    try {
      base = new URL(this.baseUrl);
    } catch {
      return results;
    }
    const basePath = base.pathname.replace(/\/+$/, '');
    const textToSearch = allowQuotes
      ? text
      : String(text)
          .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, '')
          .replace(/<div[^>]*itemtype="http:\/\/schema\.skype\.com\/Reply"[\s\S]*?<\/div>/gi, '');
    const seen = new Set();
    for (const match of textToSearch.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
      const rawUrl = match[0].replace(/[.,;:!?)>]+$/, '');
      let parsed;
      try {
        parsed = new URL(rawUrl.replace(/&amp;/g, '&'));
      } catch {
        continue;
      }
      if (parsed.host.toLowerCase() !== base.host.toLowerCase()) continue;
      const path = parsed.pathname.startsWith(basePath) ? parsed.pathname.slice(basePath.length) : parsed.pathname;
      let key = path.match(/^\/issue\/([a-zA-Z][a-zA-Z0-9_]*-\d+)(?:\/|$)/i)?.[1] || null;
      if (!key) {
        const param = parsed.searchParams.get('issue');
        if (param && KEY_RE.test(param)) key = param;
      }
      if (!key) continue;
      key = key.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      results.push({ key, url: this.issueUrl(key), tracker: 'youtrack' });
    }
    return results;
  }

  /** The keys of this server's projects named anywhere in a free text, in order of appearance. */
  async findIssueKeys(text) {
    const found = [...String(text ?? '').matchAll(/(?<![A-Za-z0-9_])([A-Z][A-Z0-9_]{0,15})-([1-9]\d{0,8})(?![A-Za-z0-9_])/g)];
    if (!found.length || !this.isConfigured()) return [];
    await this.refreshProjects();
    return [...new Set(found.map((m) => `${m[1]}-${m[2]}`).filter((key) => this.ownsKey(key)))];
  }

  /**
   * `resource: true` marks a request for one ticket: a 403 or 404 there is about that ticket, not about the
   * token, so it does not raise the service-wide auth alert. A 401 always does.
   */
  async request(path, { method = 'GET', body = null, resource = false } = {}) {
    if (!this.isConfigured()) {
      throw new Error('YouTrack is not configured (missing URL or token)');
    }
    const headers = {
      Authorization: `Bearer ${this.token}`,
      Accept: 'application/json',
      'User-Agent': 'teams-live/1.0',
    };
    if (body) headers['Content-Type'] = 'application/json';
    const res = await fetch(`${this.baseUrl}/${path.replace(/^\/+/, '')}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      const errStr = `YouTrack HTTP ${res.status}: ${errText.slice(0, 150)}`;
      if (res.status === 401 || (res.status === 403 && !resource)) {
        this.onAuthError?.(errStr);
      }
      throw new YouTrackHttpError(errStr, res.status, { resource });
    }
    this.onSuccess?.('YouTrack');
    if (res.status === 204) return null;
    return await res.json();
  }

  async getCurrentUser() {
    if (this.currentUser) return this.currentUser;
    if (!this.isConfigured()) return null;
    try {
      const me = await this.request('api/users/me?fields=login,fullName,email');
      this.currentUser = { name: me?.login || '', displayName: me?.fullName || me?.login || '', emailAddress: me?.email || '' };
      return this.currentUser;
    } catch {
      return null;
    }
  }

  /** One ticket, in the shape of JiraClient.getIssue. */
  async getIssue(issueKey) {
    const key = String(issueKey || '').trim().toUpperCase();
    if (!key) throw new Error('Issue key is required');
    const issue = await this.request(`api/issues/${encodeURIComponent(key)}?fields=${ISSUE_FIELDS}`, { resource: true });
    return this.mapIssue(issue, key);
  }

  /** One ticket with what the dashboard's preview drawer shows besides (description, reporter, tags, dates). */
  async getIssueDetails(issueKey) {
    const key = String(issueKey || '').trim().toUpperCase();
    if (!key) throw new Error('Issue key is required');
    const issue = await this.request(`api/issues/${encodeURIComponent(key)}?fields=${DETAIL_FIELDS}`, { resource: true });
    return {
      ...this.mapIssue(issue, key),
      reporter: issue?.reporter?.fullName || issue?.reporter?.login || '',
      description: typeof issue?.description === 'string' ? issue.description : '',
      labels: (issue?.tags || []).map((t) => t?.name).filter(Boolean),
      created: isoDate(issue?.created),
      updated: isoDate(issue?.updated),
    };
  }

  /**
   * The open tickets of the current sprint, in the shape of JiraClient.getActiveSprintTasks (`{total, todo,
   * inProgress, inReview}`): of the configured board, else of every board that holds `project` (the Jira
   * sprint's project key, once it has moved here). No such board: an empty sprint.
   */
  async getActiveSprintTasks({ project = '' } = {}) {
    const empty = { total: 0, todo: [], inProgress: [], inReview: [] };
    if (!this.isConfigured()) return empty;
    const boards = (await this.sprintBoards(project)).filter((b) => b?.id && b?.currentSprint?.id);
    if (!boards.length) return empty;
    const seen = new Set();
    const out = { ...empty, todo: [], inProgress: [], inReview: [] };
    for (const board of boards) {
      const sprint = await this.request(`api/agiles/${encodeURIComponent(board.id)}/sprints/${encodeURIComponent(board.currentSprint.id)}?fields=issues(${ISSUE_FIELDS})`);
      for (const raw of sprint?.issues || []) {
        if (raw?.resolved || !raw?.idReadable || seen.has(raw.idReadable)) continue;
        seen.add(raw.idReadable);
        const issue = this.mapIssue(raw, raw.idReadable);
        if (issue.statusCategory === 'done') continue;
        const item = { key: issue.key, summary: issue.summary, assignee: issue.assignee, status: issue.status, url: issue.url, tracker: 'youtrack' };
        this.boardColumns.set(issue.key, board.columns);
        const name = issue.status.toLowerCase();
        if (name.includes('review')) out.inReview.push(item);
        else if (issue.statusCategory === 'indeterminate') out.inProgress.push(item);
        else out.todo.push(item);
      }
    }
    out.total = out.todo.length + out.inProgress.length + out.inReview.length;
    return out;
  }

  /** The agile boards whose current sprint is read, each with the State value of its to do, progress and review columns. */
  async sprintBoards(project) {
    const wanted = this.board.toLowerCase();
    const key = String(project || '').trim().toUpperCase();
    if (!wanted && !key) return [];
    const fields = 'id,name,projects(shortName),currentSprint(id),columnSettings(field(name),columns(presentation,fieldValues(name)))';
    const list = await this.request(`api/agiles?fields=${fields}&$top=200`);
    const boards = (Array.isArray(list) ? list : []).filter((b) =>
      wanted
        ? String(b?.id || '').toLowerCase() === wanted || String(b?.name || '').toLowerCase() === wanted
        : (b?.projects || []).some((p) => String(p?.shortName || '').toUpperCase() === key),
    );
    return boards.map((b) => ({ ...b, columns: boardColumns(b) }));
  }

  /**
   * Moves a sprint ticket to the dashboard column `todo`, `inProgress` or `inReview`: sets its State to the value
   * of the matching column of its board. Returns the new state.
   */
  async moveToColumn(issueKey, column) {
    const key = String(issueKey || '').trim().toUpperCase();
    const state = this.boardColumns.get(key)?.[column];
    if (!state) throw Object.assign(new Error('Its YouTrack board has no column for that.'), { userFacing: true });
    await this.request('api/commands', { method: 'POST', body: { query: `State {${state}}`, issues: [{ idReadable: key }] }, resource: true });
    return state;
  }

  mapIssue(issue, fallbackKey) {
    const key = issue?.idReadable || fallbackKey;
    const state = customField(issue, 'State');
    const assignee = customField(issue, 'Assignee');
    return {
      key,
      summary: issue?.summary || '(No summary)',
      status: state?.name || (issue?.resolved ? 'Resolved' : 'Unknown'),
      statusCategory: statusCategory(issue, state),
      assignee: assignee?.fullName || assignee?.login || 'Unassigned',
      priority: customField(issue, 'Priority')?.name || 'None',
      issueType: customField(issue, 'Type')?.name || 'Task',
      url: this.issueUrl(key),
      tracker: 'youtrack',
    };
  }
}
