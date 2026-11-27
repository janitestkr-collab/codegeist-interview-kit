# Interview Loop Kit (Atlassian Forge App)

Built for **Atlassian Codegeist 2026** (Category: **Apps for Business Teams**, targeting **Best Rovo Agent** and **Best Atlassian MCP (`rovo:mcp`)** bonus tracks).

- **Forge App ID:** `ari:cloud:ecosystem::app/538f857b-bca0-4b20-b250-deea853c2eb9`
- **Deployed Version:** `2.2.0` (`development` environment — **eligible for Runs on Atlassian**, zero external egress)
- **Developer Site Installation:** `https://one-atlas-oipt.atlassian.net` (Jira + Confluence)

## Problem

Small clinics, childcare centres, and lean business teams frequently hire with ad-hoc interview questions and debrief from vague, subjective notes (*"seemed nice"*, *"good energy"*, *"natural fit"*). That produces inconsistent hiring quality, missed safety/protocol verification, and compliance risk from accidentally asking protected-characteristic questions.

## What Interview Loop Kit Does

1. **Rovo Agent (`Interview Kit Builder`) & Structured Kit Engine**:
   - Reads a **Confluence job description page** (by ID, title, or linked `Confluence JD Page ID` in a Jira issue) or a **Jira hiring issue description**.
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
5. **Data Residency & Runs on Atlassian**:
   - Zero external network egress (no `permissions.external`, no webtriggers in `manifest.yml`). Verified eligible for **Runs on Atlassian** via `forge eligibility`.
   - All kits, memos, and approvals stay strictly inside Atlassian (`@forge/kvs`, Jira issue properties, and Jira comments).
   - Demo seed data uses 100% fictional clinics, candidates, and interviewers.

## Architecture

- `manifest.yml` — Forge manifest (`nodejs24.x`, `jira:issuePanel`, `rovo:agent`, `rovo:mcp`, `action`, zero external egress, Runs on Atlassian eligible).
- `src/domain/kitEngine.js` — Pure JD parser, workplace setting detector (clinic / childcare / small business), competency & 1–4 rubric builder, and Do-Not-Ask compliance guardrails.
- `src/domain/feedbackEngine.js` — Pure feedback analyzer separating observable behavioural evidence from vague impressions, detecting bias risks, missing scores, and calibration gaps, and drafting human-approval-required memos.
- `src/services/atlassianService.js` — `@forge/api` (Jira REST API v3 + Confluence REST API v2) and `@forge/kvs` persistence layer with clean test injection hooks.
- `src/index.js` — Forge handlers for `panelHandler` (`@forge/resolver`) and Rovo/MCP actions (`buildInterviewKitAction`, `analyzeCandidateFeedbackAction`, `getInterviewKitAction`).
- `src/frontend/index.jsx` — Native UI Kit (`@forge/react` v12) Jira Issue Panel.
- `scripts/seed-demo.mjs` — Idempotent script to seed fictional demo data (1 Confluence JD page + 2 Jira candidate issues with 3 interviewer comments each), supporting `--dry-run` and direct Atlassian REST API mode.
- `test/engines.test.mjs` & `test/resolvers.test.mjs` — Node built-in unit tests covering domain engines, mocked Jira/Confluence/KVS resolvers, Rovo/MCP actions, and human approval workflow.

## Local Testing

```bash
npm install
npm test
node scripts/seed-demo.mjs --dry-run
```

## Deploy & Install (Forge CLI)

```bash
forge lint
forge deploy -e development --non-interactive
forge install --product Jira --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
forge install --product Confluence --site <your-site>.atlassian.net -e development --confirm-scopes --non-interactive
```

## Seeding Fictional Demo Data

```bash
ATLASSIAN_SITE=https://<your-site>.atlassian.net \
ATLASSIAN_EMAIL=<you@example.com> \
ATLASSIAN_API_TOKEN=<token> \
node scripts/seed-demo.mjs [--project <PROJECT_KEY>]
```

Seeded fictional items on `one-atlas-oipt.atlassian.net`:
- Confluence JD Page: `https://one-atlas-oipt.atlassian.net/wiki/spaces/EO/pages/3538952` (*Job Description: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)*)
- Jira Candidate 1 (Priya Nair): `https://one-atlas-oipt.atlassian.net/browse/CLSD-6` (3 fictional interviewer comments + live draft memo comment `#84906`)
- Jira Candidate 2 (Jordan Alvarez): `https://one-atlas-oipt.atlassian.net/browse/CLSD-7` (3 fictional interviewer comments + 2-point calibration split + live draft memo comment `#84907`)

## Manual Browser Verification Click Path (Jira, Rovo & MCP)

1. Open `https://one-atlas-oipt.atlassian.net/browse/CLSD-6` (Priya Nair) or `CLSD-7` (Jordan Alvarez) while signed into `one-atlas-oipt.atlassian.net`.
2. Click the **Interview Loop Kit** panel icon under the issue title (or scroll to the **Interview Loop Kit** section in the issue view).
3. Verify the header shows **Kit Ready (4 Competencies)** and **Draft — Needs More Evidence**.
4. **Tab 1 (1. Interview Kit):** Confirm role title (*Clinic Operations & Family Care Coordinator*), source Confluence Page `3538952`, 4 competencies with 2 STAR questions + follow-ups each, 1–4 anchored scoring rubric tables, and the warning banner **Do Not Ask — Protected Characteristics Guardrail**.
5. **Tab 2 (2. Evidence Table):**
   - On `CLSD-6`, confirm 3 of 4 competencies scored, **Scheduling, Documentation & Detail Accuracy** flagged as `Missing`, and 2 vague judgements flagged (*"seemed nice"*, *"culture fit / gut feeling"*).
   - On `CLSD-7`, confirm **Safety, Hygiene & Protocol Adherence** flagged as `Calibration Gap` (`2/4` vs `4/4`), **Empathetic Patient & Family Communication** flagged as `Missing`, and 3 vague judgements flagged.
   - Optionally submit a structured score in the **Add Structured Interviewer Feedback** form and watch the Evidence Table refresh live.
6. **Tab 3 (3. Decision Memo & Approval):** Confirm the **Human-in-the-Loop Policy: Auto-Decision Disabled** banner, review strengths/concerns/follow-up questions, select a human decision + enter rationale (>=10 chars), and click **Approve & Record Human Decision** to verify persistence after reload.
7. **Rovo Agent Check:** Click **Open Rovo Agent: Interview Kit Builder** (or open Rovo Chat from the top bar → Agents → **Interview Kit Builder**) and send: *"Analyze interviewer feedback on CLSD-7 and show vague judgements and calibration gaps."*
   - If Rovo Chat is enabled on the site, the agent invokes `analyze-candidate-feedback` and responds with the structured gaps without auto-deciding.
   - If Rovo Chat is not enabled on this developer site plan, the panel displays a graceful fallback notice and all actions remain usable directly inside the panel.
8. **Atlassian MCP (`rovo:mcp`) Check:** Open Rovo Studio (or an MCP client connected to the site's Atlassian MCP server) and look for **Interview Loop Kit MCP** exposing `build-interview-kit`, `analyze-candidate-feedback`, and `get-interview-kit`.

## Known Limits

- Core kit generation and feedback evidence analysis run deterministically inside Forge Node.js (zero external LLM calls or paid APIs), guaranteeing zero data egress, Runs on Atlassian eligibility, and $0 operating cost.
- Interactive Rovo Chat and external MCP client invocation require browser/tenant sign-in and Rovo enablement on the site; CLI verification covered `forge lint`, deployment, installation, and live execution of the Forge action handlers against real Confluence/Jira APIs.

## License

MIT — see [LICENSE](./LICENSE).
