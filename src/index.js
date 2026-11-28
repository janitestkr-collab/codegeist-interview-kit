import Resolver from '@forge/resolver';
import { generateInterviewKit } from './domain/kitEngine.js';
import {
  analyzeInterviewerFeedback,
  evaluateApprovalGovernanceGate
} from './domain/feedbackEngine.js';
import { DEMO_DATASET } from './domain/demoSeedData.js';
import {
  buildInterviewKitConfluenceHtml,
  buildDecisionBriefConfluenceHtml,
  buildSubtaskDescription
} from './domain/confluenceFormatter.js';
import {
  getJiraIssue,
  getJiraIssueComments,
  addJiraIssueComment,
  saveInterviewKit,
  loadInterviewKit,
  saveDecisionMemo,
  loadDecisionMemo,
  loadHumanApproval,
  loadApprovalHistory,
  appendHumanApproval,
  getJiraUserByAccountId,
  saveSubtaskAssignments,
  loadSubtaskAssignments,
  savePublishedPages,
  loadPublishedPages,
  getConfluencePageById,
  findConfluencePageByTitle,
  listConfluencePages,
  listConfluenceSpaces,
  createConfluencePage,
  upsertConfluencePage,
  listJiraProjects,
  getProjectIssueTypes,
  searchJiraIssues,
  createJiraIssue,
  linkJiraIssues
} from './services/atlassianService.js';

const CONFLUENCE_PUBLISH_COMMENT_MARKER = '[INTERVIEW LOOP KIT — CONFLUENCE PUBLISHED]';
const HUMAN_AUDIT_COMMENT_MARKER = '[INTERVIEW LOOP KIT — HUMAN DECISION AUDIT]';

/**
 * Shared orchestration for building and storing an Interview Kit.
 * Used by:
 * 1. Rovo Agent (`interview-kit-builder`)
 * 2. Atlassian MCP (`rovo:mcp` -> `build-interview-kit`)
 * 3. Jira Issue Panel (`jira:issuePanel`) & Confluence Content Action (`confluence:contentAction`)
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
 * Shared idempotent orchestration to create 1 Jira sub-task (or linked Task fallback)
 * per competency in the stored Interview Kit.
 */
async function executeCreateInterviewerSubtasks({ issueKey }) {
  if (!issueKey) {
    throw new Error('issueKey is required.');
  }
  const [issue, kit, existingAssignments] = await Promise.all([
    getJiraIssue(issueKey),
    loadInterviewKit(issueKey),
    loadSubtaskAssignments(issueKey)
  ]);

  if (!kit || !Array.isArray(kit.competencies) || kit.competencies.length === 0) {
    return { ok: false, error: 'Build an interview kit first before creating interviewer sub-tasks.' };
  }

  const issueTypes = await getProjectIssueTypes(issue.projectKey);
  const subtaskType = issueTypes.find((t) => t.subtask);
  const fallbackTaskType =
    issueTypes.find((t) => !t.subtask && /task|story|candidate/i.test(t.name)) ||
    issueTypes.find((t) => !t.subtask) ||
    issueTypes[0];

  if (!subtaskType && !fallbackTaskType) {
    return { ok: false, error: `No creatable issue type found in project ${issue.projectKey}.` };
  }

  const liveSubtasks = Array.isArray(issue.subtasks) ? issue.subtasks : [];
  const assignments = [...existingAssignments];
  let createdCount = 0;
  let skippedCount = 0;

  for (const comp of kit.competencies) {
    const expectedSummary = `[Interview] ${comp.name} — ${comp.interviewerRole}`.slice(0, 250);

    // Idempotency check against KVS record or live Jira subtasks on the parent issue
    const alreadyInKvs = assignments.find((a) => a.competencyId === comp.id && a.issueKey);
    const alreadyInJira = liveSubtasks.find(
      (st) => st.summary && st.summary.toLowerCase().includes(comp.name.toLowerCase())
    );

    if (alreadyInKvs) {
      skippedCount += 1;
      continue;
    }

    if (alreadyInJira) {
      assignments.push({
        competencyId: comp.id,
        competencyName: comp.name,
        interviewerRole: comp.interviewerRole,
        issueKey: alreadyInJira.key,
        summary: alreadyInJira.summary,
        status: alreadyInJira.status || 'To Do',
        mode: 'subtask',
        createdAt: new Date().toISOString()
      });
      skippedCount += 1;
      continue;
    }

    const descriptionText = buildSubtaskDescription({
      kit,
      competency: comp,
      parentIssueKey: issue.key,
      candidateName: issue.summary
    });

    let createdIssue = null;
    let mode = 'subtask';

    if (subtaskType && !issue.isSubtask) {
      try {
        createdIssue = await createJiraIssue({
          projectKey: issue.projectKey,
          issueTypeId: subtaskType.id,
          summary: expectedSummary,
          descriptionText,
          labels: ['interview-loop-subtask'],
          parentKey: issue.key
        });
      } catch (err) {
        console.warn(`Sub-task creation fell back to linked Task for ${issue.key}/${comp.id}:`, err.message);
      }
    }

    if (!createdIssue) {
      mode = 'linked-task';
      createdIssue = await createJiraIssue({
        projectKey: issue.projectKey,
        issueTypeId: fallbackTaskType.id,
        summary: expectedSummary,
        descriptionText,
        labels: ['interview-loop-subtask']
      });
      await linkJiraIssues({
        inwardIssueKey: issue.key,
        outwardIssueKey: createdIssue.key,
        linkTypeName: 'Relates'
      });
    }

    assignments.push({
      competencyId: comp.id,
      competencyName: comp.name,
      interviewerRole: comp.interviewerRole,
      issueKey: createdIssue.key,
      summary: expectedSummary,
      status: 'To Do',
      mode,
      createdAt: new Date().toISOString()
    });
    createdCount += 1;
  }

  await saveSubtaskAssignments(issue.key, assignments);

  return {
    ok: true,
    issueKey: issue.key,
    createdCount,
    skippedCount,
    subtasks: assignments
  };
}

/**
 * Resolve target Confluence spaceId: explicit input > linked JD page's space > first global space.
 */
async function resolveTargetConfluenceSpaceId({ requestedSpaceId, kit }) {
  if (requestedSpaceId && String(requestedSpaceId).trim()) {
    return String(requestedSpaceId).trim();
  }
  if (kit?.source?.type === 'confluence-page' && kit?.source?.ref) {
    try {
      const sourcePage = await getConfluencePageById(kit.source.ref);
      if (sourcePage.spaceId) return sourcePage.spaceId;
    } catch {
      // Fall through to space listing
    }
  }
  const spaces = await listConfluenceSpaces();
  if (spaces.length === 0) {
    throw new Error('No Confluence spaces found on this site.');
  }
  const preferred = spaces.find((s) => s.type === 'global') || spaces[0];
  return preferred.id;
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
// 1. Rovo Agent & Atlassian MCP Action Handlers (Unchanged compatibility layer)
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
    const [issue, comments, kit, memo, approval, approvalHistory, subtasks, publishedPages, currentUser] = await Promise.all([
      getJiraIssue(issueKey),
      getJiraIssueComments(issueKey),
      loadInterviewKit(issueKey),
      loadDecisionMemo(issueKey),
      loadHumanApproval(issueKey),
      loadApprovalHistory(issueKey),
      loadSubtaskAssignments(issueKey),
      loadPublishedPages(issueKey),
      context?.accountId ? getJiraUserByAccountId(context.accountId) : Promise.resolve(null)
    ]);

    let confluencePages = [];
    let confluenceSpaces = [];
    try {
      [confluencePages, confluenceSpaces] = await Promise.all([
        listConfluencePages(15),
        listConfluenceSpaces()
      ]);
    } catch (err) {
      console.warn('Confluence optional lookup skipped:', err.message);
    }

    return {
      ok: true,
      issue,
      commentCount: comments.length,
      kit: kit || null,
      memo: memo || null,
      approval: approval || null,
      approvalHistory,
      currentUser: currentUser || null,
      subtasks,
      publishedPages,
      confluencePages,
      confluenceSpaces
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
    const {
      decision,
      rationale,
      reviewerName,
      acknowledgeUnresolvedFlags = false,
      postAuditComment = false
    } = payload || {};
    if (!decision || !rationale || String(rationale).trim().length < 10) {
      return { ok: false, error: 'Please choose a human decision and enter at least 10 characters of rationale.' };
    }

    const memo = await loadDecisionMemo(issueKey);
    const gate = evaluateApprovalGovernanceGate({
      memo,
      decision,
      acknowledgeUnresolvedFlags: Boolean(acknowledgeUnresolvedFlags)
    });
    if (!gate.allowed) {
      return {
        ok: false,
        requiresFlagAcknowledgement: true,
        unresolvedFlags: gate.unresolvedFlags,
        error: gate.reason
      };
    }

    let resolvedReviewerName = String(reviewerName || '').trim();
    if (!resolvedReviewerName && context?.accountId) {
      const user = await getJiraUserByAccountId(context.accountId);
      resolvedReviewerName = user?.displayName || '';
    }
    if (!resolvedReviewerName) {
      resolvedReviewerName = 'Hiring Manager';
    }

    const { approval, history } = await appendHumanApproval(issueKey, {
      issueKey,
      decision,
      rationale: String(rationale).trim(),
      reviewerName: resolvedReviewerName,
      reviewerAccountId: context?.accountId || 'unknown',
      approvedAt: new Date().toISOString(),
      unresolvedFlagsAtApproval: gate.unresolvedFlags,
      flagsExplicitlyAcknowledged: gate.acknowledged
    });

    let postedAuditCommentId = null;
    if (postAuditComment) {
      const ackNote = gate.acknowledged
        ? `Unresolved Flags Explicitly Acknowledged: YES (bias=${gate.unresolvedFlags.biasFlagCount}, missing=${gate.unresolvedFlags.missingScoreCount}, calibration=${gate.unresolvedFlags.calibrationGapCount})`
        : 'Unresolved Flags Explicitly Acknowledged: N/A';
      const posted = await addJiraIssueComment(
        issueKey,
        [
          HUMAN_AUDIT_COMMENT_MARKER,
          `Audit Entry #${approval.sequence} (${approval.entryId})`,
          `Human Decision: ${approval.decision.replace(/_/g, ' ')}`,
          `Approving Manager: ${approval.reviewerName} (Account: ${approval.reviewerAccountId})`,
          `Timestamp (UTC): ${approval.approvedAt}`,
          ackNote,
          `Evidence-Based Rationale: ${approval.rationale}`
        ].join('\n')
      );
      postedAuditCommentId = posted?.id || null;
    }

    return {
      ok: true,
      approval,
      approvalHistory: history,
      postedAuditCommentId
    };
  },

  async createInterviewerSubtasks({ context }) {
    const issueKey = context?.extension?.issue?.key;
    if (!issueKey) {
      return { ok: false, error: 'Could not determine Jira issue key from panel context.' };
    }
    try {
      return await executeCreateInterviewerSubtasks({ issueKey });
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async publishKitToConfluence({ payload, context }) {
    const issueKey = context?.extension?.issue?.key;
    if (!issueKey) {
      return { ok: false, error: 'Could not determine Jira issue key from panel context.' };
    }
    try {
      const [issue, kit, publishedPages] = await Promise.all([
        getJiraIssue(issueKey),
        loadInterviewKit(issueKey),
        loadPublishedPages(issueKey)
      ]);
      if (!kit) {
        return { ok: false, error: 'Build an interview kit first before publishing to Confluence.' };
      }

      const spaceId = await resolveTargetConfluenceSpaceId({
        requestedSpaceId: payload?.spaceId,
        kit
      });
      const title = `Interview Kit: ${kit.roleTitle} (${issue.key})`.slice(0, 250);
      const htmlBody = buildInterviewKitConfluenceHtml({
        kit,
        issueKey: issue.key,
        candidateName: issue.summary
      });

      const page = await upsertConfluencePage({
        spaceId,
        title,
        htmlBody,
        existingPageId: publishedPages?.kitPage?.pageId || null,
        versionMessage: `Published Interview Kit for ${issue.key}`
      });

      const kitPageRecord = {
        pageId: page.id,
        title: page.title,
        spaceId: page.spaceId,
        webUrlPath: page.webUrlPath,
        versionNumber: page.versionNumber,
        publishedAt: new Date().toISOString()
      };
      const updatedPublished = { ...publishedPages, kitPage: kitPageRecord };
      await savePublishedPages(issue.key, updatedPublished);

      await addJiraIssueComment(
        issue.key,
        [
          CONFLUENCE_PUBLISH_COMMENT_MARKER,
          `Published Interview Kit to Confluence: "${page.title}" (Page ID: ${page.id}, v${page.versionNumber})`,
          `Path: ${page.webUrlPath}`
        ].join('\n')
      );

      return {
        ok: true,
        page: kitPageRecord,
        created: page.created,
        updated: page.updated
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async publishDecisionBriefToConfluence({ payload, context }) {
    const issueKey = context?.extension?.issue?.key;
    if (!issueKey) {
      return { ok: false, error: 'Could not determine Jira issue key from panel context.' };
    }
    try {
      const [issue, kit, memo, approval, approvalHistory, publishedPages] = await Promise.all([
        getJiraIssue(issueKey),
        loadInterviewKit(issueKey),
        loadDecisionMemo(issueKey),
        loadHumanApproval(issueKey),
        loadApprovalHistory(issueKey),
        loadPublishedPages(issueKey)
      ]);
      if (!memo) {
        return { ok: false, error: 'Draft a decision memo first before publishing to Confluence.' };
      }

      const spaceId = await resolveTargetConfluenceSpaceId({
        requestedSpaceId: payload?.spaceId,
        kit
      });
      const statusTag = approval ? 'Approved' : 'Draft';
      const title = `Hiring Decision Brief: ${issue.summary} (${issue.key})`.slice(0, 250);
      const htmlBody = buildDecisionBriefConfluenceHtml({
        kit,
        memo,
        approval,
        approvalHistory,
        issueKey: issue.key
      });

      const page = await upsertConfluencePage({
        spaceId,
        title,
        htmlBody,
        existingPageId: publishedPages?.decisionPage?.pageId || null,
        versionMessage: `Published ${statusTag} Hiring Decision Brief for ${issue.key}`
      });

      const decisionPageRecord = {
        pageId: page.id,
        title: page.title,
        spaceId: page.spaceId,
        webUrlPath: page.webUrlPath,
        versionNumber: page.versionNumber,
        approvalStatus: approval ? approval.decision : 'DRAFT_PENDING_HUMAN_APPROVAL',
        publishedAt: new Date().toISOString()
      };
      const updatedPublished = { ...publishedPages, decisionPage: decisionPageRecord };
      await savePublishedPages(issue.key, updatedPublished);

      await addJiraIssueComment(
        issue.key,
        [
          CONFLUENCE_PUBLISH_COMMENT_MARKER,
          `Published Hiring Decision Brief (${statusTag}) to Confluence: "${page.title}" (Page ID: ${page.id}, v${page.versionNumber})`,
          `Path: ${page.webUrlPath}`
        ].join('\n')
      );

      return {
        ok: true,
        page: decisionPageRecord,
        created: page.created,
        updated: page.updated
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
};

// ============================================================================
// 3. Jira Project Page Resolver (`jira:projectPage` — Hiring Loop Hub + 1-Click Demo)
// ============================================================================

export const hubResolvers = {
  async getProjectHubState({ payload, context }) {
    const projectKey = (payload?.projectKey || context?.extension?.project?.key || '').trim();
    if (!projectKey) {
      return { ok: false, error: 'Could not determine Jira project key from project page context.' };
    }

    try {
      const [rawIssues, confluenceSpaces] = await Promise.all([
        searchJiraIssues(`project = "${projectKey}" ORDER BY updated DESC`, { maxResults: 25 }),
        listConfluenceSpaces().catch(() => [])
      ]);

      // Exclude interviewer sub-tasks from candidate pipeline table
      const candidateIssues = rawIssues.filter(
        (i) => !i.isSubtask && !(i.labels || []).includes('interview-loop-subtask')
      );

      const candidates = await Promise.all(
        candidateIssues.map(async (issue) => {
          const [kit, memo, approval, approvalHistory, subtasks, publishedPages] = await Promise.all([
            loadInterviewKit(issue.key),
            loadDecisionMemo(issue.key),
            loadHumanApproval(issue.key),
            loadApprovalHistory(issue.key),
            loadSubtaskAssignments(issue.key),
            loadPublishedPages(issue.key)
          ]);

          const competencyCount = kit?.competencies?.length || 0;
          const evidenceRows = memo?.evidenceTable || [];
          const scoredRows = evidenceRows.filter((r) => r.scoreCount > 0 && r.averageScore !== null);
          const averageScore = scoredRows.length > 0
            ? Number((scoredRows.reduce((sum, r) => sum + r.averageScore, 0) / scoredRows.length).toFixed(2))
            : null;

          return {
            key: issue.key,
            summary: issue.summary,
            jiraStatus: issue.status,
            roleTitle: kit?.roleTitle || 'Kit not built yet',
            workplaceSetting: kit?.workplaceSetting || null,
            hasKit: Boolean(kit),
            competencyCount,
            customCompetencyCount: kit?.customCompetencyCount || 0,
            scoredCount: scoredRows.length,
            averageScore,
            hasMemo: Boolean(memo),
            evidenceReadiness: memo?.evidenceReadiness || 'NOT_ANALYZED',
            vagueFlagCount: memo?.vagueJudgementFlags?.length || 0,
            biasFlagCount: memo?.biasRiskFlags?.length || 0,
            missingScoreCount: memo?.missingScores?.length || 0,
            calibrationGapCount: memo?.calibrationGaps?.length || 0,
            approvalDecision: approval?.decision || null,
            approvalHistoryCount: approvalHistory.length,
            reviewerName: approval?.reviewerName || null,
            approvedAt: approval?.approvedAt || null,
            subtaskCount: subtasks.length,
            hasPublishedKit: Boolean(publishedPages?.kitPage),
            hasPublishedDecision: Boolean(publishedPages?.decisionPage),
            isDemo: (issue.labels || []).includes('interview-loop-demo')
          };
        })
      );

      const kpis = {
        totalCandidates: candidates.length,
        kitsReady: candidates.filter((c) => c.hasKit).length,
        calibrationGapCandidates: candidates.filter((c) => c.calibrationGapCount > 0).length,
        biasOrMissingCandidates: candidates.filter(
          (c) => c.biasFlagCount > 0 || c.missingScoreCount > 0 || c.vagueFlagCount > 0
        ).length,
        biasRiskCandidates: candidates.filter((c) => c.biasFlagCount > 0).length,
        humanApprovedCount: candidates.filter((c) => Boolean(c.approvalDecision)).length
      };

      return {
        ok: true,
        projectKey,
        kpis,
        candidates,
        confluenceSpaces
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async loadSampleHiringLoop({ payload, context }) {
    const projectKey = (payload?.projectKey || context?.extension?.project?.key || '').trim();
    if (!projectKey) {
      return { ok: false, error: 'Could not determine target Jira project key.' };
    }

    try {
      // 1. Optional Confluence JD page creation (idempotent; degrades cleanly if Confluence has no space)
      let jdPage = null;
      let jdCreated = false;
      let confluenceWarning = null;
      try {
        const spaces = await listConfluenceSpaces();
        const targetSpace =
          (payload?.spaceId && spaces.find((s) => s.id === String(payload.spaceId))) ||
          spaces.find((s) => s.type === 'global') ||
          spaces[0];

        if (targetSpace) {
          const existingPages = await listConfluencePages(50);
          const existingJd = existingPages.find((p) => p.title === DEMO_DATASET.confluencePage.title);
          if (existingJd) {
            jdPage = await getConfluencePageById(existingJd.id);
          } else {
            jdPage = await createConfluencePage({
              spaceId: targetSpace.id,
              title: DEMO_DATASET.confluencePage.title,
              htmlBody: DEMO_DATASET.confluencePage.htmlBody
            });
            jdCreated = true;
          }
        }
      } catch (err) {
        confluenceWarning = `Confluence JD skipped (${err.message}); using Jira descriptions instead.`;
      }

      // 2. Resolve non-subtask Jira issue type for this project
      const issueTypes = await getProjectIssueTypes(projectKey);
      const taskType =
        issueTypes.find((t) => !t.subtask && /task|story|candidate/i.test(t.name)) ||
        issueTypes.find((t) => !t.subtask) ||
        issueTypes[0];
      if (!taskType) {
        return { ok: false, error: `No standard issue type found in project ${projectKey}.` };
      }

      // 3. Find existing demo candidates in this project (idempotent by summary)
      const existingDemoIssues = await searchJiraIssues(
        `project = "${projectKey}" AND labels = "interview-loop-demo"`,
        { maxResults: 25 }
      );

      const seededCandidates = [];
      let createdCount = 0;
      let reusedCount = 0;

      for (const spec of DEMO_DATASET.candidates) {
        let issueRecord = existingDemoIssues.find((i) => i.summary === spec.summary);
        let created = false;

        if (!issueRecord) {
          const descriptionText = jdPage
            ? spec.descriptionTemplate(jdPage.id)
            : `${spec.descriptionTemplate('inline-jira')}\n\n${DEMO_DATASET.confluencePage.title}\nClinic Operations & Family Care Coordinator: patient check-in, EHR scheduling accuracy, anxious parent de-escalation, strict hygiene & HIPAA checklists, shift handoffs.`;

          const createdIssue = await createJiraIssue({
            projectKey,
            issueTypeId: taskType.id,
            summary: spec.summary,
            descriptionText,
            labels: spec.labels
          });
          issueRecord = { id: createdIssue.id, key: createdIssue.key, summary: spec.summary };
          created = true;
          createdCount += 1;

          for (const commentText of spec.comments) {
            await addJiraIssueComment(issueRecord.key, commentText);
          }
        } else {
          reusedCount += 1;
        }

        // Ensure kit & draft memo exist without erasing any existing human approval
        const existingKit = await loadInterviewKit(issueRecord.key);
        if (!existingKit) {
          await executeBuildInterviewKit({
            issueKey: issueRecord.key,
            confluencePageId: jdPage ? jdPage.id : ''
          });
        }
        const existingMemo = await loadDecisionMemo(issueRecord.key);
        if (!existingMemo) {
          await executeAnalyzeCandidateFeedback({
            issueKey: issueRecord.key,
            postDraftComment: false
          });
        }

        seededCandidates.push({
          key: issueRecord.key,
          summary: issueRecord.summary,
          created
        });
      }

      return {
        ok: true,
        projectKey,
        createdCount,
        reusedCount,
        confluenceWarning,
        confluence: jdPage
          ? {
              pageId: jdPage.id,
              title: jdPage.title,
              webUrlPath: jdPage.webUrlPath,
              created: jdCreated
            }
          : null,
        candidates: seededCandidates
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
};

// ============================================================================
// 4. Confluence Content Action Resolver (`confluence:contentAction` — JD -> Jira Loop)
// ============================================================================

export const confluenceActionResolvers = {
  async getConfluenceActionState({ context }) {
    const contentId = context?.extension?.content?.id || context?.extension?.contentId || '';
    if (!contentId) {
      return { ok: false, error: 'Could not determine Confluence page ID from context.' };
    }

    try {
      const [page, projects] = await Promise.all([
        getConfluencePageById(contentId),
        listJiraProjects()
      ]);

      const cleanedRoleTitle = page.title.replace(/^job\s+description\s*[:—-]\s*/i, '').trim() || page.title;
      const previewKit = generateInterviewKit({
        roleTitle: cleanedRoleTitle,
        jdText: page.bodyStorage,
        sourceType: 'confluence-page',
        sourceRef: page.id,
        sourceTitle: page.title
      });

      return {
        ok: true,
        page: {
          id: page.id,
          title: page.title,
          spaceId: page.spaceId,
          webUrlPath: page.webUrlPath
        },
        projects,
        preview: {
          roleTitle: previewKit.roleTitle,
          workplaceSetting: previewKit.workplaceSetting,
          competencies: previewKit.competencies.map((c) => ({
            id: c.id,
            name: c.name,
            interviewerRole: c.interviewerRole
          }))
        }
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async createCandidateFromJd({ payload, context }) {
    const contentId = String(
      payload?.confluencePageId || context?.extension?.content?.id || context?.extension?.contentId || ''
    ).trim();
    const projectKey = String(payload?.projectKey || '').trim();
    const candidateName = String(payload?.candidateName || '').trim();
    const roleTitleInput = String(payload?.roleTitle || '').trim();
    const createSubtasks = Boolean(payload?.createSubtasks);

    if (!contentId) {
      return { ok: false, error: 'Confluence JD page ID is required.' };
    }
    if (!projectKey) {
      return { ok: false, error: 'Please select a target Jira project.' };
    }
    if (!candidateName) {
      return { ok: false, error: 'Please enter the candidate name.' };
    }

    try {
      const [page, issueTypes] = await Promise.all([
        getConfluencePageById(contentId),
        getProjectIssueTypes(projectKey)
      ]);

      const taskType =
        issueTypes.find((t) => !t.subtask && /task|story|candidate/i.test(t.name)) ||
        issueTypes.find((t) => !t.subtask) ||
        issueTypes[0];

      if (!taskType) {
        return { ok: false, error: `No standard issue type found in Jira project ${projectKey}.` };
      }

      const resolvedRole =
        roleTitleInput || page.title.replace(/^job\s+description\s*[:—-]\s*/i, '').trim() || page.title;
      const summary = `Candidate: ${candidateName} — ${resolvedRole}`.slice(0, 250);
      const descriptionText = [
        `Candidate: ${candidateName}`,
        `Role: ${resolvedRole}`,
        `Confluence JD Page ID: ${page.id}`,
        `Confluence JD Title: ${page.title}`,
        'Created via Interview Loop Kit from Confluence Job Description.'
      ].join('\n');

      const created = await createJiraIssue({
        projectKey,
        issueTypeId: taskType.id,
        summary,
        descriptionText,
        labels: ['interview-loop-candidate']
      });

      const built = await executeBuildInterviewKit({
        issueKey: created.key,
        confluencePageId: page.id,
        roleTitle: resolvedRole
      });

      let subtasksResult = null;
      if (createSubtasks) {
        subtasksResult = await executeCreateInterviewerSubtasks({ issueKey: created.key });
      }

      return {
        ok: true,
        issueKey: created.key,
        summary,
        roleTitle: built.kit.roleTitle,
        competencyCount: built.kit.competencies.length,
        subtasksCreated: subtasksResult?.createdCount || 0
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
};

// ============================================================================
// Wire Forge Resolvers
// ============================================================================

const ResolverClass = typeof Resolver === 'function' ? Resolver : Resolver.default;

function buildResolverHandler(definitions) {
  const r = new ResolverClass();
  for (const [name, fn] of Object.entries(definitions)) {
    r.define(name, fn);
  }
  return r.getDefinitions();
}

export const panelHandler = buildResolverHandler(panelResolvers);
export const hubHandler = buildResolverHandler(hubResolvers);
export const confluenceActionHandler = buildResolverHandler(confluenceActionResolvers);
