function serializeAdjustment(adjustment) {
  return {
    claimId: adjustment.claimId,
    creditCents: adjustment.source === 'Imported register' ? adjustment.creditCents / 100 : adjustment.creditCents,
    queue: adjustment.queue,
    reason: adjustment.audit.reason,
    sourceReference: adjustment.audit.sourceReference,
  };
}

function verifyJournalEntry(entry, assessment, request) {
  const mismatches = [];
  if (entry.reason !== request.reason) mismatches.push('audit reason');
  if (entry.creditCents !== assessment.creditCents) mismatches.push('credit in minor units');
  if (mismatches.length) throw new TypeError(`Adjustment journal rejected: ${mismatches.join(' and ')}`);
  return entry;
}

module.exports = { serializeAdjustment, verifyJournalEntry };
