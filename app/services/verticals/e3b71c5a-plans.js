const PLANS = [
  { id: 'essential-care-plus', name: 'Essential Care Plus', baseCents: 28500, deductible: 1500, outOfPocketMax: 8000, network: 'Large Network', specialistCopay: 45, generic: 10, brand: 35 },
  { id: 'family-first', name: 'Family First Health Plan', baseCents: 68500, deductible: 1000, outOfPocketMax: 10000, network: 'Extensive Network', specialistCopay: 35, generic: 5, brand: 25 },
  { id: 'premium-care-elite', name: 'Premium Care Elite', baseCents: 48500, deductible: 500, outOfPocketMax: 5000, network: 'Unlimited Network', specialistCopay: 25, generic: 0, brand: 15 },
];

const AGE_BANDS = [
  { maxAge: 20, factor: 0.765 },
  { maxAge: 29, factor: 1 },
  { maxAge: 39, factor: 1.18 },
  { maxAge: 49, factor: 1.42 },
  { maxAge: 59, factor: 2.05 },
  { maxAge: 64, factor: 2.8 },
];
const TOBACCO_FACTOR = 1.2;

function ageOn(dateOfBirth, today = new Date()) {
  const dob = new Date(`${dateOfBirth}T00:00:00Z`);
  const hadBirthday = today.getUTCMonth() > dob.getUTCMonth()
    || (today.getUTCMonth() === dob.getUTCMonth() && today.getUTCDate() >= dob.getUTCDate());
  return today.getUTCFullYear() - dob.getUTCFullYear() - (hadBirthday ? 0 : 1);
}

const ageBand = age => AGE_BANDS.find(band => age <= band.maxAge);

function quotePlans({ dateOfBirth, tobacco }, today) {
  const age = ageOn(dateOfBirth, today);
  const band = ageBand(age);
  return PLANS.map(plan => ({
    ...plan,
    monthlyCents: Math.round(plan.baseCents * band.factor * (tobacco ? TOBACCO_FACTOR : 1)),
  }));
}

module.exports = { PLANS, ageOn, quotePlans };
