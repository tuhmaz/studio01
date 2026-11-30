/**
 * Datenexport einer Firma (Art. 20 DSGVO, Rückgabe der Daten bei Vertragsende).
 *
 * Ein ZIP mit
 *   LIESMICH.txt         – was enthalten ist
 *   daten/<tabelle>.json – alle Zeilen der Firma, vollständig
 *   daten/<tabelle>.csv  – dieselben Zeilen für Excel (Semikolon, UTF-8 mit BOM)
 *   medien/<id>.<endung> – Fotos und Sprachnotizen
 *
 * Die Tabellen werden zur Laufzeit ermittelt (jede Tabelle mit company_id),
 * damit neue Funktionen automatisch im Export landen. Nicht exportiert werden
 * nur interne Sicherheitsdaten: Passwort-Hashes, Anmelde-Links, Push-Token,
 * Speicherschlüssel und Kennungen beim Zahlungsanbieter.
 */
import { Buffer } from 'node:buffer';
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate';
import { withTenant, type Db } from '@/lib/db';
import { getStorage } from '@/lib/storage';

const SKIP_TABLES = new Set(['auth_tokens', 'push_tokens']);
const SKIP_COLUMNS: Record<string, string[]> = {
  users: ['password_hash'],
  media_files: ['storage_key'],
  subscriptions: ['mollie_customer_id', 'mollie_subscription_id'],
};

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'audio/3gpp': '3gp',
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
};

export interface ExportTable {
  name: string;
  rows: Record<string, unknown>[];
}

export interface ExportSnapshot {
  company: { id: string; name: string };
  createdAt: string;
  tables: ExportTable[];
  media: { id: string; storageKey: string; contentType: string }[];
}

/** Alle Tabellen mit company_id, dazu die Firma selbst. */
async function exportTables(db: Db): Promise<string[]> {
  const rows = await db`
    SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = 'company_id' AND t.table_type = 'BASE TABLE'
     ORDER BY c.table_name
  `;
  return rows.map(r => r.table_name as string).filter(t => !SKIP_TABLES.has(t));
}

function clean(table: string, row: Record<string, unknown>): Record<string, unknown> {
  const skip = SKIP_COLUMNS[table];
  if (!skip) return row;
  const out = { ...row };
  for (const c of skip) delete out[c];
  return out;
}

/** Liest alle Daten der Firma (im Firmenkontext, also nie fremde Zeilen). */
export async function readCompanySnapshot(companyId: string): Promise<ExportSnapshot> {
  return withTenant(companyId, async db => {
    const [company] = await db`SELECT * FROM companies WHERE id = ${companyId}`;
    if (!company) throw new Error('Firma nicht gefunden');
    const tables: ExportTable[] = [{ name: 'companies', rows: [clean('companies', company)] }];
    for (const name of await exportTables(db)) {
      const rows = await db`SELECT * FROM ${db(name)} WHERE company_id = ${companyId}`;
      tables.push({ name, rows: rows.map(r => clean(name, r)) });
    }
    const media = await db`
      SELECT id::text AS id, storage_key, content_type FROM media_files WHERE company_id = ${companyId} ORDER BY created_at
    `;
    return {
      company: { id: company.id as string, name: company.name as string },
      createdAt: new Date().toISOString(),
      tables,
      media: media.map(m => ({ id: m.id as string, storageKey: m.storage_key as string, contentType: m.content_type as string })),
    };
  });
}

function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString('base64');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function csvCell(v: unknown): string {
  let s = cellText(v);
  // Formeln in Excel nicht ausführen lassen.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function tableCsv(rows: Record<string, unknown>[]): string {
  const columns = [...new Set(rows.flatMap(r => Object.keys(r)))];
  const lines = [columns.join(';'), ...rows.map(r => columns.map(c => csvCell(r[c])).join(';'))];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

function readme(s: ExportSnapshot, mediaOk: number, mediaMissing: number): string {
  const counts = s.tables.map(t => `  ${t.name.padEnd(24)} ${String(t.rows.length).padStart(7)} ${t.rows.length === 1 ? 'Eintrag' : 'Einträge'}`).join('\n');
  return [
    `Datenexport – ${s.company.name} (${s.company.id})`,
    `Erstellt: ${s.createdAt}`,
    '',
    'Inhalt',
    '  daten/<tabelle>.json  vollständige Daten (maschinenlesbar, Art. 20 DSGVO)',
    '  daten/<tabelle>.csv   dieselben Daten zum Öffnen in Excel (Semikolon, UTF-8)',
    '  medien/               Fotos und Sprachnotizen, Dateiname = id in media_files',
    '',
    'Tabellen',
    counts,
    '',
    `Mediendateien: ${mediaOk}${mediaMissing ? ` (${mediaMissing} nicht mehr im Speicher vorhanden)` : ''}`,
    '',
    'Nicht enthalten sind nur interne Sicherheitsdaten (Passwort-Hashes,',
    'Anmelde-Links, Push-Token, Speicherschlüssel, Kennungen beim Zahlungsanbieter).',
    '',
    'Hinweis: Lohn- und Buchungsunterlagen unterliegen gesetzlichen',
    'Aufbewahrungsfristen (u. a. § 147 AO, § 257 HGB). Bitte bewahren Sie diesen',
    'Export entsprechend auf.',
    '',
  ].join('\n');
}

/** Das ZIP als Stream – Mediendateien werden einzeln nachgeladen, nicht alle auf einmal. */
export function companyExportStream(snapshot: ExportSnapshot): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      const zip = new Zip((err, chunk, final) => {
        if (err) return controller.error(err);
        controller.enqueue(chunk);
        if (final) controller.close();
      });
      const text = (name: string, content: string) => {
        const f = new ZipDeflate(name, { level: 6 });
        zip.add(f);
        f.push(strToU8(content), true);
      };

      (async () => {
        for (const t of snapshot.tables) {
          text(`daten/${t.name}.json`, JSON.stringify(t.rows, null, 2));
          text(`daten/${t.name}.csv`, tableCsv(t.rows));
        }
        let ok = 0;
        let missing = 0;
        const storage = snapshot.media.length ? getStorage() : null;
        for (const m of snapshot.media) {
          const obj = await storage!.get(m.storageKey).catch(() => null);
          if (!obj) { missing++; continue; }
          // Bilder und Audio sind schon komprimiert.
          const f = new ZipPassThrough(`medien/${m.id}.${EXT[m.contentType] ?? 'bin'}`);
          zip.add(f);
          f.push(new Uint8Array(obj.body), true);
          ok++;
        }
        text('LIESMICH.txt', readme(snapshot, ok, missing));
        zip.end();
      })().catch(error => controller.error(error));
    },
  });
}

export function exportFileName(snapshot: ExportSnapshot): string {
  const day = snapshot.createdAt.slice(0, 10);
  return `datenexport-${snapshot.company.id}-${day}.zip`;
}
