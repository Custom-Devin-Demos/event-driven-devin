const SAILINGS = [
  { id: 'RC-482711', ship: 'Icon of the Seas', itinerary: 'Eastern Caribbean & Perfect Day', date: '2027-02-13', port: 'Miami', destination: 'Caribbean', nights: 7, guests: 2, stateroom: 'Ocean View Balcony · 11234', tier: 'DIAMOND_PLUS', tierLabel: 'Diamond Plus', fare: 899 },
  { id: 'RC-482726', ship: 'Utopia of the Seas', itinerary: 'Bahamas & Perfect Day', date: '2027-03-12', port: 'Port Canaveral', destination: 'The Bahamas', nights: 3, guests: 2, stateroom: 'Ocean View Balcony · 10216', tier: 'DIAMOND', tierLabel: 'Diamond', fare: 379 },
];

const ADD_ONS = [
  { id: 'beach-club', category: 'Shore Excursions', title: 'Coco Beach Club Day Pass', subtitle: 'Perfect Day at CocoCay · Bahamas', description: 'Unwind on a private beach, swim in the infinity pool and enjoy a relaxed beachfront lunch.', unitCents: 12999, basis: 'PER_GUEST', art: 'beach' },
  { id: 'snorkel', category: 'Shore Excursions', title: 'Reef Snorkel & Beach Break', subtitle: 'Nassau · Bahamas', description: 'Explore a colorful reef with a local guide, then leave time to relax on the beach.', unitCents: 7499, basis: 'PER_GUEST', art: 'reef' },
  { id: 'unlimited-dining', category: 'Dining', title: 'Unlimited Dining Package', subtitle: 'Specialty restaurants · Onboard', description: 'Make it a different dinner every night, from steakhouse classics to fresh sushi and Italian favorites.', unitCents: 3999, basis: 'PER_GUEST_PER_NIGHT', art: 'dining' },
  { id: 'chops', category: 'Dining', title: 'Chops Grille Dinner', subtitle: 'Steakhouse · Onboard', description: 'Make a night of it with hand-cut steaks, classic sides and a signature dessert.', unitCents: 6499, basis: 'PER_GUEST', art: 'chops' },
];

const PRE_CRUISE_RATES = {
  PER_GUEST: { DIAMOND: { percent: 5 }, DIAMOND_PLUS: { percent: 10 } },
  PER_GUEST_PER_NIGHT: { DIAMOND: { percent: 5 }, DIAMONDPLUS: { percent: 10 } },
};

function applyMemberPricing(sailing, addOn, subtotalCents) {
  const { percent } = PRE_CRUISE_RATES[addOn.basis][sailing.tier];
  return Math.round(subtotalCents * percent / 100);
}

function priceAddOn(sailing, addOn, useMemberPricing) {
  const nights = addOn.basis === 'PER_GUEST_PER_NIGHT' ? sailing.nights : 1;
  const subtotalCents = addOn.unitCents * sailing.guests * nights;
  const discountCents = useMemberPricing ? applyMemberPricing(sailing, addOn, subtotalCents) : 0;
  return { subtotalCents, discountCents, totalCents: subtotalCents - discountCents, currency: 'USD' };
}

module.exports = { SAILINGS, ADD_ONS, priceAddOn };
