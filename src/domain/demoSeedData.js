/**
 * 100% fictional demo dataset for Interview Loop Kit (Codegeist 2026).
 * Shared by:
 * - In-app 1-click "Load Fictional Demo Loop" in jira:projectPage (Zero-CLI onboarding, zero external egress)
 * - Offline / REST CLI helper scripts/seed-demo.mjs
 *
 * Contains zero real personal data.
 */

export function demoSeedSummary(spaceId) {
  const id = String(spaceId || '').trim();
  return id && id !== '__jira_only__' ? '3 Jira candidates + 1 Confluence JD' : '3 Jira candidates';
}

export const DEMO_DATASET = {
  confluencePage: {
    title: 'Job Description: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)',
    htmlBody: `
<h2>Role Overview</h2>
<p>Oakridge Pediatric Clinic &amp; Early Care Hub (fictional 14-person family clinic and adjacent preschool wellness room) is hiring a <strong>Clinic Operations &amp; Family Care Coordinator</strong> to anchor front-desk check-in, parent communication, patient triage scheduling, and strict hygiene/privacy compliance.</p>
<h2>Key Responsibilities</h2>
<ul>
  <li>Manage front-desk patient check-in, appointment scheduling, insurance verification, and EHR chart accuracy during busy morning and after-school rush periods.</li>
  <li>Communicate empathetically with anxious parents and caregivers about wait times, allergy flags, immunization documentation, and clinic policies.</li>
  <li>Follow and verify strict infection-control, room sanitization, HIPAA privacy, and medication/allergy safety checklists without cutting corners.</li>
  <li>Coordinate clean shift handoffs between nurses, pediatric clinicians, and early-care room assistants when urgent walk-ins or staff absences occur.</li>
  <li>Spot recurring intake or scheduling bottlenecks and maintain clear handoff logs for the Practice Manager.</li>
</ul>
<h2>Requirements</h2>
<ul>
  <li>2+ years in a clinic front desk, pediatric office, childcare centre administration, or high-trust customer operations environment.</li>
  <li>Proven accuracy with EHR/scheduling systems, incident logs, and confidential family records.</li>
  <li>Calm de-escalation skills and dependable opening-shift attendance (7:30 AM - 4:00 PM weekdays).</li>
</ul>
`.trim()
  },
  candidates: [
    {
      summary: 'Candidate: Priya Nair — Clinic Operations & Family Care Coordinator (Fictional)',
      labels: ['interview-loop-demo', 'fictional-candidate'],
      descriptionTemplate: (jdPageId) => [
        'Fictional demo candidate for Codegeist 2026 Interview Loop Kit.',
        `Confluence JD Page ID: ${jdPageId}`,
        'Role: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)',
        'Stage: Final Debrief — 3 interviewer feedback comments recorded (strong observable evidence + intentional vague phrases + 1 missing competency score).'
      ].join('\n'),
      comments: [
        [
          'Interviewer: Dr. Hannah Sato (Clinical Lead)',
          'Safety, Hygiene & Protocol Adherence (4/4): Described catching an unlabeled allergy wristband during a busy 8:15 AM flu-clinic rush; immediately paused check-in, verified the chart with the nurse, documented the near-miss in the incident log, and added a two-person red-sticker check that reduced check-in misses to zero over 6 months.',
          'Team Handoffs, Reliability & Coaching (3/4): Explained how she wrote a 5-bullet shift handoff note covering pending lab callbacks and follow-up immunization forms before handing over to the afternoon coordinator.'
        ].join('\n'),
        [
          'Interviewer: Marcus Bennett (Practice Manager)',
          'Empathetic Patient & Family Communication (4/4): Walked through de-escalating a distressed parent whose child waited 35 minutes after an emergency walk-in; acknowledged the wait plainly, offered a quiet exam room, gave a 10-minute update cadence, and followed up by phone the next morning.',
          'She seemed nice and had really good energy throughout our conversation.'
        ].join('\n'),
        [
          'Interviewer: Elena Ortiz (Operations Coordinator)',
          'Empathetic Patient & Family Communication (3/4): Gave a specific example of translating a confusing insurance co-pay notice into a one-page plain-language summary for a new family and confirming their understanding before discharge.',
          'Overall felt like a natural fit and would get along with everyone on the front desk.'
        ].join('\n')
      ]
    },
    {
      summary: 'Candidate: Jordan Alvarez — Clinic Operations & Family Care Coordinator (Fictional)',
      labels: ['interview-loop-demo', 'fictional-candidate'],
      descriptionTemplate: (jdPageId) => [
        'Fictional demo candidate for Codegeist 2026 Interview Loop Kit.',
        `Confluence JD Page ID: ${jdPageId}`,
        'Role: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)',
        'Stage: Debrief — 3 interviewer feedback comments recorded (demonstrates 2/4 vs 4/4 calibration split, vague-feedback flags, and evidence-backed strengths/concerns).'
      ].join('\n'),
      comments: [
        [
          'Interviewer: Dr. Hannah Sato (Clinical Lead)',
          'Safety, Hygiene & Protocol Adherence (2/4): When asked about handling an infection-control checklist during a double-booked morning, admitted skipping the mid-day wipe-down log twice and could not explain how the clinic escalated a HIPAA fax mix-up.',
          'Came across as a bit quiet during the protocol probing.'
        ].join('\n'),
        [
          'Interviewer: Marcus Bennett (Practice Manager)',
          'Safety, Hygiene & Protocol Adherence (4/4): Warm personality and positive energy; I have a strong gut feeling they will pick up our checklists quickly.',
          'Scheduling, Documentation & Detail Accuracy (3/4): Detailed rebuilding a 3-provider appointment template in the EHR after double-bookings spiked 15%, adding buffer blocks for vaccine visits and cutting wait-time complaints in half over 4 weeks.'
        ].join('\n'),
        [
          'Interviewer: Elena Ortiz (Operations Coordinator)',
          'Team Handoffs, Reliability & Coaching (3/4): Described stepping in with 30 minutes notice when a coworker called out sick, triaging 22 morning check-ins, and logging every pending callback in the shared handover sheet before leaving.',
          'Empathetic Patient & Family Communication: Really nice person and great smile, just clicked with me right away.'
        ].join('\n')
      ]
    },
    {
      summary: 'Candidate: Sam Rivera — Clinic Operations & Family Care Coordinator (Fictional)',
      labels: ['interview-loop-demo', 'fictional-candidate'],
      descriptionTemplate: (jdPageId) => [
        'Fictional demo candidate for Codegeist 2026 Interview Loop Kit.',
        `Confluence JD Page ID: ${jdPageId}`,
        'Role: Clinic Operations & Family Care Coordinator (Oakridge Pediatric Clinic)',
        'Stage: Debrief — 2 interviewer feedback comments recorded (demonstrates HIGH-severity protected-characteristic bias risk detection alongside concrete operational evidence).'
      ].join('\n'),
      comments: [
        [
          'Interviewer: Dr. Hannah Sato (Clinical Lead)',
          'Safety, Hygiene & Protocol Adherence (3/4): Explained verifying patient wristband allergies against the EHR before every vaccine check-in and logging two sterilization autoclave temperature checks per shift.',
          'Scheduling, Documentation & Detail Accuracy (3/4): Described auditing 35 daily family intake forms and fixing missing insurance group numbers before morning appointments.'
        ].join('\n'),
        [
          'Interviewer: Marcus Bennett (Practice Manager)',
          'Empathetic Patient & Family Communication (3/4): Walked through calming an anxious caregiver over a delayed prescription refill by confirming pharmacy status within 10 minutes and calling back with an exact pickup window.',
          'Concern: Candidate has young kids and may be starting a family soon, so 7:30 AM opening shifts might be tough.',
          'Had a warm personality during the wrap-up.'
        ].join('\n')
      ]
    }
  ]
};
