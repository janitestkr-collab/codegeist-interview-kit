import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
  DynamicTable,
  EmptyState,
  Heading,
  HelperMessage,
  Inline,
  Label,
  List,
  ListItem,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  useProductContext,
  xcss
} from '@forge/react';
import { invoke, NavigationTarget, router, rovo } from '@forge/bridge';
import { applyLoadResult } from './loadResult';

const heroCardStyle = xcss({
  padding: 'space.250',
  backgroundColor: 'elevation.surface',
  borderRadius: 'radius.large',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const cardStyle = xcss({
  padding: 'space.200',
  backgroundColor: 'elevation.surface',
  borderRadius: 'radius.large',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const subtleBoxStyle = xcss({
  padding: 'space.150',
  backgroundColor: 'elevation.surface.sunken',
  borderRadius: 'radius.medium',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const pillStyle = xcss({
  paddingInline: 'space.150',
  paddingBlock: 'space.050',
  backgroundColor: 'elevation.surface',
  borderRadius: 'radius.medium',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const kpiCellStyle = xcss({
  paddingInline: 'space.200',
  paddingBlock: 'space.050'
});

const kpiCellDividedStyle = xcss({
  paddingInline: 'space.200',
  paddingBlock: 'space.050',
  borderLeftStyle: 'solid',
  borderLeftWidth: 'border.width',
  borderLeftColor: 'color.border'
});

const footerStyle = xcss({
  paddingBlockStart: 'space.150',
  borderTopStyle: 'solid',
  borderTopWidth: 'border.width',
  borderTopColor: 'color.border'
});

const DECISION_OPTIONS = [
  { label: 'Proceed to Offer', value: 'PROCEED_TO_OFFER' },
  { label: 'Request Follow-Up Interview', value: 'FOLLOW_UP_INTERVIEW' },
  { label: 'Hold — Gather Missing Evidence', value: 'HOLD_MORE_EVIDENCE' },
  { label: 'Do Not Proceed', value: 'DO_NOT_PROCEED' }
];

function formatHumanDecision(decision) {
  switch (decision) {
    case 'PROCEED_TO_OFFER':
      return { label: 'Offer Approved', appearance: 'success' };
    case 'FOLLOW_UP_INTERVIEW':
      return { label: 'Follow-Up', appearance: 'inprogress' };
    case 'HOLD_MORE_EVIDENCE':
      return { label: 'On Hold', appearance: 'moved' };
    case 'DO_NOT_PROCEED':
      return { label: 'Declined', appearance: 'removed' };
    default:
      return { label: String(decision || 'Recorded').replace(/_/g, ' '), appearance: 'default' };
  }
}

const SCORE_OPTIONS = [
  { label: '1 — Below Bar (Concern / No Evidence)', value: '1' },
  { label: '2 — Developing (Partial / Needs Coaching)', value: '2' },
  { label: '3 — Meets Bar (Solid, Independent)', value: '3' },
  { label: '4 — Exceeds Bar (Role Model / Multiplier)', value: '4' }
];

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function statusLozengeAppearance(status) {
  switch (status) {
    case 'Strong Evidence':
    case 'Verified':
      return 'success';
    case 'Calibration Gap':
    case 'Score Without Evidence':
      return 'moved';
    case 'Missing Score':
    case 'Below Bar Evidence':
    case 'Blocked':
      return 'removed';
    default:
      return 'default';
  }
}

function overviewStatusAppearance(status) {
  if (status === 'Verified') return 'success';
  if (status === 'Blocked') return 'removed';
  return 'default';
}

// Decision status comes only from the server's single decision view (docs/DECISION_MODEL.md §4, §8)
function memoStatusBadge(
  memo,
  approval,
  approvalIsCurrent = false,
  memoIsStale = false,
  decisionReadStatus = 'OK',
  kitOutdated = false
) {
  if (decisionReadStatus === 'UNAVAILABLE') {
    return { label: 'Decision Status Unavailable', appearance: 'removed' };
  }
  if (kitOutdated) {
    return {
      label: approval ? 'Re-Review Required — Kit Out of Date' : 'Blocked — Kit Out of Date',
      appearance: 'removed'
    };
  }
  if (approval && approvalIsCurrent) {
    const dec = formatHumanDecision(approval.decision);
    return { label: `Human Decision: ${dec.label}`, appearance: dec.appearance };
  }
  if (approval && !approvalIsCurrent) {
    return { label: 'Re-Review Required (Evidence Changed)', appearance: 'moved' };
  }
  if (!memo) {
    return { label: 'Memo Not Drafted', appearance: 'default' };
  }
  if (memoIsStale) {
    return { label: 'Blocked — Memo Out of Date', appearance: 'moved' };
  }
  if (memo.commentsTruncated || memo.evidenceReadiness === 'INCOMPLETE_COMMENT_HISTORY') {
    return { label: 'Blocked — Comment History Truncated', appearance: 'removed' };
  }
  if (memo.evidenceReadiness === 'READY_FOR_HUMAN_DECISION') {
    return { label: 'Draft — Ready for Human Review', appearance: 'success' };
  }
  return { label: 'Draft — Blocked on Evidence', appearance: 'removed' };
}

/**
 * Reconcile Overview metrics strictly from live server ratings and mandatory blockers.
 * Shares one readiness rule with the server, Feedback tab, Decision Memo tab, and Hub:
 * mandatory blockers gate readiness; vague-judgment notes remain advisory coaching only.
 */
function computeOverviewMetrics({ kit, memo, memoIsStale, kitOutdated, decisionReadStatus }) {
  const rawRows = memo?.evidenceTable || [];
  const totalCompetencies = rawRows.length || kit?.competencies?.length || 0;

  const vagueCount = memo?.vagueJudgementFlags?.length || 0;
  const biasCount = memo?.biasRiskFlags?.length || 0;
  const missingCount = memo?.missingScores?.length || 0;
  const calibrationGapCount = memo?.calibrationGaps?.length || 0;
  const unresolvedRefCount = memo?.unresolvedCompetencyReferences?.length || 0;

  const computedRows = rawRows.map((row) => {
    const ratings = (row.scores || [])
      .map((s) => Number(s.score))
      .filter((n) => Number.isFinite(n));
    const hasScores = ratings.length > 0;
    const rowAvg = hasScores
      ? ratings.reduce((sum, v) => sum + v, 0) / ratings.length
      : null;
    const rowMin = hasScores ? Math.min(...ratings) : null;
    const rowMax = hasScores ? Math.max(...ratings) : null;
    const rowSpread = ratings.length >= 2 ? rowMax - rowMin : null;

    let calibrationLabel = '—';
    if (ratings.length === 1) {
      calibrationLabel = `Single (${rowMin}/4)`;
    } else if (ratings.length >= 2) {
      calibrationLabel =
        rowSpread >= 2
          ? `Split (${rowMin}–${rowMax})`
          : `Aligned (${rowMin}–${rowMax})`;
    }

    // Overview table statuses strictly Verified / Blocked / Missing (aligned to mandatory evidence rules)
    let overviewStatus = 'Missing';
    if (!hasScores || row.status === 'Missing Score') {
      overviewStatus = 'Missing';
    } else if (
      row.status === 'Calibration Gap' ||
      row.status === 'Score Without Evidence' ||
      row.status === 'Needs Evidence'
    ) {
      overviewStatus = 'Blocked';
    } else {
      overviewStatus = 'Verified';
    }

    return {
      competencyId: row.competencyId,
      competencyName: row.competencyName,
      ratings,
      rowAvg,
      scoreLabel: rowAvg !== null ? `${rowAvg.toFixed(1)} / 4` : '—',
      rowMin,
      rowMax,
      rowSpread,
      calibrationLabel,
      overviewStatus,
      rawStatus: row.status
    };
  });

  const verifiedCount = computedRows.filter((r) => r.overviewStatus === 'Verified').length;
  const scoreWithoutEvidenceCount = computedRows.filter((r) => r.rawStatus === 'Score Without Evidence').length;

  const scoredRowAvgs = computedRows.filter((r) => r.rowAvg !== null).map((r) => r.rowAvg);
  const overallAvg =
    scoredRowAvgs.length > 0
      ? scoredRowAvgs.reduce((sum, v) => sum + v, 0) / scoredRowAvgs.length
      : null;

  const multiRatingSpreads = computedRows
    .filter((r) => r.rowSpread !== null)
    .map((r) => r.rowSpread);
  // Singleton ratings have no cross-interviewer comparison -> display em dash
  const maxSpread = multiRatingSpreads.length > 0 ? Math.max(...multiRatingSpreads) : null;

  const blockingReasons = [];
  if (decisionReadStatus === 'UNAVAILABLE') {
    blockingReasons.push('Decision storage temporarily unavailable');
  }
  if (kitOutdated) {
    blockingReasons.push('Job description updated — refresh kit');
  }
  if (memoIsStale) {
    blockingReasons.push('Feedback changed — re-analyze required');
  }
  if (memo?.commentsTruncated) {
    blockingReasons.push('Comment history truncated');
  }
  if (missingCount > 0) {
    blockingReasons.push(pluralize(missingCount, 'missing score'));
  }
  if (biasCount > 0) {
    blockingReasons.push(pluralize(biasCount, 'bias flag'));
  }
  if (calibrationGapCount > 0) {
    blockingReasons.push(pluralize(calibrationGapCount, 'calibration split'));
  }
  if (scoreWithoutEvidenceCount > 0) {
    blockingReasons.push(pluralize(scoreWithoutEvidenceCount, 'score without evidence', 'scores without evidence'));
  }
  if (unresolvedRefCount > 0) {
    blockingReasons.push(pluralize(unresolvedRefCount, 'unresolved reference'));
  }
  if (
    memo &&
    memo.evidenceReadiness !== 'READY_FOR_HUMAN_DECISION' &&
    blockingReasons.length === 0
  ) {
    blockingReasons.push('Additional observable evidence required');
  }

  const mandatoryBlockerCount =
    biasCount +
    missingCount +
    calibrationGapCount +
    unresolvedRefCount +
    scoreWithoutEvidenceCount +
    (kitOutdated ? 1 : 0) +
    (memoIsStale ? 1 : 0) +
    (memo?.commentsTruncated ? 1 : 0) +
    (decisionReadStatus === 'UNAVAILABLE' ? 1 : 0);

  const isBlocked =
    Boolean(memo) &&
    (blockingReasons.length > 0 || memo.evidenceReadiness !== 'READY_FOR_HUMAN_DECISION');

  const formatSpread = (val) => {
    if (val === null) return '—';
    return Number.isInteger(val) ? String(val) : val.toFixed(1);
  };

  return {
    totalCompetencies,
    verifiedCount,
    computedRows,
    overallAvg,
    avgScoreDisplay: overallAvg !== null ? `${overallAvg.toFixed(1)} / 4.0` : '—',
    maxSpread,
    maxSpreadDisplay: formatSpread(maxSpread),
    mandatoryBlockerCount,
    blockersDisplay: memo ? String(mandatoryBlockerCount) : '—',
    vagueCount,
    biasCount,
    missingCount,
    calibrationGapCount,
    blockingReasons,
    isBlocked
  };
}

function makeClientIdempotencyKey() {
  return `ui-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

const App = () => {
  const productContext = useProductContext();
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [selectedTab, setSelectedTab] = useState(0);
  const [notice, setNotice] = useState(null);
  const [actionWarnings, setActionWarnings] = useState([]);
  const [errorMsg, setErrorMsg] = useState(null);
  const [rovoAvailable, setRovoAvailable] = useState(false);
  const [showDraftCommentPreview, setShowDraftCommentPreview] = useState(false);

  // Kit builder & Confluence publishing inputs
  const [selectedPageOption, setSelectedPageOption] = useState(null);
  const [manualPageId, setManualPageId] = useState('');
  const [roleOverride, setRoleOverride] = useState('');
  const [selectedPublishSpace, setSelectedPublishSpace] = useState(null);
  const [publishParentPageId, setPublishParentPageId] = useState('');

  // Quick structured feedback inputs
  const [fbInterviewer, setFbInterviewer] = useState('');
  const [fbCompOption, setFbCompOption] = useState(null);
  const [fbScoreOption, setFbScoreOption] = useState(SCORE_OPTIONS[2]);
  const [fbEvidence, setFbEvidence] = useState('');

  // Human approval & governance inputs (approver identity is verified server-side; decision starts blank)
  const [decisionOption, setDecisionOption] = useState(null);
  const [rationale, setRationale] = useState('');
  const [acknowledgeFlags, setAcknowledgeFlags] = useState(false);
  const [postAuditComment, setPostAuditComment] = useState(false);
  const [pendingIdempotencyKey, setPendingIdempotencyKey] = useState(() => makeClientIdempotencyKey());

  // Project-Admin privacy cleanup inputs
  const [privacyTargetAccountId, setPrivacyTargetAccountId] = useState('');
  const [purgeLegacyMemoFlag, setPurgeLegacyMemoFlag] = useState(true);

  const loadState = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await invoke('getPanelState');
      // A failed reload clears the previous state so stale decisions are never shown as current
      const next = applyLoadResult(res, 'Failed to load Interview Loop Kit state.');
      setState(next.state);
      if (next.errorMsg) {
        setErrorMsg(next.errorMsg);
      } else if (res.currentUser?.displayName) {
        setFbInterviewer((prev) => prev || res.currentUser.displayName);
      }
    } catch (err) {
      setState(null);
      setErrorMsg(err?.message || 'Error communicating with Forge resolver.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadState();
    rovo
      .isEnabled()
      .then((enabled) => setRovoAvailable(Boolean(enabled)))
      .catch(() => setRovoAvailable(false));
  }, []);

  // Reset governance acknowledgement, draft preview, decision selection, and idempotency key when evidence changes
  const currentMemoFingerprint = state?.memo?.evidenceFingerprint || '';
  useEffect(() => {
    setAcknowledgeFlags(false);
    setDecisionOption(null);
    setShowDraftCommentPreview(false);
    setPendingIdempotencyKey(makeClientIdempotencyKey());
  }, [currentMemoFingerprint]);

  const handleBuildKit = async () => {
    setBusy(true);
    setNotice(null);
    setActionWarnings([]);
    setErrorMsg(null);
    try {
      const pageId = manualPageId.trim() || selectedPageOption?.value || '';
      const res = await invoke('buildKit', {
        confluencePageId: pageId,
        roleTitle: roleOverride.trim()
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to build interview kit.');
      } else {
        setNotice(`Interview kit stored on ${res.issueKey} (${res.kit.competencies.length} competencies, 1-4 rubric, Do-Not-Ask guardrails).`);
        if (res.sourceFallbackWarning) {
          setActionWarnings([res.sourceFallbackWarning]);
        }
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to generate interview kit.');
    } finally {
      setBusy(false);
    }
  };

  const handleAnalyzeFeedback = async (postDraftComment = false) => {
    setBusy(true);
    setNotice(null);
    setActionWarnings([]);
    setErrorMsg(null);
    try {
      const res = await invoke('analyzeFeedback', { postDraftComment });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to analyze feedback.');
      } else {
        const extra = res.postedCommentId ? ` Draft debrief comment posted (#${res.postedCommentId}).` : '';
        setNotice(`Draft decision memo updated for human review.${extra}`);
        const warnings = [];
        if (res.kitOutdatedWarning) warnings.push(res.kitOutdatedWarning);
        if (res.commentError) warnings.push(res.commentError);
        if (warnings.length > 0) setActionWarnings(warnings);
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to analyze interviewer feedback.');
    } finally {
      setBusy(false);
    }
  };

  const handlePostDraftComment = async () => {
    const curMemo = state?.memo;
    if (!curMemo?.evidenceFingerprint) {
      setErrorMsg('Analyze feedback first before posting a draft debrief comment.');
      return;
    }
    setBusy(true);
    setNotice(null);
    setActionWarnings([]);
    setErrorMsg(null);
    try {
      const res = await invoke('postDraftMemoComment', {
        expectedMemoFingerprint: curMemo.evidenceFingerprint
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not post draft memo comment.');
      } else {
        setShowDraftCommentPreview(false);
        setNotice(`Posted minimized DRAFT debrief summary as Jira comment #${res.commentId}.`);
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error posting draft memo comment.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitFeedback = async () => {
    const activeComp = fbCompOption || competencyOptions[0];
    if (!activeComp?.label || !fbScoreOption?.value || !fbEvidence.trim()) {
      setErrorMsg('Please select a competency, choose a 1-4 score, and write observable behavioral evidence.');
      return;
    }
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('submitStructuredFeedback', {
        interviewerName: fbInterviewer.trim() || 'Panel Interviewer',
        competencyId: activeComp.value,
        competencyName: activeComp.rawName || activeComp.label,
        score: Number(fbScoreOption.value),
        evidence: fbEvidence.trim()
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to record structured feedback.');
      } else {
        setFbEvidence('');
        setNotice('Structured feedback posted to Jira comments and evidence ledger refreshed.');
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to save feedback.');
    } finally {
      setBusy(false);
    }
  };

  const handleRecordApproval = async () => {
    if (!decisionOption?.value || rationale.trim().length < 10) {
      setErrorMsg('Choose a human decision and write at least 10 characters of evidence-based rationale.');
      return;
    }
    if (state?.kitOutdated) {
      setErrorMsg('The job description changed after this interview kit was built. Refresh the interview kit and re-analyze feedback before recording a human decision.');
      return;
    }
    const curMemo = state?.memo;
    if (!curMemo || state?.memoIsStale) {
      setErrorMsg('Evidence has changed or no memo exists. Click "Analyze Feedback & Draft Memo" before recording a decision.');
      return;
    }
    const unresolvedCount =
      (curMemo?.biasRiskFlags?.length || 0) +
      (curMemo?.missingScores?.length || 0) +
      (curMemo?.calibrationGaps?.length || 0);
    if (decisionOption.value === 'PROCEED_TO_OFFER' && unresolvedCount > 0 && !acknowledgeFlags) {
      setErrorMsg(
        'Governance gate: Please check the explicit human-accountability confirmation box after reviewing all unresolved bias, missing-score, and calibration flags before approving Proceed to Offer.'
      );
      return;
    }
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('recordHumanApproval', {
        decision: decisionOption.value,
        rationale: rationale.trim(),
        acknowledgeUnresolvedFlags: acknowledgeFlags === true,
        postAuditComment: postAuditComment === true,
        expectedMemoFingerprint: curMemo.evidenceFingerprint || '',
        // The latest decision this reviewer saw; the server refuses if a newer one was recorded meanwhile
        expectedLatestDecisionId: state?.approval?.entryId || null,
        idempotencyKey: pendingIdempotencyKey
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to record human approval.');
      } else {
        setDecisionOption(null);
        setRationale('');
        setAcknowledgeFlags(false);
        setPendingIdempotencyKey(makeClientIdempotencyKey());
        const auditCommentMsg = res.postedAuditCommentId
          ? ` Audit summary posted as Jira comment #${res.postedAuditCommentId}.`
          : res.auditCommentError
            ? ` (${res.auditCommentError})`
            : '';
        setNotice(
          `Human decision "${res.approval.decision.replace(/_/g, ' ')}" recorded immutably for this evidence version on ${state?.issue?.key}.${auditCommentMsg}`
        );
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error recording human approval.');
    } finally {
      setBusy(false);
    }
  };

  const handleOpenRovo = async () => {
    setErrorMsg(null);
    try {
      await rovo.open({
        type: 'forge',
        agentName: 'Interview Kit Builder',
        agentKey: 'interview-kit-builder',
        prompt: `Review Jira issue ${state?.issue?.key || ''} — build or refresh the structured interview kit and analyze interviewer feedback for evidence gaps.`
      });
    } catch (err) {
      setNotice('Rovo Chat could not be opened on this site (Rovo may not be enabled on this plan). All kit & memo tools work directly inside this panel.');
    }
  };

  const openJiraIssue = (issueKey) => {
    router.open({ target: NavigationTarget.Issue, issueKey }).catch(() => {
      const base = (productContext?.siteUrl || '').replace(/\/+$/, '');
      router.open(base ? `${base}/browse/${issueKey}` : `/browse/${issueKey}`);
    });
  };

  const openConfluencePath = (webUrlPath) => {
    if (!webUrlPath) return;
    const base = (productContext?.siteUrl || '').replace(/\/+$/, '');
    router.open(base ? `${base}${webUrlPath}` : webUrlPath);
  };

  const handleCreateSubtasks = async () => {
    setBusy(true);
    setNotice(null);
    setActionWarnings([]);
    setErrorMsg(null);
    try {
      const res = await invoke('createInterviewerSubtasks');
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not create interviewer sub-tasks.');
      } else {
        setNotice(
          res.createdCount > 0
            ? `Created ${res.createdCount} interviewer task(s) (${res.skippedCount} already existed; Jira Assignee left for your team).`
            : `All ${res.skippedCount} interviewer task(s) already exist — no duplicates created.`
        );
        if (Array.isArray(res.linkWarnings) && res.linkWarnings.length > 0) {
          setActionWarnings(res.linkWarnings);
        }
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error creating interviewer sub-tasks.');
    } finally {
      setBusy(false);
    }
  };

  const handlePublishKitToConfluence = async () => {
    if (!selectedPublishSpace?.value) {
      setErrorMsg('Please explicitly select a restricted target Confluence space before publishing.');
      return;
    }
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('publishKitToConfluence', {
        spaceId: selectedPublishSpace.value,
        parentId: publishParentPageId.trim() || ''
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not publish Interview Kit to Confluence.');
      } else {
        setNotice(
          `${res.updated ? 'Updated' : 'Published'} Confluence Interview Kit (Page ID: ${res.page.pageId}, v${res.page.versionNumber}).${res.commentWarning ? ` (${res.commentWarning})` : ''}`
        );
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error publishing Interview Kit to Confluence.');
    } finally {
      setBusy(false);
    }
  };

  const handlePublishDecisionToConfluence = async () => {
    if (!selectedPublishSpace?.value) {
      setErrorMsg('Please explicitly select a restricted target Confluence space before publishing.');
      return;
    }
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('publishDecisionBriefToConfluence', {
        spaceId: selectedPublishSpace.value,
        parentId: publishParentPageId.trim() || ''
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not publish Decision Brief to Confluence.');
      } else {
        setNotice(
          `${res.updated ? 'Updated' : 'Published'} Hiring Decision Brief in Confluence (Page ID: ${res.page.pageId}, v${res.page.versionNumber}).${res.commentWarning ? ` (${res.commentWarning})` : ''}`
        );
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error publishing Decision Brief to Confluence.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunIssuePrivacyCleanup = async () => {
    if (!privacyTargetAccountId.trim() && !purgeLegacyMemoFlag) {
      setErrorMsg('Enter an Atlassian accountId to anonymize or keep legacy memo purge enabled.');
      return;
    }
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('anonymizeApproverAccount', {
        targetAccountId: privacyTargetAccountId.trim(),
        purgeLegacyMemo: purgeLegacyMemoFlag === true
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not complete privacy cleanup.');
      } else {
        setPrivacyTargetAccountId('');
        if (res.verificationStatus === 'NO_MATCH_RECHECK_IF_RECENT') {
          setNotice(
            `Checked ${res.issueKey}: no matching records found on direct keys. ${res.consistencyNote}`
          );
        } else {
          setNotice(
            `Privacy cleanup completed on ${res.issueKey}: anonymized ${res.anonymizedRecordCount} decision record(s); legacy memo purged: ${res.legacyMemoPurged ? 'yes' : 'no'}.`
          );
        }
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error running privacy cleanup.');
    } finally {
      setBusy(false);
    }
  };

  if (loading && !state) {
    return (
      <Box padding="space.200">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" />
          <Text color="color.text.subtle">Loading Interview Loop Kit...</Text>
        </Inline>
      </Box>
    );
  }

  if (!state) {
    return (
      <Box padding="space.200">
        <Stack space="space.150">
          <SectionMessage appearance="error" title="Interview Loop Kit could not be loaded">
            <Text>{errorMsg || 'Failed to load Interview Loop Kit state.'}</Text>
          </SectionMessage>
          <Inline>
            <Button appearance="primary" isDisabled={loading} onClick={loadState}>
              Reload
            </Button>
          </Inline>
        </Stack>
      </Box>
    );
  }

  const issue = state?.issue;
  const permissions = state?.permissions || {};
  const kit = state?.kit;
  const memo = state?.memo;
  const memoIsStale = Boolean(state?.memoIsStale);
  const kitOutdated = Boolean(state?.kitOutdated);
  const approval = state?.approval;
  const approvalIsCurrent = Boolean(state?.approvalIsCurrent);
  const legacyUnverifiedApproval = state?.legacyUnverifiedApproval || null;
  const subtasks = state?.subtasks || [];
  const publishedPages = state?.publishedPages || {};
  const badge = memoStatusBadge(
    memo,
    approval,
    approvalIsCurrent,
    memoIsStale,
    state?.decisionReadStatus,
    kitOutdated
  );

  const overview = computeOverviewMetrics({
    kit,
    memo,
    memoIsStale,
    kitOutdated,
    decisionReadStatus: state?.decisionReadStatus || 'OK'
  });

  const isDraftCommentGated =
    !kit ||
    !memo ||
    overview.isBlocked ||
    kitOutdated ||
    memoIsStale ||
    Boolean(memo?.commentsTruncated) ||
    memo?.evidenceReadiness !== 'READY_FOR_HUMAN_DECISION' ||
    state?.decisionReadStatus === 'UNAVAILABLE' ||
    !permissions.canComment;

  const competencyPillText = !kit
    ? 'No kit yet'
    : memo
      ? `${overview.verifiedCount}/${overview.totalCompetencies} competencies`
      : `0/${overview.totalCompetencies} competencies`;

  const feedbackTabCount = memo ? memo.feedbackCommentCount : (state?.commentCount || 0);

  const unresolvedBiasCount = memo?.biasRiskFlags?.length || 0;
  const unresolvedMissingCount = memo?.missingScores?.length || 0;
  const unresolvedCalibrationCount = memo?.calibrationGaps?.length || 0;
  const hasUnresolvedFlags =
    unresolvedBiasCount > 0 || unresolvedMissingCount > 0 || unresolvedCalibrationCount > 0;
  const requiresGovernanceAck =
    decisionOption?.value === 'PROCEED_TO_OFFER' && hasUnresolvedFlags;

  const pageOptions = [
    { label: 'Use current Jira issue description (or linked JD ID)', value: '' },
    ...(state?.confluencePages || []).map((p) => ({
      label: `${p.title} (ID: ${p.id})`,
      value: p.id
    }))
  ];

  const spaceOptions = [
    { label: 'Select a restricted Confluence space...', value: '' },
    ...(state?.confluenceSpaces || []).map((s) => ({
      label: `${s.name} (${s.key})`,
      value: s.id
    }))
  ];

  const isConfluenceKit = kit?.source?.type === 'confluence-page';
  const competencyOptions = (kit?.competencies || []).map((c) => ({
    label:
      isConfluenceKit && c.isCustom
        ? `Custom Competency #${c.order || 1} — ${c.name} (posts as Custom Competency #${c.order || 1} [${c.stableRef || 'ref'}])`
        : c.name,
    rawName: c.name,
    value: c.id
  }));

  // Overview 4-row Competency Evidence Ledger (calm monochrome, strictly Verified / Blocked / Missing)
  const overviewLedgerHead = {
    cells: [
      { key: 'competency', content: 'Competency' },
      { key: 'score', content: 'Score' },
      { key: 'calibration', content: 'Calibration' },
      { key: 'status', content: 'Status' }
    ]
  };

  const overviewLedgerRows = memo
    ? overview.computedRows.map((row) => ({
        key: row.competencyId,
        cells: [
          { key: 'competency', content: <Text weight="medium">{row.competencyName}</Text> },
          { key: 'score', content: <Text>{row.scoreLabel}</Text> },
          { key: 'calibration', content: <Text color="color.text.subtle">{row.calibrationLabel}</Text> },
          {
            key: 'status',
            content: (
              <Lozenge appearance={overviewStatusAppearance(row.overviewStatus)}>
                {row.overviewStatus}
              </Lozenge>
            )
          }
        ]
      }))
    : (kit?.competencies || []).map((comp) => ({
        key: comp.id,
        cells: [
          { key: 'competency', content: <Text weight="medium">{comp.name}</Text> },
          { key: 'score', content: <Text color="color.text.subtlest">—</Text> },
          { key: 'calibration', content: <Text color="color.text.subtlest">—</Text> },
          { key: 'status', content: <Lozenge appearance="default">Missing</Lozenge> }
        ]
      }));

  // Detailed Evidence Matrix for Feedback tab
  const evidenceTableHead = {
    cells: [
      { key: 'competency', content: 'Competency & Status' },
      { key: 'scores', content: 'Scores (1-4)' },
      { key: 'evidence', content: 'Observable Evidence' }
    ]
  };

  const evidenceTableRows = (memo?.evidenceTable || []).map((row) => ({
    key: row.competencyId,
    cells: [
      {
        key: 'competency',
        content: (
          <Stack space="space.075">
            <Text weight="bold">{row.competencyName}</Text>
            <Inline space="space.075" alignBlock="center" shouldWrap>
              <Lozenge appearance={statusLozengeAppearance(row.status)}>{row.status}</Lozenge>
              {row.vagueNotesCount > 0 ? (
                <Text size="small" color="color.text.subtle">
                  {pluralize(row.vagueNotesCount, 'vague note')}
                </Text>
              ) : null}
            </Inline>
            <Text size="small" color="color.text.subtle">Owner: {row.interviewerRole}</Text>
          </Stack>
        )
      },
      {
        key: 'scores',
        content:
          row.scores.length > 0 ? (
            <Stack space="space.050">
              <Text weight="bold">Avg: {Number(row.averageScore).toFixed(1)} / 4</Text>
              {row.scores.map((s, idx) => (
                <Text key={idx} size="small" color="color.text.subtle">
                  {s.interviewer}: {s.score}/4
                </Text>
              ))}
            </Stack>
          ) : (
            <Lozenge appearance="default">Missing</Lozenge>
          )
      },
      {
        key: 'evidence',
        content:
          row.observableEvidence.length > 0 ? (
            <Stack space="space.050">
              {row.observableEvidence.map((ev, idx) => (
                <Text key={idx} size="small">
                  • ({ev.interviewer}) {ev.quote}
                </Text>
              ))}
            </Stack>
          ) : (
            <Text size="small" color="color.text.subtle">No concrete behavioral evidence recorded yet.</Text>
          )
      }
    ]
  }));

  // Hero status lozenge and copy (evidence readiness strictly aligned with server; current/stale decision shown clearly)
  let heroLozenge = { appearance: 'default', label: 'KIT NOT BUILT' };
  let heroDecisionLozenge = null;
  let heroHeadline = 'No interview kit configured yet';
  let heroSubline = 'Build a structured interview kit from a Confluence job description or this Jira issue to begin.';

  if (approval && approvalIsCurrent) {
    const dec = formatHumanDecision(approval.decision);
    heroDecisionLozenge = { appearance: dec.appearance, label: dec.label.toUpperCase() };
  } else if (approval && !approvalIsCurrent) {
    const dec = formatHumanDecision(approval.decision);
    heroDecisionLozenge = { appearance: 'moved', label: `RE-REVIEW (PRIOR: ${dec.label.toUpperCase()})` };
  }

  if (kit && !memo) {
    heroLozenge =
      state?.decisionReadStatus === 'UNAVAILABLE' || kitOutdated
        ? { appearance: 'removed', label: 'BLOCKED ON EVIDENCE' }
        : { appearance: 'default', label: 'AWAITING FEEDBACK ANALYSIS' };
    heroHeadline = `0 / ${overview.totalCompetencies} competencies verified`;
    heroSubline =
      state?.decisionReadStatus === 'UNAVAILABLE'
        ? 'Decision storage temporarily unavailable · Reload before recording a decision.'
        : kitOutdated
          ? 'Job description updated — refresh interview kit and analyze feedback.'
          : `Found ${pluralize(state?.commentCount || 0, 'Jira comment')} · Analyze feedback to verify observable evidence before debrief.`;
  } else if (kit && memo) {
    heroHeadline = `${overview.verifiedCount} / ${overview.totalCompetencies} competencies verified`;
    const advisoryPart =
      overview.vagueCount > 0
        ? ` · ${pluralize(overview.vagueCount, 'advisory vague judgment')}`
        : ' · 0 advisory notes';
    if (overview.isBlocked) {
      heroLozenge = { appearance: 'removed', label: 'BLOCKED ON EVIDENCE' };
      heroSubline = `${overview.blockingReasons.join(' · ')}${advisoryPart} · Jira draft comment gated until resolved.`;
    } else if (approval && approvalIsCurrent) {
      heroLozenge = { appearance: 'success', label: 'EVIDENCE READY' };
      heroSubline = `${pluralize(memo.interviewerCount, 'interviewer')} submitted observable evidence${advisoryPart} · Recorded by ${approval.reviewerName}.`;
    } else {
      heroLozenge = { appearance: 'success', label: 'READY FOR HUMAN DEBRIEF' };
      heroSubline = `${pluralize(memo.interviewerCount, 'interviewer')} submitted observable evidence${advisoryPart} · Human decision required.`;
    }
  }

  return (
    <Box padding="space.150">
      <Stack space="space.200">
        {/* Compact Top Strip (no duplicate panel chrome inside jira:issuePanel) */}
        <Inline spread="space-between" alignBlock="center" space="space.150" shouldWrap>
          <Text size="small" color="color.text.subtle">
            Human-in-the-loop debrief · Runs on Atlassian
          </Text>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Box xcss={pillStyle}>
              <Text size="small" weight="medium" color="color.text.subtle">
                {competencyPillText}
              </Text>
            </Box>
            <Button
              appearance="primary"
              isDisabled={busy || isDraftCommentGated}
              onClick={() => setShowDraftCommentPreview(true)}
            >
              Post Jira Draft Comment
            </Button>
          </Inline>
        </Inline>

        {showDraftCommentPreview && memo && !isDraftCommentGated ? (
          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <Inline spread="space-between" alignBlock="center" shouldWrap>
                <Heading size="xsmall">Confirm Static Jira Draft Comment (Minimized Summary)</Heading>
                <Lozenge appearance="default">Evidence {String(memo.evidenceFingerprint || '').slice(0, 12)}</Lozenge>
              </Inline>
              <SectionMessage appearance="information" title="Persistence & Privacy Disclosure">
                <Text>
                  Posts a static Jira comment visible to all viewers of {issue?.key}. Later comment restrictions or deletions will not retroactively edit posted comments. Candidate name, personal interviewer names, source JD/role titles, custom rubric names, raw excerpts, and bias quotes are omitted.
                </Text>
              </SectionMessage>
              <Box xcss={subtleBoxStyle}>
                <Stack space="space.050">
                  {String(memo.markdownDraft || '').split('\n').map((line, idx) => (
                    <Text key={idx} size="small" color="color.text.subtle">
                      {line || ' '}
                    </Text>
                  ))}
                </Stack>
              </Box>
              <Inline space="space.100" shouldWrap>
                <Button
                  appearance="primary"
                  isDisabled={busy || isDraftCommentGated}
                  onClick={handlePostDraftComment}
                >
                  {busy ? 'Posting...' : 'Confirm & Post Jira Comment'}
                </Button>
                <Button
                  appearance="subtle"
                  isDisabled={busy}
                  onClick={() => setShowDraftCommentPreview(false)}
                >
                  Cancel
                </Button>
              </Inline>
            </Stack>
          </Box>
        ) : null}

        {errorMsg ? (
          <SectionMessage appearance="error" title="Action could not be completed">
            <Text>{errorMsg}</Text>
          </SectionMessage>
        ) : null}

        {notice ? (
          <SectionMessage appearance="success" title="Updated">
            <Text>{notice}</Text>
          </SectionMessage>
        ) : null}

        {state?.autoInitFallbackWarning ? (
          <SectionMessage appearance="warning" title="Temporary Jira Description Fallback Active">
            <Text>{state.autoInitFallbackWarning}</Text>
          </SectionMessage>
        ) : null}

        {kitOutdated ? (
          <SectionMessage appearance="warning" title="Job Description Updated — Refresh Interview Kit Required">
            <Text>
              The source job description changed after this interview kit was built. Refresh the interview kit and re-analyze feedback before posting a draft comment or recording a human decision.
            </Text>
          </SectionMessage>
        ) : null}

        {actionWarnings.length > 0 ? (
          <SectionMessage appearance="warning" title="Action Warnings">
            <List type="unordered">
              {actionWarnings.map((w, idx) => (
                <ListItem key={idx}>{w}</ListItem>
              ))}
            </List>
          </SectionMessage>
        ) : null}

        <Tabs id="interview-loop-tabs" selected={selectedTab} onChange={setSelectedTab}>
          <TabList>
            <Tab>Overview</Tab>
            <Tab>Interview Kit</Tab>
            <Tab>Feedback ({feedbackTabCount})</Tab>
            <Tab>Decision Memo</Tab>
          </TabList>

          {/* TAB 0: OVERVIEW — Calm Hero Status Card + 4-Row Competency Evidence Ledger + 1-Line Footer */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
                <Box xcss={heroCardStyle}>
                  <Inline spread="space-between" alignBlock="center" space="space.250" shouldWrap>
                    <Stack space="space.100">
                      <Inline space="space.100" alignBlock="center" shouldWrap>
                        <Lozenge appearance={heroLozenge.appearance}>{heroLozenge.label}</Lozenge>
                        {heroDecisionLozenge ? (
                          <Lozenge appearance={heroDecisionLozenge.appearance}>{heroDecisionLozenge.label}</Lozenge>
                        ) : null}
                      </Inline>
                      <Heading size="large">{heroHeadline}</Heading>
                      <Text size="small" color="color.text.subtle">
                        {heroSubline}
                      </Text>
                      {!kit ? (
                        <Box paddingBlockStart="space.050">
                          <Inline space="space.100" shouldWrap>
                            <Button appearance="primary" isDisabled={busy} onClick={handleBuildKit}>
                              Build Interview Kit
                            </Button>
                            <Button appearance="subtle" isDisabled={busy} onClick={handleOpenRovo}>
                              {rovoAvailable ? 'Open Rovo Agent' : 'Launch Rovo Agent'}
                            </Button>
                          </Inline>
                        </Box>
                      ) : !memo ? (
                        <Box paddingBlockStart="space.050">
                          <Inline space="space.100" shouldWrap>
                            <Button
                              appearance="primary"
                              isDisabled={busy}
                              onClick={() => handleAnalyzeFeedback(false)}
                            >
                              Analyze Feedback &amp; Draft Memo
                            </Button>
                            <Button appearance="subtle" isDisabled={busy} onClick={() => setSelectedTab(2)}>
                              Add Structured Feedback
                            </Button>
                          </Inline>
                        </Box>
                      ) : null}
                    </Stack>

                    <Inline space="space.0" alignBlock="center">
                      <Box xcss={kpiCellStyle}>
                        <Stack space="space.025" alignInline="center">
                          <Heading size="large">{overview.avgScoreDisplay}</Heading>
                          <Text size="small" color="color.text.subtle">Avg Score</Text>
                        </Stack>
                      </Box>
                      <Box xcss={kpiCellDividedStyle}>
                        <Stack space="space.025" alignInline="center">
                          <Heading size="large">{overview.maxSpreadDisplay}</Heading>
                          <Text size="small" color="color.text.subtle">Max Spread</Text>
                        </Stack>
                      </Box>
                      <Box xcss={kpiCellDividedStyle}>
                        <Stack space="space.025" alignInline="center">
                          <Heading size="large">{overview.blockersDisplay}</Heading>
                          <Text size="small" color="color.text.subtle">Blockers</Text>
                        </Stack>
                      </Box>
                    </Inline>
                  </Inline>
                </Box>

                {overviewLedgerRows.length > 0 ? (
                  <DynamicTable head={overviewLedgerHead} rows={overviewLedgerRows} />
                ) : null}

                <Box xcss={footerStyle}>
                  <Text size="small" color="color.text.subtlest">
                    Draft only — Interview Loop Kit never recommends Hire/No-Hire. Data stays in Atlassian.
                  </Text>
                </Box>
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 1: INTERVIEW KIT */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
                <Inline space="space.100" shouldWrap>
                  <Button appearance="primary" isDisabled={busy} onClick={handleBuildKit}>
                    {kit ? 'Refresh Interview Kit' : 'Build Interview Kit'}
                  </Button>
                  <Button appearance="default" isDisabled={busy} onClick={() => handleAnalyzeFeedback(false)}>
                    Analyze Feedback &amp; Draft Memo
                  </Button>
                  <Button appearance="subtle" isDisabled={busy} onClick={handleOpenRovo}>
                    {rovoAvailable ? 'Open Rovo Agent: Interview Kit Builder' : 'Launch Rovo Agent'}
                  </Button>
                  <Button appearance="subtle" iconBefore="refresh" isDisabled={busy} onClick={loadState}>
                    Reload
                  </Button>
                </Inline>

                {/* Source Picker */}
                <Box xcss={subtleBoxStyle}>
                  <Stack space="space.150">
                    <Heading size="xsmall">Build Kit From Job Description</Heading>
                    <Label labelFor="jd-page-select">Confluence Job Description Page</Label>
                    <Select
                      inputId="jd-page-select"
                      options={pageOptions}
                      value={selectedPageOption || pageOptions[0]}
                      onChange={(opt) => setSelectedPageOption(opt)}
                    />
                    <Inline space="space.150" shouldWrap>
                      <Box>
                        <Label labelFor="manual-page-id">Or Confluence Page ID</Label>
                        <Textfield
                          id="manual-page-id"
                          value={manualPageId}
                          onChange={(e) => setManualPageId(e.target.value)}
                          placeholder="e.g. 131073"
                        />
                      </Box>
                      <Box>
                        <Label labelFor="role-override">Role Title Override (Optional)</Label>
                        <Textfield
                          id="role-override"
                          value={roleOverride}
                          onChange={(e) => setRoleOverride(e.target.value)}
                          placeholder="e.g. Clinic Operations Coordinator"
                        />
                      </Box>
                    </Inline>
                    <HelperMessage>
                      If left blank, automatically uses any &quot;Confluence JD Page ID&quot; in the Jira description or falls back to the Jira issue description.
                    </HelperMessage>
                  </Stack>
                </Box>

                {!kit ? (
                  <Stack space="space.150">
                    {state?.legacyKitReference ? (
                      <SectionMessage appearance="information" title="Legacy v2 Kit Reference Detected">
                        <Text>
                          A pre-v3 kit reference exists on this issue ({state.legacyKitReference.sourceType}: {state.legacyKitReference.sourceRef}). Click Build Interview Kit to rebuild full questions, 1–4 rubrics, and Do-Not-Ask guardrails from the source job description.
                        </Text>
                      </SectionMessage>
                    ) : null}
                    <EmptyState
                      header="No interview kit generated yet"
                      description="Select a Confluence job description page (or use this Jira issue's description) and click Build Interview Kit to generate competencies, behavioral questions, a 1-4 scoring rubric, and Do-Not-Ask guardrails."
                      primaryAction={
                        <Button appearance="primary" isDisabled={busy} onClick={handleBuildKit}>
                          Build Interview Kit
                        </Button>
                      }
                    />
                  </Stack>
                ) : (
                  <Stack space="space.200">
                    <Box xcss={cardStyle}>
                      <Stack space="space.100">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Heading size="small">{kit.roleTitle}</Heading>
                          <Lozenge appearance="default">{kit.workplaceSetting}</Lozenge>
                        </Inline>
                        <Text size="small" color="color.text.subtle">
                          Source: {kit.source?.type === 'confluence-page' ? `Confluence Page "${kit.source.title}" (ID ${kit.source.ref})` : `Jira Issue ${kit.source?.ref}`}
                        </Text>
                        {kit.detectedTools?.length > 0 ? (
                          <Text size="small" color="color.text.subtle">
                            JD Tools &amp; Standards Detected: {kit.detectedTools.join(', ')}
                          </Text>
                        ) : null}
                        {kit.customCompetencyCount > 0 ? (
                          <Text size="small" color="color.text.subtle">
                            Custom JD Competencies Parsed: {kit.customCompetencyCount} (from Confluence Custom Competencies section)
                          </Text>
                        ) : null}
                        <Text size="small" color="color.text.subtlest">{kit.dataResidency}</Text>
                      </Stack>
                    </Box>

                    {/* Bidirectional Jira & Confluence Workflow Actions */}
                    <Box xcss={subtleBoxStyle}>
                      <Stack space="space.150">
                        <Heading size="xsmall">Role-Based Interview Tasks &amp; Confluence Publishing</Heading>
                        <Inline space="space.100" alignBlock="center" shouldWrap>
                          <Button
                            appearance="default"
                            isDisabled={busy || !permissions.canCreate}
                            onClick={handleCreateSubtasks}
                          >
                            {subtasks.length >= kit.competencies.length
                              ? `Role-Based Interview Tasks Created (${subtasks.length})`
                              : `Create Role-Based Interview Tasks (${kit.competencies.length})`}
                          </Button>
                          <Button
                            appearance="default"
                            isDisabled={busy || !permissions.canEdit || !selectedPublishSpace?.value}
                            onClick={handlePublishKitToConfluence}
                          >
                            {publishedPages?.kitPage && publishedPages.kitPage.spaceId === selectedPublishSpace?.value
                              ? 'Update Kit in Confluence'
                              : 'Publish Kit to Confluence'}
                          </Button>
                          {publishedPages?.kitPage ? (
                            <Button
                              appearance="subtle"
                              onClick={() => openConfluencePath(publishedPages.kitPage.webUrlPath)}
                            >
                              Open Confluence Kit (v{publishedPages.kitPage.versionNumber})
                            </Button>
                          ) : null}
                        </Inline>

                        <Box>
                          <Label labelFor="publish-space-select">
                            Target Confluence Space (required before publishing — choose a restricted Hiring space)
                          </Label>
                          <Select
                            inputId="publish-space-select"
                            options={spaceOptions}
                            value={selectedPublishSpace || spaceOptions[0]}
                            onChange={(opt) => setSelectedPublishSpace(opt)}
                          />
                          <Box paddingBlockStart="space.100">
                            <Label labelFor="publish-parent-page-id">
                              Optional Restricted Parent Page ID (inherit page-level viewing restrictions)
                            </Label>
                            <Textfield
                              id="publish-parent-page-id"
                              value={publishParentPageId}
                              onChange={(e) => setPublishParentPageId(e.target.value)}
                              placeholder="Optional Confluence Page ID inside target space"
                            />
                          </Box>
                          <HelperMessage>
                            Publish scope preview: copies role, rubric scores, anonymized panelist labels, redacted summaries, and decision rationale (omits raw accountIds and protected-characteristic quotes). Existing app-owned pages are updated in place; if an update fails, publishing aborts rather than creating an unrestricted root page.
                          </HelperMessage>
                        </Box>

                        {subtasks.length > 0 ? (
                          <DynamicTable
                            head={{
                              cells: [
                                { key: 'issue', content: 'Jira Task' },
                                { key: 'comp', content: 'Competency' },
                                { key: 'owner', content: 'Suggested Owner' }
                              ]
                            }}
                            rows={subtasks.map((st) => ({
                              key: `${st.competencyId}-${st.issueKey}`,
                              cells: [
                                {
                                  key: 'issue',
                                  content: (
                                    <Inline space="space.075" alignBlock="center" shouldWrap>
                                      <Button
                                        appearance="subtle"
                                        spacing="none"
                                        onClick={() => openJiraIssue(st.issueKey)}
                                      >
                                        {st.issueKey}
                                      </Button>
                                      <Lozenge appearance={st.mode === 'linked-task' ? 'moved' : 'default'}>
                                        {st.mode === 'linked-task' ? 'Linked Task' : 'Sub-task'}
                                      </Lozenge>
                                    </Inline>
                                  )
                                },
                                { key: 'comp', content: st.competencyName },
                                { key: 'owner', content: st.interviewerRole }
                              ]
                            }))}
                          />
                        ) : (
                          <HelperMessage>
                            1-click task creation creates 1 Jira sub-task per competency (or linked Task if sub-tasks are disabled in this project; Jira Assignee left for your team) with STAR questions and rubric pre-filled.
                          </HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    {/* Competencies + 2 Behavioral Questions + 1-4 Rubric */}
                    {kit.competencies.map((comp) => (
                      <Box key={comp.id} xcss={cardStyle}>
                        <Stack space="space.150">
                          <Inline spread="space-between" alignBlock="center" shouldWrap>
                            <Heading size="xsmall">
                              {comp.order}. {comp.name}
                            </Heading>
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              {comp.isCustom ? <Lozenge appearance="default">Custom JD</Lozenge> : null}
                              <Text size="small" color="color.text.subtle">
                                Suggested Owner: {comp.interviewerRole}
                              </Text>
                            </Inline>
                          </Inline>
                          <Text>{comp.summary}</Text>
                          {comp.roleSpecificProbe ? (
                            <Box xcss={subtleBoxStyle}>
                              <Text size="small" weight="medium">{comp.roleSpecificProbe}</Text>
                            </Box>
                          ) : null}

                          <Heading size="xxsmall">Behavioral Questions &amp; Follow-Ups</Heading>
                          {(comp.questions || []).map((q, qIdx) => (
                            <Box key={q.id} xcss={subtleBoxStyle}>
                              <Stack space="space.075">
                                <Text weight="bold">
                                  Q{qIdx + 1}: {q.prompt}
                                </Text>
                                <List type="unordered">
                                  {(q.followUps || []).map((fu, fuIdx) => (
                                    <ListItem key={fuIdx}>Follow-up: {fu}</ListItem>
                                  ))}
                                </List>
                                <Text size="small" color="color.text.subtle">Look for: {q.lookFor}</Text>
                              </Stack>
                            </Box>
                          ))}

                          <Heading size="xxsmall">1–4 Anchored Scoring Rubric</Heading>
                          <DynamicTable
                            head={{
                              cells: [
                                { key: 'score', content: 'Score' },
                                { key: 'anchor', content: 'Observable Behavioral Anchor' }
                              ]
                            }}
                            rows={[1, 2, 3, 4].map((lvl) => ({
                              key: `${comp.id}-lvl-${lvl}`,
                              cells: [
                                {
                                  key: 'score',
                                  content: (
                                    <Lozenge appearance={lvl >= 3 ? 'success' : lvl === 2 ? 'moved' : 'removed'}>
                                      {lvl} / 4
                                    </Lozenge>
                                  )
                                },
                                { key: 'anchor', content: comp.rubric?.[lvl] || '' }
                              ]
                            }))}
                          />
                        </Stack>
                      </Box>
                    ))}

                    {/* Do Not Ask Guardrail */}
                    <SectionMessage appearance="warning" title="Do Not Ask — Protected Characteristics Guardrail">
                      <Stack space="space.100">
                        <Text>
                          Keep every interview focused strictly on job-relevant competencies and published schedule requirements. Avoid these legally risky questions:
                        </Text>
                        <DynamicTable
                          isFixedSize
                          head={{
                            cells: [
                              { key: 'cat', content: 'Protected Area', width: 26 },
                              { key: 'avoid', content: 'Do NOT Ask' },
                              { key: 'safe', content: 'Ask This Instead' }
                            ]
                          }}
                          rows={(kit.doNotAsk || []).map((item, idx) => ({
                            key: `dna-${idx}`,
                            cells: [
                              { key: 'cat', content: <Text weight="bold">{item.category}</Text> },
                              { key: 'avoid', content: item.avoid },
                              { key: 'safe', content: item.askInstead }
                            ]
                          }))}
                        />
                      </Stack>
                    </SectionMessage>
                  </Stack>
                )}
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 2: FEEDBACK (EVIDENCE MATRIX, VAGUE/BIAS COACHING & STRUCTURED ENTRY) */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
                <Inline space="space.100" shouldWrap>
                  <Button appearance="default" isDisabled={busy} onClick={() => handleAnalyzeFeedback(false)}>
                    Analyze Feedback &amp; Draft Memo
                  </Button>
                  <Button appearance="subtle" iconBefore="refresh" isDisabled={busy} onClick={loadState}>
                    Reload
                  </Button>
                </Inline>

                {!memo ? (
                  <EmptyState
                    header="Feedback has not been analyzed yet"
                    description={`Found ${state?.commentCount || 0} Jira comment(s) on ${issue?.key || 'this issue'}. Click below to group observable evidence by competency, flag vague judgments, and detect missing scores.`}
                    primaryAction={
                      <Button appearance="primary" isDisabled={busy} onClick={() => handleAnalyzeFeedback(false)}>
                        Analyze Feedback Comments
                      </Button>
                    }
                  />
                ) : (
                  <Stack space="space.200">
                    <SectionMessage
                      appearance={overview.isBlocked ? 'warning' : 'success'}
                      title={
                        overview.isBlocked
                          ? 'Mandatory Readiness Blockers Detected Before Human Decision'
                          : 'Evidence Complete — Ready for Human Review'
                      }
                    >
                      <Stack space="space.050">
                        <Text>{memo.summaryBanner}</Text>
                        {overview.isBlocked ? (
                          <Text size="small" color="color.text.subtle">
                            Blockers: {overview.blockingReasons.join(' · ')}.
                          </Text>
                        ) : overview.vagueCount > 0 ? (
                          <Text size="small" color="color.text.subtle">
                            Advisory coaching: {pluralize(overview.vagueCount, 'vague judgment')} noted below (does not block human debrief readiness).
                          </Text>
                        ) : null}
                      </Stack>
                    </SectionMessage>

                    {/* Protected-Characteristic Bias Flags */}
                    {memo.biasRiskFlags.length > 0 ? (
                      <SectionMessage appearance="error" title="High Severity: Protected-Characteristic Bias Risk Detected">
                        <List type="unordered">
                          {memo.biasRiskFlags.map((b, idx) => (
                            <ListItem key={idx}>
                              [{b.category}] {b.interviewer}: &quot;{b.excerpt}&quot; — {b.guidance}
                            </ListItem>
                          ))}
                        </List>
                      </SectionMessage>
                    ) : null}

                    {/* Evidence Table */}
                    <Box xcss={cardStyle}>
                      <Stack space="space.100">
                        <Heading size="small">Competency Evidence Matrix</Heading>
                        <DynamicTable head={evidenceTableHead} rows={evidenceTableRows} />
                      </Stack>
                    </Box>

                    {/* Vague Judgment Flags */}
                    <Box xcss={cardStyle}>
                      <Stack space="space.100">
                        <Heading size="small">
                          Flagged Vague Judgments Without Observable Evidence ({memo.vagueJudgementFlags.length})
                        </Heading>
                        {memo.vagueJudgementFlags.length === 0 ? (
                          <Text color="color.text.subtle">
                            No unsupported subjective judgments detected across interviewer comments.
                          </Text>
                        ) : (
                          <DynamicTable
                            head={{
                              cells: [
                                { key: 'who', content: 'Interviewer & Flag' },
                                { key: 'excerpt', content: 'Comment Excerpt' },
                                { key: 'coach', content: 'How to Fix' }
                              ]
                            }}
                            rows={memo.vagueJudgementFlags.map((f, idx) => ({
                              key: `vf-${idx}`,
                              cells: [
                                {
                                  key: 'who',
                                  content: (
                                    <Stack space="space.050">
                                      <Text weight="bold">{f.interviewer}</Text>
                                      <Lozenge appearance="moved">{f.phrase}</Lozenge>
                                    </Stack>
                                  )
                                },
                                { key: 'excerpt', content: `"${f.excerpt}"` },
                                { key: 'coach', content: f.coachingPrompt }
                              ]
                            }))}
                          />
                        )}
                      </Stack>
                    </Box>

                    {/* Missing Scores & Calibration Gaps */}
                    {memo.missingScores.length > 0 || memo.calibrationGaps.length > 0 ? (
                      <SectionMessage appearance="warning" title="Missing Scores & Calibration Disagreements">
                        <List type="unordered">
                          {memo.missingScores.map((m) => (
                            <ListItem key={m.competencyId}>
                              Missing Score — {m.competencyName} (Owner: {m.suggestedOwner}): {m.reason}
                            </ListItem>
                          ))}
                          {memo.calibrationGaps.map((g) => (
                            <ListItem key={g.competencyId}>
                              Calibration Gap — {g.competencyName}: {g.note}
                            </ListItem>
                          ))}
                        </List>
                      </SectionMessage>
                    ) : null}
                  </Stack>
                )}

                {/* Structured Feedback Entry Form */}
                {kit ? (
                  <Box xcss={subtleBoxStyle}>
                    <Stack space="space.150">
                      <Heading size="xsmall">Add Structured Interviewer Feedback (Posts as Jira Comment)</Heading>
                      <Inline space="space.150" shouldWrap>
                        <Box>
                          <Label labelFor="fb-interviewer">Interviewer Name / Role</Label>
                          <Textfield
                            id="fb-interviewer"
                            value={fbInterviewer}
                            onChange={(e) => setFbInterviewer(e.target.value)}
                            placeholder="e.g. Dr. Hannah Sato (Clinical Lead)"
                          />
                        </Box>
                        <Box>
                          <Label labelFor="fb-comp">Competency</Label>
                          <Select
                            inputId="fb-comp"
                            options={competencyOptions}
                            value={fbCompOption || competencyOptions[0]}
                            onChange={(opt) => setFbCompOption(opt)}
                          />
                        </Box>
                        <Box>
                          <Label labelFor="fb-score">1–4 Rubric Score</Label>
                          <Select
                            inputId="fb-score"
                            options={SCORE_OPTIONS}
                            value={fbScoreOption}
                            onChange={(opt) => setFbScoreOption(opt)}
                          />
                        </Box>
                      </Inline>
                      <Label labelFor="fb-evidence">Observable Behavioral Evidence (Situation, Action, Outcome)</Label>
                      <TextArea
                        id="fb-evidence"
                        value={fbEvidence}
                        onChange={(e) => setFbEvidence(e.target.value)}
                        placeholder="Describe a specific example the candidate gave, what action they took, and the measurable outcome..."
                      />
                      <Inline>
                        <Button appearance="default" isDisabled={busy} onClick={handleSubmitFeedback}>
                          Submit Structured Feedback &amp; Re-Analyze
                        </Button>
                      </Inline>
                    </Stack>
                  </Box>
                ) : null}
              </Stack>
            </Box>
          </TabPanel>

          {/* TAB 3: DECISION MEMO & HUMAN APPROVAL */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
                <Inline space="space.100" shouldWrap>
                  <Button appearance="default" isDisabled={busy} onClick={() => handleAnalyzeFeedback(false)}>
                    Analyze Feedback &amp; Draft Memo
                  </Button>
                  <Button appearance="subtle" isDisabled={busy} onClick={handleOpenRovo}>
                    {rovoAvailable ? 'Open Rovo Agent: Interview Kit Builder' : 'Launch Rovo Agent'}
                  </Button>
                  <Button appearance="subtle" iconBefore="refresh" isDisabled={busy} onClick={loadState}>
                    Reload
                  </Button>
                </Inline>

                <SectionMessage appearance="information" title="Human-in-the-Loop Policy: Auto-Decision Disabled">
                  <Text>
                    Interview Loop Kit never makes hiring decisions automatically. It drafts an evidence summary and highlights gaps so a human hiring manager can make and record an accountable decision.
                  </Text>
                </SectionMessage>

                {state?.decisionReadStatus === 'UNAVAILABLE' ? (
                  <SectionMessage appearance="error" title="Decision Status Temporarily Unavailable">
                    <Text>
                      {state.decisionReadError || 'Could not verify stored human decision from Forge KVS. Do not assume no decision exists; reload before recording a new decision.'}
                    </Text>
                  </SectionMessage>
                ) : null}

                {/* Latest Human Decision + Preserved Unverified Legacy Reference — ALWAYS visible even before drafting a new memo */}
                {approval ? (
                  <SectionMessage
                    appearance={
                      !approvalIsCurrent
                        ? 'warning'
                        : approval.decision === 'PROCEED_TO_OFFER'
                          ? 'success'
                          : approval.decision === 'DO_NOT_PROCEED'
                            ? 'error'
                            : 'information'
                    }
                    title={
                      approvalIsCurrent
                        ? `Latest Human Decision (Current Evidence): ${formatHumanDecision(approval.decision).label}`
                        : `Re-Review Required — Latest Prior Decision (${formatHumanDecision(approval.decision).label}) Was Recorded On Older Evidence`
                    }
                  >
                    <Stack space="space.050">
                      <Text>
                        {approval.trustLevel === 'LEGACY_PRE_V3_KVS'
                          ? `Legacy Self-Entered Name (Unverified Pre-v3): ${approval.reviewerName}`
                          : `Verified Approver: ${approval.reviewerName}`}
                      </Text>
                      <Text>Timestamp (UTC): {approval.approvedAt}</Text>
                      {approval.approvedMemoFingerprint ? (
                        <Text size="small">Evidence Fingerprint: {String(approval.approvedMemoFingerprint).slice(0, 16)}</Text>
                      ) : null}
                      <Text>Rationale: {approval.rationale}</Text>
                      {approval.flagsExplicitlyAcknowledged ? (
                        <Text size="small">
                          Governance Gate: User explicitly acknowledged unresolved flags before proceeding.
                        </Text>
                      ) : null}
                    </Stack>
                  </SectionMessage>
                ) : null}

                {state?.legacyPropertyReadError ? (
                  <SectionMessage appearance="warning" title="Legacy Jira Property Temporarily Unreadable">
                    <Text>
                      Could not check pre-v3 Jira issue property ({state.legacyPropertyReadError}). Existing Jira properties were not modified.
                    </Text>
                  </SectionMessage>
                ) : null}

                {legacyUnverifiedApproval ? (
                  <SectionMessage
                    appearance="warning"
                    title={`Legacy Pre-v3 Jira Property Reference (Unverified): ${String(legacyUnverifiedApproval.decision || '').replace(/_/g, ' ')}`}
                  >
                    <Text>
                      {legacyUnverifiedApproval.source === 'legacy-v2-jira-property-readonly'
                        ? `Read directly (read-only) from original pre-v3 Jira issue property (${legacyUnverifiedApproval.approvedAt || 'unknown time'}). Never modified by v3.5 and not treated as a verified KVS decision.`
                        : `Preserved separately from a pre-v3 Jira issue property (${legacyUnverifiedApproval.approvedAt || 'unknown time'}) for historical reference and not treated as a verified KVS decision.`}
                    </Text>
                  </SectionMessage>
                ) : null}

                {!memo ? (
                  <EmptyState
                    header="No draft decision memo yet"
                    description="Run Analyze Feedback & Draft Memo first to synthesize interviewer comments into an evidence-based draft."
                    primaryAction={
                      <Button appearance="primary" isDisabled={busy} onClick={() => handleAnalyzeFeedback(false)}>
                        Draft Decision Memo
                      </Button>
                    }
                  />
                ) : (
                  <Stack space="space.200">
                    <Box xcss={cardStyle}>
                      <Stack space="space.150">
                        <Inline spread="space-between" alignBlock="center" shouldWrap>
                          <Heading size="small">Draft Decision Memo — {memo.candidateName}</Heading>
                          <Lozenge appearance={badge.appearance}>{badge.label}</Lozenge>
                        </Inline>
                        <Text size="small" color="color.text.subtle">
                          Role: {memo.roleTitle} · Comments Analyzed: {memo.feedbackCommentCount} · Interviewers: {memo.interviewerCount}
                        </Text>

                        <Heading size="xxsmall">Evidence-Backed Strengths</Heading>
                        {memo.strengths.length > 0 ? (
                          <List type="unordered">
                            {memo.strengths.map((s, idx) => (
                              <ListItem key={idx}>{s}</ListItem>
                            ))}
                          </List>
                        ) : (
                          <Text size="small" color="color.text.subtle">
                            No competency currently meets bar (&gt;=3/4) with verified observable evidence.
                          </Text>
                        )}

                        <Heading size="xxsmall">Concerns, Gaps &amp; Unresolved Flags</Heading>
                        {memo.concernsAndGaps.length > 0 ? (
                          <List type="unordered">
                            {memo.concernsAndGaps.map((c, idx) => (
                              <ListItem key={idx}>{c}</ListItem>
                            ))}
                          </List>
                        ) : (
                          <Text size="small" color="color.text.subtle">No major competency gaps flagged.</Text>
                        )}

                        {memo.recommendedFollowUpQuestions.length > 0 ? (
                          <Stack space="space.075">
                            <Heading size="xxsmall">Suggested Follow-Up Questions for Debrief / Next Round</Heading>
                            <List type="unordered">
                              {memo.recommendedFollowUpQuestions.map((q, idx) => (
                                <ListItem key={idx}>
                                  {q.competencyName} ({q.reason}): {q.question}
                                </ListItem>
                              ))}
                            </List>
                          </Stack>
                        ) : null}

                        <Box>
                          <Label labelFor="decision-publish-space-select">
                            Target Confluence Space (required before publishing Decision Brief)
                          </Label>
                          <Select
                            inputId="decision-publish-space-select"
                            options={spaceOptions}
                            value={selectedPublishSpace || spaceOptions[0]}
                            onChange={(opt) => setSelectedPublishSpace(opt)}
                          />
                        </Box>

                        <Inline space="space.100" shouldWrap>
                          <Button
                            appearance="default"
                            isDisabled={busy || isDraftCommentGated}
                            onClick={() => setShowDraftCommentPreview(true)}
                          >
                            Post Jira Draft Comment
                          </Button>
                          <Button
                            appearance="default"
                            isDisabled={busy || !permissions.canEdit || !selectedPublishSpace?.value || state?.decisionReadStatus === 'UNAVAILABLE'}
                            onClick={handlePublishDecisionToConfluence}
                          >
                            {publishedPages?.decisionPage && publishedPages.decisionPage.spaceId === selectedPublishSpace?.value
                              ? 'Update Decision Brief in Confluence'
                              : approval && approvalIsCurrent
                                ? 'Publish Approved Brief to Confluence'
                                : approval && !approvalIsCurrent
                                  ? 'Publish Re-Review Brief to Confluence'
                                  : 'Publish Draft Brief to Confluence'}
                          </Button>
                          {publishedPages?.decisionPage ? (
                            <Button
                              appearance="subtle"
                              onClick={() => openConfluencePath(publishedPages.decisionPage.webUrlPath)}
                            >
                              Open Confluence Brief (v{publishedPages.decisionPage.versionNumber})
                            </Button>
                          ) : null}
                        </Inline>
                        <HelperMessage>
                          Jira Draft Comment (gated until mandatory blockers clear) previews and posts a minimized static summary visible to all issue viewers. Confluence Decision Brief publishes a Draft, Re-Review, or Approved snapshot into the selected restricted Confluence space (omitting raw accountIds, interviewer names, and protected-characteristic quotes).
                        </HelperMessage>
                        {publishedPages?.decisionPage ? (
                          <Text size="small" color="color.text.subtle">
                            Archived in Confluence: Page ID {publishedPages.decisionPage.pageId} (v{publishedPages.decisionPage.versionNumber})
                          </Text>
                        ) : null}
                      </Stack>
                    </Box>

                    {memoIsStale ? (
                      <SectionMessage appearance="warning" title="Evidence Changed Since Draft Memo — Re-Analysis Required">
                        <Text>
                          Jira comments, JD criteria, or the interview kit changed after this memo was drafted. Click &quot;Analyze Feedback &amp; Draft Memo&quot; above before recording a human decision.
                        </Text>
                      </SectionMessage>
                    ) : null}

                    {state?.excludedRestrictedCommentCount > 0 ? (
                      <SectionMessage appearance="information" title="Restricted Jira Comments Excluded From Shared Memo">
                        <Text>
                          {state.excludedRestrictedCommentCount} Jira comment(s) with role/group visibility restrictions were excluded from shared analysis and exports to preserve Jira access boundaries.
                        </Text>
                      </SectionMessage>
                    ) : null}

                    <Box xcss={cardStyle}>
                      <Stack space="space.150">
                        <Heading size="xsmall">Record Latest Human Hiring Manager Decision</Heading>
                        {!permissions.canApproveHiring ? (
                          <SectionMessage appearance="warning" title="Approver Permission Required">
                            <Text>
                              Recording a human hiring decision requires Jira issue Edit and Transition (or Project Administrator) permissions. Viewers and comment-only interviewers cannot approve hiring decisions.
                            </Text>
                          </SectionMessage>
                        ) : null}

                        <Inline space="space.150" shouldWrap>
                          <Box>
                            <Label labelFor="human-decision">Human Decision</Label>
                            <Select
                              inputId="human-decision"
                              options={DECISION_OPTIONS}
                              value={decisionOption}
                              placeholder="Select a human decision..."
                              onChange={(opt) => {
                                setDecisionOption(opt);
                                setAcknowledgeFlags(false);
                                setPendingIdempotencyKey(makeClientIdempotencyKey());
                              }}
                            />
                          </Box>
                          <Box>
                            <Label labelFor="verified-approver-display">Verified Approving User (Read-Only)</Label>
                            <Box xcss={subtleBoxStyle}>
                              <Text size="small" weight="bold">
                                {state?.currentUser?.displayName || 'Authenticated Atlassian User'}
                              </Text>
                              <Text size="small" color="color.text.subtle">
                                Bound server-side to authenticated Jira user (requires Edit + Transition or Project Admin permission).
                              </Text>
                            </Box>
                          </Box>
                        </Inline>

                        {requiresGovernanceAck ? (
                          <SectionMessage
                            appearance="warning"
                            title="Governance Gate Required Before Proceeding to Offer"
                          >
                            <Stack space="space.100">
                              <Text>
                                Unresolved flags exist on this candidate: {unresolvedBiasCount} bias risk flag(s), {unresolvedMissingCount} missing score(s), {unresolvedCalibrationCount} calibration split(s). Consider Follow-Up Interview or Hold, or explicitly confirm review below:
                              </Text>
                              <Checkbox
                                id="governance-ack-checkbox"
                                label="I have reviewed the unresolved evidence, calibration, and bias flags and take human accountability for this decision."
                                isChecked={acknowledgeFlags}
                                onChange={(e) => setAcknowledgeFlags(Boolean(e?.target?.checked))}
                              />
                            </Stack>
                          </SectionMessage>
                        ) : null}

                        <Label labelFor="decision-rationale">Evidence-Based Human Rationale</Label>
                        <TextArea
                          id="decision-rationale"
                          value={rationale}
                          onChange={(e) => setRationale(e.target.value)}
                          placeholder="Summarize why you are proceeding, requesting follow-up on unscored competencies, or declining based on observed evidence (avoid entering emails or unnecessary personal data)..."
                        />

                        <Checkbox
                          id="post-audit-comment-checkbox"
                          label="Opt-in: Also post a human-decision summary comment on this Jira issue (visible to all issue viewers)"
                          isChecked={postAuditComment}
                          onChange={(e) => setPostAuditComment(Boolean(e?.target?.checked))}
                        />

                        {approval && approvalIsCurrent ? (
                          <SectionMessage appearance="information" title="Decision Already Recorded For This Evidence Version">
                            <Text>
                              A human decision ({approval.decision.replace(/_/g, ' ')}) is already recorded for this exact evidence fingerprint. Update the JD criteria or add new interview feedback comments in Jira and click &quot;Analyze Feedback &amp; Draft Memo&quot; if a new decision is needed.
                            </Text>
                          </SectionMessage>
                        ) : null}

                        <Inline>
                          <Button
                            appearance="primary"
                            isDisabled={
                              busy ||
                              !permissions.canApproveHiring ||
                              state?.decisionReadStatus === 'UNAVAILABLE' ||
                              kitOutdated ||
                              memoIsStale ||
                              memo?.commentsTruncated ||
                              Boolean(approval && approvalIsCurrent) ||
                              !decisionOption?.value ||
                              rationale.trim().length < 10 ||
                              (requiresGovernanceAck && !acknowledgeFlags)
                            }
                            onClick={handleRecordApproval}
                          >
                            Approve &amp; Record Human Decision
                          </Button>
                        </Inline>
                      </Stack>
                    </Box>
                  </Stack>
                )}

                {permissions.canAdminister ? (
                  <Box xcss={subtleBoxStyle}>
                    <Stack space="space.100">
                      <Heading size="xsmall">Project Admin: Privacy Cleanup &amp; Account Anonymization</Heading>
                      <HelperMessage>
                        Replaces a closed/erased Atlassian accountId with &quot;ERASED_USER&quot; (and removes legacy cached display names) in this issue&apos;s KVS decision records while preserving the decision, and optionally purges pre-v3 cached memo records. Available even before drafting a new memo.
                      </HelperMessage>
                      <Label labelFor="privacy-acct-id">Atlassian accountId to Anonymize (Optional)</Label>
                      <Textfield
                        id="privacy-acct-id"
                        value={privacyTargetAccountId}
                        onChange={(e) => setPrivacyTargetAccountId(e.target.value)}
                        placeholder="e.g. 712020:..."
                      />
                      <Checkbox
                        id="privacy-purge-legacy-memo"
                        label="Also purge any pre-v3 cached memo:<issueKey> KVS record on this issue"
                        isChecked={purgeLegacyMemoFlag}
                        onChange={(e) => setPurgeLegacyMemoFlag(Boolean(e?.target?.checked))}
                      />
                      <Inline>
                        <Button appearance="subtle" isDisabled={busy} onClick={handleRunIssuePrivacyCleanup}>
                          Run Issue Privacy Cleanup
                        </Button>
                      </Inline>
                    </Stack>
                  </Box>
                ) : null}
              </Stack>
            </Box>
          </TabPanel>
        </Tabs>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
