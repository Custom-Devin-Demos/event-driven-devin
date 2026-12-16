const STATES = ['AZ', 'CT', 'MA', 'ME', 'NH', 'NJ', 'NY', 'RI', 'TX', 'VT'];
const ZIP_MESSAGE = 'ZIP code must be 5 digits';

const normalizeZip = value => String(Number(String(value ?? '').trim()));

function validateDeliveryAddress(input) {
  const { street, city, state, zip } = input || {};
  const errors = {};
  if (typeof street !== 'string' || !street.trim()) errors.street = 'Street address is required';
  if (typeof city !== 'string' || !city.trim()) errors.city = 'City is required';
  if (!STATES.includes(state)) errors.state = 'Select a state';
  const normalized = normalizeZip(zip);
  if (!/^\d{5}$/.test(normalized)) errors.zip = ZIP_MESSAGE;
  return { errors, address: { street: String(street || '').trim(), city: String(city || '').trim(), state, zip: normalized } };
}

module.exports = { STATES, ZIP_MESSAGE, validateDeliveryAddress };
