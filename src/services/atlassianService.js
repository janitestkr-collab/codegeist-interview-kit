import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

const ISSUE_PROP_KIT = 'interview-loop-kit';
const ISSUE_PROP_MEMO = 'interview-loop-memo';
const ISSUE_PROP_APPROVAL = 'interview-loop-approval';

let activeApi = api;
let activeKvs = kvs;

/**
 * Test hook to inject mocked @forge/api and @forge/kvs clients offline.
 */
export function setAtlassianClientsForTest({ apiClient, kvsClient } = {}) {
  if (apiClient) activeApi = apiClient;
  if (kvsClient) activeKvs = kvsClient;
}

export function resetAtlassianClients() {
  activeApi = api;
  activeKvs = kvs;
}

/**
 * Recursively convert Atlassian Document Format (ADF) JSON into plain text.
 */
export function adfToPlainText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';

  const children = Array.isArray(node.content) ? node.content : [];
  const joined = children.map((child) => adfToPlainText(child)).join(
    node.type === 'paragraph' || node.type === 'heading' ? '' : ''
  );

  if (['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock'].includes(node.type)) {
    return `${joined}\n`;
  }
  return joined;
}

/**
 * Convert plain multi-line text into valid Jira REST API v3 ADF document.
 */
export function textToAdf(text) {
  const lines = String(text || '').split(/\r?\n/);
  const content = [];
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    content.push({
      type: 'paragraph',
      content: [{ type: 'text', text: line }]
    });
  }
  if (content.length === 0) {
    content.push({
      type: 'paragraph',
      content: [{ type: 'text', text: ' ' }]
    });
  }
  return {
    type: 'doc',
    version: 1,
    content
  };
}

/**
 * Fetch Jira issue details (summary, description, project, status).
 */
export async function getJiraIssue(issueKey) {
  const res = await activeApi.asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,project,issuetype,labels,subtasks`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira getIssue(${issueKey}) failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return {
    id: data.id,
    key: data.key,
    summary: data.fields?.summary || issueKey,
    descriptionText: adfToPlainText(data.fields?.description).trim(),
    status: data.fields?.status?.name || 'Unknown',
    projectKey: data.fields?.project?.key || '',
    projectName: data.fields?.project?.name || '',
    issueTypeName: data.fields?.issuetype?.name || 'Task',
    isSubtask: Boolean(data.fields?.issuetype?.subtask),
    labels: data.fields?.labels || [],
    subtasks: (data.fields?.subtasks || []).map((st) => ({
      id: st.id,
      key: st.key,
      summary: st.fields?.summary || '',
      status: st.fields?.status?.name || 'To Do'
    }))
  };
}

/**
 * Fetch all comments on a Jira issue as plain text records.
 */
export async function getJiraIssueComments(issueKey) {
  const res = await activeApi.asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}/comment?maxResults=100`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira getComments(${issueKey}) failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const comments = Array.isArray(data.comments) ? data.comments : [];
  return comments.map((c) => ({
    id: c.id,
    authorName: c.author?.displayName || 'Interviewer',
    authorAccountId: c.author?.accountId || '',
    created: c.created,
    bodyText: adfToPlainText(c.body).trim()
  }));
}

/**
 * Post a comment on a Jira issue using ADF.
 */
export async function addJiraIssueComment(issueKey, text) {
  const res = await activeApi.asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}/comment`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ body: textToAdf(text) })
    }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira addComment(${issueKey}) failed (${res.status}): ${body.slice(0, 300)}`);
  }
  return await res.json();
}

/**
 * Persist a JSON value in Jira issue property (best-effort; stays within 32KB property cap).
 */
async function setJiraIssueProperty(issueKey, propertyKey, value) {
  try {
    const res = await activeApi.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`,
      {
        method: 'PUT',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(value)
      }
    );
    return res.ok;
  } catch (err) {
    console.warn(`setJiraIssueProperty(${issueKey}, ${propertyKey}) warning:`, err.message);
    return false;
  }
}

async function getJiraIssueProperty(issueKey, propertyKey) {
  try {
    const res = await activeApi.asApp().requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const data = await res.json();
    return data?.value || null;
  } catch {
    return null;
  }
}

/**
 * Store and retrieve Interview Kits, Draft Memos, and Human Approvals inside Atlassian
 * (Forge KVS primary + Jira issue property mirror).
 */
export async function saveInterviewKit(issueKey, kit) {
  await activeKvs.set(`kit:${issueKey}`, kit);
  const compactProperty = {
    kitVersion: kit.kitVersion,
    generatedAt: kit.generatedAt,
    roleTitle: kit.roleTitle,
    workplaceSetting: kit.workplaceSetting,
    source: kit.source,
    competencies: kit.competencies.map((c) => ({
      id: c.id,
      name: c.name,
      interviewerRole: c.interviewerRole,
      questionCount: c.questions.length
    }))
  };
  await setJiraIssueProperty(issueKey, ISSUE_PROP_KIT, compactProperty);
  return kit;
}

export async function loadInterviewKit(issueKey) {
  const fromKvs = await activeKvs.get(`kit:${issueKey}`);
  if (fromKvs) return fromKvs;
  const fromProp = await getJiraIssueProperty(issueKey, ISSUE_PROP_KIT);
  // Jira issue property mirror stores a compact summary (<32KB cap).
  // Only return it when it contains complete questions/rubric/doNotAsk fields so UI never crashes on KVS miss.
  if (
    fromProp &&
    Array.isArray(fromProp.competencies) &&
    fromProp.competencies.every((c) => Array.isArray(c.questions) && c.rubric) &&
    Array.isArray(fromProp.doNotAsk)
  ) {
    return fromProp;
  }
  return null;
}

export async function saveDecisionMemo(issueKey, memo) {
  await activeKvs.set(`memo:${issueKey}`, memo);
  const compactMemo = {
    memoVersion: memo.memoVersion,
    generatedAt: memo.generatedAt,
    status: memo.status,
    autoDecisionBlocked: true,
    evidenceReadiness: memo.evidenceReadiness,
    summaryBanner: memo.summaryBanner,
    vagueFlagCount: memo.vagueJudgementFlags.length,
    biasFlagCount: memo.biasRiskFlags.length,
    missingScoreCount: memo.missingScores.length
  };
  await setJiraIssueProperty(issueKey, ISSUE_PROP_MEMO, compactMemo);
  return memo;
}

export async function loadDecisionMemo(issueKey) {
  return await activeKvs.get(`memo:${issueKey}`);
}

export async function saveHumanApproval(issueKey, approval) {
  await activeKvs.set(`approval:${issueKey}`, approval);
  await setJiraIssueProperty(issueKey, ISSUE_PROP_APPROVAL, approval);
  return approval;
}

export async function loadHumanApproval(issueKey) {
  const fromKvs = await activeKvs.get(`approval:${issueKey}`);
  if (fromKvs) return fromKvs;
  return await getJiraIssueProperty(issueKey, ISSUE_PROP_APPROVAL);
}

/**
 * Load immutable append-only human approval audit trail for a Jira issue.
 * Backwards-compatible: if a legacy single approval record already exists without
 * a history array, preserves it as entry #1 without erasing or overwriting existing data.
 */
export async function loadApprovalHistory(issueKey) {
  const stored = await activeKvs.get(`approvalHistory:${issueKey}`);
  if (Array.isArray(stored) && stored.length > 0) {
    return stored;
  }
  const legacy = await loadHumanApproval(issueKey);
  if (legacy && legacy.decision) {
    return [
      {
        entryId: 'legacy-1',
        sequence: 1,
        migratedFromLegacy: true,
        ...legacy
      }
    ];
  }
  return [];
}

/**
 * Append an immutable human decision entry to the issue's approval audit trail,
 * preserving all prior entries and updating the latest-approval pointer.
 */
export async function appendHumanApproval(issueKey, approvalEntry) {
  const existingHistory = await loadApprovalHistory(issueKey);
  const sequence = existingHistory.length + 1;
  const immutableEntry = {
    entryId: `apr-${sequence}-${Date.now()}`,
    sequence,
    ...approvalEntry
  };
  const nextHistory = [...existingHistory, immutableEntry];
  await activeKvs.set(`approvalHistory:${issueKey}`, nextHistory);
  await saveHumanApproval(issueKey, {
    ...immutableEntry,
    historyCount: nextHistory.length
  });
  return {
    approval: immutableEntry,
    history: nextHistory
  };
}

/**
 * Resolve Jira user displayName from accountId using existing read:jira-user scope (asApp).
 */
export async function getJiraUserByAccountId(accountId) {
  if (!accountId || accountId === 'unknown') return null;
  try {
    const res = await activeApi.asApp().requestJira(
      route`/rest/api/3/user?accountId=${String(accountId)}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const user = await res.json();
    return {
      accountId: user.accountId || String(accountId),
      displayName: user.displayName || ''
    };
  } catch (err) {
    console.warn(`getJiraUserByAccountId(${accountId}) warning:`, err.message);
    return null;
  }
}

export async function saveSubtaskAssignments(issueKey, records) {
  await activeKvs.set(`subtasks:${issueKey}`, records);
  return records;
}

export async function loadSubtaskAssignments(issueKey) {
  const fromKvs = await activeKvs.get(`subtasks:${issueKey}`);
  return Array.isArray(fromKvs) ? fromKvs : [];
}

export async function savePublishedPages(issueKey, published) {
  await activeKvs.set(`published:${issueKey}`, published);
  return published;
}

export async function loadPublishedPages(issueKey) {
  const fromKvs = await activeKvs.get(`published:${issueKey}`);
  return fromKvs && typeof fromKvs === 'object' ? fromKvs : {};
}

function buildConfluenceWebPath(page) {
  const webui = page?._links?.webui;
  if (webui) {
    return webui.startsWith('/wiki') ? webui : `/wiki${webui.startsWith('/') ? webui : `/${webui}`}`;
  }
  return `/wiki/pages/viewpage.action?pageId=${page?.id || ''}`;
}

/**
 * Fetch a Confluence page by ID (REST API v2 with storage body).
 */
export async function getConfluencePageById(pageId) {
  const res = await activeApi.asApp().requestConfluence(
    route`/wiki/api/v2/pages/${pageId}?body-format=storage`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Confluence getPage(${pageId}) failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const page = await res.json();
  return {
    id: String(page.id),
    title: page.title || `Page ${pageId}`,
    spaceId: page.spaceId ? String(page.spaceId) : '',
    versionNumber: Number(page.version?.number || 1),
    webUrlPath: buildConfluenceWebPath(page),
    bodyStorage: page.body?.storage?.value || ''
  };
}

/**
 * List recent Confluence pages (REST API v2) and optionally find one matching a title.
 */
export async function listConfluencePages(limit = 25) {
  const res = await activeApi.asApp().requestConfluence(
    route`/wiki/api/v2/pages?limit=${limit}&sort=-modified-date`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Confluence listPages failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.results || []).map((p) => ({
    id: String(p.id),
    title: p.title,
    spaceId: p.spaceId ? String(p.spaceId) : ''
  }));
}

export async function findConfluencePageByTitle(titleQuery) {
  const pages = await listConfluencePages(50);
  const q = String(titleQuery || '').trim().toLowerCase();
  const exact = pages.find((p) => p.title.toLowerCase() === q);
  const partial = exact || pages.find((p) => p.title.toLowerCase().includes(q));
  if (!partial) {
    throw new Error(`No Confluence page found matching title "${titleQuery}".`);
  }
  return await getConfluencePageById(partial.id);
}

export async function listConfluenceSpaces() {
  const res = await activeApi.asApp().requestConfluence(
    route`/wiki/api/v2/spaces?limit=25`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Confluence listSpaces failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.results || []).map((s) => ({
    id: String(s.id),
    key: s.key,
    name: s.name,
    type: s.type
  }));
}

export async function createConfluencePage({ spaceId, title, htmlBody }) {
  const res = await activeApi.asApp().requestConfluence(
    route`/wiki/api/v2/pages`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        spaceId: String(spaceId),
        status: 'current',
        title,
        body: {
          representation: 'storage',
          value: htmlBody
        }
      })
    }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Confluence createPage failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const page = await res.json();
  return {
    id: String(page.id),
    title: page.title,
    spaceId: String(page.spaceId),
    versionNumber: Number(page.version?.number || 1),
    webUrlPath: buildConfluenceWebPath(page)
  };
}

export async function updateConfluencePage({ pageId, spaceId, title, htmlBody, versionNumber, versionMessage = '' }) {
  const res = await activeApi.asApp().requestConfluence(
    route`/wiki/api/v2/pages/${String(pageId)}`,
    {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        id: String(pageId),
        status: 'current',
        title,
        spaceId: String(spaceId),
        body: {
          representation: 'storage',
          value: htmlBody
        },
        version: {
          number: Number(versionNumber),
          message: versionMessage || 'Updated by Interview Loop Kit'
        }
      })
    }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Confluence updatePage(${pageId}) failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const page = await res.json();
  return {
    id: String(page.id),
    title: page.title,
    spaceId: String(page.spaceId),
    versionNumber: Number(page.version?.number || versionNumber),
    webUrlPath: buildConfluenceWebPath(page)
  };
}

/**
 * Create a Confluence page, or update the existing page in-place if the same pageId or
 * identical title in the same space already exists (idempotent publishing).
 */
export async function upsertConfluencePage({ spaceId, title, htmlBody, existingPageId = null, versionMessage = '' }) {
  let targetExisting = null;

  if (existingPageId) {
    try {
      targetExisting = await getConfluencePageById(existingPageId);
    } catch {
      targetExisting = null;
    }
  }

  if (!targetExisting) {
    try {
      const recentPages = await listConfluencePages(50);
      const match = recentPages.find(
        (p) => p.title.toLowerCase() === String(title).toLowerCase() && (!spaceId || p.spaceId === String(spaceId))
      );
      if (match) {
        targetExisting = await getConfluencePageById(match.id);
      }
    } catch {
      targetExisting = null;
    }
  }

  if (targetExisting) {
    const updated = await updateConfluencePage({
      pageId: targetExisting.id,
      spaceId: targetExisting.spaceId || String(spaceId),
      title,
      htmlBody,
      versionNumber: (targetExisting.versionNumber || 1) + 1,
      versionMessage
    });
    return { ...updated, created: false, updated: true };
  }

  const created = await createConfluencePage({ spaceId, title, htmlBody });
  return { ...created, created: true, updated: false };
}

export async function listJiraProjects() {
  const res = await activeApi.asApp().requestJira(
    route`/rest/api/3/project/search?maxResults=50`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira listProjects failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.values || []).map((p) => ({
    id: p.id,
    key: p.key,
    name: p.name,
    projectTypeKey: p.projectTypeKey
  }));
}

export async function getProjectIssueTypes(projectKey) {
  const res = await activeApi.asApp().requestJira(
    route`/rest/api/3/project/${projectKey}`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira getProject(${projectKey}) failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.issueTypes || []).map((t) => ({ id: t.id, name: t.name, subtask: Boolean(t.subtask) }));
}

export async function searchJiraIssues(jql, { maxResults = 25 } = {}) {
  const res = await activeApi.asApp().requestJira(
    route`/rest/api/3/search/jql`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        jql,
        maxResults,
        fields: ['summary', 'status', 'labels', 'issuetype', 'updated']
      })
    }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira searchIssues failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.issues || []).map((i) => ({
    id: i.id,
    key: i.key,
    summary: i.fields?.summary || '',
    status: i.fields?.status?.name || 'Unknown',
    issueTypeName: i.fields?.issuetype?.name || 'Task',
    isSubtask: Boolean(i.fields?.issuetype?.subtask),
    updated: i.fields?.updated || '',
    labels: i.fields?.labels || []
  }));
}

export async function createJiraIssue({ projectKey, issueTypeId, summary, descriptionText, labels = [], parentKey = null }) {
  const fields = {
    project: { key: projectKey },
    issuetype: { id: issueTypeId },
    summary,
    description: textToAdf(descriptionText),
    labels
  };
  if (parentKey) {
    fields.parent = { key: parentKey };
  }
  const res = await activeApi.asApp().requestJira(
    route`/rest/api/3/issue`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fields })
    }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira createIssue failed (${res.status}): ${body.slice(0, 300)}`);
  }
  return await res.json();
}

export async function linkJiraIssues({ inwardIssueKey, outwardIssueKey, linkTypeName = 'Relates' }) {
  try {
    const res = await activeApi.asApp().requestJira(
      route`/rest/api/3/issueLink`,
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          type: { name: linkTypeName },
          inwardIssue: { key: inwardIssueKey },
          outwardIssue: { key: outwardIssueKey }
        })
      }
    );
    return res.ok;
  } catch (err) {
    console.warn(`linkJiraIssues(${inwardIssueKey} -> ${outwardIssueKey}) warning:`, err.message);
    return false;
  }
}
