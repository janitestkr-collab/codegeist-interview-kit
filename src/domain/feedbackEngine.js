/**
 * Pure domain engine for turning Jira candidate issue comments into an evidence-based
 * hiring decision memo draft.
 *
 * Key guarantees:
 * - Groups observable behavioural evidence by competency.
 * - Flags subjective/vague judgements that lack observable evidence ("seemed nice", "good energy", etc.).
 * - Flags missing competency scores and 2+ point interviewer calibration disagreements.
 * - Flags protected-characteristic bias mentions if accidentally written in feedback.
 * - NEVER auto-decides: every memo is created as DRAFT_PENDING_HUMAN_APPROVAL.
 */

export const MEMO_COMMENT_MARKER = '[INTERVIEW LOOP KIT — DRAFT DECISION MEMO]';
export const APP_COMMENT_PREFIX = '[INTERVIEW LOOP KIT —';

const VAGUE_JUDGEMENT_PATTERNS = [
  {
    phrase: 'seemed nice',
    regex: /\b(seemed|seems|was|felt)\s+(really\s+|very\s+|super\s+)?nice\b/i,
    coachingPrompt: 'Replace "seemed nice" with a specific interaction: what did the candidate say or do when handling a patient/parent/colleague scenario?'
  },
  {
    phrase: 'good energy',
    regex: /\b(good|great|nice|positive|warm|high|low)\s+(energy|vibe|vibes)\b/i,
    coachingPrompt: 'Replace "good energy/vibe" with observable behaviour: cite a specific example, response structure, or action from the interview.'
  },
  {
    phrase: 'culture fit / gut feeling',
    regex: /\b(gut\s+feel(ing)?|culture\s+fit|cultural\s+fit|natural\s+fit|just\s+clicked|clicked\s+well|felt\s+right|felt\s+off|hard\s+to\s+explain|not\s+sure\s+why)\b/i,
    coachingPrompt: 'Replace gut-feel or "culture fit" with job-relevant competency evidence tied to the 1-4 scoring rubric.'
  },
  {
    phrase: 'warm / friendly personality',
    regex: /\b(warm\s+personality|friendly\s+vibe|lovely\s+person|nice\s+person|sweet\s+person|likeable|likable|pleasant\s+demeanor|great\s+smile|very\s+personable)\b/i,
    coachingPrompt: 'Personality impressions are not observable evidence. Record the concrete behavioural example the candidate gave.'
  },
  {
    phrase: 'seemed quiet / tired / confident',
    regex: /\b(seemed|looked|came\s+across\s+as)\s+(a\s+bit\s+|a\s+little\s+|very\s+|too\s+)?(quiet|shy|tired|nervous|confident|sharp|intense|overwhelmed|distracted)\b/i,
    coachingPrompt: 'Avoid inferring internal states ("seemed quiet/tired/confident"). Describe what was actually said or missed in their answer.'
  },
  {
    phrase: 'would get along / reminded me of',
    regex: /\b(would\s+get\s+along|get\s+along\s+with\s+everyone|reminded\s+me\s+of|fits\s+right\s+in|seems\s+like\s+one\s+of\s+us)\b/i,
    coachingPrompt: 'Affinity statements can introduce similarity bias. Tie feedback to a rubric competency and concrete example.'
  }
];

const BIAS_RISK_PATTERNS = [
  {
    category: 'Age / Generation Reference',
    regex: /\b(too\s+young|too\s+old|older\s+candidate|younger\s+candidate|recent\s+grad\s+energy|close\s+to\s+retir|in\s+her\s+20s|in\s+his\s+50s|years\s+old)\b/i,
    guidance: 'Remove age-related observations from hiring feedback; evaluate only demonstrated role competencies.'
  },
  {
    category: 'Family / Pregnancy / Marital Reference',
    regex: /\b(has\s+young\s+kids|pregnant|maternity|starting\s+a\s+family|married|single\s+mom|single\s+parent|husband|wife|childcare\s+at\s+home)\b/i,
    guidance: 'Remove family/marital status references from hiring feedback. Discuss only whether published schedule requirements can be met.'
  },
  {
    category: 'Health / Disability Reference',
    regex: /\b(medical\s+condition|disability|bad\s+back|health\s+issues|pregnant|mental\s+health)\b/i,
    guidance: 'Do not include medical or disability commentary in interview notes.'
  },
  {
    category: 'National Origin / Accent / Religion Reference',
    regex: /\b(strong\s+accent|foreign\s+accent|not\s+a\s+native\s+speaker|religious\s+holiday|goes\s+to\s+church|where\s+she\s+is\s+from|where\s+he\s+is\s+from)\b/i,
    guidance: 'Remove references to accent, national origin, or religion. Assess only job-required communication clarity.'
  }
];

const OBSERVABLE_EVIDENCE_SIGNALS = [
  /\b(described|explained|walked\s+through|gave\s+an?\s+example|recounted|shared\s+a\s+specific|cited|demonstrated|outlined|detailed|admitted|acknowledged|offered|translated|stepped\s+in|rebuilt|wrote)\b/i,
  /\b(verified|documented|logged|escalated|de-escalated|sanitized|checked|updated|created|built|followed\s+up|called|notified|resolved|redirected|adapted|triaged|trained|coached|paused|reduced|cut)\b/i,
  /\b(\d+\s*(min|mins|minutes|hours|days|weeks|months|%|patients|children|kids|families|calls|incidents|shifts|check-ins|providers))\b/i
];

function stripCompetencyPrefix(sentence) {
  return String(sentence || '')
    .replace(/^\[?[^\]:]{3,70}\]?\s*(?:\([1-4]\/4\))?\s*[:—-]\s*(?:score\s*[1-4]\/4\s*[:—-]?\s*)?/i, '')
    .trim();
}

function splitSentences(text) {
  return String(text || '')
    .split(/(?:\r?\n|(?<=[.!?])\s+)/)
    .map((s) => s.replace(/^[-*•\s]+/, '').trim())
    .filter((s) => s.length > 0);
}

function hasObservableEvidence(sentence) {
  const body = stripCompetencyPrefix(sentence);
  const actionSignal = OBSERVABLE_EVIDENCE_SIGNALS[0].test(body) || OBSERVABLE_EVIDENCE_SIGNALS[1].test(body);
  // Require at least one concrete past/behavioural action verb AND substance (not a vague opinion)
  return actionSignal && body.length >= 38;
}

/**
 * Match a block or line of feedback to one of the kit's competencies.
 */
function matchCompetency(text, competencies) {
  const lower = String(text || '').toLowerCase();
  let best = null;
  let bestScore = 0;

  for (const comp of competencies) {
    let score = 0;
    const compNameLower = comp.name.toLowerCase();
    if (lower.includes(compNameLower)) {
      score += 10;
    }
    if (lower.includes(comp.id.toLowerCase())) {
      score += 8;
    }
    // Check significant words in competency name (length >= 4)
    const nameTokens = compNameLower.split(/[^a-z0-9]+/).filter((t) => t.length >= 4);
    for (const tok of nameTokens) {
      if (lower.includes(tok)) score += 2;
    }
    // Check matched keywords from kit
    for (const kw of comp.matchedKeywords || []) {
      if (lower.includes(kw.toLowerCase())) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = comp;
    }
  }

  return bestScore >= 2 ? best : null;
}

/**
 * Extract an explicit 1-4 score from a line (e.g. "3/4", "Score: 4", "Rating 2/4", "(3)").
 */
function extractScoreFromLine(line) {
  const patterns = [
    /\b([1-4])\s*\/\s*4\b/,
    /\b(?:score|rating|rubric)\s*[:=-]?\s*([1-4])\b/i,
    /\[\s*([1-4])\s*\/\s*4\s*\]/,
    /:\s*([1-4])\s*(?:out\s+of\s+4)?(?:\s*[-—|]|$)/i
  ];
  for (const re of patterns) {
    const m = line.match(re);
    if (m) {
      const val = Number(m[1]);
      if (val >= 1 && val <= 4) return val;
    }
  }
  return null;
}

/**
 * Extract interviewer name if explicitly specified inside a seeded/structured comment
 * (e.g., "Interviewer: Dr. Maya Chen (Clinical Lead)"), falling back to Jira comment author.
 */
function resolveInterviewerLabel(comment) {
  const body = String(comment.bodyText || '');
  const m = body.match(/^\s*Interviewer\s*:\s*([^\r\n]+)/im);
  if (m && m[1].trim()) {
    return m[1].trim();
  }
  return comment.authorName || 'Interviewer';
}

/**
 * Main analyzer: turns Jira candidate feedback comments + Interview Kit into
 * a structured evidence table, quality flags, and a human-approval-required decision memo draft.
 */
export function analyzeInterviewerFeedback({
  kit,
  comments = [],
  candidateName = '',
  issueKey = ''
}) {
  const competencies = kit?.competencies || [];

  // Filter out app-generated comments (draft memos, Confluence publish notices) so repeated runs remain clean and idempotent
  const feedbackComments = comments.filter((c) => {
    const txt = String(c.bodyText || '').trim();
    return txt.length > 0 && !txt.includes(MEMO_COMMENT_MARKER) && !txt.includes(APP_COMMENT_PREFIX);
  });

  const evidenceByComp = new Map();
  for (const comp of competencies) {
    evidenceByComp.set(comp.id, {
      competencyId: comp.id,
      competencyName: comp.name,
      interviewerRole: comp.interviewerRole,
      scores: [],
      observableEvidence: [],
      vagueNotes: []
    });
  }

  const vagueJudgementFlags = [];
  const biasRiskFlags = [];
  const interviewers = new Set();

  for (const comment of feedbackComments) {
    const interviewer = resolveInterviewerLabel(comment);
    interviewers.add(interviewer);
    const bodyText = String(comment.bodyText || '');
    const lines = bodyText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    let activeCompetency = null;

    for (const line of lines) {
      // Skip metadata header line itself from evidence/vague checks
      if (/^interviewer\s*:/i.test(line) || /^round\s*:/i.test(line)) {
        continue;
      }

      // Detect if this line switches the active competency
      const matchedComp = matchCompetency(line, competencies);
      if (matchedComp) {
        activeCompetency = matchedComp;
      }

      // Extract 1-4 score if present on this line
      const score = extractScoreFromLine(line);
      if (score !== null && activeCompetency) {
        const bucket = evidenceByComp.get(activeCompetency.id);
        // Prevent duplicate score for same interviewer & competency in same comment
        const existingIdx = bucket.scores.findIndex(
          (s) => s.interviewer === interviewer && s.commentId === comment.id
        );
        const scoreEntry = {
          interviewer,
          commentId: comment.id || 'unknown',
          score
        };
        if (existingIdx >= 0) {
          bucket.scores[existingIdx] = scoreEntry;
        } else {
          bucket.scores.push(scoreEntry);
        }
      }

      // Analyze individual sentences inside the line
      const sentences = splitSentences(line);
      for (const sentence of sentences) {
        // 1. Check protected-characteristic / bias risk
        for (const bp of BIAS_RISK_PATTERNS) {
          if (bp.regex.test(sentence)) {
            biasRiskFlags.push({
              interviewer,
              commentId: comment.id || 'unknown',
              category: bp.category,
              severity: 'HIGH',
              excerpt: sentence.slice(0, 220),
              guidance: bp.guidance
            });
          }
        }

        // 2. Check vague/subjective judgements lacking observable evidence
        let flaggedVague = false;
        const concrete = hasObservableEvidence(sentence);
        for (const vp of VAGUE_JUDGEMENT_PATTERNS) {
          if (vp.regex.test(sentence)) {
            flaggedVague = true;
            if (!concrete) {
              const flagObj = {
                interviewer,
                commentId: comment.id || 'unknown',
                competencyId: activeCompetency?.id || null,
                competencyName: activeCompetency?.name || 'General / Unmapped',
                phrase: vp.phrase,
                severity: 'MEDIUM',
                excerpt: sentence.slice(0, 220),
                coachingPrompt: vp.coachingPrompt
              };
              vagueJudgementFlags.push(flagObj);
              if (activeCompetency) {
                evidenceByComp.get(activeCompetency.id).vagueNotes.push({
                  interviewer,
                  phrase: vp.phrase,
                  excerpt: sentence.slice(0, 180)
                });
              }
            }
            break;
          }
        }

        // 3. Record concrete observable evidence under the active competency
        if (concrete && activeCompetency) {
          // Strip leading "Competency Name (3/4):" prefix for clean display
          const cleanedQuote = sentence
            .replace(/^\[?[^\]:]{3,60}\]?\s*(?:\([1-4]\/4\))?\s*[:—-]\s*(?:score\s*[1-4]\/4\s*[:—-]?\s*)?/i, '')
            .trim();
          const finalQuote = cleanedQuote.length >= 25 ? cleanedQuote : sentence;
          evidenceByComp.get(activeCompetency.id).observableEvidence.push({
            interviewer,
            commentId: comment.id || 'unknown',
            quote: finalQuote.slice(0, 260)
          });
        } else if (!concrete && !flaggedVague && activeCompetency && score === null && sentence.length >= 16) {
          // Short subjective line without observable signals under a competency (only flag if clearly opinion-like)
          if (/\b(i\s+think|i\s+feel|seems|seemed|overall|strong\s+hire|no\s+hire|great\s+candidate|not\s+sure)\b/i.test(sentence)) {
            vagueJudgementFlags.push({
              interviewer,
              commentId: comment.id || 'unknown',
              competencyId: activeCompetency.id,
              competencyName: activeCompetency.name,
              phrase: 'unsupported impression',
              severity: 'LOW',
              excerpt: sentence.slice(0, 220),
              coachingPrompt: 'Add a concrete example or candidate quote supporting this assessment.'
            });
          }
        }
      }
    }
  }

  // Build competency evidence table, missing scores, calibration gaps, strengths & concerns
  const evidenceTable = [];
  const missingScores = [];
  const calibrationGaps = [];
  const strengths = [];
  const concernsAndGaps = [];
  const recommendedFollowUpQuestions = [];

  for (const comp of competencies) {
    const bucket = evidenceByComp.get(comp.id);
    const numericScores = bucket.scores.map((s) => s.score);
    const averageScore = numericScores.length > 0
      ? Number((numericScores.reduce((a, b) => a + b, 0) / numericScores.length).toFixed(2))
      : null;

    const minScore = numericScores.length > 0 ? Math.min(...numericScores) : null;
    const maxScore = numericScores.length > 0 ? Math.max(...numericScores) : null;
    const spread = minScore !== null && maxScore !== null ? maxScore - minScore : 0;

    let status = 'Needs Evidence';
    if (numericScores.length === 0) {
      status = 'Missing Score';
      missingScores.push({
        competencyId: comp.id,
        competencyName: comp.name,
        suggestedOwner: comp.interviewerRole,
        reason: `No 1-4 rubric score recorded yet across ${feedbackComments.length} feedback comment(s).`
      });
      concernsAndGaps.push(`Missing score for "${comp.name}" (suggested owner: ${comp.interviewerRole}).`);
      if (comp.questions?.[0]) {
        recommendedFollowUpQuestions.push({
          competencyName: comp.name,
          reason: 'Not yet scored',
          question: comp.questions[0].prompt
        });
      }
    } else if (spread >= 2) {
      status = 'Calibration Gap';
      calibrationGaps.push({
        competencyId: comp.id,
        competencyName: comp.name,
        minScore,
        maxScore,
        note: `Interviewer scores diverge by ${spread} points (${minScore}/4 to ${maxScore}/4). Debrief required before human decision.`
      });
      concernsAndGaps.push(`Calibration disagreement on "${comp.name}" (${minScore}/4 vs ${maxScore}/4).`);
      if (comp.questions?.[1]) {
        recommendedFollowUpQuestions.push({
          competencyName: comp.name,
          reason: `Score split (${minScore}/4 vs ${maxScore}/4)`,
          question: comp.questions[1].prompt
        });
      }
    } else if (bucket.observableEvidence.length === 0) {
      status = 'Score Without Evidence';
      concernsAndGaps.push(`"${comp.name}" was scored (${averageScore}/4) without any concrete observable behavioural example.`);
    } else if (averageScore >= 3.0) {
      status = 'Strong Evidence';
      strengths.push(
        `${comp.name} (avg ${averageScore}/4 across ${numericScores.length} score${numericScores.length > 1 ? 's' : ''}): ${bucket.observableEvidence[0].quote}`
      );
    } else {
      status = 'Below Bar Evidence';
      concernsAndGaps.push(
        `${comp.name} scored below bar (avg ${averageScore}/4): ${bucket.observableEvidence[0].quote}`
      );
    }

    evidenceTable.push({
      competencyId: comp.id,
      competencyName: comp.name,
      interviewerRole: comp.interviewerRole,
      scores: bucket.scores,
      scoreCount: numericScores.length,
      averageScore,
      observableEvidence: bucket.observableEvidence,
      vagueNotesCount: bucket.vagueNotes.length,
      status
    });
  }

  const scoredCompetencyCount = evidenceTable.filter((r) => r.scoreCount > 0).length;
  const totalObservableEvidence = evidenceTable.reduce((sum, r) => sum + r.observableEvidence.length, 0);

  let evidenceReadiness = 'READY_FOR_HUMAN_DECISION';
  if (
    feedbackComments.length === 0 ||
    missingScores.length > 0 ||
    biasRiskFlags.length > 0 ||
    totalObservableEvidence === 0 ||
    evidenceTable.some((r) => r.status === 'Score Without Evidence')
  ) {
    evidenceReadiness = 'NEEDS_MORE_EVIDENCE';
  }

  const summaryBanner = `${scoredCompetencyCount} of ${competencies.length} competencies scored across ${interviewers.size} interviewer(s); ` +
    `${totalObservableEvidence} observable evidence item(s); ` +
    `${vagueJudgementFlags.length} vague judgement flag(s); ` +
    `${missingScores.length} missing score(s)` +
    (biasRiskFlags.length > 0 ? `; ${biasRiskFlags.length} bias-risk flag(s)` : '') + '.';

  const generatedAt = new Date().toISOString();

  const memo = {
    memoVersion: '1.0.0',
    generatedAt,
    issueKey: issueKey || kit?.issueKey || null,
    candidateName: candidateName || issueKey || 'Candidate',
    roleTitle: kit?.roleTitle || 'Hiring Role',
    status: 'DRAFT_PENDING_HUMAN_APPROVAL',
    autoDecisionBlocked: true,
    evidenceReadiness,
    interviewerCount: interviewers.size,
    feedbackCommentCount: feedbackComments.length,
    summaryBanner,
    evidenceTable,
    vagueJudgementFlags,
    biasRiskFlags,
    missingScores,
    calibrationGaps,
    strengths,
    concernsAndGaps,
    recommendedFollowUpQuestions
  };

  memo.markdownDraft = formatMemoAsMarkdown(memo);
  return memo;
}

/**
 * Render the draft decision memo as crisp, human-readable text suitable for Jira comments
 * and Rovo Agent responses. Always enforces the human-approval guardrail.
 */
export function formatMemoAsMarkdown(memo) {
  const lines = [
    MEMO_COMMENT_MARKER,
    `Candidate: ${memo.candidateName} (${memo.issueKey || 'Jira Issue'})`,
    `Role: ${memo.roleTitle}`,
    `Memo Status: DRAFT — HUMAN APPROVAL REQUIRED (Auto-decision disabled)`,
    `Evidence Readiness: ${memo.evidenceReadiness === 'READY_FOR_HUMAN_DECISION' ? 'Ready for Human Decision' : 'Needs More Evidence Before Final Decision'}`,
    `Summary: ${memo.summaryBanner}`,
    '',
    '1. Competency Evidence Summary:'
  ];

  for (const row of memo.evidenceTable) {
    const scoreText = row.scores.length > 0
      ? `avg ${row.averageScore}/4 (${row.scores.map((s) => `${s.interviewer}: ${s.score}/4`).join('; ')})`
      : 'MISSING SCORE';
    lines.push(`- ${row.competencyName} [${row.status}] — ${scoreText}`);
    if (row.observableEvidence.length > 0) {
      for (const ev of row.observableEvidence.slice(0, 2)) {
        lines.push(`  • Evidence (${ev.interviewer}): "${ev.quote}"`);
      }
    } else {
      lines.push('  • Evidence: None recorded yet.');
    }
  }

  lines.push('', '2. Flagged Vague Judgements (No Observable Evidence):');
  if (memo.vagueJudgementFlags.length === 0) {
    lines.push('- None detected.');
  } else {
    for (const f of memo.vagueJudgementFlags) {
      lines.push(`- [${f.severity}] ${f.interviewer} (${f.competencyName}): "${f.excerpt}" -> Coaching: ${f.coachingPrompt}`);
    }
  }

  if (memo.biasRiskFlags.length > 0) {
    lines.push('', '3. Protected-Characteristic / Bias Risk Flags (ACTION REQUIRED):');
    for (const b of memo.biasRiskFlags) {
      lines.push(`- [HIGH] ${b.interviewer} (${b.category}): "${b.excerpt}" -> ${b.guidance}`);
    }
  }

  lines.push('', '4. Missing Scores & Calibration Gaps:');
  if (memo.missingScores.length === 0 && memo.calibrationGaps.length === 0) {
    lines.push('- All competencies scored with aligned calibration.');
  } else {
    for (const m of memo.missingScores) {
      lines.push(`- Missing Score: ${m.competencyName} (${m.reason})`);
    }
    for (const g of memo.calibrationGaps) {
      lines.push(`- Calibration Gap: ${g.competencyName} — ${g.note}`);
    }
  }

  if (memo.recommendedFollowUpQuestions.length > 0) {
    lines.push('', '5. Suggested Follow-Up Questions for Unscored/Disputed Competencies:');
    for (const q of memo.recommendedFollowUpQuestions) {
      lines.push(`- ${q.competencyName} (${q.reason}): ${q.question}`);
    }
  }

  lines.push(
    '',
    '---',
    'HUMAN DECISION REQUIRED: Open the "Interview Loop Kit" panel on this Jira issue to review evidence gaps and record an explicit human hiring decision.'
  );

  return lines.join('\n');
}

/**
 * Evaluate human-approval governance gate before recording a hiring decision.
 * If bias-risk, missing-score, or calibration-split flags remain unresolved and the manager
 * chooses PROCEED_TO_OFFER, an explicit accountability acknowledgement is required.
 */
export function evaluateApprovalGovernanceGate({
  memo = null,
  decision = '',
  acknowledgeUnresolvedFlags = false
} = {}) {
  const biasFlagCount = memo?.biasRiskFlags?.length || 0;
  const missingScoreCount = memo?.missingScores?.length || 0;
  const calibrationGapCount = memo?.calibrationGaps?.length || 0;

  const unresolvedFlags = {
    biasFlagCount,
    missingScoreCount,
    calibrationGapCount,
    totalUnresolved: biasFlagCount + missingScoreCount + calibrationGapCount
  };

  const requiresAcknowledgement =
    decision === 'PROCEED_TO_OFFER' && unresolvedFlags.totalUnresolved > 0;

  if (requiresAcknowledgement && !acknowledgeUnresolvedFlags) {
    const parts = [];
    if (biasFlagCount > 0) parts.push(`${biasFlagCount} high-severity bias risk flag(s)`);
    if (missingScoreCount > 0) parts.push(`${missingScoreCount} missing competency score(s)`);
    if (calibrationGapCount > 0) parts.push(`${calibrationGapCount} calibration split(s)`);

    return {
      allowed: false,
      requiresAcknowledgement: true,
      unresolvedFlags,
      reason: `Cannot record PROCEED_TO_OFFER while ${parts.join(', ')} remain unresolved. Check the explicit human-accountability acknowledgement box after reviewing all flags, or choose Follow-Up / Hold instead.`
    };
  }

  return {
    allowed: true,
    requiresAcknowledgement,
    unresolvedFlags,
    acknowledged: requiresAcknowledgement ? Boolean(acknowledgeUnresolvedFlags) : false,
    reason: null
  };
}
