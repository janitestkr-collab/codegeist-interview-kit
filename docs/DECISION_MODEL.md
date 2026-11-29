# Decision Model (v3.5.1)

This is the single definition of what a hiring decision is in Interview Loop Kit, which one is
"current", and how every surface reads it. Code that disagrees with this page is a bug.

- Pure rules: `src/domain/decisionModel.js`
- Storage: `src/services/atlassianService.js` (`loadIssueDecisions`, `recordDecision`)
- The one read path every surface uses: `readCurrentDecisionView()` in `src/index.js`
- Regression suite: `test/audit-scenarios.test.mjs` (every audit scenario from G3 to G3g)

## 1. Decision kinds

| Kind | Where it comes from | Can it be CURRENT? |
| --- | --- | --- |
| Human decision (`PROCEED_TO_OFFER`, `FOLLOW_UP_INTERVIEW`, `HOLD_MORE_EVIDENCE`, `DO_NOT_PROCEED`) | Recorded by an authenticated Jira user with browse + edit + (transition or project admin) permission, through the panel only | Yes, when bound to the live evidence (section 4) |
| Legacy pre-v3 KVS decision (`LEGACY_PRE_V3_KVS`) | v2.x `approval:` / `approvalHistory:` / `approval-entry:` keys | Never (no evidence binding) |
| Legacy Jira property reference (`UNVERIFIED_LEGACY_REFERENCE`) | v2.x `interview-loop-approval` issue property, read-only | Never, and never part of the decision history |

The app never creates a decision on its own. Rovo / MCP actions can read decisions but cannot record one.

## 2. Which decision is the latest

There is exactly one **latest decision** per issue. It is chosen by **commit order**, not by
evidence and not by wall-clock time:

1. Every new human decision is appended to an issue-local log with a sequence number
   (`seq` = 1, 2, 3 …). The sequence slot is claimed with a single conditional write
   (`FAIL_IF_EXISTS`), so two decisions can never share a slot.
2. The latest decision is the record with the **highest sequence number**.
3. Only if no log record exists (data written before v3.5.0), the latest is the newest
   pre-log record by `approvedAt` (v3.2–v3.4 records first, then pre-v3 legacy records).

`approvedAt` (server UTC time) is shown to people but never used to pick the latest log record.
A decision that is not the latest is history. **History never becomes current again**, even if
the evidence later returns to exactly what an older decision saw (audit G3f-1).

## 3. Binding to the evidence fingerprint

Each decision stores `approvedMemoFingerprint`: the SHA-256 evidence fingerprint the approver
reviewed. The fingerprint covers:

- the stored kit's evaluation criteria (competency ids, names, owners, questions, follow-ups,
  look-for text, rubrics, matched keywords, probes, kit version, role, setting, source ref);
- the **live** source JD content hash (Confluence page body or Jira description);
- every unrestricted, non-app Jira comment visible to the caller (id, author account, body);
- whether the comment history was truncated;
- since v3.5.1, the kit's ambiguous competency positions (`ambiguousCompetencyNumbers`, section 10)
  — included **only when the list is non-empty**, so a kit without ambiguous positions has exactly
  the v3.5.0 fingerprint and decisions recorded by v3.5.0 stay current after the upgrade. When the
  list is non-empty, a number-only reference can stop counting without any other change (for example
  rows swapped and swapped back), and the decision correctly becomes stale.

Volatile timestamps (kit `generatedAt`, comment `updated`) are excluded, so rebuilding a kit
from identical content keeps the same fingerprint.

## 4. Status of the latest decision

`deriveDecisionView()` maps the latest decision to exactly one status:

| Status | Rule (checked in this order) | `approvalIsCurrent` |
| --- | --- | --- |
| `UNAVAILABLE` | Any strongly consistent read needed to find the latest decision failed | `false` |
| `NONE` | No decision of any kind | `false` |
| `STALE` (`LEGACY_UNBOUND`) | Latest decision has no evidence fingerprint (pre-v3) | `false` |
| `STALE` (`KIT_OUTDATED`) | The stored kit was built from different JD content than the live source (or the kit has no source hash) | `false` |
| `STALE` (`EVIDENCE_CHANGED`) | Latest decision fingerprint differs from the live fingerprint | `false` |
| `CURRENT` | Latest decision fingerprint equals the live fingerprint and the kit matches the live source | `true` |

Only the latest decision is ever compared with the live fingerprint.

## 5. Invalidation

A decision stops being current, on every surface at the same moment, when any of these change:
a non-app unrestricted comment is added, edited, deleted, restricted or un-restricted; the JD
source content changes (even before anyone refreshes the kit); the kit is refreshed with
different criteria. Nothing is deleted: the decision stays in history and stays the latest
until a newer decision is recorded.

### Kit outdated (audit G3f-2)

If the live JD hash differs from the hash the stored kit was built from, the reviewer would be
judging against criteria that no longer exist. In that state `recordHumanApproval` is refused
with `kitOutdated: true` until someone with Jira edit permission runs **Refresh Interview Kit**.
Custom-competency criteria text is not stored in KVS; the panel shows it from the live JD after
the caller's source access is re-verified, so the screen and the fingerprint always describe the
same JD version.

## 6. Recording a decision

`recordHumanApproval` (panel only) runs, in order:

1. Authenticated account, Jira permission, rationale ≥ 10 characters, `expectedMemoFingerprint` present.
2. Source JD access re-verified; kit must not be outdated.
3. Live memo recomputed; `memo-meta` fingerprint, `expectedMemoFingerprint` and live fingerprint must all match.
4. Governance gate (decision allow-list, strict boolean acknowledgement, truncation blocks offers).
5. `recordDecision()` reads the latest decision with strongly consistent reads. If that read
   fails, nothing is written.
6. If the latest record has the same request hash (same approver, decision, rationale,
   fingerprint, acknowledgement), the call is an **idempotent replay** and returns that record.
7. If the caller sent `expectedLatestDecisionId` and the latest decision is a different one, the
   call is refused (`staleDecisionView`): someone else decided after the caller loaded the page.
8. If the latest decision is already bound to this exact fingerprint, the call is refused
   (`alreadyDecidedForEvidence`). New evidence or a criteria change is needed first.
9. Otherwise the record is written to slot `latest seq + 1` with `FAIL_IF_EXISTS`. A conflict
   re-reads the slot: same request hash → replay; same fingerprint → `alreadyDecidedForEvidence`;
   anything else → `concurrentDecisionRecorded` (reload and review again).
10. The PII-free head pointer is advanced. If that write fails the decision is still durable,
    because readers probe forward from the head (section 7).

## 7. Storage layout

| Key | Content | Written by |
| --- | --- | --- |
| `decision:<issueKey>:log-<seq 6 digits>` | One decision: decision, rationale (all email addresses removed, internationalized ones included), `approverAccountId`, `approvedAt`, fingerprint, acknowledgement, request hash, `logSeq` | `recordDecision` only (`FAIL_IF_EXISTS`) |
| `decision-head:<issueKey>` | `{ seq, entryId, updatedAt }` only — no account id, no rationale | `recordDecision` (best effort) |
| `decision:<issueKey>:<fingerprint>`, `latest-decision:<issueKey>`, `decision-index:<issueKey>` | v3.2–v3.4 records | read-only since v3.5.0 (admin cleanup may anonymize) |
| `approval:`, `approvalHistory:`, `approval-entry:`, `legacy-approval-ref:` | pre-v3 records | read-only (admin cleanup may anonymize) |

**Finding the latest log record:** read `decision-head` (strongly consistent `get`), then `get`
slot `seq + 1`, `seq + 2` … until a slot is empty. Only direct `get` calls are used, never the
eventually consistent prefix query, so a decision committed just before a 503 or during
list-query lag is still found (audits G3e-2, G3f-3). History is loaded the same way (direct
`get` of slots 1 … latest, newest 100 kept for display) plus the read-only pre-log records.

## 8. Unavailable state

If any strongly consistent read needed to determine the latest decision fails, the result is
`decisionReadStatus: 'UNAVAILABLE'`. Then:

- the panel shows "Decision Status Unavailable" (never "Memo Not Drafted" or "Draft") and disables recording and publishing;
- the hub marks the row `UNAVAILABLE`, does not count it as "no decision", and reports `kpis.decisionUnavailableCount`;
- `get-interview-kit` returns `memoStatus: 'DECISION_STATUS_UNAVAILABLE'`;
- Decision Brief publishing is refused (`decisionStatusUnavailable: true`);
- recording is refused before any write;
- admin cleanup returns `FAILED_UNAVAILABLE`.

A failed panel or hub reload clears the previously rendered state (`applyLoadResult`), so an
old badge or zero-filled KPI is never shown as if it were current.

## 9. One read path for every surface

`readCurrentDecisionView()` computes the live fingerprint, the kit-outdated flag, loads the
decision log, and returns `{ decisionStatus, staleReason, approvalIsCurrent, latestDecision,
decisions, decisionReadStatus, … }`. The Jira issue panel, the Hiring Loop Hub, the
`get-interview-kit` and `analyze-candidate-feedback` actions, Decision Brief publishing, and the
post-write response of `recordHumanApproval` all call it. No surface selects a decision itself.

## 10. Competency references in feedback (audit G3f-4)

Scores are attached to competencies through order- and title-independent references:

- Custom competencies get `stableRef` `CC-XXXXXXXX` and id `custom-xxxxxxxx`, derived from a hash
  of the normalized competency name (the title itself never appears in ids, tasks or comments).
- Structured feedback and interviewer tasks write `Custom Competency #N [CC-XXXXXXXX] (score/4)`.
  The ref, not the number, decides the competency. An unknown ref is not scored.
- A number-only reference (`Custom Competency #N`, `Competency #N`, written before v3.5.0) is
  scored only while position N exists and has never pointed at a different competency in this
  kit's history (`kit.ambiguousCompetencyNumbers`). Otherwise it is not scored and is never
  re-routed by keyword matching (v3.5.1).
- Every reference that cannot be resolved is listed in `memo.unresolvedCompetencyReferences`
  and in the memo's concerns, so a person re-reviews it. Renaming a competency is treated as a
  new competency.

Interviewer identity for calibration is the Jira author account plus the optional
`Interviewer:` label: two accounts with the same display name are two interviewers; one
account editing its own score is one interviewer; one demo account posting several labelled
panelists stays several panelists.

## 11. What this model does not promise

- It records the latest human decision and keeps earlier ones as history; it is not a
  tamper-proof legal ledger (project administrators can anonymize account ids, and site
  administrators control Forge storage).
- Two people deciding at the same moment: one wins, the other is told to reload. Nothing is
  merged automatically.
- Display order of pre-v3.5 records relies on their stored `approvedAt` timestamps.
- Live Forge KVS behaviour under real concurrency is exercised with an in-memory mock, not in
  the cloud.
