/**
 * Normalizes a phone number to E.164.
 *
 * A number that carries a country code (a leading "+" or the "00" dialling prefix) keeps it: "+65 8123 4567" is a
 * Singapore number and must never become an Indian one, or a guest's messages go to a stranger.
 *
 * Only a number with NO country code gets the default country, India: 10 digits, or 11 digits with a trunk "0".
 * Anything else without a prefix is taken to already start with its country code (for example "919876543210").
 */
export function normalizePhoneNumber(phone: string | null | undefined): string {
  if (!phone) return '';

  // Channel prefix, and the apostrophe spreadsheets put in front of a number to keep its "+".
  const raw = phone.trim().replace(/^whatsapp:/i, '').trim().replace(/^'/, '').trim();

  const international = raw.startsWith('+') || raw.startsWith('00');
  // "(0)" is a trunk digit that is not dialled after a country code: +44 (0)7700 900123.
  let digits = (international ? raw.replace(/\(\s*0\s*\)/, '') : raw).replace(/\D/g, '');
  if (!raw.startsWith('+') && raw.startsWith('00')) digits = digits.slice(2);
  if (!digits) return '';

  // No country code starts with 0, so "+09876543210" is really a local number.
  if (international && !digits.startsWith('0')) return '+' + digits;

  if (digits.length === 10) return '+91' + digits;
  if (digits.length === 11 && digits.startsWith('0')) return '+91' + digits.substring(1);
  return '+' + digits;
}
