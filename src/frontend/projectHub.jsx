import React, { useEffect, useMemo, useState } from 'react';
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
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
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

const kpiStripStyle = xcss({
  paddingBlock: 'space.200',
  paddingInline: 'space.250',
  backgroundColor: 'elevation.surface',
  borderRadius: 'radius.large',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const kpiItemFirstStyle = xcss({
  paddingInlineEnd: 'space.300'
});

const kpiItemDividedStyle = xcss({
  paddingInline: 'space.300',
  borderLeftStyle: 'solid',
  borderLeftWidth: 'border.width',
  borderLeftColor: 'color.border'
});

const filterBarStyle = xcss({
  padding: 'space.050',
  backgroundColor: 'elevation.surface.sunken',
  borderRadius: 'radius.medium',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const avatarMonogramStyle = xcss({
  paddingInline: 'space.075',
  paddingBlock: 'space.025',
  backgroundColor: 'color.background.neutral',
  borderRadius: 'radius.full'
});

const emptyCardStyle = xcss({
  padding: 'space.250',
  backgroundColor: 'elevation.surface',
  borderRadius: 'radius.large',
  borderStyle: 'solid',
  borderWidth: 'border.width',
  borderColor: 'color.border'
});

const footerStyle = xcss({
  paddingBlockStart: 'space.150',
  borderTopStyle: 'solid',
  borderTopWidth: 'border.width',
  borderTopColor: 'color.border'
});

const FILTER_OPTIONS = [
  { key: 'ALL', label: 'All' },
  { key: 'BLOCKED', label: 'Blocked' },
  { key: 'READY', label: 'Ready' },
  { key: 'DECIDED', label: 'Decided' }
];

function extractCandidateDisplayInfo(summary, fallbackKey, isDemo = false) {
  const raw = String(summary || '').trim();
  if (!raw) {
    return { baseName: fallbackKey || 'Candidate', displayName: fallbackKey || 'Candidate', isFictional: Boolean(isDemo) };
  }
  const hasFictionalTag = /\(Fictional\)/i.test(raw) || Boolean(isDemo);
  const stripped = raw
    .replace(/^Candidate\s*:\s*/i, '')
    .replace(/\s*\(Fictional\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const dashIdx = stripped.indexOf(' — ');
  const baseName = dashIdx > 0 ? stripped.slice(0, dashIdx).trim() : stripped || raw;
  return {
    baseName,
    displayName: hasFictionalTag ? `${baseName} (Fictional)` : baseName,
    isFictional: hasFictionalTag
  };
}

function makeInitials(name) {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return '??';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatHubDecision(decision) {
  switch (decision) {
    case 'PROCEED_TO_OFFER':
      return { label: 'OFFER APPROVED', appearance: 'success' };
    case 'FOLLOW_UP_INTERVIEW':
      return { label: 'FOLLOW-UP', appearance: 'inprogress' };
    case 'HOLD_MORE_EVIDENCE':
      return { label: 'ON HOLD', appearance: 'moved' };
    case 'DO_NOT_PROCEED':
      return { label: 'DECLINED', appearance: 'removed' };
    default:
      return { label: String(decision || 'DECIDED').replace(/_/g, ' '), appearance: 'default' };
  }
}

/**
 * Single classification source for KPIs, All|Blocked|Ready|Decided filters, and table status/decision badges.
 * Separates evidence readiness from recorded human decision so blockers never hide a current decision,
 * HOLD/FOLLOW_UP never map to APPROVED, and settled/decided cases never inflate pending Ready for Debrief.
 * Guarantees Active Loops = Ready for Debrief + Blocked on Evidence + Decided.
 */
function classifyCandidateHubState(c) {
  // 1. Human decision badge (independent of evidence blockers)
  let decisionBadge = null;
  if (c.decisionReadStatus === 'UNAVAILABLE') {
    decisionBadge = { label: 'DECISION UNAVAILABLE', appearance: 'removed' };
  } else if (c.approvalDecision && c.approvalIsCurrent) {
    decisionBadge = formatHubDecision(c.approvalDecision);
  } else if (c.approvalDecision && !c.approvalIsCurrent) {
    const prior = formatHubDecision(c.approvalDecision);
    decisionBadge = { label: `RE-REVIEW (${prior.label})`, appearance: 'moved' };
  }

  // 2. Evidence readiness (shares exact mandatory blocker rules with server & panel; vague notes are advisory only)
  let evidenceStatus = 'READY';
  let evidenceAppearance = 'success';
  let gatesSummary = '';

  const advisorySuffix =
    (c.vagueFlagCount || 0) > 0 ? ` · ${pluralize(c.vagueFlagCount, 'advisory note')}` : '';

  if (c.sourceAccessRestricted) {
    evidenceStatus = 'BLOCKED';
    evidenceAppearance = 'removed';
    gatesSummary = 'Source JD access restricted';
  } else if (c.decisionReadStatus === 'UNAVAILABLE') {
    evidenceStatus = 'BLOCKED';
    evidenceAppearance = 'removed';
    gatesSummary = 'Decision status unavailable';
  } else if (!c.hasKit) {
    evidenceStatus = 'BLOCKED';
    evidenceAppearance = 'removed';
    gatesSummary = 'Interview kit not built';
  } else if (c.kitOutdated) {
    evidenceStatus = 'BLOCKED';
    evidenceAppearance = 'removed';
    gatesSummary = 'Job description updated · refresh kit';
  } else if (!c.hasMemo) {
    evidenceStatus = 'BLOCKED';
    evidenceAppearance = 'removed';
    gatesSummary = 'Awaiting feedback analysis';
  } else if (c.memoIsStale) {
    evidenceStatus = 'BLOCKED';
    evidenceAppearance = 'removed';
    gatesSummary = 'Feedback changed · re-analyze';
  } else {
    const isTruncated = Boolean(c.commentsTruncated || c.evidenceReadiness === 'INCOMPLETE_COMMENT_HISTORY');
    const hasMandatoryBlockers =
      isTruncated ||
      c.evidenceReadiness !== 'READY_FOR_HUMAN_DECISION' ||
      (c.biasFlagCount || 0) > 0 ||
      (c.missingScoreCount || 0) > 0 ||
      (c.calibrationGapCount || 0) > 0 ||
      (c.unresolvedRefCount || 0) > 0 ||
      (c.scoreWithoutEvidenceCount || 0) > 0;

    if (hasMandatoryBlockers) {
      evidenceStatus = 'BLOCKED';
      evidenceAppearance = 'removed';
      const parts = [];
      if (isTruncated) parts.push('comment history truncated');
      if ((c.biasFlagCount || 0) > 0) parts.push(pluralize(c.biasFlagCount, 'bias flag'));
      if ((c.calibrationGapCount || 0) > 0) parts.push(pluralize(c.calibrationGapCount, 'calibration split'));
      if ((c.missingScoreCount || 0) > 0) parts.push(`${c.missingScoreCount} missing`);
      if ((c.scoreWithoutEvidenceCount || 0) > 0) parts.push(`${c.scoreWithoutEvidenceCount} unscored evidence`);
      if ((c.unresolvedRefCount || 0) > 0) parts.push(pluralize(c.unresolvedRefCount, 'unresolved ref'));
      if (parts.length === 0) parts.push('Needs observable evidence');
      gatesSummary = `${parts.join(' · ')}${advisorySuffix}`;
    } else {
      evidenceStatus = 'READY';
      evidenceAppearance = 'success';
      gatesSummary =
        (c.vagueFlagCount || 0) > 0
          ? `0 blockers · ${pluralize(c.vagueFlagCount, 'advisory note')}`
          : '0 blockers · aligned';
    }
  }

  // 3. Mutually exclusive Hub bucket: settled/current decisions are excluded from pending Ready for Debrief
  const hasCurrentDecision = Boolean(
    c.approvalDecision &&
      c.approvalIsCurrent &&
      !c.sourceAccessRestricted &&
      c.decisionReadStatus !== 'UNAVAILABLE' &&
      !c.kitOutdated
  );
  const bucket = hasCurrentDecision ? 'DECIDED' : evidenceStatus;

  return {
    bucket,
    evidenceStatus,
    evidenceAppearance,
    decisionBadge,
    gatesSummary
  };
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
      const base = (productContext?.siteUrl || '').replace(/\/+$/, '');
      router.open(base ? `${base}/browse/${issueKey}` : `/browse/${issueKey}`);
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

  const classifiedCandidates = useMemo(
    () => candidates.map((c) => ({ candidate: c, hubState: classifyCandidateHubState(c) })),
    [candidates]
  );

  const readyCount = useMemo(
    () => classifiedCandidates.filter((item) => item.hubState.bucket === 'READY').length,
    [classifiedCandidates]
  );

  const blockedCount = useMemo(
    () => classifiedCandidates.filter((item) => item.hubState.bucket === 'BLOCKED').length,
    [classifiedCandidates]
  );

  const decidedCount = useMemo(
    () => classifiedCandidates.filter((item) => item.hubState.bucket === 'DECIDED').length,
    [classifiedCandidates]
  );

  const filteredCandidates = useMemo(() => {
    if (filter === 'BLOCKED') {
      return classifiedCandidates.filter((item) => item.hubState.bucket === 'BLOCKED');
    }
    if (filter === 'READY') {
      return classifiedCandidates.filter((item) => item.hubState.bucket === 'READY');
    }
    if (filter === 'DECIDED') {
      return classifiedCandidates.filter((item) => item.hubState.bucket === 'DECIDED');
    }
    return classifiedCandidates;
  }, [classifiedCandidates, filter]);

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
          <Text color="color.text.subtle">Loading Hiring Loop Hub...</Text>
        </Inline>
      </Box>
    );
  }

  const tableHead = {
    cells: [
      { key: 'candidate', content: 'Candidate / Issue' },
      { key: 'role', content: 'Role' },
      { key: 'coverage', content: 'Coverage' },
      { key: 'gates', content: 'Evidence Gates' },
      { key: 'status', content: 'Readiness & Decision' },
      { key: 'action', content: 'Action' }
    ]
  };

  const tableRows = filteredCandidates.map(({ candidate: c, hubState }) => {
    const { baseName, displayName } = extractCandidateDisplayInfo(c.summary, c.key, c.isDemo);
    const initials = makeInitials(baseName);

    return {
      key: c.key,
      cells: [
        {
          key: 'candidate',
          content: (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Box xcss={avatarMonogramStyle}>
                <Text size="small" weight="semibold" color="color.text.subtle">
                  {initials}
                </Text>
              </Box>
              <Text weight="semibold">{displayName}</Text>
              <Text size="small" color="color.text.subtlest">
                · {c.key}
              </Text>
            </Inline>
          )
        },
        {
          key: 'role',
          content: <Text>{c.roleTitle}</Text>
        },
        {
          key: 'coverage',
          content: c.sourceAccessRestricted ? (
            <Text color="color.text.subtlest">Unavailable</Text>
          ) : c.hasKit ? (
            <Text>
              {c.scoredCount} / {c.competencyCount} scored
            </Text>
          ) : (
            <Text color="color.text.subtlest">No kit</Text>
          )
        },
        {
          key: 'gates',
          content: <Text color="color.text.subtle">{hubState.gatesSummary}</Text>
        },
        {
          key: 'status',
          content: (
            <Inline space="space.050" alignBlock="center" shouldWrap>
              <Lozenge appearance={hubState.evidenceAppearance}>
                {hubState.evidenceStatus}
              </Lozenge>
              {hubState.decisionBadge ? (
                <Lozenge appearance={hubState.decisionBadge.appearance}>
                  {hubState.decisionBadge.label}
                </Lozenge>
              ) : null}
            </Inline>
          )
        },
        {
          key: 'action',
          content: (
            <Button appearance="subtle" spacing="none" onClick={() => openIssue(c.key)}>
              Open Issue →
            </Button>
          )
        }
      ]
    };
  });

  const hasActiveLoops = candidates.length > 0;

  return (
    <Box padding="space.300">
      <Stack space="space.250">
        {/* Clean Open Header */}
        <Inline spread="space-between" alignBlock="center" space="space.200" shouldWrap>
          <Stack space="space.050">
            <Heading size="large">Hiring Loop Hub</Heading>
            <Text size="small" color="color.text.subtle">
              Structured interview kits and debrief gates across project {state?.projectKey || 'Project'} — human hiring managers make every final call.
            </Text>
          </Stack>
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Button
              appearance="subtle"
              iconBefore="refresh"
              isDisabled={busy}
              onClick={() => loadHub()}
            >
              Refresh
            </Button>
            {hasActiveLoops ? (
              <Button
                appearance="primary"
                isDisabled={busy || !state?.permissions?.canCreate}
                onClick={() => setShowDemoModal(true)}
              >
                Seed Demo Loop
              </Button>
            ) : null}
          </Inline>
        </Inline>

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
            {/* Hairline KPI Strip */}
            <Box xcss={kpiStripStyle}>
              <Inline space="space.0" alignBlock="center" shouldWrap>
                <Box xcss={kpiItemFirstStyle}>
                  <Inline space="space.100" alignBlock="baseline">
                    <Heading size="xlarge">{kpis.totalCandidates}</Heading>
                    <Text size="small" color="color.text.subtle">Active Loops</Text>
                  </Inline>
                </Box>
                <Box xcss={kpiItemDividedStyle}>
                  <Inline space="space.100" alignBlock="baseline">
                    <Heading size="xlarge">{readyCount}</Heading>
                    <Text size="small" color="color.text.subtle">Ready for Debrief</Text>
                  </Inline>
                </Box>
                <Box xcss={kpiItemDividedStyle}>
                  <Inline space="space.100" alignBlock="baseline">
                    <Heading size="xlarge">{blockedCount}</Heading>
                    <Text size="small" color="color.text.subtle">Blocked on Evidence</Text>
                  </Inline>
                </Box>
                <Box xcss={kpiItemDividedStyle}>
                  <Inline space="space.100" alignBlock="baseline">
                    <Heading size="xlarge">{decidedCount}</Heading>
                    <Text size="small" color="color.text.subtle">Decided</Text>
                  </Inline>
                </Box>
              </Inline>
            </Box>

            {/* Compact All | Blocked | Ready Filter Toggles */}
            <Inline spread="space-between" alignBlock="center" shouldWrap>
              <Box xcss={filterBarStyle}>
                <Inline space="space.050" alignBlock="center">
                  {FILTER_OPTIONS.map((opt) => (
                    <Button
                      key={opt.key}
                      appearance={filter === opt.key ? 'default' : 'subtle'}
                      isSelected={filter === opt.key}
                      spacing="compact"
                      onClick={() => setFilter(opt.key)}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </Inline>
              </Box>
              <Inline space="space.100" alignBlock="center" shouldWrap>
                {state?.nonCandidateIssueCount > 0 ? (
                  <Button
                    appearance="subtle"
                    spacing="compact"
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
                    spacing="compact"
                    isDisabled={busy}
                    onClick={() => setShowPrivacyModal(true)}
                  >
                    Admin Privacy Cleanup
                  </Button>
                ) : null}
              </Inline>
            </Inline>

            {/* Crisp Candidate Table or Empty State */}
            {candidates.length === 0 ? (
              <Box xcss={emptyCardStyle}>
                <EmptyState
                  header="No hiring candidates in this project yet"
                  description="Try the full structured hiring loop in 1 click without CLI scripts or API tokens. Seeding the fictional demo creates 1 Confluence Job Description and 3 clearly labeled fictional candidates — all 3 start Blocked on Evidence (missing score, 2-point calibration split, and a high-severity bias risk flag). Add the 1 missing score on Priya Nair to walk through the Blocked → Ready for Debrief transition."
                  primaryAction={
                    <Button
                      appearance="primary"
                      isDisabled={busy || !state?.permissions?.canCreate}
                      onClick={() => setShowDemoModal(true)}
                    >
                      Seed Demo Loop (1 JD + 3 Candidates)
                    </Button>
                  }
                />
              </Box>
            ) : filteredCandidates.length === 0 ? (
              <SectionMessage appearance="information" title="No candidates match this filter">
                <Text>Switch back to &quot;All&quot; to inspect every active hiring loop.</Text>
              </SectionMessage>
            ) : (
              <DynamicTable head={tableHead} rows={tableRows} />
            )}
          </>
        ) : null}

        {/* Quiet Trust Footer + Scan Coverage Note */}
        <Box xcss={footerStyle}>
          <Stack space="space.050">
            <Text size="small" color="color.text.subtlest">
              Runs on Atlassian · All kits, feedback, and draft memos stay inside Jira &amp; Confluence · Zero automated hiring decisions.
            </Text>
            {state ? (
              <Text size="small" color="color.text.subtlest">
                Scanned latest {state.scannedIssueCount ?? 0} issue(s) (limit {state.scanLimit || 50}
                {state.scanMayBeTruncated ? ' — more issues exist in Jira' : ''})
                {state.nonCandidateIssueCount > 0
                  ? ` · ${state.nonCandidateIssueCount} non-hiring project issue(s) hidden`
                  : ''}
              </Text>
            ) : null}
          </Stack>
        </Box>

        {/* Confirmation Modal for Zero-CLI Demo Seeding */}
        <ModalTransition>
          {showDemoModal ? (
            <Modal onClose={() => (!busy ? setShowDemoModal(false) : null)} width="medium">
              <ModalHeader>
                <ModalTitle>Seed Fictional Demo Hiring Loop</ModalTitle>
              </ModalHeader>
              <ModalBody>
                <Stack space="space.150">
                  <SectionMessage appearance="information" title="100% Fictional Data — Zero External Calls">
                    <Text>
                      Creates 1 fictional Confluence Job Description (Oakridge Pediatric Clinic) and 3 clearly labeled fictional Jira candidate issues in project {state?.projectKey}:
                    </Text>
                  </SectionMessage>
                  <Text size="small">
                    • Priya Nair (Fictional) — Starts Blocked (3/4 competencies scored, 1 missing score + 2 advisory vague phrases). Add the 4th score in the Feedback tab to flip to Ready for Debrief.
                  </Text>
                  <Text size="small">
                    • Jordan Alvarez (Fictional) — Starts Blocked (2-point interviewer calibration split 2/4 vs 4/4 + 1 missing score + 3 advisory vague flags).
                  </Text>
                  <Text size="small">
                    • Sam Rivera (Fictional) — Starts Blocked (HIGH-severity protected-characteristic bias risk flag + 1 missing score alongside concrete evidence).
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
                  {busy ? 'Creating Demo Loop...' : 'Confirm & Seed Demo Loop'}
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
