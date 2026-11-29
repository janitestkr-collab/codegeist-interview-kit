import React, { useEffect, useMemo, useState } from 'react';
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
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  ProgressBar,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  Textfield,
  useProductContext,
  xcss
} from '@forge/react';
import { invoke, NavigationTarget, router } from '@forge/bridge';
import { applyLoadResult } from './loadResult';

const cardStyle = xcss({
  padding: 'space.200',
  backgroundColor: 'elevation.surface.raised',
  borderRadius: 'border.radius.200',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const kpiCardStyle = xcss({
  padding: 'space.150',
  backgroundColor: 'elevation.surface.sunken',
  borderRadius: 'border.radius.100',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const FILTER_OPTIONS = [
  { key: 'ALL', label: 'All Candidates' },
  { key: 'NEEDS_EVIDENCE', label: 'Needs Evidence / Flags' },
  { key: 'CALIBRATION_GAP', label: 'Calibration Split' },
  { key: 'BIAS_RISK', label: 'Bias Risk' },
  { key: 'REVIEWED', label: 'Human Reviewed' }
];

function approvalAppearance(candidate) {
  if (candidate.sourceAccessRestricted) {
    return { label: 'Source JD Access Restricted', appearance: 'default' };
  }
  if (candidate.decisionReadStatus === 'UNAVAILABLE') {
    return { label: 'Decision Status Unavailable', appearance: 'removed' };
  }
  if (candidate.approvalDecision) {
    if (!candidate.approvalIsCurrent) {
      return {
        label: `Re-Review Required (Prior: ${candidate.approvalDecision.replace(/_/g, ' ')})`,
        appearance: 'moved'
      };
    }
    return {
      label: candidate.approvalDecision.replace(/_/g, ' '),
      appearance: candidate.approvalDecision === 'DO_NOT_PROCEED' ? 'removed' : 'success'
    };
  }
  if (!candidate.hasKit) {
    return { label: 'No Kit Yet', appearance: 'default' };
  }
  if (!candidate.hasMemo) {
    return { label: 'Kit Ready — Pending Feedback', appearance: 'inprogress' };
  }
  if (candidate.evidenceReadiness === 'READY_FOR_HUMAN_DECISION') {
    return { label: 'Ready for Human Decision', appearance: 'inprogress' };
  }
  return { label: 'Draft — Needs Evidence', appearance: 'moved' };
}

const ProjectHubApp = () => {
  const productContext = useProductContext();
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('ALL');
  const [notice, setNotice] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  // Confirmation modal for 1-click sample loop seeding
  const [showDemoModal, setShowDemoModal] = useState(false);
  const [selectedSpaceOption, setSelectedSpaceOption] = useState(null);
  const [includeAllProjectIssues, setIncludeAllProjectIssues] = useState(false);

  // Project-Admin multi-issue privacy cleanup modal
  const [showPrivacyModal, setShowPrivacyModal] = useState(false);
  const [privacyAccountId, setPrivacyAccountId] = useState('');
  const [purgeProjectLegacyMemos, setPurgeProjectLegacyMemos] = useState(true);

  const loadHub = async (includeAll = includeAllProjectIssues) => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await invoke('getProjectHubState', { includeAllProjectIssues: includeAll });
      // A failed reload clears the previous rows/KPIs instead of showing them (or zeros) as current
      const next = applyLoadResult(res, 'Failed to load Hiring Loop Hub.');
      setState(next.state);
      if (next.errorMsg) setErrorMsg(next.errorMsg);
    } catch (err) {
      setState(null);
      setErrorMsg(err?.message || 'Error communicating with Forge resolver.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadHub();
  }, []);

  const openIssue = (issueKey) => {
    router.open({ target: NavigationTarget.Issue, issueKey }).catch(() => {
      const base = productContext?.siteUrl || '';
      router.open(`${base}/browse/${issueKey}`);
    });
  };

  const handleLoadSampleLoop = async () => {
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('loadSampleHiringLoop', {
        spaceId: selectedSpaceOption?.value || '__jira_only__'
      });
      setShowDemoModal(false);
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not load sample hiring loop.');
      } else {
        const jdMsg = res.confluence
          ? `Confluence JD "${res.confluence.title}" (${res.confluence.created ? 'created' : 'reused'}). `
          : 'Jira-only JD mode (no Confluence page created). ';
        const recoveredMsg =
          res.recoveredCommentsCount > 0 ? ` Recovered ${res.recoveredCommentsCount} missing comment(s).` : '';
        const warnMsg = res.confluenceWarning ? ` (${res.confluenceWarning})` : '';
        setNotice(
          `${jdMsg}Loaded fictional demo loop in ${res.projectKey}: ${res.createdCount} candidate(s) created, ${res.reusedCount} reused.${recoveredMsg}${warnMsg}`
        );
        await loadHub();
      }
    } catch (err) {
      setShowDemoModal(false);
      setErrorMsg(err?.message || 'Error loading sample hiring loop.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunProjectPrivacyCleanup = async () => {
    setBusy(true);
    setNotice(null);
    setErrorMsg(null);
    try {
      const res = await invoke('runProjectPrivacyCleanup', {
        targetAccountId: privacyAccountId.trim(),
        purgeLegacyMemos: purgeProjectLegacyMemos === true
      });
      setShowPrivacyModal(false);
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not verify project privacy cleanup.');
      } else {
        setPrivacyAccountId('');
        if (res.verificationStatus === 'NO_MATCH_RECHECK_IF_RECENT') {
          setNotice(
            `Scanned ${res.scannedIssueCount} issue(s) in ${res.projectKey}: no direct matches found. ${res.consistencyNote}`
          );
        } else {
          setNotice(
            `Project privacy cleanup scanned ${res.scannedIssueCount} issue(s) in ${res.projectKey}: anonymized ${res.totalAnonymizedRecords} decision record(s), purged ${res.totalLegacyMemosPurged} legacy memo(s).`
          );
        }
        await loadHub();
      }
    } catch (err) {
      setShowPrivacyModal(false);
      setErrorMsg(err?.message || 'Error running project privacy cleanup.');
    } finally {
      setBusy(false);
    }
  };

  const candidates = state?.candidates || [];
  // No substitute zeros: KPIs and rows render only from a successful load
  const kpis = state?.kpis || null;

  const filteredCandidates = useMemo(() => {
    switch (filter) {
      case 'NEEDS_EVIDENCE':
        return candidates.filter(
          (c) =>
            c.biasFlagCount > 0 ||
            c.missingScoreCount > 0 ||
            c.vagueFlagCount > 0 ||
            c.evidenceReadiness === 'NEEDS_MORE_EVIDENCE'
        );
      case 'CALIBRATION_GAP':
        return candidates.filter((c) => c.calibrationGapCount > 0);
      case 'BIAS_RISK':
        return candidates.filter((c) => c.biasFlagCount > 0);
      case 'REVIEWED':
        return candidates.filter((c) => Boolean(c.approvalDecision));
      default:
        return candidates;
    }
  }, [candidates, filter]);

  const spaceOptions = [
    { label: 'Jira descriptions only (do not write to Confluence)', value: '__jira_only__' },
    ...(state?.confluenceSpaces || []).map((s) => ({
      label: `${s.name} (${s.key})`,
      value: s.id
    }))
  ];

  if (loading) {
    return (
      <Box padding="space.300">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" />
          <Text>Loading Hiring Loop Hub...</Text>
        </Inline>
      </Box>
    );
  }

  const tableHead = {
    cells: [
      { key: 'candidate', content: 'Candidate & Role' },
      { key: 'coverage', content: 'Score Coverage & Avg' },
      { key: 'flags', content: 'Evidence Quality Flags' },
      { key: 'workflow', content: 'Sub-tasks & Docs' },
      { key: 'decision', content: 'Human Decision Status' }
    ]
  };

  const tableRows = filteredCandidates.map((c) => {
    const decisionBadge = approvalAppearance(c);
    const coverageRatio = c.competencyCount > 0 ? c.scoredCount / c.competencyCount : 0;

    return {
      key: c.key,
      cells: [
        {
          key: 'candidate',
          content: (
            <Stack space="space.050">
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Button appearance="link" spacing="none" onClick={() => openIssue(c.key)}>
                  {c.key}
                </Button>
                {c.isDemo ? <Lozenge appearance="new">Fictional Demo</Lozenge> : null}
              </Inline>
              <Text weight="bold">{c.summary}</Text>
              <Text size="small">Role: {c.roleTitle}</Text>
            </Stack>
          )
        },
        {
          key: 'coverage',
          content: c.hasKit ? (
            <Stack space="space.075">
              <Text weight="bold">
                {c.scoredCount} / {c.competencyCount} competencies
              </Text>
              <ProgressBar
                ariaLabel={`Score coverage for ${c.key}`}
                value={coverageRatio}
                appearance={coverageRatio >= 1 ? 'success' : 'default'}
              />
              <Text size="small">
                {c.averageScore !== null ? `Avg score: ${c.averageScore} / 4` : 'No numeric scores yet'}
              </Text>
            </Stack>
          ) : (
            <Lozenge appearance="default">No Kit</Lozenge>
          )
        },
        {
          key: 'flags',
          content: (
            <Inline space="space.075" shouldWrap>
              {c.biasFlagCount > 0 ? (
                <Lozenge appearance="removed">{c.biasFlagCount} Bias Risk</Lozenge>
              ) : null}
              {c.calibrationGapCount > 0 ? (
                <Lozenge appearance="moved">{c.calibrationGapCount} Calibration Split</Lozenge>
              ) : null}
              {c.missingScoreCount > 0 ? (
                <Lozenge appearance="removed">{c.missingScoreCount} Missing Score</Lozenge>
              ) : null}
              {c.vagueFlagCount > 0 ? (
                <Lozenge appearance="moved">{c.vagueFlagCount} Vague Note(s)</Lozenge>
              ) : null}
              {c.hasMemo &&
              c.biasFlagCount === 0 &&
              c.calibrationGapCount === 0 &&
              c.missingScoreCount === 0 &&
              c.vagueFlagCount === 0 ? (
                <Lozenge appearance="success">Clean Evidence</Lozenge>
              ) : null}
              {!c.hasMemo ? <Text size="small">Not analyzed</Text> : null}
            </Inline>
          )
        },
        {
          key: 'workflow',
          content: (
            <Stack space="space.050">
              <Text size="small">
                Interviewer sub-tasks: {c.subtaskCount > 0 ? `${c.subtaskCount} assigned` : 'Not created'}
              </Text>
              <Inline space="space.050" shouldWrap>
                {c.hasPublishedKit ? <Lozenge appearance="inprogress">Kit in Confluence</Lozenge> : null}
                {c.hasPublishedDecision ? (
                  <Lozenge appearance="success">Brief in Confluence</Lozenge>
                ) : null}
                {!c.hasPublishedKit && !c.hasPublishedDecision ? (
                  <Text size="small">Confluence: Not published</Text>
                ) : null}
              </Inline>
            </Stack>
          )
        },
        {
          key: 'decision',
          content: (
            <Stack space="space.050">
              <Lozenge appearance={decisionBadge.appearance}>{decisionBadge.label}</Lozenge>
              <Button appearance="subtle" spacing="compact" onClick={() => openIssue(c.key)}>
                Open Issue Panel
              </Button>
            </Stack>
          )
        }
      ]
    };
  });

  return (
    <Box padding="space.250">
      <Stack space="space.250">
        {/* Header */}
        <Box xcss={cardStyle}>
          <Stack space="space.150">
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Stack space="space.050">
                <Heading size="large">Hiring Loop Hub — {state?.projectKey || 'Project'}</Heading>
                <Text size="small">
                  Compare candidate evidence coverage, vague-note coaching flags, calibration splits, and human decisions across this project — no direct external API calls (stored in Forge KVS and Jira/Confluence).
                </Text>
                {state ? (
                  <Text size="small">
                    Scanned latest {state.scannedIssueCount ?? 0} issue(s) (limit {state.scanLimit || 50}
                    {state.scanMayBeTruncated ? ' — more issues exist in Jira' : ''})
                    {state.nonCandidateIssueCount > 0
                      ? ` · ${state.nonCandidateIssueCount} non-hiring project issue(s) hidden`
                      : ''}
                  </Text>
                ) : null}
              </Stack>
              <Inline space="space.100" shouldWrap>
                <Button
                  appearance="primary"
                  isDisabled={busy || !state?.permissions?.canCreate}
                  onClick={() => setShowDemoModal(true)}
                >
                  Load Fictional Demo Loop
                </Button>
                {state?.nonCandidateIssueCount > 0 ? (
                  <Button
                    appearance="subtle"
                    isDisabled={busy}
                    onClick={() => {
                      const next = !includeAllProjectIssues;
                      setIncludeAllProjectIssues(next);
                      loadHub(next);
                    }}
                  >
                    {includeAllProjectIssues ? 'Show Hiring Candidates Only' : 'Show All Project Issues'}
                  </Button>
                ) : null}
                {state?.permissions?.canAdminister ? (
                  <Button
                    appearance="subtle"
                    isDisabled={busy}
                    onClick={() => setShowPrivacyModal(true)}
                  >
                    Admin Privacy Cleanup
                  </Button>
                ) : null}
                <Button appearance="default" isDisabled={busy} onClick={() => loadHub()}>
                  Refresh
                </Button>
              </Inline>
            </Inline>
          </Stack>
        </Box>

        {errorMsg ? (
          <SectionMessage appearance="error" title="Could not complete action">
            <Text>{errorMsg}</Text>
          </SectionMessage>
        ) : null}

        {notice ? (
          <SectionMessage appearance="success" title="Hiring Loop Hub Updated">
            <Text>{notice}</Text>
          </SectionMessage>
        ) : null}

        {kpis ? (
        <>
        {/* KPI Summary Cards */}
        <Inline space="space.150" shouldWrap>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small">Total Candidates</Text>
              <Heading size="medium">{kpis.totalCandidates}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small">Interview Kits Ready</Text>
              <Heading size="medium">{kpis.kitsReady}</Heading>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small">Calibration Splits</Text>
              <Inline space="space.075" alignBlock="center">
                <Heading size="medium">{kpis.calibrationGapCandidates}</Heading>
                {kpis.calibrationGapCandidates > 0 ? <Lozenge appearance="moved">Debrief</Lozenge> : null}
              </Inline>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small">Bias / Evidence Warnings</Text>
              <Inline space="space.075" alignBlock="center">
                <Heading size="medium">{kpis.biasOrMissingCandidates}</Heading>
                {kpis.biasRiskCandidates > 0 ? (
                  <Lozenge appearance="removed">{kpis.biasRiskCandidates} High Bias</Lozenge>
                ) : null}
              </Inline>
            </Stack>
          </Box>
          <Box xcss={kpiCardStyle}>
            <Stack space="space.050">
              <Text size="small">Human Reviewed</Text>
              <Inline space="space.075" alignBlock="center" shouldWrap>
                <Heading size="medium">{kpis.humanReviewedCount}</Heading>
                <Lozenge appearance="success">{kpis.proceedApprovedCurrentCount} Proceed</Lozenge>
                {kpis.staleApprovalCount > 0 ? (
                  <Lozenge appearance="moved">{kpis.staleApprovalCount} Re-Review</Lozenge>
                ) : null}
                {kpis.decisionUnavailableCount > 0 ? (
                  <Lozenge appearance="removed">{kpis.decisionUnavailableCount} Unavailable</Lozenge>
                ) : null}
              </Inline>
            </Stack>
          </Box>
        </Inline>

        {/* Filter Bar */}
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Text weight="bold" size="small">
            Filter:
          </Text>
          {FILTER_OPTIONS.map((opt) => (
            <Button
              key={opt.key}
              appearance={filter === opt.key ? 'primary' : 'subtle'}
              spacing="compact"
              onClick={() => setFilter(opt.key)}
            >
              {opt.label}
            </Button>
          ))}
          <Badge appearance="default">{filteredCandidates.length}</Badge>
        </Inline>

        {/* Candidate Pipeline Table or Empty State */}
        {candidates.length === 0 ? (
          <Box xcss={cardStyle}>
            <EmptyState
              header="No hiring candidates in this project yet"
              description="Try the full structured hiring loop in 1 click without CLI scripts or API tokens. Loading the fictional demo creates 1 Confluence Job Description and 3 clearly labeled fictional candidates illustrating missing scores, a 2-point calibration split, and a high-severity bias risk flag."
              primaryAction={
                <Button appearance="primary" isDisabled={busy} onClick={() => setShowDemoModal(true)}>
                  Load Fictional Demo Loop (1 JD + 3 Candidates)
                </Button>
              }
            />
          </Box>
        ) : filteredCandidates.length === 0 ? (
          <SectionMessage appearance="information" title="No candidates match this filter">
            <Text>Switch back to "All Candidates" to inspect the full pipeline.</Text>
          </SectionMessage>
        ) : (
          <Box xcss={cardStyle}>
            <Stack space="space.150">
              <Heading size="small">Candidate Pipeline Comparison</Heading>
              <DynamicTable head={tableHead} rows={tableRows} />
            </Stack>
          </Box>
        )}
        </>
        ) : null}

        {/* Confirmation Modal for Zero-CLI Demo Seeding */}
        <ModalTransition>
          {showDemoModal ? (
            <Modal onClose={() => (!busy ? setShowDemoModal(false) : null)} width="medium">
              <ModalHeader>
                <ModalTitle>Load Fictional Demo Hiring Loop</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  <SectionMessage appearance="information" title="100% Fictional Data — Zero External Calls">
                    <Text>
                      Creates 1 fictional Confluence Job Description (Oakridge Pediatric Clinic) and 3 clearly labeled fictional Jira candidate issues in project {state?.projectKey}:
                    </Text>
                  </SectionMessage>
                  <Text size="small">
                    • Priya Nair — Strong observable evidence + 2 vague phrases + 1 missing competency score
                  </Text>
                  <Text size="small">
                    • Jordan Alvarez — 2-point interviewer calibration split (2/4 vs 4/4) + 3 vague flags
                  </Text>
                  <Text size="small">
                    • Sam Rivera — HIGH-severity protected-characteristic bias risk flag + concrete evidence
                  </Text>
                  <Box>
                    <Label labelFor="demo-space-select">Target Confluence Space for Sample JD</Label>
                    <Select
                      inputId="demo-space-select"
                      options={spaceOptions}
                      value={selectedSpaceOption || spaceOptions[0]}
                      onChange={(opt) => setSelectedSpaceOption(opt)}
                    />
                    <HelperMessage>
                      Safe to click more than once: existing demo issues and human approvals are never duplicated or erased.
                    </HelperMessage>
                  </Box>
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button appearance="subtle" isDisabled={busy} onClick={() => setShowDemoModal(false)}>
                  Cancel
                </Button>
                <Button appearance="primary" isDisabled={busy} onClick={handleLoadSampleLoop}>
                  {busy ? 'Creating Demo Loop...' : 'Confirm & Load Demo Loop'}
                </Button>
              </ModalFooter>
            </Modal>
          ) : null}
        </ModalTransition>

        {/* Project Admin Multi-Issue Privacy Cleanup Modal */}
        <ModalTransition>
          {showPrivacyModal ? (
            <Modal onClose={() => (!busy ? setShowPrivacyModal(false) : null)} width="medium">
              <ModalHeader>
                <ModalTitle>Project Admin: Privacy Cleanup ({state?.projectKey})</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  <SectionMessage appearance="information" title="Scope: Latest 50 Issues in Project">
                    <Text>
                      Replaces a specified Atlassian accountId with &quot;ERASED_USER&quot; (and removes legacy cached display names) across stored KVS decision records while preserving hiring decisions, and optionally purges pre-v3 cached memo records.
                    </Text>
                  </SectionMessage>
                  <Box>
                    <Label labelFor="hub-privacy-acct-id">Atlassian accountId to Anonymize (Optional)</Label>
                    <Textfield
                      id="hub-privacy-acct-id"
                      value={privacyAccountId}
                      onChange={(e) => setPrivacyAccountId(e.target.value)}
                      placeholder="e.g. 712020:..."
                    />
                  </Box>
                  <Checkbox
                    id="hub-privacy-purge-legacy"
                    label="Purge pre-v3 cached memo:<issueKey> KVS records across scanned issues"
                    isChecked={purgeProjectLegacyMemos}
                    onChange={(e) => setPurgeProjectLegacyMemos(Boolean(e?.target?.checked))}
                  />
                </Stack>
              </ModalBody>
              <ModalFooter>
                <Button appearance="subtle" isDisabled={busy} onClick={() => setShowPrivacyModal(false)}>
                  Cancel
                </Button>
                <Button appearance="primary" isDisabled={busy} onClick={handleRunProjectPrivacyCleanup}>
                  {busy ? 'Running Cleanup...' : 'Run Project Privacy Cleanup'}
                </Button>
              </ModalFooter>
            </Modal>
          ) : null}
        </ModalTransition>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ProjectHubApp />
  </React.StrictMode>
);
