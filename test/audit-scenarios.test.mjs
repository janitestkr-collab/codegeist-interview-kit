/**
 * Audit scenario regression suite (G3 → G3f).
 *
 * Every failure scenario reported by the six independent Codex audits
 * (contests/codegeist-2026/review/audit-g3*-codex.md) is replayed here literally, in the
 * order the auditor executed it, against the real resolvers + domain engines and the shared
 * in-memory Jira / Confluence / KVS mock. Test names carry the audit ID so a regression points
 * straight back to the report. All data is fictional.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  getInterviewKitAction,
  panelResolvers,
  hubResolvers,
  confluenceActionResolvers
} from '../src/index.js';
import {
  setAtlassianClientsForTest,
  resetAtlassianClients,
  textToAdf,
  loadApprovalHistory
} from '../src/services/atlassianService.js';
import { generateInterviewKit } from '../src/domain/kitEngine.js';
import { analyzeInterviewerFeedback } from '../src/domain/feedbackEngine.js';
import { DEMO_DATASET } from '../scripts/seed-demo.mjs';
import { buildRevertProof } from '../scripts/build-sandbox.mjs';
import { createMockAtlassianEnvironment } from './support/mockAtlassian.mjs';

const ctx = { accountId: 'acct-hiring-mgr', extension: { issue: { key: 'HIRE-1' } } };
const hubCtx = { accountId: 'acct-hiring-mgr', extension: { project: { key: 'HIRE' } } };
const ANY_EMAIL_RE = /[^\s@＠<>()[\]\\,;:"'`]+[@＠][^\s@＠<>()[\]\\,;:"'`]+\.[^\s@＠<>()[\]\\,;:"'`.]{2,}/u;

function setup(options) {
  const env = createMockAtlassianEnvironment(options);
  setAtlassianClientsForTest({ apiClient: env.mockApi, kvsClient: env.mockKvs });
  return env;
}

function addComment(env, issueKey, { id, accountId, name, text }) {
  env.jiraComments.get(issueKey).push({
    id,
    author: { displayName: name, accountId },
    created: '2026-11-29T09:00:00.000Z',
    updated: '2026-11-29T09:00:00.000Z',
    body: textToAdf(text)
  });
}

function removeComment(env, issueKey, id) {
  const list = env.jiraComments.get(issueKey);
  list.splice(list.findIndex((c) => c.id === id), 1);
}

async function analyze() {
  const res = await panelResolvers.analyzeFeedback({ payload: { postDraftComment: false }, context: ctx });
  assert.equal(res.ok, true, `analyzeFeedback failed: ${res.error}`);
  return res;
}

function decide(decision, fingerprint, extra = {}) {
  return panelResolvers.recordHumanApproval({
    payload: {
      decision,
      rationale: `Fictional ${decision} rationale grounded in observed interview evidence.`,
      acknowledgeUnresolvedFlags: decision === 'PROCEED_TO_OFFER',
      expectedMemoFingerprint: fingerprint,
      ...extra
    },
    context: ctx
  });
}

/** Read the four decision surfaces the auditors compare: panel, hub, get-interview-kit, new brief. */
async function readFourSurfaces(env, { publishBrief = true } = {}) {
  const panel = await panelResolvers.getPanelState({ context: ctx });
  const hub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
  const action = await getInterviewKitAction({ issueKey: 'HIRE-1' }, ctx);
  const brief = publishBrief
    ? await panelResolvers.publishDecisionBriefToConfluence({ payload: { spaceId: '100' }, context: ctx })
    : null;
  return {
    panel,
    hub,
    hubRow: hub.candidates?.find((c) => c.key === 'HIRE-1'),
    action,
    brief,
    briefHtml: brief?.ok ? env.confluencePages.get(brief.page.pageId).body.storage.value : null
  };
}

function assertStaleEverywhere(s, decision, label) {
  const human = decision.replace(/_/g, ' ');
  assert.equal(s.panel.approval?.decision, decision, `${label}: panel must show latest ${decision}`);
  assert.equal(s.panel.approvalIsCurrent, false, `${label}: panel must require re-review`);
  assert.equal(s.hubRow.approvalDecision, decision, `${label}: hub must show latest ${decision}`);
  assert.equal(s.hubRow.approvalIsCurrent, false, `${label}: hub must require re-review`);
  assert.equal(s.action.humanApproval?.decision, decision, `${label}: get-interview-kit must show latest ${decision}`);
  assert.equal(s.action.memoStatus, `STALE_REQUIRES_REREVIEW_PRIOR_${decision}`, label);
  if (s.brief) {
    assert.equal(s.brief.ok, true, `${label}: brief publish failed: ${s.brief.error}`);
    assert.equal(s.brief.approvalIsCurrent, false, label);
    assert.match(s.briefHtml, /RE-REVIEW REQUIRED/, `${label}: brief must say re-review`);
    assert.match(s.briefHtml, new RegExp(human), `${label}: brief must name latest ${decision}`);
  }
}

function assertCurrentEverywhere(s, decision, label) {
  assert.equal(s.panel.approval?.decision, decision, label);
  assert.equal(s.panel.approvalIsCurrent, true, label);
  assert.equal(s.hubRow.approvalDecision, decision, label);
  assert.equal(s.hubRow.approvalIsCurrent, true, label);
  assert.equal(s.action.memoStatus, `HUMAN_REVIEWED_${decision}`, label);
  if (s.brief) {
    assert.equal(s.brief.approvalIsCurrent, true, label);
    assert.match(s.briefHtml, /HUMAN DECISION RECORDED \(CURRENT AT PUBLISH TIME\)/, label);
  }
}

function decisionRecordsFor(env, issueKey, fp) {
  return [...env.kvsStore.entries()].filter(
    ([k, v]) => k.startsWith(`decision:${issueKey}:`) && v?.approvedMemoFingerprint === fp
  );
}

const TWO_ROW_CUSTOM_JD = (rows) => `
  <h2>Medication Room Coordinator</h2>
  <p>Coordinate EHR medication checks and patient handoffs at the clinic.</p>
  <h2>Custom Competencies</h2>
  <table>
    <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
    <tbody>${rows.join('')}</tbody>
  </table>
`;
const BARCODE_ROW = '<tr><td>Barcode Review</td><td>Pharmacy Lead</td><td>Scans every medication barcode before administration</td></tr>';
const HANDOVER_ROW = '<tr><td>Handover Recall</td><td>Charge Nurse</td><td>Recalls all open tasks at shift handover</td></tr>';

// ============================================================================
// G3 (dev v2.7.0) — server trusted the client and kept old approvals current
// ============================================================================

test('AUD-G3-1: server rejects approvals without a memo, with an unknown decision, or with a non-boolean acknowledgement', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const noMemo = await decide('HOLD_MORE_EVIDENCE', 'fabricated-fingerprint');
    assert.equal(noMemo.ok, false);

    const memo = await analyze();
    const fp = memo.memo.evidenceFingerprint;
    const unknown = await decide('HIRE_IMMEDIATELY', fp, { acknowledgeUnresolvedFlags: false });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.invalidDecision, true);
    const stringAck = await decide('PROCEED_TO_OFFER', fp, { acknowledgeUnresolvedFlags: 'yes' });
    assert.equal(stringAck.ok, false);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 0);
    void env;
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3-2: re-analysis with new evidence after an approval shows re-review on all four surfaces', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const memo1 = await analyze();
    assert.equal((await decide('HOLD_MORE_EVIDENCE', memo1.memo.evidenceFingerprint)).ok, true);

    addComment(env, 'HIRE-1', {
      id: '71001',
      accountId: 'acct-ortiz',
      name: 'Elena Ortiz',
      text: 'Interviewer: Elena Ortiz\nEmpathetic Patient & Family Communication (4/4): De-escalated an anxious parent in 3 minutes.'
    });
    await analyze();
    assertStaleEverywhere(await readFourSurfaces(env), 'HOLD_MORE_EVIDENCE', 'AUD-G3-2');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3-3: two different concurrent decisions on one evidence version → exactly one recorded, the other rejected explicitly', async () => {
  setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    const [a, b] = await Promise.all([
      decide('HOLD_MORE_EVIDENCE', fp, { idempotencyKey: 'aud-g3-3-a' }),
      decide('FOLLOW_UP_INTERVIEW', fp, { idempotencyKey: 'aud-g3-3-b' })
    ]);
    assert.equal(a.ok !== b.ok, true);
    const loser = a.ok ? b : a;
    assert.equal(loser.alreadyDecidedForEvidence, true, 'loser must be told a decision already exists');
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1);
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3b (dev v3.0.0) — four extra flows
// ============================================================================

test('AUD-G3b-1: the same approver sending the identical request concurrently stores one decision', async () => {
  setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    const extra = { idempotencyKey: 'aud-g3b-1' };
    const [r1, r2] = await Promise.all([decide('HOLD_MORE_EVIDENCE', fp, extra), decide('HOLD_MORE_EVIDENCE', fp, extra)]);
    assert.equal(r1.ok && r2.ok, true);
    assert.equal(r1.approval.entryId, r2.approval.entryId);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1);
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3b-2: decision stored but the follow-up write fails; the identical retry reuses the first decision', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    env.setNextSetFault({ mode: '503_after', keyPrefix: 'decision' });
    const extra = { idempotencyKey: 'aud-g3b-2' };
    const first = await decide('FOLLOW_UP_INTERVIEW', fp, extra);
    assert.equal(first.ok, false);
    const retry = await decide('FOLLOW_UP_INTERVIEW', fp, extra);
    assert.equal(retry.ok, true);
    assert.equal(retry.idempotentReplay, true);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1);
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3b-3: a new general comment after approval (before re-analysis) makes every surface require re-review', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    assert.equal((await decide('PROCEED_TO_OFFER', fp)).ok, true);
    addComment(env, 'HIRE-1', {
      id: '71002',
      accountId: 'acct-bennett',
      name: 'Marcus Bennett',
      text: 'Reference call raised an unverified scheduling concern; please re-check before offer.'
    });
    assertStaleEverywhere(await readFourSurfaces(env), 'PROCEED_TO_OFFER', 'AUD-G3b-3');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3b-4: a v2 Jira-property-only decision stays visible and unmodified after the first new decision', async () => {
  const env = setup();
  const legacyProp = {
    decision: 'PROCEED_TO_OFFER',
    rationale: 'Fictional v2 property-only decision.',
    reviewerName: 'Fictional V2 Manager',
    approvedAt: '2026-11-27T03:10:00.000Z'
  };
  env.issueProperties.set('HIRE-1:interview-loop-approval', structuredClone(legacyProp));
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    const before = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(before.legacyUnverifiedApproval?.decision, 'PROCEED_TO_OFFER');
    assert.equal((await decide('HOLD_MORE_EVIDENCE', fp)).ok, true);
    const after = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(after.legacyUnverifiedApproval?.decision, 'PROCEED_TO_OFFER', 'legacy reference must survive');
    assert.equal(after.approval.decision, 'HOLD_MORE_EVIDENCE');
    assert.deepEqual(env.issueProperties.get('HIRE-1:interview-loop-approval'), legacyProp);
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3c (dev v3.1.0)
// ============================================================================

test('AUD-G3c-1: identical approval raced while the first decision write is delayed 450ms stores one decision', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    env.setNextSetFault({ mode: 'delay', ms: 450, keyPrefix: 'decision' });
    const extra = { idempotencyKey: 'aud-g3c-1' };
    const [r1, r2] = await Promise.all([decide('HOLD_MORE_EVIDENCE', fp, extra), decide('HOLD_MORE_EVIDENCE', fp, extra)]);
    assert.equal(r1.ok && r2.ok, true);
    assert.equal(r1.approval.entryId, r2.approval.entryId);
    assert.equal(decisionRecordsFor(env, 'HIRE-1', fp).length, 1);
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3c-2: legacy v2 approval property read returns 503 during the first new approval → legacy kept, error surfaced', async () => {
  const env = setup();
  const legacyProp = { decision: 'DO_NOT_PROCEED', approvedAt: '2026-11-26T00:00:00.000Z', reviewerName: 'Fictional V2 Manager' };
  env.issueProperties.set('HIRE-1:interview-loop-approval', structuredClone(legacyProp));
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    env.setFailNextPropertyGet503(true);
    const res = await decide('HOLD_MORE_EVIDENCE', fp);
    assert.equal(res.ok, true);
    assert.ok(res.legacyPropertyReadError, '503 must be surfaced, not treated as "no legacy decision"');
    assert.deepEqual(env.issueProperties.get('HIRE-1:interview-loop-approval'), legacyProp);
    const recovered = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(recovered.legacyUnverifiedApproval?.decision, 'DO_NOT_PROCEED');
    assert.equal(recovered.approval.decision, 'HOLD_MORE_EVIDENCE');
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3d (dev v3.2.0)
// ============================================================================

test('AUD-G3d-1: refreshing the kit from identical content keeps the fingerprint, so a different decision on it is rejected', async () => {
  setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp1 = (await analyze()).memo.evidenceFingerprint;
    assert.equal((await decide('HOLD_MORE_EVIDENCE', fp1)).ok, true);
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp2 = (await analyze()).memo.evidenceFingerprint;
    assert.equal(fp2, fp1);
    const other = await decide('DO_NOT_PROCEED', fp2);
    assert.equal(other.ok, false);
    assert.equal(other.alreadyDecidedForEvidence, true);
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3d-2: right after the fingerprint changes and list queries lag, the prior decision is still shown (re-review, not draft)', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    assert.equal((await decide('FOLLOW_UP_INTERVIEW', fp)).ok, true);
    addComment(env, 'HIRE-1', { id: '71003', accountId: 'acct-sato', name: 'Dr. Hannah Sato', text: 'Follow-up call scheduled for Friday.' });
    env.setStaleQueryDelay(true);
    assertStaleEverywhere(await readFourSurfaces(env, { publishBrief: false }), 'FOLLOW_UP_INTERVIEW', 'AUD-G3d-2');
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3e (dev v3.3.0)
// ============================================================================

test('AUD-G3e-1: changing a JD custom criterion (1 → 5 charts) invalidates the prior decision before and after kit refresh', async () => {
  const env = setup();
  const jd = TWO_ROW_CUSTOM_JD(['<tr><td>Sample Chart Audit</td><td>Clinical Lead</td><td>Review 1 sample chart per shift</td></tr>']);
  env.confluencePages.get('55501').body.storage.value = jd;
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    assert.equal((await decide('HOLD_MORE_EVIDENCE', fp)).ok, true);
    env.confluencePages.get('55501').body.storage.value = jd.replace('Review 1 sample chart', 'Review 5 sample charts');
    env.confluencePages.get('55501').version.number = 2;
    assertStaleEverywhere(await readFourSurfaces(env, { publishBrief: false }), 'HOLD_MORE_EVIDENCE', 'AUD-G3e-1 before refresh');
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    await analyze();
    assertStaleEverywhere(await readFourSurfaces(env), 'HOLD_MORE_EVIDENCE', 'AUD-G3e-1 after refresh');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3e-2: decision committed then 503; identical retry; new comment + list lag → decision visible everywhere and anonymizable', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    env.setNextSetFault({ mode: '503_after', keyPrefix: 'decision' });
    const extra = { idempotencyKey: 'aud-g3e-2' };
    assert.equal((await decide('HOLD_MORE_EVIDENCE', fp, extra)).ok, false);
    const retry = await decide('HOLD_MORE_EVIDENCE', fp, extra);
    assert.equal(retry.ok, true);
    assert.equal(retry.idempotentReplay, true);

    addComment(env, 'HIRE-1', { id: '71004', accountId: 'acct-ortiz', name: 'Elena Ortiz', text: 'Interviewer: Elena Ortiz\nAdded late debrief note.' });
    env.setStaleQueryDelay(true);
    const s = await readFourSurfaces(env, { publishBrief: false });
    assertStaleEverywhere(s, 'HOLD_MORE_EVIDENCE', 'AUD-G3e-2');
    assert.equal(s.panel.approvalHistory.length, 1);

    env.setPermissionProfile('admin');
    const cleanup = await panelResolvers.anonymizeApproverAccount({ payload: { targetAccountId: 'acct-hiring-mgr' }, context: ctx });
    assert.equal(cleanup.ok, true);
    assert.equal(cleanup.verificationStatus, 'CLEANED');
    assert.equal(cleanup.anonymizedRecordCount, 1);
    for (const [key, value] of env.kvsStore.entries()) {
      assert.doesNotMatch(JSON.stringify(value), /acct-hiring-mgr/, `${key} still holds the erased account`);
    }
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3e-3: a full KVS read outage fails explicitly on every decision surface and cleanup (never 0 records)', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    assert.equal((await decide('HOLD_MORE_EVIDENCE', fp)).ok, true);
    env.setPermissionProfile('admin');
    env.setFailKvsReads(true);
    const panel = await panelResolvers.getPanelState({ context: ctx });
    const action = await getInterviewKitAction({ issueKey: 'HIRE-1' }, ctx);
    const hub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    const cleanup = await panelResolvers.anonymizeApproverAccount({ payload: { targetAccountId: 'acct-hiring-mgr' }, context: ctx });
    assert.equal(panel.ok === false || panel.decisionReadStatus === 'UNAVAILABLE', true);
    assert.equal(action.success === false || action.memoStatus === 'DECISION_STATUS_UNAVAILABLE', true);
    const hubRow = hub.candidates?.find((c) => c.key === 'HIRE-1');
    assert.equal(hub.ok === false || hubRow?.decisionReadStatus === 'UNAVAILABLE', true);
    assert.equal(cleanup.verificationStatus, 'FAILED_UNAVAILABLE');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3e-4: feedback written as "Custom Competency #1 (3/4)" from a custom task scores exactly once on that custom competency', async () => {
  const env = setup();
  env.confluencePages.get('55501').body.storage.value = TWO_ROW_CUSTOM_JD([BARCODE_ROW]);
  env.jiraComments.set('HIRE-1', []);
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    addComment(env, 'HIRE-1', {
      id: '71005',
      accountId: 'acct-sato',
      name: 'Dr. Hannah Sato',
      text: 'Interviewer: Dr. Hannah Sato\nCustom Competency #1 (3/4): Walked through scanning 40 medication barcodes with zero misses.'
    });
    const memo = await analyze();
    const row = memo.memo.evidenceTable.find((r) => r.competencyName === 'Barcode Review');
    assert.equal(row.scoreCount, 1);
    assert.equal(row.averageScore, 3);
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3f (dev v3.4.0) — six high findings + one medium
// ============================================================================

test('AUD-G3f-1: offer → new comment → do-not-proceed → comment deleted: all four surfaces show the latest do-not-proceed, never the old offer', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp1 = (await analyze()).memo.evidenceFingerprint;
    assert.equal((await decide('PROCEED_TO_OFFER', fp1)).ok, true);

    addComment(env, 'HIRE-1', {
      id: '72001',
      accountId: 'acct-bennett',
      name: 'Marcus Bennett',
      text: 'Interviewer: Marcus Bennett\nReference check documented two missed medication logs in the last role.'
    });
    const fp2 = (await analyze()).memo.evidenceFingerprint;
    assert.notEqual(fp2, fp1);
    assert.equal((await decide('DO_NOT_PROCEED', fp2)).ok, true);

    removeComment(env, 'HIRE-1', '72001');
    const fp3 = (await analyze()).memo.evidenceFingerprint;
    assert.equal(fp3, fp1, 'evidence reverted to the offer-era fingerprint');

    assertStaleEverywhere(await readFourSurfaces(env), 'DO_NOT_PROCEED', 'AUD-G3f-1');

    // Re-review on the reverted evidence must be possible and becomes the new latest decision.
    const reReview = await decide('FOLLOW_UP_INTERVIEW', fp3);
    assert.equal(reReview.ok, true, `re-review decision rejected: ${reReview.error}`);
    assertCurrentEverywhere(await readFourSurfaces(env), 'FOLLOW_UP_INTERVIEW', 'AUD-G3f-1 after re-review');
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 3, 'history keeps all three decisions');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3f-2: after the JD criterion changes, Analyze alone cannot enable an approval on the stale kit; refresh makes kit and fingerprint agree', async () => {
  const env = setup();
  const jd = TWO_ROW_CUSTOM_JD(['<tr><td>Sample Chart Audit</td><td>Clinical Lead</td><td>Review 1 sample chart per shift</td></tr>']);
  env.confluencePages.get('55501').body.storage.value = jd;
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    await analyze();
    env.confluencePages.get('55501').body.storage.value = jd.replace('Review 1 sample chart', 'Review 5 sample charts');
    env.confluencePages.get('55501').version.number = 2;

    const staleKitMemo = await analyze();
    const blocked = await decide('PROCEED_TO_OFFER', staleKitMemo.memo.evidenceFingerprint);
    assert.equal(blocked.ok, false, 'approval on a kit built from the old JD must be refused');
    assert.equal(blocked.kitOutdated, true);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 0);
    const before = await readFourSurfaces(env, { publishBrief: false });
    assert.equal(before.panel.approvalIsCurrent, false);
    assert.equal(before.hubRow.approvalIsCurrent, false);
    assert.equal(before.action.approvalIsCurrent, false);

    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fresh = await analyze();
    const panelKit = (await panelResolvers.getPanelState({ context: ctx })).kit;
    const custom = panelKit.competencies.find((c) => c.isCustom);
    assert.match(custom.questions[0].lookFor, /5 sample charts/, 'reviewer must see the new criterion');
    assert.equal((await decide('PROCEED_TO_OFFER', fresh.memo.evidenceFingerprint)).ok, true);
    assertCurrentEverywhere(await readFourSurfaces(env), 'PROCEED_TO_OFFER', 'AUD-G3f-2 after refresh');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3f-3: decision committed then 503; new comment analyzed + list lag before retry → stale retry refused, decision still shown (never 0 / draft)', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp1 = (await analyze()).memo.evidenceFingerprint;
    env.setNextSetFault({ mode: '503_after', keyPrefix: 'decision' });
    const extra = { idempotencyKey: 'aud-g3f-3' };
    assert.equal((await decide('HOLD_MORE_EVIDENCE', fp1, extra)).ok, false);

    addComment(env, 'HIRE-1', { id: '72002', accountId: 'acct-ortiz', name: 'Elena Ortiz', text: 'Interviewer: Elena Ortiz\nLate panel note.' });
    await analyze();
    env.setStaleQueryDelay(true);
    const staleRetry = await decide('HOLD_MORE_EVIDENCE', fp1, extra);
    assert.equal(staleRetry.ok, false);
    assert.equal(staleRetry.staleMemo, true);

    const s = await readFourSurfaces(env);
    assertStaleEverywhere(s, 'HOLD_MORE_EVIDENCE', 'AUD-G3f-3');
    assert.equal(s.panel.decisionReadStatus, 'OK');
    assert.equal(s.panel.approvalHistory.length, 1);
    assert.equal(s.hubRow.approvalHistoryCount, 1);

    env.setPermissionProfile('admin');
    const cleanup = await panelResolvers.anonymizeApproverAccount({ payload: { targetAccountId: 'acct-hiring-mgr' }, context: ctx });
    assert.equal(cleanup.verificationStatus, 'CLEANED');
    assert.equal(cleanup.anonymizedRecordCount, 1);
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3f-3b: when decision records cannot be read, every surface says UNAVAILABLE and nothing is published or recorded as if 0 decisions existed', async () => {
  const env = setup();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    assert.equal((await decide('HOLD_MORE_EVIDENCE', fp)).ok, true);
    env.setFailKvsReadPrefixes(['decision', 'latest-decision', 'approval']);

    const panel = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(panel.decisionReadStatus, 'UNAVAILABLE');
    assert.equal(panel.approvalIsCurrent, false);
    const hub = await hubResolvers.getProjectHubState({ payload: {}, context: hubCtx });
    const row = hub.candidates.find((c) => c.key === 'HIRE-1');
    assert.equal(row.decisionReadStatus, 'UNAVAILABLE');
    assert.equal(row.approvalDecision, null);
    assert.equal(
      hub.kpis.decisionUnavailableCount,
      hub.candidates.filter((c) => c.decisionReadStatus === 'UNAVAILABLE').length,
      'unreadable rows are reported as unavailable, not as "no decision"'
    );
    assert.ok(hub.kpis.decisionUnavailableCount >= 1);
    const action = await getInterviewKitAction({ issueKey: 'HIRE-1' }, ctx);
    assert.equal(action.memoStatus, 'DECISION_STATUS_UNAVAILABLE');
    const brief = await panelResolvers.publishDecisionBriefToConfluence({ payload: { spaceId: '100' }, context: ctx });
    assert.equal(brief.ok, false);
    assert.equal(brief.decisionStatusUnavailable, true);

    // New evidence arrives during the outage: recording must be refused BEFORE anything is written.
    addComment(env, 'HIRE-1', { id: '72010', accountId: 'acct-ortiz', name: 'Elena Ortiz', text: 'Interviewer: Elena Ortiz\nOutage-time note.' });
    const fp2 = (await analyze()).memo.evidenceFingerprint;
    const record = await decide('FOLLOW_UP_INTERVIEW', fp2);
    assert.equal(record.ok, false, 'must not record while the latest decision is unknown');
    env.setFailKvsReadPrefixes([]);
    assert.equal((await loadApprovalHistory('HIRE-1')).length, 1, 'refused request must not leave a half-written decision');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3f-4: swapping or deleting JD custom rows never moves an existing score to another competency', async () => {
  const env = setup();
  env.confluencePages.get('55501').body.storage.value = TWO_ROW_CUSTOM_JD([BARCODE_ROW, HANDOVER_ROW]);
  env.jiraComments.set('HIRE-1', []);
  try {
    const built = await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const barcode = built.kit.competencies.find((c) => c.name === 'Barcode Review');
    const fb = await panelResolvers.submitStructuredFeedback({
      payload: {
        interviewerName: 'Dr. Hannah Sato',
        competencyId: barcode.id,
        competencyName: barcode.name,
        score: 3,
        evidence: 'Walked through scanning 40 medication barcodes with zero misses.'
      },
      context: ctx
    });
    assert.equal(fb.ok, true);
    assert.doesNotMatch(JSON.stringify(env.jiraComments.get('HIRE-1')), /Barcode Review/, 'custom title stays out of Jira');
    // A legacy comment that only carries the positional number (written before the swap).
    addComment(env, 'HIRE-1', {
      id: '72003',
      accountId: 'acct-bennett',
      name: 'Marcus Bennett',
      text: 'Interviewer: Marcus Bennett\nCustom Competency #1 (2/4): Described checking 12 medication barcodes against the MAR.'
    });

    env.confluencePages.get('55501').body.storage.value = TWO_ROW_CUSTOM_JD([HANDOVER_ROW, BARCODE_ROW]);
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const swapped = (await analyze()).memo;
    const swappedBarcode = swapped.evidenceTable.find((r) => r.competencyName === 'Barcode Review');
    const swappedHandover = swapped.evidenceTable.find((r) => r.competencyName === 'Handover Recall');
    assert.equal(swappedHandover.scoreCount, 0, 'no score may move onto Handover Recall');
    assert.equal(swappedBarcode.scoreCount, 1);
    assert.equal(swappedBarcode.averageScore, 3);
    assert.equal(swapped.unresolvedCompetencyReferences.length, 1, 'number-only legacy reference must be flagged for re-review');

    env.confluencePages.get('55501').body.storage.value = TWO_ROW_CUSTOM_JD([HANDOVER_ROW]);
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const removed = (await analyze()).memo;
    assert.equal(removed.evidenceTable.find((r) => r.competencyName === 'Handover Recall').scoreCount, 0);
    assert.equal(removed.unresolvedCompetencyReferences.length, 2);
    assert.ok(removed.concernsAndGaps.some((c) => /could not be matched/i.test(c)));
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3f-5: zero JD prose, schedule names, title-derived IDs, or (internationalized) emails anywhere in KVS — including after admin cleanup of older copies', async () => {
  const env = setup();
  env.confluencePages.get('55501').body.storage.value = `
    <h2>Clinic Records Coordinator</h2>
    <p>Coverage required weekends alongside Mina Fictionperson; on-call rotation for EHR records.</p>
    <p>Questions: 김민지@예시.테스트</p>
    <h2>Custom Competencies</h2>
    <table>
      <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
      <tbody><tr><td>Synthetic Cobalt Records</td><td>Records Lead</td><td>Reconciles 5 cobalt record batches with Mina Fictionperson before each handoff</td></tr></tbody>
    </table>`;
  // A v3.4-era decision copy whose rationale kept an internationalized address (ASCII-only redaction).
  env.kvsStore.set('decision:HIRE-1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', {
    schemaVersion: 4,
    entryId: 'dec-aaaaaaaaaaaa-old001',
    issueKey: 'HIRE-1',
    decision: 'HOLD_MORE_EVIDENCE',
    rationale: 'Older hold; confirm with 박서준@example.test before offer.',
    approverAccountId: 'acct-old-approver',
    approvedAt: '2026-11-28T00:00:00.000Z',
    approvedMemoFingerprint: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    trustLevel: 'VERIFIED_ATOMIC_KVS'
  });
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    await panelResolvers.createInterviewerSubtasks({ context: ctx });
    const fp = (await analyze()).memo.evidenceFingerprint;
    const rec = await panelResolvers.recordHumanApproval({
      payload: {
        decision: 'HOLD_MORE_EVIDENCE',
        rationale: 'Hold until the reference call; reach 김민지@예시.테스트 or ｍinji.kim＠example.test for scheduling.',
        expectedMemoFingerprint: fp
      },
      context: ctx
    });
    assert.equal(rec.ok, true, rec.error);

    env.setPermissionProfile('admin');
    const cleanup = await panelResolvers.anonymizeApproverAccount({ payload: { targetAccountId: 'acct-old-approver' }, context: ctx });
    assert.equal(cleanup.ok, true);

    for (const [key, value] of env.kvsStore.entries()) {
      const json = JSON.stringify(value);
      assert.doesNotMatch(json, ANY_EMAIL_RE, `${key} holds an email address`);
      assert.doesNotMatch(json, /Mina Fictionperson/, `${key} holds a person name copied from the JD`);
      assert.doesNotMatch(json, /Reconciles 5 cobalt/i, `${key} holds JD criteria prose`);
      assert.doesNotMatch(json, /synthetic-cobalt-records/i, `${key} holds an ID derived from the custom title`);
      if (key !== 'kit:HIRE-1') {
        assert.doesNotMatch(json, /Synthetic Cobalt Records/, `${key} copies the custom competency title`);
      }
    }
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3f-6: the default role title offered by the Confluence action never copies a restricted JD title into Jira', async () => {
  const env = setup();
  env.confluencePages.get('55501').title = 'Job Description: CONFIDENTIAL_ROLE_TITLE_X';
  const cctx = { accountId: 'acct-hiring-mgr', extension: { content: { id: '55501' } } };
  try {
    const state = await confluenceActionResolvers.getConfluenceActionState({ context: cctx });
    assert.equal(state.ok, true);
    assert.doesNotMatch(state.preview.roleTitle, /CONFIDENTIAL_ROLE_TITLE_X/, 'client default must not be the JD title');
    for (const roleTitle of [state.preview.roleTitle, '', 'CONFIDENTIAL_ROLE_TITLE_X', 'Job Description: CONFIDENTIAL_ROLE_TITLE_X']) {
      const created = await confluenceActionResolvers.createCandidateFromJd({
        payload: { projectKey: 'HIRE', candidateName: 'Alex Fictional', roleTitle, createSubtasks: false },
        context: cctx
      });
      assert.equal(created.ok, true, created.error);
      const issue = env.jiraIssues.get(created.issueKey);
      assert.doesNotMatch(issue.fields.summary, /CONFIDENTIAL_ROLE_TITLE_X/, `summary copied the title (input "${roleTitle}")`);
      assert.doesNotMatch(JSON.stringify(issue.fields.description), /CONFIDENTIAL_ROLE_TITLE_X/, `description copied the title (input "${roleTitle}")`);
    }
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3f-7: two different accounts with the same display name are two interviewers (2/4 vs 4/4 → calibration gap); one account editing is one', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Clinic Coordinator',
    jdText: DEMO_DATASET.confluencePage.htmlBody,
    issueKey: 'HIRE-9'
  });
  const comp = kit.competencies.find((c) => !c.isCustom);
  const line = (score) => `Interviewer: Kim Minji\n${comp.name} (${score}/4): Walked through 3 concrete patient check-in examples step by step.`;
  const twoPeople = analyzeInterviewerFeedback({
    kit,
    comments: [
      { id: 'c1', authorAccountId: 'acct-kim-a', authorName: 'Kim Minji', bodyText: line(2) },
      { id: 'c2', authorAccountId: 'acct-kim-b', authorName: 'Kim Minji', bodyText: line(4) }
    ],
    issueKey: 'HIRE-9'
  });
  const row = twoPeople.evidenceTable.find((r) => r.competencyId === comp.id);
  assert.equal(row.scoreCount, 2);
  assert.equal(twoPeople.calibrationGaps.filter((g) => g.competencyId === comp.id).length, 1);

  const onePersonEdit = analyzeInterviewerFeedback({
    kit,
    comments: [
      { id: 'c1', authorAccountId: 'acct-kim-a', authorName: 'Kim Minji', bodyText: line(2) },
      { id: 'c2', authorAccountId: 'acct-kim-a', authorName: 'Kim Minji', bodyText: line(3) }
    ],
    issueKey: 'HIRE-9'
  });
  const editRow = onePersonEdit.evidenceTable.find((r) => r.competencyId === comp.id);
  assert.equal(editRow.scoreCount, 1);
  assert.equal(editRow.averageScore, 3);
});

test('AUD-G3f-8: a failed panel/hub reload clears the previously rendered decision state instead of keeping stale badges or zero KPIs', async () => {
  const { applyLoadResult } = await import('../src/frontend/loadResult.js');
  const failed = applyLoadResult({ ok: false, error: 'Permission denied' }, 'fallback');
  assert.equal(failed.state, null);
  assert.equal(failed.errorMsg, 'Permission denied');
  const ok = applyLoadResult({ ok: true, approval: { decision: 'HOLD_MORE_EVIDENCE' } }, 'fallback');
  assert.equal(ok.state.approval.decision, 'HOLD_MORE_EVIDENCE');
  assert.equal(ok.errorMsg, null);
  const panelSrc = fs.readFileSync(new URL('../src/frontend/index.jsx', import.meta.url), 'utf8');
  const hubSrc = fs.readFileSync(new URL('../src/frontend/projectHub.jsx', import.meta.url), 'utf8');
  assert.match(panelSrc, /applyLoadResult\(/);
  assert.match(hubSrc, /applyLoadResult\(/);
  assert.doesNotMatch(hubSrc, /state\?\.kpis \|\| \{/, 'hub must not substitute zero KPIs when loading failed');
});

test('AUD-G3f-v2: opening production v2.0.0 data leaves kit/memo/approval/property untouched and shows the legacy decision as unverified', async () => {
  const env = setup();
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/v2-production-hire1.json', import.meta.url), 'utf8'));
  for (const [k, v] of Object.entries(fixture.kvs)) env.kvsStore.set(k, structuredClone(v));
  for (const [k, v] of Object.entries(fixture.issueProperties)) env.issueProperties.set(k, structuredClone(v));
  try {
    const panel = await panelResolvers.getPanelState({ context: ctx });
    assert.equal(panel.ok, true, panel.error);
    for (const [k, v] of Object.entries(fixture.kvs)) assert.deepEqual(env.kvsStore.get(k), v, `${k} changed`);
    for (const [k, v] of Object.entries(fixture.issueProperties)) assert.deepEqual(env.issueProperties.get(k), v, `${k} changed`);
    assert.equal(panel.approval?.decision, 'HOLD_MORE_EVIDENCE');
    assert.equal(panel.approval?.trustLevel, 'LEGACY_PRE_V3_KVS');
    assert.equal(panel.approvalIsCurrent, false);
    assert.equal(panel.legacyUnverifiedApproval?.source, 'legacy-v2-jira-property-readonly');
    assert.equal(panel.memo, null);
  } finally {
    resetAtlassianClients();
  }
});

// ============================================================================
// G3g (dev v3.5.0) — non-blocking hardening probes A, B, C and wording D
// ============================================================================

test('AUD-G3g-A: an approval backed by a number-only reference goes stale when a row swap and swap-back make that number ambiguous', async () => {
  const env = setup();
  env.confluencePages.get('55501').body.storage.value = TWO_ROW_CUSTOM_JD([BARCODE_ROW, HANDOVER_ROW]);
  env.jiraComments.set('HIRE-1', []);
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    addComment(env, 'HIRE-1', {
      id: '73001',
      accountId: 'acct-sato',
      name: 'Dr. Hannah Sato',
      text: 'Interviewer: Dr. Hannah Sato\nCustom Competency #1 (3/4): Walked through scanning 40 medication barcodes with zero misses.'
    });
    const before = await analyze();
    assert.equal(before.memo.evidenceTable.find((r) => r.competencyName === 'Barcode Review').scoreCount, 1);
    assert.equal((await decide('HOLD_MORE_EVIDENCE', before.memo.evidenceFingerprint)).ok, true);

    // [A,B] -> [B,A] -> [A,B] with no decision in between: kit content is back, but #1 is now ambiguous.
    env.confluencePages.get('55501').body.storage.value = TWO_ROW_CUSTOM_JD([HANDOVER_ROW, BARCODE_ROW]);
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    env.confluencePages.get('55501').body.storage.value = TWO_ROW_CUSTOM_JD([BARCODE_ROW, HANDOVER_ROW]);
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });
    const after = await analyze();
    assert.equal(after.memo.evidenceTable.find((r) => r.competencyName === 'Barcode Review').scoreCount, 0);
    assert.equal(after.memo.unresolvedCompetencyReferences.length, 1);
    assert.notEqual(after.memo.evidenceFingerprint, before.memo.evidenceFingerprint, 'scoring basis changed, so the fingerprint must too');
    assertStaleEverywhere(await readFourSurfaces(env, { publishBrief: false }), 'HOLD_MORE_EVIDENCE', 'AUD-G3g-A');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3g-A2: a decision recorded by v3.5.0 on an ordinary kit (no ambiguous numbers) stays current after the v3.5.1 fingerprint change', async () => {
  const env = setup();
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/v350-hire1-decision.json', import.meta.url), 'utf8'));
  for (const [k, v] of Object.entries(fixture.kvs)) env.kvsStore.set(k, structuredClone(v));
  try {
    const s = await readFourSurfaces(env);
    assert.equal(s.panel.liveEvidenceFingerprint, fixture.evidenceFingerprint, 'ordinary-kit fingerprint must equal the v3.5.0 value');
    assertCurrentEverywhere(s, 'HOLD_MORE_EVIDENCE', 'AUD-G3g-A2');
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3g-B: a number-only reference to a position that does not exist is unresolved, never keyword-matched onto another competency', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Medication Room Coordinator',
    jdText: TWO_ROW_CUSTOM_JD([BARCODE_ROW]),
    sourceType: 'confluence-page',
    sourceRef: '55501',
    issueKey: 'HIRE-9'
  });
  assert.equal(kit.competencies.filter((c) => c.isCustom).length, 1);
  const memo = analyzeInterviewerFeedback({
    kit,
    comments: [
      {
        id: 'c1',
        authorAccountId: 'acct-a',
        authorName: 'Panelist A',
        bodyText: 'Interviewer: Panelist A\nCustom Competency #2 (3/4): Walked through checking 40 medication barcodes and EHR handoff schedule notes step by step.'
      },
      {
        id: 'c2',
        authorAccountId: 'acct-b',
        authorName: 'Panelist B',
        bodyText: 'Interviewer: Panelist B\nCompetency #9 (2/4): Described verifying 12 patient wristbands against the EHR appointment schedule.'
      }
    ],
    issueKey: 'HIRE-9'
  });
  assert.equal(memo.evidenceTable.reduce((sum, r) => sum + r.scoreCount, 0), 0, 'no competency may receive these scores');
  assert.deepEqual(
    memo.unresolvedCompetencyReferences.map((r) => r.reference).sort(),
    ['Competency #9', 'Custom Competency #2']
  );
});

test('AUD-G3g-C: project privacy cleanup reports CLEANED (with totals) when it only scrubbed old rationale emails or legacy task ids', async () => {
  const env = setup();
  const oldFp = 'b'.repeat(64);
  env.kvsStore.set(`decision:HIRE-1:${oldFp}`, {
    schemaVersion: 4,
    entryId: 'dec-bbbbbbbbbbbb-old002',
    issueKey: 'HIRE-1',
    decision: 'HOLD_MORE_EVIDENCE',
    rationale: 'Older hold; confirm with 박서준@example.test first.',
    approverAccountId: 'acct-someone-else',
    approvedAt: '2026-11-28T00:00:00.000Z',
    approvedMemoFingerprint: oldFp,
    trustLevel: 'VERIFIED_ATOMIC_KVS'
  });
  env.kvsStore.set('subtasks:HIRE-2', [
    { competencyId: 'custom-synthetic-cobalt-records', issueKey: 'HIRE-9', mode: 'subtask', linkedOk: true, createdAt: '2026-11-28T00:00:00.000Z' }
  ]);
  env.setPermissionProfile('admin');
  try {
    const res = await hubResolvers.runProjectPrivacyCleanup({
      payload: { targetAccountId: 'acct-not-present', purgeLegacyMemos: false },
      context: hubCtx
    });
    assert.equal(res.ok, true);
    assert.equal(res.totalAnonymizedRecords, 0);
    assert.equal(res.totalLegacyMemosPurged, 0);
    assert.equal(res.totalRationaleEmailsScrubbed, 1);
    assert.equal(res.totalLegacyTaskIdsNormalized, 1);
    assert.deepEqual([...res.affectedIssueKeys].sort(), ['HIRE-1', 'HIRE-2']);
    assert.equal(res.verificationStatus, 'CLEANED');
    assert.doesNotMatch(JSON.stringify(env.kvsStore.get(`decision:HIRE-1:${oldFp}`)), ANY_EMAIL_RE);
    assert.doesNotMatch(JSON.stringify(env.kvsStore.get('subtasks:HIRE-2')), /synthetic-cobalt-records/);
  } finally {
    resetAtlassianClients();
  }
});

test('AUD-G3g-D: skill/README/UI wording matches v3.5 storage, and the hub subtitle is not drawn without loaded state', () => {
  const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
  assert.doesNotMatch(read('../SKILL.md'), /Jira issue property `interview-loop-kit`/, 'kits are stored in @forge/kvs only since v3.2');
  assert.doesNotMatch(read('../README.md'), /`Custom Competency #N`\)|`Custom Competency #N \(score\/4\)`/, 'README must show the [CC-XXXXXXXX] reference');
  assert.doesNotMatch(read('../src/frontend/index.jsx'), /Never modified by v3\.4/);
  const hub = read('../src/frontend/projectHub.jsx');
  const subtitle = hub.indexOf('Scanned latest');
  assert.ok(subtitle > 0);
  assert.match(hub.slice(Math.max(0, subtitle - 120), subtitle), /\{state \? \(/, 'scan subtitle must render only when state exists');
});

test('AUD-REVERT-PARITY: #revert sandbox proof matches readFourSurfaces (panel, Hub, Get, Brief) 4/4 with zero Offer resurrection', async () => {
  const env = setup();
  const revert = buildRevertProof();
  try {
    await panelResolvers.buildKit({ payload: { confluencePageId: '55501' }, context: ctx });

    // Step 1: Offer on fingerprint A
    const fp1 = (await analyze()).memo.evidenceFingerprint;
    assert.equal(fp1.slice(0, 16), revert.fingerprints.a);
    assert.equal((await decide('PROCEED_TO_OFFER', fp1)).ok, true);
    const s1 = await readFourSurfaces(env);
    assertCurrentEverywhere(s1, 'PROCEED_TO_OFFER', 'AUD-REVERT step 1');
    assert.equal(revert.states.step1Offer.latestDecision, s1.panel.approval.decision);
    assert.equal(revert.states.step1Offer.approvalIsCurrent, s1.panel.approvalIsCurrent);
    assert.equal(revert.states.step1Offer.historyCount, (await loadApprovalHistory('HIRE-1')).length);

    // Step 2: New comment added -> human Do Not Proceed on fingerprint B
    addComment(env, 'HIRE-1', {
      id: '72001',
      accountId: 'acct-bennett',
      name: 'Marcus Bennett',
      text: 'Interviewer: Marcus Bennett\nReference check documented two missed medication logs in the last role.'
    });
    const fp2 = (await analyze()).memo.evidenceFingerprint;
    assert.notEqual(fp2, fp1);
    assert.equal(fp2.slice(0, 16), revert.fingerprints.b);
    assert.equal((await decide('DO_NOT_PROCEED', fp2)).ok, true);
    const s2 = await readFourSurfaces(env);
    assertCurrentEverywhere(s2, 'DO_NOT_PROCEED', 'AUD-REVERT step 2');
    assert.equal(revert.states.step2DoNotProceed.latestDecision, s2.hubRow.approvalDecision);
    assert.equal(revert.states.step2DoNotProceed.approvalIsCurrent, s2.hubRow.approvalIsCurrent);
    assert.equal(revert.states.step2DoNotProceed.historyCount, (await loadApprovalHistory('HIRE-1')).length);

    // Delete the new comment -> evidence reverts to A, latest B stays STALE on all 4 surfaces (0 Offer resurrection)
    removeComment(env, 'HIRE-1', '72001');
    const fp3 = (await analyze()).memo.evidenceFingerprint;
    assert.equal(fp3, fp1);
    assert.equal(revert.fingerprints.revertedMatchesA, true);
    const s3 = await readFourSurfaces(env);
    assertStaleEverywhere(s3, 'DO_NOT_PROCEED', 'AUD-REVERT after delete');
    const delState = revert.states.afterDeleteComment;
    assert.equal(delState.liveFp, revert.fingerprints.a);
    assert.equal(delState.latestFp, revert.fingerprints.b);
    assert.equal(delState.latestSeq, 2);
    assert.equal(delState.latestDecision, 'DO_NOT_PROCEED');
    assert.notEqual(delState.latestDecision, 'PROCEED_TO_OFFER');
    assert.equal(delState.decisionStatus, 'STALE');
    assert.equal(delState.staleReason, 'EVIDENCE_CHANGED');
    assert.equal(delState.approvalIsCurrent, false);
    assert.equal(delState.historyCount, 2);
    assert.equal(s3.panel.approval.decision, delState.latestDecision);
    assert.equal(s3.hubRow.approvalDecision, delState.latestDecision);
    assert.equal(s3.action.humanApproval.decision, delState.latestDecision);
    assert.equal(s3.brief.approvalIsCurrent, delState.approvalIsCurrent);

    // Human re-review -> Follow-up Interview becomes slot #3 CURRENT on all 4 surfaces
    assert.equal((await decide('FOLLOW_UP_INTERVIEW', fp3)).ok, true);
    const s4 = await readFourSurfaces(env);
    assertCurrentEverywhere(s4, 'FOLLOW_UP_INTERVIEW', 'AUD-REVERT after re-review');
    const reState = revert.states.afterReReview.FOLLOW_UP_INTERVIEW;
    assert.equal(reState.latestSeq, 3);
    assert.equal(reState.latestDecision, 'FOLLOW_UP_INTERVIEW');
    assert.equal(reState.decisionStatus, 'CURRENT');
    assert.equal(reState.approvalIsCurrent, true);
    assert.equal(reState.historyCount, 3);
    assert.equal(reState.historyCount, (await loadApprovalHistory('HIRE-1')).length);
    assert.equal(s4.panel.approval.decision, reState.latestDecision);
    assert.equal(s4.hubRow.approvalDecision, reState.latestDecision);
    assert.equal(s4.action.humanApproval.decision, reState.latestDecision);
    assert.equal(s4.brief.approvalIsCurrent, reState.approvalIsCurrent);
  } finally {
    resetAtlassianClients();
  }
});
