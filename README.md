# Interview Loop Kit (Atlassian Forge App)

Built for **Atlassian Codegeist 2026** (Category: **Apps for Business Teams**, with **Rovo Agent** and **Atlassian MCP (`rovo:mcp`)** modules).

## Problem

Small clinics, childcare centres, and lean business teams frequently hire with ad-hoc interview questions and debrief from vague, subjective notes (*"seemed nice"*, *"good energy"*, *"natural fit"*). That leads to inconsistent hiring quality, missed safety/protocol checks, and compliance risk from accidentally asking protected-characteristic questions.

## What Interview Loop Kit Does

1. **Rovo Agent (`Interview Kit Builder`) & Structured Kit Engine**:
   - Reads a **Confluence job description page** or a **Jira hiring issue description**.
   - Produces 4 role-grounded **competencies** with suggested interviewer owners, **2 behavioural questions with follow-up probes per competency**, a **1–4 anchored scoring rubric**, and a **Do-Not-Ask protected-characteristics guardrail** list with safe job-related alternatives.
   - Persists the kit directly on the Jira hiring issue (Forge KVS + Jira issue property).
2. **Feedback-to-Decision-Memo Action (`analyze-candidate-feedback`)**:
   - Reads interviewer feedback comments on a Jira candidate issue.
   - Groups concrete observable evidence by competency.
   - Flags **vague judgements lacking observable evidence** (with interviewer coaching prompts), **missing competency scores**, **2+ point interviewer calibration disagreements**, and **protected-characteristic bias risks**.
   - Drafts a structured decision memo (`DRAFT_PENDING_HUMAN_APPROVAL`) for human review. **Never auto-decides.**
3. **Jira Issue Panel (Forge UI Kit / `@forge/react`)**:
   - Native UI Kit panel on Jira issues displaying the Interview Kit, Competency Evidence Matrix, Vague-Feedback & Missing-Score flags, Structured Feedback form, Draft Decision Memo, and an explicit Human Approval workflow.
   - Includes a one-click Rovo Agent launcher (`@forge/bridge` `rovo.open`) while keeping every core workflow usable directly in the Jira panel even on sites without Rovo Chat enabled.
4. **Atlassian MCP (`rovo:mcp` module)**:
   - Exposes `build-interview-kit`, `analyze-candidate-feedback`, and `get-interview-kit` as MCP tools through Forge's `rovo:mcp` module.
5. **Data Residency & Privacy by Design**:
   - Zero external network egress (no `permissions.external` in `manifest.yml`).
   - All kits, memos, and approvals stay strictly inside Atlassian (`@forge/kvs`, Jira issue properties, and Jira comments).
   - Demo seed data uses 100% fictional clinics, candidates, and interviewers.

## Architecture

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `rovo:agent`, `rovo:mcp`, `action`, `webtrigger` dev-only helper, zero external egress).
- `src/domain/kitEngine.js` — Pure JD parser, workplace setting detector, competency & 1–4 rubric builder, and Do-Not-Ask compliance guardrails.
- `src/domain/feedbackEngine.js` — Pure feedback analyzer separating observable behavioural evidence from vague impressions, detecting bias risks, missing scores, and calibration gaps, and drafting human-approval-required memos.
- `src/services/atlassianService.js` — `@forge/api` (Jira REST API v3 + Confluence REST API v2) and `@forge/kvs` persistence layer.
- `src/index.js` — Forge handlers for `panelHandler` (`@forge/resolver`), Rovo/MCP actions (`buildInterviewKitAction`, `analyzeCandidateFeedbackAction`, `getInterviewKitAction`), and development-only `demoOpsHandler` (disabled by default unless `ENABLE_DEMO_TRIGGER=true`).
- `src/frontend/index.jsx` — Native UI Kit (`@forge/react` v12) Jira Issue Panel.
- `scripts/seed-demo.mjs` — Idempotent script to seed fictional demo data (1 Confluence JD page + 2 Jira candidate issues with 3 interviewer comments each) and optionally run live verification.
- `test/engines.test.mjs` — Node built-in unit test suite covering kit generation, evidence grouping, vague-judgement flagging, calibration splits, missing scores, bias-risk detection, and no-auto-decision guarantees.

## Local Testing

```bash
npm install
npm test
```

## Deploy & Install (Forge CLI)

```bash
forge lint
forge deploy -e development --non-interactive
forge install --product Jira --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
forge install --product Confluence --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
```

## Seeding Demo Data (Fictional)

Option A — via Forge development trigger (enable only in `development`):
```bash
forge variables set -e development ENABLE_DEMO_TRIGGER true
forge webtrigger create -e development --site <your-site>.atlassian.net --product Jira --functionKey demo-ops-trigger --non-interactive
node scripts/seed-demo.mjs --webtrigger <WEBTRIGGER_URL> --verify
```

Option B — via Atlassian REST API env vars:
```bash
ATLASSIAN_SITE=https://<your-site>.atlassian.net \
ATLASSIAN_EMAIL=<you@example.com> \
ATLASSIAN_API_TOKEN=<token> \
node scripts/seed-demo.mjs
```

## Known Limits

- Kit generation and feedback evidence analysis run deterministically inside Forge Node.js (zero external LLM calls or paid APIs), which guarantees zero data egress and $0 operating cost while trading off free-form generative variety when Rovo Chat is not invoked.
- When Rovo Chat is enabled on the site, the `Interview Kit Builder` Rovo agent combines Atlassian's native LLM conversation experience with these structured Forge actions; on sites where Rovo Chat is not provisioned, users access the exact same actions directly in the Jira Issue Panel.
- `demo-ops-trigger` returns HTTP 403 unless `ENABLE_DEMO_TRIGGER=true` is explicitly configured in the Forge environment (disabled in production).

## License

MIT — see [LICENSE](./LICENSE).
