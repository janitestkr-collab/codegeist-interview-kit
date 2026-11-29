/**
 * Pure formatters for Confluence Storage Format (XHTML) publishing and Jira Interviewer Sub-tasks.
 * Runs 100% locally inside Atlassian Forge with zero external egress.
 */

import { containsSensitiveBiasPattern } from './feedbackEngine.js';
import { computeCustomCompetencyRef } from './kitEngine.js';

const REDACTED_CONFLUENCE_PLACEHOLDER = '[Redacted in Confluence export — inspect sensitive flag directly in Jira Issue Panel]';

function sanitizeConfluenceText(value) {
  const raw = String(value ?? '');
  if (containsSensitiveBiasPattern(raw)) {
    return REDACTED_CONFLUENCE_PLACEHOLDER;
  }
  return raw;
}

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Render a structured Interview Kit as valid Confluence Storage Format XHTML.
 */
export function buildAppPageOwnershipMarker(issueKey, docType) {
  return `interview-loop-kit:${docType}:${String(issueKey || '').trim()}`;
}

export function buildInterviewKitConfluenceHtml({ kit, issueKey = '', candidateName = '' }) {
  const safeRole = escapeXml(kit?.roleTitle || 'Hiring Role');
  const safeSetting = escapeXml(kit?.workplaceSetting || 'Business Team');
  const safeIssue = escapeXml(issueKey || kit?.issueKey || 'Jira Issue');
  const safeCandidate = escapeXml(candidateName || safeIssue);
  const ownershipMarker = escapeXml(buildAppPageOwnershipMarker(issueKey || kit?.issueKey, 'kit'));
  const sourceLabel = kit?.source?.type === 'confluence-page'
    ? `Confluence Page "${escapeXml(kit.source.title)}" (ID ${escapeXml(kit.source.ref)})`
    : `Jira Issue ${escapeXml(kit?.source?.ref || safeIssue)}`;

  const highlightsHtml = '';

  const competenciesHtml = (kit?.competencies || [])
    .map((comp) => {
      const questionsHtml = (comp.questions || [])
        .map((q, idx) => {
          const followUps = (q.followUps || [])
            .map((fu) => `<li><em>Follow-up:</em> ${escapeXml(fu)}</li>`)
            .join('');
          return [
            `<p><strong>Q${idx + 1}: ${escapeXml(q.prompt)}</strong></p>`,
            followUps ? `<ul>${followUps}</ul>` : '',
            `<p><em>Look for:</em> ${escapeXml(q.lookFor)}</p>`
          ].join('');
        })
        .join('');

      const rubricRows = [1, 2, 3, 4]
        .map(
          (lvl) =>
            `<tr><td><strong>${lvl} / 4</strong></td><td>${escapeXml(comp.rubric?.[lvl] || '')}</td></tr>`
        )
        .join('');

      return [
        `<h3>${escapeXml(comp.order)}. ${escapeXml(comp.name)}${comp.isCustom ? ' [Custom JD Competency]' : ''}</h3>`,
        `<p><strong>Suggested Interviewer Owner:</strong> ${escapeXml(comp.interviewerRole)}</p>`,
        `<p>${escapeXml(comp.summary)}</p>`,
        comp.roleSpecificProbe ? `<p><em>${escapeXml(comp.roleSpecificProbe)}</em></p>` : '',
        '<h4>Behavioural Questions (STAR)</h4>',
        questionsHtml,
        '<h4>1–4 Anchored Scoring Rubric</h4>',
        `<table><thead><tr><th>Score</th><th>Observable Behavioural Anchor</th></tr></thead><tbody>${rubricRows}</tbody></table>`
      ].join('');
    })
    .join('');

  const doNotAskRows = (kit?.doNotAsk || [])
    .map(
      (item) =>
        `<tr><td><strong>${escapeXml(item.category)}</strong></td><td>${escapeXml(item.avoid)}</td><td>${escapeXml(item.askInstead)}</td></tr>`
    )
    .join('');

  return [
    '<ac:structured-macro ac:name="info"><ac:rich-text-body>',
    `<p><strong>Interview Loop Kit — Shared Interviewer Guide</strong></p>`,
    `<p><strong>Candidate / Issue:</strong> ${safeCandidate} (${safeIssue}) | <strong>Role:</strong> ${safeRole} | <strong>Setting:</strong> ${safeSetting}</p>`,
    `<p><strong>Source JD:</strong> ${sourceLabel} | <strong>Generated:</strong> ${escapeXml(kit?.generatedAt || new Date().toISOString())}</p>`,
    '<p><em>Data Residency: Stored strictly inside Atlassian. Remember to record observable behavioural evidence (Situation, Action, Outcome) and a 1–4 rubric score as a comment on the Jira candidate issue.</em></p>',
    '</ac:rich-text-body></ac:structured-macro>',
    highlightsHtml,
    '<h2>Competency Interview Guide</h2>',
    competenciesHtml,
    '<ac:structured-macro ac:name="warning"><ac:rich-text-body>',
    '<h3>Do Not Ask — Protected Characteristics Guardrail</h3>',
    '<p>Keep every interview focused strictly on job-relevant competencies and published schedule requirements.</p>',
    `<table><thead><tr><th>Protected Area</th><th>Do NOT Ask</th><th>Ask This Instead</th></tr></thead><tbody>${doNotAskRows}</tbody></table>`,
    '</ac:rich-text-body></ac:structured-macro>',
    `<p><em>App Reference: ${ownershipMarker}</em></p>`
  ].join('\n');
}

/**
 * Render an evidence-based Hiring Decision Brief (Draft, Human Approved, or Re-Review Required)
 * as valid Confluence Storage Format XHTML. Minimizes personal identifiers and avoids copying
 * verbatim protected-characteristic quotes into broader Confluence pages.
 */
export function buildDecisionBriefConfluenceHtml({
  kit,
  memo,
  approval = null,
  approvalHistory = [],
  approvalIsCurrent = false,
  issueKey = ''
}) {
  const safeIssue = escapeXml(issueKey || memo?.issueKey || 'Jira Issue');
  const safeCandidate = escapeXml(memo?.candidateName || safeIssue);
  const safeRole = escapeXml(memo?.roleTitle || kit?.roleTitle || 'Hiring Role');
  const ownershipMarker = escapeXml(buildAppPageOwnershipMarker(issueKey || memo?.issueKey, 'decision'));

  // Anonymize interviewer personal names consistently in Confluence Decision Briefs to minimize PII replication
  const interviewerAliases = new Map();
  const aliasInterviewer = (name) => {
    const key = String(name || 'Panelist').trim().toLowerCase();
    if (!interviewerAliases.has(key)) {
      interviewerAliases.set(key, `Panelist #${interviewerAliases.size + 1}`);
    }
    return interviewerAliases.get(key);
  };

  let bannerHtml;
  if (approval && approvalIsCurrent) {
    bannerHtml = [
      '<ac:structured-macro ac:name="tip"><ac:rich-text-body>',
      `<p><strong>HUMAN DECISION RECORDED (CURRENT AT PUBLISH TIME): ${escapeXml(String(approval.decision || '').replace(/_/g, ' '))}</strong></p>`,
      `<p><strong>Decision ID:</strong> ${escapeXml(approval.entryId || 'recorded')} | <strong>Approved At (UTC):</strong> ${escapeXml(approval.approvedAt)}</p>`,
      `<p><strong>Evidence Version Fingerprint:</strong> <code>${escapeXml(String(approval.approvedMemoFingerprint || '').slice(0, 16))}</code></p>`,
      `<p><strong>Evidence-Based Human Rationale:</strong> ${escapeXml(sanitizeConfluenceText(approval.rationale))}</p>`,
      `<p><em>Point-in-time snapshot: verify current live approval status directly in Jira (<a href="/browse/${safeIssue}">${safeIssue}</a>). Approver identity is omitted here to minimize Confluence PII replication.</em></p>`,
      '</ac:rich-text-body></ac:structured-macro>'
    ].join('');
  } else if (approval && !approvalIsCurrent) {
    bannerHtml = [
      '<ac:structured-macro ac:name="warning"><ac:rich-text-body>',
      '<p><strong>RE-REVIEW REQUIRED — EVIDENCE CHANGED SINCE PRIOR HUMAN DECISION</strong></p>',
      `<p>The latest prior decision (<strong>${escapeXml(String(approval.decision || '').replace(/_/g, ' '))}</strong> at ${escapeXml(approval.approvedAt)}) was recorded on older JD criteria or feedback. Record a fresh human decision in Jira (<a href="/browse/${safeIssue}">${safeIssue}</a>) before proceeding.</p>`,
      '</ac:rich-text-body></ac:structured-macro>'
    ].join('');
  } else {
    bannerHtml = [
      '<ac:structured-macro ac:name="warning"><ac:rich-text-body>',
      '<p><strong>DRAFT DECISION BRIEF — HUMAN APPROVAL REQUIRED (Auto-Decision Disabled)</strong></p>',
      `<p>Interview Loop Kit never makes automated hiring decisions. Review all evidence gaps below and record an explicit human decision in Jira (<a href="/browse/${safeIssue}">${safeIssue}</a>).</p>`,
      '</ac:rich-text-body></ac:structured-macro>'
    ].join('');
  }

  const evidenceRows = (memo?.evidenceTable || [])
    .map((row) => {
      const scoreCell = row.scores?.length
        ? `<strong>Avg ${escapeXml(row.averageScore)}/4</strong><br/>${row.scores
            .map((s) => `${escapeXml(aliasInterviewer(s.interviewer))}: ${escapeXml(s.score)}/4`)
            .join('<br/>')}`
        : '<em>Missing Score</em>';
      const evidenceCell = row.observableEvidence?.length
        ? `<ul>${row.observableEvidence
            .map((ev) => `<li><strong>${escapeXml(aliasInterviewer(ev.interviewer))}:</strong> ${escapeXml(sanitizeConfluenceText(ev.quote))}</li>`)
            .join('')}</ul>`
        : '<em>No observable behavioural evidence recorded yet.</em>';
      return `<tr><td><strong>${escapeXml(sanitizeConfluenceText(row.competencyName))}</strong><br/><em>Owner: ${escapeXml(sanitizeConfluenceText(row.interviewerRole))}</em></td><td>${escapeXml(row.status)}</td><td>${scoreCell}</td><td>${evidenceCell}</td></tr>`;
    })
    .join('');

  const strengthsHtml = memo?.strengths?.length
    ? `<ul>${memo.strengths.map((s) => `<li>${escapeXml(sanitizeConfluenceText(s))}</li>`).join('')}</ul>`
    : '<p><em>No competency currently meets bar (&gt;= 3/4) with verified observable evidence.</em></p>';

  const concernsHtml = memo?.concernsAndGaps?.length
    ? `<ul>${memo.concernsAndGaps.map((c) => `<li>${escapeXml(sanitizeConfluenceText(c))}</li>`).join('')}</ul>`
    : '<p><em>No major competency gaps flagged.</em></p>';

  const biasHtml = memo?.biasRiskFlags?.length
    ? [
        '<ac:structured-macro ac:name="warning"><ac:rich-text-body>',
        '<h3>High Severity: Protected-Characteristic Bias Risk Flags (Summary Only)</h3>',
        '<p><em>Verbatim protected-characteristic excerpts are redacted across all sections of this Confluence brief; inspect and remediate directly in the Jira Issue Panel.</em></p>',
        `<ul>${memo.biasRiskFlags
          .map(
            (b) =>
              `<li><strong>[${escapeXml(b.category)}]</strong> — ${escapeXml(b.guidance)}</li>`
          )
          .join('')}</ul>`,
        '</ac:rich-text-body></ac:structured-macro>'
      ].join('')
    : '';

  const vagueHtml = memo?.vagueJudgementFlags?.length
    ? `<table><thead><tr><th>Panelist</th><th>Flagged Pattern</th><th>Excerpt</th><th>Coaching Prompt</th></tr></thead><tbody>${memo.vagueJudgementFlags
        .map(
          (f) =>
            `<tr><td>${escapeXml(aliasInterviewer(f.interviewer))}</td><td>${escapeXml(f.phrase)}</td><td>&quot;${escapeXml(sanitizeConfluenceText(f.excerpt))}&quot;</td><td>${escapeXml(f.coachingPrompt)}</td></tr>`
        )
        .join('')}</tbody></table>`
    : '<p><em>No unsupported subjective impressions flagged.</em></p>';

  const followUpsHtml = memo?.recommendedFollowUpQuestions?.length
    ? `<h2>Recommended Follow-Up Questions</h2><ul>${memo.recommendedFollowUpQuestions
        .map(
          (q) =>
            `<li><strong>${escapeXml(sanitizeConfluenceText(q.competencyName))} (${escapeXml(q.reason)}):</strong> ${escapeXml(sanitizeConfluenceText(q.question))}</li>`
        )
        .join('')}</ul>`
    : '';

  const latestDecisionHtml = approval
    ? [
        '<h2>Latest Recorded Human Decision</h2>',
        `<table><thead><tr><th>Decision</th><th>Evidence Fingerprint</th><th>Timestamp (UTC)</th><th>Flags Acknowledged</th><th>Rationale</th></tr></thead><tbody>` +
          `<tr><td><strong>${escapeXml(String(approval.decision || '').replace(/_/g, ' '))}</strong></td><td><code>${escapeXml(String(approval.approvedMemoFingerprint || 'legacy').slice(0, 12))}</code></td><td>${escapeXml(approval.approvedAt || '')}</td><td>${approval.flagsExplicitlyAcknowledged ? 'Yes (Reviewed)' : 'N/A'}</td><td>${escapeXml(sanitizeConfluenceText(approval.rationale || ''))}</td></tr>` +
          `</tbody></table>`
      ].join('\n')
    : '';

  return [
    bannerHtml,
    '<h2>Candidate &amp; Loop Summary</h2>',
    `<table><tbody>`,
    `<tr><th>Candidate</th><td>${safeCandidate}</td><th>Jira Issue</th><td><a href="/browse/${safeIssue}">${safeIssue}</a></td></tr>`,
    `<tr><th>Role</th><td>${safeRole}</td><th>Evidence Readiness</th><td>${escapeXml(memo?.evidenceReadiness || 'UNKNOWN')}</td></tr>`,
    `<tr><th>Comments Analyzed</th><td>${escapeXml(memo?.feedbackCommentCount ?? 0)}</td><th>Interviewers</th><td>${escapeXml(memo?.interviewerCount ?? 0)}</td></tr>`,
    `<tr><th>Memo Evidence Time (UTC)</th><td>${escapeXml(memo?.generatedAt || '')}</td><th>Evidence Version</th><td><code>${escapeXml(String(memo?.evidenceFingerprint || '').slice(0, 16))}</code></td></tr>`,
    `<tr><th>Summary</th><td colspan="3">${escapeXml(memo?.summaryBanner || '')}</td></tr>`,
    '</tbody></table>',
    biasHtml,
    '<h2>Competency Evidence Matrix</h2>',
    `<table><thead><tr><th>Competency</th><th>Status</th><th>Scores (1–4)</th><th>Observable Behavioural Evidence</th></tr></thead><tbody>${evidenceRows}</tbody></table>`,
    '<h2>Evidence-Backed Strengths</h2>',
    strengthsHtml,
    '<h2>Concerns, Gaps &amp; Calibration Flags</h2>',
    concernsHtml,
    '<h2>Flagged Vague Judgements Without Observable Evidence</h2>',
    vagueHtml,
    followUpsHtml,
    latestDecisionHtml,
    '<hr/>',
    `<p><em>Published by Interview Loop Kit inside Atlassian Forge (${escapeXml(new Date().toISOString())}). App Reference: ${ownershipMarker}. Human hiring manager accountability applies to all decisions.</em></p>`
  ].join('\n');
}

/**
 * Build a clear, actionable Jira Sub-task description for a single competency interviewer.
 */
export function buildSubtaskDescription({ kit, competency, parentIssueKey, candidateName = '', isFallbackLinkedTask = false }) {
  const isConfluenceSourced = kit?.source?.type === 'confluence-page';
  const isProtectedCustomComp = Boolean(competency?.isCustom) && (isConfluenceSourced || isFallbackLinkedTask);
  const compOrder = competency?.order || 1;
  // Order- and title-independent reference interviewers copy into feedback (docs/DECISION_MODEL.md §10)
  const compLabel = competency?.isCustom
    ? `Custom Competency #${compOrder} [${competency.stableRef || computeCustomCompetencyRef(competency.name)}]`
    : `Custom Competency #${compOrder}`;

  // Strict source-visibility preservation:
  // For Confluence-sourced kits and fallback linked Tasks (which may not inherit parent restrictions),
  // NEVER copy user-authored Custom Competency names, owners, descriptions, lookFor criteria, or JD excerpts
  // into Jira tasks. Emit only standardized generic prompts/rubrics and an access-controlled source reference.
  if (isProtectedCustomComp) {
    const sourceRefLine = isConfluenceSourced
      ? `Source Job Description Reference: Confluence Page ID ${kit.source.ref} (open this Page ID in Confluence with authorized access for the custom competency name, owner, and evaluation criteria)`
      : `Source Job Description Reference: Jira Issue ${parentIssueKey} (open the parent issue with authorized access for the custom competency criteria)`;
    const q1Ref = isConfluenceSourced
      ? `Confluence Page ID ${kit.source.ref}`
      : `parent Jira issue ${parentIssueKey}`;
    return [
      `[INTERVIEWER ASSIGNMENT — ${compLabel}]`,
      `Parent Candidate Issue: ${parentIssueKey}`,
      `Suggested Interviewer Role: Assigned Interviewer`,
      sourceRefLine,
      '',
      '1. STAR Behavioural Questions to Ask:',
      `Q1: Ask the candidate for a concrete past example aligned to ${compLabel} defined in ${q1Ref}. What actions did they take and what was the measurable outcome?`,
      '  - Follow-up: What standard or checklist guided their decision?',
      '  - Follow-up: What obstacle occurred mid-way and how did they resolve it?',
      '  - Look for: Verifiable past behaviour, clear personal ownership, and measurable outcome.',
      `Q2: Ask about a challenging trade-off or cross-team coordination scenario related to ${compLabel}. What did they adjust afterward?`,
      '  - Follow-up: How did they verify results with stakeholders?',
      '  - Look for: Clear ownership, concrete before-and-after impact, and willingness to iterate on evidence.',
      '',
      '2. 1-4 Anchored Scoring Rubric:',
      '  1/4: Cannot provide a concrete behavioural example or relies on vague assertions.',
      '  2/4: Shows partial familiarity but needed heavy direction or missed key outcomes.',
      '  3/4: Consistently demonstrates the competency independently with verifiable behavioural evidence.',
      '  4/4: Role-model execution—improves team workflows and delivers measurable impact.',
      '',
      '3. Do-Not-Ask Reminder:',
      'Avoid questions about age, family/marital status, pregnancy, health/disability, religion, national origin, or personal finances. Ask only job-relevant and published-schedule questions.',
      '',
      `4. How to Submit Feedback (post as a comment on ${parentIssueKey}):`,
      'Interviewer: <Your Name>',
      `${compLabel} (<1-4>/4): <Describe the specific situation, action taken, and measurable outcome the candidate shared.>`
    ].join('\n');
  }

  const sourceLine = isConfluenceSourced
    ? `Source Job Description Reference: Confluence Page ID ${kit.source.ref} (open this Page ID in Confluence with authorized access for role-specific context)`
    : null;
  const lines = [
    `[INTERVIEWER ASSIGNMENT — ${competency.name}]`,
    `Parent Candidate Issue: ${parentIssueKey}`,
    !isFallbackLinkedTask && !isConfluenceSourced && candidateName ? `Candidate: ${candidateName}` : null,
    !isConfluenceSourced ? `Role: ${kit?.roleTitle || 'Hiring Role'}` : null,
    `Suggested Interviewer Role: ${competency.interviewerRole}`,
    sourceLine,
    '',
    `Competency Focus: ${competency.summary}`,
    !isConfluenceSourced && !isFallbackLinkedTask && competency.roleSpecificProbe
      ? competency.roleSpecificProbe
      : null,
    '',
    '1. STAR Behavioural Questions to Ask:'
  ].filter((l) => l !== null);

  (competency.questions || []).forEach((q, idx) => {
    lines.push(`Q${idx + 1}: ${q.prompt}`);
    for (const fu of q.followUps || []) {
      lines.push(`  - Follow-up: ${fu}`);
    }
    lines.push(`  - Look for: ${q.lookFor}`);
  });

  lines.push('', '2. 1-4 Anchored Scoring Rubric:');
  for (const lvl of [1, 2, 3, 4]) {
    lines.push(`  ${lvl}/4: ${competency.rubric?.[lvl] || ''}`);
  }

  lines.push(
    '',
    '3. Do-Not-Ask Reminder:',
    'Avoid questions about age, family/marital status, pregnancy, health/disability, religion, national origin, or personal finances. Ask only job-relevant and published-schedule questions.',
    '',
    `4. How to Submit Feedback (post as a comment on ${parentIssueKey}):`,
    `Interviewer: <Your Name> (${competency.interviewerRole})`,
    `${competency.name} (<1-4>/4): <Describe the specific situation, action taken, and measurable outcome the candidate shared.>`
  );

  return lines.join('\n');
}
