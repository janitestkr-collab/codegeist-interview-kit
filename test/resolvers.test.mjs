import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInterviewKitAction,
  analyzeCandidateFeedbackAction,
  getInterviewKitAction,
  panelResolvers,
  hubResolvers,
  confluenceActionResolvers
} from '../src/index.js';
import {
  setAtlassianClientsForTest,
  resetAtlassianClients,
  textToAdf,
  loadApprovalHistory,
  loadHumanApproval
} from '../src/services/atlassianService.js';
import { DEMO_DATASET } from '../scripts/seed-demo.mjs';

const PERMISSION_PROFILES = {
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
function createMockKvs({ failTransact = false } = {}) {
  const store = new Map();
  let failTransactFlag = failTransact;
  let staleQueryDelayFlag = false;

  const mockKvs = {
    get: async (key) => {
      const val = store.get(key);
      return val === undefined ? undefined : structuredClone(val);
    },
    set: async (key, val, opts = {}) => {
      if (opts?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(key)) {
        const err = new Error(`Key "${key}" already exists (FAIL_IF_EXISTS)`);
        err.code = 'KEY_ALREADY_EXISTS';
        throw err;
      }
      store.set(key, structuredClone(val));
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
    }
  };
}

/**
 * In-memory mock of Jira REST API v3, Confluence REST API v2, and Forge KVS.
 * Strictly implements api.asUser() (NO asApp()) to prove user-scoped authorization.
 * All names are 100% fictional.
 */
function createMockAtlassianEnvironment({
  includeSubtaskType = true,
  emptyProject = false,
  permissionProfile = 'approver',
  currentUser = { accountId: 'acct-hiring-mgr', displayName: 'Taylor Morgan' }
} = {}) {
  const { store: kvsStore, mockKvs, setFailTransact, setStaleQueryDelay } = createMockKvs();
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
    setFailTransact,
    setStaleQueryDelay
  };
}

// ============================================================================
// Core & Regression Tests (All running strictly via api.asUser())
// ============================================================================

test('Rovo/MCP build-interview-kit action reads Confluence JD and stores kit in KVS + zero-PII Jira property', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  try {
    const res = await buildInterviewKitAction(
      { issueKey: 'HIRE-1', confluencePageId: '55501' },
      { accountId: 'acct-mgr-1' }
    );
    assert.equal(res.success, true);
    assert.equal(res.issueKey, 'HIRE-1');
    assert.equal(res.source.type, 'confluence-page');
    assert.equal(res.source.ref, '55501');
    assert.equal(res.competencyCount, 4);
    assert.equal(res.doNotAskCount, 6);
    assert.ok(env.kvsStore.has('kit:HIRE-1'));
    const kitProp = env.issueProperties.get('HIRE-1:interview-loop-kit');
    assert.equal(kitProp.schemaVersion, 2);
    assert.equal(kitProp.competencyCount, 4);
    assert.equal(kitProp.roleHighlights, undefined, 'Jira issue property must not mirror JD excerpts');
  } finally {
    resetAtlassianClients();
  }
});

test('Rovo/MCP analyze-candidate-feedback groups evidence, flags vague phrases & missing scores, posts DRAFT comment, never auto-decides', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-mgr-1' };
  try {
    await buildInterviewKitAction({ issueKey: 'HIRE-1', confluencePageId: '55501' }, ctx);
    const memoRes = await analyzeCandidateFeedbackAction({ issueKey: 'HIRE-1', postDraftComment: true }, ctx);

    assert.equal(memoRes.success, true);
    assert.equal(memoRes.status, 'DRAFT_PENDING_HUMAN_APPROVAL');
    assert.equal(memoRes.autoDecisionBlocked, true);
    assert.equal(memoRes.evidenceReadiness, 'NEEDS_MORE_EVIDENCE');
    assert.ok(memoRes.vagueJudgementFlags.length >= 2);
    assert.equal(memoRes.missingScores.length, 1);
    assert.ok(memoRes.postedCommentId);
    assert.equal(env.jiraComments.get('HIRE-1').length, 4);

    // Re-running analysis must ignore our own DRAFT comment
    const secondRun = await analyzeCandidateFeedbackAction({ issueKey: 'HIRE-1', postDraftComment: false }, ctx);
    assert.equal(secondRun.vagueJudgementFlags.length, memoRes.vagueJudgementFlags.length);
  } finally {
    resetAtlassianClients();
  }
});

test('Rovo/MCP analyze-candidate-feedback catches 2-point calibration split on HIRE-2', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  try {
    const memoRes = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-2', postDraftComment: false },
      { accountId: 'acct-mgr-1' }
    );
    assert.equal(memoRes.success, true);
    assert.equal(memoRes.calibrationGaps.length, 1);
    assert.equal(memoRes.calibrationGaps[0].minScore, 2);
    assert.equal(memoRes.calibrationGaps[0].maxScore, 4);
    assert.ok(memoRes.vagueJudgementFlags.length >= 3);
  } finally {
    resetAtlassianClients();
  }
});

test('Jira Issue Panel resolvers support full human-in-the-loop workflow (state, structured feedback, version-bound approval)', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    const built = await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    assert.equal(built.ok, true);

    const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(analyzed.ok, true);
    assert.equal(analyzed.memo.missingScores.length, 1);

    const missingComp = analyzed.memo.missingScores[0].competencyName;
    const submitted = await panelResolvers.submitStructuredFeedback({
      payload: {
        interviewerName: 'Elena Ortiz (Operations Coordinator)',
        competencyName: missingComp,
        score: 3,
        evidence: 'Walked through auditing 40 patient intake charts per week and verifying insurance eligibility before check-in with zero billing rejects.'
      },
      context: ctx
    });
    assert.equal(submitted.ok, true);
    assert.equal(submitted.memo.missingScores.length, 0);
    assert.equal(submitted.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');

    const badApproval = await panelResolvers.recordHumanApproval({
      payload: { decision: 'PROCEED_TO_OFFER', rationale: 'ok' },
      context: ctx
    });
    assert.equal(badApproval.ok, false);

    const approved = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        reviewerName: 'Spoofed Name Attempt',
        rationale: 'All 4 competencies meet or exceed bar (3-4/4) with verified observable examples after closing the Operations score gap.',
        expectedMemoFingerprint: submitted.memo.evidenceFingerprint,
        idempotencyKey: 'idem-hire1-001'
      },
      context: ctx
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.approval.approverAccountId, 'acct-hiring-mgr');
    assert.equal(approved.approval.reviewerName, 'Taylor Morgan', 'Signer name must come strictly from Jira /myself, never client payload');
    assert.equal(approved.postedAuditCommentId, null, 'Audit comment posting must be strictly opt-in (default false)');

    const fetched = await getInterviewKitAction({ issueKey: 'HIRE-1' }, { accountId: 'acct-hiring-mgr' });
    assert.equal(fetched.success, true);
    assert.equal(fetched.memoStatus, 'HUMAN_REVIEWED_PROCEED_TO_OFFER');
    assert.equal(fetched.approvalIsCurrent, true);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 3 + G3: Hiring Loop Hub explicit-space sample seeding is idempotent and separates Human Reviewed KPI', async () => {
  const env = createMockAtlassianEnvironment({ emptyProject: true });
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    const initialHub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(initialHub.ok, true);
    assert.equal(initialHub.kpis.totalCandidates, 0);

    // 1. Explicit Confluence space selection ('100') creates JD + 3 candidates
    const seeded1 = await hubResolvers.loadSampleHiringLoop({ payload: { spaceId: '100' }, context: hubCtx });
    assert.equal(seeded1.ok, true);
    assert.equal(seeded1.createdCount, 3);
    assert.equal(seeded1.reusedCount, 0);
    assert.equal(seeded1.confluence.created, true);

    // 2. Re-running is 100% idempotent (0 duplicates)
    const seeded2 = await hubResolvers.loadSampleHiringLoop({ payload: { spaceId: '100' }, context: hubCtx });
    assert.equal(seeded2.ok, true);
    assert.equal(seeded2.createdCount, 0);
    assert.equal(seeded2.reusedCount, 3);
    assert.equal(seeded2.recoveredCommentsCount, 0);
    assert.equal(seeded2.confluence.created, false);

    // 3. Hub aggregates KPIs accurately
    const hubState = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(hubState.ok, true);
    assert.equal(hubState.kpis.totalCandidates, 3);
    assert.equal(hubState.kpis.kitsReady, 3);
    assert.equal(hubState.kpis.calibrationGapCandidates, 1);
    assert.equal(hubState.kpis.biasRiskCandidates, 1);
    assert.equal(hubState.kpis.humanReviewedCount, 0);
    assert.equal(hubState.kpis.proceedApprovedCurrentCount, 0);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 2B: createInterviewerSubtasks creates 4 role-based sub-tasks idempotently and excludes them from Project Hub', async () => {
  const env = createMockAtlassianEnvironment({ includeSubtaskType: true });
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const panelCtx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: panelCtx });

    const first = await panelResolvers.createInterviewerSubtasks({ context: panelCtx });
    assert.equal(first.ok, true);
    assert.equal(first.createdCount, 4);
    assert.equal(first.skippedCount, 0);
    assert.equal(first.subtasks.length, 4);
    assert.ok(first.subtasks.every((s) => s.mode === 'subtask'));

    const second = await panelResolvers.createInterviewerSubtasks({ context: panelCtx });
    assert.equal(second.ok, true);
    assert.equal(second.createdCount, 0);
    assert.equal(second.skippedCount, 4);

    const hub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(hub.kpis.totalCandidates, 2);
    const hire1Row = hub.candidates.find((c) => c.key === 'HIRE-1');
    assert.equal(hire1Row.subtaskCount, 4);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 2B fallback: createInterviewerSubtasks falls back to linked Task and surfaces link failures explicitly', async () => {
  const env = createMockAtlassianEnvironment({ includeSubtaskType: false });
  env.setFailIssueLink(true);
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const panelCtx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: panelCtx });

    const res = await panelResolvers.createInterviewerSubtasks({ context: panelCtx });
    assert.equal(res.ok, true);
    assert.equal(res.createdCount, 4);
    assert.ok(res.subtasks.every((s) => s.mode === 'linked-task'));
    assert.equal(res.linkWarnings.length, 4, 'Failed Jira issue links must be surfaced explicitly rather than swallowed');
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 4: Governance gate blocks unacknowledged PROCEED_TO_OFFER on flagged candidate and preserves atomic audit trail', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.ok(memo1.memo.calibrationGaps.length >= 1);

    const blocked = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Attempting to proceed without acknowledging calibration split and missing score.',
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.requiresFlagAcknowledgement, true);

    const step1 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Holding pending calibration debrief on Safety protocol score (2/4 vs 4/4) and Communication interview.',
        postAuditComment: true,
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint,
        idempotencyKey: 'idem-step-1'
      },
      context: ctx
    });
    assert.equal(step1.ok, true);
    assert.equal(step1.approval.sequence, 1);
    assert.equal(step1.approval.reviewerName, 'Taylor Morgan');
    assert.ok(step1.postedAuditCommentId);

    const step2 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Calibration debrief completed live with Clinical Lead; taking human accountability to proceed.',
        acknowledgeUnresolvedFlags: true,
        postAuditComment: true,
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint,
        idempotencyKey: 'idem-step-2'
      },
      context: ctx
    });
    assert.equal(step2.ok, true);
    assert.equal(step2.approval.sequence, 2);
    assert.equal(step2.approval.flagsExplicitlyAcknowledged, true);
    assert.equal(step2.approvalHistory.length, 2);
    assert.equal(step2.approvalHistory[0].decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(step2.approvalHistory[1].decision, 'PROCEED_TO_OFFER');

    // Audit comments must not pollute feedback analysis
    const memo2 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(memo2.memo.feedbackCommentCount, memo1.memo.feedbackCommentCount);

    const panelState = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(panelState.currentUser.displayName, 'Taylor Morgan');
    assert.equal(panelState.approvalHistory.length, 2);
    assert.equal(panelState.approvalIsCurrent, true);

    const pub = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100' },
      context: ctx
    });
    assert.equal(pub.ok, true);
    assert.equal(pub.approvalIsCurrent, true);
    const savedPage = env.confluencePages.get(pub.page.pageId);
    assert.match(savedPage.body.storage.value, /Immutable Human Decision Audit Trail/);
    assert.match(savedPage.body.storage.value, /HOLD MORE EVIDENCE/);
    assert.match(savedPage.body.storage.value, /PROCEED TO OFFER/);
    assert.doesNotMatch(savedPage.body.storage.value, /acct-hiring-mgr/, 'Confluence Brief must omit raw accountId');
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3 Security, Governance, Concurrency, Privacy & Continuity Verification Tests
// ============================================================================

test('G3-1: Server-side authorization matrix enforces Jira permissions and rejects unauthenticated or under-privileged callers', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    // Prepare kit & memo as approver
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });

    // 1. Unauthenticated caller rejected everywhere
    const noAuthPanel = await panelResolvers.getPanelState({ context: { extension: { issue: { key: 'HIRE-1' } } } });
    assert.equal(noAuthPanel.ok, false);
    assert.match(noAuthPanel.error, /Authentication required/i);

    const noAuthAction = await getInterviewKitAction({ issueKey: 'HIRE-1' }, {});
    assert.equal(noAuthAction.success, false);

    // 2. Denied user (no browse) cannot read KVS data
    env.setPermissionProfile('denied');
    const deniedState = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(deniedState.ok, false);
    assert.match(deniedState.error, /Permission denied/i);

    // 3. Read-only Viewer can view panel state, but CANNOT build kit, comment, approve, or publish
    env.setPermissionProfile('viewer');
    const viewerState = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(viewerState.ok, true);
    assert.equal(viewerState.permissions.canBrowse, true);
    assert.equal(viewerState.permissions.canApproveHiring, false);

    const viewerBuild = await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    assert.equal(viewerBuild.ok, false);
    assert.match(viewerBuild.error, /Permission denied/i);

    const viewerApprove = await panelResolvers.recordHumanApproval({
      payload: { decision: 'HOLD_MORE_EVIDENCE', rationale: 'Viewer should never be allowed to approve.' },
      context: ctx
    });
    assert.equal(viewerApprove.ok, false);
    assert.equal(viewerApprove.forbidden, true);

    const viewerPub = await panelResolvers.publishKitToConfluence({ payload: { spaceId: '100' }, context: ctx });
    assert.equal(viewerPub.ok, false);

    // 4. Comment-only Interviewer can submit feedback, but CANNOT record hiring approval
    env.setPermissionProfile('interviewer');
    const interviewerFeedback = await panelResolvers.submitStructuredFeedback({
      payload: {
        competencyName: 'Scheduling, Documentation & Detail Accuracy',
        score: 3,
        evidence: 'Walked through verifying 30 patient appointment templates with zero double-bookings over 2 weeks.'
      },
      context: ctx
    });
    assert.equal(interviewerFeedback.ok, true);

    const interviewerApprove = await panelResolvers.recordHumanApproval({
      payload: { decision: 'HOLD_MORE_EVIDENCE', rationale: 'Interviewer should not be allowed to finalize hiring approval.' },
      context: ctx
    });
    assert.equal(interviewerApprove.ok, false);
    assert.equal(interviewerApprove.forbidden, true);

    // 5. Editor WITHOUT transition/admin permission CANNOT record hiring approval
    env.setPermissionProfile('editor');
    const editorApprove = await panelResolvers.recordHumanApproval({
      payload: { decision: 'HOLD_MORE_EVIDENCE', rationale: 'Editor without transition/admin cannot approve hiring.' },
      context: ctx
    });
    assert.equal(editorApprove.ok, false);
    assert.equal(editorApprove.forbidden, true);

    // 6. Approver (edit + transition) succeeds
    env.setPermissionProfile('approver');
    const approverRes = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Verified complete evidence across all 4 competencies after review.',
        expectedMemoFingerprint: interviewerFeedback.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(approverRes.ok, true);
  } finally {
    resetAtlassianClients();
  }
});

test('G3-2: Evidence-version binding rejects stale-memo approvals and flags post-approval evidence edits as Re-Review Required', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });

    // Inject a brand-new interviewer comment AFTER memo1 was drafted
    env.jiraComments.get('HIRE-1').push({
      id: '99001',
      author: { displayName: 'Dr. Hannah Sato', accountId: 'acct-sato' },
      created: '2026-11-29T05:00:00.000Z',
      updated: '2026-11-29T05:00:00.000Z',
      body: textToAdf('Interviewer: Dr. Hannah Sato\nSafety, Hygiene & Protocol Adherence (1/4): Candidate admitted ignoring sterilization checklists.')
    });

    // Attempting to approve against stale memo1 MUST be rejected
    const staleAttempt = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Trying to approve before re-analyzing the new red-flag comment.',
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(staleAttempt.ok, false);
    assert.equal(staleAttempt.staleMemo, true);

    // Re-analyze updates fingerprint
    const memo2 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.notEqual(memo2.memo.evidenceFingerprint, memo1.memo.evidenceFingerprint);

    // Passing old expectedMemoFingerprint MUST also be rejected
    const wrongFpAttempt = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Client had an older browser tab open with stale memo fingerprint.',
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(wrongFpAttempt.ok, false);
    assert.equal(wrongFpAttempt.staleMemo, true);

    // Approving with fresh memo2 fingerprint succeeds
    const approved = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Reviewed fresh evidence including new safety concern; holding for follow-up.',
        expectedMemoFingerprint: memo2.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.approval.approvedMemoFingerprint, memo2.memo.evidenceFingerprint);

    // Now add another comment AFTER approval -> approval must immediately become stale (Re-Review Required)
    env.jiraComments.get('HIRE-1').push({
      id: '99002',
      author: { displayName: 'Elena Ortiz', accountId: 'acct-ortiz' },
      created: '2026-11-29T06:00:00.000Z',
      updated: '2026-11-29T06:00:00.000Z',
      body: textToAdf('Interviewer: Elena Ortiz\nFollow-up note: additional reference check raised scheduling concerns.')
    });

    const panelAfterEdit = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(panelAfterEdit.memoIsStale, true);
    assert.equal(panelAfterEdit.approvalIsCurrent, false);

    // Publishing Decision Brief while stale MUST render RE-REVIEW REQUIRED (never HUMAN APPROVED)
    const stalePub = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100' },
      context: ctx
    });
    assert.equal(stalePub.ok, true);
    assert.equal(stalePub.approvalIsCurrent, false);
    assert.equal(stalePub.page.approvalStatus, 'STALE_REQUIRES_REREVIEW');
    const savedHtml = env.confluencePages.get(stalePub.page.pageId).body.storage.value;
    assert.match(savedHtml, /RE-REVIEW REQUIRED/);
    assert.doesNotMatch(savedHtml, /HUMAN DECISION RECORDED \(CURRENT EVIDENCE\)/);
  } finally {
    resetAtlassianClients();
  }
});

test('G3-3: Concurrent approvals preserve zero-lost-write atomic sequences, idempotent retries, decoupled audit comments, and pointer self-healing', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memoInit = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const fp = memoInit.memo.evidenceFingerprint;

    // 1. Fire two concurrent approval writes simultaneously -> FAIL_IF_EXISTS retry guarantees BOTH #1 and #2 survive
    const [resA, resB] = await Promise.all([
      panelResolvers.recordHumanApproval({
        payload: {
          decision: 'HOLD_MORE_EVIDENCE',
          rationale: 'Concurrent reviewer A recording initial hold decision.',
          expectedMemoFingerprint: fp,
          idempotencyKey: 'idem-concurrent-A'
        },
        context: ctx
      }),
      panelResolvers.recordHumanApproval({
        payload: {
          decision: 'FOLLOW_UP_INTERVIEW',
          rationale: 'Concurrent reviewer B recording follow-up interview decision.',
          expectedMemoFingerprint: fp,
          idempotencyKey: 'idem-concurrent-B'
        },
        context: ctx
      })
    ]);
    assert.equal(resA.ok, true);
    assert.equal(resB.ok, true);
    assert.notEqual(resA.approval.sequence, resB.approval.sequence, 'Concurrent writes must claim distinct sequence numbers');

    const historyAfterConcurrent = await loadApprovalHistory('HIRE-1');
    assert.equal(historyAfterConcurrent.length, 2, 'Zero lost writes under concurrent approval');
    assert.deepEqual(
      historyAfterConcurrent.map((h) => h.sequence),
      [1, 2]
    );

    // 2. Retrying with identical idempotencyKey returns exact prior entry without duplicating
    const replay = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Concurrent reviewer A recording initial hold decision.',
        expectedMemoFingerprint: fp,
        idempotencyKey: 'idem-concurrent-A'
      },
      context: ctx
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.approval.entryId, resA.approval.entryId);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 2, 'Idempotent replay must not create a 3rd entry');

    // 3. Optional Jira audit comment failure MUST NOT roll back or fail the durable KVS approval
    env.setFailNextCommentPost(true);
    const commentFailRes = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'DO_NOT_PROCEED',
        rationale: 'Testing decoupled Jira comment outage resilience after committee review.',
        postAuditComment: true,
        expectedMemoFingerprint: fp,
        idempotencyKey: 'idem-comment-outage'
      },
      context: ctx
    });
    assert.equal(commentFailRes.ok, true);
    assert.equal(commentFailRes.approval.sequence, 3);
    assert.equal(commentFailRes.postedAuditCommentId, null);
    assert.match(commentFailRes.auditCommentError, /durably saved/i);

    // 4. KVS transact() pointer commit failure self-heals via atomic approval-entry:* scan
    env.setFailTransact(true);
    const txFailRes = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Testing pointer commit warning + self-healing atomic scan.',
        expectedMemoFingerprint: fp,
        idempotencyKey: 'idem-tx-fail'
      },
      context: ctx
    });
    assert.equal(txFailRes.ok, true);
    assert.equal(txFailRes.approval.sequence, 4);
    assert.match(txFailRes.pointerCommitWarning, /durably saved/i);

    const latestSelfHealed = await loadHumanApproval('HIRE-1');
    assert.equal(latestSelfHealed.sequence, 4, 'loadHumanApproval must self-heal from atomic approval-entry:* keys');
  } finally {
    resetAtlassianClients();
  }
});

test('G3-4: Zero-PII Jira properties, legacy KVS preservation, and untrusted legacy Jira-property isolation', async () => {
  const env = createMockAtlassianEnvironment();
  // Seed an editable Jira issue property ONLY (no KVS record) on HIRE-2 -> must stay UNVERIFIED_LEGACY_REFERENCE
  env.issueProperties.set('HIRE-2:interview-loop-approval', {
    decision: 'PROCEED_TO_OFFER',
    reviewerName: 'Legacy Property Editor',
    approvedAt: '2026-11-20T00:00:00.000Z'
  });
  // Seed a legacy single-object KVS approval on HIRE-1 -> must be preserved as #1 when appending #2
  env.kvsStore.set('approval:HIRE-1', {
    issueKey: 'HIRE-1',
    decision: 'HOLD_MORE_EVIDENCE',
    rationale: 'Legacy decision recorded before atomic audit upgrade.',
    reviewerName: 'Marcus Bennett',
    reviewerAccountId: 'acct-legacy',
    approvedAt: '2026-11-27T02:00:00.000Z'
  });

  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx1 = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const ctx2 = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } };
  try {
    // 1. HIRE-2 Jira-property-only record MUST NOT be promoted into verified KVS history or marked current
    const state2 = await panelResolvers.getPanelState({ context: ctx2 });
    assert.equal(state2.approval, null);
    assert.equal(state2.approvalHistory.length, 0);
    assert.equal(state2.approvalIsCurrent, false);
    assert.equal(state2.legacyUnverifiedApproval.trustLevel, 'UNVERIFIED_LEGACY_REFERENCE');

    // 2. HIRE-1 legacy KVS single approval IS preserved as #1 when appending #2 (and stays LEGACY_PRE_V3_KVS)
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx1 });
    const analyzed1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx1 });

    const before1 = await panelResolvers.getPanelState({ context: ctx1 });
    assert.equal(before1.approvalHistory.length, 1);
    assert.equal(before1.approvalHistory[0].migratedFromLegacyKvs, true);
    assert.equal(before1.approvalHistory[0].trustLevel, 'LEGACY_PRE_V3_KVS');
    assert.equal(before1.approvalHistory[0].reviewerName, 'Marcus Bennett');

    const next1 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'FOLLOW_UP_INTERVIEW',
        rationale: 'Scheduling targeted 20-minute scheduling accuracy follow-up interview.',
        expectedMemoFingerprint: analyzed1.memo.evidenceFingerprint
      },
      context: ctx1
    });
    assert.equal(next1.ok, true);
    assert.equal(next1.approvalHistory.length, 2);
    assert.equal(next1.approvalHistory[0].reviewerName, 'Marcus Bennett');
    assert.equal(next1.approvalHistory[0].trustLevel, 'LEGACY_PRE_V3_KVS');
    assert.equal(next1.approvalHistory[1].sequence, 2);
    assert.equal(next1.approvalHistory[1].trustLevel, 'VERIFIED_KVS_AUDIT');

    // 3. Verify ZERO-PII, ZERO-VERDICT Jira issue property mirror on HIRE-1 (schemaVersion 3!)
    const approvalProp = env.issueProperties.get('HIRE-1:interview-loop-approval');
    assert.equal(approvalProp.schemaVersion, 3);
    assert.equal(approvalProp.hasHumanReview, true);
    assert.equal(approvalProp.decision, undefined, 'Jira issue property must NOT store hiring decision verdict');
    assert.equal(approvalProp.approverAccountId, undefined, 'Jira issue property must NOT store approverAccountId');
    assert.equal(approvalProp.reviewerName, undefined, 'Jira issue property must NOT store real name');
    assert.equal(approvalProp.rationale, undefined, 'Jira issue property must NOT store rationale text');
  } finally {
    resetAtlassianClients();
  }
});

test('G3-5: Confluence publishing requires explicit space, never overwrites unrelated manual pages, and honors space switching', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    const built = await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });

    // 1. Missing spaceId rejected
    const noSpace = await panelResolvers.publishKitToConfluence({ payload: {}, context: ctx });
    assert.equal(noSpace.ok, false);
    assert.match(noSpace.error, /explicitly select a target Confluence space/i);

    // 2. Plant an unrelated manual Confluence page with the exact title our app would use
    const collidingTitle = `Interview Kit: ${built.kit.roleTitle} (HIRE-1)`.slice(0, 250);
    env.confluencePages.set('77777', {
      id: '77777',
      spaceId: '100',
      title: collidingTitle,
      version: { number: 3 },
      _links: { webui: '/spaces/HR/pages/77777/manual' },
      body: { storage: { value: '<p>IMPORTANT MANUAL HR POLICY DO NOT OVERWRITE</p>' } }
    });

    const pub1 = await panelResolvers.publishKitToConfluence({ payload: { spaceId: '100' }, context: ctx });
    assert.equal(pub1.ok, true);
    assert.equal(pub1.created, true);
    assert.equal(pub1.disambiguatedTitle, true);
    assert.notEqual(pub1.page.pageId, '77777', 'Must NEVER overwrite an unrelated manual page');
    assert.match(env.confluencePages.get('77777').body.storage.value, /IMPORTANT MANUAL HR POLICY/);

    // 3. Re-publishing to the SAME space updates our own app-owned page (v2)
    const pub2 = await panelResolvers.publishKitToConfluence({ payload: { spaceId: '100' }, context: ctx });
    assert.equal(pub2.ok, true);
    assert.equal(pub2.updated, true);
    assert.equal(pub2.page.pageId, pub1.page.pageId);
    assert.equal(pub2.page.versionNumber, 2);

    // 4. Switching to a DIFFERENT space ('200') creates a new page in space '200' instead of mutating space '100'
    const pubOtherSpace = await panelResolvers.publishKitToConfluence({ payload: { spaceId: '200' }, context: ctx });
    assert.equal(pubOtherSpace.ok, true);
    assert.equal(pubOtherSpace.created, true);
    assert.equal(pubOtherSpace.page.spaceId, '200');
    assert.notEqual(pubOtherSpace.page.pageId, pub1.page.pageId);
  } finally {
    resetAtlassianClients();
  }
});

test('G3-6: Split-KVS Jira<->Confluence continuity — Confluence contentAction creates Jira candidate + sub-tasks and Jira panel auto-materializes kit', async () => {
  const env = createMockAtlassianEnvironment();
  const confluenceKvs = createMockKvs();
  const jiraKvs = createMockKvs();

  // Step 1: Run Confluence contentAction using Confluence's isolated KVS
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: confluenceKvs.mockKvs });
  const confCtx = { accountId: 'acct-hiring-mgr', extension: { content: { id: '55501' } } };
  let createdIssueKey;
  try {
    const state = await confluenceActionResolvers.getConfluenceActionState({ context: confCtx });
    assert.equal(state.ok, true);
    assert.equal(state.page.id, '55501');
    assert.equal(state.preview.competencies.length, 4);

    const created = await confluenceActionResolvers.createCandidateFromJd({
      payload: {
        projectKey: 'HIRE',
        candidateName: 'Alex Kim',
        createSubtasks: true
      },
      context: confCtx
    });
    assert.equal(created.ok, true);
    assert.equal(created.competencyCount, 4);
    assert.equal(created.subtasksCreated, 4);
    assert.equal(confluenceKvs.store.size, 0, 'Confluence handler must NOT write orphaned data into Confluence isolated KVS');
    createdIssueKey = created.issueKey;
  } finally {
    resetAtlassianClients();
  }

  // Step 2: Open the created issue inside Jira using Jira's SEPARATE empty KVS
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: jiraKvs.mockKvs });
  const jiraCtx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: createdIssueKey } } };
  try {
    const jiraPanel = await panelResolvers.getPanelState({ context: jiraCtx });
    assert.equal(jiraPanel.ok, true);
    assert.equal(jiraPanel.autoInitializedFromConfluence, true);
    assert.ok(jiraPanel.kit, 'Jira panel must auto-materialize full kit from linked Confluence JD');
    assert.equal(jiraPanel.kit.competencies.length, 4);
    assert.ok(jiraPanel.kit.competencies[0].questions.length === 2);
    assert.equal(jiraPanel.subtasks.length, 4, 'All 4 native Jira sub-tasks created from Confluence must appear immediately');
    assert.ok(jiraKvs.store.has(`kit:${createdIssueKey}`), 'Full kit must now be persisted in Jira canonical KVS');
  } finally {
    resetAtlassianClients();
  }
});

test('G3-7: Comment pagination (>100 comments), Hub non-hiring issue filtering, and partial demo comment recovery', async () => {
  const env = createMockAtlassianEnvironment();

  // Add an ordinary non-hiring Jira task to the project
  env.jiraIssues.set('HIRE-99', {
    id: '29999',
    key: 'HIRE-99',
    fields: {
      summary: 'Renew clinic printer toner subscription',
      description: textToAdf('Monthly office supplies renewal task.'),
      status: { name: 'To Do' },
      project: { key: 'HIRE', name: 'Clinic Hiring Loop' },
      issuetype: { id: '10001', name: 'Task', subtask: false },
      labels: ['office-ops'],
      subtasks: []
    }
  });
  env.jiraComments.set('HIRE-99', []);

  // Add 105 comments to HIRE-1 so comment pagination crosses page 2 (>100)
  const existingHire1Comments = env.jiraComments.get('HIRE-1');
  for (let i = 0; i < 102; i += 1) {
    existingHire1Comments.push({
      id: `35${String(i).padStart(3, '0')}`,
      author: { displayName: `Panelist ${i}`, accountId: `acct-p-${i}` },
      created: '2026-11-28T00:00:00.000Z',
      updated: '2026-11-28T00:00:00.000Z',
      body: textToAdf(`Interviewer: Panelist ${i}\nGeneral scheduling logistics note #${i}.`)
    });
  }
  // Put the missing competency score on comment #106 (page 2!)
  existingHire1Comments.push({
    id: '39999',
    author: { displayName: 'Elena Ortiz', accountId: 'acct-elena' },
    created: '2026-11-28T01:00:00.000Z',
    updated: '2026-11-28T01:00:00.000Z',
    body: textToAdf(
      'Interviewer: Elena Ortiz\nScheduling, Documentation & Detail Accuracy (4/4): Demonstrated auditing 50 patient charts weekly with zero billing errors.'
    )
  });

  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const panelCtx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    // 1. Pagination must fetch all 106 comments across page 1 & page 2 and pick up the score on comment #106
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: panelCtx });
    const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: panelCtx });
    assert.equal(analyzed.ok, true);
    assert.equal(analyzed.memo.feedbackCommentCount, 106);
    assert.equal(analyzed.memo.commentsTruncated, false);
    assert.equal(analyzed.memo.missingScores.length, 0, 'Score on comment #106 (page 2) must be analyzed');

    // 2. Hub excludes non-hiring Jira task HIRE-99 by default, and shows it when includeAllProjectIssues=true
    const filteredHub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(filteredHub.ok, true);
    assert.equal(filteredHub.kpis.totalCandidates, 2);
    assert.equal(filteredHub.nonCandidateIssueCount, 1);
    assert.ok(!filteredHub.candidates.some((c) => c.key === 'HIRE-99'));

    const allHub = await hubResolvers.getProjectHubState({ payload: { includeAllProjectIssues: true }, context: hubCtx });
    assert.equal(allHub.kpis.totalCandidates, 3);
    assert.ok(allHub.candidates.some((c) => c.key === 'HIRE-99'));

    // 3. Partial demo failure recovery: remove 2 comments from HIRE-2, re-run loadSampleHiringLoop -> recovers exact missing comments without duplicating
    env.jiraComments.set('HIRE-2', env.jiraComments.get('HIRE-2').slice(0, 1));
    const recovered = await hubResolvers.loadSampleHiringLoop({
      payload: { spaceId: '__jira_only__' },
      context: hubCtx
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.recoveredCommentsCount, 2, 'Must recover the 2 missing seed comments on HIRE-2');
    assert.equal(env.jiraComments.get('HIRE-2').length, 3);
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3b Re-Audit Verification Tests (Directly Covering Every G3b NO-GO Finding)
// ============================================================================

test('G3b-1 (Item 1): Identical concurrent requests and post-transact-failure retries produce EXACTLY 1 entry + stale-query defense', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const fp = analyzed.memo.evidenceFingerprint;

    // 1. Same caller sends IDENTICAL idempotencyKey + payload concurrently -> MUST result in EXACTLY 1 entry (#1)
    const samePayload = {
      decision: 'HOLD_MORE_EVIDENCE',
      rationale: 'Simultaneous double-click with identical request key must save only one entry.',
      expectedMemoFingerprint: fp,
      idempotencyKey: 'idem-double-click-1'
    };
    const [r1, r2] = await Promise.all([
      panelResolvers.recordHumanApproval({ payload: samePayload, context: ctx }),
      panelResolvers.recordHumanApproval({ payload: samePayload, context: ctx })
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.approval.sequence, 1);
    assert.equal(r2.approval.sequence, 1);
    assert.equal(r1.approval.entryId, r2.approval.entryId);
    assert.equal(r1.idempotentReplay || r2.idempotentReplay, true);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1, 'Identical concurrent requests must create EXACTLY 1 entry');

    // 2. Entry #2 succeeds, receipt transact() fails, recovery retry with SAME key -> MUST reuse #2 (NOT create #3!)
    env.setFailTransact(true);
    const partialPayload = {
      decision: 'FOLLOW_UP_INTERVIEW',
      rationale: 'First attempt where KVS transact fails after entry write.',
      expectedMemoFingerprint: fp,
      idempotencyKey: 'idem-transact-retry-2'
    };
    const firstTry = await panelResolvers.recordHumanApproval({ payload: partialPayload, context: ctx });
    assert.equal(firstTry.ok, true);
    assert.equal(firstTry.approval.sequence, 2);
    assert.match(firstTry.pointerCommitWarning, /durably saved/i);

    env.setFailTransact(false);
    const retryAfterRecovery = await panelResolvers.recordHumanApproval({ payload: partialPayload, context: ctx });
    assert.equal(retryAfterRecovery.ok, true);
    assert.equal(retryAfterRecovery.idempotentReplay, true);
    assert.equal(retryAfterRecovery.approval.sequence, 2);
    assert.equal(retryAfterRecovery.approval.entryId, firstTry.approval.entryId);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 2, 'Post-failure retry must reuse entry #2 with zero duplicates');

    // 3. Reusing an existing idempotencyKey with a DIFFERENT decision/rationale MUST fail
    const conflictRes = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'DO_NOT_PROCEED',
        rationale: 'Attempting to reuse idem-double-click-1 with a different decision.',
        expectedMemoFingerprint: fp,
        idempotencyKey: 'idem-double-click-1'
      },
      context: ctx
    });
    assert.equal(conflictRes.ok, false);
    assert.match(conflictRes.error, /Idempotency key conflict/i);

    // 4. Eventual-consistency defense: even if kvs.query() returns [], direct key probes still return all entries monotonically
    env.setStaleQueryDelay(true);
    const historyUnderDelay = await loadApprovalHistory('HIRE-1');
    assert.equal(historyUnderDelay.length, 2);
    assert.equal((await loadHumanApproval('HIRE-1')).sequence, 2);
  } finally {
    resetAtlassianClients();
  }
});

test('G3b-2 (Item 2): Panel, Hub, and getInterviewKitAction report IDENTICAL live approval freshness + expectedMemoFingerprint is mandatory', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const panelCtx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: panelCtx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: panelCtx });

    // 1. Omitting expectedMemoFingerprint MUST be rejected
    const missingFp = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Attempting approval without proving which memo version was reviewed.'
      },
      context: panelCtx
    });
    assert.equal(missingFp.ok, false);
    assert.equal(missingFp.missingMemoFingerprint, true);

    // 2. Approve with explicit fingerprint -> ALL 3 surfaces agree approvalIsCurrent === true
    const approved = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Reviewed full evidence with explicit flag acknowledgement.',
        acknowledgeUnresolvedFlags: true,
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint
      },
      context: panelCtx
    });
    assert.equal(approved.ok, true);

    const [panelBefore, hubBefore, actionBefore] = await Promise.all([
      panelResolvers.getPanelState({ context: panelCtx }),
      hubResolvers.getProjectHubState({ payload: {}, context: hubCtx }),
      getInterviewKitAction({ issueKey: 'HIRE-1' }, { accountId: 'acct-hiring-mgr' })
    ]);
    assert.equal(panelBefore.approvalIsCurrent, true);
    assert.equal(hubBefore.candidates.find((c) => c.key === 'HIRE-1').approvalIsCurrent, true);
    assert.equal(hubBefore.kpis.proceedApprovedCurrentCount, 1);
    assert.equal(actionBefore.approvalIsCurrent, true);

    // 3. Add 1 ordinary interview comment WITHOUT re-running analyzeFeedback -> ALL 3 surfaces MUST flip to stale!
    env.jiraComments.get('HIRE-1').push({
      id: '88801',
      author: { displayName: 'Dr. Hannah Sato', accountId: 'acct-sato' },
      created: '2026-11-29T07:00:00.000Z',
      updated: '2026-11-29T07:00:00.000Z',
      body: textToAdf('Interviewer: Dr. Hannah Sato\nFollow-up reference check raised a new medication safety protocol concern.')
    });

    const [panelAfter, hubAfter, actionAfter] = await Promise.all([
      panelResolvers.getPanelState({ context: panelCtx }),
      hubResolvers.getProjectHubState({ payload: {}, context: hubCtx }),
      getInterviewKitAction({ issueKey: 'HIRE-1' }, { accountId: 'acct-hiring-mgr' })
    ]);
    assert.equal(panelAfter.approvalIsCurrent, false);
    assert.equal(hubAfter.candidates.find((c) => c.key === 'HIRE-1').approvalIsCurrent, false, 'Hub must reflect live staleness immediately');
    assert.equal(hubAfter.kpis.proceedApprovedCurrentCount, 0);
    assert.equal(hubAfter.kpis.staleApprovalCount, 1);
    assert.equal(actionAfter.approvalIsCurrent, false, 'getInterviewKitAction must reflect live staleness immediately');
    assert.match(actionAfter.memoStatus, /^STALE_REQUIRES_REREVIEW_PRIOR_/);
  } finally {
    resetAtlassianClients();
  }
});

test('G3b-3 (Item 3): Legacy pre-v3 Jira-property-only decision is preserved across v3 migration (before/after comparison)', async () => {
  const env = createMockAtlassianEnvironment();
  // Seed pre-v3 legacy Jira properties ONLY (no KVS kit, no KVS approval) — exact production v2.0.0 state on HIRE-2
  env.issueProperties.set('HIRE-2:interview-loop-kit', {
    kitVersion: '1.0.0',
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    source: { type: 'confluence-page', ref: '55501' },
    generatedAt: '2026-11-27T01:00:00.000Z'
  });
  env.issueProperties.set('HIRE-2:interview-loop-approval', {
    decision: 'HOLD_MORE_EVIDENCE',
    reviewerName: 'Legacy Practice Manager',
    reviewerAccountId: 'acct-legacy-v2',
    rationale: 'Legacy v2 property-only rationale.',
    approvedAt: '2026-11-27T02:00:00.000Z'
  });

  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } };
  try {
    // BEFORE migration: legacy kit ref + unverified legacy approval visible, 0 verified KVS entries
    const before = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(before.ok, true);
    assert.equal(before.kit, null);
    assert.equal(before.legacyKitReference.sourceRef, '55501');
    assert.equal(before.approvalHistory.length, 0);
    assert.equal(before.legacyUnverifiedApproval.decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(before.legacyUnverifiedApproval.trustLevel, 'UNVERIFIED_LEGACY_REFERENCE');

    // Build kit, analyze, and record first v3 human approval
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const v3Approval = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'FOLLOW_UP_INTERVIEW',
        rationale: 'Fresh v3 verified decision recorded after rebuilding kit and reviewing evidence.',
        expectedMemoFingerprint: memo.memo.evidenceFingerprint,
        idempotencyKey: 'idem-migration-1'
      },
      context: ctx
    });
    assert.equal(v3Approval.ok, true);

    // AFTER migration: BOTH the preserved legacy v2 reference AND the new v3 verified KVS decision exist separately!
    const after = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(after.approvalHistory.length, 1);
    assert.equal(after.approvalHistory[0].decision, 'FOLLOW_UP_INTERVIEW');
    assert.equal(after.approvalHistory[0].trustLevel, 'VERIFIED_KVS_AUDIT');
    assert.ok(after.legacyUnverifiedApproval, 'Preserved legacy pre-v3 decision must NEVER disappear after first v3 approval');
    assert.equal(after.legacyUnverifiedApproval.decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(after.legacyUnverifiedApproval.trustLevel, 'UNVERIFIED_LEGACY_REFERENCE');
    assert.equal(after.legacyUnverifiedApproval.source, 'legacy-v2-jira-property');

    // Jira property is now schemaVersion 3 with ZERO PII and ZERO verdict
    const propAfter = env.issueProperties.get('HIRE-2:interview-loop-approval');
    assert.equal(propAfter.schemaVersion, 3);
    assert.equal(propAfter.hasHumanReview, true);
    assert.equal(propAfter.reviewerName, undefined);
    assert.equal(propAfter.reviewerAccountId, undefined);
    assert.equal(propAfter.approverAccountId, undefined);
    assert.equal(propAfter.decision, undefined);
    assert.equal(propAfter.rationale, undefined);
  } finally {
    resetAtlassianClients();
  }
});

test('G3b-4 (Item 4): Restricted Jira comments & restricted Confluence JDs never leak across callers with different permissions', async () => {
  const env = createMockAtlassianEnvironment();
  // Add a role-restricted Jira comment containing sensitive feedback + score
  env.jiraComments.get('HIRE-1').push({
    id: '77001',
    author: { displayName: 'HR Restricted Director', accountId: 'acct-hr-dir' },
    created: '2026-11-29T04:00:00.000Z',
    updated: '2026-11-29T04:00:00.000Z',
    visibility: { type: 'role', value: 'HR Managers' },
    body: textToAdf('Scheduling, Documentation & Detail Accuracy (1/4): SECRET_HR_NOTE walked through failed background check.')
  });

  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctxA = { accountId: 'acct-user-a', extension: { issue: { key: 'HIRE-1' } } };
  const ctxB = { accountId: 'acct-user-b', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtxC = { accountId: 'acct-user-c', extension: { project: { key: 'HIRE' } } };
  try {
    // 1. User A (can see restricted comment + Confluence JD) builds kit and analyzes feedback
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctxA });
    const memoA = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctxA });
    assert.equal(memoA.ok, true);
    assert.equal(memoA.memo.excludedRestrictedCommentCount, 1);
    assert.doesNotMatch(JSON.stringify(memoA.memo), /SECRET_HR_NOTE/, 'Restricted comment must NEVER enter shared memo');

    // Posting a public draft comment must NOT leak SECRET_HR_NOTE
    const postedDraft = await panelResolvers.postDraftMemoComment({ context: ctxA });
    assert.equal(postedDraft.ok, true);
    const draftComment = env.jiraComments.get('HIRE-1').find((c) => c.id === postedDraft.commentId);
    assert.doesNotMatch(JSON.stringify(draftComment), /SECRET_HR_NOTE/);

    // 2. User B (CAN view Confluence JD, CANNOT see restricted Jira comment) -> sees zero trace & count === 0
    env.setCanSeeRestrictedComments(false);
    const panelB = await panelResolvers.getPanelState({ context: ctxB });
    assert.equal(panelB.ok, true);
    assert.equal(panelB.excludedRestrictedCommentCount, 0);
    assert.doesNotMatch(JSON.stringify(panelB.memo), /SECRET_HR_NOTE/);

    // 3. User C (has Jira access, NO Confluence read access to JD page 55501) -> blocked from Panel, Action, Publish, and redacted in Hub!
    env.setConfluenceAccess(false);
    const panelC = await panelResolvers.getPanelState({ context: ctxB });
    assert.equal(panelC.ok, false);
    assert.equal(panelC.sourceAccessDenied, true);

    const actionC = await getInterviewKitAction({ issueKey: 'HIRE-1' }, { accountId: 'acct-user-c' });
    assert.equal(actionC.success, false);
    assert.equal(actionC.sourceAccessDenied, true);

    const hubC = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtxC });
    assert.equal(hubC.ok, true);
    const hire1HubC = hubC.candidates.find((c) => c.key === 'HIRE-1');
    assert.equal(hire1HubC.sourceAccessRestricted, true);
    assert.equal(hire1HubC.hasMemo, false);
    assert.equal(hire1HubC.scoredCount, 0);
  } finally {
    resetAtlassianClients();
  }
});

test('G3b-5 (Item 5): Confluence update failure aborts without creating an unrestricted root page + parentId support', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });

    // Publish under restricted parent page 55501 inside space 100
    const pub1 = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100', parentId: '55501' },
      context: ctx
    });
    assert.equal(pub1.ok, true);
    assert.equal(pub1.page.parentId, '55501');
    const pageCountAfterPub1 = env.confluencePages.size;

    // Now simulate PUT failure on updating that existing restricted page -> MUST abort, NOT create a new root page!
    env.setFailConfluenceUpdate(true);
    const pub2Fail = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100', parentId: '55501' },
      context: ctx
    });
    assert.equal(pub2Fail.ok, false);
    assert.equal(env.confluencePages.size, pageCountAfterPub1, 'Failed page update must NOT silently create a new root page');
  } finally {
    resetAtlassianClients();
  }
});

test('G3b-6 (Item 6): Split-KVS fallback linked-Task continuity restores linked tasks in Jira with zero duplicates', async () => {
  const env = createMockAtlassianEnvironment({ includeSubtaskType: false });
  const confluenceKvs = createMockKvs();
  const jiraKvs = createMockKvs();

  // Step 1: Confluence contentAction creates candidate + 4 fallback linked Tasks under confluenceKvs
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: confluenceKvs.mockKvs });
  const confCtx = { accountId: 'acct-hiring-mgr', extension: { content: { id: '55501' } } };
  let createdKey;
  try {
    const created = await confluenceActionResolvers.createCandidateFromJd({
      payload: { projectKey: 'HIRE', candidateName: 'Jordan Lee', createSubtasks: true },
      context: confCtx
    });
    assert.equal(created.ok, true);
    assert.equal(created.subtasksCreated, 4);
    assert.equal(confluenceKvs.store.size, 0);
    createdKey = created.issueKey;
  } finally {
    resetAtlassianClients();
  }

  // Step 2: Open in Jira under separate empty jiraKvs -> linked tasks MUST restore from issuelinks & re-click creates 0 duplicates!
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: jiraKvs.mockKvs });
  const jiraCtx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: createdKey } } };
  try {
    const panel = await panelResolvers.getPanelState({ context: jiraCtx });
    assert.equal(panel.ok, true);
    assert.equal(panel.subtasks.length, 4, 'All 4 fallback linked Tasks created from Confluence must restore via issuelinks');
    assert.ok(panel.subtasks.every((s) => s.mode === 'linked-task'));

    const rerun = await panelResolvers.createInterviewerSubtasks({ context: jiraCtx });
    assert.equal(rerun.ok, true);
    assert.equal(rerun.createdCount, 0, 'Re-clicking Create Tasks in Jira must create ZERO duplicate linked tasks');
    assert.equal(rerun.skippedCount, 4);
  } finally {
    resetAtlassianClients();
  }
});
