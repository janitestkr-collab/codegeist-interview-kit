// Materialize the complete finite set of fictional edits with the real Forge domain code.
// No Jira data, secrets, server, bundler or Node crypto shim in the browser.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { DEMO_DATASET } from '../src/domain/demoSeedData.js';
import { generateInterviewKit, toStoredKit } from '../src/domain/kitEngine.js';
import { screenInterviewQuestion } from '../src/domain/biasGuard.js';
import { analyzeInterviewerFeedback, evaluateDraftCommentPublishGate } from '../src/domain/feedbackEngine.js';
import { orderDecisionHistory, deriveDecisionView } from '../src/domain/decisionModel.js';

const jd = DEMO_DATASET.confluencePage;
const kit = generateInterviewKit({
  roleTitle: 'Clinic Operations & Family Care Coordinator',
  sourceType: 'confluence-page', sourceRef: 'sample-jd', sourceTitle: jd.title, jdText: jd.htmlBody
});

// Each edit is a concrete fictional change to the source, never a forced readiness flag.
const additions = [
  'Rebuilt the appointment list and corrected two double bookings.',
  'Explained a 20-minute delay to a parent and called back with a new appointment time.',
  'Documented 12 pending callbacks and verified the handoff with the next coordinator.'
];

export function buildRevertProof() {
  const revertKit = toStoredKit(generateInterviewKit({
    roleTitle: jd.title,
    sourceType: 'confluence-page',
    sourceRef: '55501',
    sourceTitle: jd.title,
    jdText: jd.htmlBody,
    issueKey: 'HIRE-1'
  }));
  const spec = DEMO_DATASET.candidates[0];
  const baseComments = spec.comments.map((bodyText, idx) => ({
    id: '3000' + (idx + 1),
    authorAccountId: 'acct-' + (idx + 1),
    bodyText
  }));
  const addedComment = {
    id: '72001',
    authorAccountId: 'acct-bennett',
    bodyText: 'Interviewer: Marcus Bennett\nReference check documented two missed medication logs in the last role.'
  };
  const withComment = [...baseComments, addedComment];
  const afterDelete = [...baseComments];

  const analyzeRevert = (comments) => analyzeInterviewerFeedback({
    kit: revertKit,
    issueKey: 'HIRE-1',
    candidateName: spec.summary,
    comments
  });

  const fp1 = analyzeRevert(baseComments).evidenceFingerprint;
  const fp2 = analyzeRevert(withComment).evidenceFingerprint;
  const fp3 = analyzeRevert(afterDelete).evidenceFingerprint;
  if (fp1.length !== 64 || fp2.length !== 64 || fp2 === fp1 || fp3 !== fp1) {
    throw new Error('Revert proof fingerprint invariant failed');
  }

  const snapshot = (history, liveEvidenceFingerprint, commentCount) => {
    const ordered = orderDecisionHistory(history);
    const latest = ordered.at(-1) || null;
    const view = deriveDecisionView({
      latestDecision: latest,
      liveEvidenceFingerprint,
      kitOutdated: false,
      readStatus: 'OK'
    });
    return {
      liveFp: liveEvidenceFingerprint.slice(0, 16),
      commentCount,
      latestSeq: latest ? latest.logSeq : 0,
      latestDecision: latest ? latest.decision : null,
      latestFp: latest ? latest.approvedMemoFingerprint.slice(0, 16) : null,
      decisionStatus: view.decisionStatus,
      staleReason: view.staleReason,
      approvalIsCurrent: view.approvalIsCurrent,
      historyCount: ordered.length,
      log: ordered.map((item) => ({
        seq: item.logSeq,
        decision: item.decision,
        fp: item.approvedMemoFingerprint.slice(0, 16)
      }))
    };
  };

  const rec1 = { logSeq: 1, decision: 'PROCEED_TO_OFFER', approvedMemoFingerprint: fp1 };
  const rec2 = { logSeq: 2, decision: 'DO_NOT_PROCEED', approvedMemoFingerprint: fp2 };

  return {
    issueKey: 'HIRE-1',
    fingerprints: {
      a: fp1.slice(0, 16),
      b: fp2.slice(0, 16),
      revertedMatchesA: fp3 === fp1
    },
    states: {
      step1Offer: snapshot([rec1], fp1, baseComments.length),
      step2DoNotProceed: snapshot([rec1, rec2], fp2, withComment.length),
      afterDeleteComment: snapshot([rec1, rec2], fp3, afterDelete.length),
      afterReReview: {
        FOLLOW_UP_INTERVIEW: snapshot([rec1, rec2, { logSeq: 3, decision: 'FOLLOW_UP_INTERVIEW', approvedMemoFingerprint: fp3 }], fp3, afterDelete.length),
        HOLD_MORE_EVIDENCE: snapshot([rec1, rec2, { logSeq: 3, decision: 'HOLD_MORE_EVIDENCE', approvedMemoFingerprint: fp3 }], fp3, afterDelete.length),
        DO_NOT_PROCEED: snapshot([rec1, rec2, { logSeq: 3, decision: 'DO_NOT_PROCEED', approvedMemoFingerprint: fp3 }], fp3, afterDelete.length)
      }
    }
  };
}

export function buildSandbox() {
  const candidates = DEMO_DATASET.candidates.map((spec, index) => {
    const issueKey = 'HIRE-' + (index + 1);
    const analyze = bodies => analyzeInterviewerFeedback({
      kit, issueKey, candidateName: spec.summary,
      comments: bodies.map((bodyText, i) => ({ id: String(i + 1), authorAccountId: 'sample', bodyText }))
    });
    const initial = analyze(spec.comments);
    const missing = initial.missingScores[0].competencyName;
    const safety = initial.evidenceTable.find(row => row.competencyId === 'safety-hygiene-compliance');
    const hasGap = initial.calibrationGaps.length > 0;
    const flagged = initial.biasRiskFlags.length > 0;
    const versions = [];
    // The three independent bits model a fourth score, a safety split and a corrected note.
    for (let key = 0; key < (flagged ? 8 : 4); key++) {
      const bodies = [...spec.comments];
      if (key & 1) {
        bodies.push(spec.comments[0].split('\n')[0] + '\n' + missing + ' (3/4): ' + additions[index]);
      }
      if (hasGap && !(key & 2)) {
        bodies[0] = bodies[0].replace('(2/4)', '(3/4)');
      } else if (!hasGap && (key & 2)) {
        const score = safety.scores[0].score - 2;
        bodies.push(spec.comments[1].split('\n')[0] + '\n' + safety.competencyName + ' (' + score + '/4): Reviewed the checklist and identified two missed checks.');
      }
      if (key & 4) bodies[1] = bodies[1].replace(/^Concern: .*$/m, 'Confirmed availability for the published opening shift.');
      const memo = analyze(bodies);
      const { allowed } = evaluateDraftCommentPublishGate({
        kit, memo, memoMeta: { evidenceFingerprint: memo.evidenceFingerprint },
        reviewedMemoFingerprint: memo.evidenceFingerprint
      });
      const row = memo.evidenceTable.find(item => item.competencyId === safety.competencyId);
      versions.push({
        scores: row.scores.map(s => s.score), missing: memo.missingScores.length,
        gaps: memo.calibrationGaps.length, flags: memo.biasRiskFlags.length,
        advisory: memo.vagueJudgementFlags.length, ready: allowed,
        version: memo.evidenceFingerprint.slice(0, 16), draft: memo.markdownDraft
      });
    }
    return {
      name: spec.summary.split(' — ')[0].replace('Candidate: ', ''), issueKey,
      missing, addition: additions[index], initial: hasGap ? 2 : 0, versions
    };
  });
  return { candidates, guardrails: kit.doNotAsk, revert: buildRevertProof() };
}

export function sandboxSource() {
  const data = JSON.stringify(buildSandbox()).replaceAll('<', '\\u003c');
  return [
    '<!-- Generated by node scripts/build-sandbox.mjs -->',
    '<script id="sandbox-data" type="application/json">' + data + '</script>',
    '<script>' + screenInterviewQuestion.toString() + '</script>',
    '<!-- End generated sandbox -->'
  ].join('\n');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const file = new URL('../docs/index.html', import.meta.url);
  const html = readFileSync(file, 'utf8');
  const slot = /<!-- Generated by node scripts\/build-sandbox\.mjs -->[\s\S]*?<!-- End generated sandbox -->/;
  if (!slot.test(html)) throw new Error('Missing sandbox data slot');
  writeFileSync(file, html.replace(slot, sandboxSource));
}
