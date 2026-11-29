/** Prüfungen für Lohnstammdaten (IBAN, Steuer-ID, Versicherungsnummer). */

export function normalizeIban(value: string | null | undefined): string {
  return String(value ?? '').replace(/\s+/g, '').toUpperCase();
}

export function formatIban(value: string | null | undefined): string {
  return normalizeIban(value).replace(/(.{4})/g, '$1 ').trim();
}

/** IBAN-Prüfsumme nach ISO 13616 (mod 97 = 1); DE-IBAN muss 22 Stellen haben. */
export function isValidIban(value: string | null | undefined): boolean {
  const iban = normalizeIban(value);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban)) return false;
  if (iban.startsWith('DE') && iban.length !== 22) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let rest = 0;
  for (const ch of rearranged) {
    const code = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const digit of code) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

export function isValidBic(value: string | null | undefined): boolean {
  const bic = String(value ?? '').replace(/\s+/g, '').toUpperCase();
  return /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic);
}

/** IBAN für Anzeige auf Dokumenten maskieren: DE89 **** **** **** **30 00 */
export function maskIban(value: string | null | undefined): string {
  const iban = normalizeIban(value);
  if (iban.length < 8) return iban;
  const masked = iban.slice(0, 4) + '*'.repeat(iban.length - 8) + iban.slice(-4);
  return masked.replace(/(.{4})/g, '$1 ').trim();
}

/** Steuerliche Identifikationsnummer: 11 Ziffern, erste ≠ 0, Prüfziffer ISO 7064 MOD 11,10. */
export function isValidSteuerId(value: string | null | undefined): boolean {
  const id = String(value ?? '').replace(/\s+/g, '');
  if (!/^[1-9]\d{10}$/.test(id)) return false;
  let product = 10;
  for (let i = 0; i < 10; i++) {
    let sum = (Number(id[i]) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  let check = 11 - product;
  if (check === 10) check = 0;
  return check === Number(id[10]);
}

/**
 * Versicherungsnummer (§ 2 VKVV): 2 Ziffern Bereich, 6 Ziffern Geburtsdatum,
 * Buchstabe, 2 Ziffern Serie, Prüfziffer. Buchstabe → zweistellige Position im
 * Alphabet; Gewichte 2,1,2,5,7,1,2,1,2,1,2,1; Quersummen addieren; Rest mod 10.
 */
export function isValidSvNr(value: string | null | undefined): boolean {
  const nr = String(value ?? '').replace(/\s+/g, '').toUpperCase();
  const m = /^(\d{8})([A-Z])(\d{2})(\d)$/.exec(nr);
  if (!m) return false;
  const letter = String(m[2].charCodeAt(0) - 64).padStart(2, '0');
  const digits = (m[1] + letter + m[3]).split('').map(Number);
  const weights = [2, 1, 2, 5, 7, 1, 2, 1, 2, 1, 2, 1];
  const sum = digits.reduce((s, d, i) => {
    const p = d * weights[i];
    return s + Math.floor(p / 10) + (p % 10);
  }, 0);
  return sum % 10 === Number(m[4]);
}

export function normalizeSvNr(value: string | null | undefined): string {
  return String(value ?? '').replace(/\s+/g, '').toUpperCase();
}
