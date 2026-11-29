/**
 * Pure decision-model rules (see docs/DECISION_MODEL.md).
 *
 * - The latest decision is the highest log sequence number (commit order), never "the record
 *   that happens to match the live evidence".
 * - Only the latest decision is compared with the live evidence fingerprint.
 * - A kit built from different JD content than the live source can never back a current decision.
 * - A failed strongly consistent read yields UNAVAILABLE, never "no decision".
 */

export const DECISION_STATUS = Object.freeze({
  NONE: 'NONE',
  CURRENT: 'CURRENT',
  STALE: 'STALE',
  UNAVAILABLE: 'UNAVAILABLE'
});

export const STALE_REASON = Object.freeze({
  LEGACY_UNBOUND: 'LEGACY_UNBOUND',
  KIT_OUTDATED: 'KIT_OUTDATED',
  EVIDENCE_CHANGED: 'EVIDENCE_CHANGED'
});

const UNBOUND_TRUST_LEVELS = new Set(['LEGACY_PRE_V3_KVS', 'UNVERIFIED_LEGACY_REFERENCE']);

/**
 * True when the stored kit was not built from the live JD source content (or cannot prove it).
 */
export function isKitOutdated(kit, liveSourceContentHash) {
  if (!kit) return false;
  const storedHash = kit.source?.contentHash || null;
  if (!storedHash || !liveSourceContentHash) return true;
  return storedHash !== liveSourceContentHash;
}

/**
 * True when a decision record carries no verifiable evidence binding.
 */
export function isUnboundDecision(decision) {
  return !decision?.approvedMemoFingerprint || UNBOUND_TRUST_LEVELS.has(decision?.trustLevel);
}

/**
 * Map the single latest decision onto exactly one status for every surface.
 */
export function deriveDecisionView({
  latestDecision = null,
  liveEvidenceFingerprint = null,
  kitOutdated = false,
  readStatus = 'OK'
} = {}) {
  if (readStatus === 'UNAVAILABLE') {
    return { decisionStatus: DECISION_STATUS.UNAVAILABLE, staleReason: null, approvalIsCurrent: false };
  }
  if (!latestDecision || !latestDecision.decision) {
    return { decisionStatus: DECISION_STATUS.NONE, staleReason: null, approvalIsCurrent: false };
  }
  let staleReason = null;
  if (isUnboundDecision(latestDecision)) {
    staleReason = STALE_REASON.LEGACY_UNBOUND;
  } else if (kitOutdated) {
    staleReason = STALE_REASON.KIT_OUTDATED;
  } else if (!liveEvidenceFingerprint || latestDecision.approvedMemoFingerprint !== liveEvidenceFingerprint) {
    staleReason = STALE_REASON.EVIDENCE_CHANGED;
  }
  return staleReason
    ? { decisionStatus: DECISION_STATUS.STALE, staleReason, approvalIsCurrent: false }
    : { decisionStatus: DECISION_STATUS.CURRENT, staleReason: null, approvalIsCurrent: true };
}

/**
 * Order decisions for history display: pre-log records by approvedAt, then log records by sequence.
 * The last element is the latest decision.
 */
export function orderDecisionHistory(records = []) {
  return [...records].sort((a, b) => {
    const aSeq = Number(a?.logSeq || 0);
    const bSeq = Number(b?.logSeq || 0);
    if (aSeq && bSeq) return aSeq - bSeq;
    if (aSeq !== bSeq) return aSeq ? 1 : -1;
    const aLegacy = isUnboundDecision(a) ? 0 : 1;
    const bLegacy = isUnboundDecision(b) ? 0 : 1;
    if (aLegacy !== bLegacy) return aLegacy - bLegacy;
    return String(a?.approvedAt || '').localeCompare(String(b?.approvedAt || ''));
  });
}
