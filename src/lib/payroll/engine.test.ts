import { describe, expect, it } from 'vitest';

import { calculatePayslip, employmentInMonth, maxMinutesForGross, type EmployeeMaster } from './engine';
import { PayrollYearUnsupportedError } from './params';
import { bundledPap } from './pap/programs';
import { isValidIban, isValidSteuerId, isValidSvNr, normalizeIban } from './validate';

const base: EmployeeMaster = {
  id: 'e1', name: 'Max Muster', contractType: 'VOLLZEIT', payType: 'MONTHLY',
  hourlyRate: 0, monthlySalary: 3000, taxClass: 1, kinderfreibetraege: 0, konfession: null,
  bundesland: 'ST', steuerId: '86095742719', svNr: '65180539W001', krankenkasse: 'AOK Sachsen-Anhalt',
  kvArt: 'GKV', kvZusatzRate: 2.9, pvKinder: 0, pvElternschaft: false, minijobRvBefreit: false,
  paymentMethod: 'UEBERWEISUNG', iban: 'DE89370400440532013000', birthDate: '1990-05-01',
  contractStart: '2020-01-01', street: 'Weg 1', postalCode: '39104', city: 'Magdeburg',
};
const company = { u1Rate: 1.6, u2Rate: 0.44, overtimeSurchargePct: 25 };
const calc = (e: Partial<EmployeeMaster>, opts: { worked?: number; konto?: number; month?: number; year?: number } = {}) =>
  calculatePayslip({
    year: opts.year ?? 2026, month: opts.month ?? 11, employee: { ...base, ...e }, company,
    workedMinutes: opts.worked ?? 0, zeitkontoBefore: opts.konto ?? 0,
  })!;

describe('Sozialversicherung 2026', () => {
  it('regulär: hälftige Beiträge inkl. Kinderlosenzuschlag', () => {
    const r = calc({});
    expect(r.category).toBe('REGULAR');
    expect(r.abzuege).toMatchObject({ kv: 262.5, rv: 279, av: 39, pv: 72 }); // 8,75 / 9,3 / 1,3 / 2,4 %
    expect(r.arbeitgeber).toMatchObject({ kv: 262.5, rv: 279, av: 39, pv: 54, insolvenzgeld: 4.5, u1: 48, u2: 13.2 });
    expect(r.beitragsgruppe).toBe('1111');
    expect(r.personengruppe).toBe('101');
  });

  it('PV: Abschläge ab dem 2. Kind, kein Zuschlag für Eltern', () => {
    expect(calc({ pvKinder: 1 }).abzuege.pv).toBe(54);          // 1,8 %
    expect(calc({ pvKinder: 3 }).abzuege.pv).toBe(39);          // 1,8 − 0,5 = 1,3 %
    expect(calc({ pvKinder: 0, pvElternschaft: true }).abzuege.pv).toBe(54);
    expect(calc({ birthDate: '2005-01-01' }).abzuege.pv).toBe(54); // unter 23
  });

  it('PV Sachsen: Arbeitnehmer 2,3 %, Arbeitgeber 1,3 %', () => {
    const r = calc({ bundesland: 'SN', pvKinder: 1 });
    expect(r.abzuege.pv).toBe(69);
    expect(r.arbeitgeber.pv).toBe(39);
  });

  it('Beitragsbemessungsgrenzen KV/PV und RV/AV', () => {
    const r = calc({ monthlySalary: 10000 });
    expect(r.svBrutto).toEqual({ kvPv: 5812.5, rvAv: 8450 });
    expect(r.abzuege.kv).toBe(508.59);
    expect(r.abzuege.rv).toBe(785.85);
  });

  it('Übergangsbereich nach § 20 Abs. 2a SGB IV (Faktor F 0,6619)', () => {
    const r = calc({ contractType: 'TEILZEIT', monthlySalary: 1000 });
    expect(r.category).toBe('UEBERGANG');
    // amtliche vereinfachte Formel 2026: 1,145937223 × AE − 291,8744452
    expect(r.uebergang!.beGesamt).toBeCloseTo(1.145937223 * 1000 - 291.8744452, 1);
    expect(r.uebergang!.beArbeitnehmer).toBeCloseTo((2000 / 1397) * 397, 1);
    expect(r.abzuege).toMatchObject({ kv: 49.73, rv: 52.86, av: 7.39, pv: 13.64 });
    expect(r.arbeitgeber.kv).toBe(99.73);
  });

  it('Minijob: Pauschalabgaben und 3,6 % RV-Eigenanteil', () => {
    const r = calc({ contractType: 'MINIJOB', payType: 'HOURLY', hourlyRate: 15 }, { worked: 40 * 60 });
    expect(r.gesamtbrutto).toBe(600);
    expect(r.abzuege).toMatchObject({ lohnsteuer: 0, kv: 0, rv: 21.6, pv: 0 });
    expect(r.arbeitgeber).toMatchObject({ kv: 78, rv: 90, pauschsteuer: 12, u1: 4.8, u2: 1.32, insolvenzgeld: 0.9 });
    expect(r.beitragsgruppe).toBe('6100');
    expect(r.personengruppe).toBe('109');
    expect(r.einzugsstelle).toMatch(/Minijob-Zentrale/);
  });

  it('Minijob mit RV-Befreiung: kein Eigenanteil', () => {
    const r = calc({ contractType: 'MINIJOB', payType: 'HOURLY', hourlyRate: 15, minijobRvBefreit: true }, { worked: 600 });
    expect(r.abzuege.rv).toBe(0);
    expect(r.beitragsgruppe).toBe('6500');
  });

  it('Minijob unter 175 €: Mindestbeitragsbemessungsgrundlage', () => {
    const r = calc({ contractType: 'MINIJOB', payType: 'HOURLY', hourlyRate: 15 }, { worked: 400 }); // 100 €
    expect(r.abzuege.rv).toBe(17.55); // 18,6 % × 175 − 15 % × 100
  });
});

describe('Arbeitszeitkonto (Minijob)', () => {
  const mj = { contractType: 'MINIJOB' as const, payType: 'HOURLY' as const, hourlyRate: 15 };

  it('Mehrstunden über der Grenze gehen ins Zeitkonto, nicht in bar', () => {
    const r = calc(mj, { worked: 45 * 60, konto: 60 });
    expect(r.gesamtbrutto).toBe(603);
    expect(r.hours.paid).toBe(2412);
    expect(r.hours.zeitkontoAfter).toBe(45 * 60 + 60 - 2412);
    expect(r.warnings.some(w => w.code === 'zeitkonto_info')).toBe(true);
  });

  it('schwacher Monat baut Guthaben ab', () => {
    const r = calc(mj, { worked: 30 * 60, konto: 8 * 60 });
    expect(r.hours.paid).toBe(38 * 60);
    expect(r.hours.zeitkontoAfter).toBe(0);
  });

  it('Austritt: Guthaben wird vollständig ausgezahlt und gewarnt', () => {
    const r = calc({ ...mj, contractEnd: '2026-11-30' }, { worked: 40 * 60, konto: 10 * 60 });
    expect(r.hours.paid).toBe(50 * 60);
    expect(r.hours.zeitkontoAfter).toBe(0);
    expect(r.warnings.some(w => w.code === 'exit_payout_over_limit')).toBe(true);
  });

  it('Warnung bei Guthaben über 50 % der Sollzeit (MiLoG)', () => {
    const r = calc({ ...mj, monthlyTargetHours: 40 }, { worked: 70 * 60 });
    expect(r.warnings.some(w => w.code === 'zeitkonto_high')).toBe(true);
  });
});

describe('Lohnsteuer & Bezüge', () => {
  it('Steuer nach amtlichem PAP, Kirchensteuer 9 % / 8 % in Bayern', () => {
    const r = calc({ konfession: 'rk' });
    expect(r.abzuege.lohnsteuer).toBeGreaterThan(250);
    expect(r.abzuege.lohnsteuer).toBeLessThan(350);
    expect(r.abzuege.kirchensteuer).toBeCloseTo(r.abzuege.lohnsteuer * 0.09, 0);
    const by = calc({ konfession: 'rk', bundesland: 'BY' });
    expect(by.steuer.kirchensteuerSatz).toBe(8);
  });

  it('ohne Steuer-ID: Steuerklasse VI', () => {
    const r = calc({ steuerId: null });
    expect(r.steuer.klasse).toBe(6);
    expect(r.abzuege.lohnsteuer).toBeGreaterThan(calc({}).abzuege.lohnsteuer);
    expect(r.warnings.find(w => w.code === 'steuerid_missing')?.level).toBe('error');
  });

  it('Netto = Brutto − Steuern − SV', () => {
    const r = calc({ konfession: 'ev', pvKinder: 2, kinderfreibetraege: 2 });
    const sum = Object.values(r.abzuege).reduce((s, v) => s + v, 0);
    expect(r.netto).toBeCloseTo(r.gesamtbrutto - sum, 2);
    expect(r.auszahlung).toBe(r.netto);
  });

  it('Stundenlohn mit Überstundenzuschlag ab Sollzeit', () => {
    const r = calc({ payType: 'HOURLY', hourlyRate: 16, monthlyTargetHours: 160 }, { worked: 170 * 60 });
    expect(r.lines.map(l => l.code)).toEqual(['STUNDENLOHN', 'UEBERSTD_ZUSCHLAG']);
    expect(r.gesamtbrutto).toBe(170 * 16 + 10 * 16 * 0.25);
  });

  it('Teilmonat: Gehalt anteilig, SV-Tage und Tagestabelle', () => {
    const r = calc({ contractStart: '2026-11-16' });
    expect(r.employed).toMatchObject({ steuerTage: 15, svTage: 15, fullMonth: false });
    expect(r.gesamtbrutto).toBe(1500);
    expect(r.abzuege.lohnsteuer).toBeGreaterThan(0);
  });

  it('Mindestlohn-Warnung', () => {
    const r = calc({ payType: 'HOURLY', hourlyRate: 12 }, { worked: 600 });
    expect(r.warnings.some(w => w.code === 'below_min_wage')).toBe(true);
  });

  it('PKV: kein KV/PV-Abzug, Zuschuss erhöht die Auszahlung', () => {
    const r = calc({ kvArt: 'PKV', pkvBeitrag: 600 });
    expect(r.abzuege.kv).toBe(0);
    expect(r.abzuege.pv).toBe(0);
    expect(r.pkvZuschuss).toBe(300);
    expect(r.auszahlung).toBe(Math.round((r.netto + 300) * 100) / 100);
    expect(r.beitragsgruppe).toBe('0110');
  });

  it('nicht beschäftigt → null; Jahr ohne amtliche Werte → Fehler', () => {
    expect(calc({ contractStart: '2026-12-01' })).toBeNull();
    expect(() => calc({}, { year: 2031 })).toThrow(PayrollYearUnsupportedError);
  });

  it('employmentInMonth zählt Kalendertage', () => {
    expect(employmentInMonth(2026, 2, null, null)).toMatchObject({ steuerTage: 28, svTage: 30, fullMonth: true });
    expect(employmentInMonth(2026, 2, null, '2026-02-10')).toMatchObject({ steuerTage: 10, svTage: 10 });
  });
});

describe('2027 (vorläufige Werte, PAP noch nicht veröffentlicht)', () => {
  // Bis der PAP 2027 vorliegt, prüft die SV-Seite mit dem PAP 2026 als Platzhalter.
  const pap2026AsStandIn = bundledPap(2026)!;
  const calc27 = (e: Partial<EmployeeMaster>, opts: { worked?: number; confirmed?: boolean } = {}) =>
    calculatePayslip({
      year: 2027, month: 1, employee: { ...base, ...e }, company,
      workedMinutes: opts.worked ?? 0, zeitkontoBefore: 0,
    }, { pap: pap2026AsStandIn, provisionalConfirmed: opts.confirmed })!;

  it('ohne PAP 2027 keine Berechnung – mit verständlicher Meldung', () => {
    expect(() => calculatePayslip({
      year: 2027, month: 1, employee: base, company, workedMinutes: 0, zeitkontoBefore: 0,
    })).toThrow(/Programmablaufplan/);
  });

  it('markiert vorläufige Werte, bis sie bestätigt sind', () => {
    expect(calc27({}).warnings.map(w => w.code)).toContain('provisional_values');
    expect(calc27({}, { confirmed: true }).warnings.map(w => w.code)).not.toContain('provisional_values');
  });

  it('Kinderlosenzuschlag 0,9 %, BBG KV 6.375 €', () => {
    expect(calc27({}).abzuege.pv).toBe(81);                          // 3000 × (1,8 + 0,9) %
    const hoch = calc27({ monthlySalary: 7000 });
    expect(hoch.svBrutto.kvPv).toBe(6375);
    expect(hoch.abzuege.kv).toBe(557.81);                            // 6375 × 8,75 %
  });

  it('Minijob: KV-Pauschale 17,5 %, Pauschsteuer 5 %, Grenze 633 €', () => {
    const r = calc27({ contractType: 'MINIJOB', payType: 'HOURLY', hourlyRate: 15 }, { worked: 40 * 60 });
    expect(r.category).toBe('MINIJOB');
    expect(r.gesamtbrutto).toBe(600);
    expect(r.arbeitgeber).toMatchObject({ kv: 105, rv: 90, pauschsteuer: 30 });
    expect(r.abzuege.rv).toBe(21.6);                                  // 3,6 %
  });

  it('Mindestlohn 14,60 €', () => {
    expect(calc27({ contractType: 'MINIJOB', payType: 'HOURLY', hourlyRate: 14 }, { worked: 600 }).warnings.map(w => w.code))
      .toContain('below_min_wage');
  });

  it('Übergangsbereich mit Faktor F 0,7683', () => {
    const r = calc27({ contractType: 'MIDIJOB', monthlySalary: 1000 });
    expect(r.category).toBe('UEBERGANG');
    // F × 633 + (2000/1367 − 633/1367 × F) × (1000 − 633)
    expect(r.uebergang!.beGesamt).toBeCloseTo(892.71, 1);
    expect(r.uebergang!.beArbeitnehmer).toBeCloseTo(536.94, 1);
  });

  it('PAP-Nachweis im Ergebnis', () => {
    expect(calc({}).pap).toMatchObject({ name: 'Lohnsteuer2026', source: 'bundled' });
  });
});

describe('Validierung', () => {
  it('IBAN (Prüfziffer mod 97)', () => {
    expect(isValidIban('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(isValidIban('DE89370400440532013001')).toBe(false);
    expect(normalizeIban(' de89 3704 0044 0532 0130 00 ')).toBe('DE89370400440532013000');
  });
  it('Steuer-ID (ISO 7064 MOD 11,10)', () => {
    expect(isValidSteuerId('86095742719')).toBe(true);   // Beispiel BZSt
    expect(isValidSteuerId('86095742710')).toBe(false);
    expect(isValidSteuerId('06095742719')).toBe(false);
  });
  it('SV-Nummer (Format + Prüfziffer)', () => {
    expect(isValidSvNr('65180539W001')).toBe(true);
    expect(isValidSvNr('65 180539 W 00 1')).toBe(true);
    expect(isValidSvNr('65180539W002')).toBe(false);
    expect(isValidSvNr('6518053W001')).toBe(false);
  });
});

describe('Arbeitszeitkonto (Midijob)', () => {
  const midi = { contractType: 'MIDIJOB' as const, payType: 'HOURLY' as const, hourlyRate: 20, zeitkontoEnabled: true, krankenkasse: 'AOK' };

  it('automatisch höchstens bis 2.000 €, Rest aufs Konto', () => {
    const r = calc({ ...midi, monthlyTargetHours: 120 }, { worked: 110 * 60, konto: 10 * 60 });
    expect(r.hours.limit).toBe(100 * 60);            // 2.000 € / 20 €
    expect(r.hours.paid).toBe(110 * 60);             // vereinbarte (gearbeitete) Stunden gehen vor
    // ohne Sollzeit: alles bis zur Grenze, Rest aufs Konto
    const s = calc({ ...midi, monthlyTargetHours: 0 }, { worked: 110 * 60 });
    expect(s.hours.paid).toBe(100 * 60);
    expect(s.gesamtbrutto).toBe(2000);
    expect(s.hours.zeitkontoAfter).toBe(10 * 60);
    expect(s.category).toBe('UEBERGANG');
    // mit Sollzeit: Sollstunden, Mehrstunden aufs Konto
    const t = calc({ ...midi, monthlyTargetHours: 80 }, { worked: 110 * 60 });
    expect(t.hours.paid).toBe(80 * 60);
    expect(t.hours.zeitkontoAfter).toBe(30 * 60);
  });

  it('Grenze berücksichtigt den Überstundenzuschlag', () => {
    // 80 Std. Soll × 20 € = 1.600 €, danach 25 €/Std. → 16 Std. = 400 €
    expect(maxMinutesForGross(2000, 20, 80 * 60, 25)).toBe(96 * 60);
    expect(maxMinutesForGross(2000, 20, 0, 25)).toBe(100 * 60);
  });

  it('ohne Schalter kein Konto', () => {
    const r = calc({ ...midi, zeitkontoEnabled: false, monthlyTargetHours: 80 }, { worked: 110 * 60 });
    expect(r.hours.usesZeitkonto).toBe(false);
    expect(r.hours.paid).toBe(110 * 60);
  });
});
