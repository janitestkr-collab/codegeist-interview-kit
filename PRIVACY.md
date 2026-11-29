# Privacy Policy — Interview Loop Kit

**Effective Date:** November 29, 2026  
**Publisher:** NeedPair (`Dae Rim Lee`)  
**Contact:** [needpairteam@gmail.com](mailto:needpairteam@gmail.com)

Interview Loop Kit is an Atlassian Forge app (**Runs on Atlassian** eligible) that executes inside Atlassian's Forge runtime without making direct calls to third-party APIs.

---

## 1. Data the App Reads & Writes (User-Scoped Permissions & Source Visibility)
All Jira and Confluence requests execute under the invoking user's permissions (`api.asUser()`) so Jira and Confluence enforce existing project, issue, space, and page access controls:
- **Confluence (read & explicit user-triggered write):** Reads job description pages and space lists the invoking user can view. Before returning a Confluence-sourced Interview Kit, computing a memo, creating role-based interview tasks, or publishing, the app re-verifies that the invoking user still has Confluence read access to the source JD page (`api.asUser()`). Writes Confluence pages **only** when a user explicitly selects a target Confluence space (and optional restricted parent page) and triggers *Publish Kit to Confluence*, *Publish Decision Brief to Confluence*, or *Load Fictional Demo Loop* (with a Confluence space selected).
- **Jira (read & write on issues/projects where the invoking user has permission):** Reads issue details (`subtasks`, `issuelinks`), paginated comments, project issue types, and the signed-in user's profile/permissions (`/rest/api/3/myself`, `/rest/api/3/user`, `/rest/api/3/mypermissions`). Jira comments carrying role or group visibility restrictions (`comment.visibility`) are **excluded** from shared memos, evidence fingerprints, public Jira draft comments, and Confluence exports. Writes candidate issues, role-based interview tasks (omitting Confluence JD excerpts and omitting parent candidate summaries on fallback linked Tasks), and optional opt-in draft/audit comments.

## 2. Where Data Is Stored & Minimization Rules (`v3.2.0`)
The app makes **zero direct calls to third-party APIs** and persists data strictly inside Atlassian-managed storage on the customer's site:
- **Forge Key-Value Store (`@forge/kvs`, app-isolated per product installation):**
  - `kit:<issueKey>`: Role competencies, STAR questions, 1–4 rubrics, and Do-Not-Ask reference guardrails (no personal user data; source Confluence page access re-verified on every read).
  - `memo-meta:<issueKey>`: Non-PII analysis timestamp and SHA-256 `evidenceFingerprint` **only**. Candidate comment quotes, interviewer display names, author keys, comment counts, and draft markdown are **never persisted to KVS**; they are computed live per caller from `api.asUser()` unrestricted Jira comments so comment edits, visibility restrictions, or deletions take effect immediately.
  - `decision:<issueKey>:<evidenceFingerprint>`: Single immutable human decision per `(issueKey, evidenceFingerprint)` written atomically via `keyPolicy: 'FAIL_IF_EXISTS'`. Stores `approverAccountId` (never caches display names or emails; display names are resolved live via Jira REST API on render), UTC timestamp, evidence fingerprint, decision, and user-entered rationale.
  - `subtasks:<issueKey>`, `published:<issueKey>`, `app-comments:<issueKey>`: Operational Jira/Confluence ID references only.
- **Jira Issue Properties (ZERO writes in `v3.2.0`):**
  - `v3.2.0` does **not** write any data to Jira entity properties (`interview-loop-kit`, `interview-loop-memo`, or `interview-loop-approval`).
  - Pre-v3 legacy Jira issue properties created by earlier installations (`v2.0.0`) are read strictly **read-only** (never overwritten or deleted by the app) and displayed separately as `UNVERIFIED_LEGACY_REFERENCE` when present. Site administrators can remove pre-v3 legacy issue properties directly in Jira if desired.
- **Confluence Published Pages (user-selected space & optional restricted parent page):**
  - Published Decision Briefs omit raw `accountId` values, anonymize structured interviewer column labels (`Panelist #1`, `Panelist #2`, …), and filter protected-characteristic pattern matches across rendered text sections (evidence, strengths, concerns, vague judgements, competency names, follow-ups, rationale). Free-text rationales are not run through general named-entity scrubbing, so reviewers should avoid typing personal identifiers into free-text rationales.
  - Published pages inherit the viewing permissions of the Confluence space and optional parent page chosen by the user. If the existing page cannot be verified (`404`/`403`/error) or its parent location differs from the selected parent, publishing **aborts** without modifying or creating pages.
- **Opt-In Jira Audit Comments:**
  - Disabled by default (`postAuditComment: false`). When explicitly opted in by the approving user, omits raw `accountId` and posts only the entry ID, decision, evidence fingerprint, timestamp, acknowledgement status, and rationale onto the Jira issue.
- **Forge Runtime Logs:**
  - Short operational log lines record action names and Jira issue keys only (no user `accountId`, display name, or candidate feedback text).

## 3. Data-Handling Boundaries (Forge, Rovo, and MCP)
- **No direct third-party egress:** `manifest.yml` declares zero `permissions.external` entries and zero webtriggers. Deterministic kit generation and feedback analysis execute in Node.js 24 inside Forge.
- **Rovo & MCP boundary:** When a customer optionally invokes Atlassian Rovo Chat or connects an external MCP client to `rovo:mcp`, Atlassian Rovo and the customer's connected MCP client are governed by their respective Atlassian / client data-handling terms.
- **No analytics, tracking, advertising, or data sale:** NeedPair does not collect, export, sell, or share customer data.

## 4. Data Retention, User Privacy Requests & Account Anonymization
- **Minimal stored personal data:** Because `v3.2.0` computes memos live (storing zero interviewer names or candidate quotes in KVS) and stores `approverAccountId` only (never caching display names/emails), Jira Cloud profile renames or account anonymizations propagate automatically on render.
- **In-app Project Administrator account anonymization (`anonymizeApproverAccount`):** Jira Project Administrators (`ADMINISTER_PROJECTS`) can invoke `anonymizeApproverAccount` for any issue to replace a specified closed/erased `accountId` with `'ERASED_USER'` (and remove any legacy cached `reviewerName`) across KVS decision records while preserving the hiring decision and timestamp.
- **Personal Data Reporting API boundary:** Because this Runs-on-Atlassian app has no external backend server and requests only 7 minimal Jira/Confluence/storage scopes (not `report:personal-data`), it does not run automated scheduled GDPR polling webhooks; site administrators should use the Project Admin anonymization action or uninstall the app to clear site KVS storage (purged after Atlassian Forge's standard post-uninstall retention window), or contact **needpairteam@gmail.com** for privacy assistance.
- **Jira & Confluence artifacts:** Deleting a Jira issue removes its Jira comments and issue properties, **but does not automatically delete separately published Confluence pages or Forge KVS entries**. Confluence pages can be archived or deleted directly in Confluence by authorized space administrators.

## 5. Demo Data
All demonstration datasets (`src/domain/demoSeedData.js`, `scripts/seed-demo.mjs`) use 100% fictional organizations (*Oakridge Pediatric Clinic & Early Care Hub*), fictional candidates (*Priya Nair*, *Jordan Alvarez*, *Sam Rivera*), and fictional interviewers (*Dr. Hannah Sato*, *Marcus Bennett*, *Elena Ortiz*).
