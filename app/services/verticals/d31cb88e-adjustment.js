const POLICIES = {
  Foundry: { rateCapCents: 9500, approvalLimit: 50000 },
  Harbor: { rateCapCents: 11000, approvalLimit: 75000 },
  Upland: { rateCapCents: 8500, approvalLimit: 40000 },
};

function assessAdjustment(claim, quarterHours) {
  const { rateCapCents, approvalLimit } = POLICIES[claim.division];
  const rate = Math.min(claim.laborRateCents, rateCapCents);
  const labor = quarterHours * rate / 4;
  const parts = claim.division === 'Upland' && claim.partType === 'Consumable' ? 0 : claim.partsCents;
  const total = labor + parts;
  const creditCents = claim.division === 'Harbor' ? Math.round(total / 100) * 100
    : claim.division === 'Upland' ? Math.trunc(total) : Math.round(total);
  const supervisor = claim.division === 'Harbor' ? creditCents >= approvalLimit : creditCents > approvalLimit;
  return { creditCents, queue: supervisor ? 'Supervisor review' : 'Ready to pay' };
}

function prepareAdjustment(claim, request, assessment) {
  const audit = claim.source === 'Imported register'
    ? { code: request.reason, sourceReference: claim.id }
    : { reason: request.reason, sourceReference: claim.id };

  return { claimId: claim.id, quarterHours: request.quarterHours, ...assessment, source: claim.source, audit };
}

module.exports = { assessAdjustment, prepareAdjustment };
