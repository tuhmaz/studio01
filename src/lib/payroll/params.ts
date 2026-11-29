/**
 * Amtliche Rechengrößen je Kalenderjahr.
 *
 * Nur Jahre mit veröffentlichten, endgültigen Werten stehen hier. Für ein
 * fehlendes Jahr verweigert die Abrechnung die Berechnung, statt mit alten
 * Werten falsch zu rechnen.
 *
 * Quellen 2026:
 *  - SV-Rechengrößenverordnung 2026 (BGBl. 26.11.2025): BBG KV/PV 5.812,50 €,
 *    BBG RV/AV 8.450 €.
 *  - Durchschnittlicher Zusatzbeitrag 2026: 2,9 % (BMG).
 *  - Faktor F 2026: 0,6619 (Gesamtsozialversicherungsbeitragssatz 42,3 %);
 *    vereinfachte Formel 1,145937223 × AE − 291,8744452 €.
 *  - Minijob-Grenze 603 €, Übergangsbereich bis 2.000 €, Mindestlohn 13,90 €.
 *  - Minijob gewerblich: KV 13 %, RV 15 % (AN-Eigenanteil 3,6 %),
 *    Pauschsteuer 2 %, U1 0,8 %, U2 0,22 %, Insolvenzgeldumlage 0,15 %.
 *  - PKV-Zuschuss max.: KV 508,59 €, PV 104,63 €.
 */

export interface PayrollYearParams {
  year: number;
  mindestlohn: number;
  /** Geringfügigkeitsgrenze (Minijob), Monat */
  minijobGrenze: number;
  /** Obergrenze Übergangsbereich (Midijob), Monat */
  uebergangsbereichBis: number;
  faktorF: number;
  bbgKvPv: number;   // Monat
  bbgRvAv: number;   // Monat
  kvAllgemein: number;
  kvZusatzDurchschnitt: number;
  rv: number;
  av: number;
  pv: number;
  /** Kinderlosenzuschlag (nur Arbeitnehmer, ab 23 Jahren) */
  pvKinderlosZuschlag: number;
  /** Abschlag je Kind ab dem 2. bis zum 5. Kind unter 25 (nur Arbeitnehmer) */
  pvKindAbschlag: number;
  /** Arbeitgeberanteil PV in Sachsen (Buß- und Bettag) */
  pvArbeitgeberSachsen: number;
  minijob: {
    kvPauschal: number;
    rvPauschal: number;
    rvEigenanteil: number;
    /** Mindestbeitragsbemessungsgrundlage RV */
    rvMindestBemessung: number;
    pauschsteuer: number;
    u1: number;
    u2: number;
  };
  insolvenzgeldumlage: number;
  pkvZuschussMaxKv: number;
  pkvZuschussMaxPv: number;
}

const PARAMS: Record<number, PayrollYearParams> = {
  2026: {
    year: 2026,
    mindestlohn: 13.9,
    minijobGrenze: 603,
    uebergangsbereichBis: 2000,
    faktorF: 0.6619,
    bbgKvPv: 5812.5,
    bbgRvAv: 8450,
    kvAllgemein: 14.6,
    kvZusatzDurchschnitt: 2.9,
    rv: 18.6,
    av: 2.6,
    pv: 3.6,
    pvKinderlosZuschlag: 0.6,
    pvKindAbschlag: 0.25,
    pvArbeitgeberSachsen: 1.3,
    minijob: {
      kvPauschal: 13,
      rvPauschal: 15,
      rvEigenanteil: 3.6,
      rvMindestBemessung: 175,
      pauschsteuer: 2,
      u1: 0.8,
      u2: 0.22,
    },
    insolvenzgeldumlage: 0.15,
    pkvZuschussMaxKv: 508.59,
    pkvZuschussMaxPv: 104.63,
  },
};

/** Jahre, für die der amtliche Lohnsteuer-PAP in `lohnsteuerrechner` vorliegt. */
export const PAP_YEARS = new Set([2025, 2026]);

export class PayrollYearUnsupportedError extends Error {
  constructor(public readonly year: number) {
    super(
      `Für ${year} sind die amtlichen Rechenwerte (Lohnsteuer-Programmablaufplan bzw. SV-Rechengrößen) ` +
      'noch nicht in Hausmeister Pro hinterlegt. Bitte nach Veröffentlichung aktualisieren.',
    );
    this.name = 'PayrollYearUnsupportedError';
  }
}

export function payrollParams(year: number): PayrollYearParams {
  const p = PARAMS[year];
  if (!p || !PAP_YEARS.has(year)) throw new PayrollYearUnsupportedError(year);
  return p;
}

export function supportedPayrollYears(): number[] {
  return Object.keys(PARAMS).map(Number).filter(y => PAP_YEARS.has(y)).sort();
}

export const KIRCHENSTEUER_SATZ: Record<string, number> = { BW: 8, BY: 8 };
export const KIRCHENSTEUER_SATZ_STANDARD = 9;

export const KONFESSIONEN: { code: string; label: string }[] = [
  { code: 'ev', label: 'evangelisch' },
  { code: 'rk', label: 'römisch-katholisch' },
  { code: 'ak', label: 'altkatholisch' },
  { code: 'lt', label: 'evangelisch-lutherisch' },
  { code: 'rf', label: 'evangelisch-reformiert' },
  { code: 'fr', label: 'französisch-reformiert' },
  { code: 'jd', label: 'jüdisch (Kultussteuer)' },
];
