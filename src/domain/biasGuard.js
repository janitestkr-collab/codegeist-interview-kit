// This deterministic practice check is separate from scoring recorded feedback.
// Keep it self-contained so the offline showcase can run this exact function.
export function screenInterviewQuestion(question, guardrails) {
  const text = question.trim().replace(/\s+/g, ' ');
  const patterns = {
    'Age': /\b(how old|your age|years? old|date of birth|born in|year did you graduate|when did you graduate|retire(?:ment)?)\b/i,
    'Family & Pregnancy': /\b(married|marital|pregnan\w*|(?:have|your|any|many|planning|raising|want)(?: (?:any|young|more|a|your|own))* (?:children|kids|child|bab(?:y|ies))|childcare (?:at home|arrangements?)|maternity|spouse|husband|wife|(?:start|plan|hav)(?:e|ning|ing)? a family|family plans?)\b/i,
    'Health & Disability': /\b(disabilit(?:y|ies)|disabled|medical (?:conditions?|history)|health (?:issues?|problems?)|back issues|doctor visits?|medications?)\b/i,
    'Religion & Holidays': /\b(religio\w*|church|mosque|synagogue|faith|worship)\b/i,
    'Origin & Language': /\b(native (?:language|speaker|tongue)|nationality|where (?:were you born|are you (?:originally )?from|did you grow up)|country of origin|accent|ethnic\w*|race)\b/i,
    'Finances & Housing': /\b(own (?:your own |a )?(?:car|home)|rent|mortgage|commute|debts?|credit score|where do you live)\b/i
  };
  return guardrails.find(rule => patterns[rule.category]?.test(text)) || null;
}
