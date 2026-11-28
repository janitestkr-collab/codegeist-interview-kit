# Privacy Policy — Interview Loop Kit

**Effective Date:** November 29, 2026  
**Publisher:** NeedPair (`Dae Rim Lee`)  
**Contact:** [needpairteam@gmail.com](mailto:needpairteam@gmail.com)

Interview Loop Kit is an Atlassian Forge app (**Runs on Atlassian** eligible) that executes inside Atlassian's Forge runtime without making direct calls to third-party APIs.

---

## 1. Data the App Reads & Writes (User-Scoped Permissions)
All Jira and Confluence requests execute under the invoking user's permissions (`api.asUser()`) so Jira and Confluence enforce existing project, issue, space, and page access controls:
- **Confluence (read & explicit user-triggered write):** Reads job description pages and space lists the invoking user can view. Writes Confluence pages **only** when a user explicitly selects a target Confluence space and triggers *Publish Kit to Confluence*, *Publish Decision Brief to Confluence*, or *Load Fictional Demo Loop* (with a Confluence space selected).
- **Jira (read & write on issues/projects where the invoking user has permission):** Reads issue details, comments (paginated), project issue types, and the signed-in user's display name/permissions (`/rest/api/3/myself`, `/rest/api/3/mypermissions`). Writes candidate issues, role-based interview sub-tasks, optional opt-in draft/audit comments, and minimal non-PII status issue properties.

## 2. Where Data Is Stored & Minimization Rules
The app makes **zero direct calls to third-party APIs** and persists data strictly inside Atlassian-managed storage on the customer's site:
- **Forge Key-Value Store (`@forge/kvs`, app-isolated per product installation):**
  - Generated interview kit (`kit:<issueKey>`), synthesized draft decision memo (`memo:<issueKey>`), atomic append-only human decision audit entries (`approval-entry:<issueKey>:NNNNNN`, including `approverAccountId`, resolved display name, UTC timestamp, evidence fingerprint, decision, and rationale), sub-task references, and published Confluence page references.
- **Jira Issue Properties (minimal non-PII status & reference mirrors ONLY):**
  - `interview-loop-kit`, `interview-loop-memo`, and `interview-loop-approval` store only non-PII status metadata, counts, timestamps, evidence version fingerprints, and `approverAccountId`. Free-text rationales, JD excerpts, and reviewer display names are **not** written to Jira entity properties.
  - Legacy v2.0 issue-property mirrors created prior to this upgrade are not deleted automatically and are flagged as unverified legacy references if no KVS record exists.
- **Confluence Published Pages (user-selected space only):**
  - Published Decision Briefs omit raw `accountId` values and withhold verbatim protected-characteristic bias excerpts (showing category & guidance only). Published pages inherit the viewing permissions of the Confluence space chosen by the user.
- **Forge Runtime Logs:**
  - Short operational log lines record action names and Jira issue keys only (no user `accountId` or candidate feedback text).

## 3. Data-Handling Boundaries (Forge, Rovo, and MCP)
- **No direct third-party egress:** `manifest.yml` declares zero `permissions.external` entries and zero webtriggers. Deterministic kit generation and feedback analysis execute in Node.js 24 inside Forge.
- **Rovo & MCP boundary:** When a customer uses Atlassian Rovo Chat or connects an external MCP client to `rovo:mcp`, Atlassian Rovo and the customer's connected MCP client are governed by their respective Atlassian / client data-handling terms.
- **No analytics, tracking, advertising, or data sale:** NeedPair does not collect, export, sell, or share customer data.

## 4. Data Retention, Deletion & User Privacy Requests
- **Uninstalling the app:** Removing Interview Loop Kit from your Atlassian site deletes Forge KVS data according to Atlassian Forge's standard post-uninstall retention lifecycle.
- **Jira & Confluence artifacts:** Deleting a Jira issue removes its Jira comments and issue properties, **but does not automatically delete separately published Confluence pages or Forge KVS entries**. Confluence pages can be archived or deleted directly in Confluence by authorized space administrators.
- **Personal data inquiries & deletion requests:** Note that this app currently does not declare `report:personal-data` / automated GDPR polling webhooks; site administrators should minimize sensitive personal data in candidate feedback notes and contact **needpairteam@gmail.com** for any privacy or deletion inquiries.

## 5. Demo Data
All demonstration datasets (`src/domain/demoSeedData.js`, `scripts/seed-demo.mjs`) use 100% fictional organizations (*Oakridge Pediatric Clinic & Early Care Hub*), fictional candidates (*Priya Nair*, *Jordan Alvarez*, *Sam Rivera*), and fictional interviewers (*Dr. Hannah Sato*, *Marcus Bennett*, *Elena Ortiz*).
