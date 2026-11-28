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

export async function recordAppCreatedCommentId(issueKey, commentId) {
  if (!issueKey || !commentId) return;
  try {
    const key = `app-comments:${issueKey}`;
    const existing = await activeKvs.get(key);
    const list = Array.isArray(existing) ? existing.map(String) : [];
    const idStr = String(commentId);
    if (!list.includes(idStr)) {
      list.push(idStr);
      // Keep most recent 200 app-created comment IDs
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
  const prop = await getJiraIssueProperty(issueKey, ISSUE_PROP_KIT);
  if (!prop || typeof prop !== 'object') return null;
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

function computeApprovalRequestHash(entry) {
  const canonical = JSON.stringify({
    approverAccountId: String(entry?.approverAccountId || entry?.reviewerAccountId || ''),
    decision: String(entry?.decision || ''),
    rationale: String(entry?.rationale || '').trim(),
    approvedMemoFingerprint: String(entry?.approvedMemoFingerprint || ''),
    flagsExplicitlyAcknowledged: Boolean(entry?.flagsExplicitlyAcknowledged)
  });
  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function formatApprovalEntryKey(issueKey, seq) {
  return `approval-entry:${issueKey}:${String(seq).padStart(6, '0')}`;
}

function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Query ALL atomic per-entry KVS records under `approval-entry:<issueKey>:`
 * (paginating until exhausted — no arbitrary 1,000-entry cap).
 */
async function queryAtomicApprovalEntries(issueKey) {
  if (typeof activeKvs?.query !== 'function') {
    return [];
  }
  const prefix = `approval-entry:${issueKey}:`;
  const results = [];
  let cursor = null;

  while (true) {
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
 * Preserve any pre-v3 legacy Jira issue-property approval into restricted KVS
 * (`legacy-approval-ref:<issueKey>`) BEFORE updating the Jira issue property.
 * Uses FAIL_IF_EXISTS so the original legacy reference is preserved once and never lost.
 */
export async function preserveLegacyPropertyApprovalIfPresent(issueKey) {
  const refKey = `legacy-approval-ref:${issueKey}`;
  const alreadyPreserved = await activeKvs.get(refKey);
  if (alreadyPreserved) return alreadyPreserved;

  const prop = await getJiraIssueProperty(issueKey, ISSUE_PROP_APPROVAL);
  if (!prop || !prop.decision) return null;
  // schemaVersion >= 3 has no decision field; schemaVersion === 2 was v3.0.0 KVS-backed mirror
  if (Number(prop.schemaVersion || 0) >= 2) return null;

  const preserved = {
    decision: String(prop.decision),
    approvedAt: prop.approvedAt || null,
    preservedAt: new Date().toISOString(),
    trustLevel: 'UNVERIFIED_LEGACY_REFERENCE',
    source: 'legacy-v2-jira-property',
    hasLegacyReviewerMetadata: Boolean(prop.reviewerName || prop.reviewerAccountId),
    legacyNote:
      'Preserved from pre-v3 editable Jira issue property before v3 migration; shown separately from verified KVS audit entries.'
  };
  try {
    await activeKvs.set(refKey, preserved, { keyPolicy: 'FAIL_IF_EXISTS' });
    return preserved;
  } catch (err) {
    if (isKeyExistsConflict(err)) {
      return (await activeKvs.get(refKey)) || preserved;
    }
    throw err;
  }
}

/**
 * Load verified & legacy KVS human approval audit trail strictly from Forge KVS.
 * Combines:
 *   1. Atomic per-entry keys (`approval-entry:<issueKey>:00000N`) via prefix query
 *   2. Direct key probes from `approval-seq:<issueKey>` (and +1/+2 lookahead) to defeat
 *      eventual consistency of `kvs.query()` and pointer commit failures
 *   3. Legacy KVS array (`approvalHistory:<issueKey>`) & legacy single (`approval:<issueKey>`)
 *
 * Preserves exact provenance: pre-v3 entries without fingerprints remain `LEGACY_PRE_V3_KVS`
 * and are NEVER upgraded to `VERIFIED_KVS_AUDIT`. Mutable Jira properties are NEVER promoted.
 */
export async function loadApprovalHistory(issueKey) {
  const [atomicEntries, seqMeta, legacyArray, legacySingle] = await Promise.all([
    queryAtomicApprovalEntries(issueKey),
    activeKvs.get(`approval-seq:${issueKey}`),
    activeKvs.get(`approvalHistory:${issueKey}`),
    activeKvs.get(`approval:${issueKey}`)
  ]);

  const byId = new Map();
  const addEntry = (raw, fallbackSeq, defaultTrust = 'LEGACY_PRE_V3_KVS') => {
    if (!raw || !raw.decision) return;
    const seq = Number(raw.sequence) || fallbackSeq;
    const entryId = raw.entryId || `legacy-${seq}-${raw.approvedAt || 'unknown'}`;
    // Pre-v3 records lacking approvedMemoFingerprint or marked migratedFromLegacy must keep legacy trust
    const isPreV3Legacy =
      Boolean(raw.migratedFromLegacy) ||
      Boolean(raw.migratedFromLegacyKvs) ||
      !raw.approvedMemoFingerprint;
    const trustLevel = isPreV3Legacy
      ? 'LEGACY_PRE_V3_KVS'
      : raw.trustLevel || defaultTrust;

    if (!byId.has(entryId)) {
      byId.set(entryId, {
        ...raw,
        entryId,
        sequence: seq,
        trustLevel
      });
    }
  };

  if (Array.isArray(legacyArray)) {
    legacyArray.forEach((entry, idx) => addEntry(entry, idx + 1, 'LEGACY_PRE_V3_KVS'));
  }
  if (legacySingle && legacySingle.decision) {
    const existsAlready =
      (legacySingle.entryId && byId.has(legacySingle.entryId)) ||
      [...byId.values()].some(
        (e) => e.approvedAt === legacySingle.approvedAt && e.decision === legacySingle.decision
      );
    if (!existsAlready) {
      const hasV3Fp = Boolean(legacySingle.approvedMemoFingerprint && legacySingle.entryId);
      addEntry(
        hasV3Fp ? legacySingle : { ...legacySingle, migratedFromLegacyKvs: true },
        Number(legacySingle.sequence) || 1,
        hasV3Fp ? 'VERIFIED_KVS_AUDIT' : 'LEGACY_PRE_V3_KVS'
      );
    }
  }
  for (const entry of atomicEntries) {
    addEntry(entry, byId.size + 1, 'VERIFIED_KVS_AUDIT');
  }

  // Eventual-consistency & pointer-failure defense: probe direct entry keys sequentially
  // around seqMeta.latestSequence and current max so newly written entries are ALWAYS visible immediately.
  let maxKnownSeq = Math.max(
    Number(seqMeta?.latestSequence) || 0,
    Number(legacySingle?.sequence) || 0,
    ...[...byId.values()].map((e) => Number(e.sequence) || 0),
    0
  );
  // Check any missing slots up to maxKnownSeq and probe forward while sequential keys exist
  const probeLimit = Math.min(maxKnownSeq + 5, maxKnownSeq + 20);
  for (let s = 1; s <= probeLimit; s += 1) {
    const alreadyLoaded = [...byId.values()].some((e) => e.sequence === s);
    if (alreadyLoaded && s <= maxKnownSeq) continue;
    const direct = await activeKvs.get(formatApprovalEntryKey(issueKey, s));
    if (direct && direct.decision) {
      addEntry(direct, s, 'VERIFIED_KVS_AUDIT');
      if (s > maxKnownSeq) maxKnownSeq = s;
    } else if (s > maxKnownSeq) {
      break;
    }
  }

  return [...byId.values()].sort((a, b) => {
    if (a.sequence !== b.sequence) return a.sequence - b.sequence;
    return String(a.approvedAt || '').localeCompare(String(b.approvedAt || ''));
  });
}

/**
 * Load the latest KVS approval deterministically by highest sequence (never reverses on stale pointers).
 */
export async function loadHumanApproval(issueKey) {
  const history = await loadApprovalHistory(issueKey);
  if (history.length > 0) {
    return history[history.length - 1];
  }
  return null;
}

/**
 * Read any preserved or live legacy v2 Jira issue-property approval reference.
 * Returned explicitly tagged UNVERIFIED_LEGACY_REFERENCE — never promoted into verified KVS history.
 */
export async function loadLegacyUnverifiedApproval(issueKey) {
  const preserved = await activeKvs.get(`legacy-approval-ref:${issueKey}`);
  if (preserved && preserved.decision) {
    return preserved;
  }
  const prop = await getJiraIssueProperty(issueKey, ISSUE_PROP_APPROVAL);
  if (!prop || !prop.decision || Number(prop.schemaVersion || 0) >= 2) return null;
  return {
    decision: String(prop.decision),
    approvedAt: prop.approvedAt || null,
    trustLevel: 'UNVERIFIED_LEGACY_REFERENCE',
    source: 'legacy-v2-jira-property',
    hasLegacyReviewerMetadata: Boolean(prop.reviewerName || prop.reviewerAccountId)
  };
}

/**
 * Atomically append a new human hiring decision to Forge KVS with strict idempotency:
 * 1. Reservation-first idempotency claim (`approval-idem:<issueKey>:<idempotencyKey>`) using
 *    `keyPolicy: 'FAIL_IF_EXISTS'` bound to `requestHash` (signer + decision + rationale + fingerprint).
 *    Guarantees concurrent identical requests AND retries after partial commit failures NEVER create duplicates.
 * 2. Preserves any legacy v2 Jira issue-property approval into `legacy-approval-ref:<issueKey>` AND
 *    backfills any legacy single KVS `approval:<issueKey>` into `000001` before mutating pointers.
 * 3. Allocates a unique monotonic sequence slot (`approval-entry:<issueKey>:00000N`) via `FAIL_IF_EXISTS`.
 * 4. Commits `idemKey` (COMMITTED) + monotonic `approval-seq:<issueKey>` + `approval:<issueKey>` via `kvs.transact()`.
 * 5. Writes a ZERO-PII, ZERO-VERDICT Jira issue property (`schemaVersion: 3`).
 */
export async function appendHumanApproval(issueKey, approvalEntry, { idempotencyKey = '' } = {}) {
  const normalizedIdem = String(idempotencyKey || '').trim() || crypto.randomUUID();
  const idemKey = `approval-idem:${issueKey}:${normalizedIdem}`;
  const requestHash = computeApprovalRequestHash(approvalEntry);

  const commitIdemAndPointers = async (entryKey, entry) => {
    let pointerCommitWarning = null;
    try {
      const [currentSeqMeta, currentLatest] = await Promise.all([
        activeKvs.get(`approval-seq:${issueKey}`),
        activeKvs.get(`approval:${issueKey}`)
      ]);
      const highestSeq = Math.max(
        Number(currentSeqMeta?.latestSequence) || 0,
        Number(currentLatest?.sequence) || 0,
        entry.sequence
      );
      const shouldUpdateLatest = entry.sequence >= highestSeq;
      const committedReceipt = {
        state: 'COMMITTED',
        requestHash,
        approverAccountId: entry.approverAccountId || entry.reviewerAccountId || '',
        entryKey,
        entryId: entry.entryId,
        sequence: entry.sequence,
        committedAt: new Date().toISOString()
      };
      const nextSeqMeta = {
        latestSequence: highestSeq,
        latestEntryKey: shouldUpdateLatest ? entryKey : currentSeqMeta?.latestEntryKey || entryKey,
        updatedAt: new Date().toISOString()
      };

      if (typeof activeKvs.transact === 'function') {
        const tx = activeKvs.transact().set(idemKey, committedReceipt).set(`approval-seq:${issueKey}`, nextSeqMeta);
        if (shouldUpdateLatest) {
          tx.set(`approval:${issueKey}`, entry);
        }
        await tx.execute();
      } else {
        await activeKvs.set(idemKey, committedReceipt);
        await activeKvs.set(`approval-seq:${issueKey}`, nextSeqMeta);
        if (shouldUpdateLatest) {
          await activeKvs.set(`approval:${issueKey}`, entry);
        }
      }
    } catch (err) {
      pointerCommitWarning = `Latest pointer sync warning (entry durably saved): ${err.message}`;
    }
    return pointerCommitWarning;
  };

  // 1. Reservation-first atomic idempotency claim
  const pendingClaim = {
    state: 'PENDING',
    requestHash,
    approverAccountId: approvalEntry.approverAccountId || approvalEntry.reviewerAccountId || '',
    createdAt: new Date().toISOString(),
    entryKey: null,
    entryId: null,
    sequence: null
  };

  let ownsClaim = false;
  try {
    await activeKvs.set(idemKey, pendingClaim, { keyPolicy: 'FAIL_IF_EXISTS' });
    ownsClaim = true;
  } catch (err) {
    if (!isKeyExistsConflict(err)) {
      throw err;
    }
    // Another request (concurrent or prior partial-failure retry) already claimed this idempotencyKey!
    for (let waitAttempt = 0; waitAttempt < 8; waitAttempt += 1) {
      const existingClaim = await activeKvs.get(idemKey);
      if (existingClaim && existingClaim.requestHash && existingClaim.requestHash !== requestHash) {
        throw new Error(
          'Idempotency key conflict: this request key was already used with a different decision, signer, or evidence fingerprint.'
        );
      }
      if (existingClaim?.state === 'COMMITTED' && existingClaim.entryKey) {
        const existingEntry = await activeKvs.get(existingClaim.entryKey);
        if (existingEntry) {
          const history = await loadApprovalHistory(issueKey);
          return {
            approval: existingEntry,
            history,
            idempotentReplay: true,
            pointerCommitWarning: null,
            mirrorStatus: { ok: true, skippedReplay: true }
          };
        }
      }

      // Check whether the winning writer already persisted the entry (even if its transact() failed!)
      const historyNow = await loadApprovalHistory(issueKey);
      const matchedEntry = historyNow.find((e) => e.idempotencyKey === normalizedIdem);
      if (matchedEntry) {
        const matchedKey = formatApprovalEntryKey(issueKey, matchedEntry.sequence);
        const repairWarning = await commitIdemAndPointers(matchedKey, matchedEntry);
        const repairedHistory = await loadApprovalHistory(issueKey);
        return {
          approval: matchedEntry,
          history: repairedHistory,
          idempotentReplay: true,
          pointerCommitWarning: repairWarning,
          mirrorStatus: { ok: true, skippedReplay: true }
        };
      }

      // Briefly yield so an in-flight concurrent winner can finish its FAIL_IF_EXISTS entry write
      if (waitAttempt < 7) {
        await sleepMs(15);
      }
    }

    // Re-check once more; if still no entry exists at all, recover the orphaned PENDING claim
    const finalCheckHistory = await loadApprovalHistory(issueKey);
    const matchedAfterWait = finalCheckHistory.find((e) => e.idempotencyKey === normalizedIdem);
    if (matchedAfterWait) {
      const matchedKey = formatApprovalEntryKey(issueKey, matchedAfterWait.sequence);
      const repairWarning = await commitIdemAndPointers(matchedKey, matchedAfterWait);
      return {
        approval: matchedAfterWait,
        history: await loadApprovalHistory(issueKey),
        idempotentReplay: true,
        pointerCommitWarning: repairWarning,
        mirrorStatus: { ok: true, skippedReplay: true }
      };
    }
    ownsClaim = true;
  }

  if (!ownsClaim) {
    throw new Error('Could not establish idempotency ownership for approval request.');
  }

  // 2a. Preserve any legacy v2 Jira issue-property approval in restricted KVS BEFORE touching Jira property
  await preserveLegacyPropertyApprovalIfPresent(issueKey);

  // 2b. Preserve any pre-atomic legacy single KVS record (`approval:<issueKey>`) into `000001`
  const preExistingSingle = await activeKvs.get(`approval:${issueKey}`);
  if (preExistingSingle && preExistingSingle.decision) {
    const legacySeq = Number(preExistingSingle.sequence) || 1;
    const legacyKey = formatApprovalEntryKey(issueKey, legacySeq);
    const alreadyMigrated = await activeKvs.get(legacyKey);
    if (!alreadyMigrated) {
      const hasV3Fp = Boolean(preExistingSingle.approvedMemoFingerprint && preExistingSingle.entryId);
      const preservedLegacy = {
        entryId: preExistingSingle.entryId || `legacy-${legacySeq}-${preExistingSingle.approvedAt || 'unknown'}`,
        sequence: legacySeq,
        trustLevel: hasV3Fp ? 'VERIFIED_KVS_AUDIT' : 'LEGACY_PRE_V3_KVS',
        ...(hasV3Fp ? {} : { migratedFromLegacyKvs: true }),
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

  // 3. Claim the next monotonic sequence slot atomically with FAIL_IF_EXISTS
  let claimedEntry = null;
  let claimedKey = null;

  for (let attempt = 0; attempt < MAX_ALLOCATION_RETRIES; attempt += 1) {
    const [currentHistory, seqMeta] = await Promise.all([
      loadApprovalHistory(issueKey),
      activeKvs.get(`approval-seq:${issueKey}`)
    ]);
    const maxSeq = Math.max(
      Number(seqMeta?.latestSequence) || 0,
      currentHistory.reduce((m, e) => Math.max(m, Number(e.sequence) || 0), 0)
    );
    const nextSeq = maxSeq + 1;
    const entryKey = formatApprovalEntryKey(issueKey, nextSeq);
    const candidateEntry = {
      entryId: `apr-${nextSeq}-${crypto.randomUUID().slice(0, 8)}`,
      sequence: nextSeq,
      idempotencyKey: normalizedIdem,
      requestHash,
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
        continue;
      }
      throw err;
    }
  }

  if (!claimedEntry || !claimedKey) {
    throw new Error('Could not allocate an atomic approval sequence slot after maximum retries due to high concurrency.');
  }

  // 4. Commit idempotency receipt + monotonic sequence meta + latest pointer atomically
  const pointerCommitWarning = await commitIdemAndPointers(claimedKey, claimedEntry);

  const finalHistory = await loadApprovalHistory(issueKey);
  const latestEntry = finalHistory[finalHistory.length - 1] || claimedEntry;

  // 5. Minimal ZERO-PII, ZERO-VERDICT Jira issue property mirror (schemaVersion 3:
  //    NO approverAccountId, NO reviewerName, NO hiring decision verdict, NO rationale)
  const minimalMirror = {
    schemaVersion: 3,
    hasHumanReview: true,
    sequence: latestEntry.sequence,
    approvedAt: latestEntry.approvedAt,
    approvedMemoFingerprint: latestEntry.approvedMemoFingerprint || null,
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

  // If a parent page is specified, verify caller can access it AND it belongs to targetSpaceId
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
      // ONLY fall through to create a new page if the prior page was deleted (404).
      // If the prior restricted page returned 403/5xx, STOP immediately so we never create a new unrestricted root page!
      if (err?.status !== 404) {
        throw new Error(
          `Cannot safely update existing Confluence page ${existingPageId} (${err.message}). Aborted without creating a new root page so existing page restrictions are preserved.`
        );
      }
    }

    if (existing) {
      const sameSpace = String(existing.spaceId) === targetSpaceId;
      const ownedByThisIssue = String(existing.bodyStorage || '').includes(expectedOwnershipMarker);
      if (sameSpace && ownedByThisIssue) {
        // Fail closed on update errors — NEVER silently create a new unrestricted root page if PUT fails!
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
