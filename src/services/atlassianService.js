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
    route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,project,issuetype,labels,subtasks,issuelinks`,
    { headers: { Accept: 'application/json' } }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira getIssue(${issueKey}) failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  const linkedInterviewTasks = [];
  for (const link of data.fields?.issuelinks || []) {
    const target = link.outwardIssue || link.inwardIssue;
    const summary = target?.fields?.summary || '';
    if (target?.key && /^\[Interview\]/i.test(summary)) {
      linkedInterviewTasks.push({
        id: target.id,
        key: target.key,
        summary,
        status: target.fields?.status?.name || 'To Do',
        mode: 'linked-task'
      });
    }
  }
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
    })),
    linkedInterviewTasks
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
      const visibility = c.visibility && typeof c.visibility === 'object' ? c.visibility : null;
      const isRestricted = Boolean(
        visibility && (visibility.value || visibility.identifier || visibility.type)
      );
      all.push({
        id: String(c.id),
        authorName: c.author?.displayName || 'Interviewer',
        authorAccountId: c.author?.accountId || '',
        created: c.created || '',
        updated: c.updated || c.created || '',
        visibility,
        isRestricted,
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
 * Read a legacy Jira issue property with explicit status reporting so transient 503/500/403
 * errors are NEVER conflated with 404 (not found). Strictly READ-ONLY in v3.2+.
 */
export async function readJiraIssuePropertyWithStatus(issueKey, propertyKey) {
  try {
    const res = await getUserApiClient().requestJira(
      route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`,
      { headers: { Accept: 'application/json' } }
    );
    if (res.status === 404) {
      return { ok: true, found: false, status: 404, value: null };
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      return {
        ok: false,
        found: false,
        status: res.status,
        value: null,
        error: `Jira getProperty(${issueKey}/${propertyKey}) failed (${res.status}): ${body.slice(0, 200)}`
      };
    }
    const data = await res.json();
    return { ok: true, found: true, status: res.status, value: data?.value ?? null };
  } catch (err) {
    return { ok: false, found: false, status: 0, value: null, error: err.message };
  }
}

// ============================================================================
// Forge KVS Persistence — Strongly-Consistent Latest Decision + Atomic Lock
// (Zero Jira issue-property writes in v3.2+; zero emails or comment quotes in KVS)
// ============================================================================

const KVS_EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

/**
 * Recursively redact any email address (real or fictional) before persisting into Forge KVS.
 */
export function stripEmailsForKvs(value) {
  if (typeof value === 'string') {
    return value.replace(KVS_EMAIL_RE, '[email-omitted]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => stripEmailsForKvs(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = stripEmailsForKvs(v);
    }
    return out;
  }
  return value;
}

export async function saveInterviewKit(issueKey, kit) {
  const sanitized = stripEmailsForKvs(kit);
  if (sanitized && typeof sanitized === 'object') {
    delete sanitized.roleHighlights;
    if (sanitized.source && typeof sanitized.source === 'object') {
      delete sanitized.source.excerpt;
    }
  }
  await activeKvs.set(`kit:${issueKey}`, sanitized);
  return { kit: sanitized };
}

export async function loadInterviewKit(issueKey) {
  const fromKvs = await activeKvs.get(`kit:${issueKey}`);
  return fromKvs || null;
}

/**
 * Store ONLY non-PII memo analysis metadata (timestamp + evidenceFingerprint) in KVS.
 * Candidate comment quotes, interviewer names, and draft markdown are NEVER persisted to KVS;
 * they are always computed live per caller from api.asUser() unrestricted Jira comments.
 */
export async function saveDecisionMemoMeta(issueKey, memo) {
  const meta = {
    schemaVersion: 3,
    memoVersion: memo.memoVersion,
    generatedAt: memo.generatedAt,
    evidenceFingerprint: memo.evidenceFingerprint || null
  };
  await activeKvs.set(`memo-meta:${issueKey}`, meta);
  return { meta };
}

export async function loadDecisionMemoMeta(issueKey) {
  return (await activeKvs.get(`memo-meta:${issueKey}`)) || null;
}

export async function recordAppCreatedCommentId(issueKey, commentId) {
  if (!issueKey || !commentId) return;
  try {
    const key = `app-comments:${issueKey}`;
    const existing = await activeKvs.get(key);
    const list = Array.isArray(existing) ? existing.map(String) : [];
    const idStr = String(commentId);
    if (!list.includes(idStr)) {
      list.push(idStr);
      await activeKvs.set(key, list.slice(-200));
    }
  } catch {
    // Non-fatal; canonical line-0 prefix remains fallback
  }
}

export async function loadAppCreatedCommentIds(issueKey) {
  try {
    const existing = await activeKvs.get(`app-comments:${issueKey}`);
    return new Set(Array.isArray(existing) ? existing.map(String) : []);
  } catch {
    return new Set();
  }
}

export async function loadLegacyKitReference(issueKey) {
  const res = await readJiraIssuePropertyWithStatus(issueKey, ISSUE_PROP_KIT);
  if (!res.ok || !res.found || !res.value || typeof res.value !== 'object') return null;
  const prop = res.value;
  return {
    sourceType: prop.sourceType || prop.source?.type || 'jira-description',
    sourceRef: prop.sourceRef || prop.source?.ref || issueKey,
    roleTitle: prop.roleTitle || '',
    workplaceSetting: prop.workplaceSetting || '',
    generatedAt: prop.generatedAt || null,
    schemaVersion: prop.schemaVersion || 1
  };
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

function computeDecisionRequestHash(entry) {
  const canonical = JSON.stringify({
    approverAccountId: String(entry?.approverAccountId || ''),
    decision: String(entry?.decision || ''),
    rationale: stripEmailsForKvs(String(entry?.rationale || '').trim()),
    approvedMemoFingerprint: String(entry?.approvedMemoFingerprint || ''),
    flagsExplicitlyAcknowledged: Boolean(entry?.flagsExplicitlyAcknowledged)
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

export function buildDecisionKey(issueKey, evidenceFingerprint) {
  return `decision:${issueKey}:${String(evidenceFingerprint || '').trim()}`;
}

export function buildLatestDecisionKey(issueKey) {
  return `latest-decision:${issueKey}`;
}

/**
 * Strongly-consistent pointer sync for the issue's latest decision (`latest-decision:<issueKey>`)
 * plus fingerprint tracking (`decision-index:<issueKey>`). Called on BOTH fresh writes AND
 * idempotent replays so a 503 after `FAIL_IF_EXISTS` ALWAYS repairs the direct pointer before
 * returning success to the caller.
 */
async function syncLatestDecisionPointer(issueKey, record) {
  const latestKey = buildLatestDecisionKey(issueKey);
  const existingLatest = await activeKvs.get(latestKey);
  const shouldAdvanceLatest =
    !existingLatest ||
    existingLatest.entryId === record.entryId ||
    String(record.approvedAt || '') >= String(existingLatest.approvedAt || '');
  if (shouldAdvanceLatest) {
    await activeKvs.set(latestKey, record);
  }
  // Keep fingerprint index repaired for direct-key privacy cleanup across rounds
  const idxKey = `decision-index:${issueKey}`;
  const existingIdx = await activeKvs.get(idxKey);
  const fps = Array.isArray(existingIdx?.fingerprints) ? [...existingIdx.fingerprints] : [];
  if (record.approvedMemoFingerprint && !fps.includes(record.approvedMemoFingerprint)) {
    fps.push(record.approvedMemoFingerprint);
    await activeKvs.set(idxKey, { fingerprints: fps.slice(-100), updatedAt: new Date().toISOString() });
  }
}

/**
 * Paginate KVS prefix query until exhausted (no arbitrary limit).
 */
async function queryKvsByPrefix(prefix) {
  if (typeof activeKvs?.query !== 'function') {
    return [];
  }
  const results = [];
  let cursor = null;
  while (true) {
    let qb = activeKvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(50);
    if (cursor) {
      qb = qb.cursor(cursor);
    }
    const batch = await qb.getMany();
    for (const item of batch?.results || []) {
      if (item?.key && item?.value && typeof item.value === 'object') {
        results.push({ key: item.key, value: item.value });
      }
    }
    if (!batch?.nextCursor) break;
    cursor = batch.nextCursor;
  }
  return results;
}

/**
 * SINGLE-ATOMIC-WRITE IMMUTABLE DECISION STORAGE:
 * Writes ONE record at `decision:<issueKey>:<evidenceFingerprint>` with a SINGLE
 * `kvs.set(key, record, { keyPolicy: 'FAIL_IF_EXISTS' })`.
 *
 * Guarantees (no locks, no polling, no multi-step choreography, no legacy overwrites):
 * - At most ONE decision record can EVER exist per `(issueKey, evidenceFingerprint)`.
 * - Concurrent duplicate calls, slow writes, or retries after transient 503 errors converge
 *   deterministically on the exact same single record (`idempotentReplay: true`) when `requestHash` matches.
 * - A different decision/rationale/signer for an already-decided evidence version is rejected
 *   (`alreadyDecidedForEvidence: true`), requiring new debrief evidence (new fingerprint) first.
 * - NEVER writes to, modifies, or deletes ANY legacy KVS key or legacy Jira issue property.
 */
export async function recordImmutableDecision(issueKey, decisionData, { idempotencyKey = '' } = {}) {
  const fp = String(decisionData?.approvedMemoFingerprint || '').trim();
  if (!fp) {
    throw new Error('approvedMemoFingerprint is required to record an immutable decision.');
  }

  const decisionKey = buildDecisionKey(issueKey, fp);
  const requestHash = computeDecisionRequestHash(decisionData);
  const normalizedIdem = String(idempotencyKey || '').trim() || `fp-${fp.slice(0, 16)}`;

  const candidateRecord = {
    schemaVersion: 4,
    entryId: `dec-${fp.slice(0, 12)}-${crypto.randomUUID().slice(0, 6)}`,
    issueKey,
    decision: decisionData.decision,
    rationale: stripEmailsForKvs(String(decisionData.rationale || '').trim()),
    approverAccountId: String(decisionData.approverAccountId || ''),
    signerResolutionSource: decisionData.signerResolutionSource || 'jira-myself',
    approvedAt: decisionData.approvedAt || new Date().toISOString(),
    approvedMemoFingerprint: fp,
    approvedMemoGeneratedAt: decisionData.approvedMemoGeneratedAt || null,
    approvedKitGeneratedAt: decisionData.approvedKitGeneratedAt || null,
    approvedCommentCount: Number(decisionData.approvedCommentCount || 0),
    unresolvedFlagsAtApproval: decisionData.unresolvedFlagsAtApproval || null,
    flagsExplicitlyAcknowledged: Boolean(decisionData.flagsExplicitlyAcknowledged),
    idempotencyKey: normalizedIdem,
    requestHash,
    trustLevel: 'VERIFIED_ATOMIC_KVS'
  };

  try {
    await activeKvs.set(decisionKey, candidateRecord, { keyPolicy: 'FAIL_IF_EXISTS' });
    // Strongly-consistent latest-decision pointer & index sync (throws on transient failure so
    // caller retries and repairs via the idempotentReplay branch below — never leaves silent orphans!)
    await syncLatestDecisionPointer(issueKey, candidateRecord);
    return {
      ok: true,
      approval: candidateRecord,
      idempotentReplay: false,
      alreadyDecidedForEvidence: false
    };
  } catch (err) {
    if (!isKeyExistsConflict(err)) {
      throw err;
    }
    // Strongly consistent direct read of the winning single atomic record
    const existing = await activeKvs.get(decisionKey);
    if (!existing) {
      throw new Error(`Conditional write conflict on ${decisionKey}, but existing record could not be read.`);
    }
    if (existing.requestHash === requestHash) {
      // Repair strongly-consistent latest-decision pointer & index in case prior call failed after FAIL_IF_EXISTS
      await syncLatestDecisionPointer(issueKey, existing);
      return {
        ok: true,
        approval: existing,
        idempotentReplay: true,
        alreadyDecidedForEvidence: false
      };
    }
    return {
      ok: false,
      approval: existing,
      idempotentReplay: false,
      alreadyDecidedForEvidence: true,
      error: `A human decision (${String(existing.decision || '').replace(/_/g, ' ')}) is already recorded for this exact evidence version. Update the JD criteria or add new interview feedback in Jira before recording another decision.`
    };
  }
}

/**
 * Strictly READ-ONLY loader centered on strongly-consistent direct KVS keys:
 * 1. Direct O(1) `decision:<issueKey>:<liveEvidenceFingerprint>`
 * 2. Direct O(1) `latest-decision:<issueKey>` (strongly consistent latest human decision!)
 * 3. Direct O(1) `decision-index:<issueKey>` + read-only legacy KVS keys (`approval:`, `approvalHistory:`, `legacy-approval-ref:`)
 * 4. Optional prefix scan fallback + read-only legacy Jira property (`interview-loop-approval`)
 *
 * FAIL-EXPLICIT: if a direct KVS read throws an error (outage/503), returns
 * `decisionReadStatus: 'UNAVAILABLE'` + `decisionReadError` instead of silently showing 0 decisions!
 * NEVER mutates or deletes any legacy record.
 */
export async function loadIssueDecisions(issueKey, { liveEvidenceFingerprint = null } = {}) {
  let directCurrent = null;
  let directLatest = null;
  let decisionIndex = null;
  let legacyArray = null;
  let legacySingle = null;
  let legacyPreservedRef = null;
  let v4Entries = [];
  let legacyV3Entries = [];
  let decisionReadError = null;
  let prefixQueryFailed = false;

  const [directReadsRes, prefixReadsRes, legacyPropRes] = await Promise.all([
    Promise.all([
      liveEvidenceFingerprint
        ? activeKvs.get(buildDecisionKey(issueKey, liveEvidenceFingerprint))
        : Promise.resolve(null),
      activeKvs.get(buildLatestDecisionKey(issueKey)),
      activeKvs.get(`decision-index:${issueKey}`),
      activeKvs.get(`approvalHistory:${issueKey}`),
      activeKvs.get(`approval:${issueKey}`),
      activeKvs.get(`legacy-approval-ref:${issueKey}`)
    ])
      .then((values) => ({ ok: true, values }))
      .catch((err) => ({ ok: false, error: err?.message || 'KVS direct read failed' })),
    Promise.all([
      queryKvsByPrefix(`decision:${issueKey}:`),
      queryKvsByPrefix(`approval-entry:${issueKey}:`)
    ])
      .then((values) => ({ ok: true, values }))
      .catch((err) => ({ ok: false, error: err?.message || 'KVS prefix query failed' })),
    readJiraIssuePropertyWithStatus(issueKey, ISSUE_PROP_APPROVAL)
  ]);

  if (!directReadsRes.ok) {
    decisionReadError = `Could not verify stored decision in Forge KVS (${directReadsRes.error}).`;
  } else {
    [directCurrent, directLatest, decisionIndex, legacyArray, legacySingle, legacyPreservedRef] =
      directReadsRes.values;
  }

  if (!prefixReadsRes.ok) {
    prefixQueryFailed = true;
    if (!decisionReadError) {
      decisionReadError = `Forge KVS decision query temporarily unavailable (${prefixReadsRes.error}).`;
    }
  } else {
    [v4Entries, legacyV3Entries] = prefixReadsRes.values;
  }

  // Strongly consistent direct reads for any indexed fingerprints missing from an eventually consistent query()
  let directIndexedRecords = [];
  if (directReadsRes.ok) {
    const queriedKeys = new Set(v4Entries.map((item) => item.key));
    const indexedFps = Array.isArray(decisionIndex?.fingerprints) ? decisionIndex.fingerprints : [];
    const skipKeys = new Set([
      liveEvidenceFingerprint ? buildDecisionKey(issueKey, liveEvidenceFingerprint) : '',
      directLatest?.approvedMemoFingerprint ? buildDecisionKey(issueKey, directLatest.approvedMemoFingerprint) : ''
    ]);
    const missingIndexedKeys = indexedFps
      .map((fp) => buildDecisionKey(issueKey, fp))
      .filter((k) => !queriedKeys.has(k) && !skipKeys.has(k));
    if (missingIndexedKeys.length > 0) {
      try {
        directIndexedRecords = await Promise.all(missingIndexedKeys.map((k) => activeKvs.get(k)));
      } catch (err) {
        if (!decisionReadError) {
          decisionReadError = `Could not read indexed decision record (${err?.message || 'KVS error'}).`;
        }
      }
    }
  }

  const byId = new Map();
  const addRecord = (raw, defaultTrust) => {
    if (!raw || !raw.decision) return;
    const entryId =
      raw.entryId ||
      (raw.approvedMemoFingerprint ? `dec-${String(raw.approvedMemoFingerprint).slice(0, 12)}` : null) ||
      `legacy-${raw.approvedAt || 'unknown'}-${raw.decision}`;
    if (byId.has(entryId)) return;
    const isPreV3Legacy =
      Boolean(raw.migratedFromLegacy) ||
      Boolean(raw.migratedFromLegacyKvs) ||
      !raw.approvedMemoFingerprint;
    const trustLevel = isPreV3Legacy
      ? 'LEGACY_PRE_V3_KVS'
      : raw.trustLevel || defaultTrust;
    byId.set(entryId, {
      ...raw,
      entryId,
      trustLevel
    });
  };

  if (Array.isArray(legacyArray)) {
    for (const item of legacyArray) addRecord(item, 'LEGACY_PRE_V3_KVS');
  }
  if (legacySingle && legacySingle.decision) {
    const dup = [...byId.values()].some(
      (e) =>
        (legacySingle.entryId && e.entryId === legacySingle.entryId) ||
        (e.approvedAt === legacySingle.approvedAt && e.decision === legacySingle.decision)
    );
    if (!dup) {
      const hasFp = Boolean(legacySingle.approvedMemoFingerprint && legacySingle.entryId);
      addRecord(
        hasFp ? legacySingle : { ...legacySingle, migratedFromLegacyKvs: true },
        hasFp ? 'VERIFIED_KVS_AUDIT' : 'LEGACY_PRE_V3_KVS'
      );
    }
  }
  for (const item of legacyV3Entries) {
    addRecord(item.value, 'VERIFIED_KVS_AUDIT');
  }
  for (const item of v4Entries) {
    addRecord(item.value, 'VERIFIED_ATOMIC_KVS');
  }
  for (const rec of directIndexedRecords) {
    if (rec && rec.decision) {
      addRecord(rec, 'VERIFIED_ATOMIC_KVS');
    }
  }
  if (directLatest && directLatest.decision) {
    addRecord(directLatest, 'VERIFIED_ATOMIC_KVS');
  }
  if (directCurrent && directCurrent.decision) {
    addRecord(directCurrent, 'VERIFIED_ATOMIC_KVS');
  }

  const decisions = [...byId.values()]
    .sort((a, b) => String(a.approvedAt || '').localeCompare(String(b.approvedAt || '')))
    .map((entry, idx) => ({ ...entry, sequence: idx + 1 }));

  // Current decision for the exact live evidence fingerprint (strongly consistent O(1) lookup first)
  const currentDecision =
    (directCurrent && directCurrent.decision ? decisions.find((d) => d.entryId === directCurrent.entryId) || directCurrent : null) ||
    (liveEvidenceFingerprint
      ? [...decisions]
          .reverse()
          .find(
            (d) =>
              d.approvedMemoFingerprint === liveEvidenceFingerprint &&
              d.trustLevel !== 'UNVERIFIED_LEGACY_REFERENCE'
          ) || null
      : null);

  const latestDecision =
    currentDecision ||
    (directLatest && directLatest.decision ? decisions.find((d) => d.entryId === directLatest.entryId) || directLatest : null) ||
    (decisions.length > 0 ? decisions[decisions.length - 1] : null);

  // If direct reads failed OR prefix query failed while no direct decision was found, mark UNAVAILABLE!
  const decisionReadStatus =
    !directReadsRes.ok || (prefixQueryFailed && !latestDecision) ? 'UNAVAILABLE' : 'OK';

  // Read-only legacy Jira issue-property reference (NEVER conflates 503 error with not-found,
  // and ALWAYS surfaces legacyPropertyReadError even when legacyPreservedRef also exists!)
  let legacyUnverifiedApproval = null;
  const legacyPropertyReadError = !legacyPropRes.ok
    ? legacyPropRes.error || `Jira property read failed (${legacyPropRes.status})`
    : null;
  if (legacyPreservedRef && legacyPreservedRef.decision) {
    legacyUnverifiedApproval = legacyPreservedRef;
  } else if (legacyPropRes.ok && legacyPropRes.found && legacyPropRes.value && legacyPropRes.value.decision && Number(legacyPropRes.value.schemaVersion || 0) < 2) {
    const p = legacyPropRes.value;
    legacyUnverifiedApproval = {
      decision: String(p.decision),
      approvedAt: p.approvedAt || null,
      trustLevel: 'UNVERIFIED_LEGACY_REFERENCE',
      source: 'legacy-v2-jira-property-readonly',
      hasLegacyReviewerMetadata: Boolean(p.reviewerName || p.reviewerAccountId),
      hasLegacyRationale: Boolean(p.rationale)
    };
  }

  return {
    currentDecision,
    latestDecision,
    decisions,
    legacyUnverifiedApproval,
    legacyPropertyReadError,
    decisionReadStatus,
    decisionReadError: decisionReadStatus === 'UNAVAILABLE' ? decisionReadError : null
  };
}

/**
 * Convenience wrappers preserving clean read-only access for tests and callers.
 */
export async function loadApprovalHistory(issueKey, opts = {}) {
  const { decisions } = await loadIssueDecisions(issueKey, opts);
  return decisions;
}

export async function loadHumanApproval(issueKey, opts = {}) {
  const { latestDecision } = await loadIssueDecisions(issueKey, opts);
  return latestDecision;
}

export async function loadLegacyUnverifiedApproval(issueKey) {
  const { legacyUnverifiedApproval } = await loadIssueDecisions(issueKey);
  return legacyUnverifiedApproval;
}

/**
 * Project-Admin privacy cleanup & account anonymization helper (zero new scopes):
 * - Replaces `targetAccountId` with `'ERASED_USER'` and deletes any legacy cached `reviewerName`
 *   across BOTH prefix-queried keys AND strongly consistent direct keys (`decision-index:<issueKey>`,
 *   `memo-meta:<issueKey>`, `knownFingerprints`) so delayed KVS queries never miss recent writes.
 * - Optionally purges pre-v3 legacy cached `memo:<issueKey>` (which could contain old quotes/names).
 * - Reports explicit counts (`anonymizedRecordCount`, `legacyMemoPurged`, `directKeysChecked`)
 *   plus eventual-consistency notice so 0 matches is never confused with guaranteed completeness.
 */
export async function anonymizeApproverAccountInIssueDecisions(
  issueKey,
  targetAccountId,
  { purgeLegacyMemo = true, knownFingerprints = [] } = {}
) {
  const target = String(targetAccountId || '').trim();
  const now = new Date().toISOString();
  let updatedCount = 0;
  let legacyMemoPurged = false;
  let directKeysChecked = 0;

  const sanitizeRecord = (rec) => {
    if (!rec || typeof rec !== 'object' || !target) return { changed: false, value: rec };
    const matches = rec.approverAccountId === target || rec.reviewerAccountId === target;
    if (!matches) return { changed: false, value: rec };
    const next = { ...rec, accountAnonymizedAt: now };
    if (next.approverAccountId === target) next.approverAccountId = 'ERASED_USER';
    if (next.reviewerAccountId === target) next.reviewerAccountId = 'ERASED_USER';
    if ('reviewerName' in next) delete next.reviewerName;
    return { changed: true, value: next };
  };

  try {
    // 1. Check strongly-consistent direct keys FIRST (`latest-decision:`, `decision-index:`, `memo-meta:`)
    //    AND prefix scans (`decision:`, `approval-entry:`). Any KVS error aborts fail-explicitly!
    const [latestDecision, decisionIndex, memoMeta, v4Items, v3Items] = await Promise.all([
      activeKvs.get(buildLatestDecisionKey(issueKey)),
      activeKvs.get(`decision-index:${issueKey}`),
      activeKvs.get(`memo-meta:${issueKey}`),
      queryKvsByPrefix(`decision:${issueKey}:`),
      queryKvsByPrefix(`approval-entry:${issueKey}:`)
    ]);

    const seenKeys = new Set();
    const countedFingerprints = new Set();

    // Anonymize strongly-consistent latest-decision pointer if it matches
    if (latestDecision) {
      directKeysChecked += 1;
      const latestRes = sanitizeRecord(latestDecision);
      if (latestRes.changed) {
        await activeKvs.set(buildLatestDecisionKey(issueKey), latestRes.value);
        if (latestDecision.approvedMemoFingerprint) {
          countedFingerprints.add(latestDecision.approvedMemoFingerprint);
        }
        updatedCount += 1;
      }
    }

    for (const item of [...v4Items, ...v3Items]) {
      seenKeys.add(item.key);
      const res = sanitizeRecord(item.value);
      if (res.changed) {
        await activeKvs.set(item.key, res.value);
        const fp = item.value?.approvedMemoFingerprint;
        if (!fp || !countedFingerprints.has(fp)) {
          if (fp) countedFingerprints.add(fp);
          updatedCount += 1;
        }
      }
    }

    // Strongly consistent direct check of latest, indexed, and known fingerprints (beats kvs.query() lag!)
    const directFps = new Set([
      ...(latestDecision?.approvedMemoFingerprint ? [latestDecision.approvedMemoFingerprint] : []),
      ...(Array.isArray(decisionIndex?.fingerprints) ? decisionIndex.fingerprints : []),
      ...(Array.isArray(knownFingerprints) ? knownFingerprints : []),
      ...(memoMeta?.evidenceFingerprint ? [memoMeta.evidenceFingerprint] : [])
    ]);
    for (const fp of directFps) {
      const k = buildDecisionKey(issueKey, fp);
      if (seenKeys.has(k)) continue;
      directKeysChecked += 1;
      const directVal = await activeKvs.get(k);
      const res = sanitizeRecord(directVal);
      if (res.changed) {
        await activeKvs.set(k, res.value);
        if (!countedFingerprints.has(fp)) {
          countedFingerprints.add(fp);
          updatedCount += 1;
        }
      }
    }

    // 2. Legacy KVS decision keys (`approval:<issueKey>`, `approvalHistory:<issueKey>`)
    const legacySingle = await activeKvs.get(`approval:${issueKey}`);
    const singleRes = sanitizeRecord(legacySingle);
    if (singleRes.changed) {
      await activeKvs.set(`approval:${issueKey}`, singleRes.value);
      updatedCount += 1;
    }

    const legacyArr = await activeKvs.get(`approvalHistory:${issueKey}`);
    if (Array.isArray(legacyArr)) {
      let arrChanged = false;
      const nextArr = legacyArr.map((entry) => {
        const r = sanitizeRecord(entry);
        if (r.changed) {
          arrChanged = true;
          updatedCount += 1;
        }
        return r.value;
      });
      if (arrChanged) {
        await activeKvs.set(`approvalHistory:${issueKey}`, nextArr);
      }
    }

    // 3. Purge pre-v3 legacy cached `memo:<issueKey>` (old full-text quotes/interviewer names)
    if (purgeLegacyMemo) {
      const legacyMemo = await activeKvs.get(`memo:${issueKey}`);
      if (legacyMemo) {
        if (typeof activeKvs.delete === 'function') {
          await activeKvs.delete(`memo:${issueKey}`);
        } else {
          await activeKvs.set(`memo:${issueKey}`, null);
        }
        legacyMemoPurged = true;
      }
    }

    const matchedAnyRecord = updatedCount > 0 || legacyMemoPurged;
    return {
      ok: true,
      issueKey,
      targetAccountId: target || null,
      anonymizedRecordCount: updatedCount,
      legacyMemoPurged,
      directKeysChecked,
      matchedAnyRecord,
      verificationStatus: matchedAnyRecord ? 'CLEANED' : 'NO_MATCH_RECHECK_IF_RECENT',
      consistencyNote: matchedAnyRecord
        ? 'Verified and updated matching direct and scanned KVS records.'
        : 'No matching records found on direct keys; because KVS prefix indexes can lag briefly after writes, re-verify later if a decision was just recorded.'
    };
  } catch (err) {
    // FAIL-EXPLICIT: NEVER report 0 records / success when KVS read or write fails!
    return {
      ok: false,
      issueKey,
      targetAccountId: target || null,
      verificationStatus: 'FAILED_UNAVAILABLE',
      error: `Privacy cleanup could not be verified due to storage error (${err?.message || 'unknown error'}). Re-run after service recovers.`
    };
  }
}

/**
 * Persist ONLY operational subtask identifiers to KVS (`subtasks:<issueKey>`).
 * Competency names, custom titles, interviewer roles, and summaries are NEVER persisted here;
 * they are hydrated live from the caller's authorized kit and live Jira issue state.
 */
export async function saveSubtaskAssignments(issueKey, records) {
  const minimal = (Array.isArray(records) ? records : []).map((r) => ({
    competencyId: String(r?.competencyId || ''),
    issueKey: String(r?.issueKey || ''),
    mode: r?.mode === 'linked-task' ? 'linked-task' : 'subtask',
    linkedOk: r?.linkedOk !== false,
    createdAt: r?.createdAt || new Date().toISOString()
  }));
  await activeKvs.set(`subtasks:${issueKey}`, minimal);
  return minimal;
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
    const err = new Error(`Confluence getPage(${pageId}) failed (${res.status}): ${body.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  const page = await res.json();
  return {
    id: String(page.id),
    title: page.title || `Page ${pageId}`,
    spaceId: page.spaceId ? String(page.spaceId) : '',
    parentId: page.parentId ? String(page.parentId) : null,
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

export async function createConfluencePage({ spaceId, parentId = null, title, htmlBody }) {
  const payload = {
    spaceId: String(spaceId),
    status: 'current',
    title,
    body: {
      representation: 'storage',
      value: htmlBody
    }
  };
  if (parentId && String(parentId).trim()) {
    payload.parentId = String(parentId).trim();
  }
  const res = await getUserApiClient().requestConfluence(
    route`/wiki/api/v2/pages`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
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
    parentId: page.parentId ? String(page.parentId) : null,
    versionNumber: Number(page.version?.number || 1),
    webUrlPath: buildConfluenceWebPath(page)
  };
}

export async function updateConfluencePage({ pageId, spaceId, parentId = null, title, htmlBody, versionNumber, versionMessage = '' }) {
  const payload = {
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
  };
  if (parentId && String(parentId).trim()) {
    payload.parentId = String(parentId).trim();
  }
  const res = await getUserApiClient().requestConfluence(
    route`/wiki/api/v2/pages/${String(pageId)}`,
    {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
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
    parentId: page.parentId ? String(page.parentId) : null,
    versionNumber: Number(page.version?.number || versionNumber),
    webUrlPath: buildConfluenceWebPath(page)
  };
}

/**
 * Fail-closed Confluence publishing preserving space & parent restriction boundaries:
 * - Verifies target spaceId and optional parentId (confirming caller can view parentId inside targetSpaceId).
 * - When `existingPageId` exists:
 *   - Fails CLOSED on ANY GET error (including HTTP 404, because Confluence REST v2 masks
 *     permission-denied pages as 404 — NEVER auto-recreates an uncontrolled duplicate page!).
 *   - Compares BOTH `sameSpace` AND `sameParent` + ownership marker:
 *     - If `sameSpace && ownedByThisIssue && !sameParent` -> ABORTS (`parentMismatch: true`)
 *       so a user's changed parent restriction boundary is never silently ignored!
 *     - If `sameSpace && ownedByThisIssue && sameParent` -> updates in place and verifies
 *       the returned `spaceId` and `parentId` match the requested target.
 *     - If `!sameSpace` -> creates a new page in the newly selected space without mutating the old one.
 */
export async function publishAppOwnedConfluencePage({
  spaceId,
  parentId = null,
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

  const normalizedParentId = parentId ? String(parentId).trim() : '';
  if (normalizedParentId) {
    const parentPage = await getConfluencePageById(normalizedParentId);
    if (String(parentPage.spaceId) !== targetSpaceId) {
      throw new Error(
        `Selected parent Confluence page (${normalizedParentId}) does not belong to target space ${targetSpaceId}.`
      );
    }
  }

  if (existingPageId && expectedOwnershipMarker) {
    let existing = null;
    try {
      existing = await getConfluencePageById(existingPageId);
    } catch (err) {
      // Confluence REST API v2 returns 404 for BOTH deleted AND restricted pages.
      // Fail CLOSED on ALL GET errors (404, 403, 5xx) rather than creating an uncontrolled page!
      const wrapped = new Error(
        `Cannot verify existing Confluence page ${existingPageId} (${err.message} — page may be restricted or deleted). Aborted without creating a new page.`
      );
      wrapped.status = err?.status || 404;
      wrapped.existingPageUnverifiable = true;
      throw wrapped;
    }

    const sameSpace = String(existing.spaceId) === targetSpaceId;
    const sameParent = String(existing.parentId || '') === normalizedParentId;
    const ownedByThisIssue = String(existing.bodyStorage || '').includes(expectedOwnershipMarker);

    if (sameSpace && ownedByThisIssue && !sameParent) {
      const err = new Error(
        `Existing Confluence page ${existing.id} is located under ${existing.parentId ? `parent page ${existing.parentId}` : 'space root'}, which differs from your selected location (${normalizedParentId ? `parent page ${normalizedParentId}` : 'space root'}). Aborted so Confluence parent restriction boundaries are never silently ignored.`
      );
      err.parentMismatch = true;
      throw err;
    }

    if (sameSpace && ownedByThisIssue && sameParent) {
      const updated = await updateConfluencePage({
        pageId: existing.id,
        spaceId: targetSpaceId,
        parentId: normalizedParentId || null,
        title,
        htmlBody,
        versionNumber: (existing.versionNumber || 1) + 1,
        versionMessage
      });
      if (String(updated.spaceId) !== targetSpaceId || String(updated.parentId || '') !== normalizedParentId) {
        throw new Error(
          `Confluence update location verification failed: expected space=${targetSpaceId}, parent=${normalizedParentId || 'root'} but received space=${updated.spaceId}, parent=${updated.parentId || 'root'}.`
        );
      }
      return { ...updated, created: false, updated: true };
    }
  }

  try {
    const created = await createConfluencePage({
      spaceId: targetSpaceId,
      parentId: normalizedParentId || null,
      title,
      htmlBody
    });
    return { ...created, created: true, updated: false };
  } catch (err) {
    if (err.status === 400 || /already\s+exists|title/i.test(err.message)) {
      const suffix = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const uniqueTitle = `${title.slice(0, 220)} [${suffix}]`;
      const created = await createConfluencePage({
        spaceId: targetSpaceId,
        parentId: normalizedParentId || null,
        title: uniqueTitle,
        htmlBody
      });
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
        fields: ['summary', 'description', 'status', 'labels', 'issuetype', 'updated', 'subtasks', 'issuelinks']
      })
    }
  );
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Jira searchIssues failed (${res.status}): ${body.slice(0, 300)}`);
  }
  const data = await res.json();
  return (data.issues || []).map((i) => {
    const linkedInterviewTasks = [];
    for (const link of i.fields?.issuelinks || []) {
      const target = link.outwardIssue || link.inwardIssue;
      const summary = target?.fields?.summary || '';
      if (target?.key && /^\[Interview\]/i.test(summary)) {
        linkedInterviewTasks.push({
          id: target.id,
          key: target.key,
          summary,
          status: target.fields?.status?.name || 'To Do',
          mode: 'linked-task'
        });
      }
    }
    return {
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
      })),
      linkedInterviewTasks
    };
  });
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
