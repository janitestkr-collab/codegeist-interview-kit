/**
 * Shared in-memory Jira / Confluence / Forge KVS test doubles used by every resolver-level
 * test file (extracted unchanged from resolvers.test.mjs so audit scenario tests run on the
 * exact same mock). All names are fictional.
 */
import { textToAdf } from '../../src/services/atlassianService.js';
import { DEMO_DATASET } from '../../scripts/seed-demo.mjs';

export const PERMISSION_PROFILES = {
  admin: {
    BROWSE_PROJECTS: true,
    ADD_COMMENTS: true,
    EDIT_ISSUES: true,
    CREATE_ISSUES: true,
    TRANSITION_ISSUES: true,
    ADMINISTER_PROJECTS: true,
    LINK_ISSUES: true
  },
  approver: {
    BROWSE_PROJECTS: true,
    ADD_COMMENTS: true,
    EDIT_ISSUES: true,
    CREATE_ISSUES: true,
    TRANSITION_ISSUES: true,
    ADMINISTER_PROJECTS: false,
    LINK_ISSUES: true
  },
  editor: {
    BROWSE_PROJECTS: true,
    ADD_COMMENTS: true,
    EDIT_ISSUES: true,
    CREATE_ISSUES: true,
    TRANSITION_ISSUES: false,
    ADMINISTER_PROJECTS: false,
    LINK_ISSUES: true
  },
  interviewer: {
    BROWSE_PROJECTS: true,
    ADD_COMMENTS: true,
    EDIT_ISSUES: false,
    CREATE_ISSUES: false,
    TRANSITION_ISSUES: false,
    ADMINISTER_PROJECTS: false,
    LINK_ISSUES: false
  },
  viewer: {
    BROWSE_PROJECTS: true,
    ADD_COMMENTS: false,
    EDIT_ISSUES: false,
    CREATE_ISSUES: false,
    TRANSITION_ISSUES: false,
    ADMINISTER_PROJECTS: false,
    LINK_ISSUES: false
  },
  denied: {
    BROWSE_PROJECTS: false,
    ADD_COMMENTS: false,
    EDIT_ISSUES: false,
    CREATE_ISSUES: false,
    TRANSITION_ISSUES: false,
    ADMINISTER_PROJECTS: false,
    LINK_ISSUES: false
  }
};

/**
 * Create an isolated in-memory Forge KVS mock supporting:
 * - get(key)
 * - set(key, value, { keyPolicy: 'FAIL_IF_EXISTS' })
 * - query().where('key', WhereConditions.beginsWith(prefix)).limit(n).cursor(c).getMany()
 * - transact().set(key, value).execute()
 */
export function createMockKvs({ failTransact = false } = {}) {
  const store = new Map();
  let failTransactFlag = failTransact;
  let staleQueryDelayFlag = false;
  let failKvsReadsFlag = false;
  let failKvsReadPrefixes = []; // partial outage: direct reads of keys with these prefixes throw 503
  let nextSetFault = null; // { mode: 'delay'|'503_before'|'503_after', ms?: number, keyPrefix?: string }

  const mockKvs = {
    get: async (key) => {
      if (failKvsReadsFlag) {
        const err = new Error('Simulated Forge KVS 503 read outage');
        err.status = 503;
        throw err;
      }
      if (failKvsReadPrefixes.some((p) => key.startsWith(p))) {
        const err = new Error(`Simulated Forge KVS 503 read outage on ${key}`);
        err.status = 503;
        throw err;
      }
      const val = store.get(key);
      return val === undefined ? undefined : structuredClone(val);
    },
    delete: async (key) => {
      store.delete(key);
    },
    set: async (key, val, opts = {}) => {
      const fault =
        nextSetFault && (!nextSetFault.keyPrefix || key.startsWith(nextSetFault.keyPrefix))
          ? nextSetFault
          : null;
      if (fault) {
        nextSetFault = null; // one-shot fault injection
        if (fault.mode === '503_before') {
          const err = new Error('Simulated Forge KVS 503 Service Unavailable (before write)');
          err.status = 503;
          throw err;
        }
        if (fault.mode === 'delay') {
          await new Promise((resolve) => setTimeout(resolve, fault.ms || 50));
        }
      }
      if (opts?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
        const err = new Error(`Key "${key}" already exists (FAIL_IF_EXISTS)`);
        err.code = 'KEY_ALREADY_EXISTS';
        throw err;
      }
      store.set(key, structuredClone(val));
      if (fault && fault.mode === '503_after') {
        const err = new Error('Simulated Forge KVS 503 Service Unavailable (after write committed)');
        err.status = 503;
        throw err;
      }
    },
    query: () => {
      let prefix = '';
      let maxLimit = 50;
      let startIdx = 0;
      const builder = {
        where: (_field, condition) => {
          prefix = String(condition?.values?.[0] ?? condition?.value ?? condition ?? '');
          return builder;
        },
        limit: (n) => {
          maxLimit = Number(n) || 50;
          return builder;
        },
        cursor: (c) => {
          startIdx = Number(c) || 0;
          return builder;
        },
        getMany: async () => {
          if (staleQueryDelayFlag) {
            return { results: [], nextCursor: undefined };
          }
          const matched = [...store.entries()]
            .filter(([k]) => !prefix || k.startsWith(prefix))
            .sort(([a], [b]) => a.localeCompare(b));
          const slice = matched.slice(startIdx, startIdx + maxLimit);
          const nextIdx = startIdx + slice.length;
          return {
            results: slice.map(([key, value]) => ({ key, value: structuredClone(value) })),
            nextCursor: nextIdx < matched.length ? String(nextIdx) : undefined
          };
        }
      };
      return builder;
    },
    transact: () => {
      const ops = [];
      const tx = {
        set: (key, val) => {
          ops.push({ key, val: structuredClone(val) });
          return tx;
        },
        execute: async () => {
          if (failTransactFlag) {
            throw new Error('Simulated KVS transact failure');
          }
          for (const op of ops) {
            store.set(op.key, op.val);
          }
        }
      };
      return tx;
    }
  };

  return {
    store,
    mockKvs,
    setFailTransact: (flag) => {
      failTransactFlag = Boolean(flag);
    },
    setStaleQueryDelay: (flag) => {
      staleQueryDelayFlag = Boolean(flag);
    },
    setFailKvsReads: (flag) => {
      failKvsReadsFlag = Boolean(flag);
    },
    setFailKvsReadPrefixes: (prefixes) => {
      failKvsReadPrefixes = Array.isArray(prefixes) ? [...prefixes] : [];
    },
    setNextSetFault: (fault) => {
      nextSetFault = fault;
    }
  };
}

/**
 * In-memory mock of Jira REST API v3, Confluence REST API v2, and Forge KVS.
 * Strictly implements api.asUser() (NO asApp()) to prove user-scoped authorization.
 * All names are 100% fictional.
 */
export function createMockAtlassianEnvironment({
  includeSubtaskType = true,
  emptyProject = false,
  permissionProfile = 'approver',
  currentUser = { accountId: 'acct-hiring-mgr', displayName: 'Taylor Morgan' }
} = {}) {
  const {
    store: kvsStore,
    mockKvs,
    setFailTransact,
    setStaleQueryDelay,
    setFailKvsReads,
    setFailKvsReadPrefixes,
    setNextSetFault
  } = createMockKvs();
  const issueProperties = new Map();
  const issueLinks = [];
  const confluenceSpaces = [
    { id: '100', key: 'HR', name: 'Hiring & People Ops (Restricted)', type: 'global' },
    { id: '200', key: 'OPS', name: 'Operations Archive', type: 'global' }
  ];
  const confluencePages = new Map();

  let activeProfile = permissionProfile;
  let activeUser = { ...currentUser };
  let failNextCommentPost = false;
  let failIssueLink = false;
  let confluenceAccessAllowed = true;
  let failConfluenceUpdate = false;
  let canSeeRestrictedComments = true;
  let failNextPropertyGet503 = false;

  if (!emptyProject) {
    confluencePages.set('55501', {
      id: '55501',
      spaceId: '100',
      title: DEMO_DATASET.confluencePage.title,
      version: { number: 1 },
      _links: { webui: '/spaces/HR/pages/55501/JD' },
      body: { storage: { value: DEMO_DATASET.confluencePage.htmlBody } }
    });
  }

  const jiraProjects = [{ id: '10000', key: 'HIRE', name: 'Clinic Hiring Loop', projectTypeKey: 'business' }];
  const jiraIssues = new Map();
  const jiraComments = new Map();

  if (!emptyProject) {
    jiraIssues.set('HIRE-1', {
      id: '20001',
      key: 'HIRE-1',
      fields: {
        summary: DEMO_DATASET.candidates[0].summary,
        description: textToAdf(DEMO_DATASET.candidates[0].descriptionTemplate('55501')),
        status: { name: 'Debrief' },
        project: { key: 'HIRE', name: 'Clinic Hiring Loop' },
        issuetype: { id: '10001', name: 'Task', subtask: false },
        labels: ['interview-loop-demo'],
        subtasks: []
      }
    });
    jiraIssues.set('HIRE-2', {
      id: '20002',
      key: 'HIRE-2',
      fields: {
        summary: DEMO_DATASET.candidates[1].summary,
        description: textToAdf(DEMO_DATASET.candidates[1].descriptionTemplate('55501')),
        status: { name: 'Debrief' },
        project: { key: 'HIRE', name: 'Clinic Hiring Loop' },
        issuetype: { id: '10001', name: 'Task', subtask: false },
        labels: ['interview-loop-demo'],
        subtasks: []
      }
    });

    jiraComments.set(
      'HIRE-1',
      DEMO_DATASET.candidates[0].comments.map((txt, idx) => ({
        id: `3000${idx + 1}`,
        author: { displayName: `Fictional Interviewer ${idx + 1}`, accountId: `acct-${idx + 1}` },
        created: '2026-11-27T01:00:00.000Z',
        updated: '2026-11-27T01:00:00.000Z',
        body: textToAdf(txt)
      }))
    );
    jiraComments.set(
      'HIRE-2',
      DEMO_DATASET.candidates[1].comments.map((txt, idx) => ({
        id: `4000${idx + 1}`,
        author: { displayName: `Fictional Interviewer ${idx + 1}`, accountId: `acct-${idx + 1}` },
        created: '2026-11-27T01:00:00.000Z',
        updated: '2026-11-27T01:00:00.000Z',
        body: textToAdf(txt)
      }))
    );
  }

  let nextId = 50000;

  function makeResponse(status, data) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => structuredClone(data),
      text: async () => JSON.stringify(data)
    };
  }

  function routeToString(routeArg) {
    if (typeof routeArg === 'string') return routeArg;
    return String(routeArg?.value ?? routeArg);
  }

  function getActivePerms() {
    return typeof activeProfile === 'string'
      ? PERMISSION_PROFILES[activeProfile] || PERMISSION_PROFILES.denied
      : activeProfile;
  }

  const projectIssueTypes = includeSubtaskType
    ? [
        { id: '10001', name: 'Task', subtask: false },
        { id: '10002', name: 'Sub-task', subtask: true }
      ]
    : [{ id: '10001', name: 'Task', subtask: false }];

  // Notice: ONLY asUser() is provided — if any code accidentally called api.asApp(), tests immediately fail!
  const mockApi = {
    asUser: () => ({
      requestJira: async (routeArg, opts = {}) => {
        const url = routeToString(routeArg);
        const method = (opts.method || 'GET').toUpperCase();
        const body = opts.body ? JSON.parse(opts.body) : null;
        const perms = getActivePerms();

        if (method === 'GET' && url === '/rest/api/3/myself') {
          return makeResponse(200, {
            accountId: activeUser.accountId,
            displayName: activeUser.displayName
          });
        }
        if (method === 'GET' && url.startsWith('/rest/api/3/mypermissions')) {
          const permissionsPayload = {};
          for (const [k, v] of Object.entries(perms)) {
            permissionsPayload[k] = { havePermission: Boolean(v) };
          }
          return makeResponse(200, { permissions: permissionsPayload });
        }
        if (method === 'GET' && url.startsWith('/rest/api/3/user?accountId=')) {
          const acctId = decodeURIComponent(url.split('accountId=')[1] || '');
          return makeResponse(200, {
            accountId: acctId,
            displayName: acctId === activeUser.accountId ? activeUser.displayName : `User ${acctId}`
          });
        }
        if (method === 'GET' && url.startsWith('/rest/api/3/project/search')) {
          if (!perms.BROWSE_PROJECTS) return makeResponse(403, { error: 'Forbidden' });
          return makeResponse(200, { values: jiraProjects });
        }
        if (method === 'GET' && url.match(/^\/rest\/api\/3\/project\/([^/?]+)$/)) {
          if (!perms.BROWSE_PROJECTS) return makeResponse(403, { error: 'Forbidden' });
          return makeResponse(200, {
            key: 'HIRE',
            issueTypes: projectIssueTypes
          });
        }
        if (method === 'POST' && url.startsWith('/rest/api/3/search/jql')) {
          if (!perms.BROWSE_PROJECTS) return makeResponse(403, { error: 'Forbidden' });
          const allIssues = [...jiraIssues.values()];
          const jql = body?.jql || '';
          const filtered = jql.includes('labels = "interview-loop-demo"')
            ? allIssues.filter((i) => (i.fields.labels || []).includes('interview-loop-demo'))
            : allIssues;
          const maxResults = Number(body?.maxResults) || 50;
          return makeResponse(200, { issues: filtered.slice(0, maxResults) });
        }
        if (method === 'POST' && url === '/rest/api/3/issueLink') {
          if (failIssueLink) return makeResponse(403, { error: 'Link permission denied' });
          issueLinks.push(body);
          const inward = jiraIssues.get(body?.inwardIssue?.key);
          const outward = jiraIssues.get(body?.outwardIssue?.key);
          if (inward && outward) {
            inward.fields.issuelinks = inward.fields.issuelinks || [];
            inward.fields.issuelinks.push({
              type: body.type,
              outwardIssue: {
                id: outward.id,
                key: outward.key,
                fields: { summary: outward.fields.summary, status: outward.fields.status }
              }
            });
          }
          return makeResponse(201, { ok: true });
        }
        if (method === 'POST' && url === '/rest/api/3/issue') {
          if (!perms.CREATE_ISSUES) return makeResponse(403, { error: 'Create permission denied' });
          const newKey = `${body.fields.project.key}-${jiraIssues.size + 1}`;
          const matchedType = projectIssueTypes.find((t) => t.id === body.fields.issuetype?.id) || projectIssueTypes[0];
          const created = {
            id: String(++nextId),
            key: newKey,
            fields: {
              summary: body.fields.summary,
              description: body.fields.description,
              status: { name: 'To Do' },
              project: { key: body.fields.project.key, name: 'Clinic Hiring Loop' },
              issuetype: matchedType,
              labels: body.fields.labels || [],
              subtasks: [],
              issuelinks: []
            }
          };
          jiraIssues.set(newKey, created);
          jiraComments.set(newKey, []);
          if (body.fields.parent?.key && jiraIssues.has(body.fields.parent.key)) {
            jiraIssues.get(body.fields.parent.key).fields.subtasks.push({
              id: created.id,
              key: created.key,
              fields: { summary: created.fields.summary, status: created.fields.status }
            });
          }
          return makeResponse(201, { id: created.id, key: created.key });
        }

        const propMatch = url.match(/^\/rest\/api\/3\/issue\/([^/?]+)\/properties\/([^/?]+)/);
        if (propMatch) {
          const [, key, propKey] = propMatch;
          const fullKey = `${key}:${propKey}`;
          if (method === 'PUT') {
            if (!perms.EDIT_ISSUES) return makeResponse(403, { error: 'Edit denied' });
            issueProperties.set(fullKey, body);
            return makeResponse(200, { ok: true });
          }
          if (method === 'GET') {
            if (!perms.BROWSE_PROJECTS) return makeResponse(403, { error: 'Browse denied' });
            if (failNextPropertyGet503 && propKey === 'interview-loop-approval') {
              failNextPropertyGet503 = false;
              return makeResponse(503, { error: 'Simulated Jira 503 Service Unavailable' });
            }
            if (!issueProperties.has(fullKey)) return makeResponse(404, { error: 'Not found' });
            return makeResponse(200, { key: propKey, value: issueProperties.get(fullKey) });
          }
        }

        const commentMatch = url.match(/^\/rest\/api\/3\/issue\/([^/?]+)\/comment/);
        if (commentMatch) {
          const issueKey = commentMatch[1];
          if (method === 'GET') {
            if (!perms.BROWSE_PROJECTS) return makeResponse(403, { error: 'Browse denied' });
            const rawAll = jiraComments.get(issueKey) || [];
            const all = canSeeRestrictedComments
              ? rawAll
              : rawAll.filter((c) => !c.visibility);
            const query = url.includes('?') ? new URLSearchParams(url.split('?')[1]) : new URLSearchParams();
            const startAt = Number(query.get('startAt') || 0);
            const maxResults = Number(query.get('maxResults') || 100);
            const slice = all.slice(startAt, startAt + maxResults);
            return makeResponse(200, {
              startAt,
              maxResults,
              total: all.length,
              comments: slice
            });
          }
          if (method === 'POST') {
            if (!perms.ADD_COMMENTS) return makeResponse(403, { error: 'Add comment denied' });
            if (failNextCommentPost) {
              failNextCommentPost = false;
              return makeResponse(500, { error: 'Simulated Jira comment outage' });
            }
            const list = jiraComments.get(issueKey) || [];
            const now = new Date().toISOString();
            const newComment = {
              id: String(++nextId),
              author: { displayName: activeUser.displayName, accountId: activeUser.accountId },
              created: now,
              updated: now,
              body: body.body
            };
            list.push(newComment);
            jiraComments.set(issueKey, list);
            return makeResponse(201, newComment);
          }
        }

        const issueMatch = url.match(/^\/rest\/api\/3\/issue\/([^/?]+)/);
        if (issueMatch && method === 'GET') {
          if (!perms.BROWSE_PROJECTS) return makeResponse(403, { error: 'Browse denied' });
          const issue = jiraIssues.get(issueMatch[1]);
          if (!issue) return makeResponse(404, { error: 'Issue not found' });
          return makeResponse(200, issue);
        }

        return makeResponse(404, { error: `Unhandled Jira route ${method} ${url}` });
      },

      requestConfluence: async (routeArg, opts = {}) => {
        const url = routeToString(routeArg);
        const method = (opts.method || 'GET').toUpperCase();
        const body = opts.body ? JSON.parse(opts.body) : null;

        if (method === 'GET' && url.startsWith('/wiki/api/v2/spaces')) {
          if (!confluenceAccessAllowed) return makeResponse(403, { error: 'Confluence forbidden' });
          return makeResponse(200, { results: confluenceSpaces });
        }
        if (method === 'POST' && url === '/wiki/api/v2/pages') {
          if (!confluenceAccessAllowed) return makeResponse(403, { error: 'Confluence forbidden' });
          // Real Confluence rejects duplicate title within the same space with HTTP 400
          const collision = [...confluencePages.values()].find(
            (p) => String(p.spaceId) === String(body.spaceId) && p.title === body.title
          );
          if (collision) {
            return makeResponse(400, {
              message: `A page with title "${body.title}" already exists in space ${body.spaceId}`
            });
          }
          const id = String(++nextId);
          const spaceObj = confluenceSpaces.find((s) => s.id === String(body.spaceId)) || { key: 'HR' };
          const page = {
            id,
            spaceId: String(body.spaceId),
            parentId: body.parentId ? String(body.parentId) : null,
            title: body.title,
            version: { number: 1 },
            _links: { webui: `/spaces/${spaceObj.key}/pages/${id}` },
            body: { storage: { value: body.body.value } }
          };
          confluencePages.set(id, page);
          return makeResponse(201, page);
        }
        const pageById = url.match(/^\/wiki\/api\/v2\/pages\/(\d+)/);
        if (pageById && method === 'PUT') {
          if (!confluenceAccessAllowed || failConfluenceUpdate) {
            return makeResponse(403, { error: 'Confluence page update restricted or forbidden' });
          }
          const existing = confluencePages.get(pageById[1]);
          if (!existing) return makeResponse(404, { error: 'Page not found' });
          const updated = {
            ...existing,
            title: body.title,
            spaceId: String(body.spaceId),
            parentId: body.parentId !== undefined ? (body.parentId ? String(body.parentId) : null) : (existing.parentId || null),
            version: { number: body.version.number },
            body: { storage: { value: body.body.value } }
          };
          confluencePages.set(pageById[1], updated);
          return makeResponse(200, updated);
        }
        if (pageById && method === 'GET') {
          if (!confluenceAccessAllowed) return makeResponse(403, { error: 'Confluence page access denied' });
          const page = confluencePages.get(pageById[1]);
          if (!page) return makeResponse(404, { error: 'Page not found' });
          return makeResponse(200, page);
        }
        if (method === 'GET' && url.startsWith('/wiki/api/v2/pages')) {
          if (!confluenceAccessAllowed) return makeResponse(403, { error: 'Confluence forbidden' });
          return makeResponse(200, { results: [...confluencePages.values()] });
        }

        return makeResponse(404, { error: `Unhandled Confluence route ${method} ${url}` });
      }
    })
  };

  return {
    mockApi,
    mockKvs,
    kvsStore,
    issueProperties,
    jiraIssues,
    jiraComments,
    issueLinks,
    confluencePages,
    setPermissionProfile: (profile) => {
      activeProfile = profile;
    },
    setCurrentUser: (user) => {
      activeUser = { ...user };
    },
    setFailNextCommentPost: (flag) => {
      failNextCommentPost = Boolean(flag);
    },
    setFailIssueLink: (flag) => {
      failIssueLink = Boolean(flag);
    },
    setConfluenceAccess: (allowed) => {
      confluenceAccessAllowed = Boolean(allowed);
    },
    setFailConfluenceUpdate: (flag) => {
      failConfluenceUpdate = Boolean(flag);
    },
    setCanSeeRestrictedComments: (allowed) => {
      canSeeRestrictedComments = Boolean(allowed);
    },
    setFailNextPropertyGet503: (flag) => {
      failNextPropertyGet503 = Boolean(flag);
    },
    setFailTransact,
    setStaleQueryDelay,
    setFailKvsReads,
    setFailKvsReadPrefixes,
    setNextSetFault
  };
}
