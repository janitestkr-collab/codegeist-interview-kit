# Interview Loop Kit (Atlassian Forge App)

Built for **Atlassian Codegeist 2026** (Category: **Apps for Business Teams**, targeting **Best Rovo Agent** and **Best Atlassian MCP (`rovo:mcp`)** bonus tracks).

## Problem

Small clinics, childcare centres, and lean business teams frequently hire with ad-hoc interview questions and debrief from vague, subjective notes (*"seemed nice"*, *"good energy"*, *"natural fit"*). That produces inconsistent hiring quality, missed safety/protocol verification, and compliance risk from accidentally asking protected-characteristic questions.

## What Interview Loop Kit Does

1. **Rovo Agent (`Interview Kit Builder`) & Structured Kit Engine**:
   - Reads a **Confluence job description page** (by ID, title, or linked page ID in a Jira issue) or a **Jira hiring issue description**.
   - Produces 4 role-grounded **competencies** with suggested interviewer owners, **2 behavioural questions with follow-up probes per competency**, a **1–4 anchored scoring rubric**, and a **Do-Not-Ask protected-characteristics guardrail** list with safe job-related alternatives.
   - Persists the kit on the Jira hiring issue (Forge KVS + Jira issue property `interview-loop-kit`).
2. **Feedback-to-Decision-Memo Action (`analyze-candidate-feedback`)**:
   - Reads interviewer feedback comments on a Jira candidate issue (automatically ignoring previously posted app draft comments).
   - Groups concrete observable behavioural evidence by competency.
   - Flags **vague judgements lacking observable evidence** (with interviewer coaching prompts), **missing competency scores**, **2+ point interviewer calibration disagreements**, and **protected-characteristic bias risks**.
   - Drafts a structured decision memo (`status: DRAFT_PENDING_HUMAN_APPROVAL`, `autoDecisionBlocked: true`) stored in Forge KVS + Jira issue property and optionally posted as a clearly marked `[INTERVIEW LOOP KIT — DRAFT DECISION MEMO]` Jira comment. **Never auto-decides.**
3. **Jira Issue Panel (Forge UI Kit / `@forge/react` v12, `render: native`)**:
   - Displays the Interview Kit, Competency Evidence Matrix, Vague-Feedback / Missing-Score / Bias-Risk flags, a Structured Feedback entry form, Draft Decision Memo, and an explicit Human Approval workflow (recording reviewer `accountId`, timestamp, human decision, and evidence-based rationale).
   - Includes a one-click Rovo Agent launcher (`@forge/bridge` `rovo.open` with `rovo.isEnabled()` check) while keeping every core workflow usable directly inside Jira even on sites where Rovo Chat is not enabled.
4. **Atlassian MCP (`rovo:mcp` module)**:
   - Exposes `build-interview-kit`, `analyze-candidate-feedback`, and `get-interview-kit` via Forge's `rovo:mcp` module (`interview-loop-mcp`).
5. **Data Residency & Privacy by Design**:
   - Zero external network egress (no `permissions.external` block in `manifest.yml`).
   - All kits, memos, and approvals stay strictly inside Atlassian (`@forge/kvs`, Jira issue properties, and Jira comments).
   - Demo seed data uses 100% fictional clinics, candidates, and interviewers.

## Architecture

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `rovo:agent`, `rovo:mcp`, `action`, dev-only `webtrigger`, zero external egress).
- `src/domain/kitEngine.js` — Pure JD parser, workplace setting detector (clinic / childcare / small business), competency & 1–4 rubric builder, and Do-Not-Ask compliance guardrails.
- `src/domain/feedbackEngine.js` — Pure feedback analyzer separating observable behavioural evidence from vague impressions, detecting bias risks, missing scores, and calibration gaps, and drafting human-approval-required memos.
- `src/services/atlassianService.js` — `@forge/api` (Jira REST API v3 + Confluence REST API v2) and `@forge/kvs` persistence layer with clean test injection hooks.
- `src/index.js` — Forge handlers for `panelHandler` (`@forge/resolver`), Rovo/MCP actions (`buildInterviewKitAction`, `analyzeCandidateFeedbackAction`, `getInterviewKitAction`), and dev-only `demoOpsHandler` (returns HTTP 403 unless `ENABLE_DEMO_TRIGGER=true`).
- `src/frontend/index.jsx` — Native UI Kit (`@forge/react` v12) Jira Issue Panel.
- `scripts/seed-demo.mjs` — Idempotent script to seed fictional demo data (1 Confluence JD page + 2 Jira candidate issues with 3 interviewer comments each), supporting `--dry-run`, `--webtrigger`, and direct Atlassian REST API modes.
- `test/engines.test.mjs` & `test/resolvers.test.mjs` — Node built-in unit tests covering domain engines, mocked Jira/Confluence/KVS resolvers, Rovo/MCP actions, human approval workflow, and dev-trigger 403 guard.

## Local Offline Verification

```bash
npm install
npm test
node scripts/seed-demo.mjs --dry-run
```

## Register, Deploy & Install (Run After Developer Space Approval)

Forge CLI 16.0.0 requires a Forge Developer Space and acceptance of Atlassian Developer Terms (`--accept-terms`, $0 within the monthly free allowance of 200,000 GB-s functions, 0.1 GB KVS, 1 GB logs). Once approved:

```powershell
# 1. Register the app (creates/selects Developer Space and writes real app.id into manifest.yml)
& 'F:\ContestTools\forge-cli\forge.ps1' register "Interview Loop Kit" -y

# 2. Lint and deploy to Forge development environment
& 'F:\ContestTools\forge-cli\forge.ps1' lint
& 'F:\ContestTools\forge-cli\forge.ps1' deploy -e development --non-interactive

# 3. Install on Jira and Confluence on one-atlas-oipt.atlassian.net
& 'F:\ContestTools\forge-cli\forge.ps1' install --product Jira --site one-atlas-oipt.atlassian.net -e development --confirm-scopes --non-interactive
& 'F:\ContestTools\forge-cli\forge.ps1' install --product Confluence --site one-atlas-oipt.atlassian.net -e development --confirm-scopes --non-interactive
```

## Seeding Fictional Demo Data (After Deploy & Install)

Option A — via guarded Forge development trigger (no API token needed on disk):
```powershell
& 'F:\ContestTools\forge-cli\forge.ps1' variables set -e development ENABLE_DEMO_TRIGGER true
& 'F:\ContestTools\forge-cli\forge.ps1' webtrigger create -e development --site one-atlas-oipt.atlassian.net --product Jira --functionKey demo-ops-trigger --non-interactive
node scripts/seed-demo.mjs --webtrigger <WEBTRIGGER_URL> --verify --post-draft
# Disable dev trigger again when done seeding:
& 'F:\ContestTools\forge-cli\forge.ps1' variables unset -e development ENABLE_DEMO_TRIGGER
```

Option B — via direct Atlassian REST API env vars:
```bash
ATLASSIAN_SITE=https://one-atlas-oipt.atlassian.net \
ATLASSIAN_EMAIL=<email> \
ATLASSIAN_API_TOKEN=<token> \
node scripts/seed-demo.mjs
```

## Manual Click Path (Jira & Rovo)

1. Open a seeded fictional candidate Jira issue (e.g., `Candidate: Priya Nair`) on `https://one-atlas-oipt.atlassian.net`.
2. Click the **Interview Loop Kit** panel icon under the issue title.
3. On **Tab 1 (Interview Kit)**, select the Confluence page *"Job Description: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)"* (or leave blank to auto-resolve the linked `Confluence JD Page ID`) and click **Build Interview Kit**.
4. Switch to **Tab 2 (Evidence Table)** and click **Analyze Feedback & Draft Memo** to view observable evidence by competency, flagged vague phrases (*"seemed nice"*, *"good energy"*, *"natural fit"*), missing scores, and calibration gaps.
5. Switch to **Tab 3 (Decision Memo & Approval)** to review the draft memo, optionally click **Post Draft Memo as Jira Comment**, and record an explicit human hiring manager decision and rationale.
6. If Rovo Chat is enabled on the site, click **Open Rovo Agent: Interview Kit Builder** (or open Rovo Chat and select **Interview Kit Builder**) and try the conversation starter: *"Analyze interviewer feedback on this candidate and draft a decision memo"*.

## Known Limits

- Core kit generation and feedback evidence analysis run deterministically inside Forge Node.js (zero external LLM calls or paid APIs), guaranteeing zero data egress and $0 operating cost while providing predictable rubric/evidence extraction even on sites without Rovo Chat enabled.
- Live availability of Rovo Chat and `rovo:mcp` execution on `one-atlas-oipt.atlassian.net` can only be confirmed after deployment/installation; standard free Atlassian developer sites sometimes require a Forge demo site (`forge site provision`) for interactive Rovo Chat UI.
- `demo-ops-trigger` returns HTTP 403 unless `ENABLE_DEMO_TRIGGER=true` is explicitly set in Forge environment variables (disabled by default in production).

## License

MIT — see [LICENSE](./LICENSE).
