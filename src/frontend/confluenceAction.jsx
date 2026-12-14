import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  Checkbox,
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
  Text,
  Textfield,
  useProductContext,
  xcss
} from '@forge/react';
import { invoke, router, view } from '@forge/bridge';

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

const footerStyle = xcss({
  paddingBlockStart: 'space.150',
  borderTopStyle: 'solid',
  borderTopWidth: 'border.width',
  borderTopColor: 'color.border'
});

const ConfluenceActionApp = () => {
  const productContext = useProductContext();
  const [state, setState] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState(null);
  const [createdResult, setCreatedResult] = useState(null);

  const [selectedProject, setSelectedProject] = useState(null);
  const [candidateName, setCandidateName] = useState('');
  const [roleTitle, setRoleTitle] = useState('');
  const [createSubtasks, setCreateSubtasks] = useState(true);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await invoke('getConfluenceActionState');
        if (!active) return;
        if (!res?.ok) {
          setErrorMsg(res?.error || 'Could not load Confluence job description details.');
        } else {
          setState(res);
          if (res.projects?.length > 0) {
            const preferred =
              res.projects.find((p) => /hire|recruit|hr|people/i.test(`${p.key} ${p.name}`)) ||
              res.projects[0];
            setSelectedProject({ label: `${preferred.name} (${preferred.key})`, value: preferred.key });
          }
          if (res.preview?.roleTitle) {
            setRoleTitle(res.preview.roleTitle);
          }
        }
      } catch (err) {
        if (active) setErrorMsg(err?.message || 'Error contacting Forge resolver.');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => {
      active = false;
    };
  }, []);

  const handleCreate = async () => {
    if (!selectedProject?.value) {
      setErrorMsg('Please select a target Jira project.');
      return;
    }
    if (!candidateName.trim()) {
      setErrorMsg('Please enter a candidate name.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await invoke('createCandidateFromJd', {
        confluencePageId: state?.page?.id || '',
        projectKey: selectedProject.value,
        candidateName: candidateName.trim(),
        roleTitle: roleTitle.trim(),
        createSubtasks
      });
      if (!res?.ok) {
        setErrorMsg(res?.error || 'Could not create Jira candidate issue.');
      } else {
        setCreatedResult(res);
      }
    } catch (err) {
      setErrorMsg(err?.message || 'Error creating Jira candidate issue.');
    } finally {
      setBusy(false);
    }
  };

  const openCreatedIssue = () => {
    if (!createdResult?.issueKey) return;
    const base = (productContext?.siteUrl || '').replace(/\/+$/, '');
    const targetUrl = base ? `${base}/browse/${createdResult.issueKey}` : `/browse/${createdResult.issueKey}`;
    router.open(targetUrl);
  };

  if (loading) {
    return (
      <Box padding="space.250">
        <Inline space="space.100" alignBlock="center">
          <Spinner size="medium" />
          <Text color="color.text.subtle">Reading Confluence job description and Jira projects...</Text>
        </Inline>
      </Box>
    );
  }

  const projectOptions = (state?.projects || []).map((p) => ({
    label: `${p.name} (${p.key})`,
    value: p.key
  }));

  return (
    <Box padding="space.250">
      <Stack space="space.200">
        {/* Clean Open Header */}
        <Stack space="space.050">
          <Heading size="medium">Start Hiring Loop in Jira</Heading>
          <Text size="small" color="color.text.subtle">
            Create a Jira candidate issue linked to this job description with a pre-built structured interview kit (4 competencies, STAR questions, 1–4 rubric, and Do-Not-Ask guardrails).
          </Text>
        </Stack>

        {errorMsg ? (
          <SectionMessage appearance="error" title="Action could not be completed">
            <Text>{errorMsg}</Text>
          </SectionMessage>
        ) : null}

        {createdResult ? (
          <Stack space="space.150">
            <SectionMessage appearance="success" title={`Hiring Loop Created: ${createdResult.issueKey}`}>
              <Stack space="space.075">
                <Text weight="medium">{createdResult.summary}</Text>
                <Text size="small" color="color.text.subtle">
                  Linked Confluence JD Page ID {state?.page?.id || ''} ({createdResult.competencyCount} competencies detected; full kit auto-initializes in Jira storage when opened)
                  {createdResult.subtasksCreated > 0
                    ? ` and ${createdResult.subtasksCreated} role-based interview task(s) created.`
                    : '.'}
                </Text>
              </Stack>
            </SectionMessage>
            {Array.isArray(createdResult.linkWarnings) && createdResult.linkWarnings.length > 0 ? (
              <SectionMessage appearance="warning" title="Some Interview Tasks Were Created Without Auto-Linking">
                <List type="unordered">
                  {createdResult.linkWarnings.map((warning, idx) => (
                    <ListItem key={idx}>{warning}</ListItem>
                  ))}
                </List>
              </SectionMessage>
            ) : null}
            <Inline space="space.100" shouldWrap>
              <Button appearance="primary" onClick={openCreatedIssue}>
                Open {createdResult.issueKey} in Jira
              </Button>
              <Button
                appearance="default"
                onClick={() => {
                  setCreatedResult(null);
                  setCandidateName('');
                }}
              >
                Add Another Candidate
              </Button>
              <Button appearance="subtle" onClick={() => view.close()}>
                Close
              </Button>
            </Inline>
          </Stack>
        ) : (
          <Stack space="space.200">
            {/* Calm Monochrome JD Summary */}
            {state?.page ? (
              <Box xcss={subtleBoxStyle}>
                <Stack space="space.100">
                  <Inline spread="space-between" alignBlock="center" shouldWrap>
                    <Text weight="semibold">{state.page.title}</Text>
                    {state.preview?.workplaceSetting ? (
                      <Lozenge appearance="default">{state.preview.workplaceSetting}</Lozenge>
                    ) : null}
                  </Inline>
                  <Text size="small" color="color.text.subtle">
                    Source Page ID {state.page.id} · Competencies to be generated:
                  </Text>
                  <List type="unordered">
                    {(state.preview?.competencies || []).map((c) => (
                      <ListItem key={c.id}>
                        {c.name} (Suggested owner: {c.interviewerRole})
                      </ListItem>
                    ))}
                  </List>
                </Stack>
              </Box>
            ) : null}

            {/* Clean Hairline Form */}
            <Box xcss={cardStyle}>
              <Stack space="space.150">
                <Box>
                  <Label labelFor="jira-project-select">Target Jira Project</Label>
                  <Select
                    inputId="jira-project-select"
                    options={projectOptions}
                    value={selectedProject}
                    onChange={(opt) => setSelectedProject(opt)}
                    placeholder="Select a Jira project..."
                  />
                </Box>

                <Box>
                  <Label labelFor="candidate-name-input">Candidate Name</Label>
                  <Textfield
                    id="candidate-name-input"
                    value={candidateName}
                    onChange={(e) => setCandidateName(e.target.value)}
                    placeholder="e.g. Alex Kim"
                  />
                </Box>

                <Box>
                  <Label labelFor="role-title-input">Role Title</Label>
                  <Textfield
                    id="role-title-input"
                    value={roleTitle}
                    onChange={(e) => setRoleTitle(e.target.value)}
                    placeholder="e.g. Clinic Operations & Family Care Coordinator"
                  />
                  <HelperMessage>
                    Links Confluence Page ID {state?.page?.id || ''} directly in the Jira candidate issue description.
                  </HelperMessage>
                </Box>

                <Checkbox
                  id="create-subtasks-checkbox"
                  label="Also create 4 role-based interview sub-tasks in Jira right away (Jira Assignee left for your team)"
                  isChecked={createSubtasks}
                  onChange={(e) => setCreateSubtasks(Boolean(e?.target?.checked))}
                />

                <Inline space="space.100" shouldWrap>
                  <Button appearance="primary" isDisabled={busy} onClick={handleCreate}>
                    {busy ? 'Creating Hiring Loop...' : 'Create Jira Candidate Issue'}
                  </Button>
                  <Button appearance="subtle" isDisabled={busy} onClick={() => view.close()}>
                    Cancel
                  </Button>
                </Inline>
              </Stack>
            </Box>
          </Stack>
        )}

        {/* Quiet Human-in-the-Loop Footer */}
        <Box xcss={footerStyle}>
          <Text size="small" color="color.text.subtlest">
            Draft kits only — Interview Loop Kit never recommends Hire/No-Hire. Data stays in Atlassian.
          </Text>
        </Box>
      </Stack>
    </Box>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <ConfluenceActionApp />
  </React.StrictMode>
);
