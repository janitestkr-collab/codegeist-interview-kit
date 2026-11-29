import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge,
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

const cardStyle = xcss({
  padding: 'space.200',
  backgroundColor: 'elevation.surface.raised',
  borderRadius: 'border.radius.200',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const subtleBoxStyle = xcss({
  padding: 'space.150',
  backgroundColor: 'elevation.surface.sunken',
  borderRadius: 'border.radius.100'
});

const DECISION_OPTIONS = [
  { label: 'Proceed to Offer (Human Approved)', value: 'PROCEED_TO_OFFER' },
  { label: 'Request Follow-Up Interview', value: 'FOLLOW_UP_INTERVIEW' },
  { label: 'Hold — Gather Missing Evidence', value: 'HOLD_MORE_EVIDENCE' },
  { label: 'Do Not Proceed', value: 'DO_NOT_PROCEED' }
];

const SCORE_OPTIONS = [
  { label: '1 — Below Bar (Concern / No Evidence)', value: '1' },
  { label: '2 — Developing (Partial / Needs Coaching)', value: '2' },
  { label: '3 — Meets Bar (Solid, Independent)', value: '3' },
  { label: '4 — Exceeds Bar (Role Model / Multiplier)', value: '4' }
];

function statusLozengeAppearance(status) {
  switch (status) {
    case 'Strong Evidence':
      return 'success';
    case 'Calibration Gap':
    case 'Score Without Evidence':
      return 'moved';
    case 'Missing Score':
    case 'Below Bar Evidence':
      return 'removed';
    default:
      return 'default';
  }
}

function memoStatusBadge(memo, approval, approvalIsCurrent = false, memoIsStale = false) {
  if (approval && approvalIsCurrent && !memoIsStale) {
    return { label: `Human Decision: ${approval.decision.replace(/_/g, ' ')}`, appearance: 'success' };
  }
  if (approval && (!approvalIsCurrent || memoIsStale)) {
    return { label: 'Re-Review Required (Evidence Changed)', appearance: 'moved' };
  }
  if (!memo) {
    return { label: 'Memo Not Drafted', appearance: 'default' };
  }
  if (memoIsStale) {
    return { label: 'Memo Out of Date — Re-Analyze', appearance: 'moved' };
  }
  if (memo.evidenceReadiness === 'INCOMPLETE_COMMENT_HISTORY') {
    return { label: 'Comment History Truncated', appearance: 'removed' };
  }
  if (memo.evidenceReadiness === 'READY_FOR_HUMAN_DECISION') {
    return { label: 'Draft — Ready for Human Review', appearance: 'inprogress' };
  }
  return { label: 'Draft — Needs More Evidence', appearance: 'moved' };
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
  const [errorMsg, setErrorMsg] = useState(null);
  const [rovoAvailable, setRovoAvailable] = useState(false);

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

  // Human approval & governance inputs (approver identity is verified server-side, never user-editable)
  const [decisionOption, setDecisionOption] = useState(DECISION_OPTIONS[0]);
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
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to load Interview Loop Kit state.');
      } else {
        setState(res);
        if (res.currentUser?.displayName) {
          setFbInterviewer((prev) => prev || res.currentUser.displayName);
        }
      }
    } catch (err) {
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

  // Reset governance acknowledgement and idempotency key whenever the underlying memo evidence changes
  const currentMemoFingerprint = state?.memo?.evidenceFingerprint || '';
  useEffect(() => {
    setAcknowledgeFlags(false);
    setPendingIdempotencyKey(makeClientIdempotencyKey());
  }, [currentMemoFingerprint]);

  const handleBuildKit = async () => {
    setBusy(true);
    setNotice(null);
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
    setErrorMsg(null);
    try {
      const res = await invoke('analyzeFeedback', { postDraftComment });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to analyze feedback.');
      } else {
        const extra = res.postedCommentId ? ` Draft comment posted (#${res.postedCommentId}).` : '';
        setNotice(`Draft decision memo updated for human review.${extra}`);
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Failed to analyze interviewer feedback.');
    } finally {
      setBusy(false);
    }
  };

  const handlePostDraftComment = async () => {
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('postDraftMemoComment');
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not post draft memo comment.');
      } else {
        setNotice(`Posted clearly marked DRAFT decision memo as Jira comment #${res.commentId}.`);
        await loadState();
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error posting draft memo comment.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitFeedback = async () => {
    if (!fbCompOption?.label || !fbScoreOption?.value || !fbEvidence.trim()) {
      setErrorMsg('Please select a competency, choose a 1-4 score, and write observable behavioural evidence.');
      return;
    }
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('submitStructuredFeedback', {
        interviewerName: fbInterviewer.trim() || 'Panel Interviewer',
        competencyName: fbCompOption.label,
        score: Number(fbScoreOption.value),
        evidence: fbEvidence.trim()
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to record structured feedback.');
      } else {
        setFbEvidence('');
        setNotice('Structured feedback posted to Jira comments and evidence table refreshed.');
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
        idempotencyKey: pendingIdempotencyKey
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Failed to record human approval.');
      } else {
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
    setErrorMsg(null);
    try {
      const res = await invoke('createInterviewerSubtasks');
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not create interviewer sub-tasks.');
      } else {
        setNotice(
          res.createdCount > 0
            ? `Assigned ${res.createdCount} interviewer task(s) (${res.skippedCount} already existed).`
            : `All ${res.skippedCount} interviewer task(s) are already assigned — no duplicates created.`
        );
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
      setErrorMsg('Please explicitly select a restricted target Confluence space (in Tab 1 or below) before publishing.');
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
        setNotice(
          `Privacy cleanup completed on ${res.issueKey}: anonymized ${res.anonymizedRecordCount} decision record(s); legacy memo purged: ${res.legacyMemoPurged ? 'yes' : 'no'}.`
        );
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
          <Text>Loading Interview Loop Kit...</Text>
        </Inline>
      </Box>
    );
  }

  const issue = state?.issue;
  const permissions = state?.permissions || {};
  const kit = state?.kit;
  const memo = state?.memo;
  const memoIsStale = Boolean(state?.memoIsStale);
  const approval = state?.approval;
  const approvalIsCurrent = Boolean(state?.approvalIsCurrent);
  const legacyUnverifiedApproval = state?.legacyUnverifiedApproval || null;
  const approvalHistory = state?.approvalHistory || [];
  const subtasks = state?.subtasks || [];
  const publishedPages = state?.publishedPages || {};
  const badge = memoStatusBadge(memo, approval, approvalIsCurrent, memoIsStale);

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

  const competencyOptions = (kit?.competencies || []).map((c) => ({
    label: c.name,
    value: c.id
  }));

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
                <Text size="small">{row.vagueNotesCount} vague note(s)</Text>
              ) : null}
            </Inline>
            <Text size="small">Owner: {row.interviewerRole}</Text>
          </Stack>
        )
      },
      {
        key: 'scores',
        content:
          row.scores.length > 0 ? (
            <Stack space="space.050">
              <Text weight="bold">Avg: {row.averageScore} / 4</Text>
              {row.scores.map((s, idx) => (
                <Text key={idx} size="small">
                  {s.interviewer}: {s.score}/4
                </Text>
              ))}
            </Stack>
          ) : (
            <Lozenge appearance="removed">Missing</Lozenge>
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
            <Text size="small">No concrete behavioural evidence recorded yet.</Text>
          )
      }
    ]
  }));

  return (
    <Box padding="space.150">
      <Stack space="space.200">
        {/* Header Bar */}
        <Box xcss={cardStyle}>
          <Stack space="space.150">
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Stack space="space.050">
                <Heading size="medium">Interview Loop Kit</Heading>
                <Text size="small">
                  Structured hiring for clinics, childcare centres &amp; business teams — zero direct third-party API calls; stored in Forge KVS and Jira/Confluence.
                </Text>
              </Stack>
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Lozenge appearance={kit ? 'success' : 'default'}>
                  {kit ? `Kit Ready (${kit.competencies.length} Competencies)` : 'No Kit Yet'}
                </Lozenge>
                <Lozenge appearance={badge.appearance}>{badge.label}</Lozenge>
              </Inline>
            </Inline>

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
              <Button appearance="subtle" isDisabled={busy} onClick={loadState}>
                Reload
              </Button>
            </Inline>
          </Stack>
        </Box>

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

        <Tabs id="interview-loop-tabs" selected={selectedTab} onChange={setSelectedTab}>
          <TabList>
            <Tab>1. Interview Kit</Tab>
            <Tab>
              2. Evidence Table{' '}
              {memo ? (
                <Badge appearance={memo.vagueJudgementFlags.length > 0 ? 'important' : 'default'}>
                  {memo.vagueJudgementFlags.length}
                </Badge>
              ) : null}
            </Tab>
            <Tab>3. Decision Memo &amp; Approval</Tab>
          </TabList>

          {/* TAB 1: INTERVIEW KIT */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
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
                      If left blank, automatically uses any "Confluence JD Page ID" in the Jira description or falls back to the Jira issue description.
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
                      description="Select a Confluence job description page (or use this Jira issue's description) and click Build Interview Kit to generate competencies, behavioural questions, a 1-4 scoring rubric, and Do-Not-Ask guardrails."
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
                          <Lozenge appearance="new">{kit.workplaceSetting}</Lozenge>
                        </Inline>
                        <Text size="small">
                          Source: {kit.source?.type === 'confluence-page' ? `Confluence Page "${kit.source.title}" (ID ${kit.source.ref})` : `Jira Issue ${kit.source?.ref}`}
                        </Text>
                        {kit.detectedTools?.length > 0 ? (
                          <Text size="small">
                            JD Tools &amp; Standards Detected: {kit.detectedTools.join(', ')}
                          </Text>
                        ) : null}
                        {kit.customCompetencyCount > 0 ? (
                          <Text size="small">
                            Custom JD Competencies Parsed: {kit.customCompetencyCount} (from Confluence Custom Competencies section)
                          </Text>
                        ) : null}
                        <Text size="small">{kit.dataResidency}</Text>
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
                              appearance="link"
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
                                        appearance="link"
                                        spacing="none"
                                        onClick={() => openJiraIssue(st.issueKey)}
                                      >
                                        {st.issueKey}
                                      </Button>
                                      <Lozenge appearance={st.mode === 'linked-task' ? 'moved' : 'inprogress'}>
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
                            1-click assignment creates 1 Jira sub-task per competency (or linked Task if sub-tasks are disabled in this project) with STAR questions and rubric pre-filled.
                          </HelperMessage>
                        )}
                      </Stack>
                    </Box>

                    {/* Competencies + 2 Behavioural Questions + 1-4 Rubric */}
                    {kit.competencies.map((comp) => (
                      <Box key={comp.id} xcss={cardStyle}>
                        <Stack space="space.150">
                          <Inline spread="space-between" alignBlock="center" shouldWrap>
                            <Heading size="xsmall">
                              {comp.order}. {comp.name}
                            </Heading>
                            <Inline space="space.075" alignBlock="center" shouldWrap>
                              {comp.isCustom ? <Lozenge appearance="new">Custom JD</Lozenge> : null}
                              <Lozenge appearance="inprogress">Suggested Owner: {comp.interviewerRole}</Lozenge>
                            </Inline>
                          </Inline>
                          <Text>{comp.summary}</Text>
                          {comp.roleSpecificProbe ? (
                            <Box xcss={subtleBoxStyle}>
                              <Text size="small" weight="medium">{comp.roleSpecificProbe}</Text>
                            </Box>
                          ) : null}

                          <Heading size="xxsmall">Behavioural Questions &amp; Follow-Ups</Heading>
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
                                <Text size="small">Look for: {q.lookFor}</Text>
                              </Stack>
                            </Box>
                          ))}

                          <Heading size="xxsmall">1–4 Anchored Scoring Rubric</Heading>
                          <DynamicTable
                            head={{
                              cells: [
                                { key: 'score', content: 'Score' },
                                { key: 'anchor', content: 'Observable Behavioural Anchor' }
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
                          head={{
                            cells: [
                              { key: 'cat', content: 'Protected Area' },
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

          {/* TAB 2: EVIDENCE TABLE & FLAGS */}
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <Stack space="space.200">
                {!memo ? (
                  <EmptyState
                    header="Feedback has not been analyzed yet"
                    description={`Found ${state?.commentCount || 0} Jira comment(s) on ${issue?.key || 'this issue'}. Click below to group observable evidence by competency, flag vague judgements, and detect missing scores.`}
                    primaryAction={
                      <Button appearance="primary" isDisabled={busy} onClick={() => handleAnalyzeFeedback(false)}>
                        Analyze Feedback Comments
                      </Button>
                    }
                  />
                ) : (
                  <Stack space="space.200">
                    <SectionMessage
                      appearance={memo.evidenceReadiness === 'READY_FOR_HUMAN_DECISION' ? 'success' : 'warning'}
                      title={
                        memo.evidenceReadiness === 'READY_FOR_HUMAN_DECISION'
                          ? 'Evidence Complete — Ready for Human Review'
                          : 'Evidence Gaps Detected Before Human Decision'
                      }
                    >
                      <Text>{memo.summaryBanner}</Text>
                    </SectionMessage>

                    {/* Protected-Characteristic Bias Flags */}
                    {memo.biasRiskFlags.length > 0 ? (
                      <SectionMessage appearance="error" title="High Severity: Protected-Characteristic Bias Risk Detected">
                        <List type="unordered">
                          {memo.biasRiskFlags.map((b, idx) => (
                            <ListItem key={idx}>
                              [{b.category}] {b.interviewer}: "{b.excerpt}" — {b.guidance}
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

                    {/* Vague Judgement Flags */}
                    <Box xcss={cardStyle}>
                      <Stack space="space.100">
                        <Heading size="small">
                          Flagged Vague Judgements Without Observable Evidence ({memo.vagueJudgementFlags.length})
                        </Heading>
                        {memo.vagueJudgementFlags.length === 0 ? (
                          <Text>No unsupported subjective judgements detected across interviewer comments.</Text>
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
                      <Label labelFor="fb-evidence">Observable Behavioural Evidence (Situation, Action, Outcome)</Label>
                      <TextArea
                        id="fb-evidence"
                        value={fbEvidence}
                        onChange={(e) => setFbEvidence(e.target.value)}
                        placeholder="Describe a specific example the candidate gave, what action they took, and the measurable outcome..."
                      />
                      <Button appearance="default" isDisabled={busy} onClick={handleSubmitFeedback}>
                        Submit Structured Feedback &amp; Re-Analyze
                      </Button>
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
                <SectionMessage appearance="information" title="Human-in-the-Loop Policy: Auto-Decision Disabled">
                  <Text>
                    Interview Loop Kit never makes hiring decisions automatically. It drafts an evidence summary and highlights gaps so a human hiring manager can make and record an accountable decision.
                  </Text>
                </SectionMessage>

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
                        <Text size="small">
                          Role: {memo.roleTitle} | Comments Analyzed: {memo.feedbackCommentCount} | Interviewers: {memo.interviewerCount}
                        </Text>

                        <Heading size="xxsmall">Evidence-Backed Strengths</Heading>
                        {memo.strengths.length > 0 ? (
                          <List type="unordered">
                            {memo.strengths.map((s, idx) => (
                              <ListItem key={idx}>{s}</ListItem>
                            ))}
                          </List>
                        ) : (
                          <Text size="small">No competency currently meets bar (&gt;=3/4) with verified observable evidence.</Text>
                        )}

                        <Heading size="xxsmall">Concerns, Gaps &amp; Unresolved Flags</Heading>
                        {memo.concernsAndGaps.length > 0 ? (
                          <List type="unordered">
                            {memo.concernsAndGaps.map((c, idx) => (
                              <ListItem key={idx}>{c}</ListItem>
                            ))}
                          </List>
                        ) : (
                          <Text size="small">No major competency gaps flagged.</Text>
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

                        <Inline space="space.100" shouldWrap>
                          <Button
                            appearance="default"
                            isDisabled={busy || !permissions.canComment}
                            onClick={handlePostDraftComment}
                          >
                            Post Draft Memo as Jira Comment
                          </Button>
                          <Button
                            appearance="default"
                            isDisabled={busy || !permissions.canEdit || !selectedPublishSpace?.value}
                            onClick={handlePublishDecisionToConfluence}
                          >
                            {publishedPages?.decisionPage && publishedPages.decisionPage.spaceId === selectedPublishSpace?.value
                              ? 'Update Decision Brief in Confluence'
                              : approval && approvalIsCurrent
                                ? 'Publish Approved Brief to Confluence'
                                : 'Publish Draft Brief to Confluence'}
                          </Button>
                          {publishedPages?.decisionPage ? (
                            <Button
                              appearance="link"
                              onClick={() => openConfluencePath(publishedPages.decisionPage.webUrlPath)}
                            >
                              Open Confluence Brief (v{publishedPages.decisionPage.versionNumber})
                            </Button>
                          ) : null}
                        </Inline>
                        <HelperMessage>
                          Posting a Draft Memo creates a static Jira comment visible to all issue viewers; later comment restrictions or deletions will not retroactively edit already-posted comments.
                        </HelperMessage>
                        {!selectedPublishSpace?.value ? (
                          <HelperMessage>
                            Select a restricted Confluence space in Tab 1 before publishing a Decision Brief to Confluence.
                          </HelperMessage>
                        ) : null}
                        {publishedPages?.decisionPage ? (
                          <Text size="small">
                            Archived in Confluence: Page ID {publishedPages.decisionPage.pageId} (v{publishedPages.decisionPage.versionNumber})
                          </Text>
                        ) : null}
                      </Stack>
                    </Box>

                    {memoIsStale ? (
                      <SectionMessage appearance="warning" title="Evidence Changed Since Draft Memo — Re-Analysis Required">
                        <Text>
                          Jira comments or the interview kit changed after this memo was drafted. Click &quot;Analyze Feedback &amp; Draft Memo&quot; above before recording a human decision.
                        </Text>
                      </SectionMessage>
                    ) : null}

                    {state?.excludedRestrictedCommentCount > 0 ? (
                      <SectionMessage appearance="information" title="Restricted Jira Comments Excluded From Shared Memo">
                        <Text>
                          {state.excludedRestrictedCommentCount} Jira comment(s) with role/group visibility restrictions were excluded from shared KVS analysis and exports to preserve Jira access boundaries.
                        </Text>
                      </SectionMessage>
                    ) : null}

                    {/* Latest Human Decision + Preserved Unverified Legacy Reference + Immutable Approval Audit Trail */}
                    {approval ? (
                      <SectionMessage
                        appearance={approvalIsCurrent && !memoIsStale ? 'success' : 'warning'}
                        title={
                          approvalIsCurrent && !memoIsStale
                            ? `Latest Human Decision (Current Evidence): ${approval.decision.replace(/_/g, ' ')}`
                            : `Re-Review Required — Prior Decision (${approval.decision.replace(/_/g, ' ')}) Was Recorded On Older Evidence`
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
                            ? `Read directly (read-only) from original pre-v3 Jira issue property (${legacyUnverifiedApproval.approvedAt || 'unknown time'}). Never modified by v3.3 and not treated as a verified KVS decision.`
                            : `Preserved separately from a pre-v3 Jira issue property (${legacyUnverifiedApproval.approvedAt || 'unknown time'}) for historical reference and not treated as a verified KVS decision.`}
                        </Text>
                      </SectionMessage>
                    ) : null}

                    {approvalHistory.length > 0 ? (
                      <Box xcss={cardStyle}>
                        <Stack space="space.100">
                          <Inline spread="space-between" alignBlock="center" shouldWrap>
                            <Heading size="xsmall">
                              Immutable Human Decision Audit Trail ({approvalHistory.length})
                            </Heading>
                            <Lozenge appearance="inprogress">Atomic Append-Only KVS</Lozenge>
                          </Inline>
                          <DynamicTable
                            head={{
                              cells: [
                                { key: 'seq', content: 'Entry & Decision' },
                                { key: 'who', content: 'Verified Approver & Time' },
                                { key: 'rationale', content: 'Evidence-Based Rationale' }
                              ]
                            }}
                            rows={approvalHistory.map((entry, idx) => ({
                              key: entry.entryId || `hist-${idx}`,
                              cells: [
                                {
                                  key: 'seq',
                                  content: (
                                    <Stack space="space.050">
                                      <Text weight="bold">#{entry.sequence || idx + 1}</Text>
                                      <Lozenge
                                        appearance={
                                          entry.decision === 'DO_NOT_PROCEED'
                                            ? 'removed'
                                            : entry.decision === 'PROCEED_TO_OFFER'
                                              ? 'success'
                                              : 'moved'
                                        }
                                      >
                                        {String(entry.decision || '').replace(/_/g, ' ')}
                                      </Lozenge>
                                      {entry.trustLevel === 'LEGACY_PRE_V3_KVS' ? (
                                        <Lozenge appearance="default">Legacy Pre-v3</Lozenge>
                                      ) : null}
                                      {entry.flagsExplicitlyAcknowledged ? (
                                        <Lozenge appearance="moved">Flags Ack&apos;d</Lozenge>
                                      ) : null}
                                    </Stack>
                                  )
                                },
                                {
                                  key: 'who',
                                  content: (
                                    <Stack space="space.050">
                                      <Text weight="bold">{entry.reviewerName}</Text>
                                      <Text size="small">{entry.approvedAt}</Text>
                                      {entry.approvedMemoFingerprint ? (
                                        <Text size="small">Ver: {String(entry.approvedMemoFingerprint).slice(0, 10)}</Text>
                                      ) : null}
                                    </Stack>
                                  )
                                },
                                { key: 'rationale', content: entry.rationale }
                              ]
                            }))}
                          />
                        </Stack>
                      </Box>
                    ) : null}

                    <Box xcss={cardStyle}>
                      <Stack space="space.150">
                        <Heading size="xsmall">Record Human Hiring Manager Decision</Heading>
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
                              <Text size="small">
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
                          placeholder="Summarize why you are proceeding, requesting follow-up on unscored competencies, or declining based on observed evidence..."
                        />

                        <Checkbox
                          id="post-audit-comment-checkbox"
                          label="Opt-in: Also post a human-decision audit summary comment on this Jira issue (visible to all issue viewers)"
                          isChecked={postAuditComment}
                          onChange={(e) => setPostAuditComment(Boolean(e?.target?.checked))}
                        />

                        {approval && approvalIsCurrent && !memoIsStale ? (
                          <SectionMessage appearance="information" title="Decision Already Recorded For This Evidence Version">
                            <Text>
                              An immutable human decision ({approval.decision.replace(/_/g, ' ')}) is already recorded for this exact evidence fingerprint. Add new debrief or interviewer feedback comments to Jira and click &quot;Analyze Feedback &amp; Draft Memo&quot; if a new decision round is needed.
                            </Text>
                          </SectionMessage>
                        ) : null}

                        <Button
                          appearance="primary"
                          isDisabled={
                            busy ||
                            !permissions.canApproveHiring ||
                            memoIsStale ||
                            memo?.commentsTruncated ||
                            Boolean(approval && approvalIsCurrent && !memoIsStale) ||
                            (requiresGovernanceAck && !acknowledgeFlags)
                          }
                          onClick={handleRecordApproval}
                        >
                          Approve &amp; Record Human Decision
                        </Button>
                      </Stack>
                    </Box>

                    {permissions.canAdminister ? (
                      <Box xcss={subtleBoxStyle}>
                        <Stack space="space.100">
                          <Heading size="xsmall">Project Admin: Privacy Cleanup &amp; Account Anonymization</Heading>
                          <HelperMessage>
                            Replaces a closed/erased Atlassian accountId with &quot;ERASED_USER&quot; (and removes legacy cached display names) in this issue&apos;s KVS decision records while preserving hiring decisions, and optionally purges pre-v3 cached memo records.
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
                          <Button appearance="subtle" isDisabled={busy} onClick={handleRunIssuePrivacyCleanup}>
                            Run Issue Privacy Cleanup
                          </Button>
                        </Stack>
                      </Box>
                    ) : null}
                  </Stack>
                )}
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
