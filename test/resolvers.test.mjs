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
  textToAdf
} from '../src/services/atlassianService.js';
import { DEMO_DATASET } from '../scripts/seed-demo.mjs';

/**
 * In-memory mock of Jira REST API v3, Confluence REST API v2, and Forge KVS.
 * Runs 100% offline with zero network egress.
 */
function createMockAtlassianEnvironment({ includeSubtaskType = true, emptyProject = false } = {}) {
  const kvsStore = new Map();
  const issueProperties = new Map();
  const issueLinks = [];
  const confluenceSpaces = [{ id: '100', key: 'HR', name: 'Hiring & People Ops', type: 'global' }];
  const confluencePages = new Map();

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
        body: textToAdf(txt)
      }))
    );
    jiraComments.set(
      'HIRE-2',
      DEMO_DATASET.candidates[1].comments.map((txt, idx) => ({
        id: `4000${idx + 1}`,
        author: { displayName: `Fictional Interviewer ${idx + 1}`, accountId: `acct-${idx + 1}` },
        created: '2026-11-27T01:00:00.000Z',
        body: textToAdf(txt)
      }))
    );
  }

  let nextId = 50000;

  function makeResponse(status, data) {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => data,
      text: async () => JSON.stringify(data)
    };
  }

  function routeToString(routeArg) {
    if (typeof routeArg === 'string') return routeArg;
    return String(routeArg?.value ?? routeArg);
  }

  const projectIssueTypes = includeSubtaskType
    ? [
        { id: '10001', name: 'Task', subtask: false },
        { id: '10002', name: 'Sub-task', subtask: true }
      ]
    : [{ id: '10001', name: 'Task', subtask: false }];

  const mockApi = {
    asApp: () => ({
      requestJira: async (routeArg, opts = {}) => {
        const url = routeToString(routeArg);
        const method = (opts.method || 'GET').toUpperCase();
        const body = opts.body ? JSON.parse(opts.body) : null;

        if (method === 'GET' && url.startsWith('/rest/api/3/user?accountId=')) {
          const acctId = decodeURIComponent(url.split('accountId=')[1] || '');
          return makeResponse(200, {
            accountId: acctId,
            displayName: acctId === 'acct-hiring-mgr' ? 'Dae Rim Lee' : `User ${acctId}`
          });
        }
        if (method === 'GET' && url.startsWith('/rest/api/3/project/search')) {
          return makeResponse(200, { values: jiraProjects });
        }
        if (method === 'GET' && url.match(/^\/rest\/api\/3\/project\/([^/?]+)$/)) {
          return makeResponse(200, {
            key: 'HIRE',
            issueTypes: projectIssueTypes
          });
        }
        if (method === 'POST' && url.startsWith('/rest/api/3/search/jql')) {
          const allIssues = [...jiraIssues.values()];
          const jql = body?.jql || '';
          const filtered = jql.includes('labels = "interview-loop-demo"')
            ? allIssues.filter((i) => (i.fields.labels || []).includes('interview-loop-demo'))
            : allIssues;
          return makeResponse(200, { issues: filtered });
        }
        if (method === 'POST' && url === '/rest/api/3/issueLink') {
          issueLinks.push(body);
          return makeResponse(201, { ok: true });
        }
        if (method === 'POST' && url === '/rest/api/3/issue') {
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
              subtasks: []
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
            issueProperties.set(fullKey, body);
            return makeResponse(200, { ok: true });
          }
          if (method === 'GET') {
            if (!issueProperties.has(fullKey)) return makeResponse(404, { error: 'Not found' });
            return makeResponse(200, { key: propKey, value: issueProperties.get(fullKey) });
          }
        }

        const commentMatch = url.match(/^\/rest\/api\/3\/issue\/([^/?]+)\/comment/);
        if (commentMatch) {
          const issueKey = commentMatch[1];
          if (method === 'GET') {
            return makeResponse(200, { comments: jiraComments.get(issueKey) || [] });
          }
          if (method === 'POST') {
            const list = jiraComments.get(issueKey) || [];
            const newComment = {
              id: String(++nextId),
              author: { displayName: 'Interview Loop Kit App', accountId: 'app-bot' },
              created: new Date().toISOString(),
              body: body.body
            };
            list.push(newComment);
            jiraComments.set(issueKey, list);
            return makeResponse(201, newComment);
          }
        }

        const issueMatch = url.match(/^\/rest\/api\/3\/issue\/([^/?]+)/);
        if (issueMatch && method === 'GET') {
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
          return makeResponse(200, { results: confluenceSpaces });
        }
        if (method === 'POST' && url === '/wiki/api/v2/pages') {
          const id = String(++nextId);
          const page = {
            id,
            spaceId: body.spaceId,
            title: body.title,
            version: { number: 1 },
            _links: { webui: `/spaces/HR/pages/${id}` },
            body: { storage: { value: body.body.value } }
          };
          confluencePages.set(id, page);
          return makeResponse(201, page);
        }
        const pageById = url.match(/^\/wiki\/api\/v2\/pages\/(\d+)/);
        if (pageById && method === 'PUT') {
          const existing = confluencePages.get(pageById[1]);
          if (!existing) return makeResponse(404, { error: 'Page not found' });
          const updated = {
            ...existing,
            title: body.title,
            spaceId: body.spaceId,
            version: { number: body.version.number },
            body: { storage: { value: body.body.value } }
          };
          confluencePages.set(pageById[1], updated);
          return makeResponse(200, updated);
        }
        if (pageById && method === 'GET') {
          const page = confluencePages.get(pageById[1]);
          if (!page) return makeResponse(404, { error: 'Page not found' });
          return makeResponse(200, page);
        }
        if (method === 'GET' && url.startsWith('/wiki/api/v2/pages')) {
          return makeResponse(200, { results: [...confluencePages.values()] });
        }

        return makeResponse(404, { error: `Unhandled Confluence route ${method} ${url}` });
      }
    })
  };

  const mockKvs = {
    get: async (key) => kvsStore.get(key),
    set: async (key, val) => {
      kvsStore.set(key, val);
    }
  };

  return { mockApi, mockKvs, kvsStore, issueProperties, jiraIssues, jiraComments, issueLinks, confluencePages };
}

test('Rovo/MCP build-interview-kit action reads Confluence JD and stores kit in KVS + Jira property', async () => {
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
    assert.ok(env.issueProperties.has('HIRE-1:interview-loop-kit'));
  } finally {
    resetAtlassianClients();
  }
});

test('Rovo/MCP analyze-candidate-feedback action groups evidence, flags vague phrases & missing scores, posts DRAFT comment, never auto-decides', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  try {
    await buildInterviewKitAction({ issueKey: 'HIRE-1', confluencePageId: '55501' }, { accountId: 'acct-mgr-1' });
    const memoRes = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true },
      { accountId: 'acct-mgr-1' }
    );

    assert.equal(memoRes.success, true);
    assert.equal(memoRes.status, 'DRAFT_PENDING_HUMAN_APPROVAL');
    assert.equal(memoRes.autoDecisionBlocked, true);
    assert.equal(memoRes.evidenceReadiness, 'NEEDS_MORE_EVIDENCE');
    assert.ok(memoRes.vagueJudgementFlags.length >= 2);
    assert.equal(memoRes.missingScores.length, 1);
    assert.ok(memoRes.postedCommentId);
    assert.equal(env.jiraComments.get('HIRE-1').length, 4);

    // Re-running analysis must ignore our own DRAFT comment
    const secondRun = await analyzeCandidateFeedbackAction({ issueKey: 'HIRE-1', postDraftComment: false }, {});
    assert.equal(secondRun.vagueJudgementFlags.length, memoRes.vagueJudgementFlags.length);
  } finally {
    resetAtlassianClients();
  }
});

test('Rovo/MCP analyze-candidate-feedback catches 2-point calibration split on HIRE-2', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  try {
    const memoRes = await analyzeCandidateFeedbackAction({ issueKey: 'HIRE-2', postDraftComment: false }, {});
    assert.equal(memoRes.success, true);
    assert.equal(memoRes.calibrationGaps.length, 1);
    assert.equal(memoRes.calibrationGaps[0].minScore, 2);
    assert.equal(memoRes.calibrationGaps[0].maxScore, 4);
    assert.ok(memoRes.vagueJudgementFlags.length >= 3);
  } finally {
    resetAtlassianClients();
  }
});

test('Jira Issue Panel resolvers support full human-in-the-loop workflow (state, structured feedback, approval)', async () => {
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
        reviewerName: 'Marcus Bennett',
        rationale: 'All 4 competencies meet or exceed bar (3-4/4) with verified observable examples after closing the Operations score gap.'
      },
      context: ctx
    });
    assert.equal(approved.ok, true);
    assert.equal(approved.approval.reviewerAccountId, 'acct-hiring-mgr');

    const fetched = await getInterviewKitAction({ issueKey: 'HIRE-1' });
    assert.equal(fetched.success, true);
    assert.equal(fetched.memoStatus, 'HUMAN_REVIEWED_PROCEED_TO_OFFER');
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 3: Hiring Loop Hub 1-click sample seeding is idempotent and aggregates 3 candidates accurately', async () => {
  const env = createMockAtlassianEnvironment({ emptyProject: true });
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const hubCtx = { accountId: 'acct-judge', extension: { project: { key: 'HIRE' } } };
  try {
    // 1. Empty hub initially
    const initialHub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(initialHub.ok, true);
    assert.equal(initialHub.kpis.totalCandidates, 0);

    // 2. 1-click load sample loop (creates 1 Confluence JD + 3 fictional candidates)
    const seeded1 = await hubResolvers.loadSampleHiringLoop({ payload: {}, context: hubCtx });
    assert.equal(seeded1.ok, true);
    assert.equal(seeded1.createdCount, 3);
    assert.equal(seeded1.reusedCount, 0);
    assert.equal(seeded1.confluence.created, true);

    // 3. Re-running is 100% idempotent (0 duplicates)
    const seeded2 = await hubResolvers.loadSampleHiringLoop({ payload: {}, context: hubCtx });
    assert.equal(seeded2.ok, true);
    assert.equal(seeded2.createdCount, 0);
    assert.equal(seeded2.reusedCount, 3);
    assert.equal(seeded2.confluence.created, false);

    // 4. Hub aggregates KPIs: 3 candidates, 3 kits, 1 calibration split (Jordan), 1 high bias risk (Sam)
    const hubState = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(hubState.ok, true);
    assert.equal(hubState.kpis.totalCandidates, 3);
    assert.equal(hubState.kpis.kitsReady, 3);
    assert.equal(hubState.kpis.calibrationGapCandidates, 1);
    assert.equal(hubState.kpis.biasRiskCandidates, 1);
    assert.equal(hubState.kpis.humanApprovedCount, 0);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 2B: createInterviewerSubtasks creates 4 sub-tasks idempotently and excludes them from Project Hub', async () => {
  const env = createMockAtlassianEnvironment({ includeSubtaskType: true });
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const panelCtx = { accountId: 'acct-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtx = { accountId: 'acct-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: panelCtx });

    const first = await panelResolvers.createInterviewerSubtasks({ context: panelCtx });
    assert.equal(first.ok, true);
    assert.equal(first.createdCount, 4);
    assert.equal(first.skippedCount, 0);
    assert.equal(first.subtasks.length, 4);
    assert.ok(first.subtasks.every((s) => s.mode === 'subtask'));

    // Re-click creates 0 duplicates
    const second = await panelResolvers.createInterviewerSubtasks({ context: panelCtx });
    assert.equal(second.ok, true);
    assert.equal(second.createdCount, 0);
    assert.equal(second.skippedCount, 4);

    // Project Hub must still show 2 candidates (not 6!)
    const hub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(hub.kpis.totalCandidates, 2);
    const hire1Row = hub.candidates.find((c) => c.key === 'HIRE-1');
    assert.equal(hire1Row.subtaskCount, 4);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 2B fallback: createInterviewerSubtasks falls back to linked Task when project lacks Sub-task type', async () => {
  const env = createMockAtlassianEnvironment({ includeSubtaskType: false });
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const panelCtx = { accountId: 'acct-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: panelCtx });

    const res = await panelResolvers.createInterviewerSubtasks({ context: panelCtx });
    assert.equal(res.ok, true);
    assert.equal(res.createdCount, 4);
    assert.ok(res.subtasks.every((s) => s.mode === 'linked-task'));
    assert.equal(env.issueLinks.length, 4);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 2C: publishing Interview Kit & Decision Brief to Confluence creates then updates idempotently without polluting feedback', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const panelCtx = { accountId: 'acct-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: panelCtx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: panelCtx });

    // Publish Interview Kit -> creates v1
    const kitPub1 = await panelResolvers.publishKitToConfluence({ payload: { spaceId: '100' }, context: panelCtx });
    assert.equal(kitPub1.ok, true);
    assert.equal(kitPub1.created, true);
    assert.equal(kitPub1.page.versionNumber, 1);

    // Re-publish Interview Kit -> updates same page to v2
    const kitPub2 = await panelResolvers.publishKitToConfluence({ payload: { spaceId: '100' }, context: panelCtx });
    assert.equal(kitPub2.ok, true);
    assert.equal(kitPub2.updated, true);
    assert.equal(kitPub2.page.pageId, kitPub1.page.pageId);
    assert.equal(kitPub2.page.versionNumber, 2);

    // Record Human Approval (with explicit flag acknowledgement since HIRE-1 still has 1 missing score) then publish Decision Brief
    const approvedForBrief = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        reviewerName: 'Marcus Bennett',
        rationale: 'Verified safety and empathetic parent communication across multiple concrete examples.',
        acknowledgeUnresolvedFlags: true
      },
      context: panelCtx
    });
    assert.equal(approvedForBrief.ok, true);
    const briefPub = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100' },
      context: panelCtx
    });
    assert.equal(briefPub.ok, true);
    assert.equal(briefPub.created, true);
    assert.equal(briefPub.page.approvalStatus, 'PROCEED_TO_OFFER');

    // Re-analyzing feedback must ignore the Confluence-publish link comments
    const memo2 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: panelCtx });
    assert.equal(memo2.memo.feedbackCommentCount, memo1.memo.feedbackCommentCount);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 2A: Confluence contentAction creates Jira candidate issue, builds kit, and optionally assigns sub-tasks', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const confCtx = { accountId: 'acct-hr', extension: { content: { id: '55501' } } };
  try {
    const state = await confluenceActionResolvers.getConfluenceActionState({ context: confCtx });
    assert.equal(state.ok, true);
    assert.equal(state.page.id, '55501');
    assert.equal(state.projects.length, 1);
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
    assert.equal(created.issueKey, 'HIRE-3');
    assert.equal(created.competencyCount, 4);
    assert.equal(created.subtasksCreated, 4);
    assert.ok(env.kvsStore.has('kit:HIRE-3'));
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 4: Governance gate blocks unacknowledged PROCEED_TO_OFFER on flagged candidate and preserves immutable audit history', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } };
  try {
    // HIRE-2 has 2-point calibration split + missing score
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.ok(memo1.memo.calibrationGaps.length >= 1);

    // 1. Governance gate blocks PROCEED_TO_OFFER without acknowledgement checkbox
    const blocked = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Attempting to proceed without acknowledging calibration split and missing score.'
      },
      context: ctx
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.requiresFlagAcknowledgement, true);

    // 2. HOLD_MORE_EVIDENCE succeeds without checkbox and auto-detects logged-in Jira user displayName
    const step1 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Holding pending calibration debrief on Safety protocol score (2/4 vs 4/4) and Communication interview.',
        postAuditComment: true
      },
      context: ctx
    });
    assert.equal(step1.ok, true);
    assert.equal(step1.approval.sequence, 1);
    assert.equal(step1.approval.reviewerName, 'Dae Rim Lee');
    assert.ok(step1.postedAuditCommentId);

    // 3. Explicit acknowledgement allows PROCEED_TO_OFFER and appends entry #2 without overwriting #1
    const step2 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Calibration debrief completed live with Clinical Lead; taking human accountability to proceed.',
        acknowledgeUnresolvedFlags: true,
        postAuditComment: true
      },
      context: ctx
    });
    assert.equal(step2.ok, true);
    assert.equal(step2.approval.sequence, 2);
    assert.equal(step2.approval.flagsExplicitlyAcknowledged, true);
    assert.equal(step2.approvalHistory.length, 2);
    assert.equal(step2.approvalHistory[0].decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(step2.approvalHistory[1].decision, 'PROCEED_TO_OFFER');

    // 4. Audit comments must not pollute feedback analysis
    const memo2 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(memo2.memo.feedbackCommentCount, memo1.memo.feedbackCommentCount);

    // 5. getPanelState returns currentUser and full 2-entry approvalHistory
    const panelState = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(panelState.currentUser.displayName, 'Dae Rim Lee');
    assert.equal(panelState.approvalHistory.length, 2);

    // 6. Published Confluence Decision Brief includes Immutable Human Decision Audit Trail
    const pub = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100' },
      context: ctx
    });
    assert.equal(pub.ok, true);
    const savedPage = env.confluencePages.get(pub.page.pageId);
    assert.match(savedPage.body.storage.value, /Immutable Human Decision Audit Trail/);
    assert.match(savedPage.body.storage.value, /HOLD MORE EVIDENCE/);
    assert.match(savedPage.body.storage.value, /PROCEED TO OFFER/);
  } finally {
    resetAtlassianClients();
  }
});

test('Improvement 4: Legacy single approval record is preserved as entry #1 when appending new audit entry (zero data loss)', async () => {
  const env = createMockAtlassianEnvironment();
  // Seed legacy single-object approval without approvalHistory array
  env.kvsStore.set('approval:HIRE-1', {
    issueKey: 'HIRE-1',
    decision: 'HOLD_MORE_EVIDENCE',
    rationale: 'Legacy decision recorded before v2.6.0 audit trail upgrade.',
    reviewerName: 'Marcus Bennett',
    reviewerAccountId: 'acct-legacy',
    approvedAt: '2026-11-27T02:00:00.000Z'
  });
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    const before = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(before.approvalHistory.length, 1);
    assert.equal(before.approvalHistory[0].migratedFromLegacy, true);
    assert.equal(before.approvalHistory[0].reviewerName, 'Marcus Bennett');

    // Appending a second decision preserves the legacy record intact
    const next = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'FOLLOW_UP_INTERVIEW',
        rationale: 'Scheduling targeted 20-minute scheduling accuracy follow-up interview.'
      },
      context: ctx
    });
    assert.equal(next.ok, true);
    assert.equal(next.approvalHistory.length, 2);
    assert.equal(next.approvalHistory[0].reviewerName, 'Marcus Bennett');
    assert.equal(next.approvalHistory[1].sequence, 2);
    assert.equal(next.approvalHistory[1].decision, 'FOLLOW_UP_INTERVIEW');
  } finally {
    resetAtlassianClients();
  }
});
