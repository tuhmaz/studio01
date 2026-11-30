/**
 * Erstes Admin-Konto auf dem Server anlegen (z. B. nach der Installation).
 *
 *   node scripts/create-admin.mjs
 *
 * Sicher gegenüber der früheren Version:
 *   - Legt die Firma an, falls sie fehlt (Name, „von Abrechnung befreit?“).
 *   - Überschreibt NIE ein Konto einer anderen Firma. Existiert die E-Mail
 *     schon, bricht das Skript ab – außer es ist dieselbe Firma und das
 *     Zurücksetzen des Passworts wird ausdrücklich bestätigt.
 *   - Optional Plattform-Betreiber (SUPER_ADMIN). Für die Seite „Plattform“
 *     muss die E-Mail zusätzlich in PLATFORM_ADMIN_EMAILS stehen.
 */
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import bcrypt from 'bcryptjs';
import postgres from 'postgres';

const rl = readline.createInterface({ input, output });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const yes = async q => /^(j|ja|y|yes)$/i.test((await rl.question(`${q} [j/N]: `)).trim());

const sql = postgres({
  host: required('DB_HOST'),
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_DATABASE || process.env.DB_NAME || 'hausmeister',
  username: process.env.DB_USERNAME || process.env.DB_USER || 'hausmeister_app',
  password: process.env.DB_PASSWORD ?? '',
  ssl: false,
  // Wartungs-Skript: sieht alle Firmen (siehe 0018_strict_tenant_isolation.sql).
  connection: { 'app.system': 'on' },
});

function slug(name) {
  const map = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss' };
  const s = name.toLowerCase().replace(/[äöüß]/g, c => map[c]).normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return `${s || 'firma'}-${randomBytes(3).toString('hex')}`;
}

let exitCode = 0;
try {
  const companies = await sql`SELECT id, name, billing_exempt FROM companies WHERE NOT is_demo ORDER BY created_at`;
  if (companies.length) {
    console.log('\nVorhandene Firmen:');
    for (const c of companies) console.log(`  ${c.id}  ${c.name}${c.billing_exempt ? '  (befreit)' : ''}`);
  }
  let companyId = (await rl.question('\nFirmen-ID (leer = neue Firma anlegen): ')).trim();


  if (!companyId) {
    const name = (await rl.question('Name der neuen Firma: ')).trim();
    if (name.length < 2) throw new Error('Firmenname fehlt.');
    const exempt = await yes('Von der Abrechnung befreit (eigene Firma)?');
    companyId = slug(name);
    await sql.begin(async tx => {
      await tx`SELECT set_config('app.company_id', ${companyId}, true)`;
      await tx`
        INSERT INTO companies (id, name, billing_exempt, trial_ends_at, created_via)
        VALUES (${companyId}, ${name}, ${exempt}, ${exempt ? null : tx`NOW() + interval '14 days'`}, 'platform')
      `;
    });

    console.log(`Firma angelegt: ${companyId}`);
  } else if (!companies.some(c => c.id === companyId)) {
    throw new Error(`Firma ${companyId} gibt es nicht.`);
  }

  const name = (await rl.question('Name des Administrators: ')).trim();
  const email = (await rl.question('E-Mail (Login): ')).trim().toLowerCase();
  if (name.length < 2 || !EMAIL_RE.test(email)) throw new Error('Name und gültige E-Mail sind erforderlich.');

  const [existing] = await sql`SELECT id, company_id, role FROM users WHERE lower(email) = ${email}`;
  if (existing && existing.company_id !== companyId) {
    throw new Error(`Die E-Mail gehört bereits zu einem Konto der Firma ${existing.company_id}. Abbruch – es wird nichts geändert.`);
  }
  if (existing && !(await yes(`Konto existiert bereits (${existing.role}). Nur das Passwort zurücksetzen?`))) {
    throw new Error('Abgebrochen.');
  }

  const platform = !existing && await yes('Plattform-Betreiber (SUPER_ADMIN, Seite „Plattform“)?');
  const password = await rl.question('Passwort (mind. 12 Zeichen): ');
  if (password.length < 12) throw new Error('Das Passwort braucht mindestens 12 Zeichen.');
  const hash = await bcrypt.hash(password, 12);

  await sql.begin(async tx => {
    await tx`SELECT set_config('app.company_id', ${companyId}, true)`;
    if (existing) {
      await tx`UPDATE users SET password_hash = ${hash}, can_login_with_password = TRUE, updated_at = NOW() WHERE id = ${existing.id}`;
    } else {
      await tx`
        INSERT INTO users (company_id, name, email, password_hash, role, contract_type, hourly_rate, email_verified_at)
        VALUES (${companyId}, ${name}, ${email}, ${hash}, ${platform ? 'SUPER_ADMIN' : 'ADMIN'}, 'VOLLZEIT', 0, NOW())
      `;
    }
  });
  console.log(existing ? `Passwort für ${email} zurückgesetzt.` : `Konto angelegt: ${email} (${platform ? 'SUPER_ADMIN' : 'ADMIN'}) in ${companyId}.`);
  if (platform) console.log('Für die Seite „Plattform“: PLATFORM_ADMIN_EMAILS um diese E-Mail ergänzen und neu starten.');
} catch (error) {
  console.error(`\nFehler: ${error.message}`);
  exitCode = 1;
} finally {
  await sql.end();
  rl.close();
  process.exit(exitCode);
}
