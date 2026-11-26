import Resolver from '@forge/resolver';
import { generateInterviewKit } from './domain/kitEngine.js';
import { analyzeInterviewerFeedback } from './domain/feedbackEngine.js';
import {
  getJiraIssue,
  getJiraIssueComments,
  addJiraIssueComment,
  saveInterviewKit,
  loadInterviewKit,
  saveDecisionMemo,
  loadDecisionMemo,
  saveHumanApproval,
  loadHumanApproval,
  getConfluencePageById,
  findConfluencePageByTitle,
  listConfluencePages,
  listConfluenceSpaces,
  createConfluencePage,
  listJiraProjects,
  getProjectIssueTypes,
  searchJiraIssues,
  createJiraIssue
} from './services/atlassianService.js';

/**
 * Shared orchestration for building and storing an Interview Kit.
 * Used by:
 * 1. Rovo Agent (`interview-kit-builder`)
 * 2. Atlassian MCP (`rovo:mcp` -> `build-interview-kit`)
 * 3. Jira Issue Panel UI Kit (`jira:issuePanel`)
 */
async function executeBuildInterviewKit({ issueKey, confluencePageId, confluencePageTitle, roleTitle }) {
  if (!issueKey) {
    throw new Error('issueKey is required (for example, HIRE-1).');
  }
  const issue = await getJiraIssue(issueKey);

  let jdText = issue.descriptionText;
  let sourceType = 'jira-description';
  let sourceRef = issue.key;
  let sourceTitle = issue.summary;

  if (confluencePageId) {
    const page = await getConfluencePageById(String(confluencePageId).trim());
    jdText = page.bodyStorage;
    sourceType = 'confluence-page';
    sourceRef = page.id;
    sourceTitle = page.title;
  } else if (confluencePageTitle) {
    const page = await findConfluencePageByTitle(confluencePageTitle);
    jdText = page.bodyStorage;
    sourceType = 'confluence-page';
    sourceRef = page.id;
    sourceTitle = page.title;
  } else {
    // Check if the Jira description explicitly references a Confluence page ID ("Confluence JD Page ID: 12345")
    const refMatch = issue.descriptionText.match(/Confluence\s+JD\s+Page\s+ID\s*:\s*(\d+)/i);
    if (refMatch) {
      try {
        const page = await getConfluencePageById(refMatch[1]);
        jdText = page.bodyStorage;
        sourceType = 'confluence-page';
        sourceRef = page.id;
        sourceTitle = page.title;
      } catch (err) {
        console.warn(`Could not fetch linked Confluence page ${refMatch[1]}; falling back to Jira description:`, err.message);
      }
    }
  }

  const kit = generateInterviewKit({
    roleTitle: roleTitle || sourceTitle || issue.summary,
    jdText,
    sourceType,
    sourceRef,
    sourceTitle,
    issueKey: issue.key
  });

  await saveInterviewKit(issue.key, kit);
  return {
    ok: true,
    issueKey: issue.key,
    kit
  };
}

/**
 * Shared orchestration for analyzing Jira candidate feedback comments and drafting a decision memo.
 */
async function executeAnalyzeCandidateFeedback({ issueKey, postDraftComment = false }) {
  if (!issueKey) {
    throw new Error('issueKey is required (for example, HIRE-1).');
  }
  const issue = await getJiraIssue(issueKey);
  let kit = await loadInterviewKit(issue.key);
  if (!kit || !Array.isArray(kit.competencies) || kit.competencies.length === 0) {
    const built = await executeBuildInterviewKit({ issueKey: issue.key });
    kit = built.kit;
  }

  const comments = await getJiraIssueComments(issue.key);
  const memo = analyzeInterviewerFeedback({
    kit,
    comments,
    candidateName: issue.summary,
    issueKey: issue.key
  });

  await saveDecisionMemo(issue.key, memo);

  let postedCommentId = null;
  if (postDraftComment) {
    const posted = await addJiraIssueComment(issue.key, memo.markdownDraft);
    postedCommentId = posted?.id || null;
  }

  return {
    ok: true,
    issueKey: issue.key,
    postedCommentId,
    memo
  };
}

/**
 * Resolve issueKey from either explicit action inputs or Rovo contextual payload.
 */
function extractIssueKey(payload) {
  return (
    payload?.issueKey ||
    payload?.inputs?.issueKey ||
    payload?.context?.jira?.issueKey ||
    payload?.context?.issueKey ||
    ''
  ).trim();
}

// ============================================================================
// 1. Rovo Agent & Atlassian MCP Action Handlers
// ============================================================================

export async function buildInterviewKitAction(payload, context) {
  try {
    const issueKey = extractIssueKey(payload);
    const confluencePageId = payload?.confluencePageId || payload?.inputs?.confluencePageId || payload?.context?.confluence?.contentId || '';
    const confluencePageTitle = payload?.confluencePageTitle || payload?.inputs?.confluencePageTitle || '';
    const roleTitle = payload?.roleTitle || payload?.inputs?.roleTitle || '';

    console.log('[rovo:build-interview-kit]', JSON.stringify({ issueKey, confluencePageId, confluencePageTitle, accountId: context?.accountId }));
    const result = await executeBuildInterviewKit({ issueKey, confluencePageId, confluencePageTitle, roleTitle });
    return {
      success: true,
      issueKey: result.issueKey,
      roleTitle: result.kit.roleTitle,
      workplaceSetting: result.kit.workplaceSetting,
      source: result.kit.source,
      competencyCount: result.kit.competencies.length,
      competencies: result.kit.competencies.map((c) => ({
        name: c.name,
        interviewerRole: c.interviewerRole,
        summary: c.summary,
        questions: c.questions.map((q) => ({ prompt: q.prompt, followUps: q.followUps })),
        rubric: c.rubric
      })),
      doNotAskCount: result.kit.doNotAsk.length,
      doNotAsk: result.kit.doNotAsk,
      storage: result.kit.dataResidency
    };
  } catch (error) {
    console.error('[rovo:build-interview-kit] error:', error);
    return { success: false, error: error.message };
  }
}

export async function analyzeCandidateFeedbackAction(payload, context) {
  try {
    const issueKey = extractIssueKey(payload);
    const postDraftComment = Boolean(payload?.postDraftComment ?? payload?.inputs?.postDraftComment ?? false);

    console.log('[rovo:analyze-candidate-feedback]', JSON.stringify({ issueKey, postDraftComment, accountId: context?.accountId }));
    const result = await executeAnalyzeCandidateFeedback({ issueKey, postDraftComment });
    const approval = await loadHumanApproval(issueKey);
    return {
      success: true,
      issueKey: result.issueKey,
      status: result.memo.status,
      autoDecisionBlocked: true,
      evidenceReadiness: result.memo.evidenceReadiness,
      summary: result.memo.summaryBanner,
      evidenceTable: result.memo.evidenceTable,
      vagueJudgementFlags: result.memo.vagueJudgementFlags,
      biasRiskFlags: result.memo.biasRiskFlags,
      missingScores: result.memo.missingScores,
      calibrationGaps: result.memo.calibrationGaps,
      recommendedFollowUpQuestions: result.memo.recommendedFollowUpQuestions,
      postedCommentId: result.postedCommentId,
      humanApproval: approval || null,
      draftMemoText: result.memo.markdownDraft
    };
  } catch (error) {
    console.error('[rovo:analyze-candidate-feedback] error:', error);
    return { success: false, error: error.message };
  }
}

export async function getInterviewKitAction(payload) {
  try {
    const issueKey = extractIssueKey(payload);
    if (!issueKey) {
      return { success: false, error: 'issueKey is required.' };
    }
    const [kit, memo, approval] = await Promise.all([
      loadInterviewKit(issueKey),
      loadDecisionMemo(issueKey),
      loadHumanApproval(issueKey)
    ]);
    return {
      success: true,
      issueKey,
      hasKit: Boolean(kit),
      kit: kit || null,
      hasMemo: Boolean(memo),
      memoStatus: approval ? `HUMAN_REVIEWED_${approval.decision}` : (memo?.status || 'NOT_DRAFTED'),
      memoSummary: memo?.summaryBanner || null,
      vagueFlagCount: memo?.vagueJudgementFlags?.length || 0,
      missingScoreCount: memo?.missingScores?.length || 0,
      humanApproval: approval || null
    };
  } catch (error) {
    console.error('[rovo:get-interview-kit] error:', error);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 2. Jira Issue Panel Resolver (`jira:issuePanel`)
// ============================================================================

export const panelResolvers = {
  async getPanelState({ context }) {
    const issueKey = context?.extension?.issue?.key;
    if (!issueKey) {
      return { ok: false, error: 'Could not determine Jira issue key from panel context.' };
    }
    const [issue, comments, kit, memo, approval] = await Promise.all([
      getJiraIssue(issueKey),
      getJiraIssueComments(issueKey),
      loadInterviewKit(issueKey),
      loadDecisionMemo(issueKey),
      loadHumanApproval(issueKey)
    ]);

    let confluencePages = [];
    try {
      confluencePages = await listConfluencePages(15);
    } catch (err) {
      console.warn('listConfluencePages optional lookup skipped:', err.message);
    }

    return {
      ok: true,
      issue,
      commentCount: comments.length,
      kit: kit || null,
      memo: memo || null,
      approval: approval || null,
      confluencePages
    };
  },

  async buildKit({ payload, context }) {
    const issueKey = context?.extension?.issue?.key;
    const result = await executeBuildInterviewKit({
      issueKey,
      confluencePageId: payload?.confluencePageId || '',
      confluencePageTitle: payload?.confluencePageTitle || '',
      roleTitle: payload?.roleTitle || ''
    });
    return result;
  },

  async analyzeFeedback({ payload, context }) {
    const issueKey = context?.extension?.issue?.key;
    const result = await executeAnalyzeCandidateFeedback({
      issueKey,
      postDraftComment: Boolean(payload?.postDraftComment)
    });
    return result;
  },

  async postDraftMemoComment({ context }) {
    const issueKey = context?.extension?.issue?.key;
    const memo = await loadDecisionMemo(issueKey);
    if (!memo) {
      return { ok: false, error: 'Draft a decision memo first before posting it as a comment.' };
    }
    const posted = await addJiraIssueComment(issueKey, memo.markdownDraft);
    return { ok: true, commentId: posted?.id || null };
  },

  async submitStructuredFeedback({ payload, context }) {
    const issueKey = context?.extension?.issue?.key;
    const { interviewerName, competencyName, score, evidence } = payload || {};
    if (!competencyName || !score || !evidence || !String(evidence).trim()) {
      return { ok: false, error: 'Competency, 1-4 score, and observable evidence are required.' };
    }
    const commentLines = [
      `Interviewer: ${interviewerName || 'Panel Reviewer'}`,
      `${competencyName} (${score}/4): ${String(evidence).trim()}`
    ];
    await addJiraIssueComment(issueKey, commentLines.join('\n'));
    const analyzed = await executeAnalyzeCandidateFeedback({ issueKey, postDraftComment: false });
    return { ok: true, memo: analyzed.memo };
  },

  async recordHumanApproval({ payload, context }) {
    const issueKey = context?.extension?.issue?.key;
    const { decision, rationale, reviewerName } = payload || {};
    if (!decision || !rationale || String(rationale).trim().length < 10) {
      return { ok: false, error: 'Please choose a human decision and enter at least 10 characters of rationale.' };
    }
    const approval = {
      issueKey,
      decision,
      rationale: String(rationale).trim(),
      reviewerName: reviewerName || 'Hiring Manager',
      reviewerAccountId: context?.accountId || 'unknown',
      approvedAt: new Date().toISOString()
    };
    await saveHumanApproval(issueKey, approval);
    return { ok: true, approval };
  }
};

const ResolverClass = typeof Resolver === 'function' ? Resolver : Resolver.default;
const resolver = new ResolverClass();
for (const [name, fn] of Object.entries(panelResolvers)) {
  resolver.define(name, fn);
}

export const panelHandler = resolver.getDefinitions();

// ============================================================================
// 3. Development-Only Demo Seeding & Live Verification Webtrigger
//    Disabled by default (returns 403) unless ENABLE_DEMO_TRIGGER === 'true'.
// ============================================================================

const DEMO_JD_TITLE = 'Job Description: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)';
const DEMO_JD_HTML = `
<h2>Role Overview</h2>
<p>Oakridge Pediatric Clinic &amp; Early Care Hub (fictional 14-person family clinic and adjacent preschool wellness room) is hiring a <strong>Clinic Operations &amp; Family Care Coordinator</strong> to anchor front-desk check-in, parent communication, patient triage scheduling, and strict hygiene/privacy compliance.</p>
<h2>Key Responsibilities</h2>
<ul>
  <li>Manage front-desk patient check-in, appointment scheduling, insurance verification, and EHR chart accuracy during busy morning and after-school rush periods.</li>
  <li>Communicate empathetically with anxious parents and caregivers about wait times, allergy flags, immunization documentation, and clinic policies.</li>
  <li>Follow and verify strict infection-control, room sanitization, HIPAA privacy, and medication/allergy safety checklists without cutting corners.</li>
  <li>Coordinate clean shift handoffs between nurses, pediatric clinicians, and early-care room assistants when urgent walk-ins or staff absences occur.</li>
  <li>Spot recurring intake or scheduling bottlenecks and maintain clear handoff logs for the Practice Manager.</li>
</ul>
<h2>Requirements</h2>
<ul>
  <li>2+ years in a clinic front desk, pediatric office, childcare centre administration, or high-trust customer operations environment.</li>
  <li>Proven accuracy with EHR/scheduling systems, incident logs, and confidential family records.</li>
  <li>Calm de-escalation skills and dependable opening-shift attendance (7:30 AM - 4:00 PM weekdays).</li>
</ul>
`;

function jsonResponse(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': ['application/json'] },
    body: JSON.stringify(body, null, 2)
  };
}

export async function demoOpsHandler(request) {
  if (process.env.ENABLE_DEMO_TRIGGER !== 'true') {
    return jsonResponse(403, {
      ok: false,
      error: 'Demo trigger is disabled. Set ENABLE_DEMO_TRIGGER=true in development environment to run demo seeding/verification.'
    });
  }

  let body = {};
  try {
    body = request?.body ? JSON.parse(request.body) : {};
  } catch {
    body = {};
  }
  const op = body.op || request?.queryParameters?.op?.[0] || 'status';

  try {
    if (op === 'status') {
      const [projects, spaces, pages] = await Promise.all([
        listJiraProjects(),
        listConfluenceSpaces(),
        listConfluencePages(20)
      ]);
      return jsonResponse(200, { ok: true, projects, spaces, pages });
    }

    if (op === 'seed') {
      const spaces = await listConfluenceSpaces();
      if (spaces.length === 0) {
        return jsonResponse(400, { ok: false, error: 'No Confluence spaces found on site.' });
      }
      const targetSpace = spaces.find((s) => s.type === 'global') || spaces[0];

      // 1. Ensure Confluence JD page exists (idempotent by title)
      const existingPages = await listConfluencePages(50);
      let jdPage = existingPages.find((p) => p.title === DEMO_JD_TITLE);
      let jdCreated = false;
      if (!jdPage) {
        jdPage = await createConfluencePage({
          spaceId: targetSpace.id,
          title: DEMO_JD_TITLE,
          htmlBody: DEMO_JD_HTML
        });
        jdCreated = true;
      }

      // 2. Discover target Jira project
      const projects = await listJiraProjects();
      if (projects.length === 0) {
        return jsonResponse(400, { ok: false, error: 'No Jira project found on site. Create a Jira project first.' });
      }
      const targetProject = (body.projectKey && projects.find((p) => p.key === body.projectKey)) || projects[0];
      const issueTypes = await getProjectIssueTypes(targetProject.key);
      const taskType = issueTypes.find((t) => !t.subtask && /task|story|candidate/i.test(t.name)) || issueTypes.find((t) => !t.subtask) || issueTypes[0];

      // 3. Seed 2 fictional candidate issues (idempotent via label + summary check)
      const existingIssues = await searchJiraIssues(`project = "${targetProject.key}" AND labels = "interview-loop-demo"`);

      const candidatesSpec = [
        {
          summary: 'Candidate: Priya Nair — Clinic Operations & Family Care Coordinator (Fictional)',
          description: [
            'Fictional demo candidate for Codegeist 2026 Interview Loop Kit.',
            `Confluence JD Page ID: ${jdPage.id}`,
            `Role: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)`,
            'Stage: Final Debrief — 3 interviewer feedback comments recorded (contains strong observable evidence plus intentional vague phrases and 1 missing competency score to demonstrate quality flags).'
          ].join('\n'),
          comments: [
            [
              'Interviewer: Dr. Hannah Sato (Clinical Lead)',
              'Safety, Hygiene & Protocol Adherence (4/4): Described catching an unlabeled allergy wristband during a busy 8:15 AM flu-clinic rush; immediately paused check-in, verified the chart with the nurse, documented the near-miss in the incident log, and added a two-person red-sticker check that reduced check-in misses to zero over 6 months.',
              'Team Handoffs, Reliability & Coaching (3/4): Explained how she wrote a 5-bullet shift handoff note covering pending lab callbacks and follow-up immunization forms before handing over to the afternoon coordinator.'
            ].join('\n'),
            [
              'Interviewer: Marcus Bennett (Practice Manager)',
              'Empathetic Patient & Family Communication (4/4): Walked through de-escalating a distressed parent whose child waited 35 minutes after an emergency walk-in; acknowledged the wait plainly, offered a quiet exam room, gave a 10-minute update cadence, and followed up by phone the next morning.',
              'She seemed nice and had really good energy throughout our conversation.'
            ].join('\n'),
            [
              'Interviewer: Elena Ortiz (Operations Coordinator)',
              'Empathetic Patient & Family Communication (3/4): Gave a specific example of translating a confusing insurance co-pay notice into a one-page plain-language summary for a new family and confirming their understanding before discharge.',
              'Overall felt like a natural fit and would get along with everyone on the front desk.'
            ].join('\n')
          ]
        },
        {
          summary: 'Candidate: Jordan Alvarez — Clinic Operations & Family Care Coordinator (Fictional)',
          description: [
            'Fictional demo candidate for Codegeist 2026 Interview Loop Kit.',
            `Confluence JD Page ID: ${jdPage.id}`,
            `Role: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)`,
            'Stage: Debrief — 3 interviewer feedback comments recorded (demonstrates calibration split 2/4 vs 4/4, vague-feedback flags, and evidence-backed strengths/concerns).'
          ].join('\n'),
          comments: [
            [
              'Interviewer: Dr. Hannah Sato (Clinical Lead)',
              'Safety, Hygiene & Protocol Adherence (2/4): When asked about handling an infection-control checklist during a double-booked morning, admitted skipping the mid-day wipe-down log twice and could not explain how the clinic escalated a HIPAA fax mix-up.',
              'Came across as a bit quiet during the protocol probing.'
            ].join('\n'),
            [
              'Interviewer: Marcus Bennett (Practice Manager)',
              'Safety, Hygiene & Protocol Adherence (4/4): Warm personality and positive energy; I have a strong gut feeling they will pick up our checklists quickly.',
              'Scheduling, Documentation & Detail Accuracy (3/4): Detailed rebuilding a 3-provider appointment template in the EHR after double-bookings spiked 15%, adding buffer blocks for vaccine visits and cutting wait-time complaints in half over 4 weeks.'
            ].join('\n'),
            [
              'Interviewer: Elena Ortiz (Operations Coordinator)',
              'Team Handoffs, Reliability & Coaching (3/4): Described stepping in with 30 minutes notice when a coworker called out sick, triaging 22 morning check-ins, and logging every pending callback in the shared handover sheet before leaving.',
              'Empathetic Patient & Family Communication: Really nice person and great smile, just clicked with me right away.'
            ].join('\n')
          ]
        }
      ];

      const seededCandidates = [];
      for (const spec of candidatesSpec) {
        let issueRecord = existingIssues.find((i) => i.summary === spec.summary);
        let created = false;
        if (!issueRecord) {
          const createdIssue = await createJiraIssue({
            projectKey: targetProject.key,
            issueTypeId: taskType.id,
            summary: spec.summary,
            descriptionText: spec.description,
            labels: ['interview-loop-demo', 'fictional-candidate']
          });
          issueRecord = { id: createdIssue.id, key: createdIssue.key, summary: spec.summary };
          created = true;
          for (const commentText of spec.comments) {
            await addJiraIssueComment(issueRecord.key, commentText);
          }
        }
        seededCandidates.push({
          key: issueRecord.key,
          summary: issueRecord.summary,
          created,
          commentCount: spec.comments.length
        });
      }

      return jsonResponse(200, {
        ok: true,
        confluence: {
          spaceKey: targetSpace.key,
          spaceId: targetSpace.id,
          pageId: jdPage.id,
          pageTitle: jdPage.title,
          created: jdCreated
        },
        jira: {
          projectKey: targetProject.key,
          projectName: targetProject.name,
          candidates: seededCandidates
        }
      });
    }

    if (op === 'verify-actions') {
      const issueKeys = Array.isArray(body.issueKeys) ? body.issueKeys : [];
      const confluencePageId = body.confluencePageId || '';
      const postDraftComment = Boolean(body.postDraftComment);
      const results = [];

      for (const issueKey of issueKeys) {
        const kitRes = await buildInterviewKitAction({ issueKey, confluencePageId }, { accountId: 'demo-verification' });
        const memoRes = await analyzeCandidateFeedbackAction({ issueKey, postDraftComment }, { accountId: 'demo-verification' });
        const getRes = await getInterviewKitAction({ issueKey });
        results.push({
          issueKey,
          buildKit: {
            success: kitRes.success,
            roleTitle: kitRes.roleTitle,
            workplaceSetting: kitRes.workplaceSetting,
            source: kitRes.source,
            competencies: kitRes.competencies?.map((c) => c.name),
            doNotAskCount: kitRes.doNotAskCount
          },
          analyzeFeedback: {
            success: memoRes.success,
            status: memoRes.status,
            autoDecisionBlocked: memoRes.autoDecisionBlocked,
            evidenceReadiness: memoRes.evidenceReadiness,
            summary: memoRes.summary,
            vagueFlagCount: memoRes.vagueJudgementFlags?.length || 0,
            vagueFlags: memoRes.vagueJudgementFlags?.map((f) => `${f.interviewer}: "${f.phrase}"`),
            missingScores: memoRes.missingScores?.map((m) => m.competencyName),
            calibrationGaps: memoRes.calibrationGaps?.map((g) => `${g.competencyName} (${g.minScore}-${g.maxScore})`),
            postedCommentId: memoRes.postedCommentId
          },
          getKit: {
            success: getRes.success,
            hasKit: getRes.hasKit,
            hasMemo: getRes.hasMemo,
            memoStatus: getRes.memoStatus
          }
        });
      }

      return jsonResponse(200, { ok: true, results });
    }

    return jsonResponse(400, { ok: false, error: `Unknown op "${op}".` });
  } catch (error) {
    console.error('[demo-ops] error:', error);
    return jsonResponse(500, { ok: false, error: error.message });
  }
}
