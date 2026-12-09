// The Jira REST reader for analytics (ASS-406): every ticket of a board's Jira
// project, whoever holds it, sub-tasks included (ASS-440), with its full
// changelog, and the board's sprints.
// acli (jira.js) returns only the signed-in user's tickets and never a
// ticket's history, so these read Jira's REST API directly, with basic auth
// from the jira work source's api-email and api-token. `fetchFn` is Node's
// global fetch in the downloader, a fake in tests.
//
// The calls (verified against a live site 2026-11):
//   GET /rest/api/3/search/jql?jql=…&fields=…&expand=changelog&maxResults=100[&nextPageToken=…]
//     → { issues: [{ key, fields, changelog: { total, histories } }], nextPageToken?, isLast }
//     paged until isLast or no nextPageToken.
//   GET /rest/api/3/issue/<key>/changelog?startAt=&maxResults=100
//     → { values: [history…], isLast } — for an issue whose search changelog
//     is truncated (changelog.total > histories.length).
//   GET /rest/agile/1.0/board/<id>/sprint?state=active,closed,future&startAt=&maxResults=50
//     → { values: [{ id, name, state, startDate, endDate }], isLast }
//   GET /rest/api/3/myself → { accountId, displayName, accountType, … } —
//     the sign-in check (ASS-475): 401 for an API token Jira rejects.
// A response that is not ok throws `HTTP <status> …` naming the path (never
// the credentials); a network failure throws as fetch does.
// ASS-475: Jira's search does not fail on credentials it rejects — it answers
// 200 as an anonymous user, with no issues — so a read is only trusted after
// checkSignIn, and any answer Jira marks as a failed login (its
// X-Seraph-LoginReason header, AUTHENTICATED_FAILED) throws a SignInRejected
// error whatever its status.

const DEFAULT_STORY_POINTS_FIELD = 'customfield_10016';
const DEFAULT_SPRINT_FIELD = 'customfield_10020';
const PAGE = 100, SPRINT_PAGE = 50;

// SignInRejected — ASS-475: Jira did not take the credentials (a 401 or 403
// from /myself, an anonymous user, or an answer it marks as a failed login).
// `status` is the HTTP status (200 for an anonymous answer).
export class SignInRejected extends Error {
  constructor(message, status) { super(message); this.name = 'SignInRejected'; this.status = status; }
}

// get({ site, email, token }, path, params, fetchFn) → the parsed JSON body.
async function get({ site, email, token }, path, params, fetchFn) {
  const query = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)]));
  const res = await fetchFn(`${site}${path}${query.size ? `?${query}` : ''}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`, Accept: 'application/json' },
  });
  const status = `HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ''} for ${path}`;
  if (/AUTHENTICATED_FAILED/i.test(res.headers?.get?.('x-seraph-loginreason') ?? '')) throw new SignInRejected(`${status}, the login failed`, res.status);
  if (!res.ok) throw new Error(status);
  return res.json();
}

// checkSignIn({ site, email, token }, fetchFn) → the signed-in account's id —
// ASS-475: GET /rest/api/3/myself, which (unlike the search) fails on
// credentials Jira rejects. Throws SignInRejected on a 401 or 403, or an
// answer with no account id or an anonymous account type; any other failure
// (a 5xx, the network) throws as get does, saying nothing of the token.
export async function checkSignIn({ site, email, token }, fetchFn) {
  let me;
  try {
    me = await get({ site, email, token }, '/rest/api/3/myself', {}, fetchFn);
  } catch (err) {
    const status = Number(/^HTTP (\d+)/.exec(err.message)?.[1]);
    if (status === 401 || status === 403) throw new SignInRejected(err.message, status);
    throw err;
  }
  if (!me?.accountId || String(me.accountType ?? '').toLowerCase() === 'anonymous') throw new SignInRejected('/rest/api/3/myself answered as an anonymous user', 200);
  return me.accountId;
}

// fetchAnalyticsTickets({ site, projectKey, email, token, storyPointsField?,
// sprintField?, since?, now? }, fetchFn) → the project's tickets, sub-tasks
// included (ASS-440; ASS-406 left them out), each mapped by analyticsTicket.
// With since (an ISO time) only those updated at or after it: JQL `updated >=
// "-<n>m"`, n the whole minutes from since to now (Date.now() unless given),
// rounded up — a time relative to Jira's own clock, so the Jira user's time
// zone, which an absolute JQL date is read in, cannot shift it. Without since, or an unreadable one, all.
export async function fetchAnalyticsTickets({ site, projectKey, email, token, storyPointsField, sprintField, since, now = Date.now() }, fetchFn) {
  const auth = { site, email, token };
  const points = storyPointsField || DEFAULT_STORY_POINTS_FIELD, sprints = sprintField || DEFAULT_SPRINT_FIELD;
  const from = since ? Date.parse(since) : NaN;
  const updated = Number.isNaN(from) ? '' : ` AND updated >= "-${Math.max(1, Math.ceil((now - from) / 60_000))}m"`;
  const jql = `project = "${projectKey}"${updated} ORDER BY created ASC`;
  const fields = ['summary', 'status', 'assignee', 'issuetype', 'parent', 'created', points, sprints].join(',');
  const issues = [];
  let nextPageToken;
  for (;;) {
    const page = await get(auth, '/rest/api/3/search/jql', { jql, fields, expand: 'changelog', maxResults: PAGE, nextPageToken }, fetchFn);
    issues.push(...(page.issues ?? []));
    nextPageToken = page.nextPageToken;
    if (!nextPageToken || page.isLast) break;
  }
  // A changelog the search cut short is read whole, page by page.
  for (const issue of issues) {
    const log = issue.changelog ?? {};
    if ((log.total ?? 0) <= (log.histories ?? []).length) continue;
    const histories = [];
    for (let startAt = 0; ;) {
      const page = await get(auth, `/rest/api/3/issue/${encodeURIComponent(issue.key)}/changelog`, { startAt, maxResults: PAGE }, fetchFn);
      const values = page.values ?? [];
      histories.push(...values);
      startAt += values.length;
      if (done(page, values, startAt)) break;
    }
    issue.changelog = { ...log, histories };
  }
  return issues.map(i => analyticsTicket(i, points, sprints));
}

// fetchBoardSprints({ site, boardId, email, token }, fetchFn) → the board's
// sprints of every state, [{ id, name, state, start, end }], start and end ISO
// times (null when Jira gives none, a future sprint's), in start order (those
// without a start last, by id).
export async function fetchBoardSprints({ site, boardId, email, token }, fetchFn) {
  const sprints = [];
  for (let startAt = 0; ;) {
    const page = await get({ site, email, token }, `/rest/agile/1.0/board/${encodeURIComponent(boardId)}/sprint`, { state: 'active,closed,future', startAt, maxResults: SPRINT_PAGE }, fetchFn);
    const values = page.values ?? [];
    sprints.push(...values.map(s => ({ id: s.id, name: s.name ?? '', state: s.state ?? null, start: iso(s.startDate), end: iso(s.endDate) })));
    startAt += values.length;
    if (done(page, values, startAt)) break;
  }
  return sprints.sort(byStart);
}

// fetchCommentDates({ site, key, email, token }, fetchFn) → Map of a ticket's
// comment id (a string) to { created, updated }, ISO times (null when Jira
// gives none): acli's comment list prints no dates (only author, id,
// visibility and body, checked live 2026-12), so jira.js fetchComments reads
// them here. Every page of:
//   GET /rest/api/3/issue/<key>/comment?startAt=&maxResults=100
//     → { comments: [{ id, created, updated, … }], startAt, maxResults, total }
// Throws as get does (never naming the credentials).
export async function fetchCommentDates({ site, key, email, token }, fetchFn) {
  const dates = new Map();
  for (let startAt = 0; ;) {
    const page = await get({ site, email, token }, `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { startAt, maxResults: PAGE }, fetchFn);
    const values = page.comments ?? [];
    for (const c of values) if (c?.id != null) dates.set(String(c.id), { created: iso(c.created), updated: iso(c.updated) });
    startAt += values.length;
    if (done(page, values, startAt)) break;
  }
  return dates;
}

// done(page, values, read) — a startAt-paged list ends at isLast, an empty page, or (no isLast) its total read.
const done = (page, values, read) => page.isLast === true || !values.length || (page.isLast === undefined && typeof page.total === 'number' && read >= page.total);

const byStart = (a, b) => (a.start === null) - (b.start === null) || (a.start ?? '').localeCompare(b.start ?? '') || a.id - b.id;

// analyticsTicket(issue, storyPointsField, sprintField) → { key, title, type,
// created, points, assignee, status, status-category, [subtask, parent,]
// sprints, status-changes, assignee-changes }: status-category is the status's
// Jira category key (new, indeterminate or done; null when Jira gives none); a
// sub-task (its issue type's subtask flag) has subtask: true and parent, its
// parent's key (ASS-440) — a ticket has neither (its parent field, an epic's,
// is not kept); a person is { id (accountId), name (displayName) } or
// null; times are ISO (UTC); the changes come from the changelog's status and
// assignee items, in time order (ties in the changelog's own order).
export function analyticsTicket(issue, storyPointsField = DEFAULT_STORY_POINTS_FIELD, sprintField = DEFAULT_SPRINT_FIELD) {
  const f = issue.fields ?? {};
  const changes = (issue.changelog?.histories ?? [])
    .flatMap(h => (h.items ?? []).map(item => ({ at: iso(h.created), by: person(h.author), item })))
    .sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''));
  const is = (item, name) => item.fieldId === name || (item.fieldId === undefined && String(item.field ?? '').toLowerCase() === name);
  return {
    key: issue.key,
    title: f.summary ?? '',
    type: f.issuetype?.name ?? null,
    created: iso(f.created),
    points: typeof f[storyPointsField] === 'number' ? f[storyPointsField] : null,
    assignee: person(f.assignee),
    status: f.status?.name ?? null,
    'status-category': f.status?.statusCategory?.key ?? null,
    ...(f.issuetype?.subtask === true ? { subtask: true, parent: f.parent?.key ?? null } : {}),
    sprints: (Array.isArray(f[sprintField]) ? f[sprintField] : []).map(s => (typeof s === 'object' && s !== null ? s.id : s)).filter(id => id !== undefined && id !== null),
    'status-changes': changes.filter(c => is(c.item, 'status')).map(c => ({ at: c.at, from: field(c.item, 'fromString'), to: field(c.item, 'toString'), by: c.by })),
    'assignee-changes': changes.filter(c => is(c.item, 'assignee')).map(c => ({ at: c.at, from: side(c.item, 'from'), to: side(c.item, 'to') })),
  };
}

// An item's own field, null when absent (an item's toString is Jira's field, never Object's method).
const field = (item, name) => (Object.hasOwn(item, name) ? item[name] ?? null : null);
// One side of an assignee item, { id, name } or null for unassigned.
const side = (item, from) => {
  const id = field(item, from), name = field(item, `${from}String`);
  return id || name ? { id, name } : null;
};

// A Jira user as { id, name }, or null for none.
function person(u) {
  return u && (u.accountId || u.displayName) ? { id: u.accountId ?? null, name: u.displayName ?? null } : null;
}

// A Jira time (e.g. 2026-11-01T10:00:00.000+0000) as an ISO UTC time; null for none or an unreadable one.
function iso(t) {
  if (typeof t !== 'string' || !t) return null;
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
