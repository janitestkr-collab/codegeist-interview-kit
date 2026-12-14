/**
 * Stage 2.5 Pre-Deploy G3 Remediation Regression Suite.
 * Verifies closure of all 9 findings and visual/metrics invariants from
 * contests/codegeist-2026/audit-g3-stage25-live-app.md.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  analyzeCandidateFeedbackAction,
  panelResolvers,
  hubResolvers
} from '../src/index.js';
import {
  setAtlassianClientsForTest,
  resetAtlassianClients,
  textToAdf
} from '../src/services/atlassianService.js';
import { generateInterviewKit } from '../src/domain/kitEngine.js';
import {
  analyzeInterviewerFeedback,
  evaluateDraftCommentPublishGate,
  MEMO_COMMENT_MARKER
} from '../src/domain/feedbackEngine.js';
import { buildDecisionBriefConfluenceHtml } from '../src/domain/confluenceFormatter.js';
import { createMockAtlassianEnvironment } from './support/mockAtlassian.mjs';

const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };

function addPublicSchedulingScore(env, issueKey = 'HIRE-1') {
  env.jiraComments.get(issueKey).push({
    id: '88101',
    author: { displayName: 'Elena Ortiz', accountId: 'acct-ortiz' },
    created: '2026-11-29T05:00:00.000Z',
    updated: '2026-11-29T05:00:00.000Z',
    body: textToAdf(
      'Interviewer: Elena Ortiz\nScheduling, Documentation & Detail Accuracy (3/4): Audited 40 patient intake charts per week and verified insurance eligibility before check-in with zero billing rejects.'
    )
  });
}

test('G3-Stage25 #1: Server postDraftMemoComment & analyzeFeedback(postDraftComment) reject blocked, stale, outdated-kit, missing/mismatched-fingerprint, and unavailable-storage calls', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const blockedMemo = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(blockedMemo.ok, true);
    assert.equal(blockedMemo.memo.evidenceReadiness, 'NEEDS_MORE_EVIDENCE');

    // 1. Blocked candidate (missing score) rejected
    const rBlocked = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: blockedMemo.memo.evidenceFingerprint },
      context: ctx
    });
    assert.equal(rBlocked.ok, false);
    assert.equal(rBlocked.evidenceBlocked, true);

    // 2. Complete 4th score -> ready (even with 2 advisory vague notes)
    addPublicSchedulingScore(env, 'HIRE-1');
    // Before re-analysis -> stale rejected
    const rStale = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: blockedMemo.memo.evidenceFingerprint },
      context: ctx
    });
    assert.equal(rStale.ok, false);
    assert.equal(rStale.staleMemo, true);

    const readyMemo = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(readyMemo.ok, true);
    assert.equal(readyMemo.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');

    // 3. Missing expectedMemoFingerprint rejected
    const rMissingFp = await panelResolvers.postDraftMemoComment({ context: ctx });
    assert.equal(rMissingFp.ok, false);
    assert.equal(rMissingFp.missingMemoFingerprint, true);

    // 4. Mismatched expectedMemoFingerprint rejected
    const rWrongFp = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: '0'.repeat(64) },
      context: ctx
    });
    assert.equal(rWrongFp.ok, false);
    assert.equal(rWrongFp.staleMemo, true);

    // 5. Outdated kit (JD edited) rejected on BOTH postDraftMemoComment AND analyzeFeedback(postDraftComment: true)
    const originalJd = env.confluencePages.get('55501').body.storage.value;
    env.confluencePages.get('55501').body.storage.value = `${originalJd}<p>Added triage escalation requirement.</p>`;
    env.confluencePages.get('55501').version.number = 2;

    const analyzeOutdated = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: true }, context: ctx });
    assert.equal(analyzeOutdated.ok, true);
    assert.equal(analyzeOutdated.kitOutdated, true);
    assert.equal(analyzeOutdated.draftCommentBlocked, true);
    assert.equal(analyzeOutdated.postedCommentId, null);

    const rOutdated = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: analyzeOutdated.memo.evidenceFingerprint },
      context: ctx
    });
    assert.equal(rOutdated.ok, false);
    assert.equal(rOutdated.kitOutdated, true);

    // Refresh kit & re-analyze -> now valid
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const freshReady = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(freshReady.kitOutdated, false);
    assert.equal(freshReady.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');

    // 6. Decision storage unavailable rejected
    env.setFailKvsReadPrefixes(['decision', 'latest-decision', 'approval']);
    const rUnavail = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: freshReady.memo.evidenceFingerprint },
      context: ctx
    });
    assert.equal(rUnavail.ok, false);
    assert.equal(rUnavail.decisionStatusUnavailable, true);
    env.setFailKvsReadPrefixes([]);

    // 7. Valid ready + non-stale + non-outdated + matching fingerprint succeeds
    const rOk = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: freshReady.memo.evidenceFingerprint },
      context: ctx
    });
    assert.equal(rOk.ok, true);
    assert.ok(rOk.commentId);

    // 8. Rovo action analyzeCandidateFeedbackAction with postDraftComment: true on HIRE-2 (calibration split) is blocked
    const rovoBlocked = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-2', postDraftComment: true },
      { accountId: 'acct-hiring-mgr' }
    );
    assert.equal(rovoBlocked.success, true);
    assert.equal(rovoBlocked.draftCommentBlocked, true);
    assert.equal(rovoBlocked.postedCommentId, null);
  } finally {
    resetAtlassianClients();
  }
});

test('G3-Stage25 #3: Calibration split sets NEEDS_MORE_EVIDENCE on server, kitOutdated propagates to Hub rows, and advisory vague notes do not conflict with Ready', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  try {
    // 1. Calibration split on complete 4/4 scored candidate MUST yield NEEDS_MORE_EVIDENCE on server
    const kit = generateInterviewKit({
      roleTitle: 'Clinic Operations & Family Care Coordinator',
      jdText: env.confluencePages.get('55501').body.storage.value,
      issueKey: 'HIRE-SPLIT'
    });
    const allFourWithSplit = kit.competencies.flatMap((comp, idx) => {
      if (idx === 0) {
        return [
          {
            id: 's1',
            authorAccountId: 'acct-a',
            authorName: 'Dr. Hannah Sato',
            bodyText: `${comp.name} (2/4): Described missing two room sanitization checks during a busy morning clinic rush.`
          },
          {
            id: 's2',
            authorAccountId: 'acct-b',
            authorName: 'Marcus Bennett',
            bodyText: `${comp.name} (4/4): Walked through verifying every allergy wristband and logging sterilization temperatures across 30 patients.`
          }
        ];
      }
      return [
        {
          id: `c-${idx}`,
          authorAccountId: 'acct-c',
          authorName: 'Elena Ortiz',
          bodyText: `${comp.name} (3/4): Demonstrated auditing 25 family intake charts and resolving 3 insurance mismatches before check-in.`
        }
      ];
    });
    const splitMemo = analyzeInterviewerFeedback({ kit, comments: allFourWithSplit, issueKey: 'HIRE-SPLIT' });
    assert.equal(splitMemo.missingScores.length, 0);
    assert.equal(splitMemo.calibrationGaps.length, 1);
    assert.equal(splitMemo.evidenceReadiness, 'NEEDS_MORE_EVIDENCE');
    const splitGate = evaluateDraftCommentPublishGate({
      kit,
      memo: splitMemo,
      memoMeta: { evidenceFingerprint: splitMemo.evidenceFingerprint },
      expectedMemoFingerprint: splitMemo.evidenceFingerprint
    });
    assert.equal(splitGate.allowed, false);
    assert.equal(splitGate.evidenceBlocked, true);

    // 2. Complete 4/4 evidence + 1 advisory vague note yields READY_FOR_HUMAN_DECISION consistently
    addPublicSchedulingScore(env, 'HIRE-1');
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const readyMemo = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(readyMemo.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    assert.ok(readyMemo.memo.vagueJudgementFlags.length >= 2);

    // 3. Edit JD -> re-analyze -> Hub row MUST carry kitOutdated: true
    env.confluencePages.get('55501').body.storage.value += '<p>Updated clinic opening checklist.</p>';
    env.confluencePages.get('55501').version.number = 2;
    await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });

    const hub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    assert.equal(hub.ok, true);
    const hire1 = hub.candidates.find((c) => c.key === 'HIRE-1');
    assert.equal(hire1.kitOutdated, true, 'Hub row must propagate kitOutdated when JD changed after kit build');
  } finally {
    resetAtlassianClients();
  }
});

test('G3-Stage25 #8 & #9: Minimized Jira markdownDraft omits candidate/interviewer names, raw excerpts, and bias quotes; US spelling "judgment" used across visible outputs', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: 'Clinic front desk EHR scheduling, parent de-escalation, HIPAA hygiene checklists, and shift handoffs.',
    issueKey: 'HIRE-MIN-DRAFT'
  });
  const memo = analyzeInterviewerFeedback({
    kit,
    candidateName: 'Priya Nair (Fictional)',
    issueKey: 'HIRE-MIN-DRAFT',
    comments: [
      {
        id: 'm1',
        authorAccountId: 'acct-sato',
        authorName: 'Dr. Hannah Sato',
        bodyText: [
          'Interviewer: Dr. Hannah Sato',
          'Safety, Hygiene & Protocol Adherence (4/4): Caught an unlabeled allergy wristband and logged UNIQUE_QUOTE_ABC123 in the incident log.',
          'She seemed nice and had good energy.',
          'Concern: she mentioned starting a family soon.'
        ].join('\n')
      }
    ]
  });

  // Finding #8: Minimized markdownDraft
  assert.ok(memo.markdownDraft.startsWith(MEMO_COMMENT_MARKER));
  assert.match(memo.markdownDraft, /HUMAN APPROVAL REQUIRED/);
  assert.doesNotMatch(memo.markdownDraft, /Priya Nair/, 'Static Jira draft comment must not copy candidate personal name');
  assert.doesNotMatch(memo.markdownDraft, /Hannah Sato/, 'Static Jira draft comment must not copy interviewer personal name');
  assert.doesNotMatch(memo.markdownDraft, /UNIQUE_QUOTE_ABC123/, 'Static Jira draft comment must not copy raw comment excerpts');
  assert.doesNotMatch(memo.markdownDraft, /starting a family soon/, 'Static Jira draft comment must never copy verbatim bias quotes');

  // Finding #9: US spelling "judgment" in visible text while keeping vagueJudgementFlags API key
  assert.ok(Array.isArray(memo.vagueJudgementFlags));
  assert.match(memo.summaryBanner, /judgment/);
  assert.doesNotMatch(memo.summaryBanner, /judgement/i);
  assert.match(memo.markdownDraft, /Judgment/);
  assert.doesNotMatch(memo.markdownDraft, /judgement/i);

  const briefHtml = buildDecisionBriefConfluenceHtml({ kit, memo, issueKey: 'HIRE-MIN-DRAFT' });
  assert.match(briefHtml, /Flagged Vague Judgments Without Observable Evidence/);
  assert.doesNotMatch(briefHtml, /judgement/i);
});

test('G3-Stage25 #2, #4, #5, #6, #7, #8, #9 & Visual/Metrics UI source invariants', () => {
  const panelSrc = fs.readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
  const hubSrc = fs.readFileSync(new URL('../src/frontend/projectHub.jsx', import.meta.url), 'utf8');
  const confSrc = fs.readFileSync(new URL('../src/frontend/confluenceAction.jsx', import.meta.url), 'utf8');

  // #4: Zero unsupported Button appearance="link"
  for (const [name, src] of [['index.jsx', panelSrc], ['projectHub.jsx', hubSrc], ['confluenceAction.jsx', confSrc]]) {
    assert.doesNotMatch(src, /appearance="link"/, `${name} must not use unsupported Button appearance="link"`);
  }

  // #1 & #8: Panel uses shared isDraftCommentGated on both buttons, inline preview, and passes expectedMemoFingerprint
  assert.match(panelSrc, /const isDraftCommentGated =/);
  assert.equal((panelSrc.match(/isDisabled=\{busy \|\| isDraftCommentGated\}/g) || []).length >= 3, true);
  assert.match(panelSrc, /expectedMemoFingerprint:\s*curMemo\.evidenceFingerprint/);
  assert.match(panelSrc, /Confirm Static Jira Draft Comment/);

  // #2: Hub maps exact decision labels and excludes decided rows from pending Ready
  assert.match(hubSrc, /OFFER APPROVED/);
  assert.match(hubSrc, /FOLLOW-UP/);
  assert.match(hubSrc, /ON HOLD/);
  assert.match(hubSrc, /DECLINED/);
  assert.match(hubSrc, /bucket === 'DECIDED'/);
  assert.doesNotMatch(hubSrc, /DO_NOT_PROCEED' \? 'DECLINED' : 'APPROVED'/);

  // #3: Panel blocks approval on kitOutdated and passes kitOutdated to memoStatusBadge
  assert.match(panelSrc, /state\?\.kitOutdated/);
  assert.match(hubSrc, /c\.kitOutdated/);

  // #5: Hub preserves (Fictional) display labels
  assert.match(hubSrc, /\(Fictional\)/);
  assert.match(hubSrc, /hasFictionalTag \? `\$\{baseName\} \(Fictional\)` : baseName/);

  // #6: Partial warnings surfaced in index.jsx & confluenceAction.jsx; "Created" not "Assigned"
  assert.match(panelSrc, /sourceFallbackWarning/);
  assert.match(panelSrc, /kitOutdatedWarning/);
  assert.match(panelSrc, /autoInitFallbackWarning/);
  assert.match(panelSrc, /res\.linkWarnings/);
  assert.doesNotMatch(panelSrc, /Assigned \$\{res\.createdCount\}/);
  assert.match(confSrc, /createdResult\.linkWarnings/);

  // #7: Decision Select starts blank, no "(Human Approved)" pre-label, submit disabled until chosen
  assert.match(panelSrc, /useState\(null\);\s*\n\s*const \[rationale/);
  assert.doesNotMatch(panelSrc, /Proceed to Offer \(Human Approved\)/);
  assert.match(panelSrc, /!decisionOption\?\.value \|\|/);

  // #9 & Metrics: singleton spread em dash, restricted Hub row Unavailable, no duplicate empty-state Seed CTA
  assert.doesNotMatch(panelSrc, /scoredRowAvgs\.length > 0\s*\?\s*0/);
  assert.match(hubSrc, /c\.sourceAccessRestricted \? \(\s*<Text color="color\.text\.subtlest">Unavailable<\/Text>/);
  assert.match(hubSrc, /\{hasActiveLoops \? \(\s*<Button\s+appearance="primary"/);
});

test('G3-Stage25 Blocker #1: analyze-and-post (Jira panel + Rovo) enforces prior-reviewed fingerprint; missing, wrong, and post-edit stale fingerprints NEVER post', async () => {
  const env = createMockAtlassianEnvironment();
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const rovoCtx = { accountId: 'acct-hiring-mgr' };
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    addPublicSchedulingScore(env, 'HIRE-1');
    const commentsBefore = env.jiraComments.get('HIRE-1').length;

    // 1. First analyze-and-post (no prior stored memo) refreshes memo, does NOT post
    const firstPanel = await panelResolvers.analyzeFeedback({
      payload: { postDraftComment: true },
      context: ctx
    });
    assert.equal(firstPanel.ok, true);
    assert.equal(firstPanel.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    assert.equal(firstPanel.postedCommentId, null);
    assert.equal(firstPanel.draftCommentBlocked, true);
    assert.ok(firstPanel.commentPostBlockedReason);
    assert.equal(env.jiraComments.get('HIRE-1').length, commentsBefore);

    const fp1 = firstPanel.memo.evidenceFingerprint;

    // 2. Missing fingerprint on panel + Rovo NEVER posts even when prior memo matches live state
    const panelMissing = await panelResolvers.analyzeFeedback({
      payload: { postDraftComment: true },
      context: ctx
    });
    assert.equal(panelMissing.ok, true);
    assert.equal(panelMissing.postedCommentId, null);
    assert.equal(panelMissing.draftCommentBlocked, true);
    assert.ok(panelMissing.commentPostBlockedReason);

    const rovoMissing = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true },
      rovoCtx
    );
    assert.equal(rovoMissing.success, true);
    assert.equal(rovoMissing.postedCommentId, null);
    assert.equal(rovoMissing.draftCommentBlocked, true);
    assert.ok(rovoMissing.commentPostBlockedReason);

    // 3. Wrong fingerprint on panel + Rovo NEVER posts
    const panelWrong = await panelResolvers.analyzeFeedback({
      payload: { postDraftComment: true, reviewedMemoFingerprint: 'f'.repeat(64) },
      context: ctx
    });
    assert.equal(panelWrong.ok, true);
    assert.equal(panelWrong.postedCommentId, null);
    assert.equal(panelWrong.draftCommentBlocked, true);
    assert.ok(panelWrong.commentPostBlockedReason);

    const rovoWrong = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true, reviewedMemoFingerprint: 'f'.repeat(64) },
      rovoCtx
    );
    assert.equal(rovoWrong.success, true);
    assert.equal(rovoWrong.postedCommentId, null);
    assert.equal(rovoWrong.draftCommentBlocked, true);
    assert.ok(rovoWrong.commentPostBlockedReason);
    assert.equal(env.jiraComments.get('HIRE-1').length, commentsBefore);

    // 4. Post-edit stale fingerprint: edit feedback after review -> old fp1 MUST NOT post via panel or Rovo
    const addedComment = env.jiraComments.get('HIRE-1').find((c) => c.id === '88101');
    addedComment.body = textToAdf(
      'Interviewer: Elena Ortiz\nScheduling, Documentation & Detail Accuracy (4/4): Audited 55 patient intake charts per week and verified insurance eligibility before check-in with zero billing rejects.'
    );
    addedComment.updated = '2026-11-29T06:00:00.000Z';

    const panelStale = await panelResolvers.analyzeFeedback({
      payload: { postDraftComment: true, reviewedMemoFingerprint: fp1 },
      context: ctx
    });
    assert.equal(panelStale.ok, true);
    assert.equal(panelStale.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    assert.notEqual(panelStale.memo.evidenceFingerprint, fp1, 'Edited feedback must produce a new fingerprint');
    assert.equal(panelStale.postedCommentId, null, 'Stale reviewed fingerprint must NOT post after feedback edit');
    assert.equal(panelStale.draftCommentBlocked, true);
    assert.ok(panelStale.commentPostBlockedReason);
    assert.equal(env.jiraComments.get('HIRE-1').length, commentsBefore);

    // Edit again and verify Rovo also rejects stale fp2 while returning refreshed fp3
    const fp2 = panelStale.memo.evidenceFingerprint;
    addedComment.body = textToAdf(
      'Interviewer: Elena Ortiz\nScheduling, Documentation & Detail Accuracy (4/4): Audited 60 patient intake charts per week and verified insurance eligibility before check-in with zero billing rejects.'
    );
    addedComment.updated = '2026-11-29T06:30:00.000Z';

    const rovoStale = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true, reviewedMemoFingerprint: fp2 },
      rovoCtx
    );
    assert.equal(rovoStale.success, true);
    assert.equal(rovoStale.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    assert.notEqual(rovoStale.evidenceFingerprint, fp2);
    assert.equal(rovoStale.postedCommentId, null, 'Rovo analyze-and-post must NOT post when feedback changed since prior review');
    assert.equal(rovoStale.draftCommentBlocked, true);
    assert.ok(rovoStale.commentPostBlockedReason);
    assert.equal(env.jiraComments.get('HIRE-1').length, commentsBefore);

    // 5. Confirmed call with matching prior-reviewed fp3 posts cleanly via panel AND Rovo
    const fp3 = rovoStale.evidenceFingerprint;
    const panelConfirmed = await panelResolvers.analyzeFeedback({
      payload: { postDraftComment: true, reviewedMemoFingerprint: fp3 },
      context: ctx
    });
    assert.equal(panelConfirmed.ok, true);
    assert.ok(panelConfirmed.postedCommentId);
    assert.equal(panelConfirmed.draftCommentBlocked, false);
    assert.equal(panelConfirmed.commentPostBlockedReason, null);
    assert.equal(env.jiraComments.get('HIRE-1').length, commentsBefore + 1);

    const rovoConfirmed = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true, reviewedMemoFingerprint: fp3 },
      rovoCtx
    );
    assert.equal(rovoConfirmed.success, true);
    assert.ok(rovoConfirmed.postedCommentId);
    assert.equal(rovoConfirmed.draftCommentBlocked, false);
    assert.equal(rovoConfirmed.commentPostBlockedReason, null);
    assert.equal(env.jiraComments.get('HIRE-1').length, commentsBefore + 2);
  } finally {
    resetAtlassianClients();
  }
});

test('G3-Stage25 Blocker #2: Cross-audience disclosure — denied Confluence JD reader never sees restricted page title or custom rubric name in posted Jira draft comments (both paths) + 100% preview parity', async () => {
  const env = createMockAtlassianEnvironment();
  const SYNTHETIC_PAGE_TITLE = 'CONFIDENTIAL_JD_TITLE_PROJECT_ORION_991';
  const SYNTHETIC_CUSTOM_COMP = 'ORION_PROPRIETARY_TRIAGE_RUBRIC_991';

  // Seed a Confluence JD page whose title & custom competency name MUST NEVER leak into issue-wide Jira comments
  env.confluencePages.set('55599', {
    id: '55599',
    spaceId: '100',
    title: SYNTHETIC_PAGE_TITLE,
    version: { number: 1 },
    _links: { webui: '/spaces/HR/pages/55599' },
    body: {
      storage: {
        representation: 'storage',
        value: [
          '<h1>Role Overview</h1>',
          '<p>Pediatric clinic front desk EHR scheduling, HIPAA hygiene checklists, parent de-escalation, and shift handoffs.</p>',
          '<h2>Custom Competencies</h2>',
          `<ul><li>${SYNTHETIC_CUSTOM_COMP} (Owner: Clinical Director): Handles confidential escalation checklists without errors.</li></ul>`
        ].join('')
      }
    }
  });

  // Ensure Jira issue description has NO Interview Loop Role line so kit.roleTitle defaults to SYNTHETIC_PAGE_TITLE
  env.jiraIssues.get('HIRE-1').fields.description = textToAdf('Candidate tracking issue for clinic role.');
  // Clear prior comments so we control every public comment cleanly
  env.jiraComments.set('HIRE-1', []);

  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  const rovoCtx = { accountId: 'acct-hiring-mgr' };
  const deniedPanelCtx = { accountId: 'acct-denied-reader', extension: { issue: { key: 'HIRE-1' } } };
  const deniedHubCtx = { accountId: 'acct-denied-reader', extension: { project: { key: 'HIRE' } } };

  const normalizeWs = (str) => String(str || '').replace(/\s+/g, ' ').trim();
  const adfToText = (body) =>
    (body?.content || [])
      .map((node) => (node.content || []).map((c) => c.text || '').join(''))
      .join('\n');

  try {
    const built = await panelResolvers.buildKit({ payload: { confluencePageId: '55599' }, context: ctx });
    assert.equal(built.ok, true);
    assert.equal(built.kit.roleTitle, SYNTHETIC_PAGE_TITLE, 'Fixture should default roleTitle to Confluence page title');
    assert.equal(built.kit.competencies[0].isCustom, true);
    assert.equal(built.kit.competencies[0].name, SYNTHETIC_CUSTOM_COMP);

    // 0. Even while blocked (unscored custom competency + follow-up question), markdownDraft must not leak title or custom name
    const blockedAnalyze = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(blockedAnalyze.ok, true);
    assert.doesNotMatch(blockedAnalyze.memo.markdownDraft, new RegExp(SYNTHETIC_PAGE_TITLE));
    assert.doesNotMatch(blockedAnalyze.memo.markdownDraft, new RegExp(SYNTHETIC_CUSTOM_COMP));
    assert.match(blockedAnalyze.memo.markdownDraft, /Competency 1 \[CC-/);

    // 1. Submit structured public feedback for all 4 competencies so candidate reaches READY_FOR_HUMAN_DECISION
    for (const comp of built.kit.competencies) {
      const sub = await panelResolvers.submitStructuredFeedback({
        payload: {
          interviewerName: 'Dr. Hannah Sato',
          competencyId: comp.id,
          competencyName: comp.name,
          score: 4,
          evidence: 'Walked through auditing 30 clinic checklists per week and resolving 2 scheduling errors before patient check-in.'
        },
        context: ctx
      });
      assert.equal(sub.ok, true);
    }

    // 2. Analyze once and capture preview text (memo.markdownDraft rendered verbatim by index.jsx)
    const analyzed = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
    assert.equal(analyzed.ok, true);
    assert.equal(analyzed.memo.evidenceReadiness, 'READY_FOR_HUMAN_DECISION');
    const previewText = analyzed.memo.markdownDraft;
    const reviewedFp = analyzed.memo.evidenceFingerprint;

    assert.doesNotMatch(previewText, new RegExp(SYNTHETIC_PAGE_TITLE), 'UI preview must omit Confluence JD page title');
    assert.doesNotMatch(previewText, new RegExp(SYNTHETIC_CUSTOM_COMP), 'UI preview must omit custom rubric name');
    assert.match(previewText, /Issue: HIRE-1 — Interview Debrief Draft/);
    assert.match(previewText, /Competency 1 \[CC-/);

    // 3. Publish via BOTH paths: postDraftMemoComment AND analyzeCandidateFeedbackAction({ postDraftComment: true })
    const directPost = await panelResolvers.postDraftMemoComment({
      payload: { expectedMemoFingerprint: reviewedFp },
      context: ctx
    });
    assert.equal(directPost.ok, true);
    assert.ok(directPost.commentId);

    const rovoPost = await analyzeCandidateFeedbackAction(
      { issueKey: 'HIRE-1', postDraftComment: true, reviewedMemoFingerprint: reviewedFp },
      rovoCtx
    );
    assert.equal(rovoPost.success, true);
    assert.ok(rovoPost.postedCommentId);

    // 4. Denied reader (no Confluence JD access, no restricted comments): panel blocked, Hub redacted,
    //    yet public Jira comments are readable — NEITHER posted comment may contain page title or custom rubric name!
    env.setConfluenceAccess(false);
    env.setCanSeeRestrictedComments(false);

    const deniedPanel = await panelResolvers.getPanelState({ context: deniedPanelCtx });
    assert.equal(deniedPanel.ok, false);
    assert.equal(deniedPanel.sourceAccessDenied, true);

    const deniedHub = await hubResolvers.getProjectHubState({ payload: {}, context: deniedHubCtx });
    assert.equal(deniedHub.ok, true);
    const hubRow = deniedHub.candidates.find((c) => c.key === 'HIRE-1');
    assert.equal(hubRow.sourceAccessRestricted, true);

    const directComment = env.jiraComments.get('HIRE-1').find((c) => c.id === directPost.commentId);
    const rovoComment = env.jiraComments.get('HIRE-1').find((c) => c.id === rovoPost.postedCommentId);
    assert.ok(directComment, 'Direct posted Jira draft comment must exist');
    assert.ok(rovoComment, 'Rovo posted Jira draft comment must exist');

    const directText = adfToText(directComment.body);
    const rovoText = adfToText(rovoComment.body);

    for (const [label, text] of [['postDraftMemoComment', directText], ['analyzeCandidateFeedbackAction', rovoText]]) {
      assert.doesNotMatch(text, new RegExp(SYNTHETIC_PAGE_TITLE), `${label} leaked restricted Confluence JD page title`);
      assert.doesNotMatch(text, new RegExp(SYNTHETIC_CUSTOM_COMP), `${label} leaked restricted custom competency name`);
      assert.match(text, /Competency 1 \[CC-/, `${label} must emit stable generic label for custom competency`);
      assert.equal(
        normalizeWs(text),
        normalizeWs(previewText),
        `${label} posted Jira comment must match UI preview 100% after whitespace normalization`
      );
    }
  } finally {
    resetAtlassianClients();
  }
});
