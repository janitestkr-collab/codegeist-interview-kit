import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPETENCY_CATALOG,
  generateInterviewKit,
  parseCustomCompetencies,
  stripMarkupToText
} from '../src/domain/kitEngine.js';
import {
  analyzeInterviewerFeedback,
  computeEvidenceFingerprint,
  evaluateApprovalGovernanceGate,
  isAppGeneratedComment,
  isApprovalCurrentForMemo,
  MEMO_COMMENT_MARKER
} from '../src/domain/feedbackEngine.js';
import {
  escapeXml,
  buildAppPageOwnershipMarker,
  buildInterviewKitConfluenceHtml,
  buildDecisionBriefConfluenceHtml,
  buildSubtaskDescription
} from '../src/domain/confluenceFormatter.js';

const CLINIC_JD_HTML = `
<h2>Oakridge Pediatric Clinic — Clinic Operations &amp; Family Care Coordinator</h2>
<ul>
  <li>Manage front-desk patient check-in, appointment scheduling, and EHR chart accuracy.</li>
  <li>Communicate empathetically with anxious parents about wait times and allergy flags.</li>
  <li>Follow strict hygiene, room sanitization, and HIPAA privacy protocols without shortcuts.</li>
  <li>Coordinate clean shift handoffs across nurses and early-care room assistants.</li>
</ul>
`;

test('stripMarkupToText cleans HTML into readable lines', () => {
  const txt = stripMarkupToText(CLINIC_JD_HTML);
  assert.match(txt, /Oakridge Pediatric Clinic/);
  assert.match(txt, /HIPAA privacy protocols/);
  assert.doesNotMatch(txt, /<li>/);
});

test('generateInterviewKit produces 4 competencies, 2 questions + follow-ups each, 1-4 rubric, and do-not-ask guardrails', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: CLINIC_JD_HTML,
    sourceType: 'confluence-page',
    sourceRef: '12345',
    sourceTitle: 'Job Description: Clinic Operations & Family Care Coordinator',
    issueKey: 'HIRE-1'
  });

  assert.equal(kit.workplaceSetting, 'Small Clinic & Healthcare Operations');
  assert.equal(kit.competencies.length, 4);
  const uniqueProbes = new Set(kit.competencies.map((c) => c.roleSpecificProbe));
  assert.equal(uniqueProbes.size, 4, 'Each competency should anchor to a distinct JD highlight probe');
  for (const comp of kit.competencies) {
    assert.equal(comp.questions.length, 2, `Competency ${comp.name} must have 2 behavioural questions`);
    for (const q of comp.questions) {
      assert.ok(q.prompt.length > 30);
      assert.ok(Array.isArray(q.followUps) && q.followUps.length >= 2);
    }
    assert.ok(comp.rubric[1] && comp.rubric[2] && comp.rubric[3] && comp.rubric[4]);
  }
  assert.ok(kit.doNotAsk.length >= 5);
  assert.match(kit.dataResidency, /Zero (direct )?external egress/i);
});

test('analyzeInterviewerFeedback groups evidence, flags vague judgements, missing scores, calibration splits, and never auto-decides', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: CLINIC_JD_HTML,
    issueKey: 'HIRE-2'
  });

  const comments = [
    {
      id: 'c1',
      authorName: 'Dr. Hannah Sato',
      bodyText: [
        'Interviewer: Dr. Hannah Sato (Clinical Lead)',
        'Safety, Hygiene & Protocol Adherence (2/4): Admitted skipping the mid-day wipe-down log twice during a double-booked morning and could not explain how the clinic escalated a HIPAA fax mix-up.',
        'Came across as a bit quiet during the protocol probing.'
      ].join('\n')
    },
    {
      id: 'c2',
      authorName: 'Marcus Bennett',
      bodyText: [
        'Interviewer: Marcus Bennett (Practice Manager)',
        'Safety, Hygiene & Protocol Adherence (4/4): Warm personality and positive energy; I have a strong gut feeling they will pick up our checklists quickly.',
        'Scheduling, Documentation & Detail Accuracy (3/4): Detailed rebuilding a 3-provider appointment template in the EHR after double-bookings spiked 15%, cutting wait-time complaints in half over 4 weeks.'
      ].join('\n')
    },
    {
      id: 'c3',
      authorName: 'Elena Ortiz',
      bodyText: [
        'Interviewer: Elena Ortiz (Operations Coordinator)',
        'Empathetic Patient & Family Communication: Really nice person and great smile, just clicked with me right away.'
      ].join('\n')
    },
    {
      id: 'c4',
      authorName: 'Interview Loop Kit App',
      bodyText: `${MEMO_COMMENT_MARKER}\nPrevious draft comment should be ignored on re-analysis.`
    }
  ];

  const memo = analyzeInterviewerFeedback({
    kit,
    comments,
    candidateName: 'Jordan Alvarez (Fictional)',
    issueKey: 'HIRE-2'
  });

  // Never auto-decides
  assert.equal(memo.status, 'DRAFT_PENDING_HUMAN_APPROVAL');
  assert.equal(memo.autoDecisionBlocked, true);
  assert.equal(memo.feedbackCommentCount, 3, 'Must ignore prior draft memo comments');
  assert.ok(memo.evidenceFingerprint && memo.evidenceFingerprint.length === 64);

  // Detects vague judgements
  assert.ok(memo.vagueJudgementFlags.length >= 3, `Expected >=3 vague flags, got ${memo.vagueJudgementFlags.length}`);

  // Detects calibration split (2/4 vs 4/4 on Safety)
  assert.ok(
    memo.calibrationGaps.some((g) => g.competencyId === 'safety-hygiene-compliance'),
    'Must flag 2-point calibration split on Safety'
  );

  // Detects missing scores (Communication + Team Handoffs have no numeric score)
  assert.ok(memo.missingScores.length >= 2, `Expected >=2 missing scores, got ${memo.missingScores.length}`);
  assert.equal(memo.evidenceReadiness, 'NEEDS_MORE_EVIDENCE');
  assert.match(memo.markdownDraft, /HUMAN APPROVAL REQUIRED/);
});

test('analyzeInterviewerFeedback flags protected-characteristic bias risk mentions', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Childcare Lead Educator',
    jdText: 'Early childhood preschool classroom educator responsible for toddler safety, parent updates, licensing ratios, and sensory play curriculum.',
    issueKey: 'HIRE-3'
  });

  const memo = analyzeInterviewerFeedback({
    kit,
    comments: [
      {
        id: 'b1',
        authorName: 'Reviewer A',
        bodyText: 'Interviewer: Reviewer A\nMight be a risk because she mentioned starting a family soon.'
      }
    ],
    candidateName: 'Test Candidate',
    issueKey: 'HIRE-3'
  });

  assert.equal(memo.biasRiskFlags.length, 1);
  assert.equal(memo.biasRiskFlags[0].severity, 'HIGH');
  assert.equal(memo.evidenceReadiness, 'NEEDS_MORE_EVIDENCE');
});

test('confluenceFormatter escapes XML, embeds ownership markers, minimizes PII, and reflects current vs stale approval', () => {
  assert.equal(escapeXml('A & B <tag> "quote"'), 'A &amp; B &lt;tag&gt; &quot;quote&quot;');

  const kit = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: CLINIC_JD_HTML,
    sourceType: 'confluence-page',
    sourceRef: '3538952',
    sourceTitle: 'JD: Clinic & Care',
    issueKey: 'HIRE-1'
  });

  const kitHtml = buildInterviewKitConfluenceHtml({
    kit,
    issueKey: 'HIRE-1',
    candidateName: 'Priya Nair <Fictional>'
  });
  assert.match(kitHtml, /ac:structured-macro ac:name="info"/);
  assert.match(kitHtml, /ac:structured-macro ac:name="warning"/);
  assert.match(kitHtml, /Priya Nair &lt;Fictional&gt;/);
  assert.match(kitHtml, /Do Not Ask/);
  assert.ok(kitHtml.includes(buildAppPageOwnershipMarker('HIRE-1', 'kit')));

  const memo = analyzeInterviewerFeedback({
    kit,
    comments: [
      {
        id: 'x1',
        authorName: 'App',
        bodyText: '[INTERVIEW LOOP KIT — CONFLUENCE PUBLISHED]\nPublished Kit page'
      },
      {
        id: 'x2',
        authorName: 'Reviewer B',
        bodyText: 'Interviewer: Reviewer B\nShe mentioned starting a family soon so availability might drop.'
      }
    ],
    candidateName: 'Priya Nair',
    issueKey: 'HIRE-1'
  });
  assert.equal(memo.feedbackCommentCount, 1, 'Confluence publish link comments must be ignored in feedback analysis');

  const draftBriefHtml = buildDecisionBriefConfluenceHtml({ kit, memo, approval: null, issueKey: 'HIRE-1' });
  assert.match(draftBriefHtml, /DRAFT DECISION BRIEF — HUMAN APPROVAL REQUIRED/);
  assert.ok(draftBriefHtml.includes(buildAppPageOwnershipMarker('HIRE-1', 'decision')));
  // Verbatim sensitive bias quote must NOT be replicated to Confluence
  assert.doesNotMatch(draftBriefHtml, /starting a family soon/);
  assert.match(draftBriefHtml, /Summary Only/);

  const approvalRecord = {
    sequence: 1,
    entryId: 'apr-1-test',
    decision: 'PROCEED_TO_OFFER',
    reviewerName: 'Marcus Bennett',
    approverAccountId: 'acct-secret-123',
    approvedAt: '2026-11-29T00:00:00.000Z',
    approvedMemoFingerprint: memo.evidenceFingerprint,
    rationale: 'Strong verified safety and family communication evidence.'
  };

  const approvedBriefHtml = buildDecisionBriefConfluenceHtml({
    kit,
    memo,
    approval: approvalRecord,
    approvalHistory: [approvalRecord],
    approvalIsCurrent: true,
    issueKey: 'HIRE-1'
  });
  assert.match(approvedBriefHtml, /HUMAN DECISION RECORDED \(CURRENT AT PUBLISH TIME\): PROCEED TO OFFER/);
  assert.match(approvedBriefHtml, /\/browse\/HIRE-1/);
  assert.doesNotMatch(approvedBriefHtml, /acct-secret-123/, 'Raw accountId must be omitted from Confluence Decision Brief');
  assert.doesNotMatch(approvedBriefHtml, /Reviewer B/, 'Personal interviewer names should be anonymized in Confluence Decision Brief');

  const staleBriefHtml = buildDecisionBriefConfluenceHtml({
    kit,
    memo,
    approval: approvalRecord,
    approvalHistory: [approvalRecord],
    approvalIsCurrent: false,
    issueKey: 'HIRE-1'
  });
  assert.match(staleBriefHtml, /RE-REVIEW REQUIRED/);
  assert.doesNotMatch(staleBriefHtml, /HUMAN DECISION RECORDED \(CURRENT AT PUBLISH TIME\)/);

  const subtaskDesc = buildSubtaskDescription({
    kit,
    competency: kit.competencies[0],
    parentIssueKey: 'HIRE-1',
    candidateName: 'Priya Nair'
  });
  assert.match(subtaskDesc, /Parent Candidate Issue: HIRE-1/);
  assert.match(subtaskDesc, /1-4 Anchored Scoring Rubric/);
  assert.match(subtaskDesc, /Confluence Page ID 3538952/, 'Confluence-sourced tasks link to source page instead of copying raw JD excerpts');
  assert.doesNotMatch(subtaskDesc, /JD-Anchored Probe:/, 'Confluence-sourced tasks must not copy Confluence JD excerpts into Jira tasks');

  const jiraOnlyKit = generateInterviewKit({
    roleTitle: 'Clinic Operations Coordinator',
    jdText: CLINIC_JD_HTML,
    sourceType: 'jira-description',
    sourceRef: 'HIRE-1',
    issueKey: 'HIRE-1'
  });
  const jiraSubtaskDesc = buildSubtaskDescription({
    kit: jiraOnlyKit,
    competency: jiraOnlyKit.competencies[0],
    parentIssueKey: 'HIRE-1',
    candidateName: 'Priya Nair'
  });
  assert.match(jiraSubtaskDesc, /JD-Anchored Probe:/);
  const fallbackTaskDesc = buildSubtaskDescription({
    kit: jiraOnlyKit,
    competency: jiraOnlyKit.competencies[0],
    parentIssueKey: 'HIRE-1',
    candidateName: 'Priya Nair',
    isFallbackLinkedTask: true
  });
  assert.doesNotMatch(fallbackTaskDesc, /Priya Nair/, 'Fallback linked Tasks must omit parent candidate summary when security inheritance is not guaranteed');
});

test('Improvement 4 + G3: 12-competency catalog generates non-clinic kits for Sales, HR, Finance, Support, and Marketing without safety false positives', () => {
  assert.equal(COMPETENCY_CATALOG.length, 12);

  const clinicOnlyIds = new Set([
    'safety-hygiene-compliance',
    'patient-family-communication',
    'curriculum-care-adaptability'
  ]);

  // 1. B2B Sales Manager JD
  const salesKit = generateInterviewKit({
    roleTitle: 'B2B Account Executive',
    jdText: `
      <h2>Role Overview</h2>
      <p>Drive B2B outbound pipeline and exceed quarterly revenue quota using Salesforce and HubSpot CRM.</p>
      <ul>
        <li>Run structured customer discovery calls, negotiate enterprise renewals, and maintain clean pipeline forecasts in Salesforce.</li>
        <li>Partner with cross-functional marketing and customer success stakeholders on product launches and conversion funnel campaigns.</li>
      </ul>
    `,
    issueKey: 'SALES-1'
  });
  assert.equal(salesKit.workplaceSetting, 'Sales & Account Management');
  assert.equal(salesKit.competencies.length, 4);
  assert.ok(salesKit.competencies.some((c) => c.id === 'sales-customer-discovery'));
  assert.ok(salesKit.competencies.every((c) => !clinicOnlyIds.has(c.id)), 'Sales JD must not match clinic competencies');
  assert.ok(salesKit.detectedTools.includes('Salesforce'));
  assert.ok(salesKit.detectedTools.includes('HubSpot'));
  assert.ok(salesKit.competencies.every((c) => c.roleSpecificProbe && c.roleSpecificProbe.includes('JD-Anchored Probe:')));

  // 2. HR Generalist JD
  const hrKit = generateInterviewKit({
    roleTitle: 'HR Generalist & People Operations Specialist',
    jdText: `
      Own employee onboarding and offboarding workflows in BambooHR, manage payroll and benefits compliance,
      coach managers on sensitive employee relations and performance reviews, and align cross-functional recruiting stakeholders.
    `,
    issueKey: 'HR-1'
  });
  assert.equal(hrKit.workplaceSetting, 'HR & People Operations');
  assert.ok(hrKit.competencies.some((c) => c.id === 'hr-people-operations'));
  assert.ok(hrKit.competencies.every((c) => !clinicOnlyIds.has(c.id)), 'HR JD must not match clinic competencies');
  assert.ok(hrKit.detectedTools.includes('BambooHR'));
  assert.ok(hrKit.detectedTools.includes('Payroll'));

  // 3. Finance JD mentioning "compliance", "safety", and "data privacy" (G3 regression!)
  const finKit = generateInterviewKit({
    roleTitle: 'Finance Operations Controller',
    jdText: 'Own monthly accounting close, QuickBooks reconciliation, SOC 2 internal controls, P&L budget forecasting, data privacy governance, and financial safety audits.',
    issueKey: 'FIN-1'
  });
  assert.equal(finKit.workplaceSetting, 'Finance & Operations');
  assert.ok(finKit.competencies.some((c) => c.id === 'finance-compliance-controls'));
  assert.ok(finKit.competencies.every((c) => !clinicOnlyIds.has(c.id)), 'Finance JD with "safety" & "privacy" must NOT match clinic safety-hygiene-compliance');

  // 4. Growth Marketing JD mentioning "brand safety" & "customer privacy" (G3 regression!)
  const mktKit = generateInterviewKit({
    roleTitle: 'Growth Marketing Manager',
    jdText: 'Lead paid campaign optimization, GA4 attribution funnel, SEO content calendar, brand safety guidelines, and customer privacy compliance across ad channels.',
    issueKey: 'MKT-1'
  });
  assert.equal(mktKit.workplaceSetting, 'Marketing & Growth');
  assert.ok(mktKit.competencies.some((c) => c.id === 'marketing-campaign-execution'));
  assert.ok(mktKit.competencies.every((c) => !clinicOnlyIds.has(c.id)), 'Marketing JD with "brand safety" & "privacy" must NOT match clinic safety-hygiene-compliance');

  // 5. Support JD
  const supKit = generateInterviewKit({
    roleTitle: 'Customer Support Team Lead',
    jdText: 'Triage Zendesk support tickets against strict SLA targets, reduce customer churn, maintain CSAT and knowledge base escalation playbooks.',
    issueKey: 'SUP-1'
  });
  assert.equal(supKit.workplaceSetting, 'Customer Support & Success');
  assert.ok(supKit.competencies.some((c) => c.id === 'support-sla-triage'));
  assert.ok(supKit.competencies.every((c) => !clinicOnlyIds.has(c.id)));
});

test('Improvement 4: parseCustomCompetencies supports Confluence HTML tables and Markdown lists and prioritizes them in the kit', () => {
  const confluenceTableJd = `
    <h2>Role Overview</h2>
    <p>Operations lead coordinating Jira workflows and quarterly vendor reviews.</p>
    <h2>Custom Competencies</h2>
    <table>
      <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
      <tbody>
        <tr><td>Bilingual Family Intake</td><td>Lead Coordinator</td><td>Guides Spanish-speaking families accurately through intake forms</td></tr>
        <tr><td>Vendor SLA Auditing</td><td>Ops Director</td><td>Tracks vendor response times and resolves contract breaches</td></tr>
      </tbody>
    </table>
  `;
  const parsedTable = parseCustomCompetencies(confluenceTableJd);
  assert.equal(parsedTable.length, 2);
  assert.equal(parsedTable[0].name, 'Bilingual Family Intake');
  assert.equal(parsedTable[0].interviewerRole, 'Lead Coordinator');

  const kitFromTable = generateInterviewKit({
    roleTitle: 'Operations Lead',
    jdText: confluenceTableJd,
    sourceType: 'confluence-page',
    sourceRef: '9001',
    issueKey: 'OPS-1'
  });
  assert.equal(kitFromTable.customCompetencyCount, 2);
  assert.equal(kitFromTable.competencies.length, 4);
  assert.equal(kitFromTable.competencies[0].isCustom, true);
  assert.equal(kitFromTable.competencies[0].name, 'Bilingual Family Intake');
  assert.equal(kitFromTable.competencies[1].isCustom, true);
  assert.equal(kitFromTable.competencies[2].isCustom, false);
  assert.equal(kitFromTable.competencies[0].questions.length, 2);
  assert.ok(kitFromTable.competencies[0].rubric[1] && kitFromTable.competencies[0].rubric[4]);

  const mdCustomJd = [
    'Role: Growth Marketing Manager',
    '## Custom Competencies',
    '- Partner Co-Marketing (Owner: VP Marketing): Launches joint webinars with channel partners.',
    '- Attribution Modeling — Connects GA4 funnel conversions to Salesforce pipeline.'
  ].join('\n');
  const parsedMd = parseCustomCompetencies(mdCustomJd);
  assert.equal(parsedMd.length, 2);
  assert.equal(parsedMd[0].name, 'Partner Co-Marketing');
  assert.equal(parsedMd[0].interviewerRole, 'VP Marketing');
  assert.equal(parsedMd[1].name, 'Attribution Modeling');
});

test('G3: isAppGeneratedComment filters only line-0 canonical app markers and preserves mid-body mentions', () => {
  assert.equal(isAppGeneratedComment({ bodyText: `${MEMO_COMMENT_MARKER}\nSummary...` }), true);
  assert.equal(isAppGeneratedComment({ bodyText: '[INTERVIEW LOOP KIT — CONFLUENCE PUBLISHED]\nPage link' }), true);
  assert.equal(isAppGeneratedComment({ bodyText: '[INTERVIEW LOOP KIT — HUMAN DECISION AUDIT]\nEntry #1' }), true);
  assert.equal(
    isAppGeneratedComment({
      bodyText: 'Interviewer: Dr. Hannah Sato\nI reviewed the [INTERVIEW LOOP KIT — DRAFT DECISION MEMO] and added concrete evidence.'
    }),
    false,
    'Ordinary interviewer comments mentioning marker text mid-body must NOT be filtered out'
  );
});

test('G3: Calibration splits trigger only across 2+ distinct interviewers (self-edits deduplicated to latest score)', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: CLINIC_JD_HTML,
    issueKey: 'HIRE-CAL'
  });

  // Same interviewer updates their own score from 2/4 to 4/4 -> must NOT trigger a calibration split
  const selfRevisedMemo = analyzeInterviewerFeedback({
    kit,
    comments: [
      {
        id: 'c1',
        authorName: 'Dr. Hannah Sato',
        bodyText: 'Interviewer: Dr. Hannah Sato\nSafety, Hygiene & Protocol Adherence (2/4): Initially missed checklist timing during rapid intake simulation.'
      },
      {
        id: 'c2',
        authorName: 'Dr. Hannah Sato',
        bodyText: 'Interviewer: Dr. Hannah Sato\nSafety, Hygiene & Protocol Adherence (4/4): Walked through complete sanitization audit protocol and corrected earlier misunderstanding.'
      }
    ],
    issueKey: 'HIRE-CAL'
  });
  assert.equal(selfRevisedMemo.calibrationGaps.length, 0, 'Same interviewer revising own score must not count as calibration split');
  const safetyRow = selfRevisedMemo.evidenceTable.find((r) => r.competencyId === 'safety-hygiene-compliance');
  assert.equal(safetyRow.scoreCount, 1);
  assert.equal(safetyRow.averageScore, 4);

  // Two distinct interviewers scoring 2/4 vs 4/4 -> MUST trigger calibration split
  const splitMemo = analyzeInterviewerFeedback({
    kit,
    comments: [
      {
        id: 'c1',
        authorName: 'Dr. Hannah Sato',
        bodyText: 'Interviewer: Dr. Hannah Sato\nSafety, Hygiene & Protocol Adherence (2/4): Missed mid-day sanitization log twice during audit.'
      },
      {
        id: 'c2',
        authorName: 'Marcus Bennett',
        bodyText: 'Interviewer: Marcus Bennett\nSafety, Hygiene & Protocol Adherence (4/4): Walked through full HIPAA escalation steps cleanly.'
      }
    ],
    issueKey: 'HIRE-CAL'
  });
  assert.equal(splitMemo.calibrationGaps.length, 1);
  assert.equal(splitMemo.calibrationGaps[0].interviewerCount, 2);
});

test('G3: evaluateApprovalGovernanceGate enforces decision allowlist, strict booleans, complete memo, truncation block, and evidence fingerprints', () => {
  const dummyTable = [{ competencyId: 'c1', scoreCount: 1, averageScore: 4, status: 'Strong Evidence' }];
  const flaggedMemo = {
    evidenceTable: dummyTable,
    evidenceFingerprint: 'abc123',
    commentsTruncated: false,
    biasRiskFlags: [{ category: 'Family', severity: 'HIGH' }],
    missingScores: [{ competencyId: 'c1' }],
    calibrationGaps: []
  };

  // Invalid decision enum rejected
  const invalidDec = evaluateApprovalGovernanceGate({
    memo: flaggedMemo,
    decision: 'AUTO_HIRE_NOW',
    acknowledgeUnresolvedFlags: true
  });
  assert.equal(invalidDec.allowed, false);
  assert.equal(invalidDec.invalidDecision, true);

  // Non-boolean truthy string "true" rejected
  const badBool = evaluateApprovalGovernanceGate({
    memo: flaggedMemo,
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: 'true'
  });
  assert.equal(badBool.allowed, false);
  assert.equal(badBool.invalidAcknowledgementType, true);

  // Missing or partial memo rejected (never defaults to 0 flags)
  const missingMemo = evaluateApprovalGovernanceGate({
    memo: null,
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: false
  });
  assert.equal(missingMemo.allowed, false);
  assert.equal(missingMemo.missingOrIncompleteMemo, true);

  const partialMemo = evaluateApprovalGovernanceGate({
    memo: { biasRiskFlags: [], missingScores: [], calibrationGaps: [] },
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: false
  });
  assert.equal(partialMemo.allowed, false);
  assert.equal(partialMemo.missingOrIncompleteMemo, true);

  // Truncated comment history blocks PROCEED_TO_OFFER even with acknowledgement
  const truncatedMemo = {
    evidenceTable: dummyTable,
    commentsTruncated: true,
    biasRiskFlags: [],
    missingScores: [],
    calibrationGaps: []
  };
  const truncBlocked = evaluateApprovalGovernanceGate({
    memo: truncatedMemo,
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: true
  });
  assert.equal(truncBlocked.allowed, false);
  assert.equal(truncBlocked.truncatedEvidence, true);

  // Standard governance gate rules
  const blocked = evaluateApprovalGovernanceGate({
    memo: flaggedMemo,
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: false
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.requiresAcknowledgement, true);
  assert.match(blocked.reason, /bias risk flag/i);

  const holdAllowed = evaluateApprovalGovernanceGate({
    memo: flaggedMemo,
    decision: 'HOLD_MORE_EVIDENCE',
    acknowledgeUnresolvedFlags: false
  });
  assert.equal(holdAllowed.allowed, true);
  assert.equal(holdAllowed.acknowledged, false);

  const ackAllowed = evaluateApprovalGovernanceGate({
    memo: flaggedMemo,
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: true
  });
  assert.equal(ackAllowed.allowed, true);
  assert.equal(ackAllowed.acknowledged, true);

  const cleanMemo = {
    evidenceTable: dummyTable,
    commentsTruncated: false,
    biasRiskFlags: [],
    missingScores: [],
    calibrationGaps: []
  };
  const cleanAllowed = evaluateApprovalGovernanceGate({
    memo: cleanMemo,
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: false
  });
  assert.equal(cleanAllowed.allowed, true);
  assert.equal(cleanAllowed.requiresAcknowledgement, false);

  // Fingerprint & approval currency checks
  const kit = generateInterviewKit({ roleTitle: 'Clinic Coordinator', jdText: CLINIC_JD_HTML, issueKey: 'HIRE-FP' });
  const fp1 = computeEvidenceFingerprint({
    kit,
    comments: [{ id: '1', bodyText: 'Interviewer: A\nGood example of verifying EHR records.' }]
  });
  const fp2 = computeEvidenceFingerprint({
    kit,
    comments: [
      { id: '1', bodyText: 'Interviewer: A\nGood example of verifying EHR records.' },
      { id: '2', bodyText: 'Interviewer: B\nNew concern raised.' }
    ]
  });
  assert.notEqual(fp1, fp2);
  assert.equal(isApprovalCurrentForMemo({ approvedMemoFingerprint: fp1 }, { evidenceFingerprint: fp1 }), true);
  assert.equal(isApprovalCurrentForMemo({ approvedMemoFingerprint: fp1 }, { evidenceFingerprint: fp2 }), false);
  assert.equal(
    isApprovalCurrentForMemo(
      { approvedMemoFingerprint: fp1, trustLevel: 'UNVERIFIED_LEGACY_REFERENCE' },
      { evidenceFingerprint: fp1 }
    ),
    false
  );
});

test('G3b: Restricted Jira comments are excluded from shared memo & fingerprint, and sensitive phrases are redacted across all Confluence columns', () => {
  const kit = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: CLINIC_JD_HTML,
    issueKey: 'HIRE-VIS'
  });

  const publicComment = {
    id: 'p1',
    authorName: 'Panelist One',
    authorAccountId: 'acct-p1',
    bodyText: 'Safety, Hygiene & Protocol Adherence (3/4): Walked through daily room sanitization logs and allergy alert checks across 20 patients.'
  };
  const restrictedComment = {
    id: 'r1',
    authorName: 'HR Restricted Lead',
    authorAccountId: 'acct-hr',
    visibility: { type: 'role', value: 'HR Managers' },
    isRestricted: true,
    bodyText: 'Safety, Hygiene & Protocol Adherence (1/4): Confidential HR note — candidate mentioned medical condition during accommodation discussion.'
  };

  const memoWithRestricted = analyzeInterviewerFeedback({
    kit,
    comments: [publicComment, restrictedComment],
    issueKey: 'HIRE-VIS'
  });
  const memoPublicOnly = analyzeInterviewerFeedback({
    kit,
    comments: [publicComment],
    issueKey: 'HIRE-VIS'
  });

  assert.equal(memoWithRestricted.restrictedCommentsExcluded, true);
  assert.equal(memoWithRestricted.excludedRestrictedCommentCount, 1);
  assert.equal(memoWithRestricted.feedbackCommentCount, 1);
  assert.equal(memoWithRestricted.biasRiskFlags.length, 0, 'Restricted comment must never leak into shared memo flags');
  assert.equal(
    memoWithRestricted.evidenceFingerprint,
    memoPublicOnly.evidenceFingerprint,
    'Shared evidence fingerprint must depend ONLY on unrestricted comments'
  );

  // Sensitive phrase inside an observable evidence sentence AND rationale must be redacted across ALL Confluence sections
  const sensitivePublicMemo = analyzeInterviewerFeedback({
    kit,
    comments: [
      {
        id: 'p2',
        authorName: 'Alex Reviewer',
        authorAccountId: 'acct-alex',
        bodyText: 'Safety, Hygiene & Protocol Adherence (4/4): Walked through clinic checklist thoroughly even though she mentioned starting a family soon.'
      }
    ],
    issueKey: 'HIRE-VIS'
  });
  const briefHtml = buildDecisionBriefConfluenceHtml({
    kit,
    memo: sensitivePublicMemo,
    approval: {
      sequence: 1,
      entryId: 'apr-1',
      decision: 'HOLD_MORE_EVIDENCE',
      approvedAt: '2026-11-29T00:00:00.000Z',
      approvedMemoFingerprint: sensitivePublicMemo.evidenceFingerprint,
      rationale: 'Holding because reviewer wrote starting a family soon in notes.'
    },
    approvalHistory: [
      {
        sequence: 1,
        entryId: 'apr-1',
        decision: 'HOLD_MORE_EVIDENCE',
        approvedAt: '2026-11-29T00:00:00.000Z',
        approvedMemoFingerprint: sensitivePublicMemo.evidenceFingerprint,
        rationale: 'Holding because reviewer wrote starting a family soon in notes.'
      }
    ],
    approvalIsCurrent: true,
    issueKey: 'HIRE-VIS'
  });
  assert.doesNotMatch(briefHtml, /starting a family soon/, 'Protected-characteristic text must be redacted across EVERY Confluence column');
  assert.match(briefHtml, /Redacted in Confluence export/);
});

test('G3d: Kit omits excerpt & candidate summary, fingerprint is content-stable across kit refreshes, custom Confluence competencies stay out of Jira tasks, and truncation counts only unrestricted comments', () => {
  // 1. Jira-description kit omits excerpt and candidate-bearing summary
  const jiraKit = generateInterviewKit({
    roleTitle: 'Clinic Coordinator',
    jdText: CLINIC_JD_HTML,
    sourceType: 'jira-description',
    sourceRef: 'HIRE-MIN',
    sourceTitle: 'Candidate: Priya Nair — Clinic Coordinator',
    issueKey: 'HIRE-MIN'
  });
  assert.equal(jiraKit.source.excerpt, undefined, 'kit.source.excerpt must not be stored');
  assert.equal(jiraKit.source.title, 'HIRE-MIN', 'jira-description source.title must use issueKey, not candidate summary');

  // 2. Evidence fingerprint is content-stable across kit refreshes (independent of generatedAt)
  const kitRefreshA = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: CLINIC_JD_HTML,
    sourceType: 'confluence-page',
    sourceRef: '55501',
    sourceTitle: 'JD: Clinic Coordinator',
    issueKey: 'HIRE-STABLE'
  });
  const kitRefreshB = generateInterviewKit({
    roleTitle: 'Clinic Operations & Family Care Coordinator',
    jdText: CLINIC_JD_HTML,
    sourceType: 'confluence-page',
    sourceRef: '55501',
    sourceTitle: 'JD: Clinic Coordinator',
    issueKey: 'HIRE-STABLE'
  });
  kitRefreshA.generatedAt = '2026-11-29T01:00:00.000Z';
  kitRefreshB.generatedAt = '2026-11-29T08:00:00.000Z';
  const sampleComments = [
    { id: 'c1', bodyText: 'Safety, Hygiene & Protocol Adherence (3/4): Verified sanitization log.' }
  ];
  const fpA = computeEvidenceFingerprint({ kit: kitRefreshA, comments: sampleComments });
  const fpB = computeEvidenceFingerprint({ kit: kitRefreshB, comments: sampleComments });
  assert.equal(fpA, fpB, 'Refreshing a kit from identical JD content must produce the exact same evidenceFingerprint');

  const changedKit = generateInterviewKit({
    roleTitle: 'B2B Account Executive',
    jdText: 'Drive outbound Salesforce pipeline and negotiate renewals.',
    sourceType: 'confluence-page',
    sourceRef: '55501',
    issueKey: 'HIRE-STABLE'
  });
  const fpChanged = computeEvidenceFingerprint({ kit: changedKit, comments: sampleComments });
  assert.notEqual(fpA, fpChanged, 'Changing meaningful JD/kit competencies must change evidenceFingerprint');

  // 3. Confluence-sourced custom competency NEVER leaks custom name/owner/description/lookFor into Jira tasks
  const customJd = `
    <h2>Role Overview</h2>
    <p>Clinic operations coordinator handling front desk scheduling.</p>
    <h2>Custom Competencies</h2>
    <table>
      <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
      <tbody>
        <tr><td>SECRET_CUSTOM_TITLE</td><td>SECRET_CUSTOM_OWNER</td><td>SECRET_CUSTOM_CRITERIA</td></tr>
      </tbody>
    </table>
  `;
  const customKit = generateInterviewKit({
    roleTitle: 'Clinic Coordinator',
    jdText: customJd,
    sourceType: 'confluence-page',
    sourceRef: '9001',
    issueKey: 'HIRE-SEC'
  });
  const customComp = customKit.competencies.find((c) => c.isCustom);
  assert.ok(customComp);
  const taskDesc = buildSubtaskDescription({
    kit: customKit,
    competency: customComp,
    competencyIndex: 0,
    parentIssueKey: 'HIRE-SEC',
    candidateName: 'Priya Nair'
  });
  assert.doesNotMatch(taskDesc, /SECRET_CUSTOM_TITLE|SECRET_CUSTOM_OWNER|SECRET_CUSTOM_CRITERIA|Priya Nair/);
  assert.match(taskDesc, /Custom Competency #1/);
  assert.match(taskDesc, /Confluence Page ID 9001/);

  // 4. Truncated comment notice reports ONLY unrestricted analyzed comment count (never unfiltered comments.length)
  const truncatedMemo = analyzeInterviewerFeedback({
    kit: kitRefreshA,
    comments: [
      { id: 'u1', authorName: 'Panel A', bodyText: 'Safety, Hygiene & Protocol Adherence (4/4): Verified sterilization audit log.' },
      { id: 'r1', authorName: 'HR', isRestricted: true, visibility: { type: 'role', value: 'HR' }, bodyText: 'Restricted HR note 1' },
      { id: 'r2', authorName: 'HR', isRestricted: true, visibility: { type: 'role', value: 'HR' }, bodyText: 'Restricted HR note 2' }
    ],
    commentsTruncated: true,
    issueKey: 'HIRE-TRUNC'
  });
  assert.equal(truncatedMemo.evidenceReadiness, 'INCOMPLETE_COMMENT_HISTORY');
  const truncLine = truncatedMemo.concernsAndGaps.find((line) => /truncated/i.test(line));
  assert.ok(truncLine);
  assert.match(truncLine, /1 unrestricted feedback comment/);
  assert.doesNotMatch(truncLine, /3 unrestricted|First 3/);
  assert.equal(truncatedMemo.totalCommentCount, null, 'Truncated memo must not report an estimated unfiltered totalCommentCount');
});

test('G3e: Zero emails/raw highlights in kit, criteria edits invalidate fingerprint (updated timestamp does not), and Custom Competency #1 (3/4) scores accurately', () => {
  // 1. Fictional email in JD description & custom competency is completely redacted; roleHighlights omitted
  const jdWithEmail = `
    <h2>Clinic Operations Coordinator</h2>
    <p>Contact hiring lead at hr-lead@oakridge-example.test for scheduling EHR intakes and clinic sanitization.</p>
    <h2>Custom Competencies</h2>
    <table>
      <thead><tr><th>Competency</th><th>Owner</th><th>Criteria</th></tr></thead>
      <tbody>
        <tr><td>Pediatric Audit</td><td>lead@oakridge-example.test</td><td>Verify 1 sample chart per shift; escalate to ops@oakridge-example.test</td></tr>
      </tbody>
    </table>
  `;
  const kitV1 = generateInterviewKit({
    roleTitle: 'Clinic Operations Coordinator',
    jdText: jdWithEmail,
    sourceType: 'confluence-page',
    sourceRef: '9999',
    issueKey: 'HIRE-E1'
  });
  assert.equal(kitV1.roleHighlights, undefined, 'roleHighlights must not be persisted on kit');
  assert.doesNotMatch(JSON.stringify(kitV1), /oakridge-example\.test|@/, 'Zero email addresses may appear anywhere in generated kit');

  // 2. Changing custom criteria from "1 sample" -> "5 samples" MUST change evidenceFingerprint
  const kitV2 = generateInterviewKit({
    roleTitle: 'Clinic Operations Coordinator',
    jdText: jdWithEmail.replace('Verify 1 sample chart', 'Verify 5 sample charts'),
    sourceType: 'confluence-page',
    sourceRef: '9999',
    issueKey: 'HIRE-E1'
  });
  const baseComment = {
    id: 'c1',
    authorName: 'Dr. Hannah Sato',
    authorAccountId: 'acct-sato',
    updated: '2026-11-29T01:00:00.000Z',
    bodyText: 'Interviewer: Dr. Hannah Sato\nCustom Competency #1 (3/4): Verified 12 pediatric intake charts with zero errors and escalated one allergy flag cleanly.'
  };
  const fpV1 = computeEvidenceFingerprint({ kit: kitV1, comments: [baseComment] });
  const fpV2 = computeEvidenceFingerprint({ kit: kitV2, comments: [baseComment] });
  assert.notEqual(fpV1, fpV2, 'Changing JD evaluation criteria (lookFor / source content) MUST invalidate prior fingerprint');

  // Touching ONLY comment.updated timestamp without changing content keeps the exact same fingerprint
  const fpSameContentDiffTime = computeEvidenceFingerprint({
    kit: kitV1,
    comments: [{ ...baseComment, updated: '2026-11-29T09:59:59.000Z' }]
  });
  assert.equal(fpV1, fpSameContentDiffTime, 'Changing only comment.updated timestamp without changing content must keep the same fingerprint');

  // 3. Feedback following sub-task/fallback template ("Custom Competency #1 (3/4)") maps to 1st custom competency with EXACTLY 1 score
  const memoCustom = analyzeInterviewerFeedback({
    kit: kitV1,
    comments: [baseComment],
    issueKey: 'HIRE-E1'
  });
  const customRow = memoCustom.evidenceTable.find((r) => r.competencyName === 'Pediatric Audit');
  assert.ok(customRow);
  assert.equal(customRow.scoreCount, 1, 'Custom Competency #1 (3/4) must score exactly 1 on the 1st custom competency');
  assert.equal(customRow.averageScore, 3);
  const totalScores = memoCustom.evidenceTable.reduce((sum, r) => sum + r.scoreCount, 0);
  assert.equal(totalScores, 1, 'Total scores across all competencies must be exactly 1');

  // 4. Fallback linked Task on a Jira-description kit ALSO hides custom competency criteria
  const jiraCustomKit = generateInterviewKit({
    roleTitle: 'Clinic Operations Coordinator',
    jdText: jdWithEmail,
    sourceType: 'jira-description',
    sourceRef: 'HIRE-E1',
    issueKey: 'HIRE-E1'
  });
  const fallbackDesc = buildSubtaskDescription({
    kit: jiraCustomKit,
    competency: jiraCustomKit.competencies[0],
    parentIssueKey: 'HIRE-E1',
    candidateName: 'Priya Nair',
    isFallbackLinkedTask: true
  });
  assert.doesNotMatch(fallbackDesc, /Pediatric Audit|Verify 1 sample|Priya Nair/);
  assert.match(fallbackDesc, /Custom Competency #1/);
});
