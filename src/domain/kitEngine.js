/**
 * Pure domain engine for turning a Confluence job description or Jira issue description
 * into a structured, competency-anchored interview kit with a 1-4 scoring rubric and
 * protected-characteristic "Do Not Ask" guardrails.
 *
 * Runs 100% locally inside Atlassian Forge with zero external network egress.
 */

export const DO_NOT_ASK_GUARDRAILS = [
  {
    category: 'Age & Graduation Year',
    avoid: 'How old are you, or what year did you graduate high school/college?',
    askInstead: 'Are you legally authorized to work in this role and able to meet the shift schedule?'
  },
  {
    category: 'Family, Marital & Pregnancy Plans',
    avoid: 'Are you married, do you have young children, or do you plan to start a family soon?',
    askInstead: 'This role requires coverage from 7:30 AM to 4:00 PM on weekdays. Can you reliably meet this schedule?'
  },
  {
    category: 'Health, Medical History & Disability',
    avoid: 'Do you have any medical conditions, back issues, or frequent doctor visits?',
    askInstead: 'Are you able to perform the essential duties of this role, with or without reasonable accommodation?'
  },
  {
    category: 'Religion & Cultural Holidays',
    avoid: 'Which religious holidays do you observe, or do you attend church on Sundays?',
    askInstead: 'Here is our published rotation for weekend/holiday coverage. Are you able to work this rotation with standard accommodation policies?'
  },
  {
    category: 'National Origin & First Language',
    avoid: 'Where are you originally from, or is English your native language?',
    askInstead: 'Which languages can you use professionally to communicate with patients, families, and colleagues?'
  },
  {
    category: 'Personal Finances & Living Situation',
    avoid: 'Do you own your own car or rent nearby? How far is your commute?',
    askInstead: 'Do you have reliable transportation to arrive on time for scheduled opening shifts?'
  }
];

const COMPETENCY_CATALOG = [
  {
    id: 'safety-hygiene-compliance',
    name: 'Safety, Hygiene & Protocol Adherence',
    interviewerRole: 'Clinical / Room Lead',
    keywords: [
      'safety', 'hygiene', 'sanitiz', 'infection', 'steril', 'hipaa', 'privacy', 'allergy',
      'medication', 'incident', 'licensing', 'ratio', 'compliance', 'protocol', 'first aid',
      'cpr', 'hazard', 'emergency', 'supervision', 'check-in', 'pick-up', 'pickup', 'safeguarding'
    ],
    defaultSummary: 'Follows safety, privacy, sanitation, and regulatory protocols consistently even during busy rush periods.',
    questions: [
      {
        prompt: 'Tell me about a time you noticed a safety, hygiene, or privacy gap during a busy shift. What did you do right away and how did you prevent it from recurring?',
        followUps: [
          'What specific protocol or checklist applied in that situation?',
          'How did you document or escalate the issue to your lead or team?',
          'What changed in the workflow afterward?'
        ],
        lookFor: 'Immediate risk containment, accurate incident documentation, proactive checklist follow-through without blaming.'
      },
      {
        prompt: 'Describe a moment when following a mandatory protocol slowed you down while people were waiting. How did you balance speed with safety?',
        followUps: [
          'How did you communicate the brief wait to the patient, parent, or colleague?',
          'Which steps did you refuse to skip, and why?'
        ],
        lookFor: 'Clear boundary on non-negotiable safety/privacy rules paired with calm, transparent communication.'
      }
    ],
    rubric: {
      1: 'Dismisses protocols as bureaucracy, admits cutting safety/privacy corners under pressure, or cannot give a concrete example.',
      2: 'Follows checklists when reminded but relies on others to spot hazards or misses follow-up documentation.',
      3: 'Consistently follows safety, hygiene, and privacy protocols independently; logs and escalates issues clearly.',
      4: 'Proactively spots recurring hazards, improves team checklists/handoffs, and coaches peers calmly without friction.'
    }
  },
  {
    id: 'patient-family-communication',
    name: 'Empathetic Patient & Family Communication',
    interviewerRole: 'Practice Manager / Centre Director',
    keywords: [
      'patient', 'parent', 'family', 'families', 'child', 'children', 'caregiver', 'guardian',
      'front desk', 'reception', 'de-escalat', 'empathy', 'complaint', 'update', 'onboarding',
      'check-in', 'phone', 'triage', 'client', 'customer', 'communication', 'bedside', 'rapport'
    ],
    defaultSummary: 'Communicates clearly, calmly, and empathetically with anxious patients, parents, or clients while setting realistic expectations.',
    questions: [
      {
        prompt: 'Tell me about a time an anxious or upset parent, patient, or client confronted you about a delay, billing issue, or care concern. Walk me through what you said and did.',
        followUps: [
          'What exact words or actions helped lower the tension?',
          'What concrete next step or timeline did you give them?',
          'How did you follow up afterward so they felt heard?'
        ],
        lookFor: 'Active listening without defensiveness, specific de-escalation actions, clear expectation-setting, documented follow-up.'
      },
      {
        prompt: 'Give an example of when you had to explain a complex schedule, care routine, or policy to someone who seemed confused or overwhelmed.',
        followUps: [
          'How did you check that they understood the key details?',
          'What visual aid, written summary, or recap did you provide?'
        ],
        lookFor: 'Plain-language translation, checking for comprehension, respectful tone tailored to the listener.'
      }
    ],
    rubric: {
      1: 'Becomes defensive, blames the upset person, or gives only vague generalizations ("I am just really friendly").',
      2: 'Remains polite but struggles to set clear next steps or immediately hands off routine concerns to a manager.',
      3: 'Listens calmly, validates concerns, gives accurate next steps, and documents the outcome for the team.',
      4: 'De-escalates tough conversations with empathy and precision, closes the loop proactively, and builds lasting family/patient trust.'
    }
  },
  {
    id: 'scheduling-records-operations',
    name: 'Scheduling, Documentation & Detail Accuracy',
    interviewerRole: 'Operations / Admin Coordinator',
    keywords: [
      'schedul', 'calendar', 'intake', 'ehr', 'emr', 'record', 'chart', 'billing', 'insurance',
      'attendance', 'log', 'handoff', 'handover', 'inventory', 'supplies', 'admin', 'coordinat',
      'accuracy', 'detail', 'documentation', 'shift', 'coverage', 'multi-task', 'multitask', 'triage'
    ],
    defaultSummary: 'Maintains accurate records, schedules, and shift handoffs with minimal errors across competing priorities.',
    questions: [
      {
        prompt: 'Describe a shift where multiple urgent tasks hit at once—such as check-ins, phone calls, schedule changes, and required logs. How did you decide what to handle first?',
        followUps: [
          'What system or checklist did you use so nothing slipped through the cracks?',
          'Was there an error or near-miss, and how did you catch it?'
        ],
        lookFor: 'Explicit triage criteria (urgency/safety first), repeatable tracking method, clean handoff notes.'
      },
      {
        prompt: 'Tell me about a documentation or scheduling mistake you caught—yours or a teammate’s. How did you fix it and update the records?',
        followUps: [
          'How quickly did you notify affected people?',
          'What habit or check did you add afterward to avoid repeating it?'
        ],
        lookFor: 'Ownership of errors, fast correction, concrete preventative habit.'
      }
    ],
    rubric: {
      1: 'Cannot explain a prioritization method, treats documentation as optional, or hides/minimizes mistakes.',
      2: 'Manages routine tasks well but drops documentation or handoff accuracy when interruptions stack up.',
      3: 'Triages calmly, keeps charts/logs/schedules accurate under load, and owns corrections promptly.',
      4: 'Designs simple handoff templates or double-check routines that cut team scheduling/charting errors measurably.'
    }
  },
  {
    id: 'team-handoffs-reliability',
    name: 'Team Handoffs, Reliability & Coaching',
    interviewerRole: 'Peer Team Member',
    keywords: [
      'team', 'collaborat', 'co-teacher', 'assistant', 'nurse', 'dentist', 'doctor', 'clinician',
      'educator', 'handoff', 'coverage', 'reliable', 'punctual', 'feedback', 'mentor', 'train',
      'support', 'conflict', 'peer', 'shift', 'cross-functional'
    ],
    defaultSummary: 'Shows up reliably, hands off cleanly across shifts, and handles peer disagreements constructively.',
    questions: [
      {
        prompt: 'Tell me about a time a teammate was overwhelmed or disagreed with you about how to handle a routine during a busy day. How did you work through it?',
        followUps: [
          'How did you raise the issue without escalating tension in front of patients or children?',
          'What agreement did you reach, and how did it hold up the next week?'
        ],
        lookFor: 'Private, respectful feedback; shared focus on patient/child outcomes; concrete working agreement.'
      },
      {
        prompt: 'Describe how you prepare a shift handoff or cover for an unexpected absence so the next person can step in smoothly.',
        followUps: [
          'What exact details do you always include in your handoff?',
          'Give an example where your handoff prevented a mix-up.'
        ],
        lookFor: 'Structured written/verbal handoff discipline, dependable coverage mindset, zero drama.'
      }
    ],
    rubric: {
      1: 'Avoids direct team communication, vents in front of clients/families, or leaves shift gaps undocumented.',
      2: 'Helpful when asked directly, but handoffs are inconsistent and feedback is avoided until issues grow.',
      3: 'Reliable teammate who gives thorough shift handoffs and resolves day-to-day friction professionally.',
      4: 'Elevates the whole team—spots bottlenecks early, shares concise handoffs, and mentors newer staff warmly.'
    }
  },
  {
    id: 'curriculum-care-adaptability',
    name: 'Child / Care Adaptability & Engagement',
    interviewerRole: 'Lead Educator / Clinical Supervisor',
    keywords: [
      'curriculum', 'lesson', 'play', 'toddler', 'preschool', 'infant', 'classroom', 'behavior',
      'behaviour', 'developmental', 'sensory', 'nap', 'routine', 'special needs', 'inclusion',
      'transition', 'activity', 'activities', 'learning', 'pediatric', 'paediatric'
    ],
    defaultSummary: 'Adapts daily care routines and activities to individual developmental, emotional, or sensory needs while keeping group flow calm.',
    questions: [
      {
        prompt: 'Tell me about a time a child or patient had a difficult transition or unexpected behavioral reaction during a group routine. What specific steps did you take?',
        followUps: [
          'How did you keep the rest of the room or schedule safe and calm at the same time?',
          'How did you share the observation with the family or care lead?'
        ],
        lookFor: 'Calm co-regulation techniques, maintaining group supervision/ratios, objective non-judgmental reporting to families.'
      },
      {
        prompt: 'Give an example of how you adapted a planned activity or care routine for someone with different sensory, language, or developmental needs.',
        followUps: [
          'What signals told you the original plan was not working?',
          'How did you know your adjustment helped?'
        ],
        lookFor: 'Observation-driven adaptation, inclusive mindset, measurable improvement in comfort or engagement.'
      }
    ],
    rubric: {
      1: 'Uses rigid one-size-fits-all approach or labels individuals negatively instead of adapting the routine.',
      2: 'Shows warmth and care but needs supervisor direction to adjust routines or manage group transitions.',
      3: 'Reads individual cues accurately, adapts routines safely, and communicates objective observations to leads/families.',
      4: 'Creates inclusive, calm transitions effortlessly and documents practical strategies teammates can reuse.'
    }
  },
  {
    id: 'problem-solving-ownership',
    name: 'Structured Problem Solving & Ownership',
    interviewerRole: 'Hiring Manager',
    keywords: [
      'improve', 'process', 'problem', 'ownership', 'initiative', 'metric', 'quality', 'workflow',
      'tool', 'system', 'report', 'budget', 'vendor', 'project', 'deliver', 'priorit', 'lead',
      'manager', 'supervisor', 'operations'
    ],
    defaultSummary: 'Identifies recurring operational bottlenecks, tests practical fixes, and tracks measurable improvements.',
    questions: [
      {
        prompt: 'Tell me about a recurring snag or bottleneck in your workplace that nobody had formally assigned you to fix. What did you observe and what did you change?',
        followUps: [
          'How did you get buy-in from busy colleagues or leadership?',
          'How did you verify the change actually saved time or reduced errors?'
        ],
        lookFor: 'Root-cause observation, lightweight pilot/iteration, concrete before-and-after outcome.'
      },
      {
        prompt: 'Describe a time a plan or workflow change you proposed did not work as expected. What did you learn and adjust?',
        followUps: [
          'What evidence showed it was not working?',
          'How did you communicate the pivot to the team?'
        ],
        lookFor: 'Intellectual honesty, willingness to measure results, pragmatic iteration.'
      }
    ],
    rubric: {
      1: 'Describes problems passively without taking action or blames external circumstances.',
      2: 'Fixes immediate symptoms when asked but rarely looks for root causes or checks results.',
      3: 'Spots recurring snags, proposes practical improvements, and verifies outcomes with the team.',
      4: 'Drives durable, simple operational improvements that save team time and measurably improve quality.'
    }
  }
];

/**
 * Strip HTML / Confluence storage tags into clean readable text.
 */
export function stripMarkupToText(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Detect high-level workplace setting for subtle context labeling.
 */
export function detectWorkplaceSetting(text) {
  const lower = text.toLowerCase();
  const childcareScore = ['childcare', 'preschool', 'toddler', 'infant', 'educator', 'classroom', 'daycare', 'early childhood', 'nap', 'licensing ratio']
    .filter((k) => lower.includes(k)).length;
  const clinicScore = ['clinic', 'patient', 'dental', 'medical', 'hipaa', 'ehr', 'emr', 'triage', 'front desk', 'nurse', 'steriliz', 'appointment', 'pediatric']
    .filter((k) => lower.includes(k)).length;

  if (childcareScore >= clinicScore && childcareScore > 0) return 'Childcare & Early Education';
  if (clinicScore > 0) return 'Small Clinic & Healthcare Operations';
  return 'Small Business & Operations Team';
}

/**
 * Extract top concise responsibility highlights from JD text so the kit is visibly anchored
 * to the actual Confluence page or Jira description.
 */
export function extractRoleHighlights(jdText, maxHighlights = 5) {
  const clean = stripMarkupToText(jdText);
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((l) => l.length >= 22 && l.length <= 200);

  const prioritized = lines.filter((l) =>
    /(manage|maintain|support|coordinat|communicat|ensure|document|lead|handle|monitor|supervis|assist|check|prepare|follow|triage|schedule|sanitiz|adapt)/i.test(l)
  );
  const chosen = (prioritized.length >= 2 ? prioritized : lines).slice(0, maxHighlights);
  return chosen;
}

/**
 * Generate a complete structured Interview Kit from a JD (Confluence page or Jira description).
 */
export function generateInterviewKit({
  roleTitle,
  jdText,
  sourceType = 'jira-description',
  sourceRef = '',
  sourceTitle = '',
  issueKey = ''
}) {
  const cleanText = stripMarkupToText(jdText || '');
  const combined = `${roleTitle || ''} ${sourceTitle || ''} ${cleanText}`.toLowerCase();
  const setting = detectWorkplaceSetting(combined);
  const highlights = extractRoleHighlights(cleanText, 5);

  // Score every catalog competency against the JD content
  const scored = COMPETENCY_CATALOG.map((comp) => {
    const matchedKeywords = comp.keywords.filter((kw) => combined.includes(kw));
    return { comp, matchedKeywords, score: matchedKeywords.length };
  });

  // Always pick 4 distinct competencies, prioritizing highest JD keyword overlap
  scored.sort((a, b) => b.score - a.score);
  const selected = scored.slice(0, 4);

  const competencies = selected.map(({ comp, matchedKeywords }, index) => {
    const jdSignalNote = matchedKeywords.length > 0
      ? `Anchored to JD signals: ${matchedKeywords.slice(0, 4).join(', ')}.`
      : 'Core structured-hiring baseline competency for this role.';

    return {
      id: comp.id,
      order: index + 1,
      name: comp.name,
      interviewerRole: comp.interviewerRole,
      summary: `${comp.defaultSummary} ${jdSignalNote}`,
      matchedKeywords: matchedKeywords.slice(0, 6),
      questions: comp.questions.map((q, qIdx) => ({
        id: `${comp.id}-q${qIdx + 1}`,
        prompt: q.prompt,
        followUps: [...q.followUps],
        lookFor: q.lookFor
      })),
      rubric: { ...comp.rubric }
    };
  });

  const resolvedRoleTitle = (roleTitle || sourceTitle || 'Hiring Role').trim();

  return {
    kitVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    issueKey: issueKey || null,
    roleTitle: resolvedRoleTitle,
    workplaceSetting: setting,
    source: {
      type: sourceType,
      ref: sourceRef || issueKey || 'manual',
      title: sourceTitle || resolvedRoleTitle,
      excerpt: cleanText.slice(0, 320)
    },
    roleHighlights: highlights,
    scoringScale: {
      1: '1 - Below Bar (Concern / No Evidence)',
      2: '2 - Developing (Partial / Needs Heavy Coaching)',
      3: '3 - Meets Bar (Solid, Independent Execution)',
      4: '4 - Exceeds Bar (Strong Role Model / Multiplier)'
    },
    competencies,
    doNotAsk: DO_NOT_ASK_GUARDRAILS,
    dataResidency: 'Stored strictly inside Atlassian (Forge KVS + Jira issue property). Zero external egress.'
  };
}
