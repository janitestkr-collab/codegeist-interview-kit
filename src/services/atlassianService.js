import crypto from 'node:crypto';
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';

const ISSUE_PROP_KIT = 'interview-loop-kit';
const ISSUE_PROP_MEMO = 'interview-loop-memo';
const ISSUE_PROP_APPROVAL = 'interview-loop-approval';

const MAX_COMMENT_PAGES = 5;
const COMMENTS_PAGE_SIZE = 100;
const MAX_ALLOCATION_RETRIES = 8;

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

function getUserApiClient() {
  if (typeof activeApi?.asUser === 'function') {
    return activeApi.asUser();
  }
  throw new Error('Authenticated user context (api.asUser) is required for this operation.');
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
  const joined = children.map((child) => adfToPlainText(child)).join('');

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

// ============================================================================
// Caller Identity & Permission Verification (asUser — zero new scopes)
// ============================================================================

/**
 * Resolve the authenticated Jira caller via /rest/api/3/myself (asUser).
 */
export async function getCurrentJiraUser() {
  try {
    const res = await getUserApiClient().requestJira(
      route`/rest/api/3/myself`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const user = await res.json();
    if (!user?.accountId) return null;
    return {
      accountId: String(user.accountId),
      displayName: String(user.displayName || '')
    };
  } catch {
    return null;
  }
}

/**
 * Fallback lookup of Jira user displayName by accountId (asUser, read:jira-user).
 */
export async function getJiraUserByAccountId(accountId) {
  if (!accountId || accountId === 'unknown') return null;
  try {
    const res = await getUserApiClient().requestJira(
      route`/rest/api/3/user?accountId=${String(accountId)}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return null;
    const user = await res.json();
    return {
      accountId: user.accountId || String(accountId),
      displayName: user.displayName || ''
    };
  } catch {
    return null;
  }
}

function parseMyPermissionsResponse(data) {
  const perms = data?.permissions || {};
  const has = (key) => Boolean(perms[key]?.havePermission);
  const canBrowse = has('BROWSE_PROJECTS');
  const canComment = has('ADD_COMMENTS');
  const canEdit = has('EDIT_ISSUES');
  const canCreate = has('CREATE_ISSUES');
  const canTransition = has('TRANSITION_ISSUES');
  const canAdminister = has('ADMINISTER_PROJECTS');
  const canLink = has('LINK_ISSUES');
  return {
    canBrowse,
    canComment,
    canEdit,
    canCreate,
    canTransition,
    canAdminister,
    canLink,
    // Hiring approval requires authenticated edit + transition (or project admin) permission on the issue
    canApproveHiring: canBrowse && canEdit && (canTransition || canAdminister)
  };
}

const DENIED_PERMISSIONS = Object.freeze({
  canBrowse: false,
  canComment: false,
  canEdit: false,
  canCreate: false,
  canTransition: false,
  canAdminister: false,
  canLink: false,
  canApproveHiring: false
});

/**
 * Check invoking user's live Jira permissions on a specific issue via /rest/api/3/mypermissions (asUser).
 * Fails CLOSED (all false) on non-2xx responses.
 */
export async function getUserIssuePermissions(issueKey) {
  if (!issueKey) return { ...DENIED_PERMISSIONS };
  try {
    const permList = 'BROWSE_PROJECTS,ADD_COMMENTS,EDIT_ISSUES,CREATE_ISSUES,TRANSITION_ISSUES,ADMINISTER_PROJECTS,LINK_ISSUES';
    const res = await getUserApiClient().requestJira(
      route`/rest/api/3/mypermissions?issueKey=${String(issueKey)}&permissions=${permList}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return { ...DENIED_PERMISSIONS };
    const data = await res.json();
    return parseMyPermissionsResponse(data);
  } catch {
    return { ...DENIED_PERMISSIONS };
  }
}

/**
 * Check invoking user's live Jira permissions on a specific project via /rest/api/3/mypermissions (asUser).
 * Fails CLOSED (all false) on non-2xx responses.
 */
export async function getUserProjectPermissions(projectKey) {
  if (!projectKey) return { ...DENIED_PERMISSIONS };
  try {
    const permList = 'BROWSE_PROJECTS,ADD_COMMENTS,EDIT_ISSUES,CREATE_ISSUES,TRANSITION_ISSUES,ADMINISTER_PROJECTS,LINK_ISSUES';
    const res = await getUserApiClient().requestJira(
      route`/rest/api/3/mypermissions?projectKey=${String(projectKey)}&permissions=${permList}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) return { ...DENIED_PERMISSIONS };
    const data = await res.json();
    return parseMyPermissionsResponse(data);
  } catch {
    return { ...DENIED_PERMISSIONS };
  }
}

// ============================================================================
// Jira REST API v3 (All executed asUser so Jira enforces caller access controls)
// ============================================================================

/**
 * Fetch Jira issue details as the invoking user.
 */
export async function getJiraIssue(issueKey) {
  const res = await getUserApiClient().requestJira(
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
 * Fetch ALL comments on a Jira issue with pagination (up to 500 comments across 5 pages).
 * Returns { comments, total, truncated } so callers can detect incomplete comment history.
 */
export async function getJiraIssueCommentsPaginated(issueKey) {
  const all = [];
  let startAt = 0;
  let total = 0;

  for (let page = 0; page < MAX_COMMENT_PAGES; page += 1) {
    const res = await getUserApiClient().requestJira(
      route`/rest/api/3/issue/${issueKey}/comment?startAt=${startAt}&maxResults=${COMMENTS_PAGE_SIZE}`,
      { headers: { Accept: 'application/json' } }
    );
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Jira getComments(${issueKey}) failed (${res.status}): ${body.slice(0, 300)}`);
    }
    const data = await res.json();
    const batch = Array.isArray(data.comments) ? data.comments : [];
    total = Number.isFinite(data.total) ? Number(data.total) : startAt + batch.length;

    for (const c of batch) {
      all.push({
        id: String(c.id),
        authorName: c.author?.displayName || 'Interviewer',
        authorAccountId: c.author?.accountId || '',
        created: c.created || '',
        updated: c.updated || c.created || '',
        bodyText: adfToPlainText(c.body).trim()
      });
    }

    startAt += batch.length;
    if (batch.length === 0 || all.length >= total) {
      break;
    }
  }

  return {
    comments: all,
    total,
    truncated: total > all.length
  };
}

/**
 * Convenience wrapper returning the paginated comments array.
 */
export async function getJiraIssueComments(issueKey) {
  const { comments } = await getJiraIssueCommentsPaginated(issueKey);
  return comments;
}

/**
 * Post a comment on a Jira issue as the invoking user using ADF.
 */
export async function addJiraIssueComment(issueKey, text) {
  const res = await getUserApiClient().requestJira(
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
 * Persist a non-PII JSON status mirror in Jira issue property and report exact success/failure.
 */
async function setJiraIssueProperty(issueKey, propertyKey, value) {
  try {
    const res = await getUserApiClient().requestJira(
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
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: body.slice(0, 200) };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function getJiraIssueProperty(issueKey, propertyKey) {
  try {
    const res = await getUserApiClient().requestJira(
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

// ============================================================================
// Forge KVS Persistence + Zero-PII Issue Property Mirrors + Atomic Audit Trail
// ============================================================================

export async function saveInterviewKit(issueKey, kit) {
  await activeKvs.set(`kit:${issueKey}`, kit);
  // Minimal non-PII status mirror ONLY (zero JD excerpts or personal data)
  const minimalProperty = {
    schemaVersion: 2,
    kitVersion: kit.kitVersion,
    generatedAt: kit.generatedAt,
    workplaceSetting: kit.workplaceSetting,
    sourceType: kit.source?.type || 'jira-description',
    sourceRef: kit.source?.ref || issueKey,
    competencyCount: (kit.competencies || []).length,
    customCompetencyCount: kit.customCompetencyCount || 0
  };
  const mirrorStatus = await setJiraIssueProperty(issueKey, ISSUE_PROP_KIT, minimalProperty);
  return { kit, mirrorStatus };
}

export async function loadInterviewKit(issueKey) {
  const fromKvs = await activeKvs.get(`kit:${issueKey}`);
  return fromKvs || null;
}

export async function saveDecisionMemo(issueKey, memo) {
  await activeKvs.set(`memo:${issueKey}`, memo);
  // Minimal non-PII status/count mirror ONLY (zero quotes or bias excerpts)
  const minimalMemo = {
    schemaVersion: 2,
    memoVersion: memo.memoVersion,
    generatedAt: memo.generatedAt,
    status: memo.status,
    autoDecisionBlocked: true,
    evidenceReadiness: memo.evidenceReadiness,
    evidenceFingerprint: memo.evidenceFingerprint || null,
    commentsTruncated: Boolean(memo.commentsTruncated),
    vagueFlagCount: (memo.vagueJudgementFlags || []).length,
    biasFlagCount: (memo.biasRiskFlags || []).length,
    missingScoreCount: (memo.missingScores || []).length,
    calibrationGapCount: (memo.calibrationGaps || []).length
  };
  const mirrorStatus = await setJiraIssueProperty(issueKey, ISSUE_PROP_MEMO, minimalMemo);
  return { memo, mirrorStatus };
}

export async function loadDecisionMemo(issueKey) {
  return (await activeKvs.get(`memo:${issueKey}`)) || null;
}

function isKeyExistsConflict(err) {
  const msg = String(err?.message || err?.code || '');
  return (
    err?.code === 'KEY_ALREADY_EXISTS' ||
    err?.code === 'CONFLICT' ||
    err?.responseDetails?.status === 409 ||
    /already\s+exists|fail_if_exists|conflict/i.test(msg)
  );
}

/**
 * Query all atomic per-entry KVS records under `approval-entry:<issueKey>:`
 * (paginating cursor if needed).
 */
async function queryAtomicApprovalEntries(issueKey) {
  if (typeof activeKvs?.query !== 'function') {
    return [];
  }
  const prefix = `approval-entry:${issueKey}:`;
  const results = [];
  let cursor = null;

  for (let page = 0; page < 20; page += 1) {
    let qb = activeKvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(50);
    if (cursor) {
      qb = qb.cursor(cursor);
    }
    const batch = await qb.getMany();
    for (const item of batch?.results || []) {
      if (item?.value && typeof item.value === 'object') {
        results.push(item.value);
      }
    }
    if (!batch?.nextCursor) break;
    cursor = batch.nextCursor;
  }
  return results;
}

/**
 * Load verified, append-only human approval audit trail strictly from Forge KVS.
 * Combines:
 *   1. Atomic per-entry keys (`approval-entry:<issueKey>:00000N`)
 *   2. Legacy KVS array (`approvalHistory:<issueKey>`) if present (zero data loss)
 *   3. Legacy single KVS pointer (`approval:<issueKey>`) if present and not already in list
 *
 * NEVER promotes an editable Jira issue property into the verified audit trail.
 */
export async function loadApprovalHistory(issueKey) {
  const [atomicEntries, legacyArray, legacySingle] = await Promise.all([
    queryAtomicApprovalEntries(issueKey),
    activeKvs.get(`approvalHistory:${issueKey}`),
    activeKvs.get(`approval:${issueKey}`)
  ]);

  const byId = new Map();
  const addEntry = (raw, fallbackSeq) => {
    if (!raw || !raw.decision) return;
    const seq = Number(raw.sequence) || fallbackSeq;
    const entryId = raw.entryId || `legacy-${seq}-${raw.approvedAt || 'unknown'}`;
    if (!byId.has(entryId)) {
      byId.set(entryId, {
        ...raw,
        entryId,
        sequence: seq,
        trustLevel: raw.trustLevel || 'VERIFIED_KVS_AUDIT'
      });
    }
  };

  if (Array.isArray(legacyArray)) {
    legacyArray.forEach((entry, idx) => addEntry(entry, idx + 1));
  }
  if (legacySingle && legacySingle.decision) {
    // Only add legacy single KVS record if no identical entryId already loaded
    const existsAlready =
      (legacySingle.entryId && byId.has(legacySingle.entryId)) ||
      [...byId.values()].some(
        (e) => e.approvedAt === legacySingle.approvedAt && e.decision === legacySingle.decision
      );
    if (!existsAlready) {
      addEntry({ ...legacySingle, migratedFromLegacyKvs: true }, 1);
    }
  }
  for (const entry of atomicEntries) {
    addEntry(entry, byId.size + 1);
  }

  return [...byId.values()].sort((a, b) => {
    if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    return String(a.approvedAt || '').localeCompare(String(b.approvedAt || ''));
  });
}

/**
 * Load the latest verified KVS approval (self-healing: prefers highest-sequence entry from
 * atomic audit history if `approval:<issueKey>` ever lags behind a partial failure).
 */
export async function loadHumanApproval(issueKey) {
  const history = await loadApprovalHistory(issueKey);
  if (history.length > 0) {
    return history[history.length - 1];
  }
  return null;
}

/**
 * Read any legacy Jira issue-property approval mirror when KVS has no verified record.
 * Returned explicitly tagged UNVERIFIED_LEGACY_REFERENCE — never treated as authoritative.
 */
export async function loadLegacyUnverifiedApproval(issueKey) {
  const prop = await getJiraIssueProperty(issueKey, ISSUE_PROP_APPROVAL);
  if (!prop || !prop.decision) return null;
  return {
    ...prop,
    trustLevel: 'UNVERIFIED_LEGACY_REFERENCE',
    source: 'legacy-jira-property'
  };
}

/**
 * Atomically append a new human hiring decision to Forge KVS using:
 * 1. Idempotency key (`approval-idem:<issueKey>:<idempotencyKey>`) so retries never duplicate.
 * 2. Per-entry immutable key (`approval-entry:<issueKey>:00000N`) with `keyPolicy: 'FAIL_IF_EXISTS'`
 *    retry loop so concurrent approvals NEVER overwrite each other.
 * 3. `kvs.transact()` to commit latest pointer + idempotency receipt atomically.
 * 4. Minimal zero-PII Jira issue property mirror (no real name, no rationale text), reporting mirror status.
 */
export async function appendHumanApproval(issueKey, approvalEntry, { idempotencyKey = '' } = {}) {
  const normalizedIdem = String(idempotencyKey || '').trim() || crypto.randomUUID();
  const idemKey = `approval-idem:${issueKey}:${normalizedIdem}`;

  // 1. Check idempotency receipt first — safe retry returns the exact prior entry
  const existingReceipt = await activeKvs.get(idemKey);
  if (existingReceipt?.entryKey) {
    const existingEntry = await activeKvs.get(existingReceipt.entryKey);
    if (existingEntry) {
      const history = await loadApprovalHistory(issueKey);
      return {
        approval: existingEntry,
        history,
        idempotentReplay: true,
        mirrorStatus: { ok: true, skippedReplay: true }
      };
    }
  }

  // 1b. Preserve any pre-atomic legacy single KVS record (`approval:<issueKey>`) into an immutable
  //     `approval-entry:<issueKey>:000001` slot BEFORE overwriting the `approval:<issueKey>` pointer.
  const preExistingSingle = await activeKvs.get(`approval:${issueKey}`);
  if (preExistingSingle && preExistingSingle.decision) {
    const legacySeq = Number(preExistingSingle.sequence) || 1;
    const legacyKey = `approval-entry:${issueKey}:${String(legacySeq).padStart(6, '0')}`;
    const alreadyMigrated = await activeKvs.get(legacyKey);
    if (!alreadyMigrated) {
      const preservedLegacy = {
        entryId: preExistingSingle.entryId || `legacy-${legacySeq}-${preExistingSingle.approvedAt || 'unknown'}`,
        sequence: legacySeq,
        trustLevel: preExistingSingle.trustLevel || 'VERIFIED_KVS_AUDIT',
        migratedFromLegacyKvs: true,
        ...preExistingSingle
      };
      try {
        await activeKvs.set(legacyKey, preservedLegacy, { keyPolicy: 'FAIL_IF_EXISTS' });
      } catch (err) {
        if (!isKeyExistsConflict(err)) {
          throw err;
        }
      }
    }
  }

  // 2. Claim the next monotonic sequence slot atomically with FAIL_IF_EXISTS
  let claimedEntry = null;
  let claimedKey = null;

  for (let attempt = 0; attempt < MAX_ALLOCATION_RETRIES; attempt += 1) {
    const currentHistory = await loadApprovalHistory(issueKey);
    const maxSeq = currentHistory.reduce((m, e) => Math.max(m, Number(e.sequence) || 0), 0);
    const nextSeq = maxSeq + 1;
    const entryKey = `approval-entry:${issueKey}:${String(nextSeq).padStart(6, '0')}`;
    const candidateEntry = {
      entryId: `apr-${nextSeq}-${crypto.randomUUID().slice(0, 8)}`,
      sequence: nextSeq,
      idempotencyKey: normalizedIdem,
      trustLevel: 'VERIFIED_KVS_AUDIT',
      ...approvalEntry
    };

    try {
      await activeKvs.set(entryKey, candidateEntry, { keyPolicy: 'FAIL_IF_EXISTS' });
      claimedEntry = candidateEntry;
      claimedKey = entryKey;
      break;
    } catch (err) {
      if (isKeyExistsConflict(err)) {
        // Concurrent writer claimed this sequence number; loop and claim next sequence
        continue;
      }
      throw err;
    }
  }

  if (!claimedEntry || !claimedKey) {
    throw new Error('Could not allocate an atomic approval sequence slot after maximum retries due to high concurrency.');
  }

  // 3. Commit idempotency receipt and monotonic latest-approval pointer atomically
  let pointerCommitWarning = null;
  try {
    const currentLatest = await activeKvs.get(`approval:${issueKey}`);
    const shouldUpdateLatest = !currentLatest || claimedEntry.sequence >= (Number(currentLatest.sequence) || 0);
    const receipt = {
      entryKey: claimedKey,
      entryId: claimedEntry.entryId,
      sequence: claimedEntry.sequence,
      committedAt: new Date().toISOString()
    };

    if (typeof activeKvs.transact === 'function') {
      const tx = activeKvs.transact().set(idemKey, receipt);
      if (shouldUpdateLatest) {
        tx.set(`approval:${issueKey}`, claimedEntry);
      }
      await tx.execute();
    } else {
      await activeKvs.set(idemKey, receipt);
      if (shouldUpdateLatest) {
        await activeKvs.set(`approval:${issueKey}`, claimedEntry);
      }
    }
  } catch (err) {
    // Entry is already durably committed under approval-entry:<issueKey>:NNNNNN;
    // loadApprovalHistory / loadHumanApproval self-heal by scanning atomic entries.
    pointerCommitWarning = `Latest pointer sync warning (entry durably saved): ${err.message}`;
  }

  const finalHistory = await loadApprovalHistory(issueKey);
  const latestEntry = finalHistory[finalHistory.length - 1] || claimedEntry;

  // 4. Minimal ZERO-PII Jira issue property mirror (accountId + decision + fingerprint only; NO real name, NO rationale)
  const minimalMirror = {
    schemaVersion: 2,
    entryId: latestEntry.entryId,
    sequence: latestEntry.sequence,
    decision: latestEntry.decision,
    approverAccountId: latestEntry.approverAccountId || latestEntry.reviewerAccountId,
    approvedAt: latestEntry.approvedAt,
    approvedMemoFingerprint: latestEntry.approvedMemoFingerprint || null,
    flagsExplicitlyAcknowledged: Boolean(latestEntry.flagsExplicitlyAcknowledged),
    historyCount: finalHistory.length
  };
  const mirrorStatus = await setJiraIssueProperty(issueKey, ISSUE_PROP_APPROVAL, minimalMirror);

  return {
    approval: claimedEntry,
    history: finalHistory,
    idempotentReplay: false,
    pointerCommitWarning,
    mirrorStatus
  };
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

// ============================================================================
// Confluence REST API v2 (All executed asUser so Confluence enforces permissions)
// ============================================================================

function buildConfluenceWebPath(page) {
  const webui = page?._links?.webui;
  if (webui) {
    return webui.startsWith('/wiki') ? webui : `/wiki${webui.startsWith('/') ? webui : `/${webui}`}`;
  }
  return `/wiki/pages/viewpage.action?pageId=${page?.id || ''}`;
}

export async function getConfluencePageById(pageId) {
  const res = await getUserApiClient().requestConfluence(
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

export async function listConfluencePages(limit = 25) {
  const res = await getUserApiClient().requestConfluence(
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
  const res = await getUserApiClient().requestConfluence(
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
  const res = await getUserApiClient().requestConfluence(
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
    const err = new Error(`Confluence createPage failed (${res.status}): ${body.slice(0, 300)}`);
    err.status = res.status;
    throw err;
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
  const res = await getUserApiClient().requestConfluence(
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
 * Safe Confluence publishing that NEVER overwrites unrelated manual pages and NEVER ignores
 * a user's changed space selection:
 * - Updates an existing page ONLY if `existingPageId` matches a previously published app page
 *   in the EXACT SAME `spaceId` AND contains `expectedOwnershipMarker` in its body.
 * - Otherwise creates a new page in `spaceId` (appending a timestamp suffix if a manual page
 *   already holds that title in the space).
 */
export async function publishAppOwnedConfluencePage({
  spaceId,
  title,
  htmlBody,
  existingPageId = null,
  expectedOwnershipMarker = '',
  versionMessage = ''
}) {
  const targetSpaceId = String(spaceId || '').trim();
  if (!targetSpaceId) {
    throw new Error('An explicit target Confluence space must be selected before publishing.');
  }

  if (existingPageId && expectedOwnershipMarker) {
    try {
      const existing = await getConfluencePageById(existingPageId);
      const sameSpace = String(existing.spaceId) === targetSpaceId;
      const ownedByThisIssue = String(existing.bodyStorage || '').includes(expectedOwnershipMarker);
      if (sameSpace && ownedByThisIssue) {
        const updated = await updateConfluencePage({
          pageId: existing.id,
          spaceId: targetSpaceId,
          title,
          htmlBody,
          versionNumber: (existing.versionNumber || 1) + 1,
          versionMessage
        });
        return { ...updated, created: false, updated: true };
      }
    } catch {
      // Existing page missing, deleted, or caller cannot view it -> fall through to create new
    }
  }

  try {
    const created = await createConfluencePage({ spaceId: targetSpaceId, title, htmlBody });
    return { ...created, created: true, updated: false };
  } catch (err) {
    // If an unrelated manual page already holds the exact same title in this space,
    // never overwrite it — create a disambiguated page title instead.
    if (err.status === 400 || /already\s+exists|title/i.test(err.message)) {
      const suffix = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const uniqueTitle = `${title.slice(0, 220)} [${suffix}]`;
      const created = await createConfluencePage({ spaceId: targetSpaceId, title: uniqueTitle, htmlBody });
      return { ...created, created: true, updated: false, disambiguatedTitle: true };
    }
    throw err;
  }
}

// ============================================================================
// Jira Projects, Search, Issue Creation & Linking (All asUser)
// ============================================================================

export async function listJiraProjects() {
  const res = await getUserApiClient().requestJira(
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
  const res = await getUserApiClient().requestJira(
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

export async function searchJiraIssues(jql, { maxResults = 50 } = {}) {
  const res = await getUserApiClient().requestJira(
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
        fields: ['summary', 'description', 'status', 'labels', 'issuetype', 'updated', 'subtasks']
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
    descriptionText: adfToPlainText(i.fields?.description).trim(),
    status: i.fields?.status?.name || 'Unknown',
    issueTypeName: i.fields?.issuetype?.name || 'Task',
    isSubtask: Boolean(i.fields?.issuetype?.subtask),
    updated: i.fields?.updated || '',
    labels: i.fields?.labels || [],
    subtasks: (i.fields?.subtasks || []).map((st) => ({
      id: st.id,
      key: st.key,
      summary: st.fields?.summary || '',
      status: st.fields?.status?.name || 'To Do'
    }))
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
  const res = await getUserApiClient().requestJira(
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
    const res = await getUserApiClient().requestJira(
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
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return { ok: false, status: res.status, error: body.slice(0, 200) };
    }
    return { ok: true, status: res.status };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
