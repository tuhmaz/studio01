/**
 * Beispieldaten für eine Firma – für die Live-Demo und optional für neue
 * Testkonten („Mit Beispieldaten starten“).
 *
 * Erkennungszeichen (zum späteren Löschen):
 *   - IDs von Objekten, Hausverwaltungen, Einsätzen, Zeiten beginnen mit "sample-"
 *   - Beispiel-Mitarbeiter haben E-Mails auf "@beispiel.invalid" (nicht zustellbar)
 * Streuprotokolle gibt es nur in der Demo: sie bilden eine Hash-Kette, aus der
 * sich später nichts herauslöschen lässt, ohne echte Einträge zu entwerten.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { Db } from '@/lib/db';
import { GERMAN_MONTHS } from '@/ai/flows/parse-excel-plan-shared';
import { appendWinterLog } from '@/lib/winter';
import { serviceLabel } from '@/lib/services';

export const SAMPLE_PREFIX = 'sample-';
export const SAMPLE_EMAIL_DOMAIN = 'beispiel.invalid';

const ALL_MONTHS = [...GERMAN_MONTHS];
const SEASON = GERMAN_MONTHS.slice(3, 10); // Apr–Okt
const AUTUMN = [GERMAN_MONTHS[9], GERMAN_MONTHS[10]]; // Okt, Nov

type ServiceSpec = Record<string, string[]>;

const CLIENTS = [
  { key: 'hv1', name: 'Musterhaus Verwaltung GmbH', contact: 'Frau Schneider', phone: '0391 123456' },
  { key: 'hv2', name: 'WBG Elbblick eG', contact: 'Herr Wagner', phone: '0391 654321' },
];

const SITES: Array<{ name: string; address: string; postal: string; city: string; lat: number; lng: number; client: string | null; winter: boolean; services: ServiceSpec; tour: string }> = [
  { name: 'Wohnanlage Lindenhof', address: 'Lindenstraße 12', postal: '39104', city: 'Magdeburg', lat: 52.1205, lng: 11.6276, client: 'hv1', winter: true, tour: 'Tour 1',
    services: { AR_Hof: ALL_MONTHS, AR_Oeffen: ALL_MONTHS, Rasen_Fl1: SEASON, Gartenpflege: SEASON } },
  { name: 'Haus am Park', address: 'Parkstraße 3', postal: '39108', city: 'Magdeburg', lat: 52.1312, lng: 11.6123, client: 'hv1', winter: true, tour: 'Tour 1',
    services: { AR_Hof: ALL_MONTHS, Gullis: ALL_MONTHS, AR_Laub: AUTUMN } },
  { name: 'Elbblick Carré', address: 'Am Elbufer 8', postal: '39104', city: 'Magdeburg', lat: 52.1288, lng: 11.6431, client: 'hv2', winter: true, tour: 'Tour 2',
    services: { AR_Oeffen: ALL_MONTHS, Ablaufrinnen: ALL_MONTHS, Baeume_Pruefen: [GERMAN_MONTHS[3], GERMAN_MONTHS[9]] } },
  { name: 'Seniorenresidenz Sonnenhang', address: 'Sonnenweg 21', postal: '39114', city: 'Magdeburg', lat: 52.1395, lng: 11.6702, client: 'hv2', winter: false, tour: 'Tour 2',
    services: { Gartenpflege: SEASON, Rasen_Fl1: SEASON, Rasen_Fl2: SEASON, VEG_Laub: AUTUMN } },
  { name: 'Gewerbehof Nord', address: 'Industriestraße 40', postal: '39126', city: 'Magdeburg', lat: 52.1741, lng: 11.6489, client: null, winter: true, tour: 'Tour 3',
    services: { AR_Hof: ALL_MONTHS, Gittersteine: SEASON, Gullis: ALL_MONTHS } },
  { name: 'Reihenhäuser Birkenweg', address: 'Birkenweg 2–14', postal: '39179', city: 'Barleben', lat: 52.2004, lng: 11.6311, client: 'hv1', winter: false, tour: 'Tour 3',
    services: { AR_Oeffen: ALL_MONTHS, Rasen_Fl1: SEASON } },
];

interface SampleWorker {
  name: string; role: 'LEADER' | 'WORKER'; contract: string; rate: number;
  salary?: number; weekly: number; kk: string; zusatz: number; taxClass: number; kids: number;
  konfession?: string; street: string; birth: string; rvBefreit?: boolean;
}
// Lohnstammdaten sind Beispiele (Steuer-ID/SV-Nr. sind öffentliche Musternummern).
const WORKERS: SampleWorker[] = [
  { name: 'Ayşe Demir', role: 'LEADER', contract: 'VOLLZEIT', rate: 17.5, salary: 3050, weekly: 40, kk: 'AOK Sachsen-Anhalt', zusatz: 2.9, taxClass: 3, kids: 2, street: 'Hasselbachplatz 4', birth: '1986-03-14' },
  { name: 'Piotr Nowak', role: 'WORKER', contract: 'VOLLZEIT', rate: 15.5, salary: 2650, weekly: 40, kk: 'Techniker Krankenkasse', zusatz: 2.69, taxClass: 1, kids: 0, konfession: 'rk', street: 'Leiterstraße 9', birth: '1991-07-02' },
  { name: 'Olena Kovalenko', role: 'WORKER', contract: 'TEILZEIT', rate: 16.0, salary: 1450, weekly: 20, kk: 'BARMER', zusatz: 3.29, taxClass: 2, kids: 1, street: 'Halberstädter Straße 21', birth: '1988-11-25' },
  { name: 'Mehmet Yılmaz', role: 'LEADER', contract: 'VOLLZEIT', rate: 17.0, salary: 2950, weekly: 40, kk: 'DAK-Gesundheit', zusatz: 2.8, taxClass: 4, kids: 1, street: 'Olvenstedter Straße 12', birth: '1983-05-30' },
  { name: 'Ionuț Popescu', role: 'WORKER', contract: 'MINIJOB', rate: 14.5, weekly: 9, kk: 'AOK Sachsen-Anhalt', zusatz: 2.9, taxClass: 1, kids: 0, street: 'Große Diesdorfer Straße 5', birth: '1997-01-18' },
  { name: 'Jonas Becker', role: 'WORKER', contract: 'MINIJOB', rate: 14.5, weekly: 9, kk: 'IKK gesund plus', zusatz: 3.0, taxClass: 1, kids: 0, street: 'Liebknechtstraße 33', birth: '2001-09-09', rvBefreit: true },
];

const ascii = (s: string) => s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/ı/g, 'i').replace(/ș|ş/g, 's').replace(/ț/g, 't');
const slug = (s: string) => ascii(s).toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '');
const dayString = (base: Date, offset: number) => new Date(base.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
/** Uhrzeit in Berlin (MEZ/MESZ grob über den Monat; für Beispieldaten genau genug). */
function berlinTime(date: string, hour: number, minute: number): Date {
  const month = Number(date.slice(5, 7));
  const offset = month >= 4 && month <= 10 ? 2 : 1;
  return new Date(`${date}T${String(hour - offset).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00Z`);
}

/** Pseudozufall mit festem Startwert – gleiche Firma, gleiche Daten. */
function rng(seed: string) {
  let h = 2166136261;
  for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return () => {
    h ^= h << 13; h ^= h >>> 17; h ^= h << 5;
    return ((h >>> 0) % 10_000) / 10_000;
  };
}

export interface SampleResult { sites: number; workers: number; assignments: number; timeEntries: number }

export async function seedSampleData(
  db: Db,
  { companyId, actorId, includeWinterLogs = false, now = new Date() }:
  { companyId: string; actorId: string; includeWinterLogs?: boolean; now?: Date },
): Promise<SampleResult> {
  const rand = rng(companyId);
  const short = companyId.replace(/[^a-z0-9]/gi, '').slice(-10).toLowerCase() || randomBytes(4).toString('hex');
  const id = (kind: string, n: string | number) => `${SAMPLE_PREFIX}${companyId}-${kind}-${n}`;
  const month = GERMAN_MONTHS[Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', month: '2-digit' }).format(now)) - 1];

  // Hausverwaltungen
  for (const c of CLIENTS) {
    await db`
      INSERT INTO clients (id, company_id, name, contact_name, phone, email)
      VALUES (${id('client', c.key)}, ${companyId}, ${c.name}, ${c.contact}, ${c.phone}, ${`${c.key}.${short}@${SAMPLE_EMAIL_DOMAIN}`})
    `;
  }

  // Objekte
  const siteIds: string[] = [];
  for (const [i, s] of SITES.entries()) {
    const siteId = id('site', i + 1);
    siteIds.push(siteId);
    const services = Object.fromEntries(Object.entries(s.services).map(([code, months]) => [code, { isActive: true, frequency: 'wöchentlich', months }]));
    await db`
      INSERT INTO job_sites (id, company_id, name, address, city, postal_code, region, route_code, lat, lng,
                             services, winter_service_enabled, winter_areas, client_id,
                             distance_from_hq, travel_time_from_hq)
      VALUES (${siteId}, ${companyId}, ${s.name}, ${s.address}, ${s.city}, ${s.postal}, ${s.tour}, ${s.tour}, ${s.lat}, ${s.lng},
              ${db.json(services as never)}, ${s.winter},
              ${db.array(s.winter ? ['Gehweg', 'Hauseingang', 'Parkplatz'] : [])},
              ${s.client ? id('client', s.client) : null}, ${Math.round(3 + rand() * 12)}, ${Math.round(8 + rand() * 20)})
    `;
  }

  // Mitarbeiter (keine Anmeldung möglich: zufälliges Passwort, Adresse nicht zustellbar)
  const unusable = await bcrypt.hash(randomBytes(24).toString('hex'), 4);
  const workers: Array<{ id: string; name: string; role: string }> = [];
  for (const w of WORKERS) {
    const [row] = await db`
      INSERT INTO users (company_id, name, email, password_hash, role, contract_type, hourly_rate,
                         monthly_target_hours, can_login_with_password, email_verified_at, contract_start,
                         pay_type, monthly_salary, weekly_hours, krankenkasse, kv_zusatz_rate, tax_class,
                         kinderfreibetraege, kinder, pv_kinder, pv_elternschaft, konfession, has_church_tax,
                         steuer_id, sv_nr, iban, street, postal_code, city, birth_date, minijob_rv_befreit,
                         personal_nr, status_taetigkeit)
      VALUES (${companyId}, ${w.name}, ${`${slug(w.name)}.${short}@${SAMPLE_EMAIL_DOMAIN}`}, ${unusable}, ${w.role},
              ${w.contract}, ${w.rate}, ${w.contract === 'MINIJOB' ? 40 : w.contract === 'TEILZEIT' ? 87 : 173}, FALSE, NOW(),
              ${dayString(now, -400)},
              ${w.salary ? 'MONTHLY' : 'HOURLY'}, ${w.salary ?? null}, ${w.weekly}, ${w.kk}, ${w.zusatz}, ${w.taxClass},
              ${w.kids}, ${w.kids}, ${w.kids}, ${w.kids > 0}, ${w.konfession ?? null}, ${!!w.konfession},
              '86095742719', '65180539W001', 'DE89370400440532013000', ${w.street}, '39104', 'Magdeburg', ${w.birth},
              ${!!w.rvBefreit}, ${String(1001 + workers.length)}, ${w.role === 'LEADER' ? 'Objektbetreuung (Teamleitung)' : 'Hausmeister/in'})
      RETURNING id::text AS id
    `;
    workers.push({ id: row.id, name: w.name, role: w.role });
  }
  const teams = [[workers[0], workers[1], workers[2]], [workers[3], workers[4], workers[5]]];

  // Einsätze: 3 Wochen zurück bis 2 Wochen voraus, montags bis freitags,
  // jedes Objekt einmal pro Woche an seinem festen Wochentag.
  let assignments = 0;
  let timeEntries = 0;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(now);
  const base = new Date(`${today}T12:00:00Z`);
  for (let offset = -21; offset <= 14; offset++) {
    const date = dayString(base, offset);
    const realWeekday = new Date(`${date}T12:00:00Z`).getUTCDay(); // 0 = So
    const weekend = realWeekday === 0 || realWeekday === 6;
    // Am Wochenende nur „heute“ befüllen, damit eine Demo nie mit leerem Tag startet.
    if (weekend && offset !== 0) continue;
    const weekday = weekend ? (realWeekday === 6 ? 1 : 2) : realWeekday;
    for (const [i, s] of SITES.entries()) {
      if (i % 5 !== (weekday - 1) % 5 && (i + 1) % 5 !== (weekday - 1) % 5) continue;
      const monthOfDate = GERMAN_MONTHS[Number(date.slice(5, 7)) - 1];
      const codes = Object.entries(s.services).filter(([, months]) => months.includes(monthOfDate)).map(([code]) => code);
      if (!codes.length) continue;
      const team = teams[i % 2];
      const past = date < today;
      const isToday = date === today;
      const assignmentId = id('job', `${date}-${i + 1}`);
      await db`
        INSERT INTO job_assignments (id, company_id, job_site_id, title, scheduled_date, status, assigned_worker_ids,
                                     categories, is_plan_published, created_by)
        VALUES (${assignmentId}, ${companyId}, ${siteIds[i]}, ${s.name}, ${date},
                ${past ? 'COMPLETED' : isToday && i % 2 === 0 ? 'IN_PROGRESS' : 'PENDING'},
                ${db.array(team.map(t => t.id))}, ${db.array(codes)}, TRUE, ${actorId})
      `;
      assignments += 1;
      if (!past && !(isToday && i % 2 === 0)) continue;

      // Arbeitszeiten (Teamleiter stempelt das Team), heute: laufende Schicht
      const startMin = 7 * 60 + Math.round(rand() * 6) * 15 + (i % 2) * 60;
      const duration = 75 + Math.round(rand() * 6) * 15;
      const start = berlinTime(date, Math.floor(startMin / 60), startMin % 60);
      const end = new Date(start.getTime() + duration * 60_000);
      for (const member of team) {
        await db`
          INSERT INTO time_entries (id, company_id, employee_id, job_assignment_id, job_site_id, clock_in_datetime,
                                    clock_out_datetime, actual_work_minutes, status, gps_verified, lat, lng)
          VALUES (${id('te', `${date}-${i + 1}-${member.id.slice(0, 8)}`)}, ${companyId}, ${member.id}, ${assignmentId}, ${siteIds[i]},
                  ${start}, ${past ? end : null}, ${past ? duration : null}, ${past ? 'SUBMITTED' : 'OPEN'}, TRUE, ${s.lat}, ${s.lng})
        `;
        timeEntries += 1;
      }
      if (!past) continue;

      // Checkliste: meist erledigt, gelegentlich „nicht möglich“
      for (const code of codes) {
        const notPossible = rand() < 0.08;
        await db`
          INSERT INTO service_checks (company_id, job_assignment_id, job_site_id, service_code, service_label, status, reason,
                                      employee_id, employee_name, checked_at)
          VALUES (${companyId}, ${assignmentId}, ${siteIds[i]}, ${code}, ${serviceLabel(code, null)},
                  ${notPossible ? 'not_possible' : 'done'}, ${notPossible ? 'Zugeparkt' : null},
                  ${team[0].id}, ${team[0].name}, ${new Date(end.getTime() - 10 * 60_000)})
        `;
      }
    }
  }

  // Streuprotokoll (nur Demo, nur im Winterhalbjahr)
  if (includeWinterLogs && ['Nov.', 'Dez.', 'Jan.', 'Feb. ', 'Mär.'].includes(month)) {
    for (let offset = -3; offset <= -1; offset++) {
      const date = dayString(base, offset);
      for (const [i, s] of SITES.entries()) {
        if (!s.winter) continue;
        const worker = teams[i % 2][1];
        await appendWinterLog(db, {
          id: randomUUID(), company_id: companyId, job_site_id: siteIds[i], site_label: `${s.name}, ${s.address}`,
          employee_id: worker.id, employee_name: worker.name, entered_by: worker.id, entered_by_name: worker.name,
          performed_at: berlinTime(date, 5, 30 + i * 5), recorded_at: berlinTime(date, 5, 32 + i * 5),
          activity: offset === -2 ? 'clearing_gritting' : 'gritting', grit_material: 'grit', grit_amount_kg: 10 + i * 2,
          areas: ['Gehweg', 'Hauseingang'], notes: offset === -2 ? 'Schnee ca. 3 cm, Gehweg geräumt' : null,
          lat: s.lat, lng: s.lng, gps_accuracy_m: 8, photo_media_id: null, weather: { tempC: -2 }, corrects_log_id: null,
          correction_reason: null, voided: false, client_request_id: null,
        });
      }
    }
  }
  return { sites: SITES.length, workers: workers.length, assignments, timeEntries };
}

/** Beispieldaten einer Firma entfernen (eigene Daten bleiben unberührt). */
export async function deleteSampleData(db: Db, companyId: string): Promise<number> {
  const like = `${SAMPLE_PREFIX}${companyId}-%`;
  const sampleUsers = await db`
    SELECT id FROM users WHERE company_id = ${companyId} AND email LIKE ${`%@${SAMPLE_EMAIL_DOMAIN}`}
  `;
  const ids = sampleUsers.map(u => u.id as string);
  let removed = 0;
  removed += (await db`DELETE FROM service_checks WHERE company_id = ${companyId} AND job_assignment_id LIKE ${like} RETURNING 1`).length;
  removed += (await db`DELETE FROM work_log_entries WHERE company_id = ${companyId} AND job_assignment_id LIKE ${like} RETURNING 1`).length;
  removed += (await db`DELETE FROM time_entries WHERE company_id = ${companyId} AND (id LIKE ${like} OR job_assignment_id LIKE ${like}) RETURNING 1`).length;
  removed += (await db`DELETE FROM job_assignments WHERE company_id = ${companyId} AND id LIKE ${like} RETURNING 1`).length;
  // Beispiel-Mitarbeiter aus eigenen Einsätzen austragen
  for (const userId of ids) {
    await db`UPDATE job_assignments SET assigned_worker_ids = array_remove(assigned_worker_ids, ${userId}) WHERE company_id = ${companyId} AND ${userId} = ANY(assigned_worker_ids)`;
  }
  // Objekte nur, wenn keine eigenen Daten daran hängen
  removed += (await db`
    DELETE FROM job_sites s WHERE s.company_id = ${companyId} AND s.id LIKE ${like}
       AND NOT EXISTS (SELECT 1 FROM job_assignments a WHERE a.job_site_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM time_entries t WHERE t.job_site_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM winter_service_logs w WHERE w.job_site_id = s.id)
    RETURNING 1
  `).length;
  removed += (await db`
    DELETE FROM clients c WHERE c.company_id = ${companyId} AND c.id LIKE ${like}
       AND NOT EXISTS (SELECT 1 FROM job_sites s WHERE s.client_id = c.id)
       AND NOT EXISTS (SELECT 1 FROM users u WHERE u.client_id = c.id)
    RETURNING 1
  `).length;
  if (ids.length) {
    // Probeweise berechnete (nicht abgeschlossene) Lohnabrechnungen der Beispiel-Mitarbeiter
    await db`DELETE FROM payslips WHERE company_id = ${companyId} AND status = 'DRAFT'
               AND employee_id::text = ANY(${db.array(ids)}::text[])`;
    removed += (await db`
      DELETE FROM users u WHERE u.company_id = ${companyId} AND u.id::text = ANY(${db.array(ids)}::text[])
         AND NOT EXISTS (SELECT 1 FROM time_entries t WHERE t.employee_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM winter_service_logs w WHERE w.employee_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM payslips p WHERE p.employee_id = u.id)
         AND NOT EXISTS (SELECT 1 FROM payroll_settlements ps WHERE ps.employee_id = u.id)
      RETURNING 1
    `).length;
  }
  return removed;
}

export async function hasSampleData(db: Db, companyId: string): Promise<boolean> {
  const [row] = await db`
    SELECT EXISTS (SELECT 1 FROM job_sites WHERE company_id = ${companyId} AND id LIKE ${`${SAMPLE_PREFIX}${companyId}-%`})
        OR EXISTS (SELECT 1 FROM users WHERE company_id = ${companyId} AND email LIKE ${`%@${SAMPLE_EMAIL_DOMAIN}`}) AS has
  `;
  return !!row.has;
}
