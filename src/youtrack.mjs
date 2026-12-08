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
  constructor({ url = '', token = '', onAuthError = null, onSuccess = null } = {}) {
    this.baseUrl = String(url || '').replace(/\/+$/, '');
    this.token = token || '';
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
