# Privacy Policy — Interview Loop Kit

**Effective Date:** November 29, 2026  
**Publisher:** NeedPair (`Dae Rim Lee`)  
**Contact:** [needpairteam@gmail.com](mailto:needpairteam@gmail.com)

Interview Loop Kit is an Atlassian Forge app (**Runs on Atlassian** eligible) that executes inside Atlassian's Forge runtime without making direct calls to third-party APIs.

---

## 1. Data the App Reads & Writes (User-Scoped Permissions & Source Visibility)
All Jira and Confluence requests execute under the invoking user's permissions (`api.asUser()`) so Jira and Confluence enforce existing project, issue, space, and page access controls:
- **Confluence (read & explicit user-triggered write):** Reads job description pages and space lists the invoking user can view. Before returning a Confluence-sourced Interview Kit, memo, or export, the app re-verifies that the invoking user still has Confluence read access to the source JD page (`api.asUser()`). Writes Confluence pages **only** when a user explicitly selects a target Confluence space (and optional restricted parent page) and triggers *Publish Kit to Confluence*, *Publish Decision Brief to Confluence*, or *Load Fictional Demo Loop* (with a Confluence space selected).
- **Jira (read & write on issues/projects where the invoking user has permission):** Reads issue details (including `subtasks` and `issuelinks`), paginated comments, project issue types, and the signed-in user's profile/permissions (`/rest/api/3/myself`, `/rest/api/3/user`, `/rest/api/3/mypermissions`). Jira comments carrying role or group visibility restrictions (`comment.visibility`) are **excluded** from shared issue-wide KVS memos and exports to preserve Jira comment visibility boundaries. Writes candidate issues, role-based interview tasks, optional opt-in draft/audit comments, and minimal non-PII status issue properties.

## 2. Where Data Is Stored & Minimization Rules
The app makes **zero direct calls to third-party APIs** and persists data strictly inside Atlassian-managed storage on the customer's site:
- **Forge Key-Value Store (`@forge/kvs`, app-isolated per product installation):**
  - Generated interview kit (`kit:<issueKey>`), synthesized unrestricted draft decision memo (`memo:<issueKey>`), atomic append-only human decision audit entries (`approval-entry:<issueKey>:NNNNNN`), idempotency receipts (`approval-idem:<issueKey>:<key>`), monotonic sequence metadata (`approval-seq:<issueKey>`), preserved pre-v3 legacy references (`legacy-approval-ref:<issueKey>`), sub-task references, app-created comment IDs, and published Confluence page references.
  - **Atlassian User Privacy Guideline compliance (`accountId`-only storage):** New v3 KVS audit entries store `approverAccountId` only (alongside UTC timestamp, evidence fingerprint, decision, and rationale) and do **not** cache personal display names or email addresses. Display names are resolved live via Jira's user API when rendered so Atlassian account profile updates or anonymizations are reflected automatically.
- **Jira Issue Properties (strictly ZERO-PII, ZERO-VERDICT mirrors — `schemaVersion: 3`):**
  - `interview-loop-kit`, `interview-loop-memo`, and `interview-loop-approval` store only non-PII operational metadata (schema/kit/memo version, timestamps, counts, `hasHumanReview`, sequence number, and evidence version fingerprint).
  - User identifiers (`approverAccountId`, `reviewerAccountId`), personal display names (`reviewerName`), hiring verdicts (`decision`), free-text rationales, JD excerpts, and feedback quotes are **never** written to Jira entity properties.
  - Pre-v3 legacy issue-property decisions are preserved once inside restricted KVS (`legacy-approval-ref:<issueKey>`, tagged `UNVERIFIED_LEGACY_REFERENCE`) before the Jira issue property is updated to `schemaVersion: 3`.
- **Confluence Published Pages (user-selected space & optional restricted parent page):**
  - Published Decision Briefs omit raw `accountId` values, anonymize interviewer personal names (`Panelist #1`, `Panelist #2`, …), and consistently redact protected-characteristic phrases across **every** section (Observable Evidence, Strengths, Concerns, Vague Judgements, and Rationale).
  - Published pages inherit the viewing permissions of the Confluence space (and optional parent page) chosen by the user. If updating an existing app-owned page fails, publishing aborts rather than creating a new unrestricted root page.
- **Opt-In Jira Audit Comments:**
  - Disabled by default (`postAuditComment: false`). When explicitly opted in by the approving user, omits raw `accountId` and posts only the entry number, decision, evidence fingerprint, timestamp, acknowledgement status, and rationale onto the Jira issue.
- **Forge Runtime Logs:**
  - Short operational log lines record action names and Jira issue keys only (no user `accountId`, display name, or candidate feedback text).

## 3. Data-Handling Boundaries (Forge, Rovo, and MCP)
- **No direct third-party egress:** `manifest.yml` declares zero `permissions.external` entries and zero webtriggers. Deterministic kit generation and feedback analysis execute in Node.js 24 inside Forge.
- **Rovo & MCP boundary:** When a customer invokes Atlassian Rovo Chat or connects an external MCP client to `rovo:mcp`, Atlassian Rovo and the customer's connected MCP client are governed by their respective Atlassian / client data-handling terms.
- **No analytics, tracking, advertising, or data sale:** NeedPair does not collect, export, sell, or share customer data.

## 4. Data Retention, Deletion & User Privacy Requests
- **Live display-name resolution:** Because v3 KVS audit entries store `approverAccountId` only (no cached display names or emails), Atlassian account renames or right-to-be-forgotten anonymizations in Jira Cloud automatically propagate on render.
- **Uninstalling the app:** Removing Interview Loop Kit from your Atlassian site deletes Forge KVS data according to Atlassian Forge's standard post-uninstall retention lifecycle.
- **Jira & Confluence artifacts:** Deleting a Jira issue removes its Jira comments and issue properties, **but does not automatically delete separately published Confluence pages or Forge KVS entries**. Confluence pages can be archived or deleted directly in Confluence by authorized space administrators.
- **Personal data inquiries & deletion requests:** Because this Runs-on-Atlassian app has no external backend server, it does not declare external GDPR polling webhooks; site administrators should minimize sensitive personal data in candidate feedback notes and contact **needpairteam@gmail.com** for any privacy or deletion inquiries.

## 5. Demo Data
All demonstration datasets (`src/domain/demoSeedData.js`, `scripts/seed-demo.mjs`) use 100% fictional organizations (*Oakridge Pediatric Clinic & Early Care Hub*), fictional candidates (*Priya Nair*, *Jordan Alvarez*, *Sam Rivera*), and fictional interviewers (*Dr. Hannah Sato*, *Marcus Bennett*, *Elena Ortiz*).
