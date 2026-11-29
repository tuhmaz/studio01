/**
 * Unicode-Schrift für alle PDFs (jsPDF).
 *
 * Die eingebaute Helvetica kennt nur WinAnsi: Namen wie „Ayşe“, „Yılmaz“,
 * „Ionuț“ oder „Łukasz“ würden zu Zeichensalat. Deshalb wird Noto Sans
 * (SIL OFL, Untermenge Latein inkl. Latin Extended, ~49 KB je Schnitt) aus
 * /public/fonts eingebettet. Fällt das Laden aus, wird auf Helvetica mit
 * Umschrift zurückgegriffen – lesbar, aber ohne Sonderzeichen.
 */
import type jsPDF from 'jspdf';

export const PDF_FONT = 'NotoSans';
const FILES = { normal: '/fonts/NotoSans-Regular.ttf', bold: '/fonts/NotoSans-Bold.ttf' } as const;

let cache: Promise<{ normal: string; bold: string } | null> | null = null;

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

async function loadFonts() {
  try {
    const [normal, bold] = await Promise.all(Object.values(FILES).map(async url => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      return toBase64(await res.arrayBuffer());
    }));
    return { normal, bold };
  } catch (e) {
    console.warn('[pdf-fonts] Noto Sans nicht geladen, Fallback Helvetica', e);
    return null;
  }
}

/**
 * Bettet die Schrift ein und setzt sie als Standard. Gibt den Schriftnamen
 * zurück, der für `doc.setFont` und autoTable (`styles.font`) zu verwenden ist.
 */
export async function embedPdfFont(doc: jsPDF): Promise<string> {
  cache ??= loadFonts();
  const fonts = await cache;
  if (!fonts) {
    cache = null; // beim nächsten PDF erneut versuchen
    return 'helvetica';
  }
  doc.addFileToVFS('NotoSans-Regular.ttf', fonts.normal);
  doc.addFont('NotoSans-Regular.ttf', PDF_FONT, 'normal');
  doc.addFileToVFS('NotoSans-Bold.ttf', fonts.bold);
  doc.addFont('NotoSans-Bold.ttf', PDF_FONT, 'bold');
  doc.setFont(PDF_FONT, 'normal');
  return PDF_FONT;
}

const FALLBACK: Record<string, string> = {
  ş: 's', Ş: 'S', ı: 'i', İ: 'I', ğ: 'g', Ğ: 'G', ț: 't', Ț: 'T', ș: 's', Ș: 'S', ł: 'l', Ł: 'L',
  ą: 'a', Ą: 'A', ę: 'e', Ę: 'E', ć: 'c', Ć: 'C', ń: 'n', Ń: 'N', ś: 's', Ś: 'S', ź: 'z', Ź: 'Z', ż: 'z', Ż: 'Z',
  ă: 'a', Ă: 'A', č: 'c', Č: 'C', ř: 'r', Ř: 'R', ž: 'z', Ž: 'Z', đ: 'd', Đ: 'D', ő: 'o', Ő: 'O', ű: 'u', Ű: 'U',
};

/**
 * Text für das PDF bereinigen: Emojis und Steuerzeichen entfernen; ohne
 * eingebettete Schrift zusätzlich Sonderbuchstaben umschreiben.
 */
export function pdfText(value: string | null | undefined, font: string = PDF_FONT): string {
  const keep = (ch: string) => {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === '\n') return true;
    if (cp < 0x20 || cp === 0x7f) return false;            // Steuerzeichen
    if (cp === 0xfe0f || cp === 0x200d) return false;      // Emoji-Varianten/Verbinder
    return !/\p{Extended_Pictographic}/u.test(ch);         // Emojis
  };
  const plain = (ch: string) => {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp <= 0xff || '€–—„“”‚‘’…•'.includes(ch)) return ch;
    return FALLBACK[ch] ?? (ch.normalize('NFD').replace(/\p{M}/gu, '') || '?');
  };
  const chars = Array.from(String(value ?? '')).filter(keep);
  const s = (font === PDF_FONT ? chars : chars.map(plain)).join('');
  return s.replace(/[ \t]+/g, ' ').trim();
}
