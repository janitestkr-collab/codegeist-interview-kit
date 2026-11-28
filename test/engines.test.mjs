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
  evaluateApprovalGovernanceGate,
  MEMO_COMMENT_MARKER
} from '../src/domain/feedbackEngine.js';
import {
  escapeXml,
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
  assert.match(kit.dataResidency, /Zero external egress/i);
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

test('confluenceFormatter escapes XML and renders valid storage XHTML for kit, decision brief, and subtasks', () => {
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

  const memo = analyzeInterviewerFeedback({
    kit,
    comments: [
      {
        id: 'x1',
        authorName: 'App',
        bodyText: '[INTERVIEW LOOP KIT — CONFLUENCE PUBLISHED]\nPublished Kit page'
      }
    ],
    candidateName: 'Priya Nair',
    issueKey: 'HIRE-1'
  });
  assert.equal(memo.feedbackCommentCount, 0, 'Confluence publish link comments must be ignored in feedback analysis');

  const draftBriefHtml = buildDecisionBriefConfluenceHtml({ kit, memo, approval: null, issueKey: 'HIRE-1' });
  assert.match(draftBriefHtml, /DRAFT DECISION BRIEF — HUMAN APPROVAL REQUIRED/);

  const approvedBriefHtml = buildDecisionBriefConfluenceHtml({
    kit,
    memo,
    approval: {
      decision: 'PROCEED_TO_OFFER',
      reviewerName: 'Marcus Bennett',
      reviewerAccountId: 'acct-1',
      approvedAt: '2026-11-29T00:00:00.000Z',
      rationale: 'Strong verified safety and family communication evidence.'
    },
    issueKey: 'HIRE-1'
  });
  assert.match(approvedBriefHtml, /HUMAN DECISION RECORDED: PROCEED TO OFFER/);
  assert.match(approvedBriefHtml, /Marcus Bennett/);

  const subtaskDesc = buildSubtaskDescription({
    kit,
    competency: kit.competencies[0],
    parentIssueKey: 'HIRE-1',
    candidateName: 'Priya Nair'
  });
  assert.match(subtaskDesc, /Parent Candidate Issue: HIRE-1/);
  assert.match(subtaskDesc, /1-4 Anchored Scoring Rubric/);
  assert.match(subtaskDesc, /JD-Anchored Probe:/);
});

test('Improvement 4: 12-competency catalog generates non-clinic Business Teams kits for Sales, HR, Finance, and Support JDs', () => {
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

  // 3. Finance & Support check
  const finKit = generateInterviewKit({
    roleTitle: 'Finance Operations Controller',
    jdText: 'Own monthly accounting close, QuickBooks reconciliation, SOC 2 internal controls, P&L budget forecasting, and vendor audits.',
    issueKey: 'FIN-1'
  });
  assert.equal(finKit.workplaceSetting, 'Finance & Operations');
  assert.ok(finKit.competencies.some((c) => c.id === 'finance-compliance-controls'));
  assert.ok(finKit.competencies.every((c) => !clinicOnlyIds.has(c.id)));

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

test('Improvement 4: evaluateApprovalGovernanceGate enforces explicit acknowledgement on PROCEED_TO_OFFER when flags exist', () => {
  const flaggedMemo = {
    biasRiskFlags: [{ category: 'Family', severity: 'HIGH' }],
    missingScores: [{ competencyId: 'c1' }],
    calibrationGaps: []
  };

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

  const cleanMemo = { biasRiskFlags: [], missingScores: [], calibrationGaps: [] };
  const cleanAllowed = evaluateApprovalGovernanceGate({
    memo: cleanMemo,
    decision: 'PROCEED_TO_OFFER',
    acknowledgeUnresolvedFlags: false
  });
  assert.equal(cleanAllowed.allowed, true);
  assert.equal(cleanAllowed.requiresAcknowledgement, false);
});
