import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInterviewKitAction,
  analyzeCandidateFeedbackAction,
  getInterviewKitAction,
  panelResolvers,
  demoOpsHandler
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
function createMockAtlassianEnvironment() {
  const kvsStore = new Map();
  const issueProperties = new Map();
  const confluenceSpaces = [{ id: '100', key: 'HR', name: 'Hiring & People Ops', type: 'global' }];
  const confluencePages = new Map([
    [
      '55501',
      {
        id: '55501',
        spaceId: '100',
        title: DEMO_DATASET.confluencePage.title,
        body: { storage: { value: DEMO_DATASET.confluencePage.htmlBody } }
      }
    ]
  ]);
  const jiraProjects = [{ id: '10000', key: 'HIRE', name: 'Clinic Hiring Loop', projectTypeKey: 'business' }];
  const jiraIssues = new Map([
    [
      'HIRE-1',
      {
        id: '20001',
        key: 'HIRE-1',
        fields: {
          summary: DEMO_DATASET.candidates[0].summary,
          description: textToAdf(DEMO_DATASET.candidates[0].descriptionTemplate('55501')),
          status: { name: 'Debrief' },
          project: { key: 'HIRE', name: 'Clinic Hiring Loop' },
          labels: ['interview-loop-demo']
        }
      }
    ],
    [
      'HIRE-2',
      {
        id: '20002',
        key: 'HIRE-2',
        fields: {
          summary: DEMO_DATASET.candidates[1].summary,
          description: textToAdf(DEMO_DATASET.candidates[1].descriptionTemplate('55501')),
          status: { name: 'Debrief' },
          project: { key: 'HIRE', name: 'Clinic Hiring Loop' },
          labels: ['interview-loop-demo']
        }
      }
    ]
  ]);
  const jiraComments = new Map([
    [
      'HIRE-1',
      DEMO_DATASET.candidates[0].comments.map((txt, idx) => ({
        id: `3000${idx + 1}`,
        author: { displayName: `Fictional Interviewer ${idx + 1}`, accountId: `acct-${idx + 1}` },
        created: '2026-11-27T01:00:00.000Z',
        body: textToAdf(txt)
      }))
    ],
    [
      'HIRE-2',
      DEMO_DATASET.candidates[1].comments.map((txt, idx) => ({
        id: `4000${idx + 1}`,
        author: { displayName: `Fictional Interviewer ${idx + 1}`, accountId: `acct-${idx + 1}` },
        created: '2026-11-27T01:00:00.000Z',
        body: textToAdf(txt)
      }))
    ]
  ]);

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

  const mockApi = {
    asApp: () => ({
      requestJira: async (routeArg, opts = {}) => {
        const url = routeToString(routeArg);
        const method = (opts.method || 'GET').toUpperCase();
        const body = opts.body ? JSON.parse(opts.body) : null;

        if (method === 'GET' && url.startsWith('/rest/api/3/project/search')) {
          return makeResponse(200, { values: jiraProjects });
        }
        if (method === 'GET' && url.match(/^\/rest\/api\/3\/project\/([^/?]+)$/)) {
          return makeResponse(200, {
            key: 'HIRE',
            issueTypes: [{ id: '10001', name: 'Task', subtask: false }]
          });
        }
        if (method === 'POST' && url.startsWith('/rest/api/3/search/jql')) {
          return makeResponse(200, { issues: [...jiraIssues.values()] });
        }
        if (method === 'POST' && url === '/rest/api/3/issue') {
          const newKey = `HIRE-${jiraIssues.size + 1}`;
          const created = {
            id: String(++nextId),
            key: newKey,
            fields: {
              summary: body.fields.summary,
              description: body.fields.description,
              status: { name: 'To Do' },
              project: { key: body.fields.project.key, name: 'Clinic Hiring Loop' },
              labels: body.fields.labels || []
            }
          };
          jiraIssues.set(newKey, created);
          jiraComments.set(newKey, []);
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
            body: { storage: { value: body.body.value } }
          };
          confluencePages.set(id, page);
          return makeResponse(201, page);
        }
        const pageById = url.match(/^\/wiki\/api\/v2\/pages\/(\d+)/);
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

  return { mockApi, mockKvs, kvsStore, issueProperties, jiraComments };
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
    assert.ok(memoRes.vagueJudgementFlags.length >= 2, 'Must flag "seemed nice/good energy" and "natural fit/get along"');
    assert.equal(memoRes.missingScores.length, 1, 'Scheduling & Documentation competency has no score on HIRE-1');
    assert.ok(memoRes.postedCommentId, 'Draft memo comment should be posted when postDraftComment=true');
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

    // Submit missing competency score via structured feedback panel form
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

    // Reject too-short rationale
    const badApproval = await panelResolvers.recordHumanApproval({
      payload: { decision: 'PROCEED_TO_OFFER', rationale: 'ok' },
      context: ctx
    });
    assert.equal(badApproval.ok, false);

    // Record valid human approval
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

    // Verify get-interview-kit action reflects human-reviewed status
    const fetched = await getInterviewKitAction({ issueKey: 'HIRE-1' });
    assert.equal(fetched.success, true);
    assert.equal(fetched.memoStatus, 'HUMAN_REVIEWED_PROCEED_TO_OFFER');
  } finally {
    resetAtlassianClients();
  }
});

test('demoOpsHandler returns 403 by default unless ENABLE_DEMO_TRIGGER=true', async () => {
  const prev = process.env.ENABLE_DEMO_TRIGGER;
  delete process.env.ENABLE_DEMO_TRIGGER;
  try {
    const res = await demoOpsHandler({ body: JSON.stringify({ op: 'status' }) });
    assert.equal(res.statusCode, 403);
  } finally {
    if (prev !== undefined) process.env.ENABLE_DEMO_TRIGGER = prev;
  }
});
