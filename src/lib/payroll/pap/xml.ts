/**
 * Kleiner XML-Leser für die amtlichen PAP-Pseudocode-Dateien des BMF.
 *
 * Die Dateien sind einfach aufgebaut (Elemente, Attribute, Kommentare, kein
 * Text-Inhalt mit Bedeutung). Ein eigener Leser vermeidet eine Abhängigkeit
 * und lehnt alles Unerwartete ab (DOCTYPE, CDATA, Entitäten außer den fünf
 * Standard-Entitäten), statt es still zu übergehen.
 */

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  /** Zeile im Dokument, für Fehlermeldungen. */
  line: number;
}

export class XmlError extends Error {}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(value: string, line: number): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (_m, e: string) => {
    if (e.startsWith('#x')) return String.fromCodePoint(parseInt(e.slice(2), 16));
    if (e.startsWith('#')) return String.fromCodePoint(parseInt(e.slice(1), 10));
    const v = ENTITIES[e];
    if (v === undefined) throw new XmlError(`Unbekannte Entität &${e}; (Zeile ${line})`);
    return v;
  });
}

export function parseXml(source: string): XmlElement {
  const text = source.replace(/^\uFEFF/, '');
  let pos = 0;
  let line = 1;
  const stack: XmlElement[] = [];
  let root: XmlElement | null = null;

  const advance = (to: number) => {
    for (let i = pos; i < to; i++) if (text.charCodeAt(i) === 10) line++;
    pos = to;
  };

  while (pos < text.length) {
    const lt = text.indexOf('<', pos);
    if (lt < 0) {
      if (text.slice(pos).trim()) throw new XmlError(`Text außerhalb eines Elements (Zeile ${line})`);
      break;
    }
    advance(lt);
    if (text.startsWith('<!--', pos)) {
      const end = text.indexOf('-->', pos + 4);
      if (end < 0) throw new XmlError(`Kommentar nicht geschlossen (Zeile ${line})`);
      advance(end + 3);
      continue;
    }
    if (text.startsWith('<?', pos)) {
      const end = text.indexOf('?>', pos);
      if (end < 0) throw new XmlError(`Verarbeitungsanweisung nicht geschlossen (Zeile ${line})`);
      advance(end + 2);
      continue;
    }
    if (text.startsWith('<!', pos)) throw new XmlError(`DOCTYPE/CDATA wird nicht unterstützt (Zeile ${line})`);

    const gt = findTagEnd(text, pos);
    if (gt < 0) throw new XmlError(`Tag nicht geschlossen (Zeile ${line})`);
    const raw = text.slice(pos + 1, gt);
    const tagLine = line;
    advance(gt + 1);

    if (raw.startsWith('/')) {
      const name = raw.slice(1).trim();
      const open = stack.pop();
      if (!open || open.name !== name) throw new XmlError(`</${name}> passt nicht zu <${open?.name ?? '—'}> (Zeile ${tagLine})`);
      if (!stack.length) root = open;
      continue;
    }

    const selfClosing = raw.endsWith('/');
    const body = selfClosing ? raw.slice(0, -1) : raw;
    const m = /^([A-Za-z_][\w.-]*)/.exec(body);
    if (!m) throw new XmlError(`Ungültiger Tag-Name (Zeile ${tagLine})`);
    const el: XmlElement = { name: m[1], attrs: {}, children: [], line: tagLine };
    const attrRe = /\s+([A-Za-z_][\w.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let rest = body.slice(m[1].length);
    let a: RegExpExecArray | null;
    let consumed = 0;
    while ((a = attrRe.exec(rest))) {
      if (a.index !== consumed) break;
      el.attrs[a[1]] = decode(a[3] ?? a[4] ?? '', tagLine);
      consumed = attrRe.lastIndex;
    }
    rest = rest.slice(consumed);
    if (rest.trim()) throw new XmlError(`Ungültige Attribute in <${el.name}> (Zeile ${tagLine})`);

    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(el);
    else if (root) throw new XmlError('Mehr als ein Wurzelelement');
    if (selfClosing) {
      if (!parent) root = el;
    } else {
      stack.push(el);
    }
  }
  if (stack.length) throw new XmlError(`<${stack[stack.length - 1].name}> nicht geschlossen`);
  if (!root) throw new XmlError('Leeres Dokument');
  return root;
}

/** Ende des Tags, Anführungszeichen in Attributen beachtend. */
function findTagEnd(text: string, from: number): number {
  let quote: string | null = null;
  for (let i = from + 1; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '>') {
      return i;
    }
  }
  return -1;
}
