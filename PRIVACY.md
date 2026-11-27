# Privacy Policy — Interview Loop Kit

**Effective Date:** November 27, 2026  
**Publisher:** NeedPair (`Dae Rim Lee`)  
**Contact:** [needpairteam@gmail.com](mailto:needpairteam@gmail.com)

Interview Loop Kit is an Atlassian Forge app (**Runs on Atlassian** eligible) that runs entirely inside Atlassian's cloud infrastructure on your Atlassian site.

---

## 1. Data the App Reads
When invoked by a user (through the Jira Issue Panel, the `Interview Kit Builder` Rovo Agent, or the `Interview Loop Kit MCP` actions), the app reads only the Atlassian site data required to build structured interview kits and analyze interviewer notes:
- **Confluence (read-only):** Job description page title, body text, and space metadata for pages you reference or search.
- **Jira (read/write on issues where invoked):** Issue summary, description, labels, comments (interviewer feedback), and app-scoped issue properties.

## 2. Data the App Stores (100% Inside Atlassian)
All data persisted by Interview Loop Kit stays strictly inside Atlassian-managed storage on the customer's own Atlassian Cloud site:
- **Forge Key-Value Store (`@forge/kvs`)** and **Jira Issue Properties** (`interview-loop-kit`, `interview-loop-memo`, `interview-loop-approval`):
  - Generated interview kit (role title, competencies, questions, 1–4 rubric, Do-Not-Ask guardrails, source Confluence page ID).
  - Synthesized draft decision memo (evidence matrix, missing scores, vague-feedback flags, calibration splits).
  - **Human-approval audit record** (when explicitly submitted by a hiring manager): selected decision, written rationale, typed reviewer display name, invoking user's Atlassian `accountId`, and UTC timestamp.
- **Forge Runtime Logs:** Short operational `INFO` log lines recording the action name, Jira issue key, and invoking Atlassian `accountId` for troubleshooting inside Atlassian Developer Console.

## 3. Zero External Data Egress & No Third-Party Sharing
- **No external servers or third-party services:** `manifest.yml` declares zero `permissions.external` entries and zero webtriggers.
- **No external LLM APIs:** The Forge functions execute deterministically in Node.js 24 inside Atlassian Forge. Conversational Rovo Agent features run natively inside Atlassian Rovo.
- **No analytics, tracking, advertising, or data sale:** NeedPair does not collect, export, sell, or share customer data with any third party.

## 4. Data Retention & Deletion
- **Forge Key-Value Store (`@forge/kvs`):** Uninstalling Interview Loop Kit from your Atlassian site deletes the app's Forge-hosted storage in accordance with Atlassian Forge lifecycle policies.
- **Jira Issue Properties & Draft Comments:** Stored directly on your Jira issues; deleting a Jira issue removes its issue properties and comments, or a Jira administrator can delete the properties (`interview-loop-kit`, `interview-loop-memo`, `interview-loop-approval`) via the Jira Cloud REST API at any time.
- **Forge Runtime Logs:** Retained only within Atlassian's standard Forge log retention window.

## 5. Demo Data
All demonstration scripts, screenshots, and sample videos use 100% fictional organizations (*Oakridge Pediatric Clinic & Early Care Hub*), fictional candidates (*Priya Nair*, *Jordan Alvarez*), and fictional interviewers (*Dr. Hannah Sato*, *Marcus Bennett*, *Elena Ortiz*). Apart from the developer's own Atlassian display name, which appears as assignee/reporter in the screenshots and video, no real personal data is included in the repository or demo materials.

## 6. Contact & Deletion Requests
For questions, support, or privacy inquiries, contact **NeedPair** at **needpairteam@gmail.com**.
