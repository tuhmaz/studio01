/**
 * Bündelt die amtlichen PAP-Dateien (src/lib/payroll/pap/xml/Lohnsteuer<Jahr>.xml)
 * in src/lib/payroll/pap/bundled.ts, damit sie im Server-Build ohne
 * Dateizugriff verfügbar sind.
 *
 *   node scripts/pap-bundle.mjs          – neu erzeugen
 *   node scripts/pap-bundle.mjs --check  – nur prüfen (CI/Tests)
 *
 * Neuer Jahrgang: XML von https://www.bmf-steuerrechner.de/interface/pseudocodes.xhtml
 * nach src/lib/payroll/pap/xml/ legen und dieses Skript ausführen. Ohne Deployment
 * geht es auch über die Plattform-Seite (Hochladen oder automatischer Abruf).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'src/lib/payroll/pap/xml';
const target = 'src/lib/payroll/pap/bundled.ts';
const files = readdirSync(dir).filter(f => /^Lohnsteuer\d{4}\.xml$/.test(f)).sort();

const entries = files.map(f => {
  const xml = readFileSync(join(dir, f), 'utf8').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  const year = Number(f.slice(10, 14));
  const sha256 = createHash('sha256').update(xml).digest('hex');
  return `  ${year}: {\n    sha256: '${sha256}',\n    xml: ${JSON.stringify(xml)},\n  },`;
});

const out = `// Erzeugt von scripts/pap-bundle.mjs – nicht von Hand ändern.
// Amtliche XML-Pseudocodes des BMF (Programmablaufplan Lohnsteuer).
/* eslint-disable */
export const BUNDLED_PAPS: Record<number, { sha256: string; xml: string }> = {
${entries.join('\n')}
};
`;

if (process.argv.includes('--check')) {
  const current = readFileSync(target, 'utf8');
  if (current !== out) {
    console.error(`${target} ist veraltet – bitte "node scripts/pap-bundle.mjs" ausführen.`);
    process.exit(1);
  }
  console.log('PAP-Bündel aktuell.');
} else {
  writeFileSync(target, out);
  console.log(`${target}: ${files.join(', ')}`);
}
