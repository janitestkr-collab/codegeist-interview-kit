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

import { createMockAtlassianEnvironment, createMockKvs } from './support/mockAtlassian.mjs';

// v3.5.0 stores each decision once in an append-only log (`decision:<issueKey>:log-NNNNNN`) instead of
// `decision:<issueKey>:<fingerprint>` + a `latest-decision:` copy (docs/DECISION_MODEL.md §7).
// These helpers keep the storage assertions below layout-independent.
function decisionRecordsByFingerprint(env, issueKey, fp) {
  return [...env.kvsStore.entries()].filter(
    ([k, v]) => k.startsWith(`decision:${issueKey}:`) && v?.approvedMemoFingerprint === fp
  );
}
function findDecisionRecord(env, issueKey, fp) {
  return decisionRecordsByFingerprint(env, issueKey, fp)[0]?.[1];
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
    assert.equal(env.issueProperties.has('HIRE-1:interview-loop-kit'), false, 'v3.2+ must NOT write kit data into Jira issue properties');
  } finally {
    resetAtlassianClients();
  }
});

test('Rovo/MCP analyze-candidate-feedback groups evidence, flags vague phrases & missing scores, gates DRAFT comment until ready, never auto-decides', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-mgr-1' };
  try {
    await buildInterviewKitAction({ issueKey: 'HIRE-1', confluencePageId: '55501' }, ctx);
    const blockedRes = await analyzeCandidateFeedbackAction({ issueKey: 'HIRE-1', postDraftComment: true }, ctx);

    assert.equal(blockedRes.success, true);
    assert.equal(blockedRes.status, 'DRAFT_PENDING_HUMAN_APPROVAL');
    assert.equal(blockedRes.autoDecisionBlocked, true);
    assert.equal(blockedRes.evidenceReadiness, 'NEEDS_MORE_EVIDENCE');
    assert.ok(blockedRes.vagueJudgementFlags.length >= 2);
    assert.equal(blockedRes.missingScores.length, 1);
    assert.equal(blockedRes.postedCommentId, null, 'Draft comment must be gated while mandatory blockers remain');
    assert.equal(blockedRes.draftCommentBlocked, true);
    assert.equal(env.jiraComments.get('HIRE-1').length, 3);

    // Complete the 4th competency score so mandatory blockers clear
    env.jiraComments.get('HIRE-1').push({
      id: '30004',
      author: { displayName: 'Elena Ortiz', accountId: 'acct-ortiz' },
      created: '2026-11-29T04:00:00.000Z',
      updated: '2026-11-29T04:00:00.000Z',
      body: textToAdf(
        'Interviewer: Elena Ortiz\nScheduling, Documentation & Detail Accuracy (3/4): Audited 40 patient intake charts weekly and verified insurance eligibility before check-in with zero billing rejects.'
      )
    });
    // First analyze-and-post without reviewedMemoFingerprint refreshes memo but MUST NOT post
    const readyReview = await analyzeCandidateFeedbackAction({ issueKey: 'HIRE-1', postDraftComment: true }, ctx);
    assert.equal(readyReview.success, true);
    assert.equal(readyReview.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    assert.equal(readyReview.postedCommentId, null, 'Unreviewed analyze-and-post must not post without reviewedMemoFingerprint');
    assert.equal(readyReview.draftCommentBlocked, true);
    assert.ok(readyReview.commentPostBlockedReason);
    assert.equal(env.jiraComments.get('HIRE-1').length, 4);

    // Missing or wrong reviewedMemoFingerprint MUST still refuse to post
    const missingFpPost = await analyzeCandidateFeedbackAction({ issueKey: 'HIRE-1', postDraftComment: true }, ctx);
    assert.equal(missingFpPost.postedCommentId, null);
    assert.equal(missingFpPost.draftCommentBlocked, true);
    assert.ok(missingFpPost.commentPostBlockedReason);

    const wrongFpPost = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true, reviewedMemoFingerprint: '0'.repeat(64) },
      ctx
    );
    assert.equal(wrongFpPost.postedCommentId, null);
    assert.equal(wrongFpPost.draftCommentBlocked, true);
    assert.ok(wrongFpPost.commentPostBlockedReason);
    assert.equal(env.jiraComments.get('HIRE-1').length, 4);

    // Confirmed call with matching prior-reviewed ready fingerprint posts cleanly
    const memoRes = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true, reviewedMemoFingerprint: readyReview.evidenceFingerprint },
      ctx
    );
    assert.equal(memoRes.success, true);
    assert.equal(memoRes.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    assert.ok(memoRes.postedCommentId);
    assert.equal(memoRes.draftCommentBlocked, false);
    assert.equal(memoRes.commentPostBlockedReason, null);
    assert.equal(env.jiraComments.get('HIRE-1').length, 5);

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

    // Attempting a DIFFERENT decision on the exact same evidence version is blocked (1 immutable decision per evidence version)
    const blockedOverwrite = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Trying to overwrite HOLD on the exact same unchanged evidence version.',
        acknowledgeUnresolvedFlags: true,
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint,
        idempotencyKey: 'idem-step-2-same-fp'
      },
      context: ctx
    });
    assert.equal(blockedOverwrite.ok, false);
    assert.equal(blockedOverwrite.alreadyDecidedForEvidence, true);

    // Add live calibration debrief note -> creates new evidence version fp2 -> PROCEED_TO_OFFER succeeds without overwriting #1!
    env.jiraComments.get('HIRE-2').push({
      id: '49999',
      author: { displayName: 'Dr. Hannah Sato', accountId: 'acct-sato' },
      created: '2026-11-29T05:30:00.000Z',
      updated: '2026-11-29T05:30:00.000Z',
      body: textToAdf('Interviewer: Dr. Hannah Sato\nDebrief note: Clinical Lead confirmed sanitization escalation procedure was clarified during follow-up call.')
    });
    const memoDebrief = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });

    const step2 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Calibration debrief completed live with Clinical Lead; taking human accountability to proceed.',
        acknowledgeUnresolvedFlags: true,
        postAuditComment: true,
        expectedMemoFingerprint: memoDebrief.memo.evidenceFingerprint,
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
    assert.equal(memo2.memo.feedbackCommentCount, memoDebrief.memo.feedbackCommentCount);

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
    assert.match(savedPage.body.storage.value, /Latest Recorded Human Decision/);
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

test('G3-3: Single-atomic-write decisions block conflicting concurrent writes on same evidence, support idempotent replay, and decouple Jira audit comment errors', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memoInit = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const fp1 = memoInit.memo.evidenceFingerprint;

    // 1. Two DIFFERENT decisions racing concurrently on the exact same evidence version fp1 -> EXACTLY ONE wins, other is rejected cleanly
    const [resA, resB] = await Promise.all([
      panelResolvers.recordHumanApproval({
        payload: {
          decision: 'HOLD_MORE_EVIDENCE',
          rationale: 'Concurrent reviewer A recording initial hold decision.',
          expectedMemoFingerprint: fp1,
          idempotencyKey: 'idem-concurrent-A'
        },
        context: ctx
      }),
      panelResolvers.recordHumanApproval({
        payload: {
          decision: 'FOLLOW_UP_INTERVIEW',
          rationale: 'Concurrent reviewer B recording follow-up interview decision.',
          expectedMemoFingerprint: fp1,
          idempotencyKey: 'idem-concurrent-B'
        },
        context: ctx
      })
    ]);
    assert.equal(resA.ok !== resB.ok, true, 'Exactly one conflicting concurrent decision may win for a single evidence version');
    const winner = resA.ok ? resA : resB;
    const loser = resA.ok ? resB : resA;
    assert.equal(loser.alreadyDecidedForEvidence, true);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1);

    // 2. Retrying the winning request returns idempotentReplay: true with zero duplicates
    const replay = await panelResolvers.recordHumanApproval({
      payload: {
        decision: winner.approval.decision,
        rationale: winner.approval.rationale,
        expectedMemoFingerprint: fp1,
        idempotencyKey: winner.approval.idempotencyKey
      },
      context: ctx
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.approval.entryId, winner.approval.entryId);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1);

    // 3. New debrief comment -> new evidence version fp2 -> optional Jira audit comment failure MUST NOT roll back durable KVS decision
    env.jiraComments.get('HIRE-1').push({
      id: '98001',
      author: { displayName: 'Elena Ortiz', accountId: 'acct-elena' },
      created: '2026-11-29T06:00:00.000Z',
      updated: '2026-11-29T06:00:00.000Z',
      body: textToAdf('Interviewer: Elena Ortiz\nCommittee review confirmed candidate declined follow-up schedule.')
    });
    const memo2 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    env.setFailNextCommentPost(true);
    const commentFailRes = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'DO_NOT_PROCEED',
        rationale: 'Testing decoupled Jira comment outage resilience after committee review.',
        postAuditComment: true,
        expectedMemoFingerprint: memo2.memo.evidenceFingerprint,
        idempotencyKey: 'idem-comment-outage'
      },
      context: ctx
    });
    assert.equal(commentFailRes.ok, true);
    assert.equal(commentFailRes.postedAuditCommentId, null);
    assert.match(commentFailRes.auditCommentError, /durably saved/i);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 2);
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
    assert.equal(next1.approvalHistory[1].trustLevel, 'VERIFIED_ATOMIC_KVS');

    // 3. Verify v3.2+ writes ZERO Jira issue properties (zero PII, zero verdicts in Jira entity properties!)
    assert.equal(
      env.issueProperties.has('HIRE-1:interview-loop-approval'),
      false,
      'v3.2+ must not write approval data to Jira issue properties'
    );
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

test('G3b-1 (Item 1): Identical concurrent requests produce EXACTLY 1 atomic record + stale-query direct-read consistency', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const fp = analyzed.memo.evidenceFingerprint;

    // 1. Same caller sends IDENTICAL payload concurrently -> MUST result in EXACTLY 1 entry
    const samePayload = {
      decision: 'HOLD_MORE_EVIDENCE',
      rationale: 'Simultaneous double-click with identical request must save only one entry.',
      expectedMemoFingerprint: fp,
      idempotencyKey: 'idem-double-click-1'
    };
    const [r1, r2] = await Promise.all([
      panelResolvers.recordHumanApproval({ payload: samePayload, context: ctx }),
      panelResolvers.recordHumanApproval({ payload: samePayload, context: ctx })
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.approval.entryId, r2.approval.entryId);
    assert.equal(r1.idempotentReplay || r2.idempotentReplay, true);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1, 'Identical concurrent requests must create EXACTLY 1 entry');

    // 2. Different decision on the SAME evidence version MUST be rejected (alreadyDecidedForEvidence)
    const conflictRes = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'DO_NOT_PROCEED',
        rationale: 'Attempting to record a conflicting decision on already-decided evidence version.',
        expectedMemoFingerprint: fp,
        idempotencyKey: 'idem-double-click-1'
      },
      context: ctx
    });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.alreadyDecidedForEvidence, true);

    // 3. Eventual-consistency defense: even if kvs.query() returns [], direct key read (`decision:<issueKey>:<fp>`) STILL finds current decision!
    env.setStaleQueryDelay(true);
    const panelUnderQueryDelay = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(panelUnderQueryDelay.ok, true);
    assert.equal(panelUnderQueryDelay.approvalIsCurrent, true);
    assert.equal(panelUnderQueryDelay.approval.entryId, r1.approval.entryId);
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

    // AFTER migration: BOTH the untouched read-only legacy v2 reference AND the new v3.2 atomic KVS decision exist separately!
    const after = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(after.approvalHistory.length, 1);
    assert.equal(after.approvalHistory[0].decision, 'FOLLOW_UP_INTERVIEW');
    assert.equal(after.approvalHistory[0].trustLevel, 'VERIFIED_ATOMIC_KVS');
    assert.ok(after.legacyUnverifiedApproval, 'Read-only legacy pre-v3 decision must NEVER disappear after first v3 approval');
    assert.equal(after.legacyUnverifiedApproval.decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(after.legacyUnverifiedApproval.trustLevel, 'UNVERIFIED_LEGACY_REFERENCE');
    assert.equal(after.legacyUnverifiedApproval.source, 'legacy-v2-jira-property-readonly');

    // Legacy Jira property itself was NEVER modified or overwritten!
    const propAfter = env.issueProperties.get('HIRE-2:interview-loop-approval');
    assert.equal(propAfter.decision, 'HOLD_MORE_EVIDENCE', 'v3.2+ reads legacy Jira property strictly read-only without overwriting');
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
    const blockedMemoA = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctxA });
    assert.equal(blockedMemoA.ok, true);
    assert.equal(blockedMemoA.memo.excludedRestrictedCommentCount, 1);
    assert.doesNotMatch(JSON.stringify(blockedMemoA.memo), /SECRET_HR_NOTE/, 'Restricted comment must NEVER enter shared memo');

    // Blocked candidate (missing public 4th score) must NOT post a draft comment
    const blockedPost = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: blockedMemoA.memo.evidenceFingerprint },
      context: ctxA
    });
    assert.equal(blockedPost.ok, false);
    assert.equal(blockedPost.evidenceBlocked, true);

    // Add public 4th score so candidate is Ready while restricted HR comment remains excluded -> draft post succeeds & never leaks SECRET_HR_NOTE
    env.jiraComments.get('HIRE-1').push({
      id: '77002',
      author: { displayName: 'Elena Ortiz', accountId: 'acct-ortiz' },
      created: '2026-11-29T04:05:00.000Z',
      updated: '2026-11-29T04:05:00.000Z',
      body: textToAdf('Interviewer: Elena Ortiz\nScheduling, Documentation & Detail Accuracy (3/4): Verified 40 patient intake charts weekly with zero billing rejects.')
    });
    const memoA = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctxA });
    assert.equal(memoA.ok, true);
    assert.equal(memoA.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    assert.equal(memoA.memo.excludedRestrictedCommentCount, 1);
    assert.doesNotMatch(JSON.stringify(memoA.memo), /SECRET_HR_NOTE/, 'Restricted comment must NEVER enter shared memo');

    // Posting a public draft comment must require reviewed fingerprint and must NOT leak SECRET_HR_NOTE
    const postedDraft = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: memoA.memo.evidenceFingerprint },
      context: ctxA
    });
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

// ============================================================================
// G3c Fault-Injection, Property-Based Invariant & Security Verification Tests
// ============================================================================

test('G3c-1 (Codex Case 1): 450ms delayed first KVS write + concurrent identical approval produces EXACTLY 1 record', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const fp = analyzed.memo.evidenceFingerprint;

    // Inject Codex's exact 450ms delay on the first decision: KVS write!
    env.setNextSetFault({ mode: 'delay', ms: 450, keyPrefix: 'decision:HIRE-1:' });

    const payload = {
      decision: 'HOLD_MORE_EVIDENCE',
      rationale: 'Slow first KVS write (450ms) raced by identical retry must still store only 1 record.',
      expectedMemoFingerprint: fp,
      idempotencyKey: 'idem-slow-450ms'
    };

    const [r1, r2] = await Promise.all([
      panelResolvers.recordHumanApproval({ payload, context: ctx }),
      panelResolvers.recordHumanApproval({ payload, context: ctx })
    ]);

    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.approval.entryId, r2.approval.entryId, 'Both callers must observe the exact same single entryId');
    assert.equal(r1.idempotentReplay !== r2.idempotentReplay, true, 'Exactly one write succeeds fresh and one replays idempotently');

    const decisionKeys = [...env.kvsStore.keys()].filter((k) => k.startsWith('decision:HIRE-1:'));
    assert.equal(decisionKeys.length, 1, 'KVS must contain EXACTLY 1 decision record');
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1);
  } finally {
    resetAtlassianClients();
  }
});

test('G3c-2 (Codex Case 2): HTTP 503 on legacy v2 Jira property GET during first v3 approval NEVER overwrites or loses the legacy decision', async () => {
  const env = createMockAtlassianEnvironment();
  const originalLegacyProp = {
    decision: 'HOLD_MORE_EVIDENCE',
    reviewerName: 'Legacy Manager',
    reviewerAccountId: 'acct-legacy',
    rationale: 'Original v2 legacy decision recorded before v3.',
    approvedAt: '2026-11-27T02:00:00.000Z'
  };
  env.issueProperties.set('HIRE-2:interview-loop-approval', structuredClone(originalLegacyProp));
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });

    // Inject Codex's exact one-shot 503 on GET /properties/interview-loop-approval during first v3 approval!
    env.setFailNextPropertyGet503(true);
    const res = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'FOLLOW_UP_INTERVIEW',
        rationale: 'Recording fresh v3 decision while legacy property GET transiently returns 503.',
        expectedMemoFingerprint: analyzed.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(res.ok, true);
    assert.match(res.legacyPropertyReadError, /503/, '503 read failure must be surfaced explicitly, never conflated with not-found');

    // Original legacy Jira property MUST remain byte-for-byte untouched!
    assert.deepEqual(env.issueProperties.get('HIRE-2:interview-loop-approval'), originalLegacyProp);

    // Once 503 clears, getPanelState shows BOTH the untouched legacy reference AND the new v3 atomic decision!
    const stateAfter = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(stateAfter.ok, true);
    assert.equal(stateAfter.legacyPropertyReadError, null);
    assert.equal(stateAfter.legacyUnverifiedApproval.decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(stateAfter.legacyUnverifiedApproval.trustLevel, 'UNVERIFIED_LEGACY_REFERENCE');
    assert.equal(stateAfter.approval.decision, 'FOLLOW_UP_INTERVIEW');
    assert.equal(stateAfter.approval.trustLevel, 'VERIFIED_ATOMIC_KVS');
  } finally {
    resetAtlassianClients();
  }
});

test('G3c-3 (Codex Case 3): Confluence publishing aborts on root->parent mismatch, parent->parent mismatch, and existing page 404 (fail-closed)', async () => {
  const env = createMockAtlassianEnvironment();
  // Add a second parent page inside space 100
  env.confluencePages.set('55502', {
    id: '55502',
    spaceId: '100',
    parentId: null,
    title: 'Restricted Hiring Folder B',
    version: { number: 1 },
    _links: { webui: '/spaces/HR/pages/55502/folder-b' },
    body: { storage: { value: '<p>Folder B</p>' } }
  });

  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });

    // 1. Publish Decision Brief to space 100 ROOT (parentId: null)
    const rootPub = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100' },
      context: ctx
    });
    assert.equal(rootPub.ok, true);
    assert.equal(rootPub.page.parentId, null);
    const rootPageId = rootPub.page.pageId;
    const rootVersionBefore = env.confluencePages.get(rootPageId).version.number;

    // 2. Re-publish selecting restricted parentId '55501' in SAME space -> MUST ABORT (parentMismatch), NEVER silently update root!
    const rootToParent = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100', parentId: '55501' },
      context: ctx
    });
    assert.equal(rootToParent.ok, false);
    assert.equal(rootToParent.parentMismatch, true);
    assert.equal(env.confluencePages.get(rootPageId).version.number, rootVersionBefore, 'Root page must not be mutated on parentMismatch');

    // 3. Publish Interview Kit under parentId '55501', then try changing parent to '55502' -> MUST ABORT!
    const kitParentA = await panelResolvers.publishKitToConfluence({
      payload: { spaceId: '100', parentId: '55501' },
      context: ctx
    });
    assert.equal(kitParentA.ok, true);
    assert.equal(kitParentA.page.parentId, '55501');

    const kitParentB = await panelResolvers.publishKitToConfluence({
      payload: { spaceId: '100', parentId: '55502' },
      context: ctx
    });
    assert.equal(kitParentB.ok, false);
    assert.equal(kitParentB.parentMismatch, true);

    // 4. Delete/hide existing Kit page (simulating Confluence v2 404 masking restricted OR deleted page) -> MUST ABORT (existingPageUnverifiable), NOT create new page!
    env.confluencePages.delete(kitParentA.page.pageId);
    const countBefore404 = env.confluencePages.size;
    const after404 = await panelResolvers.publishKitToConfluence({
      payload: { spaceId: '100', parentId: '55501' },
      context: ctx
    });
    assert.equal(after404.ok, false);
    assert.equal(after404.existingPageUnverifiable, true);
    assert.equal(env.confluencePages.size, countBefore404, '404 on existing Confluence page must NEVER auto-create a duplicate page');
  } finally {
    resetAtlassianClients();
  }
});

test('G3c-4 (Property-Based Fault Matrix): Universal invariants hold across 503-before, 503-after, delays, 5x concurrency, stale queries & legacy states', async () => {
  const faultModes = ['none', '503_before', '503_after', 'delay_40ms'];
  const legacyStates = ['none', 'legacy_jira_prop', 'legacy_jira_prop_503', 'legacy_kvs_single'];
  const queryModes = [false, true];

  for (const faultMode of faultModes) {
    for (const legacyState of legacyStates) {
      for (const staleQuery of queryModes) {
        const env = createMockAtlassianEnvironment();
        const legacyPropSnapshot = {
          decision: 'HOLD_MORE_EVIDENCE',
          reviewerName: 'Legacy V2 User',
          rationale: 'Legacy v2 note',
          approvedAt: '2026-11-26T00:00:00.000Z'
        };
        const legacyKvsSnapshot = {
          issueKey: 'HIRE-1',
          decision: 'HOLD_MORE_EVIDENCE',
          rationale: 'Legacy single KVS approval',
          reviewerName: 'Legacy KVS Manager',
          approvedAt: '2026-11-26T01:00:00.000Z'
        };

        if (legacyState === 'legacy_jira_prop' || legacyState === 'legacy_jira_prop_503') {
          env.issueProperties.set('HIRE-1:interview-loop-approval', structuredClone(legacyPropSnapshot));
        }
        if (legacyState === 'legacy_kvs_single') {
          env.kvsStore.set('approval:HIRE-1', structuredClone(legacyKvsSnapshot));
        }
        env.setStaleQueryDelay(staleQuery);

        setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
        const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
        try {
          await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
          const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
          const fp = analyzed.memo.evidenceFingerprint;

          if (faultMode === '503_before') {
            env.setNextSetFault({ mode: '503_before', keyPrefix: 'decision:HIRE-1:' });
          } else if (faultMode === '503_after') {
            env.setNextSetFault({ mode: '503_after', keyPrefix: 'decision:HIRE-1:' });
          } else if (faultMode === 'delay_40ms') {
            env.setNextSetFault({ mode: 'delay', ms: 40, keyPrefix: 'decision:HIRE-1:' });
          }
          if (legacyState === 'legacy_jira_prop_503') {
            env.setFailNextPropertyGet503(true);
          }

          const reqPayload = {
            decision: 'FOLLOW_UP_INTERVIEW',
            rationale: `Matrix case ${faultMode}/${legacyState}/${staleQuery}`,
            expectedMemoFingerprint: fp,
            idempotencyKey: `idem-${faultMode}-${legacyState}`
          };

          // Fire 5 parallel identical requests + 1 explicit sequential recovery retry
          const batchResults = await Promise.all([
            panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx }),
            panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx }),
            panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx }),
            panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx }),
            panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx })
          ]);
          const finalRetry = await panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx });

          // INVARIANT 1: Final retry ALWAYS succeeds & EXACTLY 1 decision key exists for (HIRE-1, fp)
          assert.equal(finalRetry.ok, true, `Final retry must succeed for ${faultMode}/${legacyState}/${staleQuery}`);
          const decKeys = decisionRecordsByFingerprint(env, 'HIRE-1', fp);
          assert.equal(decKeys.length, 1, `Must have EXACTLY 1 atomic record for ${faultMode}/${legacyState}/${staleQuery}`);
          const allSucceededIds = new Set(
            [...batchResults, finalRetry].filter((r) => r.ok).map((r) => r.approval.entryId)
          );
          assert.equal(allSucceededIds.size, 1, `All succeeded calls must share 1 identical entryId (${faultMode}/${legacyState}/${staleQuery})`);

          // INVARIANT 2: Legacy data is NEVER overwritten or deleted!
          if (legacyState === 'legacy_jira_prop' || legacyState === 'legacy_jira_prop_503') {
            assert.deepEqual(env.issueProperties.get('HIRE-1:interview-loop-approval'), legacyPropSnapshot);
          }
          if (legacyState === 'legacy_kvs_single') {
            assert.deepEqual(env.kvsStore.get('approval:HIRE-1'), legacyKvsSnapshot);
          }

          // INVARIANT 3: Direct panel read ALWAYS sees current approval even under staleQuery delay!
          const panelNow = await panelResolvers.getPanelState({ context: ctx });
          assert.equal(panelNow.ok, true);
          assert.equal(panelNow.approvalIsCurrent, true);
          assert.equal(panelNow.approval.decision, 'FOLLOW_UP_INTERVIEW');
        } finally {
          resetAtlassianClients();
        }
      }
    }
  }
});

test('G3c-5: Live-only memo leaves zero quotes/names in KVS, handles public->restricted & deleted comments, guards JD tasks, and supports Admin account anonymization', async () => {
  const env = createMockAtlassianEnvironment({ includeSubtaskType: false });
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctxA = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    // 1. Add a initially PUBLIC comment with a distinctive quote, build kit & analyze
    const mutableComment = {
      id: '91001',
      author: { displayName: 'Panelist Morgan', accountId: 'acct-morgan' },
      created: '2026-11-29T04:00:00.000Z',
      updated: '2026-11-29T04:00:00.000Z',
      body: textToAdf('Scheduling, Documentation & Detail Accuracy (4/4): UNIQUE_PUBLIC_THEN_RESTRICTED_EVIDENCE verified 80 patient intake charts cleanly.')
    };
    env.jiraComments.get('HIRE-1').push(mutableComment);

    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctxA });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctxA });
    assert.equal(memo1.ok, true);
    assert.match(JSON.stringify(memo1.memo), /UNIQUE_PUBLIC_THEN_RESTRICTED_EVIDENCE/);

    // Verify KVS contains ZERO memo quotes, ZERO interviewer names, and ZERO totalCommentCount!
    assert.equal(env.kvsStore.has('memo:HIRE-1'), false, 'Full memo with quotes/names must NOT be cached in KVS');
    const memoMeta = env.kvsStore.get('memo-meta:HIRE-1');
    assert.ok(memoMeta?.evidenceFingerprint);
    assert.doesNotMatch(JSON.stringify(memoMeta), /UNIQUE_PUBLIC_THEN_RESTRICTED_EVIDENCE|Panelist Morgan|totalCommentCount/);

    // 2. Flip comment from PUBLIC -> RESTRICTED -> next read/brief/postDraftComment MUST immediately omit it!
    mutableComment.visibility = { type: 'role', value: 'HR Only' };
    env.setCanSeeRestrictedComments(false);

    const panelAfterRestrict = await panelResolvers.getPanelState({ context: ctxA });
    assert.equal(panelAfterRestrict.ok, true);
    assert.equal(panelAfterRestrict.memoIsStale, true);
    assert.doesNotMatch(JSON.stringify(panelAfterRestrict.memo), /UNIQUE_PUBLIC_THEN_RESTRICTED_EVIDENCE/);

    const briefAfterRestrict = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100' },
      context: ctxA
    });
    assert.equal(briefAfterRestrict.ok, true);
    assert.doesNotMatch(
      env.confluencePages.get(briefAfterRestrict.page.pageId).body.storage.value,
      /UNIQUE_PUBLIC_THEN_RESTRICTED_EVIDENCE/
    );

    // Stale/blocked draft post immediately after restriction MUST be refused
    const staleDraftPost = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: memo1.memo.evidenceFingerprint },
      context: ctxA
    });
    assert.equal(staleDraftPost.ok, false);
    assert.equal(staleDraftPost.staleMemo, true);

    // Replace the restricted score with a public score, re-analyze, and verify posted draft still omits restricted quote
    env.jiraComments.get('HIRE-1').push({
      id: '91002',
      author: { displayName: 'Elena Ortiz', accountId: 'acct-ortiz' },
      created: '2026-11-29T04:10:00.000Z',
      updated: '2026-11-29T04:10:00.000Z',
      body: textToAdf('Interviewer: Elena Ortiz\nScheduling, Documentation & Detail Accuracy (3/4): Verified 45 patient appointment schedules weekly without double-bookings.')
    });
    const readyAfterRestrict = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctxA });
    assert.equal(readyAfterRestrict.ok, true);
    assert.equal(readyAfterRestrict.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');

    const draftPostAfterRestrict = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: readyAfterRestrict.memo.evidenceFingerprint },
      context: ctxA
    });
    assert.equal(draftPostAfterRestrict.ok, true);
    const postedDraft = env.jiraComments.get('HIRE-1').find((c) => c.id === draftPostAfterRestrict.commentId);
    assert.doesNotMatch(JSON.stringify(postedDraft), /UNIQUE_PUBLIC_THEN_RESTRICTED_EVIDENCE/);

    // 3. Legacy memo without kit MUST NOT be posted by postDraftMemoComment
    env.kvsStore.delete('kit:HIRE-2');
    env.kvsStore.set('memo:HIRE-2', { markdownDraft: 'OLD_CACHED_MEMO_MUST_NOT_POST' });
    const noKitPost = await panelResolvers.postDraftMemoComment({
      context: { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } }
    });
    assert.equal(noKitPost.ok, false);

    // 4. JD-derived task creation enforces Confluence JD read access & Hub counts fallback linked Tasks via issuelinks
    env.setConfluenceAccess(false);
    const deniedTasks = await panelResolvers.createInterviewerSubtasks({ context: ctxA });
    assert.equal(deniedTasks.ok, false);
    assert.equal(deniedTasks.sourceAccessDenied, true);

    env.setConfluenceAccess(true);
    const createdTasks = await panelResolvers.createInterviewerSubtasks({ context: ctxA });
    assert.equal(createdTasks.ok, true);
    assert.equal(createdTasks.createdCount, 4);
    // Clear KVS subtasks to prove Hub restores linked-Task count directly via searchJiraIssues issuelinks!
    env.kvsStore.delete('subtasks:HIRE-1');
    const hubState = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(hubState.candidates.find((c) => c.key === 'HIRE-1').subtaskCount, 4);

    // 5. Project-Admin privacy anonymization: non-admin rejected, admin replaces approverAccountId with ERASED_USER
    const freshMemo = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctxA });
    const dec = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Recording decision before testing admin account anonymization.',
        expectedMemoFingerprint: freshMemo.memo.evidenceFingerprint
      },
      context: ctxA
    });
    assert.equal(dec.ok, true);

    // Approver (not Project Admin) is rejected
    const nonAdminAnon = await panelResolvers.anonymizeApproverAccount({
      payload: { targetAccountId: 'acct-hiring-mgr' },
      context: ctxA
    });
    assert.equal(nonAdminAnon.ok, false);
    assert.equal(nonAdminAnon.forbidden, true);

    // Project Admin succeeds
    env.setPermissionProfile('admin');
    const adminAnon = await panelResolvers.anonymizeApproverAccount({
      payload: { targetAccountId: 'acct-hiring-mgr' },
      context: ctxA
    });
    assert.equal(adminAnon.ok, true);
    assert.equal(adminAnon.anonymizedRecordCount, 1);

    const savedDecision = findDecisionRecord(env, 'HIRE-1', freshMemo.memo.evidenceFingerprint);
    assert.equal(savedDecision.approverAccountId, 'ERASED_USER');
    assert.equal(savedDecision.decision, 'HOLD_MORE_EVIDENCE', 'Decision verdict preserved after account anonymization');
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3d Remediation Verification Tests (4 Audit Findings + Medium Items)
// ============================================================================

test('G3d-1 (Item 1): Confluence custom competencies NEVER copy user-authored custom names, owners, descriptions, or lookFor into Jira sub-tasks or fallback linked Tasks', async () => {
  const customJdHtml = `
    <h2>Clinic Operations &amp; Family Care Coordinator</h2>
    <p>Front desk check-in, EHR scheduling accuracy, and clinic sanitization workflows.</p>
    <h2>Custom Competencies</h2>
    <table>
      <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
      <tbody>
        <tr><td>SECRET_CUSTOM_COMP_ALPHA</td><td>SECRET_OWNER_BETA</td><td>SECRET_LOOKFOR_GAMMA must handle confidential pediatric allergy escalations</td></tr>
        <tr><td>SECRET_CUSTOM_COMP_DELTA</td><td>SECRET_OWNER_EPSILON</td><td>SECRET_LOOKFOR_ZETA tracks restricted vendor billing audits</td></tr>
      </tbody>
    </table>
  `;

  for (const includeSubtaskType of [true, false]) {
    const env = createMockAtlassianEnvironment({ includeSubtaskType });
    env.confluencePages.get('55501').body.storage.value = customJdHtml;
    setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
    const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
    try {
      const built = await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
      assert.equal(built.ok, true);
      assert.equal(built.kit.customCompetencyCount, 2);

      const created = await panelResolvers.createInterviewerSubtasks({ context: ctx });
      assert.equal(created.ok, true);
      assert.equal(created.createdCount, 4);

      const secretPattern =
        /SECRET_CUSTOM_COMP_ALPHA|SECRET_OWNER_BETA|SECRET_LOOKFOR_GAMMA|SECRET_CUSTOM_COMP_DELTA|SECRET_OWNER_EPSILON|SECRET_LOOKFOR_ZETA|Priya Nair/;

      for (const task of created.subtasks) {
        const createdIssue = env.jiraIssues.get(task.issueKey);
        assert.ok(createdIssue, `Expected created Jira issue ${task.issueKey}`);
        const serialized = JSON.stringify({
          summary: createdIssue.fields.summary,
          description: createdIssue.fields.description
        });
        assert.doesNotMatch(
          serialized,
          secretPattern,
          `Created ${task.mode} ${task.issueKey} MUST NOT contain any custom Confluence JD text or candidate name`
        );
        assert.match(serialized, /Confluence Page ID 55501/);
      }

      const customTaskSummaries = created.subtasks.map((t) => env.jiraIssues.get(t.issueKey).fields.summary);
      assert.ok(customTaskSummaries.some((s) => /Custom Competency #1/.test(s)));
      assert.ok(customTaskSummaries.some((s) => /Custom Competency #2/.test(s)));
    } finally {
      resetAtlassianClients();
    }
  }
});

test('G3d-2 (Item 2): PII minimization in KVS/titles + strongly-consistent Admin issue & project-wide privacy cleanup and legacy memo purge', async () => {
  const env = createMockAtlassianEnvironment();
  // Remove Confluence JD link from HIRE-1 description so buildKit uses Jira issue description
  env.jiraIssues.get('HIRE-1').fields.description = textToAdf(
    'Clinic Operations Coordinator responsible for front-desk EHR scheduling, anxious parent communication, and HIPAA sanitization logs.'
  );
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx1 = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const ctx2 = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } };
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    // 1. Jira-description kit omits excerpt and candidate-bearing summary
    const jiraBuilt = await panelResolvers.buildKit({ payload: {}, context: ctx1 });
    assert.equal(jiraBuilt.ok, true);
    const storedKit = env.kvsStore.get('kit:HIRE-1');
    assert.equal(storedKit.source.type, 'jira-description');
    assert.equal(storedKit.source.excerpt, undefined);
    assert.equal(storedKit.source.title, 'HIRE-1');
    assert.doesNotMatch(JSON.stringify(storedKit), /Priya Nair/);

    // 2. Confluence publishing omits title from published:<issueKey> AND omits candidate name from Decision Brief title
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx1 });
    const briefPub = await panelResolvers.publishDecisionBriefToConfluence({
      payload: { spaceId: '100' },
      context: ctx1
    });
    assert.equal(briefPub.ok, true);
    const storedPub = env.kvsStore.get('published:HIRE-1');
    assert.equal(storedPub.decisionPage.title, undefined, 'published:<issueKey> must not persist candidate-bearing title');
    const savedConfluencePage = env.confluencePages.get(briefPub.page.pageId);
    assert.equal(savedConfluencePage.title, 'Hiring Decision Brief (HIRE-1)');
    assert.doesNotMatch(savedConfluencePage.title, /Priya Nair/);

    // 3. Seed legacy pre-v3 memo:<issueKey> AND record v3 decisions on BOTH HIRE-1 and HIRE-2
    env.kvsStore.set('memo:HIRE-1', { markdownDraft: 'LEGACY_V2_MEMO_PII_HIRE_1' });
    env.kvsStore.set('memo:HIRE-2', { markdownDraft: 'LEGACY_V2_MEMO_PII_HIRE_2' });

    const dec1 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Decision on HIRE-1 before cleanup test.',
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint
      },
      context: ctx1
    });
    assert.equal(dec1.ok, true);

    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx2 });
    const memo2 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx2 });
    const dec2 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Decision on HIRE-2 before project cleanup test.',
        expectedMemoFingerprint: memo2.memo.evidenceFingerprint
      },
      context: ctx2
    });
    assert.equal(dec2.ok, true);

    // 4. Enable stale kvs.query() delay! Strongly-consistent direct keys (decision-index:, memo-meta:) MUST STILL find & clean records!
    env.setStaleQueryDelay(true);

    // Issue-level cleanup as Project Admin
    env.setPermissionProfile('admin');
    const issueCleanup = await panelResolvers.anonymizeApproverAccount({
      payload: { targetAccountId: 'acct-hiring-mgr', purgeLegacyMemo: true },
      context: ctx1
    });
    assert.equal(issueCleanup.ok, true);
    assert.equal(issueCleanup.anonymizedRecordCount, 1);
    assert.equal(issueCleanup.legacyMemoPurged, true);
    assert.equal(issueCleanup.matchedAnyRecord, true);
    assert.equal(env.kvsStore.has('memo:HIRE-1'), false, 'Legacy memo:HIRE-1 must be purged');
    assert.equal(findDecisionRecord(env, 'HIRE-1', memo1.memo.evidenceFingerprint).approverAccountId, 'ERASED_USER');

    // Project-wide cleanup: rejected for non-admin, succeeds for Project Admin even under stale query delay!
    env.setPermissionProfile('approver');
    const nonAdminHubCleanup = await hubResolvers.runProjectPrivacyCleanup({
      payload: { targetAccountId: 'acct-hiring-mgr', purgeLegacyMemos: true },
      context: hubCtx
    });
    assert.equal(nonAdminHubCleanup.ok, false);
    assert.equal(nonAdminHubCleanup.forbidden, true);

    env.setPermissionProfile('admin');
    const adminHubCleanup = await hubResolvers.runProjectPrivacyCleanup({
      payload: { targetAccountId: 'acct-hiring-mgr', purgeLegacyMemos: true },
      context: hubCtx
    });
    assert.equal(adminHubCleanup.ok, true);
    assert.equal(adminHubCleanup.totalAnonymizedRecords, 1, 'Should anonymize remaining HIRE-2 decision via decision-index:');
    assert.equal(adminHubCleanup.totalLegacyMemosPurged, 1, 'Should purge remaining legacy memo:HIRE-2');
    assert.equal(env.kvsStore.has('memo:HIRE-2'), false);
    assert.equal(findDecisionRecord(env, 'HIRE-2', memo2.memo.evidenceFingerprint).approverAccountId, 'ERASED_USER');
  } finally {
    resetAtlassianClients();
  }
});

test('G3d-3 (Item 3): Content-stable fingerprint ignores kit refresh timestamp AND decision-index keeps prior decisions visible immediately under query lag', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const fp1 = memo1.memo.evidenceFingerprint;

    const dec1 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Holding on fp1 pending additional clinical protocol score.',
        expectedMemoFingerprint: fp1
      },
      context: ctx
    });
    assert.equal(dec1.ok, true);
    // v3.5.0: the PII-free decision head (+ direct forward probe) replaces decision-index:<issueKey>
    assert.equal(env.kvsStore.get('decision-head:HIRE-1')?.seq, 1);
    assert.ok(findDecisionRecord(env, 'HIRE-1', fp1));

    // Refresh Interview Kit from the EXACT SAME Confluence JD (produces a new generatedAt!)
    await new Promise((r) => setTimeout(r, 15));
    const refreshedKit = await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    assert.equal(refreshedKit.ok, true);
    const memoAfterRefresh = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(
      memoAfterRefresh.memo.evidenceFingerprint,
      fp1,
      'Refreshing a kit on unchanged JD + comments MUST keep the exact same evidenceFingerprint'
    );

    // Attempting a DIFFERENT decision after a no-op kit refresh is STILL blocked!
    const blockedOverwrite = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'PROCEED_TO_OFFER',
        rationale: 'Trying to bypass 1-decision-per-evidence rule by clicking Refresh Interview Kit.',
        acknowledgeUnresolvedFlags: true,
        expectedMemoFingerprint: memoAfterRefresh.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(blockedOverwrite.ok, false);
    assert.equal(blockedOverwrite.alreadyDecidedForEvidence, true);

    // Add a REAL new comment (fingerprint changes fp1 -> fp2) while kvs.query() is lagging!
    env.jiraComments.get('HIRE-1').push({
      id: '98001',
      author: { displayName: 'Dr. Hannah Sato', accountId: 'acct-sato' },
      created: '2026-11-29T09:10:00.000Z',
      updated: '2026-11-29T09:10:00.000Z',
      body: textToAdf('Interviewer: Dr. Hannah Sato\nSafety, Hygiene & Protocol Adherence (4/4): Verified complete sanitization checklist in follow-up.')
    });
    env.setStaleQueryDelay(true);

    // Strongly-consistent decision-index:HIRE-1 MUST keep prior decision visible as Re-Review Required (never flickering back to Draft)!
    const stateAfterChange = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(stateAfterChange.ok, true);
    assert.notEqual(stateAfterChange.memo.evidenceFingerprint, fp1);
    assert.equal(stateAfterChange.approval?.decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(stateAfterChange.approvalIsCurrent, false, 'Prior decision must remain immediately visible as Re-Review Required even when kvs.query() lags');
  } finally {
    resetAtlassianClients();
  }
});

test('G3d-4 (Item 4): Retryable Confluence JD auto-init via pendingConfluenceJdId AND simultaneous legacyPropertyReadError with preserved legacy reference', async () => {
  const env = createMockAtlassianEnvironment();
  // Simulate candidate created from Confluence (Start Hiring Loop in Jira) with Auto-Init marker
  env.jiraIssues.get('HIRE-1').fields.description = textToAdf(
    'Confluence JD Page ID: 55501\nInterview Loop Role: Clinic Operations Coordinator\nInterview Loop Auto-Init: pending\nFallback notes: EHR scheduling and family check-in.'
  );
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx1 = { accountId: 'acct-editor-1', extension: { issue: { key: 'HIRE-1' } } };
  const ctx2 = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-2' } } };
  try {
    // 1. User 1 has Jira edit permission but NO Confluence JD access -> fallback kit sets pendingConfluenceJdId = '55501'
    env.setPermissionProfile('editor');
    env.setConfluenceAccess(false);
    const firstView = await panelResolvers.getPanelState({ context: ctx1 });
    assert.equal(firstView.ok, true);
    assert.equal(firstView.kit.source.type, 'jira-description');
    assert.equal(firstView.kit.pendingConfluenceJdId, '55501');
    assert.ok(firstView.autoInitFallbackWarning);

    // 2. Later, User 2 WITH Confluence JD access opens the same issue -> automatically retries & upgrades kit to Confluence JD!
    env.setPermissionProfile('approver');
    env.setConfluenceAccess(true);
    const secondView = await panelResolvers.getPanelState({
      context: { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } }
    });
    assert.equal(secondView.ok, true);
    assert.equal(secondView.kit.source.type, 'confluence-page');
    assert.equal(secondView.kit.source.ref, '55501');
    assert.equal(secondView.kit.pendingConfluenceJdId, undefined);

    // 3. Simultaneous legacy-approval-ref: AND Jira property GET 503 -> BOTH legacyUnverifiedApproval AND legacyPropertyReadError returned!
    env.kvsStore.set('legacy-approval-ref:HIRE-2', {
      decision: 'HOLD_MORE_EVIDENCE',
      approvedAt: '2026-11-26T00:00:00.000Z',
      trustLevel: 'UNVERIFIED_LEGACY_REFERENCE',
      source: 'legacy-v2-jira-property-preserved'
    });
    env.issueProperties.set('HIRE-2:interview-loop-approval', {
      decision: 'HOLD_MORE_EVIDENCE',
      approvedAt: '2026-11-26T00:00:00.000Z'
    });
    env.setFailNextPropertyGet503(true);

    const state2 = await panelResolvers.getPanelState({ context: ctx2 });
    assert.equal(state2.ok, true);
    assert.equal(state2.legacyUnverifiedApproval?.decision, 'HOLD_MORE_EVIDENCE');
    assert.match(
      state2.legacyPropertyReadError || '',
      /503/,
      'legacyPropertyReadError must still be reported even when legacy-approval-ref: also exists'
    );
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3e Remediation Verification Tests (Criteria Invalidation, Custom Task Scoring,
// Zero Emails in KVS, 503-After Pointer Repair & Fail-Explicit Outage States)
// ============================================================================

test('G3e-1 (Item 1a): Editing JD custom evaluation criteria invalidates prior approval across Panel, Hub, get-interview-kit, and Decision Brief', async () => {
  const env = createMockAtlassianEnvironment();
  const jdV1 = `
    <h2>Clinic Operations Coordinator</h2>
    <p>Coordinate front-desk EHR check-ins and family communication.</p>
    <h2>Custom Competencies</h2>
    <table>
      <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
      <tbody>
        <tr><td>Sample Chart Audit</td><td>Clinical Lead</td><td>Review 1 sample chart per shift</td></tr>
      </tbody>
    </table>
  `;
  env.confluencePages.get('55501').body.storage.value = jdV1;
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const dec1 = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Approved hold under v1 criteria (1 sample chart).',
        expectedMemoFingerprint: memo1.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(dec1.ok, true);

    // Edit Confluence JD custom criteria from "1 sample chart" -> "5 sample charts"
    env.confluencePages.get('55501').body.storage.value = jdV1.replace('Review 1 sample chart', 'Review 5 sample charts');
    env.confluencePages.get('55501').version.number = 2;

    // 1. Immediately (even BEFORE clicking Refresh Interview Kit), all 3 live surfaces detect stale approval!
    const [panelBeforeRefresh, hubBeforeRefresh, actionBeforeRefresh] = await Promise.all([
      panelResolvers.getPanelState({ context: ctx }),
      hubResolvers.getProjectHubState({ payload: {}, context: hubCtx }),
      getInterviewKitAction({ issueKey: 'HIRE-1' }, ctx)
    ]);
    assert.equal(panelBeforeRefresh.approvalIsCurrent, false, 'Panel must invalidate prior approval when live JD changes');
    assert.equal(
      hubBeforeRefresh.candidates.find((c) => c.key === 'HIRE-1').approvalIsCurrent,
      false,
      'Hub must invalidate prior approval when live JD changes'
    );
    assert.equal(actionBeforeRefresh.approvalIsCurrent, false, 'get-interview-kit must invalidate prior approval when live JD changes');

    // 2. After refreshing kit + re-analyzing, ALL 3 live surfaces AND newly published Confluence Decision Brief STILL mark prior approval stale!
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo2 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.notEqual(memo2.memo.evidenceFingerprint, memo1.memo.evidenceFingerprint);

    const [panelAfterRefresh, hubAfterRefresh, actionAfterRefresh, briefAfterRefresh] = await Promise.all([
      panelResolvers.getPanelState({ context: ctx }),
      hubResolvers.getProjectHubState({ payload: {}, context: hubCtx }),
      getInterviewKitAction({ issueKey: 'HIRE-1' }, ctx),
      panelResolvers.publishDecisionBriefToConfluence({ payload: { spaceId: '100' }, context: ctx })
    ]);
    assert.equal(panelAfterRefresh.approvalIsCurrent, false);
    assert.equal(hubAfterRefresh.candidates.find((c) => c.key === 'HIRE-1').approvalIsCurrent, false);
    assert.equal(actionAfterRefresh.approvalIsCurrent, false);
    assert.equal(briefAfterRefresh.ok, true);
    assert.equal(briefAfterRefresh.approvalIsCurrent, false);
    assert.match(env.confluencePages.get(briefAfterRefresh.page.pageId).body.storage.value, /RE-REVIEW REQUIRED/);
  } finally {
    resetAtlassianClients();
  }
});

test('G3e-2 (Item 1b): Custom task feedback ("Custom Competency #1 (3/4)") scores accurately, structured feedback hides custom title, subtasks KVS stores minimal IDs, and Confluence candidate omits JD title', async () => {
  const env = createMockAtlassianEnvironment();
  env.confluencePages.get('55501').title = 'CONFIDENTIAL_JD_TITLE_DO_NOT_COPY';
  env.confluencePages.get('55501').body.storage.value = `
    <h2>Clinic Coordinator</h2>
    <p>Manage patient scheduling and hygiene audits.</p>
    <h2>Custom Competencies</h2>
    <table>
      <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
      <tbody>
        <tr><td>SECRET_CUSTOM_RUBRIC_NAME</td><td>SECRET_OWNER</td><td>SECRET_EVALUATION_RULE</td></tr>
      </tbody>
    </table>
  `;
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    // 1. Confluence contentAction creates candidate WITHOUT copying Confluence JD Title into Jira description
    const createdCand = await confluenceActionResolvers.createCandidateFromJd({
      payload: { projectKey: 'HIRE', candidateName: 'Alex Fictional', roleTitle: 'Clinic Coordinator', createSubtasks: false },
      context: { accountId: 'acct-hiring-mgr', extension: { content: { id: '55501' } } }
    });
    assert.equal(createdCand.ok, true);
    const createdJiraIssue = env.jiraIssues.get(createdCand.issueKey);
    assert.doesNotMatch(JSON.stringify(createdJiraIssue.fields.description), /CONFIDENTIAL_JD_TITLE_DO_NOT_COPY/);

    // 2. Build kit on HIRE-1, clear comments, create sub-tasks, verify KVS subtasks: stores ONLY operational IDs
    env.jiraComments.set('HIRE-1', []);
    const built = await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    assert.equal(built.ok, true);
    const tasksRes = await panelResolvers.createInterviewerSubtasks({ context: ctx });
    assert.equal(tasksRes.ok, true);
    const storedSubtasks = env.kvsStore.get('subtasks:HIRE-1');
    assert.doesNotMatch(
      JSON.stringify(storedSubtasks),
      /SECRET_CUSTOM_RUBRIC_NAME|SECRET_OWNER|SECRET_EVALUATION_RULE|competencyName|interviewerRole|summary/,
      'subtasks:<issueKey> in KVS must store ONLY operational IDs'
    );

    // 3. Interviewer follows task prompt ("Custom Competency #1 (3/4): ...") -> scores EXACTLY 1 on custom competency!
    env.jiraComments.get('HIRE-1').push({
      id: '88001',
      author: { displayName: 'Dr. Hannah Sato', accountId: 'acct-sato' },
      created: '2026-11-29T09:00:00.000Z',
      updated: '2026-11-29T09:00:00.000Z',
      body: textToAdf('Interviewer: Dr. Hannah Sato\nCustom Competency #1 (3/4): Walked through auditing 14 patient charts with zero discrepancies.')
    });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const customRow = memo1.memo.evidenceTable.find((r) => r.competencyName === 'SECRET_CUSTOM_RUBRIC_NAME');
    assert.equal(customRow.scoreCount, 1);
    assert.equal(customRow.averageScore, 3);

    // 4. Panel submitStructuredFeedback posts anonymized "Custom Competency #1 (4/4)" to Jira comment (never leaks raw custom name!)
    const fbRes = await panelResolvers.submitStructuredFeedback({
      payload: {
        interviewerName: 'Marcus Bennett',
        competencyId: built.kit.competencies[0].id,
        competencyName: built.kit.competencies[0].name,
        score: 4,
        evidence: 'Demonstrated step-by-step protocol verification across 25 shift records.'
      },
      context: ctx
    });
    assert.equal(fbRes.ok, true);
    // v3.5.0 appends the order- and title-independent stable ref (audit G3f-4)
    assert.match(fbRes.postedHeader, /^Custom Competency #1 \[CC-[0-9A-F]{8}\]$/);
    const latestComment = env.jiraComments.get('HIRE-1').at(-1);
    assert.doesNotMatch(JSON.stringify(latestComment.body), /SECRET_CUSTOM_RUBRIC_NAME/);
    const customRowAfter = fbRes.memo.evidenceTable.find((r) => r.competencyName === 'SECRET_CUSTOM_RUBRIC_NAME');
    assert.equal(customRowAfter.scoreCount, 2);
    assert.equal(customRowAfter.averageScore, 3.5);
  } finally {
    resetAtlassianClients();
  }
});

test('G3e-3 (Item 2): Zero email addresses (real or fictional) are EVER persisted anywhere in KVS', async () => {
  const env = createMockAtlassianEnvironment();
  env.jiraIssues.get('HIRE-1').fields.description = textToAdf(
    'Clinic Operations Coordinator role. Contact hr-recruiting@oakridge-example.test or clinic-ops@oakridge-example.test for EHR scheduling and HIPAA sanitization checklists.'
  );
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  try {
    await panelResolvers.buildKit({ payload: {}, context: ctx });
    await panelResolvers.createInterviewerSubtasks({ context: ctx });
    const memo = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const dec = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Holding pending follow-up email with panelist@oakridge-example.test on safety checklists.',
        expectedMemoFingerprint: memo.memo.evidenceFingerprint
      },
      context: ctx
    });
    assert.equal(dec.ok, true);

    for (const [kvsKey, kvsVal] of env.kvsStore.entries()) {
      const serialized = JSON.stringify(kvsVal);
      assert.doesNotMatch(
        serialized,
        /oakridge-example\.test|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
        `KVS entry "${kvsKey}" MUST NOT contain any email address`
      );
    }
  } finally {
    resetAtlassianClients();
  }
});

test('G3e-4 (Items 3 & 4): 503_after + retry repairs latest-decision pointer for lag-free visibility & anonymization, AND KVS read outages fail explicitly (never 0 records)', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
  const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo1 = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    const fp1 = memo1.memo.evidenceFingerprint;

    // 1. Inject Codex's exact G3e fault: 503_after on decision:HIRE-1:<fp1>, followed by same-request retry!
    env.setNextSetFault({ mode: '503_after', keyPrefix: 'decision:HIRE-1:' });
    const reqPayload = {
      decision: 'HOLD_MORE_EVIDENCE',
      rationale: 'Holding after initial review; testing 503_after pointer repair.',
      expectedMemoFingerprint: fp1,
      idempotencyKey: 'idem-g3e-503-after'
    };
    const firstAttempt = await panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx });
    assert.equal(firstAttempt.ok, false, '503_after must report failure on first attempt');

    const retryAttempt = await panelResolvers.recordHumanApproval({ payload: reqPayload, context: ctx });
    assert.equal(retryAttempt.ok, true);
    assert.equal(retryAttempt.idempotentReplay, true);
    assert.equal(env.kvsStore.get('decision-head:HIRE-1')?.seq, 1, 'idempotentReplay MUST repair the decision head pointer');

    // 2. Add a new comment (fp2 != fp1) AND enable staleQueryDelay(true) -> Panel, Hub, get-interview-kit MUST STILL see prior decision!
    env.jiraComments.get('HIRE-1').push({
      id: '99100',
      author: { displayName: 'Elena Ortiz', accountId: 'acct-ortiz' },
      created: '2026-11-29T09:30:00.000Z',
      updated: '2026-11-29T09:30:00.000Z',
      body: textToAdf('Interviewer: Elena Ortiz\nEmpathetic Patient & Family Communication (4/4): De-escalated anxious parent cleanly.')
    });
    env.setStaleQueryDelay(true);

    const [panelLag, hubLag, actionLag] = await Promise.all([
      panelResolvers.getPanelState({ context: ctx }),
      hubResolvers.getProjectHubState({ payload: {}, context: hubCtx }),
      getInterviewKitAction({ issueKey: 'HIRE-1' }, ctx)
    ]);
    assert.equal(panelLag.approval?.decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(panelLag.approvalIsCurrent, false);
    assert.equal(hubLag.candidates.find((c) => c.key === 'HIRE-1').approvalDecision, 'HOLD_MORE_EVIDENCE');
    assert.equal(hubLag.candidates.find((c) => c.key === 'HIRE-1').approvalIsCurrent, false);
    assert.equal(actionLag.humanApproval?.decision, 'HOLD_MORE_EVIDENCE');
    assert.match(actionLag.memoStatus, /^STALE_REQUIRES_REREVIEW/);

    // 3. Admin anonymization under staleQueryDelay(true) STILL finds & anonymizes BOTH latest-decision and decision:<fp1>!
    env.setPermissionProfile('admin');
    const anonRes = await panelResolvers.anonymizeApproverAccount({
      payload: { targetAccountId: 'acct-hiring-mgr', purgeLegacyMemo: true },
      context: ctx
    });
    assert.equal(anonRes.ok, true);
    assert.equal(anonRes.verificationStatus, 'CLEANED');
    assert.equal(anonRes.anonymizedRecordCount, 1);
    assert.equal(decisionRecordsByFingerprint(env, 'HIRE-1', fp1).length, 1, 'decision stored once (no latest-decision copy)');
    assert.equal(findDecisionRecord(env, 'HIRE-1', fp1).approverAccountId, 'ERASED_USER');

    // 4. KVS read outage MUST fail explicitly (UNAVAILABLE / FAILED_UNAVAILABLE), NEVER silently return 0 records!
    env.setFailKvsReads(true);
    const [panelOutage, actionOutage, issueCleanupOutage, hubCleanupOutage] = await Promise.all([
      panelResolvers.getPanelState({ context: ctx }),
      getInterviewKitAction({ issueKey: 'HIRE-1' }, ctx),
      panelResolvers.anonymizeApproverAccount({ payload: { targetAccountId: 'acct-hiring-mgr' }, context: ctx }),
      hubResolvers.runProjectPrivacyCleanup({ payload: { targetAccountId: 'acct-hiring-mgr' }, context: hubCtx })
    ]);
    // getPanelState fails loudly (ok: false) or marks decisionReadStatus UNAVAILABLE
    assert.equal(panelOutage.ok === false || panelOutage.decisionReadStatus === 'UNAVAILABLE', true);
    assert.equal(actionOutage.success === false || actionOutage.memoStatus === 'DECISION_STATUS_UNAVAILABLE', true);
    assert.equal(issueCleanupOutage.ok, false);
    assert.equal(issueCleanupOutage.verificationStatus, 'FAILED_UNAVAILABLE');
    assert.equal(hubCleanupOutage.ok, false);
    assert.equal(hubCleanupOutage.verificationStatus, 'FAILED_UNAVAILABLE');
  } finally {
    resetAtlassianClients();
  }
});
