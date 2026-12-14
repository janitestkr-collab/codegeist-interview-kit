import Resolver from '@forge/resolver';
import {
  computeAmbiguousCompetencyNumbers,
  computeCustomCompetencyRef,
  computeSourceContentHash,
  generateInterviewKit,
  hydrateCustomCriteria
} from './domain/kitEngine.js';
import {
  analyzeInterviewerFeedback,
  computeEvidenceFingerprint,
  evaluateApprovalGovernanceGate,
  evaluateDraftCommentPublishGate,
  isAppGeneratedComment,
  isCompleteMemo,
  isRestrictedJiraComment,
  CONFLUENCE_PUBLISH_COMMENT_MARKER,
  HUMAN_AUDIT_COMMENT_MARKER
} from './domain/feedbackEngine.js';
import { DECISION_STATUS, deriveDecisionView, isKitOutdated } from './domain/decisionModel.js';
import { DEMO_DATASET } from './domain/demoSeedData.js';
import {
  buildAppPageOwnershipMarker,
  buildInterviewKitConfluenceHtml,
  buildDecisionBriefConfluenceHtml,
  buildSubtaskDescription
} from './domain/confluenceFormatter.js';
import {
  getCurrentJiraUser,
  getJiraUserByAccountId,
  getUserIssuePermissions,
  getUserProjectPermissions,
  getJiraIssue,
  getJiraIssueCommentsPaginated,
  addJiraIssueComment,
  saveInterviewKit,
  loadInterviewKit,
  loadLegacyKitReference,
  saveDecisionMemoMeta,
  loadDecisionMemoMeta,
  recordAppCreatedCommentId,
  loadAppCreatedCommentIds,
  recordImmutableDecision,
  loadIssueDecisions,
  anonymizeApproverAccountInIssueDecisions,
  saveSubtaskAssignments,
  loadSubtaskAssignments,
  savePublishedPages,
  loadPublishedPages,
  getConfluencePageById,
  findConfluencePageByTitle,
  listConfluencePages,
  listConfluenceSpaces,
  createConfluencePage,
  publishAppOwnedConfluencePage,
  listJiraProjects,
  getProjectIssueTypes,
  searchJiraIssues,
  createJiraIssue,
  linkJiraIssues
} from './services/atlassianService.js';

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9_]{0,19}-\d+$/;

function requireAuthenticatedAccountId(context) {
  const acct = String(context?.accountId || '').trim();
  if (!acct || acct.toLowerCase() === 'unknown') {
    throw new Error('Authentication required: a verified Atlassian user accountId is required for this operation.');
  }
  return acct;
}

function validateIssueKey(rawKey) {
  const key = String(rawKey || '').trim().toUpperCase();
  if (!ISSUE_KEY_RE.test(key)) {
    throw new Error(`Invalid Jira issueKey "${rawKey || ''}". Expected format such as HIRE-1.`);
  }
  return key;
}

/**
 * Verify that the invoking user (via api.asUser()) still has Confluence read access
 * to the original JD page when a stored kit was derived from Confluence. Fails CLOSED.
 */
async function verifyCallerKitSourceAccess(kit, pageAccessCache = null) {
  if (!kit || kit.source?.type !== 'confluence-page' || !kit.source?.ref) {
    return { allowed: true, sourceContentHash: null };
  }
  const pageId = String(kit.source.ref).trim();
  if (!pageId) return { allowed: true, sourceContentHash: null };

  if (pageAccessCache && pageAccessCache.has(pageId)) {
    return pageAccessCache.get(pageId);
  }
  try {
    const page = await getConfluencePageById(pageId);
    const result = {
      allowed: true,
      sourceContentHash: computeSourceContentHash(page.bodyStorage || ''),
      sourceVersionNumber: page.versionNumber || 1,
      // In-memory only (never persisted): used to show custom criteria from the live JD
      sourceText: page.bodyStorage || ''
    };
    if (pageAccessCache) pageAccessCache.set(pageId, result);
    return result;
  } catch (err) {
    const result = {
      allowed: false,
      status: err?.status || 403,
      sourceContentHash: null,
      error: `Source access restricted: you do not have Confluence read permission for the source Job Description page (ID ${pageId}).`
    };
    if (pageAccessCache) pageAccessCache.set(pageId, result);
    return result;
  }
}

function resolveLiveSourceContentHash(kit, issue, sourceAccess = null) {
  if (!kit) return null;
  if (kit.source?.type === 'confluence-page') {
    return sourceAccess?.sourceContentHash || kit.source?.contentHash || null;
  }
  if (kit.source?.type === 'jira-description' && typeof issue?.descriptionText === 'string') {
    return computeSourceContentHash(issue.descriptionText);
  }
  return kit.source?.contentHash || null;
}

/**
 * Display copy of a stored kit: custom-competency criteria come from the live JD the caller was just
 * verified to read (KVS keeps only placeholders). Never persist or fingerprint the result.
 */
function presentKit(kit, issue, sourceAccess = null) {
  if (!kit) return null;
  const liveText =
    kit.source?.type === 'confluence-page'
      ? sourceAccess?.sourceText || ''
      : kit.source?.type === 'jira-description'
        ? issue?.descriptionText || ''
        : '';
  return hydrateCustomCriteria(kit, liveText);
}

/**
 * The one read path for "the current decision" (docs/DECISION_MODEL.md §9). The issue panel, the
 * Hiring Loop Hub, the get-interview-kit / analyze actions, Decision Brief publishing and the
 * post-write approval response all call this; no surface selects a decision on its own.
 * `kit` must be the STORED kit (never a hydrated display copy) so fingerprints match.
 */
async function readCurrentDecisionView({
  issueKey,
  kit,
  issue,
  commentsData = null,
  appCommentIds = null,
  sourceAccess = null,
  includeHistory = true
}) {
  const liveSourceContentHash = resolveLiveSourceContentHash(kit, issue, sourceAccess);
  const liveEvidenceFingerprint =
    kit && commentsData
      ? computeEvidenceFingerprint({
          kit,
          comments: commentsData.comments,
          commentsTruncated: commentsData.truncated,
          appCommentIds,
          liveSourceContentHash
        })
      : null;
  const kitOutdated = isKitOutdated(kit, liveSourceContentHash);
  const log = await loadIssueDecisions(issueKey, { includeHistory });
  const view = deriveDecisionView({
    latestDecision: log.latestDecision,
    liveEvidenceFingerprint,
    kitOutdated,
    readStatus: log.decisionReadStatus
  });
  return { ...log, ...view, liveEvidenceFingerprint, liveSourceContentHash, kitOutdated };
}

/**
 * Load everything readCurrentDecisionView needs for one issue (used by callers that do not
 * already hold the live issue, kit and comments).
 */
async function loadDecisionViewForIssue(issueKey) {
  const [issue, kit, commentsData, appCommentIds] = await Promise.all([
    getJiraIssue(issueKey),
    loadInterviewKit(issueKey),
    getJiraIssueCommentsPaginated(issueKey),
    loadAppCreatedCommentIds(issueKey)
  ]);
  const sourceAccess = kit ? await verifyCallerKitSourceAccess(kit) : { allowed: true, sourceContentHash: null };
  if (!sourceAccess.allowed) {
    return { sourceAccessDenied: true, error: sourceAccess.error };
  }
  return readCurrentDecisionView({ issueKey, kit, issue, commentsData, appCommentIds, sourceAccess });
}

/**
 * Compute live caller-scoped evidence memo & memo freshness strictly from the invoking user's
 * currently visible unrestricted Jira comments and live JD source hash. Decision status is NOT
 * decided here — it comes from readCurrentDecisionView().
 */
function evaluateLiveEvidenceState({
  kit,
  memoMeta,
  latestDecision = null,
  commentsData,
  appCommentIds,
  candidateName = '',
  issueKey = '',
  liveSourceContentHash = null
}) {
  const comments = commentsData?.comments || [];
  const truncated = Boolean(commentsData?.truncated);
  const excludedRestrictedCommentCount = comments.filter(
    (c) => !isAppGeneratedComment(c, appCommentIds) && isRestrictedJiraComment(c)
  ).length;
  const callerUnrestrictedTotal = truncated
    ? null
    : Math.max(0, (commentsData?.total ?? comments.length) - excludedRestrictedCommentCount);

  if (!kit) {
    return {
      memo: null,
      liveMemo: null,
      liveEvidenceFingerprint: null,
      memoIsStale: false,
      excludedRestrictedCommentCount
    };
  }

  const liveMemo = analyzeInterviewerFeedback({
    kit,
    comments,
    commentsTruncated: truncated,
    totalCommentCount: callerUnrestrictedTotal,
    candidateName,
    issueKey,
    appCommentIds,
    liveSourceContentHash
  });
  const liveEvidenceFingerprint = liveMemo.evidenceFingerprint;
  const hasAnalyzedMeta = Boolean(memoMeta && memoMeta.evidenceFingerprint);
  const memoIsStale = Boolean(
    hasAnalyzedMeta && memoMeta.evidenceFingerprint !== liveEvidenceFingerprint
  );

  // Only show the analyzed memo view once the user has triggered Analyze Feedback (or a fingerprint-bound
  // decision exists), and ALWAYS serve the freshly computed liveMemo (zero stale cached quotes or restricted leaks).
  const memo = hasAnalyzedMeta || Boolean(latestDecision?.approvedMemoFingerprint) ? liveMemo : null;

  return {
    memo,
    liveMemo,
    liveEvidenceFingerprint,
    memoIsStale,
    excludedRestrictedCommentCount
  };
}

/**
 * Resolve live Jira display names for KVS approval entries (which store approverAccountId only,
 * avoiding permanent personal display-name caching per Atlassian User Privacy Guidelines).
 */
async function hydrateApprovalDisplayNames(entries = []) {
  const nameCache = new Map();
  const hydrated = [];
  for (const entry of entries) {
    const acctId = entry.approverAccountId || entry.reviewerAccountId || '';
    let resolvedName = entry.reviewerName || '';
    if (acctId && !resolvedName) {
      if (!nameCache.has(acctId)) {
        const user = await getJiraUserByAccountId(acctId);
        nameCache.set(acctId, user?.displayName || `Atlassian User (${acctId.slice(0, 12)})`);
      }
      resolvedName = nameCache.get(acctId);
    }
    hydrated.push({
      ...entry,
      reviewerName: resolvedName || `Atlassian User (${acctId.slice(0, 12) || 'unknown'})`
    });
  }
  return hydrated;
}

/**
 * Merge persisted KVS subtask records with BOTH live native Jira subtasks AND linked
 * fallback [Interview] tasks so cross-product workflows never lose or duplicate tasks.
 */
function mergeSubtasksWithLiveJira(
  kvsSubtasks = [],
  liveJiraSubtasks = [],
  kit = null,
  liveLinkedTasks = []
) {
  const competencies = kit?.competencies || [];
  const compById = new Map(competencies.map((c) => [c.id, c]));
  const byKey = new Map();
  for (const item of kvsSubtasks) {
    if (item?.issueKey) {
      const comp = compById.get(item.competencyId);
      byKey.set(item.issueKey, {
        ...item,
        competencyName: comp?.name || item.competencyName || item.competencyId || 'Interview Competency',
        interviewerRole: comp?.interviewerRole || item.interviewerRole || 'Assigned Interviewer',
        summary: item.summary || (comp ? `[Interview] ${comp.name}` : item.issueKey),
        status: item.status || 'To Do'
      });
    }
  }
  const allLive = [
    ...(liveJiraSubtasks || []).map((st) => ({ ...st, mode: 'subtask' })),
    ...(liveLinkedTasks || []).map((lt) => ({ ...lt, mode: lt.mode || 'linked-task' }))
  ];
  for (const st of allLive) {
    if (!st?.key) continue;
    if (byKey.has(st.key)) {
      const cur = byKey.get(st.key);
      byKey.set(st.key, {
        ...cur,
        summary: st.summary || cur.summary,
        status: st.status || cur.status
      });
      continue;
    }
    if (!/^\[Interview\]/i.test(st.summary || '')) continue;
    const customRefMatch = st.summary.match(/\[(CC-[0-9A-F]{8})\]/i);
    const customNumMatch = st.summary.match(/Custom\s+Competency\s*#\s*(\d+)/i);
    const matchedComp = customRefMatch
      ? competencies.find(
          (c) => Boolean(c.isCustom) && (c.stableRef || computeCustomCompetencyRef(c.name)) === customRefMatch[1].toUpperCase()
        )
      : (customNumMatch
          ? competencies.find((c, idx) => Boolean(c.isCustom) && Number(c.order || idx + 1) === Number(customNumMatch[1]))
          : null) ||
        competencies.find((c) => st.summary.toLowerCase().includes(c.name.toLowerCase()));
    const parts = st.summary.replace(/^\[Interview\]\s*/i, '').split(/\s+—\s+/);
    byKey.set(st.key, {
      competencyId: matchedComp?.id || `jira-${st.key.toLowerCase()}`,
      competencyName: matchedComp?.name || parts[0] || st.summary,
      interviewerRole: matchedComp?.interviewerRole || parts[1] || 'Assigned Reviewer',
      issueKey: st.key,
      summary: st.summary,
      status: st.status || 'To Do',
      mode: st.mode || 'subtask'
    });
  }
  return [...byKey.values()];
}

/**
 * Shared orchestration for building and storing an Interview Kit inside Jira's KVS.
 * Enforces caller's Jira edit permission and user-scoped Confluence read access.
 */
async function executeBuildInterviewKit({ issueKey, confluencePageId, confluencePageTitle, roleTitle, context }) {
  requireAuthenticatedAccountId(context);
  const validKey = validateIssueKey(issueKey);
  const perms = await getUserIssuePermissions(validKey);
  if (!perms.canBrowse || !perms.canEdit) {
    throw new Error(`Permission denied: building or refreshing an interview kit on ${validKey} requires Jira browse and edit issue permissions.`);
  }

  const issue = await getJiraIssue(validKey);

  let jdText = issue.descriptionText;
  let sourceType = 'jira-description';
  let sourceRef = issue.key;
  let sourceTitle = issue.key;
  let sourceFallbackWarning = null;
  let pendingConfluenceJdId = null;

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
    const refMatch = issue.descriptionText.match(/Confluence\s+JD\s+Page\s+ID\s*:\s*(\d+)/i);
    if (refMatch) {
      try {
        const page = await getConfluencePageById(refMatch[1]);
        jdText = page.bodyStorage;
        sourceType = 'confluence-page';
        sourceRef = page.id;
        sourceTitle = page.title;
      } catch (err) {
        pendingConfluenceJdId = refMatch[1];
        sourceFallbackWarning = `Could not read linked Confluence JD Page ID ${refMatch[1]} (${err.message}); initialized temporary fallback from Jira issue description. An authorized Confluence viewer can auto-retry on open.`;
        console.warn('[kit:confluence-fallback]', JSON.stringify({ issueKey: validKey, status: err?.status || 0 }));
      }
    }
  }

  const roleFromDescMatch = issue.descriptionText.match(/^Interview\s+Loop\s+Role\s*:\s*(.+)$/im);
  const resolvedRoleTitle =
    roleTitle ||
    roleFromDescMatch?.[1]?.trim() ||
    (sourceType === 'confluence-page' ? sourceTitle : 'Hiring Role');

  const kit = generateInterviewKit({
    roleTitle: resolvedRoleTitle,
    jdText,
    sourceType,
    sourceRef,
    sourceTitle,
    issueKey: issue.key
  });
  if (pendingConfluenceJdId) {
    kit.pendingConfluenceJdId = pendingConfluenceJdId;
  }
  // Positions whose competency changed across refreshes make number-only feedback references ambiguous
  const previousKit = await loadInterviewKit(issue.key);
  kit.ambiguousCompetencyNumbers = computeAmbiguousCompetencyNumbers(previousKit, kit);

  const { kit: storedKit } = await saveInterviewKit(issue.key, kit);
  return {
    ok: true,
    issueKey: issue.key,
    kit: hydrateCustomCriteria(storedKit, jdText),
    storedKit,
    sourceFallbackWarning
  };
}

/**
 * Shared orchestration for analyzing ALL unrestricted paginated Jira candidate feedback comments
 * and storing ONLY non-PII memo analysis metadata (`memo-meta:<issueKey>`) in KVS.
 */
async function executeAnalyzeCandidateFeedback({
  issueKey,
  postDraftComment = false,
  reviewedMemoFingerprint = '',
  context
}) {
  requireAuthenticatedAccountId(context);
  const validKey = validateIssueKey(issueKey);
  const perms = await getUserIssuePermissions(validKey);
  if (!perms.canBrowse) {
    throw new Error(`Permission denied: you do not have access to view ${validKey}.`);
  }
  if (postDraftComment && !perms.canComment) {
    throw new Error(`Permission denied: posting a draft memo comment on ${validKey} requires Jira Add Comments permission.`);
  }

  const issue = await getJiraIssue(validKey);
  let kit = await loadInterviewKit(issue.key);
  let sourceAccess = { allowed: true, sourceContentHash: null };
  if (!kit || !Array.isArray(kit.competencies) || kit.competencies.length === 0) {
    if (!perms.canEdit) {
      throw new Error(`No interview kit exists on ${validKey}, and you do not have Jira Edit Issue permission to initialize one.`);
    }
    const built = await executeBuildInterviewKit({ issueKey: issue.key, context });
    kit = built.storedKit;
    sourceAccess = { allowed: true, sourceContentHash: kit?.source?.contentHash || null };
  } else {
    sourceAccess = await verifyCallerKitSourceAccess(kit);
    if (!sourceAccess.allowed) {
      throw new Error(sourceAccess.error);
    }
  }

  const liveSourceContentHash = resolveLiveSourceContentHash(kit, issue, sourceAccess);

  const [commentsData, appCommentIds, priorMemoMeta] = await Promise.all([
    getJiraIssueCommentsPaginated(issue.key),
    loadAppCreatedCommentIds(issue.key),
    loadDecisionMemoMeta(issue.key)
  ]);

  const restrictedCount = commentsData.comments.filter(
    (c) => !isAppGeneratedComment(c, appCommentIds) && isRestrictedJiraComment(c)
  ).length;
  const memo = analyzeInterviewerFeedback({
    kit,
    comments: commentsData.comments,
    commentsTruncated: commentsData.truncated,
    totalCommentCount: commentsData.truncated
      ? null
      : Math.max(0, (commentsData.total ?? commentsData.comments.length) - restrictedCount),
    candidateName: issue.summary,
    issueKey: issue.key,
    appCommentIds,
    liveSourceContentHash
  });

  // Persist ONLY non-PII analysis timestamp & fingerprint to KVS (zero comment quotes, names, or counts)
  await saveDecisionMemoMeta(issue.key, memo);
  const kitOutdated = isKitOutdated(kit, liveSourceContentHash);

  let postedCommentId = null;
  let commentError = null;
  let draftCommentBlocked = false;
  let commentPostBlockedReason = null;
  if (postDraftComment) {
    const decisionCheck = await loadIssueDecisions(issue.key, { includeHistory: false });
    const draftGate = evaluateDraftCommentPublishGate({
      kit,
      memo,
      memoMeta: priorMemoMeta,
      kitOutdated,
      decisionReadStatus: decisionCheck.decisionReadStatus,
      reviewedMemoFingerprint: String(reviewedMemoFingerprint || '').trim()
    });
    if (!draftGate.allowed) {
      draftCommentBlocked = true;
      commentPostBlockedReason = draftGate.reason;
      commentError = draftGate.reason;
    } else {
      try {
        const posted = await addJiraIssueComment(issue.key, memo.markdownDraft);
        postedCommentId = posted?.id ? String(posted.id) : null;
        if (postedCommentId) {
          await recordAppCreatedCommentId(issue.key, postedCommentId);
        }
      } catch (err) {
        commentError = err.message;
      }
    }
  }

  return {
    ok: true,
    issueKey: issue.key,
    postedCommentId,
    draftCommentBlocked,
    commentPostBlockedReason,
    commentError,
    kitOutdated,
    kitOutdatedWarning: kitOutdated
      ? 'The job description changed after this interview kit was built. Refresh the interview kit before recording a human decision.'
      : null,
    memo
  };
}

/**
 * Shared idempotent orchestration to create 1 role-based Jira sub-task (or linked Task fallback)
 * per competency in the stored Interview Kit. Reports link failures explicitly.
 */
async function executeCreateInterviewerSubtasks({ issueKey, kitOverride = null, context }) {
  requireAuthenticatedAccountId(context);
  const validKey = validateIssueKey(issueKey);
  const perms = await getUserIssuePermissions(validKey);
  if (!perms.canBrowse || !perms.canCreate) {
    return {
      ok: false,
      error: `Permission denied: creating role-based interview tasks under ${validKey} requires Jira Create Issues permission.`
    };
  }

  const [issue, storedKit, existingAssignments] = await Promise.all([
    getJiraIssue(validKey),
    kitOverride ? Promise.resolve(kitOverride) : loadInterviewKit(validKey),
    kitOverride ? Promise.resolve([]) : loadSubtaskAssignments(validKey)
  ]);
  const baseKit = kitOverride || storedKit;

  if (!baseKit || !Array.isArray(baseKit.competencies) || baseKit.competencies.length === 0) {
    return { ok: false, error: 'Build an interview kit first before creating role-based interview tasks.' };
  }

  // Re-verify Confluence JD source visibility before creating Jira tasks from a Confluence-sourced kit
  const sourceAccess = await verifyCallerKitSourceAccess(baseKit);
  if (!sourceAccess.allowed) {
    return { ok: false, sourceAccessDenied: true, error: sourceAccess.error };
  }
  // Same JD-derived task text as before for non-protected tasks (protected custom tasks stay generic)
  const kit = presentKit(baseKit, issue, sourceAccess);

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
  const liveLinkedTasks = Array.isArray(issue.linkedInterviewTasks) ? issue.linkedInterviewTasks : [];
  const assignments = mergeSubtasksWithLiveJira(existingAssignments, liveSubtasks, kit, liveLinkedTasks);
  let createdCount = 0;
  let skippedCount = 0;
  const linkWarnings = [];

  const isConfluenceSourcedKit = kit.source?.type === 'confluence-page';
  const willUseFallbackTask = !subtaskType || Boolean(issue.isSubtask);
  for (const comp of kit.competencies) {
    // Never copy user-authored Custom Competency names/owners into Confluence-sourced tasks OR fallback linked Tasks
    const hideCustomSummary = Boolean(comp.isCustom) && (isConfluenceSourcedKit || willUseFallbackTask);
    const customTaskLabel = comp.isCustom
      ? `[Interview] Custom Competency #${comp.order || 1} [${comp.stableRef || computeCustomCompetencyRef(comp.name)}] — Assigned Interviewer`
      : null;
    const legacyCustomTaskLabel = `[Interview] Custom Competency #${comp.order || 1} — Assigned Interviewer`;
    const expectedSummary = hideCustomSummary
      ? customTaskLabel
      : `[Interview] ${comp.name} — ${comp.interviewerRole}`.slice(0, 250);

    const alreadyAssigned = assignments.find(
      (a) =>
        a.competencyId === comp.id ||
        (a.summary && a.summary.toLowerCase() === expectedSummary.toLowerCase()) ||
        (hideCustomSummary && a.summary && a.summary.toLowerCase() === legacyCustomTaskLabel.toLowerCase()) ||
        (!comp.isCustom && a.summary && a.summary.toLowerCase().includes(comp.name.toLowerCase()))
    );
    if (alreadyAssigned && alreadyAssigned.issueKey) {
      skippedCount += 1;
      continue;
    }

    let createdIssue = null;
    let mode = 'subtask';
    let linkedOk = true;

    if (subtaskType && !issue.isSubtask) {
      try {
        const subtaskDesc = buildSubtaskDescription({
          kit,
          competency: comp,
          parentIssueKey: issue.key,
          candidateName: issue.summary,
          isFallbackLinkedTask: false
        });
        createdIssue = await createJiraIssue({
          projectKey: issue.projectKey,
          issueTypeId: subtaskType.id,
          summary: expectedSummary,
          descriptionText: subtaskDesc,
          labels: ['interview-loop-subtask'],
          parentKey: issue.key
        });
      } catch {
        console.warn('[subtasks:fallback]', JSON.stringify({ issueKey: issue.key }));
      }
    }

    if (!createdIssue) {
      mode = 'linked-task';
      const fallbackSummary = comp.isCustom ? customTaskLabel : expectedSummary;
      const fallbackDesc = buildSubtaskDescription({
        kit,
        competency: comp,
        parentIssueKey: issue.key,
        candidateName: issue.summary,
        isFallbackLinkedTask: true
      });
      createdIssue = await createJiraIssue({
        projectKey: issue.projectKey,
        issueTypeId: fallbackTaskType.id,
        summary: fallbackSummary,
        descriptionText: fallbackDesc,
        labels: ['interview-loop-subtask']
      });
      const linkRes = await linkJiraIssues({
        inwardIssueKey: issue.key,
        outwardIssueKey: createdIssue.key,
        linkTypeName: 'Relates'
      });
      linkedOk = linkRes.ok;
      if (!linkRes.ok) {
        linkWarnings.push(
          `Created ${createdIssue.key} but linking to ${issue.key} failed (${linkRes.error || linkRes.status || 'unknown error'}).`
        );
      }
    }

    assignments.push({
      competencyId: comp.id,
      competencyName: comp.name,
      interviewerRole: comp.interviewerRole,
      issueKey: createdIssue.key,
      summary: expectedSummary,
      status: 'To Do',
      mode,
      linkedOk,
      createdAt: new Date().toISOString()
    });
    createdCount += 1;
  }

  // Only persist to KVS when running in Jira context (not Confluence's isolated KVS)
  if (!kitOverride) {
    await saveSubtaskAssignments(issue.key, assignments);
  }

  return {
    ok: true,
    issueKey: issue.key,
    createdCount,
    skippedCount,
    linkWarnings,
    subtasks: assignments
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
// 1. Rovo Agent & Atlassian MCP Action Handlers (Existing 3 actions, auth-hardened)
// ============================================================================

export async function buildInterviewKitAction(payload, context) {
  try {
    const issueKey = extractIssueKey(payload);
    const confluencePageId = payload?.confluencePageId || payload?.inputs?.confluencePageId || payload?.context?.confluence?.contentId || '';
    const confluencePageTitle = payload?.confluencePageTitle || payload?.inputs?.confluencePageTitle || '';
    const roleTitle = payload?.roleTitle || payload?.inputs?.roleTitle || '';

    console.log('[rovo:build-interview-kit]', JSON.stringify({ issueKey }));
    const result = await executeBuildInterviewKit({ issueKey, confluencePageId, confluencePageTitle, roleTitle, context });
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
    console.error('[rovo:build-interview-kit] error:', error.message);
    return { success: false, error: error.message };
  }
}

export async function analyzeCandidateFeedbackAction(payload, context) {
  try {
    const issueKey = extractIssueKey(payload);
    const postDraftComment = Boolean(payload?.postDraftComment ?? payload?.inputs?.postDraftComment ?? false);
    const rawReviewedFp =
      payload?.reviewedMemoFingerprint ??
      payload?.inputs?.reviewedMemoFingerprint ??
      payload?.expectedMemoFingerprint ??
      payload?.inputs?.expectedMemoFingerprint ??
      '';
    const reviewedMemoFingerprint = String(rawReviewedFp || '').trim();

    console.log('[rovo:analyze-candidate-feedback]', JSON.stringify({ issueKey, postDraftComment }));
    const result = await executeAnalyzeCandidateFeedback({
      issueKey,
      postDraftComment,
      reviewedMemoFingerprint,
      context
    });
    const view = await loadDecisionViewForIssue(result.issueKey);
    if (view.sourceAccessDenied) {
      return { success: false, sourceAccessDenied: true, error: view.error };
    }
    const approval = view.latestDecision;
    const approvalIsCurrent = view.approvalIsCurrent;
    return {
      success: true,
      issueKey: result.issueKey,
      status: result.memo.status,
      autoDecisionBlocked: true,
      evidenceReadiness: result.memo.evidenceReadiness,
      evidenceFingerprint: result.memo.evidenceFingerprint,
      commentsTruncated: result.memo.commentsTruncated,
      summary: result.memo.summaryBanner,
      evidenceTable: result.memo.evidenceTable,
      vagueJudgementFlags: result.memo.vagueJudgementFlags,
      biasRiskFlags: result.memo.biasRiskFlags,
      missingScores: result.memo.missingScores,
      calibrationGaps: result.memo.calibrationGaps,
      recommendedFollowUpQuestions: result.memo.recommendedFollowUpQuestions,
      postedCommentId: result.postedCommentId,
      draftCommentBlocked: Boolean(result.draftCommentBlocked),
      commentPostBlockedReason: result.commentPostBlockedReason || null,
      commentError: result.commentError || null,
      humanApproval: approval || null,
      approvalIsCurrent,
      decisionStatus: view.decisionStatus,
      decisionReadStatus: view.decisionReadStatus,
      kitOutdated: result.kitOutdated,
      draftMemoText: result.memo.markdownDraft
    };
  } catch (error) {
    console.error('[rovo:analyze-candidate-feedback] error:', error.message);
    return { success: false, error: error.message };
  }
}

export async function getInterviewKitAction(payload, context) {
  try {
    requireAuthenticatedAccountId(context);
    const issueKey = validateIssueKey(extractIssueKey(payload));
    const perms = await getUserIssuePermissions(issueKey);
    if (!perms.canBrowse) {
      return { success: false, error: `Permission denied: you do not have access to view ${issueKey}.` };
    }

    const [issue, kit, memoMeta, commentsData, appCommentIds] = await Promise.all([
      getJiraIssue(issueKey),
      loadInterviewKit(issueKey),
      loadDecisionMemoMeta(issueKey),
      getJiraIssueCommentsPaginated(issueKey),
      loadAppCreatedCommentIds(issueKey)
    ]);

    let sourceAccess = { allowed: true, sourceContentHash: null };
    if (kit) {
      sourceAccess = await verifyCallerKitSourceAccess(kit);
      if (!sourceAccess.allowed) {
        return { success: false, sourceAccessDenied: true, error: sourceAccess.error };
      }
    }

    const view = await readCurrentDecisionView({ issueKey, kit, issue, commentsData, appCommentIds, sourceAccess });
    const approval = view.latestDecision;

    const liveState = evaluateLiveEvidenceState({
      kit,
      memoMeta,
      latestDecision: approval,
      commentsData,
      appCommentIds,
      candidateName: issue.summary,
      issueKey,
      liveSourceContentHash: view.liveSourceContentHash
    });

    let memoStatus = liveState.memo?.status || 'NOT_DRAFTED';
    if (view.decisionStatus === DECISION_STATUS.UNAVAILABLE) {
      memoStatus = 'DECISION_STATUS_UNAVAILABLE';
    } else if (approval) {
      memoStatus = view.approvalIsCurrent
        ? `HUMAN_REVIEWED_${approval.decision}`
        : `STALE_REQUIRES_REREVIEW_PRIOR_${approval.decision}`;
    } else if (liveState.memoIsStale) {
      memoStatus = 'STALE_MEMO_REANALYZE_REQUIRED';
    }

    return {
      success: true,
      issueKey,
      hasKit: Boolean(kit),
      kit: presentKit(kit, issue, sourceAccess),
      kitOutdated: view.kitOutdated,
      hasMemo: Boolean(liveState.memo),
      memoStatus,
      memoIsStale: liveState.memoIsStale,
      approvalIsCurrent: view.approvalIsCurrent,
      decisionStatus: view.decisionStatus,
      staleReason: view.staleReason,
      decisionReadStatus: view.decisionReadStatus,
      decisionReadError: view.decisionReadError || null,
      memoSummary: liveState.memo?.summaryBanner || null,
      vagueFlagCount: liveState.memo?.vagueJudgementFlags?.length || 0,
      missingScoreCount: liveState.memo?.missingScores?.length || 0,
      excludedRestrictedCommentCount: liveState.excludedRestrictedCommentCount,
      humanApproval: approval || null,
      legacyUnverifiedApproval: view.legacyUnverifiedApproval || null,
      legacyPropertyReadError: view.legacyPropertyReadError || null
    };
  } catch (error) {
    console.error('[rovo:get-interview-kit] error:', error.message);
    return { success: false, error: error.message };
  }
}

// ============================================================================
// 2. Jira Issue Panel Resolver (`jira:issuePanel`)
// ============================================================================

export const panelResolvers = {
  async getPanelState({ context }) {
    try {
      requireAuthenticatedAccountId(context);
      const issueKey = context?.extension?.issue?.key;
      if (!issueKey) {
        return { ok: false, error: 'Could not determine Jira issue key from trusted panel context.' };
      }
      const validKey = validateIssueKey(issueKey);
      const permissions = await getUserIssuePermissions(validKey);
      if (!permissions.canBrowse) {
        return { ok: false, error: `Permission denied: you do not have permission to view ${validKey}.` };
      }

      const [issue, commentsData, storedKit, memoMeta, kvsSubtasks, publishedPages, currentUser, appCommentIds] = await Promise.all([
        getJiraIssue(validKey),
        getJiraIssueCommentsPaginated(validKey),
        loadInterviewKit(validKey),
        loadDecisionMemoMeta(validKey),
        loadSubtaskAssignments(validKey),
        loadPublishedPages(validKey),
        getCurrentJiraUser(),
        loadAppCreatedCommentIds(validKey)
      ]);

      // Cross-product continuity: if candidate was created from Confluence (isolated KVS)
      // with a linked Confluence JD Page ID, auto-materialize its kit into Jira's KVS on first open.
      let kit = storedKit;
      let autoInitializedFromConfluence = false;
      let autoInitFallbackWarning = null;
      const hasConfluenceAutoInitMarker =
        /Interview\s+Loop\s+Auto-Init\s*:\s*pending/i.test(issue.descriptionText || '') ||
        ((issue.labels || []).includes('interview-loop-candidate') &&
          /Confluence\s+JD\s+Page\s+ID\s*:\s*\d+/i.test(issue.descriptionText || ''));

      if ((!kit || kit.pendingConfluenceJdId) && hasConfluenceAutoInitMarker && permissions.canEdit) {
        try {
          const built = await executeBuildInterviewKit({ issueKey: validKey, context });
          kit = built.storedKit;
          autoInitializedFromConfluence = kit?.source?.type === 'confluence-page';
          autoInitFallbackWarning = built.sourceFallbackWarning || null;
        } catch (err) {
          autoInitFallbackWarning = `Auto-init skipped: ${err.message}`;
          console.warn(`Auto-init from Confluence JD skipped for ${validKey}:`, err.message);
        }
      }

      // Source-visibility protection: if kit came from a Confluence page, re-verify caller can view that page
      let sourceAccess = { allowed: true, sourceContentHash: null };
      if (kit) {
        sourceAccess = await verifyCallerKitSourceAccess(kit);
        if (!sourceAccess.allowed) {
          return {
            ok: false,
            sourceAccessDenied: true,
            error: sourceAccess.error
          };
        }
      }

      const [legacyKitReference, view] = await Promise.all([
        !kit ? loadLegacyKitReference(validKey) : Promise.resolve(null),
        readCurrentDecisionView({ issueKey: validKey, kit, issue, commentsData, appCommentIds, sourceAccess })
      ]);

      const approvalHistory = await hydrateApprovalDisplayNames(view.decisions);
      const approval = view.latestDecision
        ? approvalHistory.find((d) => d.entryId === view.latestDecision.entryId) ||
          (await hydrateApprovalDisplayNames([view.latestDecision]))[0]
        : null;

      // Compute live caller-scoped evidence state (strictly unrestricted live comments & live JD hash)
      const liveState = evaluateLiveEvidenceState({
        kit,
        memoMeta,
        latestDecision: view.latestDecision,
        commentsData,
        appCommentIds,
        candidateName: issue.summary,
        issueKey: validKey,
        liveSourceContentHash: view.liveSourceContentHash
      });

      const subtasks = mergeSubtasksWithLiveJira(
        kvsSubtasks,
        issue.subtasks,
        kit,
        issue.linkedInterviewTasks
      );

      let confluencePages = [];
      let confluenceSpaces = [];
      try {
        [confluencePages, confluenceSpaces] = await Promise.all([
          listConfluencePages(15),
          listConfluenceSpaces()
        ]);
      } catch {
        console.warn('[panel:confluence-optional-skipped]', JSON.stringify({ issueKey: validKey }));
      }

      const unrestrictedVisibleCount = Math.max(
        0,
        commentsData.comments.length - liveState.excludedRestrictedCommentCount
      );

      return {
        ok: true,
        issue,
        commentCount: unrestrictedVisibleCount,
        totalCommentCount: commentsData.truncated
          ? null
          : Math.max(0, commentsData.total - liveState.excludedRestrictedCommentCount),
        commentsTruncated: commentsData.truncated,
        excludedRestrictedCommentCount: liveState.excludedRestrictedCommentCount,
        permissions,
        kit: presentKit(kit, issue, sourceAccess),
        kitOutdated: view.kitOutdated,
        legacyKitReference,
        autoInitializedFromConfluence,
        autoInitFallbackWarning,
        memo: liveState.memo,
        memoIsStale: liveState.memoIsStale,
        liveEvidenceFingerprint: liveState.liveEvidenceFingerprint,
        approval,
        approvalIsCurrent: view.approvalIsCurrent,
        decisionStatus: view.decisionStatus,
        staleReason: view.staleReason,
        decisionReadStatus: view.decisionReadStatus,
        decisionReadError: view.decisionReadError || null,
        legacyUnverifiedApproval: view.legacyUnverifiedApproval || null,
        legacyPropertyReadError: view.legacyPropertyReadError || null,
        approvalHistory,
        currentUser: currentUser || null,
        subtasks,
        publishedPages,
        confluencePages,
        confluenceSpaces
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async buildKit({ payload, context }) {
    try {
      const issueKey = context?.extension?.issue?.key;
      return await executeBuildInterviewKit({
        issueKey,
        confluencePageId: payload?.confluencePageId || '',
        confluencePageTitle: payload?.confluencePageTitle || '',
        roleTitle: payload?.roleTitle || '',
        context
      });
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async analyzeFeedback({ payload, context }) {
    try {
      const issueKey = context?.extension?.issue?.key;
      const rawReviewedFp =
        payload?.reviewedMemoFingerprint ?? payload?.expectedMemoFingerprint ?? '';
      return await executeAnalyzeCandidateFeedback({
        issueKey,
        postDraftComment: Boolean(payload?.postDraftComment),
        reviewedMemoFingerprint: String(rawReviewedFp || '').trim(),
        context
      });
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async postDraftMemoComment({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      const issueKey = validateIssueKey(context?.extension?.issue?.key);
      const perms = await getUserIssuePermissions(issueKey);
      if (!perms.canBrowse || !perms.canComment) {
        return { ok: false, error: 'Permission denied: Jira Add Comments permission is required to post a draft memo.' };
      }
      const [issue, kit, memoMeta, commentsData, appCommentIds] = await Promise.all([
        getJiraIssue(issueKey),
        loadInterviewKit(issueKey),
        loadDecisionMemoMeta(issueKey),
        getJiraIssueCommentsPaginated(issueKey),
        loadAppCreatedCommentIds(issueKey)
      ]);
      if (!kit) {
        return { ok: false, error: 'Build an interview kit first before posting a draft memo comment.' };
      }
      const sourceAccess = await verifyCallerKitSourceAccess(kit);
      if (!sourceAccess.allowed) {
        return { ok: false, sourceAccessDenied: true, error: sourceAccess.error };
      }
      if (!memoMeta) {
        return { ok: false, missingOrIncompleteMemo: true, error: 'Draft a decision memo first before posting it as a comment.' };
      }
      // Always compute live strictly from caller's unrestricted comments & live JD hash — NEVER posts cached or legacy memos
      const view = await readCurrentDecisionView({
        issueKey,
        kit,
        issue,
        commentsData,
        appCommentIds,
        sourceAccess,
        includeHistory: false
      });
      const liveSourceContentHash = view.liveSourceContentHash;
      const restrictedCount = commentsData.comments.filter(
        (c) => !isAppGeneratedComment(c, appCommentIds) && isRestrictedJiraComment(c)
      ).length;
      const liveMemo = analyzeInterviewerFeedback({
        kit,
        comments: commentsData.comments,
        commentsTruncated: commentsData.truncated,
        totalCommentCount: commentsData.truncated
          ? null
          : Math.max(0, (commentsData.total ?? commentsData.comments.length) - restrictedCount),
        candidateName: issue.summary,
        issueKey,
        appCommentIds,
        liveSourceContentHash
      });

      const gate = evaluateDraftCommentPublishGate({
        kit,
        memo: liveMemo,
        memoMeta,
        kitOutdated: view.kitOutdated,
        decisionReadStatus: view.decisionReadStatus,
        expectedMemoFingerprint:
          payload?.expectedMemoFingerprint ?? payload?.reviewedMemoFingerprint ?? ''
      });
      if (!gate.allowed) {
        return {
          ok: false,
          kitOutdated: Boolean(gate.kitOutdated),
          staleMemo: Boolean(gate.staleMemo),
          missingMemoFingerprint: Boolean(gate.missingMemoFingerprint),
          missingOrIncompleteMemo: Boolean(gate.missingOrIncompleteMemo),
          decisionStatusUnavailable: Boolean(gate.decisionStatusUnavailable),
          evidenceBlocked: Boolean(gate.evidenceBlocked),
          truncatedEvidence: Boolean(gate.truncatedEvidence),
          evidenceReadiness: liveMemo.evidenceReadiness,
          error: gate.reason
        };
      }

      const posted = await addJiraIssueComment(issueKey, liveMemo.markdownDraft);
      const commentId = posted?.id ? String(posted.id) : null;
      if (commentId) {
        await recordAppCreatedCommentId(issueKey, commentId);
      }
      return { ok: true, commentId, evidenceFingerprint: liveMemo.evidenceFingerprint };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async submitStructuredFeedback({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      const issueKey = validateIssueKey(context?.extension?.issue?.key);
      const perms = await getUserIssuePermissions(issueKey);
      if (!perms.canBrowse || !perms.canComment) {
        return { ok: false, error: 'Permission denied: Jira Add Comments permission is required to submit feedback.' };
      }
      const { interviewerName, competencyId, competencyName, score, evidence } = payload || {};
      const numericScore = Number(score);
      if (
        (!competencyId && !competencyName) ||
        !Number.isInteger(numericScore) ||
        numericScore < 1 ||
        numericScore > 4 ||
        !evidence ||
        !String(evidence).trim()
      ) {
        return { ok: false, error: 'Competency, integer 1-4 score, and observable evidence are required.' };
      }

      // Source-visibility protection: for Confluence-sourced custom competencies, write the
      // stable anonymized reference ("Custom Competency #N") into the Jira comment so raw custom
      // JD titles are never copied to Jira issue viewers who lack Confluence JD read access.
      const [currentUser, kit] = await Promise.all([
        getCurrentJiraUser(),
        loadInterviewKit(issueKey)
      ]);
      const matchedComp = (kit?.competencies || []).find(
        (c) =>
          (competencyId && c.id === competencyId) ||
          (competencyName && c.name.toLowerCase() === String(competencyName).trim().toLowerCase())
      );
      const isConfluenceCustom =
        kit?.source?.type === 'confluence-page' && Boolean(matchedComp?.isCustom);
      const commentCompetencyHeader = isConfluenceCustom
        ? `Custom Competency #${matchedComp.order || 1} [${matchedComp.stableRef || computeCustomCompetencyRef(matchedComp.name)}]`
        : matchedComp?.name || String(competencyName || competencyId).trim();

      const authorLabel = String(interviewerName || currentUser?.displayName || 'Panel Interviewer').trim();
      const commentLines = [
        `Interviewer: ${authorLabel}`,
        `${commentCompetencyHeader} (${numericScore}/4): ${String(evidence).trim()}`
      ];
      await addJiraIssueComment(issueKey, commentLines.join('\n'));
      const analyzed = await executeAnalyzeCandidateFeedback({ issueKey, postDraftComment: false, context });
      return { ok: true, memo: analyzed.memo, postedHeader: commentCompetencyHeader };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async recordHumanApproval({ payload, context }) {
    try {
      const accountId = requireAuthenticatedAccountId(context);
      const issueKey = validateIssueKey(context?.extension?.issue?.key);

      // 1. Server-side permission enforcement: hiring approval requires edit + transition (or project admin)
      const perms = await getUserIssuePermissions(issueKey);
      if (!perms.canApproveHiring) {
        return {
          ok: false,
          forbidden: true,
          error: 'Permission denied: recording a human hiring decision requires Jira issue edit and transition (or project administrator) permissions.'
        };
      }

      const {
        decision,
        rationale,
        acknowledgeUnresolvedFlags = false,
        postAuditComment = false,
        expectedMemoFingerprint = '',
        idempotencyKey = ''
      } = payload || {};
      // Optimistic check: the decision the reviewer saw as latest (null = none). Absent = not checked.
      const expectedLatestDecisionId =
        payload && Object.prototype.hasOwnProperty.call(payload, 'expectedLatestDecisionId')
          ? payload.expectedLatestDecisionId || null
          : undefined;

      if (!rationale || String(rationale).trim().length < 10) {
        return { ok: false, error: 'Please enter at least 10 characters of evidence-based rationale.' };
      }

      // 1b. Require explicit reviewed memo fingerprint so caller proves which exact evidence version they inspected
      const expectedFp = String(expectedMemoFingerprint || '').trim();
      if (!expectedFp) {
        return {
          ok: false,
          missingMemoFingerprint: true,
          error: 'Missing expectedMemoFingerprint: reload and review the current Draft Decision Memo before approving.'
        };
      }

      // 2. Compute live unrestricted memo & verify freshness + Confluence source JD visibility
      const [issue, kit, memoMeta, commentsData, appCommentIds] = await Promise.all([
        getJiraIssue(issueKey),
        loadInterviewKit(issueKey),
        loadDecisionMemoMeta(issueKey),
        getJiraIssueCommentsPaginated(issueKey),
        loadAppCreatedCommentIds(issueKey)
      ]);

      let sourceAccess = { allowed: true, sourceContentHash: null };
      if (kit) {
        sourceAccess = await verifyCallerKitSourceAccess(kit);
        if (!sourceAccess.allowed) {
          return { ok: false, sourceAccessDenied: true, error: sourceAccess.error };
        }
      }

      const liveSourceContentHash = resolveLiveSourceContentHash(kit, issue, sourceAccess);
      if (kit && isKitOutdated(kit, liveSourceContentHash)) {
        return {
          ok: false,
          kitOutdated: true,
          error: 'The job description changed after this interview kit was built, so the criteria you reviewed are out of date. Click "Refresh Interview Kit", re-run Analyze Feedback, and review the updated criteria before recording a decision.'
        };
      }

      if (!kit || !memoMeta?.evidenceFingerprint) {
        return {
          ok: false,
          missingOrIncompleteMemo: true,
          error: 'A complete Draft Decision Memo is required before recording a human decision. Run Analyze Feedback first.'
        };
      }

      const restrictedCount = commentsData.comments.filter(
        (c) => !isAppGeneratedComment(c, appCommentIds) && isRestrictedJiraComment(c)
      ).length;
      const liveMemo = analyzeInterviewerFeedback({
        kit,
        comments: commentsData.comments,
        commentsTruncated: commentsData.truncated,
        totalCommentCount: commentsData.truncated
          ? null
          : Math.max(0, (commentsData.total ?? commentsData.comments.length) - restrictedCount),
        candidateName: issue.summary,
        issueKey,
        appCommentIds,
        liveSourceContentHash
      });

      if (!isCompleteMemo(liveMemo)) {
        return {
          ok: false,
          missingOrIncompleteMemo: true,
          error: 'A complete Draft Decision Memo is required before recording a human decision. Run Analyze Feedback first.'
        };
      }

      const liveFingerprint = liveMemo.evidenceFingerprint;

      if (memoMeta.evidenceFingerprint !== liveFingerprint) {
        return {
          ok: false,
          staleMemo: true,
          error: 'Candidate comments or kit changed since the Draft Decision Memo was generated. Run Analyze Feedback to refresh evidence before approving.'
        };
      }

      if (expectedFp !== liveFingerprint) {
        return {
          ok: false,
          staleMemo: true,
          error: 'The memo version you reviewed is out of date. Reload and review the latest Draft Decision Memo before approving.'
        };
      }

      // 3. Strict governance gate (decision allowlist + strict boolean + truncation + flag ack)
      const gate = evaluateApprovalGovernanceGate({
        memo: liveMemo,
        decision,
        acknowledgeUnresolvedFlags
      });
      if (!gate.allowed) {
        return {
          ok: false,
          requiresFlagAcknowledgement: gate.requiresAcknowledgement,
          invalidDecision: gate.invalidDecision || false,
          unresolvedFlags: gate.unresolvedFlags,
          error: gate.reason
        };
      }

      // 4. Authoritative signer identity (Jira /myself -> /user fallback -> context.accountId; never client input)
      let signerResolutionSource = 'jira-myself';
      let me = await getCurrentJiraUser();
      if (!me) {
        signerResolutionSource = 'jira-user-lookup';
        me = await getJiraUserByAccountId(accountId);
      }
      if (!me) {
        signerResolutionSource = 'forge-context-accountId';
      }
      const authoritativeAccountId = me?.accountId || accountId;
      const authoritativeDisplayName = me?.displayName || `Atlassian User (${authoritativeAccountId})`;

      // 5. SINGLE-ATOMIC-WRITE immutable decision at `decision:<issueKey>:<liveFingerprint>`
      //    (keyPolicy: 'FAIL_IF_EXISTS'; ZERO Jira property writes; ZERO legacy overwrites)
      const committed = await recordImmutableDecision(
        issueKey,
        {
          issueKey,
          decision,
          rationale: String(rationale).trim(),
          approverAccountId: authoritativeAccountId,
          signerResolutionSource,
          approvedAt: new Date().toISOString(),
          approvedMemoFingerprint: liveFingerprint,
          approvedMemoGeneratedAt: memoMeta.generatedAt,
          approvedKitGeneratedAt: kit.generatedAt,
          approvedCommentCount: liveMemo.feedbackCommentCount,
          unresolvedFlagsAtApproval: gate.unresolvedFlags,
          flagsExplicitlyAcknowledged: gate.acknowledged
        },
        { idempotencyKey, expectedLatestDecisionId }
      );

      if (!committed.ok) {
        return {
          ok: false,
          alreadyDecidedForEvidence: Boolean(committed.alreadyDecidedForEvidence),
          staleDecisionView: Boolean(committed.staleDecisionView),
          concurrentDecisionRecorded: Boolean(committed.concurrentDecisionRecorded),
          decisionStatusUnavailable: Boolean(committed.decisionStatusUnavailable),
          existingDecision: committed.approval?.decision || null,
          error: committed.error
        };
      }

      // 6. Optional Jira audit comment (strictly opt-in, omits raw accountId, decoupled from KVS commit)
      let postedAuditCommentId = null;
      let auditCommentError = null;
      if (postAuditComment === true && !committed.idempotentReplay) {
        if (!perms.canComment) {
          auditCommentError = 'Approval saved to KVS, but skipped Jira comment because caller lacks Add Comments permission.';
        } else {
          try {
            const ackNote = gate.acknowledged
              ? `Unresolved Flags Explicitly Acknowledged: YES (bias=${gate.unresolvedFlags.biasFlagCount}, missing=${gate.unresolvedFlags.missingScoreCount}, calibration=${gate.unresolvedFlags.calibrationGapCount})`
              : 'Unresolved Flags Explicitly Acknowledged: N/A';
            const posted = await addJiraIssueComment(
              issueKey,
              [
                HUMAN_AUDIT_COMMENT_MARKER,
                `Immutable Decision (${committed.approval.entryId})`,
                `Human Decision: ${committed.approval.decision.replace(/_/g, ' ')}`,
                `Evidence Fingerprint: ${liveFingerprint.slice(0, 16)}`,
                `Timestamp (UTC): ${committed.approval.approvedAt}`,
                ackNote,
                `Evidence-Based Rationale: ${committed.approval.rationale}`
              ].join('\n')
            );
            postedAuditCommentId = posted?.id ? String(posted.id) : null;
            if (postedAuditCommentId) {
              await recordAppCreatedCommentId(issueKey, postedAuditCommentId);
            }
          } catch (err) {
            auditCommentError = `Decision durably saved (${committed.approval.entryId}), but optional Jira audit comment failed: ${err.message}`;
          }
        }
      }

      const decisionsAfter = await readCurrentDecisionView({ issueKey, kit, issue, commentsData, appCommentIds, sourceAccess });
      const hydratedHistory = await hydrateApprovalDisplayNames(decisionsAfter.decisions);
      const hydratedApproval =
        hydratedHistory.find((d) => d.entryId === committed.approval.entryId) || {
          ...committed.approval,
          reviewerName: authoritativeDisplayName
        };

      return {
        ok: true,
        approval: hydratedApproval,
        approvalHistory: hydratedHistory,
        approvalIsCurrent: decisionsAfter.approvalIsCurrent,
        decisionStatus: decisionsAfter.decisionStatus,
        idempotentReplay: committed.idempotentReplay,
        legacyUnverifiedApproval: decisionsAfter.legacyUnverifiedApproval || null,
        legacyPropertyReadError: decisionsAfter.legacyPropertyReadError || null,
        postedAuditCommentId,
        auditCommentError
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  /**
   * Project-Admin privacy cleanup & account anonymization resolver (zero new scopes):
   * Anonymizes a specified Atlassian `accountId` -> `'ERASED_USER'` across stored KVS decision
   * records for this issue (checking both prefix query AND strongly consistent direct keys)
   * and optionally purges any pre-v3 legacy cached `memo:<issueKey>`.
   */
  async anonymizeApproverAccount({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      const issueKey = validateIssueKey(context?.extension?.issue?.key);
      const perms = await getUserIssuePermissions(issueKey);
      if (!perms.canBrowse || !perms.canAdminister) {
        return {
          ok: false,
          forbidden: true,
          error: 'Permission denied: Jira Project Administrator permission is required for privacy cleanup and account anonymization.'
        };
      }
      const targetAccountId = String(payload?.targetAccountId || '').trim();
      const purgeLegacyMemo = payload?.purgeLegacyMemo !== false;
      if (!targetAccountId && !purgeLegacyMemo) {
        return { ok: false, error: 'Provide a targetAccountId to anonymize or enable purgeLegacyMemo.' };
      }
      return await anonymizeApproverAccountInIssueDecisions(issueKey, targetAccountId, {
        purgeLegacyMemo
      });
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async createInterviewerSubtasks({ context }) {
    try {
      const issueKey = context?.extension?.issue?.key;
      return await executeCreateInterviewerSubtasks({ issueKey, context });
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async publishKitToConfluence({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      const issueKey = validateIssueKey(context?.extension?.issue?.key);
      const perms = await getUserIssuePermissions(issueKey);
      if (!perms.canBrowse || !perms.canEdit) {
        return { ok: false, error: 'Permission denied: Jira Edit Issue permission is required to publish a kit to Confluence.' };
      }

      const spaceId = String(payload?.spaceId || '').trim();
      if (!spaceId) {
        return {
          ok: false,
          error: 'Please explicitly select a target Confluence space (choose a restricted Hiring space) before publishing.'
        };
      }

      const [issue, kit, publishedPages] = await Promise.all([
        getJiraIssue(issueKey),
        loadInterviewKit(issueKey),
        loadPublishedPages(issueKey)
      ]);
      if (!kit) {
        return { ok: false, error: 'Build an interview kit first before publishing to Confluence.' };
      }
      const sourceAccess = await verifyCallerKitSourceAccess(kit);
      if (!sourceAccess.allowed) {
        return { ok: false, sourceAccessDenied: true, error: sourceAccess.error };
      }

      const title = `Interview Kit: ${kit.roleTitle} (${issue.key})`.slice(0, 250);
      const htmlBody = buildInterviewKitConfluenceHtml({
        kit: presentKit(kit, issue, sourceAccess),
        issueKey: issue.key,
        candidateName: issue.summary
      });

      const page = await publishAppOwnedConfluencePage({
        spaceId,
        parentId: payload?.parentId || null,
        title,
        htmlBody,
        existingPageId: publishedPages?.kitPage?.pageId || null,
        expectedOwnershipMarker: buildAppPageOwnershipMarker(issue.key, 'kit'),
        versionMessage: `Published Interview Kit for ${issue.key}`
      });

      // Store operational page ID/path metadata ONLY in KVS (never persist candidate-bearing titles)
      const kitPageRecord = {
        pageId: page.id,
        spaceId: page.spaceId,
        parentId: page.parentId || null,
        webUrlPath: page.webUrlPath,
        versionNumber: page.versionNumber,
        publishedAt: new Date().toISOString()
      };
      await savePublishedPages(issue.key, { ...publishedPages, kitPage: kitPageRecord });

      let commentWarning = null;
      if (perms.canComment) {
        try {
          const posted = await addJiraIssueComment(
            issue.key,
            [
              CONFLUENCE_PUBLISH_COMMENT_MARKER,
              `Published Interview Kit to Confluence: "${page.title}" (Page ID: ${page.id}, v${page.versionNumber})`,
              `Path: ${page.webUrlPath}`
            ].join('\n')
          );
          if (posted?.id) {
            await recordAppCreatedCommentId(issue.key, posted.id);
          }
        } catch (err) {
          commentWarning = `Confluence page published, but Jira link comment failed: ${err.message}`;
        }
      }

      return {
        ok: true,
        page: kitPageRecord,
        created: page.created,
        updated: page.updated,
        disambiguatedTitle: Boolean(page.disambiguatedTitle),
        commentWarning
      };
    } catch (error) {
      return {
        ok: false,
        parentMismatch: Boolean(error?.parentMismatch),
        existingPageUnverifiable: Boolean(error?.existingPageUnverifiable),
        error: error.message
      };
    }
  },

  async publishDecisionBriefToConfluence({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      const issueKey = validateIssueKey(context?.extension?.issue?.key);
      const perms = await getUserIssuePermissions(issueKey);
      if (!perms.canBrowse || !perms.canEdit) {
        return { ok: false, error: 'Permission denied: Jira Edit Issue permission is required to publish a Decision Brief.' };
      }

      const spaceId = String(payload?.spaceId || '').trim();
      if (!spaceId) {
        return {
          ok: false,
          error: 'Please explicitly select a target Confluence space (choose a restricted Hiring space) before publishing.'
        };
      }

      const [issue, kit, memoMeta, publishedPages, commentsData, appCommentIds] = await Promise.all([
        getJiraIssue(issueKey),
        loadInterviewKit(issueKey),
        loadDecisionMemoMeta(issueKey),
        loadPublishedPages(issueKey),
        getJiraIssueCommentsPaginated(issueKey),
        loadAppCreatedCommentIds(issueKey)
      ]);
      if (!kit) {
        return { ok: false, error: 'Build an interview kit first before publishing a Decision Brief.' };
      }
      const sourceAccess = await verifyCallerKitSourceAccess(kit);
      if (!sourceAccess.allowed) {
        return { ok: false, sourceAccessDenied: true, error: sourceAccess.error };
      }
      if (!memoMeta) {
        return { ok: false, error: 'Draft a decision memo first before publishing to Confluence.' };
      }

      const view = await readCurrentDecisionView({ issueKey, kit, issue, commentsData, appCommentIds, sourceAccess });
      if (view.decisionStatus === DECISION_STATUS.UNAVAILABLE) {
        return {
          ok: false,
          decisionStatusUnavailable: true,
          error: view.decisionReadError || 'Cannot publish Decision Brief while decision storage is temporarily unavailable.'
        };
      }
      const approvalHistory = view.decisions;
      const approval = view.latestDecision;
      const liveState = evaluateLiveEvidenceState({
        kit,
        memoMeta,
        latestDecision: approval,
        commentsData,
        appCommentIds,
        candidateName: issue.summary,
        issueKey,
        liveSourceContentHash: view.liveSourceContentHash
      });
      const memo = liveState.liveMemo;
      const approvalIsCurrent = view.approvalIsCurrent;

      const statusTag = approvalIsCurrent
        ? 'Approved'
        : approval
          ? 'Re-Review Required'
          : 'Draft';

      // Omit candidate personal name from Confluence page title (visible in space sidebars) and KVS record
      const title = `Hiring Decision Brief (${issue.key})`.slice(0, 250);
      const htmlBody = buildDecisionBriefConfluenceHtml({
        kit,
        memo,
        approval,
        approvalHistory,
        approvalIsCurrent,
        issueKey: issue.key
      });

      const page = await publishAppOwnedConfluencePage({
        spaceId,
        parentId: payload?.parentId || null,
        title,
        htmlBody,
        existingPageId: publishedPages?.decisionPage?.pageId || null,
        expectedOwnershipMarker: buildAppPageOwnershipMarker(issue.key, 'decision'),
        versionMessage: `Published ${statusTag} Hiring Decision Brief for ${issue.key}`
      });

      const decisionPageRecord = {
        pageId: page.id,
        spaceId: page.spaceId,
        parentId: page.parentId || null,
        webUrlPath: page.webUrlPath,
        versionNumber: page.versionNumber,
        approvalStatus: approvalIsCurrent
          ? approval.decision
          : approval
            ? 'STALE_REQUIRES_REREVIEW'
            : 'DRAFT_PENDING_HUMAN_APPROVAL',
        publishedAt: new Date().toISOString()
      };
      await savePublishedPages(issue.key, { ...publishedPages, decisionPage: decisionPageRecord });

      let commentWarning = null;
      if (perms.canComment) {
        try {
          const posted = await addJiraIssueComment(
            issue.key,
            [
              CONFLUENCE_PUBLISH_COMMENT_MARKER,
              `Published Hiring Decision Brief (${statusTag}) to Confluence: "${page.title}" (Page ID: ${page.id}, v${page.versionNumber})`,
              `Path: ${page.webUrlPath}`
            ].join('\n')
          );
          if (posted?.id) {
            await recordAppCreatedCommentId(issue.key, posted.id);
          }
        } catch (err) {
          commentWarning = `Confluence page published, but Jira link comment failed: ${err.message}`;
        }
      }

      return {
        ok: true,
        page: decisionPageRecord,
        approvalIsCurrent,
        created: page.created,
        updated: page.updated,
        disambiguatedTitle: Boolean(page.disambiguatedTitle),
        commentWarning
      };
    } catch (error) {
      return {
        ok: false,
        parentMismatch: Boolean(error?.parentMismatch),
        existingPageUnverifiable: Boolean(error?.existingPageUnverifiable),
        error: error.message
      };
    }
  }
};

// ============================================================================
// 3. Jira Project Page Resolver (`jira:projectPage` — Hiring Loop Hub + 1-Click Demo)
// ============================================================================

export const hubResolvers = {
  async getProjectHubState({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      // Strictly bound to trusted Jira projectPage context (never accept arbitrary payload.projectKey)
      const projectKey = String(context?.extension?.project?.key || '').trim();
      if (!projectKey) {
        return { ok: false, error: 'Could not determine Jira project key from trusted project page context.' };
      }

      const permissions = await getUserProjectPermissions(projectKey);
      if (!permissions.canBrowse) {
        return { ok: false, error: `Permission denied: you do not have access to view project ${projectKey}.` };
      }

      const scanLimit = 50;
      const includeAllProjectIssues = Boolean(payload?.includeAllProjectIssues);

      const [rawIssues, confluenceSpaces] = await Promise.all([
        searchJiraIssues(`project = "${projectKey}" ORDER BY updated DESC`, { maxResults: scanLimit }),
        listConfluenceSpaces().catch(() => [])
      ]);

      const nonSubtaskIssues = rawIssues.filter(
        (i) => !i.isSubtask && !(i.labels || []).includes('interview-loop-subtask')
      );

      const pageAccessCache = new Map();
      const hydrated = await Promise.all(
        nonSubtaskIssues.map(async (issue) => {
          const [kit, memoMeta, kvsSubtasks, publishedPages] = await Promise.all([
            loadInterviewKit(issue.key),
            loadDecisionMemoMeta(issue.key),
            loadSubtaskAssignments(issue.key),
            loadPublishedPages(issue.key)
          ]);

          const subtasks = mergeSubtasksWithLiveJira(
            kvsSubtasks,
            issue.subtasks,
            kit,
            issue.linkedInterviewTasks
          );

          // Source visibility check for Confluence-sourced kits (cached per JD page ID)
          const sourceAccess = kit ? await verifyCallerKitSourceAccess(kit, pageAccessCache) : { allowed: true };
          if (!sourceAccess.allowed) {
            return {
              key: issue.key,
              summary: issue.summary,
              jiraStatus: issue.status,
              isHiringCandidate: true,
              sourceAccessRestricted: true,
              roleTitle: 'Restricted Confluence JD',
              workplaceSetting: null,
              hasKit: true,
              kitOutdated: false,
              competencyCount: 0,
              customCompetencyCount: 0,
              scoredCount: 0,
              averageScore: null,
              hasMemo: false,
              memoIsStale: false,
              commentsTruncated: false,
              evidenceReadiness: 'SOURCE_ACCESS_RESTRICTED',
              vagueFlagCount: 0,
              biasFlagCount: 0,
              missingScoreCount: 0,
              calibrationGapCount: 0,
              unresolvedRefCount: 0,
              scoreWithoutEvidenceCount: 0,
              approvalDecision: null,
              approvalIsCurrent: false,
              approvalHistoryCount: 0,
              approvedAt: null,
              subtaskCount: subtasks.length,
              hasPublishedKit: false,
              hasPublishedDecision: false,
              isDemo: (issue.labels || []).includes('interview-loop-demo')
            };
          }

          // Compute live caller-scoped memo & the one current-decision view
          let memo = null;
          let memoIsStale = false;
          let view = null;
          const unavailableView = (message) => ({
            decisions: [],
            historyCount: null,
            latestDecision: null,
            approvalIsCurrent: false,
            decisionStatus: DECISION_STATUS.UNAVAILABLE,
            decisionReadStatus: 'UNAVAILABLE',
            decisionReadError: message
          });

          if (kit) {
            try {
              const [commentsData, appCommentIds] = await Promise.all([
                getJiraIssueCommentsPaginated(issue.key),
                loadAppCreatedCommentIds(issue.key)
              ]);
              view = await readCurrentDecisionView({ issueKey: issue.key, kit, issue, commentsData, appCommentIds, sourceAccess });
              const liveState = evaluateLiveEvidenceState({
                kit,
                memoMeta,
                latestDecision: view.latestDecision,
                commentsData,
                appCommentIds,
                candidateName: issue.summary,
                issueKey: issue.key,
                liveSourceContentHash: view.liveSourceContentHash
              });
              memo = liveState.memo;
              memoIsStale = liveState.memoIsStale;
            } catch (err) {
              // Fail CLOSED on transient live comment/storage failure (never silently report Draft!):
              // without live evidence the latest decision can be shown but never as current.
              view = await readCurrentDecisionView({ issueKey: issue.key, kit, issue, sourceAccess }).catch((e) =>
                unavailableView(e?.message || 'Storage error')
              );
              if (view.decisionReadStatus === 'OK') {
                view = { ...view, approvalIsCurrent: false, decisionReadError: err?.message || 'Live status unavailable' };
              }
              memoIsStale = Boolean(memoMeta);
            }
          } else {
            view = await readCurrentDecisionView({ issueKey: issue.key, kit: null, issue }).catch((e) =>
              unavailableView(e?.message || 'Storage error')
            );
          }
          const approval = view.latestDecision;
          const approvalIsCurrent = view.approvalIsCurrent;
          const decisionReadStatus = view.decisionReadStatus;
          const decisionReadError = view.decisionReadError || null;

          const isHiringCandidate = Boolean(
            kit ||
              memoMeta ||
              approval ||
              (issue.labels || []).includes('interview-loop-demo') ||
              (issue.labels || []).includes('interview-loop-candidate') ||
              /Confluence\s+JD\s+Page\s+ID\s*:\s*\d+/i.test(issue.descriptionText || '') ||
              /^Candidate\s*:/i.test(issue.summary || '')
          );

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
            isHiringCandidate,
            sourceAccessRestricted: false,
            roleTitle: kit?.roleTitle || 'Kit not built yet',
            workplaceSetting: kit?.workplaceSetting || null,
            hasKit: Boolean(kit),
            kitOutdated: Boolean(view?.kitOutdated),
            competencyCount,
            customCompetencyCount: kit?.customCompetencyCount || 0,
            scoredCount: scoredRows.length,
            averageScore,
            hasMemo: Boolean(memo),
            memoIsStale,
            commentsTruncated: Boolean(memo?.commentsTruncated),
            evidenceReadiness: memo?.evidenceReadiness || 'NOT_ANALYZED',
            vagueFlagCount: memo?.vagueJudgementFlags?.length || 0,
            biasFlagCount: memo?.biasRiskFlags?.length || 0,
            missingScoreCount: memo?.missingScores?.length || 0,
            calibrationGapCount: memo?.calibrationGaps?.length || 0,
            unresolvedRefCount: memo?.unresolvedCompetencyReferences?.length || 0,
            scoreWithoutEvidenceCount: evidenceRows.filter((r) => r.status === 'Score Without Evidence').length,
            approvalDecision: approval?.decision || null,
            approvalIsCurrent,
            decisionStatus: view.decisionStatus,
            decisionReadStatus,
            decisionReadError,
            approvalHistoryCount: view.historyCount ?? view.decisions.length,
            approvedAt: approval?.approvedAt || null,
            subtaskCount: subtasks.length,
            hasPublishedKit: Boolean(publishedPages?.kitPage),
            hasPublishedDecision: Boolean(publishedPages?.decisionPage),
            isDemo: (issue.labels || []).includes('interview-loop-demo')
          };
        })
      );

      const hiringCandidates = hydrated.filter((c) => c.isHiringCandidate);
      const nonCandidateIssueCount = hydrated.length - hiringCandidates.length;
      const candidates = includeAllProjectIssues ? hydrated : hiringCandidates;

      const kpis = {
        totalCandidates: candidates.length,
        kitsReady: candidates.filter((c) => c.hasKit).length,
        calibrationGapCandidates: candidates.filter((c) => c.calibrationGapCount > 0).length,
        biasOrMissingCandidates: candidates.filter(
          (c) => c.biasFlagCount > 0 || c.missingScoreCount > 0 || c.vagueFlagCount > 0
        ).length,
        biasRiskCandidates: candidates.filter((c) => c.biasFlagCount > 0).length,
        humanReviewedCount: candidates.filter((c) => Boolean(c.approvalDecision)).length,
        proceedApprovedCurrentCount: candidates.filter(
          (c) => c.approvalDecision === 'PROCEED_TO_OFFER' && c.approvalIsCurrent
        ).length,
        staleApprovalCount: candidates.filter(
          (c) => Boolean(c.approvalDecision) && !c.approvalIsCurrent
        ).length,
        // Rows whose decision could not be read are neither "reviewed" nor "no decision"
        decisionUnavailableCount: candidates.filter((c) => c.decisionReadStatus === 'UNAVAILABLE').length
      };

      return {
        ok: true,
        projectKey,
        permissions,
        scanLimit,
        scannedIssueCount: rawIssues.length,
        scanMayBeTruncated: rawIssues.length >= scanLimit,
        nonCandidateIssueCount,
        includeAllProjectIssues,
        kpis,
        candidates,
        confluenceSpaces
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async loadSampleHiringLoop({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      const projectKey = String(context?.extension?.project?.key || '').trim();
      if (!projectKey) {
        return { ok: false, error: 'Could not determine target Jira project key from trusted context.' };
      }

      const perms = await getUserProjectPermissions(projectKey);
      if (!perms.canBrowse || !perms.canCreate || !perms.canComment) {
        return {
          ok: false,
          error: `Permission denied: loading demo candidates in ${projectKey} requires Jira Create Issues and Add Comments permissions.`
        };
      }

      // 1. Optional Confluence JD page creation ONLY in the user's explicitly selected space
      let jdPage = null;
      let jdCreated = false;
      let confluenceWarning = null;
      const requestedSpaceId = String(payload?.spaceId || '').trim();

      if (requestedSpaceId && requestedSpaceId !== '__jira_only__') {
        try {
          const existingPages = await listConfluencePages(50);
          const existingJd = existingPages.find(
            (p) => p.title === DEMO_DATASET.confluencePage.title && p.spaceId === requestedSpaceId
          );
          if (existingJd) {
            jdPage = await getConfluencePageById(existingJd.id);
          } else {
            jdPage = await createConfluencePage({
              spaceId: requestedSpaceId,
              title: DEMO_DATASET.confluencePage.title,
              htmlBody: DEMO_DATASET.confluencePage.htmlBody
            });
            jdCreated = true;
          }
        } catch (err) {
          confluenceWarning = `Confluence JD skipped (${err.message}); using Jira descriptions instead.`;
        }
      }

      // 2. Resolve non-subtask Jira issue type
      const issueTypes = await getProjectIssueTypes(projectKey);
      const taskType =
        issueTypes.find((t) => !t.subtask && /task|story|candidate/i.test(t.name)) ||
        issueTypes.find((t) => !t.subtask) ||
        issueTypes[0];
      if (!taskType) {
        return { ok: false, error: `No standard issue type found in project ${projectKey}.` };
      }

      // 3. Find existing demo candidates in this project
      const existingDemoIssues = await searchJiraIssues(
        `project = "${projectKey}" AND labels = "interview-loop-demo"`,
        { maxResults: 25 }
      );

      const seededCandidates = [];
      let createdCount = 0;
      let reusedCount = 0;
      let recoveredCommentsCount = 0;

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
        } else {
          reusedCount += 1;
        }

        // Partial-failure recovery: check existing comments and add ONLY any missing seed comments
        const existingCommentsData = await getJiraIssueCommentsPaginated(issueRecord.key);
        const existingBodies = existingCommentsData.comments.map((c) => c.bodyText.trim());
        for (const commentText of spec.comments) {
          const normalized = commentText.trim();
          const alreadyPresent = existingBodies.some((b) => b === normalized || b.includes(normalized.slice(0, 80)));
          if (!alreadyPresent) {
            await addJiraIssueComment(issueRecord.key, commentText);
            if (!created) recoveredCommentsCount += 1;
          }
        }

        // Ensure kit & draft memo exist without altering existing human approvals
        const existingKit = await loadInterviewKit(issueRecord.key);
        if (!existingKit) {
          await executeBuildInterviewKit({
            issueKey: issueRecord.key,
            confluencePageId: jdPage ? jdPage.id : '',
            context
          });
        }
        const existingMemoMeta = await loadDecisionMemoMeta(issueRecord.key);
        if (!existingMemoMeta || recoveredCommentsCount > 0) {
          await executeAnalyzeCandidateFeedback({
            issueKey: issueRecord.key,
            postDraftComment: false,
            context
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
        recoveredCommentsCount,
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
  },

  /**
   * Project-Admin multi-issue privacy cleanup resolver (zero new scopes):
   * Runs account anonymization and/or pre-v3 legacy `memo:` purge across scanned issues in the project.
   */
  async runProjectPrivacyCleanup({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      const projectKey = String(context?.extension?.project?.key || '').trim();
      if (!projectKey) {
        return { ok: false, error: 'Could not determine Jira project key from trusted project page context.' };
      }
      const perms = await getUserProjectPermissions(projectKey);
      if (!perms.canBrowse || !perms.canAdminister) {
        return {
          ok: false,
          forbidden: true,
          error: `Permission denied: Jira Project Administrator permission in ${projectKey} is required for project-wide privacy cleanup.`
        };
      }
      const targetAccountId = String(payload?.targetAccountId || '').trim();
      const purgeLegacyMemos = payload?.purgeLegacyMemos !== false;
      if (!targetAccountId && !purgeLegacyMemos) {
        return { ok: false, error: 'Provide a targetAccountId to anonymize or enable purgeLegacyMemos.' };
      }
      const scanLimit = 50;
      const rawIssues = await searchJiraIssues(`project = "${projectKey}" ORDER BY updated DESC`, { maxResults: scanLimit });
      let totalAnonymizedRecords = 0;
      let totalLegacyMemosPurged = 0;
      let totalRationaleEmailsScrubbed = 0;
      let totalLegacyTaskIdsNormalized = 0;
      const affectedIssueKeys = [];
      const failedIssues = [];
      for (const issue of rawIssues) {
        const res = await anonymizeApproverAccountInIssueDecisions(issue.key, targetAccountId, {
          purgeLegacyMemo: purgeLegacyMemos
        });
        if (!res.ok) {
          failedIssues.push({ issueKey: issue.key, error: res.error });
          continue;
        }
        totalAnonymizedRecords += res.anonymizedRecordCount;
        totalRationaleEmailsScrubbed += res.rationaleEmailsScrubbed || 0;
        totalLegacyTaskIdsNormalized += res.legacyTaskIdsNormalized || 0;
        if (res.legacyMemoPurged) totalLegacyMemosPurged += 1;
        if (res.matchedAnyRecord) affectedIssueKeys.push(issue.key);
      }
      const allFailed = rawIssues.length > 0 && failedIssues.length === rawIssues.length;
      const hasFailures = failedIssues.length > 0;
      const matchedAny = affectedIssueKeys.length > 0;
      const verificationStatus = hasFailures
        ? 'FAILED_UNAVAILABLE'
        : matchedAny
          ? 'CLEANED'
          : 'NO_MATCH_RECHECK_IF_RECENT';
      return {
        ok: !hasFailures,
        projectKey,
        scannedIssueCount: rawIssues.length,
        scanMayBeTruncated: rawIssues.length >= scanLimit,
        totalAnonymizedRecords,
        totalLegacyMemosPurged,
        totalRationaleEmailsScrubbed,
        totalLegacyTaskIdsNormalized,
        affectedIssueKeys,
        failedIssues,
        verificationStatus,
        error: hasFailures
          ? `Privacy cleanup could not be verified on ${failedIssues.length} of ${rawIssues.length} issue(s) due to storage errors. Re-run after service recovers.`
          : null,
        consistencyNote: allFailed
          ? 'All scanned issues failed verification due to storage errors.'
          : hasFailures
            ? 'Some issues failed verification; do not treat cleanup as complete until re-run succeeds.'
            : matchedAny
              ? 'Scanned up to 50 recent project issues; matching direct and scanned KVS records updated.'
              : 'Scanned up to 50 recent project issues with no direct matches; re-verify later if a decision was just recorded.'
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  }
};

// ============================================================================
// 4. Confluence Content Action Resolver (`confluence:contentAction` — JD -> Jira Loop)
//    Uses Jira as canonical source of truth to avoid Jira/Confluence isolated-KVS split.
// ============================================================================

const GENERIC_ROLE_TITLE = 'Hiring Role';

function safeDefaultRoleTitle(workplaceSetting) {
  return workplaceSetting ? `${GENERIC_ROLE_TITLE} (${workplaceSetting})` : GENERIC_ROLE_TITLE;
}

function isJdTitleCopy(roleTitle, pageTitle) {
  const norm = (v) => String(v || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const stripPrefix = (v) => norm(v).replace(/^job\s+description\s*[:—-]\s*/i, '').trim();
  const input = norm(roleTitle);
  return Boolean(input) && (input === norm(pageTitle) || stripPrefix(input) === stripPrefix(pageTitle));
}

export const confluenceActionResolvers = {
  async getConfluenceActionState({ context }) {
    try {
      requireAuthenticatedAccountId(context);
      const contentId = String(context?.extension?.content?.id || context?.extension?.contentId || '').trim();
      if (!contentId) {
        return { ok: false, error: 'Could not determine Confluence page ID from trusted context.' };
      }

      const [page, projects] = await Promise.all([
        getConfluencePageById(contentId),
        listJiraProjects()
      ]);

      const previewKit = generateInterviewKit({
        roleTitle: GENERIC_ROLE_TITLE,
        jdText: page.bodyStorage,
        sourceType: 'confluence-page',
        sourceRef: page.id,
        sourceTitle: page.title
      });
      // Default role label shown in the form is derived from the detected setting, never the JD title
      previewKit.roleTitle = safeDefaultRoleTitle(previewKit.workplaceSetting);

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
            interviewerRole: c.interviewerRole,
            isCustom: Boolean(c.isCustom)
          }))
        }
      };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  },

  async createCandidateFromJd({ payload, context }) {
    try {
      requireAuthenticatedAccountId(context);
      // Strictly bind source Confluence page to trusted module context (never accept arbitrary payload ID)
      const contentId = String(context?.extension?.content?.id || context?.extension?.contentId || '').trim();
      const projectKey = String(payload?.projectKey || '').trim();
      const candidateName = String(payload?.candidateName || '').trim();
      const roleTitleInput = String(payload?.roleTitle || '').trim();
      const createSubtasks = Boolean(payload?.createSubtasks);

      if (!contentId) {
        return { ok: false, error: 'Could not determine source Confluence page ID from trusted context.' };
      }
      if (!projectKey) {
        return { ok: false, error: 'Please select a target Jira project.' };
      }
      if (!candidateName) {
        return { ok: false, error: 'Please enter the candidate name.' };
      }

      // Verify caller has Jira Create Issues permission on the target project AND Confluence read on source JD
      const [page, projectPerms, issueTypes] = await Promise.all([
        getConfluencePageById(contentId),
        getUserProjectPermissions(projectKey),
        getProjectIssueTypes(projectKey)
      ]);

      if (!projectPerms.canBrowse || !projectPerms.canCreate) {
        return {
          ok: false,
          error: `Permission denied: you do not have Jira Create Issues permission in project ${projectKey}.`
        };
      }

      const taskType =
        issueTypes.find((t) => !t.subtask && /task|story|candidate/i.test(t.name)) ||
        issueTypes.find((t) => !t.subtask) ||
        issueTypes[0];

      if (!taskType) {
        return { ok: false, error: `No standard issue type found in Jira project ${projectKey}.` };
      }

      // A restricted Confluence JD title must never become a Jira summary/description by default
      const resolvedRole =
        roleTitleInput && !isJdTitleCopy(roleTitleInput, page.title)
          ? roleTitleInput
          : safeDefaultRoleTitle(
              generateInterviewKit({
                roleTitle: GENERIC_ROLE_TITLE,
                jdText: page.bodyStorage,
                sourceType: 'confluence-page',
                sourceRef: page.id,
                sourceTitle: page.title
              }).workplaceSetting
            );
      const summary = `Candidate: ${candidateName} — ${resolvedRole}`.slice(0, 250);
      const descriptionText = [
        `Candidate: ${candidateName}`,
        `Interview Loop Role: ${resolvedRole}`,
        `Confluence JD Page ID: ${page.id}`,
        'Interview Loop Auto-Init: pending',
        'Created via Interview Loop Kit from Confluence Job Description. Full kit is automatically materialized in Jira storage on first panel open.'
      ].join('\n');

      const created = await createJiraIssue({
        projectKey,
        issueTypeId: taskType.id,
        summary,
        descriptionText,
        labels: ['interview-loop-candidate']
      });

      // Generate kit purely in memory (do NOT write to Confluence's isolated KVS — Jira is canonical!)
      const kitPreview = generateInterviewKit({
        roleTitle: resolvedRole,
        jdText: page.bodyStorage,
        sourceType: 'confluence-page',
        sourceRef: page.id,
        sourceTitle: page.title,
        issueKey: created.key
      });

      let subtasksResult = null;
      if (createSubtasks) {
        subtasksResult = await executeCreateInterviewerSubtasks({
          issueKey: created.key,
          kitOverride: kitPreview,
          context
        });
      }

      return {
        ok: true,
        issueKey: created.key,
        summary,
        roleTitle: kitPreview.roleTitle,
        competencyCount: kitPreview.competencies.length,
        subtasksCreated: subtasksResult?.createdCount || 0,
        linkWarnings: subtasksResult?.linkWarnings || [],
        storageNote: 'Jira candidate issue created with linked Confluence JD Page ID; full kit auto-initializes in Jira storage when opened.'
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
