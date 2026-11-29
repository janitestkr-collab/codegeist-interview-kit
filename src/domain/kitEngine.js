/**
 * Pure domain engine for turning a Confluence job description or Jira issue description
 * into a structured, competency-anchored interview kit with:
 * - 12-competency catalog spanning clinics, childcare, and general Business Teams
 *   (Sales, Marketing, HR/People Ops, Finance/Compliance, Support/SLA, Stakeholder/Project)
 * - Dynamic JD parsing: detected tools/systems, schedule signals, structured keyword-based
 *   roleSpecificProbe per competency (zero raw JD excerpts or email addresses stored)
 * - Confluence Custom Competencies section parsing (HTML tables, HTML lists, Markdown lists)
 * - 1-4 behavioural scoring rubric and protected-characteristic "Do Not Ask" guardrails
 *
 * Runs 100% locally inside Atlassian Forge with zero external network egress.
 */

import crypto from 'node:crypto';

// Internationalized addresses (RFC 6531 UTF-8 local parts/domains, full-width @) included.
const EMAIL_ADDRESS_RE = /[^\s@＠<>()[\]\\,;:"'`]+[@＠][^\s@＠<>()[\]\\,;:"'`]+\.[^\s@＠<>()[\]\\,;:"'`.]{2,}/gu;

/**
 * Strip/redact any email address (real or fictional, ASCII or internationalized) so emails are
 * NEVER stored in KVS.
 */
export function redactEmailAddresses(text) {
  return String(text ?? '').replace(EMAIL_ADDRESS_RE, '[email-omitted]');
}

/**
 * Order- and title-independent reference for a custom competency: a short hash of its
 * normalized name. Used in ids, Jira tasks and structured comments instead of the title or
 * its position, so reordering JD rows never moves a score and titles never leave the kit.
 */
export function computeCustomCompetencyRef(name) {
  const normalized = String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const digest = crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 8);
  return `CC-${digest.toUpperCase()}`;
}

export function customCompetencyId(name) {
  return `custom-${computeCustomCompetencyRef(name).slice(3).toLowerCase()}`;
}

/**
 * Stable reference for any competency: custom ones get their hashed ref, catalog ones their id.
 */
export function competencyStableKey(comp) {
  if (!comp) return '';
  return comp.isCustom ? comp.stableRef || computeCustomCompetencyRef(comp.name) : String(comp.id || '');
}

export const CUSTOM_CRITERIA_PLACEHOLDER = {
  summary: 'Custom competency defined in the source JD Custom Competencies section (criteria text is read live from the JD after source access is verified).',
  lookFor: 'Specific behavioural evidence directly demonstrating the JD-defined criteria for this competency.'
};

/**
 * Compute a deterministic SHA-256 content hash of a JD's normalized text so any edit
 * to the live Confluence JD page or Jira description invalidates stale approvals.
 */
export function computeSourceContentHash(jdText) {
  const normalized = stripMarkupToText(String(jdText || ''))
    .replace(/\s+/g, ' ')
    .trim();
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export const DO_NOT_ASK_GUARDRAILS = [
  {
    category: 'Age',
    avoid: 'How old are you, or what year did you graduate high school/college?',
    askInstead: 'Are you legally authorized to work in this role and able to meet the published schedule?'
  },
  {
    category: 'Family & Pregnancy',
    avoid: 'Are you married, do you have young children, or do you plan to start a family soon?',
    askInstead: 'This role requires reliable coverage during published working hours. Can you consistently meet this schedule?'
  },
  {
    category: 'Health & Disability',
    avoid: 'Do you have any medical conditions, back issues, or frequent doctor visits?',
    askInstead: 'Are you able to perform the essential duties of this role, with or without reasonable accommodation?'
  },
  {
    category: 'Religion & Holidays',
    avoid: 'Which religious holidays do you observe, or do you attend church on Sundays?',
    askInstead: 'Here is our published rotation for weekend/holiday coverage. Are you able to work this rotation with standard accommodation policies?'
  },
  {
    category: 'Origin & Language',
    avoid: 'Where are you originally from, or is English your native language?',
    askInstead: 'Which languages can you use professionally to communicate with customers, patients, families, and colleagues?'
  },
  {
    category: 'Finances & Housing',
    avoid: 'Do you own your own car or rent nearby? How far is your commute?',
    askInstead: 'Do you have reliable transportation or setup to start on time for scheduled shifts?'
  }
];

const TOOL_SIGNAL_PATTERNS = [
  { label: 'EHR', regex: /\behr\b/i },
  { label: 'EMR', regex: /\bemr\b/i },
  { label: 'HIPAA', regex: /\bhipaa\b/i },
  { label: 'Salesforce', regex: /\bsalesforce\b/i },
  { label: 'HubSpot', regex: /\bhubspot\b/i },
  { label: 'CRM', regex: /\bcrm\b/i },
  { label: 'Jira', regex: /\bjira\b/i },
  { label: 'Confluence', regex: /\bconfluence\b/i },
  { label: 'SQL', regex: /\bsql\b/i },
  { label: 'Excel', regex: /\bexcel\b/i },
  { label: 'Google Sheets', regex: /\bgoogle\s+sheets\b/i },
  { label: 'BambooHR', regex: /\bbamboohr\b/i },
  { label: 'Workday', regex: /\bworkday\b/i },
  { label: 'HRIS', regex: /\bhris\b/i },
  { label: 'Payroll', regex: /\bpayroll\b/i },
  { label: 'QuickBooks', regex: /\bquickbooks\b/i },
  { label: 'NetSuite', regex: /\bnetsuite\b/i },
  { label: 'Xero', regex: /\bxero\b/i },
  { label: 'Stripe', regex: /\bstripe\b/i },
  { label: 'Zendesk', regex: /\bzendesk\b/i },
  { label: 'Intercom', regex: /\bintercom\b/i },
  { label: 'Freshdesk', regex: /\bfreshdesk\b/i },
  { label: 'GA4', regex: /\bga4\b|google\s+analytics/i },
  { label: 'Google Ads', regex: /\bgoogle\s+ads\b/i },
  { label: 'Meta Ads', regex: /\bmeta\s+ads\b/i },
  { label: 'SOC 2', regex: /\bsoc\s*2\b/i },
  { label: 'GDPR', regex: /\bgdpr\b/i },
  { label: 'SLA', regex: /\bsla\b/i },
  { label: 'ERP', regex: /\berp\b/i },
  { label: 'Slack', regex: /\bslack\b/i },
  { label: 'Notion', regex: /\bnotion\b/i }
];

export const COMPETENCY_CATALOG = [
  // ---- Clinic, Childcare & Care Operations (6) ----
  {
    id: 'safety-hygiene-compliance',
    domain: 'care',
    name: 'Safety, Hygiene & Protocol Adherence',
    interviewerRole: 'Clinical / Room Lead',
    keywords: [
      'patient safety', 'child safety', 'toddler safety', 'allergy safety', 'medication safety',
      'clinic safety', 'safety checklist', 'hygiene', 'sanitiz', 'infection', 'steril', 'hipaa',
      'allergy', 'medication', 'incident log', 'licensing ratio', 'licensing', 'first aid',
      'cpr', 'hazard', 'emergency', 'check-in', 'pick-up', 'pickup', 'safeguarding'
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
    domain: 'care',
    name: 'Empathetic Patient & Family Communication',
    interviewerRole: 'Practice Manager / Centre Director',
    keywords: [
      'patient', 'parent', 'family', 'families', 'child', 'children', 'caregiver', 'guardian',
      'front desk', 'reception', 'de-escalat', 'empathy', 'wait time', 'immunization', 'bedside'
    ],
    defaultSummary: 'Communicates clearly, calmly, and empathetically with anxious patients, parents, or caregivers while setting realistic expectations.',
    questions: [
      {
        prompt: 'Tell me about a time an anxious or upset parent, patient, or caregiver confronted you about a delay, billing issue, or care concern. Walk me through what you said and did.',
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
    domain: 'care',
    name: 'Scheduling, Documentation & Detail Accuracy',
    interviewerRole: 'Operations / Admin Coordinator',
    keywords: [
      'schedul', 'calendar', 'intake', 'ehr', 'emr', 'chart', 'insurance verification',
      'attendance', 'handoff log', 'handover', 'inventory', 'clinic', 'appointment',
      'opening-shift', 'front desk', 'patient check-in'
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
    domain: 'care',
    name: 'Team Handoffs, Reliability & Coaching',
    interviewerRole: 'Peer Team Member',
    keywords: [
      'co-teacher', 'assistant', 'nurse', 'dentist', 'doctor', 'clinician',
      'educator', 'shift handoff', 'handoff', 'coverage', 'punctual',
      'shift', 'walk-in', 'staff absence', 'weekday'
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
    domain: 'care',
    name: 'Child / Care Adaptability & Engagement',
    interviewerRole: 'Lead Educator / Clinical Supervisor',
    keywords: [
      'curriculum', 'lesson', 'sensory play', 'play-based', 'toddler', 'preschool', 'infant',
      'classroom', 'developmental', 'sensory', 'nap time', 'special needs', 'inclusion',
      'early childhood', 'childcare', 'pediatric', 'paediatric'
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
    domain: 'business',
    name: 'Structured Problem Solving & Ownership',
    interviewerRole: 'Hiring Manager',
    keywords: [
      'bottleneck', 'root cause', 'process improvement', 'ownership', 'initiative',
      'metric', 'kpi', 'workflow', 'optimization', 'efficiency', 'continuous improvement',
      'problem solving', 'operational'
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
  },

  // ---- Business Teams Domain Competencies (6 new -> 12 total) ----
  {
    id: 'sales-customer-discovery',
    domain: 'business',
    name: 'Sales & Customer Discovery',
    interviewerRole: 'Sales Manager / Account Lead',
    keywords: [
      'sales', 'pipeline', 'quota', 'b2b', 'outbound', 'inbound', 'prospect', 'discovery',
      'account executive', 'account manager', 'crm', 'salesforce', 'hubspot', 'renewal',
      'upsell', 'negotiation', 'revenue', 'deal', 'closing', 'territory', 'demo', 'buyer'
    ],
    defaultSummary: 'Runs disciplined customer discovery, qualifies real business pain cleanly in CRM, and guides deals to clear next steps without overpromising.',
    questions: [
      {
        prompt: 'Walk me through a complex B2B deal where your discovery uncovered a deeper business problem than the prospect initially stated. What questions did you ask and how did that shape the proposal?',
        followUps: [
          'How did you document qualification criteria and mutual next steps in your CRM?',
          'What objection surfaced before close, and what concrete evidence resolved it?'
        ],
        lookFor: 'Structured discovery questions, listening before pitching, clean CRM hygiene, realistic expectation-setting.'
      },
      {
        prompt: 'Tell me about a deal you chose to disqualify or lost late in the pipeline. What signals did you catch (or miss), and what changed in your process afterward?',
        followUps: [
          'How early did you forecast the risk to your manager?',
          'What specific change improved your win rate or forecast accuracy in the next quarter?'
        ],
        lookFor: 'Honest post-mortem, disciplined pipeline hygiene, measurable iteration without blaming leads or product.'
      }
    ],
    rubric: {
      1: 'Pitches features without uncovering buyer pain, relies on optimism over qualification data, or blames external factors for missed quota.',
      2: 'Follows a basic call script and logs deals inconsistently; struggles to navigate multi-stakeholder objections independently.',
      3: 'Runs structured discovery, maintains accurate CRM pipeline hygiene, and converts qualified opportunities predictably.',
      4: 'Uncovers high-value buyer needs, coaches peers on qualification/objection handling, and consistently improves team win rates.'
    }
  },
  {
    id: 'marketing-campaign-execution',
    domain: 'business',
    name: 'Marketing & Campaign Execution',
    interviewerRole: 'Marketing Lead / Growth Manager',
    keywords: [
      'marketing', 'campaign', 'seo', 'sem', 'content', 'social media', 'conversion',
      'funnel', 'demand gen', 'brand', 'brand safety', 'newsletter', 'google ads', 'meta ads',
      'ga4', 'google analytics', 'copywriting', 'launch', 'lifecycle', 'attribution', 'webinar', 'growth'
    ],
    defaultSummary: 'Plans and ships audience-grounded campaigns, measures funnel conversion rigorously, and iterates quickly on real performance data.',
    questions: [
      {
        prompt: 'Describe an end-to-end marketing campaign or product launch you owned from brief to post-launch review. What goal did you set, what channels did you use, and what were the measured results?',
        followUps: [
          'Which metric mattered most beyond vanity impressions, and how did you track attribution?',
          'What underperformed during the campaign and how did you adjust mid-flight?'
        ],
        lookFor: 'Clear audience hypothesis, disciplined channel execution, honest conversion metrics, concrete mid-campaign iteration.'
      },
      {
        prompt: 'Tell me about a content piece, landing page, or ad experiment that fell flat. How did you diagnose why and what did your next test show?',
        followUps: [
          'What qualitative customer or sales feedback paired with your analytics?',
          'How did you share the takeaway so the team did not repeat the mistake?'
        ],
        lookFor: 'Data-backed diagnosis, tight feedback loop with sales/customers, measurable lift on follow-up test.'
      }
    ],
    rubric: {
      1: 'Focuses only on output volume or aesthetics without clear audience research, conversion targets, or post-launch measurement.',
      2: 'Executes assigned campaign tasks reliably but needs direction to interpret funnel metrics or prioritize channel trade-offs.',
      3: 'Ships multi-channel campaigns on schedule, tracks conversion cleanly, and iterates effectively based on real data.',
      4: 'Builds repeatable growth/content playbooks that measurably lift pipeline conversion and align marketing closely with revenue teams.'
    }
  },
  {
    id: 'hr-people-operations',
    domain: 'business',
    name: 'HR & People Operations',
    interviewerRole: 'HR / People Ops Lead',
    keywords: [
      'human resources', 'hr generalist', 'people ops', 'people operations', 'recruiting',
      'recruitment', 'talent', 'onboarding', 'offboarding', 'benefits', 'employee relations',
      'performance review', 'bamboohr', 'workday', 'compensation', 'handbook', 'hris',
      'retention', 'generalist', 'employment law', 'leave management'
    ],
    defaultSummary: 'Runs fair, consistent people processes—onboarding, policy guidance, HRIS accuracy, and sensitive employee relations—with discretion and clarity.',
    questions: [
      {
        prompt: 'Tell me about a sensitive employee-relations or manager-coaching situation you navigated. How did you balance policy consistency, empathy, and confidentiality?',
        followUps: [
          'What factual documentation did you gather before recommending next steps?',
          'How did you ensure the process stayed fair and legally compliant?'
        ],
        lookFor: 'Objective fact-gathering, strict confidentiality, calm coaching of managers, consistent policy application.'
      },
      {
        prompt: 'Describe a people process—such as onboarding, benefits enrollment, or performance reviews—that you streamlined or rebuilt. What friction existed and how did you measure improvement?',
        followUps: [
          'Which HRIS or documentation tools did you use to cut manual errors?',
          'How did managers and new hires respond after rollout?'
        ],
        lookFor: 'End-to-end process ownership, zero-defect HRIS/record discipline, measurable reduction in errors or cycle time.'
      }
    ],
    rubric: {
      1: 'Relies on informal exceptions, skips documentation on sensitive issues, or struggles to maintain confidentiality.',
      2: 'Administers routine HR tickets accurately but needs heavy guidance on policy nuance or manager coaching.',
      3: 'Handles onboarding, HRIS records, and employee relations consistently, empathetically, and with thorough documentation.',
      4: 'Proactively upgrades people workflows and equips managers with clear, fair playbooks that strengthen retention and compliance.'
    }
  },
  {
    id: 'finance-compliance-controls',
    domain: 'business',
    name: 'Finance & Compliance Controls',
    interviewerRole: 'Finance / Operations Controller',
    keywords: [
      'finance', 'accounting', 'budget', 'forecast', 'reconciliation', 'audit', 'invoice',
      'accounts payable', 'accounts receivable', 'quickbooks', 'netsuite', 'xero', 'tax',
      'compliance', 'soc 2', 'gdpr', 'data privacy', 'internal control', 'financial', 'payroll',
      'bookkeeping', 'p&l', 'expense', 'billing'
    ],
    defaultSummary: 'Maintains accurate reconciliations, clear audit trails, and practical financial/regulatory controls while explaining numbers plainly to non-finance teams.',
    questions: [
      {
        prompt: 'Tell me about a reconciliation discrepancy, billing error, or compliance gap you uncovered during a close or audit. How did you trace the root cause and close the control gap?',
        followUps: [
          'What documentation or audit trail did you produce for leadership or auditors?',
          'What recurring check prevented the discrepancy from reappearing next period?'
        ],
        lookFor: 'Methodical variance tracing, clear audit documentation, durable control improvement without creating needless bureaucracy.'
      },
      {
        prompt: 'Describe a time you had to explain a budget variance, cash-flow trade-off, or compliance constraint to a non-finance stakeholder who wanted to move faster.',
        followUps: [
          'How did you frame the risk and options so they could make an informed decision?',
          'What outcome did you reach together?'
        ],
        lookFor: 'Plain-language financial clarity, constructive partnership, firm adherence to non-negotiable controls.'
      }
    ],
    rubric: {
      1: 'Overlooks discrepancies, leaves weak audit documentation, or treats compliance controls as optional under deadline pressure.',
      2: 'Completes routine bookkeeping/reporting accurately when templates exist, but struggles to diagnose anomalies independently.',
      3: 'Reconciles accounts cleanly, preserves clear audit trails, and communicates financial/compliance trade-offs effectively.',
      4: 'Strengthens close speed and control accuracy simultaneously, spotting risks early and building transparent reporting for leadership.'
    }
  },
  {
    id: 'support-sla-triage',
    domain: 'business',
    name: 'Support & SLA Triage',
    interviewerRole: 'Support Lead / Customer Success Manager',
    keywords: [
      'customer support', 'customer success', 'support ticket', 'zendesk', 'intercom',
      'freshdesk', 'sla', 'helpdesk', 'service desk', 'escalation', 'troubleshooting',
      'knowledge base', 'csat', 'nps', 'churn', 'triage', 'resolution time', 'tier 1',
      'tier 2', 'customer issue', 'queue'
    ],
    defaultSummary: 'Triages incoming customer requests against SLAs calmly, reproduces issues methodically, and turns repeat tickets into clear knowledge-base fixes.',
    questions: [
      {
        prompt: 'Walk me through a time an urgent customer escalation or outage spiked your support queue while SLA clocks were ticking. How did you prioritize, communicate, and resolve the top issues?',
        followUps: [
          'How did you decide what to solve directly versus escalate to engineering or ops?',
          'What specific details did you include in your escalation ticket and customer update?'
        ],
        lookFor: 'Calm severity-based triage, crisp reproduction steps, proactive customer status updates, zero dropped SLAs.'
      },
      {
        prompt: 'Give an example of a recurring customer question or bug you noticed in ticket trends. How did you reduce repeat volume permanently?',
        followUps: [
          'What documentation, macro, or product feedback did you create?',
          'How did ticket volume or CSAT change afterward?'
        ],
        lookFor: 'Pattern recognition across tickets, measurable deflection/CSAT gain, cross-team feedback loop.'
      }
    ],
    rubric: {
      1: 'Responds reactively without severity triage, escalates incomplete tickets, or leaves customers waiting without status updates.',
      2: 'Solves straightforward tickets politely but struggles to balance SLA urgency during queue spikes.',
      3: 'Triages accurately against SLAs, communicates clearly with frustrated customers, and writes clean escalations.',
      4: 'Raises team CSAT and cuts repeat ticket volume by turning recurring issues into self-serve guides and product fixes.'
    }
  },
  {
    id: 'stakeholder-project-alignment',
    domain: 'business',
    name: 'Stakeholder & Project Alignment',
    interviewerRole: 'Project / Operations Manager',
    keywords: [
      'stakeholder', 'cross-functional', 'roadmap', 'milestone', 'project management',
      'program', 'deliverable', 'jira', 'confluence', 'alignment', 'executive',
      'vendor', 'partner', 'timeline', 'scope', 'prioritiz', 'facilitat', 'quarterly', 'launch'
    ],
    defaultSummary: 'Aligns cross-functional stakeholders around clear scope, owners, and milestones, surfacing trade-offs early before deadlines slip.',
    questions: [
      {
        prompt: 'Tell me about a cross-functional project where two teams disagreed on priorities, scope, or timeline. How did you align everyone and keep delivery on track?',
        followUps: [
          'What written artifact (brief, decision log, milestone plan) created shared clarity?',
          'What trade-off did you negotiate, and how did the final delivery land?'
        ],
        lookFor: 'Clear written decision-making, surfacing risks early, respectful trade-off facilitation, verified delivery outcome.'
      },
      {
        prompt: 'Describe a project whose scope crept or hit an unexpected blocker mid-stream. How did you communicate the impact to stakeholders and reset expectations?',
        followUps: [
          'How early did you flag the slip, and what concrete options did you bring?',
          'What habit did you adopt in later projects to prevent repeat surprises?'
        ],
        lookFor: 'Early risk transparency, options-oriented communication, disciplined scope/change control.'
      }
    ],
    rubric: {
      1: 'Lets priorities drift without clear owners, hides schedule risks until deadlines pass, or avoids resolving team conflicts.',
      2: 'Tracks tasks and meeting notes reliably but needs manager intervention when stakeholders push competing priorities.',
      3: 'Maintains clear milestones and owners, surfaces risks early with options, and delivers cross-functional projects predictably.',
      4: 'Unblocks complex multi-team initiatives effortlessly, writes crisp decision records, and elevates organizational clarity.'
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
 * Detect high-level workplace setting for accurate context labeling across clinics,
 * childcare, and general Business Teams.
 */
export function detectWorkplaceSetting(text) {
  const lower = String(text || '').toLowerCase();
  const scores = [
    {
      label: 'Childcare & Early Education',
      score: ['childcare', 'preschool', 'toddler', 'infant', 'educator', 'classroom', 'daycare', 'early childhood', 'nap', 'licensing ratio']
        .filter((k) => lower.includes(k)).length
    },
    {
      label: 'Small Clinic & Healthcare Operations',
      score: ['clinic', 'patient', 'dental', 'medical', 'hipaa', 'ehr', 'emr', 'front desk', 'nurse', 'steriliz', 'appointment', 'pediatric']
        .filter((k) => lower.includes(k)).length
    },
    {
      label: 'Sales & Account Management',
      score: ['sales', 'pipeline', 'quota', 'b2b', 'outbound', 'account executive', 'salesforce', 'hubspot', 'renewal', 'revenue']
        .filter((k) => lower.includes(k)).length
    },
    {
      label: 'Marketing & Growth',
      score: ['marketing', 'campaign', 'seo', 'conversion', 'funnel', 'demand gen', 'brand', 'google ads', 'ga4', 'copywriting']
        .filter((k) => lower.includes(k)).length
    },
    {
      label: 'HR & People Operations',
      score: ['human resources', 'people ops', 'people operations', 'hr generalist', 'bamboohr', 'workday', 'employee relations', 'benefits', 'hris', 'recruiting']
        .filter((k) => lower.includes(k)).length
    },
    {
      label: 'Finance & Operations',
      score: ['accounting', 'finance', 'reconciliation', 'quickbooks', 'netsuite', 'accounts payable', 'bookkeeping', 'p&l', 'audit', 'forecast']
        .filter((k) => lower.includes(k)).length
    },
    {
      label: 'Customer Support & Success',
      score: ['customer support', 'customer success', 'zendesk', 'intercom', 'sla', 'helpdesk', 'csat', 'support ticket', 'escalation']
        .filter((k) => lower.includes(k)).length
    }
  ];

  scores.sort((a, b) => b.score - a.score);
  if (scores[0].score > 0) {
    return scores[0].label;
  }
  return 'Business & Operations Team';
}

/**
 * Extract concrete tools, platforms, and standards mentioned in the JD.
 */
export function extractDetectedTools(jdText) {
  const clean = stripMarkupToText(jdText || '');
  const found = [];
  for (const item of TOOL_SIGNAL_PATTERNS) {
    if (item.regex.test(clean)) {
      found.push(item.label);
    }
  }
  return found.slice(0, 8);
}

/**
 * Extract shift / schedule signals from JD text if present.
 */
const SCHEDULE_TOKENS = [
  { label: 'weekdays', regex: /\bweekdays?\b/i },
  { label: 'weekends', regex: /\bweekends?\b/i },
  { label: 'Mon-Fri', regex: /\bmon(?:day)?\s*(?:-|–|to)\s*fri(?:day)?\b/i },
  { label: 'evenings', regex: /\bevenings?\b/i },
  { label: 'overnight', regex: /\bovernights?\b|\bnight\s+shifts?\b/i },
  { label: 'opening shift', regex: /\bopening[-\s]shifts?\b/i },
  { label: 'closing shift', regex: /\bclosing[-\s]shifts?\b/i },
  { label: 'rotating shifts', regex: /\brotating\s+shifts?\b/i },
  { label: 'on-call', regex: /\bon[-\s]call\b/i },
  { label: 'hybrid', regex: /\bhybrid\b/i },
  { label: 'remote', regex: /\bremote\b/i },
  { label: '24/7', regex: /\b24\/7\b/ }
];

/**
 * Extract a structured shift / schedule signal (normalized time range + known schedule tokens).
 * Never copies surrounding free text, so names written next to a schedule stay out of the kit.
 */
export function extractScheduleSignal(jdText) {
  const clean = redactEmailAddresses(stripMarkupToText(jdText || ''));
  const parts = [];
  const timeRange = clean.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:-|–|to)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (timeRange) {
    const fmt = (h, m, ap) => `${Number(h)}${m ? `:${m}` : ''}${ap.toLowerCase()}`;
    parts.push(`${fmt(timeRange[1], timeRange[2], timeRange[3])}-${fmt(timeRange[4], timeRange[5], timeRange[6])}`);
  }
  for (const token of SCHEDULE_TOKENS) {
    if (token.regex.test(clean)) parts.push(token.label);
  }
  return parts.join(', ');
}

/**
 * Extract top concise responsibility highlights in memory (never copies email lines and
 * never persisted verbatim into KVS).
 */
export function extractRoleHighlights(jdText, maxHighlights = 5) {
  const clean = stripMarkupToText(jdText);
  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((l) => l.length >= 22 && l.length <= 220)
    .filter((l) => !/^custom\s+competencies\b/i.test(l))
    .filter((l) => !EMAIL_ADDRESS_RE.test(l));
  EMAIL_ADDRESS_RE.lastIndex = 0;

  const prioritized = lines.filter((l) =>
    /(manage|maintain|support|coordinat|communicat|ensure|document|lead|handle|monitor|supervis|assist|check|prepare|follow|triage|schedule|sanitiz|adapt|own|drive|build|run|negotiate|reconcil|audit|launch|deliver|advise|partner)/i.test(l)
  );
  const chosen = (prioritized.length >= 2 ? prioritized : lines).slice(0, maxHighlights);
  return chosen.map((l) => redactEmailAddresses(l));
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesKeyword(lowerText, keyword) {
  const kw = String(keyword || '').trim().toLowerCase();
  if (!kw) return false;
  // Require non-alphanumeric start boundary so e.g. "nap" does not match "snapshot" or "ehr" match "otherwise"
  const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegex(kw)}`, 'i');
  return re.test(lowerText);
}

function parseCustomLine(rawLine) {
  let cleaned = String(rawLine || '').replace(/^[-*•\d.)\s]+/, '').trim();
  if (cleaned.length < 4) return null;

  let interviewerRole = 'Hiring Manager';

  // Extract optional "(Owner: Role)" or "(Interviewer: Role)" BEFORE splitting on ':'
  const ownerMatch = cleaned.match(/\(\s*(?:owner|interviewer|role)\s*[:=-]?\s*([^)]+)\)/i);
  if (ownerMatch) {
    interviewerRole = ownerMatch[1].trim();
    cleaned = cleaned.replace(ownerMatch[0], ' ').replace(/\s{2,}/g, ' ').trim();
  }

  let namePart = cleaned;
  let description = '';

  const splitMatch = cleaned.match(/^(.+?)(?:\s*[:—–]\s+|\s+-\s+)(.+)$/);
  if (splitMatch) {
    namePart = splitMatch[1].trim();
    description = splitMatch[2].trim();
  }

  namePart = namePart.replace(/^[*_]+|[*_]+$/g, '').trim();
  if (namePart.length < 3 || namePart.length > 90) return null;

  return {
    name: namePart,
    interviewerRole,
    description: description || `Demonstrates strong real-world execution in ${namePart}.`
  };
}

/**
 * Parse optional user-defined Custom Competencies from a Confluence JD page
 * (supports HTML <table> or <ul>/<ol> under a "Custom Competencies" heading,
 * or Markdown "## Custom Competencies" bullet list).
 */
export function parseCustomCompetencies(jdText) {
  if (!jdText || typeof jdText !== 'string') return [];
  const results = [];
  const seenNames = new Set();

  const addParsed = (entry) => {
    if (!entry || !entry.name) return;
    const sanitized = {
      name: redactEmailAddresses(entry.name).trim(),
      interviewerRole: redactEmailAddresses(entry.interviewerRole || 'Hiring Manager').trim(),
      description: redactEmailAddresses(entry.description || '').trim()
    };
    const key = sanitized.name.toLowerCase();
    if (!key || seenNames.has(key)) return;
    seenNames.add(key);
    results.push(sanitized);
  };

  // 1. Confluence HTML storage format: <h2|h3|h4>Custom Competencies</h...> followed by <table> or <ul>/<ol>
  const htmlHeadingMatch = jdText.match(/<h[1-6][^>]*>[^<]*custom\s+competencies[^<]*<\/h[1-6]>([\s\S]*?)(?=<h[1-6]\b|$)/i);
  if (htmlHeadingMatch) {
    const sectionHtml = htmlHeadingMatch[1];

    // Check table rows first
    const tableMatch = sectionHtml.match(/<table[\s\S]*?<\/table>/i);
    if (tableMatch) {
      const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
      let rowMatch;
      while ((rowMatch = rowRegex.exec(tableMatch[0])) !== null) {
        const rowHtml = rowMatch[1];
        if (/<th\b/i.test(rowHtml) && !/<td\b/i.test(rowHtml)) continue;
        const cells = [];
        const cellRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
        let cellMatch;
        while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
          cells.push(stripMarkupToText(cellMatch[1]).replace(/\s+/g, ' ').trim());
        }
        if (cells.length >= 1 && cells[0].length >= 3) {
          const name = cells[0];
          if (/^competency$/i.test(name)) continue;
          const interviewerRole = cells.length >= 3 && cells[1] ? cells[1] : 'Hiring Manager';
          const description = cells.length >= 3
            ? (cells[2] || `Demonstrates verifiable execution in ${name}.`)
            : (cells[1] || `Demonstrates verifiable execution in ${name}.`);
          addParsed({ name, interviewerRole, description });
        }
      }
    }

    // Check HTML list items
    if (results.length === 0) {
      const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
      let liMatch;
      while ((liMatch = liRegex.exec(sectionHtml)) !== null) {
        const parsed = parseCustomLine(stripMarkupToText(liMatch[1]).replace(/\s+/g, ' ').trim());
        if (parsed) addParsed(parsed);
      }
    }
  }

  // 2. Markdown / plain text fallback: "## Custom Competencies" or "Custom Competencies:"
  if (results.length === 0) {
    const clean = stripMarkupToText(jdText);
    const mdMatch = clean.match(/(?:^|\n)(?:#{1,4}\s*)?custom\s+competencies\s*:?\s*\n([\s\S]*?)(?=\n(?:#{1,4}\s|[A-Z][A-Za-z &/]{2,35}:\s*\n)|$)/i);
    if (mdMatch) {
      const lines = mdMatch[1].split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const line of lines) {
        if (/^(requirements|responsibilities|qualifications|role overview|benefits)\b/i.test(line)) break;
        const parsed = parseCustomLine(line);
        if (parsed) addParsed(parsed);
      }
    }
  }

  return results.slice(0, 4);
}

/**
 * Build a complete structured competency object from a user-defined Confluence Custom Competency.
 */
function materializeCustomCompetency(custom, index, roleTitle, probe) {
  const stableRef = computeCustomCompetencyRef(custom.name);
  const id = customCompetencyId(custom.name);
  return {
    id,
    stableRef,
    order: index + 1,
    isCustom: true,
    name: custom.name,
    interviewerRole: custom.interviewerRole || 'Hiring Manager',
    // JD criteria prose is never stored; hydrateCustomCriteria() fills it from the live JD.
    summary: CUSTOM_CRITERIA_PLACEHOLDER.summary,
    matchedKeywords: ['custom-jd-competency'],
    roleSpecificProbe: probe,
    questions: [
      {
        id: `${id}-q1`,
        prompt: `Walk me through a concrete past example where you demonstrated ${custom.name} in a real work situation relevant to ${roleTitle}. What actions did you take and what was the outcome?`,
        followUps: [
          `What criteria or standard did you use to judge success in ${custom.name}?`,
          'What obstacle came up mid-way and how did you resolve it?'
        ],
        lookFor: CUSTOM_CRITERIA_PLACEHOLDER.lookFor
      },
      {
        id: `${id}-q2`,
        prompt: `Describe a time when delivering on ${custom.name} was harder than expected or required coordinating with others. What did you adjust and what measurable result followed?`,
        followUps: [
          'How did you verify the result with your team or stakeholders?',
          'What repeatable habit or template did you carry forward?'
        ],
        lookFor: 'Clear ownership, concrete before-and-after impact, and willingness to iterate on evidence.'
      }
    ],
    rubric: {
      1: `Cannot provide a concrete behavioural example of ${custom.name} or relies on vague assertions.`,
      2: `Shows partial familiarity with ${custom.name} but needed heavy direction or missed key outcomes.`,
      3: `Consistently demonstrates ${custom.name} independently with clear, verifiable behavioural evidence.`,
      4: `Role-model execution in ${custom.name}—improves team workflows and delivers measurable impact.`
    }
  };
}

/**
 * Build a structured, non-verbatim JD-anchored probe for a competency using detected tools,
 * matched JD keywords, and role focus — NEVER copying verbatim raw JD prose or emails into KVS.
 */
function buildRoleSpecificProbe({ comp, detectedTools, index, roleTitle = '' }) {
  const keywords = (comp.matchedKeywords || [])
    .filter((kw) => kw && kw !== 'custom-jd-competency')
    .slice(0, 3);
  const toolNote = detectedTools.length > 0
    ? ` (JD tools/standards: ${detectedTools.slice(0, 3).join(', ')})`
    : '';
  const focusLabel = comp.name || `Competency #${index + 1}`;
  const safeRole = redactEmailAddresses(roleTitle || 'this role');

  if (comp.isCustom) {
    return `JD-Anchored Probe: Ask for a specific past example demonstrating "${focusLabel}" in ${safeRole}${toolNote}, focusing on verifiable actions and outcomes.`;
  }
  if (keywords.length > 0) {
    return `JD-Anchored Probe: Focus on JD signals (${keywords.join(', ')}) for ${focusLabel}${toolNote}—ask for a concrete end-to-end past example.`;
  }
  if (detectedTools.length > 0) {
    return `JD-Anchored Probe: Ask for a concrete hands-on workflow example using ${detectedTools.slice(0, 3).join(', ')} tied directly to ${focusLabel}.`;
  }
  return `JD-Anchored Probe: Ask the candidate to tie a verifiable past example directly to day-one responsibilities for ${focusLabel} in ${safeRole}.`;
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
  const rawJd = jdText || '';
  const cleanText = redactEmailAddresses(stripMarkupToText(rawJd));
  const resolvedRoleTitle = redactEmailAddresses((roleTitle || sourceTitle || 'Hiring Role').trim());
  const combined = `${resolvedRoleTitle} ${redactEmailAddresses(sourceTitle || '')} ${cleanText}`.toLowerCase();
  const setting = detectWorkplaceSetting(combined);
  const detectedTools = extractDetectedTools(cleanText);
  const scheduleSignal = extractScheduleSignal(cleanText);
  const customParsed = parseCustomCompetencies(rawJd);
  const sourceContentHash = computeSourceContentHash(rawJd);

  const isCareSetting =
    setting === 'Small Clinic & Healthcare Operations' ||
    setting === 'Childcare & Early Education';

  // Score every catalog competency against the JD content
  const scored = COMPETENCY_CATALOG.map((comp) => {
    const matchedKeywords = comp.keywords.filter((kw) => matchesKeyword(combined, kw));
    // Domain affinity tie-breaker prevents clinic competencies from appearing on unrelated business JDs
    const domainBonus =
      (isCareSetting && comp.domain === 'care') || (!isCareSetting && comp.domain === 'business')
        ? 0.25
        : 0;
    return { comp, matchedKeywords, score: matchedKeywords.length, sortScore: matchedKeywords.length + domainBonus };
  });

  scored.sort((a, b) => b.sortScore - a.sortScore);

  const competencies = [];
  const usedNames = new Set();

  // 1. Prioritize Confluence/JD Custom Competencies first (up to 4)
  for (const custom of customParsed) {
    if (competencies.length >= 4) break;
    const probe = buildRoleSpecificProbe({
      comp: { name: custom.name, isCustom: true, matchedKeywords: custom.name.toLowerCase().split(/\s+/) },
      detectedTools,
      index: competencies.length,
      roleTitle: resolvedRoleTitle
    });
    competencies.push(materializeCustomCompetency(custom, competencies.length, resolvedRoleTitle, probe));
    usedNames.add(custom.name.toLowerCase());
  }

  // 2. Fill remaining slots up to 4 from highest-scoring catalog competencies
  for (const item of scored) {
    if (competencies.length >= 4) break;
    if (usedNames.has(item.comp.name.toLowerCase())) continue;

    const { comp, matchedKeywords } = item;
    const jdSignalNote = matchedKeywords.length > 0
      ? `Anchored to JD signals: ${matchedKeywords.slice(0, 4).join(', ')}.`
      : 'Core structured-hiring baseline competency for this role.';

    const probe = buildRoleSpecificProbe({
      comp: { ...comp, matchedKeywords },
      detectedTools,
      index: competencies.length,
      roleTitle: resolvedRoleTitle
    });

    competencies.push({
      id: comp.id,
      order: competencies.length + 1,
      isCustom: false,
      name: comp.name,
      interviewerRole: comp.interviewerRole,
      summary: `${comp.defaultSummary} ${jdSignalNote}`,
      matchedKeywords: matchedKeywords.slice(0, 6),
      roleSpecificProbe: probe,
      questions: comp.questions.map((q, qIdx) => ({
        id: `${comp.id}-q${qIdx + 1}`,
        prompt: q.prompt,
        followUps: [...q.followUps],
        lookFor: q.lookFor
      })),
      rubric: { ...comp.rubric }
    });
    usedNames.add(comp.name.toLowerCase());
  }

  const tailoredDoNotAsk = DO_NOT_ASK_GUARDRAILS.map((item) => {
    if (item.category === 'Family & Pregnancy' && scheduleSignal) {
      return {
        ...item,
        askInstead: `This role requires coverage for "${scheduleSignal}". Can you reliably meet this published schedule?`
      };
    }
    return { ...item };
  });

  return {
    kitVersion: '2.3.0',
    catalogSize: COMPETENCY_CATALOG.length,
    customCompetencyCount: customParsed.length,
    generatedAt: new Date().toISOString(),
    issueKey: issueKey || null,
    roleTitle: resolvedRoleTitle,
    workplaceSetting: setting,
    detectedTools,
    scheduleSignal: scheduleSignal || null,
    source: {
      type: sourceType,
      ref: sourceRef || issueKey || 'manual',
      title: sourceType === 'jira-description' ? (issueKey || 'Jira Issue') : redactEmailAddresses(sourceTitle || resolvedRoleTitle),
      contentHash: sourceContentHash
    },
    scoringScale: {
      1: '1 - Below Bar (Concern / No Evidence)',
      2: '2 - Developing (Partial / Needs Heavy Coaching)',
      3: '3 - Meets Bar (Solid, Independent Execution)',
      4: '4 - Exceeds Bar (Strong Role Model / Multiplier)'
    },
    competencies,
    doNotAsk: tailoredDoNotAsk,
    dataResidency: 'Stored strictly inside Atlassian Forge KVS (zero Jira issue properties written; no emails, raw JD excerpts, or custom criteria prose stored). Zero direct external egress.'
  };
}

function customCriteriaText(description) {
  return {
    summary: `${description} Defined in JD Custom Competencies section.`,
    lookFor: `Specific behavioural evidence directly demonstrating: ${description}`
  };
}

/**
 * Return a display copy of a stored kit with custom-competency criteria text read from the live
 * JD (only call after the caller's source access was verified). Never persist the result.
 */
export function hydrateCustomCriteria(kit, liveJdText) {
  if (!kit || !Array.isArray(kit.competencies)) return kit;
  const liveCustoms = new Map(
    parseCustomCompetencies(liveJdText || '').map((c) => [computeCustomCompetencyRef(c.name), c])
  );
  return {
    ...kit,
    competencies: kit.competencies.map((comp) => {
      if (!comp.isCustom) return comp;
      const stableRef = comp.stableRef || computeCustomCompetencyRef(comp.name);
      const live = liveCustoms.get(stableRef);
      if (!live) return { ...comp, stableRef };
      const text = customCriteriaText(live.description);
      return {
        ...comp,
        stableRef,
        summary: text.summary,
        questions: (comp.questions || []).map((q, idx) => (idx === 0 ? { ...q, lookFor: text.lookFor } : q))
      };
    })
  };
}

/**
 * Normalize a kit into its storable form: drops raw excerpts/highlights and replaces any custom
 * criteria prose (e.g. a hydrated display copy, or a pre-v3.5 kit) with fixed placeholders.
 */
export function toStoredKit(kit) {
  if (!kit || typeof kit !== 'object') return kit;
  const stored = structuredClone(kit);
  delete stored.roleHighlights;
  if (stored.source && typeof stored.source === 'object') delete stored.source.excerpt;
  if (Array.isArray(stored.competencies)) {
    stored.competencies = stored.competencies.map((comp) => {
      if (!comp?.isCustom) return comp;
      return {
        ...comp,
        stableRef: comp.stableRef || computeCustomCompetencyRef(comp.name),
        summary: CUSTOM_CRITERIA_PLACEHOLDER.summary,
        questions: (comp.questions || []).map((q, idx) =>
          idx === 0 ? { ...q, lookFor: CUSTOM_CRITERIA_PLACEHOLDER.lookFor } : q
        )
      };
    });
  }
  return stored;
}

/**
 * Positions ("Competency #N") whose competency changed between the previous kit and this one,
 * accumulated across refreshes. Number-only feedback references to these positions are ambiguous.
 */
export function computeAmbiguousCompetencyNumbers(previousKit, nextKit) {
  const ambiguous = new Set(
    (Array.isArray(previousKit?.ambiguousCompetencyNumbers) ? previousKit.ambiguousCompetencyNumbers : []).map(Number)
  );
  const byOrder = (kit) =>
    new Map((kit?.competencies || []).map((c, idx) => [Number(c.order || idx + 1), competencyStableKey(c)]));
  const prev = byOrder(previousKit);
  const next = byOrder(nextKit);
  for (const [order, key] of prev) {
    if (next.get(order) !== key) ambiguous.add(order);
  }
  return [...ambiguous].filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
}
