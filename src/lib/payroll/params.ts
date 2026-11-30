/**
 * Amtliche Rechengrößen je Kalenderjahr (Sozialversicherung, Mindestlohn,
 * Minijob). Die Lohnsteuer selbst rechnet der amtliche PAP (./pap).
 *
 * Werte, die beim Eintragen noch nicht endgültig verkündet waren, stehen in
 * `provisional`. Mit ihnen lassen sich Entwürfe rechnen; abschließen lassen
 * sich Abrechnungen erst, wenn der Plattformbetreiber die Werte nach der
 * Verkündung bestätigt hat (Seite „Plattform“) – oder wenn ein Update die
 * Markierung entfernt.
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
 *
 * Quellen 2027 (Stand 30.11.2026):
 *  - Mindestlohn 14,60 € (Fünfte Mindestlohnanpassungsverordnung),
 *    Minijob-Grenze 633 € (§ 8 Abs. 1a SGB IV), Übergangsbereich bis 2.000 €.
 *  - SV-Rechengrößenverordnung 2027 (Bundesrat 20.11.2026): BBG KV/PV
 *    6.375 €, BBG RV/AV 8.850 €.
 *  - Durchschnittlicher Zusatzbeitrag 2027: 2,9 % (BAnz. 30.10.2026).
 *  - Minijob-KV-Pauschalbeitrag 17,5 % (GKV-Beitragssatzstabilisierungsgesetz,
 *    BGBl. 29.07.2026); dadurch Faktor F = 32,5 % / 42,3 % = 0,7683.
 *  - PKV-Zuschuss max.: KV 6.375 × 8,75 % = 557,81 €, PV 6.375 × 1,8 % = 114,75 €.
 *  - Vorläufig: RV 18,6 % (Beitragssatzverordnung), Kinderlosenzuschlag PV
 *    0,9 % (Pflegeneuordnungsgesetz), Minijob-Pauschsteuer 5 %
 *    (Einkommensteuerreformgesetz 2027), Faktor F (BMAS-Bekanntmachung bis
 *    31.12.), Minijob-Umlagen U1/U2 (Knappschaft).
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
  /** Noch nicht endgültig verkündete Werte: Feld → Rechtsgrundlage, auf die gewartet wird. */
  provisional?: Record<string, string>;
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
  2027: {
    year: 2027,
    mindestlohn: 14.6,
    minijobGrenze: 633,
    uebergangsbereichBis: 2000,
    faktorF: 0.7683,
    bbgKvPv: 6375,
    bbgRvAv: 8850,
    kvAllgemein: 14.6,
    kvZusatzDurchschnitt: 2.9,
    rv: 18.6,
    av: 2.6,
    pv: 3.6,
    pvKinderlosZuschlag: 0.9,
    pvKindAbschlag: 0.25,
    pvArbeitgeberSachsen: 1.3,
    minijob: {
      kvPauschal: 17.5,
      rvPauschal: 15,
      rvEigenanteil: 3.6,
      rvMindestBemessung: 175,
      pauschsteuer: 5,
      u1: 0.8,
      u2: 0.22,
    },
    insolvenzgeldumlage: 0.15,
    pkvZuschussMaxKv: 557.81,
    pkvZuschussMaxPv: 114.75,
    provisional: {
      rv: 'Beitragssatzverordnung 2027 (Rentenversicherung 18,6 %)',
      pvKinderlosZuschlag: 'Pflegeneuordnungsgesetz (Kinderlosenzuschlag 0,9 %)',
      'minijob.pauschsteuer': 'Einkommensteuerreformgesetz 2027 (Pauschsteuer Minijob 5 %)',
      faktorF: 'BMAS-Bekanntmachung des Faktors F für 2027 (0,7683)',
      'minijob.u1': 'Umlagesätze der Minijob-Zentrale 2027 (U1 0,8 %)',
      'minijob.u2': 'Umlagesätze der Minijob-Zentrale 2027 (U2 0,22 %)',
    },
  },
};

export class PayrollYearUnsupportedError extends Error {
  constructor(public readonly year: number, reason?: string) {
    super(
      reason ??
      `Für ${year} sind die amtlichen Rechenwerte (Sozialversicherung, Mindestlohn) noch nicht in Hausmeister Pro hinterlegt.`,
    );
    this.name = 'PayrollYearUnsupportedError';
  }
}

export function payrollParams(year: number): PayrollYearParams {
  const p = PARAMS[year];
  if (!p) throw new PayrollYearUnsupportedError(year);
  return p;
}

/** Jahre mit hinterlegten SV-Rechenwerten (ob der Lohnsteuer-PAP vorliegt, prüft ./pap/registry). */
export function paramYears(): number[] {
  return Object.keys(PARAMS).map(Number).sort();
}

/** Fingerabdruck der Werte eines Jahres – eine Freigabe gilt nur für genau diese Werte. */
export function paramsFingerprint(p: PayrollYearParams): string {
  const canonical = (v: unknown): unknown =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, canonical((v as Record<string, unknown>)[k])]))
      : v;
  return JSON.stringify(canonical(p));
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
