---
name: interview-loop-kit
description: Structured interview kit generation and evidence-based hiring memo drafting via Interview Loop Kit's Atlassian MCP (`rovo:mcp`) tools.
---

# Interview Loop Kit — Agent Skill (`rovo:mcp`)

Use this skill with any MCP-compatible agent (Rovo Studio, Claude Desktop, Cursor, Codex, etc.) connected to an Atlassian Cloud site running **Interview Loop Kit** (`interview-loop-mcp`).

## Available Atlassian MCP Tools

1. **`build-interview-kit`** (`CREATE`)
   - **Inputs:** `issueKey` (required, e.g., `HIRE-1`), optional `confluencePageId`, `confluencePageTitle`, `roleTitle`.
   - **When to call:** Before interviews begin, to turn a Confluence job description page (or Jira hiring issue description) into 4 role-grounded competencies, 2 STAR behavioural questions + follow-ups per competency, a 1–4 anchored scoring rubric, and 6 Do-Not-Ask protected-characteristics guardrails.
   - **Persistence:** Stores the structured kit inside Atlassian Forge storage (`@forge/kvs`); no Jira issue property is written.

2. **`analyze-candidate-feedback`** (`UPDATE`)
   - **Inputs:** `issueKey` (required), optional `postDraftComment` (boolean, default `false`) and `reviewedMemoFingerprint` (string, required to post).
   - **Posting:** Show the draft first. Only after explicit human confirmation, send `postDraftComment: true` with the reviewed draft’s `evidenceFingerprint` as `reviewedMemoFingerprint`. A blocked post can still return draft text. Never substitute a newer fingerprint without another review.
   - **When to call:** After interviewers leave feedback comments on a Jira candidate issue, to group concrete observable evidence by competency, flag vague subjective impressions (*"seemed nice"*, *"good energy"*, *"natural fit"*), flag missing scores and 2+ point calibration splits, detect protected-characteristic bias mentions, and draft a decision memo (`DRAFT_PENDING_HUMAN_APPROVAL`).

3. **`get-interview-kit`** (`GET`)
   - **Inputs:** `issueKey` (required).
   - **When to call:** To inspect whether a hiring issue already has a stored interview kit, draft memo summary, flag counts, and human approval status.

## Mandatory Guardrails for Agents

- **Never auto-decide:** Never tell a user to hire or reject a candidate automatically. Always present output from `analyze-candidate-feedback` as a draft requiring explicit human hiring manager review and approval in the Jira Issue Panel.
- **Coach on evidence gaps:** Always surface flagged vague impressions, missing competency scores, and 2-point calibration splits before summarizing strengths.
- **Privacy & residency:** Do not copy candidate notes into external services; all data remains inside Atlassian.
