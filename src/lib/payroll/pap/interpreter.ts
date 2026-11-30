/**
 * Interpreter für den amtlichen Programmablaufplan (PAP) zur Lohnsteuer als
 * XML-Pseudocode (BMF / ITZBund, www.bmf-steuerrechner.de → „Service für
 * Entwickler“ → XML-Pseudocodes).
 *
 * Der Pseudocode ist Java mit java.math.BigDecimal. Statt ihn per eval
 * auszuführen, wird jeder Ausdruck in einen Syntaxbaum übersetzt und gegen
 * eine feste Liste erlaubter Operationen geprüft – eine neue PAP-Datei kann
 * also nur rechnen, nie beliebigen Code ausführen. Alles Unbekannte
 * (Bezeichner, Methoden, Operatoren) führt schon beim Laden zu einem Fehler.
 *
 * BigDecimal wird mit decimal.js nachgebildet: add/subtract/multiply exakt,
 * divide(x, scale, mode) und setScale(scale, mode) mit denselben Rundungs-
 * modi (die Nummern von Java und decimal.js stimmen überein).
 */
import Decimal from 'decimal.js';
import { parseXml, type XmlElement } from './xml';

// Genug Stellen, dass das Abschneiden vor der eigentlichen Rundung nie das
// Ergebnis ändert (Beträge in Cent, Skalen ≤ 6).
const D = Decimal.clone({ precision: 80, rounding: Decimal.ROUND_DOWN, toExpNeg: -100, toExpPos: 100 });
type Dec = InstanceType<typeof D>;

export class PapError extends Error {}

type JavaType = 'BigDecimal' | 'BigDecimal[]' | 'int' | 'double' | 'boolean' | 'long';
const NS = Symbol('BigDecimal');
type Value = Dec | number | boolean | Dec[] | typeof NS | null;

const isDec = (v: Value): v is Dec => v instanceof D;
const ROUNDING: Record<string, number> = {
  ROUND_UP: 0, ROUND_DOWN: 1, ROUND_CEILING: 2, ROUND_FLOOR: 3, ROUND_HALF_UP: 4, ROUND_HALF_DOWN: 5, ROUND_HALF_EVEN: 6,
};

/* ------------------------------------------------------------ Ausdrücke */

type Env = { vars: Map<string, Value> };
type Expr = (env: Env) => Value;

type Token = { t: 'num' | 'id' | 'op'; v: string };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  const re = /\s*(?:(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|(==|!=|<=|>=|&&|\|\||[-+*/<>!()[\]{},.=]))/y;
  let pos = 0;
  while (pos < src.length) {
    if (/^\s*$/.test(src.slice(pos))) break;
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) throw new PapError(`Unerwartetes Zeichen in „${src}“ bei Position ${pos}`);
    out.push(m[1] !== undefined ? { t: 'num', v: m[1] } : m[2] !== undefined ? { t: 'id', v: m[2] } : { t: 'op', v: m[3] });
    pos = re.lastIndex;
  }
  return out;
}

interface Scope {
  /** Deklarierte Variablen und Konstanten mit Typ. */
  types: Map<string, JavaType>;
}

class Parser {
  private i = 0;
  constructor(private readonly toks: Token[], private readonly src: string, private readonly scope: Scope) {}

  static expr(src: string, scope: Scope): Expr {
    const p = new Parser(tokenize(src), src, scope);
    const e = p.or();
    if (p.i < p.toks.length) p.fail(`unerwartet „${p.toks[p.i].v}“`);
    return e;
  }

  private fail(msg: string): never {
    throw new PapError(`${msg} in „${this.src.trim()}“`);
  }
  private peek(v?: string) {
    const t = this.toks[this.i];
    return t && (v === undefined || t.v === v) ? t : undefined;
  }
  private take(v: string) {
    if (!this.peek(v)) this.fail(`„${v}“ erwartet`);
    this.i++;
  }

  private binary(next: () => Expr, ops: string[]): Expr {
    let left = next();
    for (let t = this.peek(); t && t.t === 'op' && ops.includes(t.v); t = this.peek()) {
      this.i++;
      const right = next();
      left = binaryOp(t.v, left, right, this.src);
    }
    return left;
  }
  or = (): Expr => this.binary(this.and, ['||']);
  and = (): Expr => this.binary(this.eq, ['&&']);
  eq = (): Expr => this.binary(this.rel, ['==', '!=']);
  rel = (): Expr => this.binary(this.add, ['<', '>', '<=', '>=']);
  add = (): Expr => this.binary(this.mul, ['+', '-']);
  mul = (): Expr => this.binary(this.unary, ['*', '/']);

  unary = (): Expr => {
    if (this.peek('-')) {
      this.i++;
      const x = this.unary();
      const src = this.src;
      return env => {
        const v = x(env);
        if (typeof v === 'number') return -v;
        throw new PapError(`Minus nur für Zahlen in „${src}“`);
      };
    }
    if (this.peek('!')) {
      this.i++;
      const x = this.unary();
      return env => !asBool(x(env), this.src);
    }
    return this.postfix();
  };

  private postfix(): Expr {
    let e = this.primary();
    for (;;) {
      if (this.peek('.')) {
        this.i++;
        const name = this.toks[this.i++];
        if (!name || name.t !== 'id') this.fail('Methodenname erwartet');
        if (this.peek('(')) {
          this.i++;
          const args: Expr[] = [];
          if (!this.peek(')')) {
            do args.push(this.or()); while (this.peek(',') && ++this.i);
          }
          this.take(')');
          e = methodCall(e, name.v, args, this.src);
        } else {
          e = fieldAccess(e, name.v, this.src);
        }
      } else if (this.peek('[')) {
        this.i++;
        const idx = this.or();
        this.take(']');
        const arr = e;
        const src = this.src;
        e = env => {
          const a = arr(env);
          const k = idx(env);
          if (!Array.isArray(a) || typeof k !== 'number') throw new PapError(`Ungültiger Indexzugriff in „${src}“`);
          if (k < 0 || k >= a.length) throw new PapError(`Index ${k} außerhalb der Tabelle in „${src}“`);
          return a[k];
        };
      } else {
        return e;
      }
    }
  }

  private primary(): Expr {
    const t = this.toks[this.i++];
    if (!t) this.fail('Ausdruck unvollständig');
    if (t.t === 'num') {
      const n = Number(t.v);
      // Merkt sich den Quelltext für BigDecimal.valueOf(0.42) → exakt „0.42“.
      const lit: Expr = () => n;
      (lit as Expr & { literal?: string }).literal = t.v;
      return lit;
    }
    if (t.t === 'id') {
      if (t.v === 'BigDecimal') return () => NS;
      if (t.v === 'new') {
        // new BigDecimal(<Ganzzahl>) – bei Kommazahlen wäre Java-double ungenau, daher nicht erlaubt.
        const cls = this.toks[this.i++];
        if (cls?.v !== 'BigDecimal') this.fail('nur „new BigDecimal(…)“ erlaubt');
        this.take('(');
        const arg = this.or();
        this.take(')');
        const src = this.src;
        return env => {
          const v = arg(env);
          if (isDec(v)) return v;
          if (typeof v === 'number' && Number.isInteger(v)) return new D(v);
          throw new PapError(`new BigDecimal nur mit Ganzzahl in „${src}“`);
        };
      }
      if (t.v === 'true' || t.v === 'false') return () => t.v === 'true';
      if (!this.scope.types.has(t.v)) this.fail(`Unbekannter Bezeichner ${t.v}`);
      const name = t.v;
      const src = this.src;
      return env => {
        const v = env.vars.get(name);
        if (v === undefined) throw new PapError(`${name} hat keinen Wert in „${src}“`);
        return v;
      };
    }
    if (t.v === '(') {
      const e = this.or();
      this.take(')');
      return e;
    }
    if (t.v === '{') {
      const items: Expr[] = [];
      if (!this.peek('}')) {
        do items.push(this.or()); while (this.peek(',') && ++this.i);
      }
      this.take('}');
      const src = this.src;
      return env => items.map(x => {
        const v = x(env);
        if (!isDec(v)) throw new PapError(`Tabellenwert ist kein BigDecimal in „${src}“`);
        return v;
      });
    }
    this.fail(`unerwartet „${t.v}“`);
  }
}

function asBool(v: Value, src: string): boolean {
  if (typeof v !== 'boolean') throw new PapError(`Bedingung ist kein Wahrheitswert in „${src}“`);
  return v;
}

function binaryOp(op: string, l: Expr, r: Expr, src: string): Expr {
  if (op === '&&') return env => asBool(l(env), src) && asBool(r(env), src);
  if (op === '||') return env => asBool(l(env), src) || asBool(r(env), src);
  return env => {
    const a = l(env);
    const b = r(env);
    if (typeof a !== 'number' || typeof b !== 'number') {
      throw new PapError(`Operator ${op} nur für int/double (BigDecimal über compareTo), in „${src}“`);
    }
    switch (op) {
      case '==': return a === b;
      case '!=': return a !== b;
      case '<': return a < b;
      case '>': return a > b;
      case '<=': return a <= b;
      case '>=': return a >= b;
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      // Java-int-Division schneidet ab; kommt im PAP bisher nicht vor.
      case '/':
        if (b === 0) throw new PapError(`Division durch 0 in „${src}“`);
        return Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
    }
    throw new PapError(`Operator ${op} unbekannt`);
  };
}

function fieldAccess(obj: Expr, name: string, src: string): Expr {
  const constants: Record<string, () => Value> = {
    ZERO: () => new D(0), ONE: () => new D(1), TEN: () => new D(10),
  };
  if (name in constants) {
    return env => {
      if (obj(env) !== NS) throw new PapError(`.${name} nur an BigDecimal in „${src}“`);
      return constants[name]();
    };
  }
  if (name in ROUNDING) {
    return env => {
      if (obj(env) !== NS) throw new PapError(`.${name} nur an BigDecimal in „${src}“`);
      return ROUNDING[name];
    };
  }
  throw new PapError(`Unbekanntes Feld BigDecimal.${name} in „${src}“`);
}

function toDec(v: Value, literal: string | undefined, src: string): Dec {
  if (isDec(v)) return v;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) throw new PapError(`Ungültige Zahl in „${src}“`);
    return new D(literal ?? String(v));
  }
  throw new PapError(`Zahl erwartet in „${src}“`);
}

function intArg(v: Value, src: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) throw new PapError(`Ganzzahl erwartet in „${src}“`);
  return v;
}

function decArg(v: Value, src: string): Dec {
  if (!isDec(v)) throw new PapError(`BigDecimal erwartet in „${src}“`);
  return v;
}

function roundingArg(v: Value, src: string): Decimal.Rounding {
  const r = intArg(v, src);
  if (r < 0 || r > 6) throw new PapError(`Unbekannter Rundungsmodus ${r} in „${src}“`);
  return r as Decimal.Rounding;
}

const METHODS: Record<string, { arity: number[]; fn: (self: Dec, args: Value[], src: string) => Value }> = {
  add: { arity: [1], fn: (s, [x], src) => s.plus(decArg(x, src)) },
  subtract: { arity: [1], fn: (s, [x], src) => s.minus(decArg(x, src)) },
  multiply: { arity: [1], fn: (s, [x], src) => s.times(decArg(x, src)) },
  divide: {
    arity: [1, 2, 3],
    fn: (s, args, src) => {
      const by = decArg(args[0], src);
      if (by.isZero()) throw new PapError(`Division durch 0 in „${src}“`);
      const q = s.div(by);
      if (args.length === 3) return q.toDecimalPlaces(intArg(args[1], src), roundingArg(args[2], src));
      // divide(x, mode): Skala des Dividenden (Java).
      if (args.length === 2) return q.toDecimalPlaces(Math.max(0, s.decimalPlaces()), roundingArg(args[1], src));
      return q;
    },
  },
  setScale: {
    arity: [1, 2],
    fn: (s, args, src) => {
      const scale = intArg(args[0], src);
      if (args.length > 1) return s.toDecimalPlaces(scale, roundingArg(args[1], src));
      // Ohne Rundungsmodus erlaubt Java nur, was nicht gerundet werden muss.
      const r = s.toDecimalPlaces(scale, Decimal.ROUND_DOWN);
      if (!r.eq(s)) throw new PapError(`setScale müsste runden in „${src}“`);
      return r;
    },
  },
  compareTo: { arity: [1], fn: (s, [x], src) => s.comparedTo(decArg(x, src)) },
  longValue: { arity: [0], fn: s => s.trunc().toNumber() },
  intValue: { arity: [0], fn: s => s.trunc().toNumber() },
  negate: { arity: [0], fn: s => s.neg() },
  abs: { arity: [0], fn: s => s.abs() },
  signum: { arity: [0], fn: s => s.comparedTo(0) },
  max: { arity: [1], fn: (s, [x], src) => D.max(s, decArg(x, src)) },
  min: { arity: [1], fn: (s, [x], src) => D.min(s, decArg(x, src)) },
};

function methodCall(obj: Expr, name: string, args: Expr[], src: string): Expr {
  if (name === 'valueOf') {
    if (args.length !== 1) throw new PapError(`BigDecimal.valueOf erwartet ein Argument in „${src}“`);
    const literal = (args[0] as Expr & { literal?: string }).literal;
    return env => {
      if (obj(env) !== NS) throw new PapError(`valueOf nur an BigDecimal in „${src}“`);
      return toDec(args[0](env), literal, src);
    };
  }
  const m = METHODS[name];
  if (!m) throw new PapError(`Methode .${name}() ist nicht erlaubt in „${src}“`);
  if (!m.arity.includes(args.length)) throw new PapError(`.${name}() mit ${args.length} Argumenten in „${src}“`);
  return env => {
    const self = obj(env);
    if (!isDec(self)) throw new PapError(`.${name}() an einem Wert, der kein BigDecimal ist, in „${src}“`);
    return m.fn(self, args.map(a => a(env)), src);
  };
}

/* ------------------------------------------------------------ Programm */

export interface PapVariable {
  name: string;
  type: JavaType;
  /** Nur Ausgaben: STANDARD oder DBA. */
  group?: string;
}

export interface PapProgram {
  /** z. B. „Lohnsteuer2027“ */
  name: string;
  year: number;
  /** „Stand“-Angabe aus der Datei, z. B. „2025-10-23 12:40“ */
  stand: string | null;
  inputs: PapVariable[];
  outputs: PapVariable[];
  /** Ein Lauf mit Eingaben in Cent (BigDecimal) bzw. Zahlen; Ausgaben ebenso. */
  run(inputs: Record<string, number>): Record<string, number>;
}

type Stmt = (env: Env) => void;

const TYPES = new Set<JavaType>(['BigDecimal', 'BigDecimal[]', 'int', 'double', 'boolean', 'long']);

function declType(el: XmlElement): JavaType {
  const t = el.attrs.type as JavaType;
  if (!TYPES.has(t)) throw new PapError(`Unbekannter Typ „${el.attrs.type}“ für ${el.attrs.name} (Zeile ${el.line})`);
  return t;
}

function coerce(name: string, type: JavaType, v: Value, src: string): Value {
  switch (type) {
    case 'BigDecimal':
      if (isDec(v)) return v;
      if (typeof v === 'number') return new D(String(v));
      break;
    case 'BigDecimal[]':
      if (Array.isArray(v)) return v;
      break;
    case 'int':
    case 'long':
      if (typeof v === 'number' && Number.isInteger(v)) return v;
      break;
    case 'double':
      if (typeof v === 'number') return v;
      break;
    case 'boolean':
      if (typeof v === 'boolean') return v;
      break;
  }
  throw new PapError(`${name} (${type}) kann diesen Wert nicht aufnehmen: „${src}“`);
}

function child(el: XmlElement, name: string): XmlElement | undefined {
  return el.children.find(c => c.name === name);
}

export function loadPap(xmlSource: string): PapProgram {
  const root = parseXml(xmlSource);
  if (root.name !== 'PAP') throw new PapError('Wurzelelement <PAP> fehlt');
  const name = root.attrs.name ?? '';
  const ym = /^Lohnsteuer(\d{4})$/.exec(name);
  if (!ym) throw new PapError(`Unerwarteter PAP-Name „${name}“ (erwartet „Lohnsteuer<Jahr>“)`);
  const year = Number(ym[1]);
  const stand = /Stand:\s*([0-9]{4}-[0-9]{2}-[0-9]{2}(?:\s+[0-9]{2}:[0-9]{2})?)/.exec(xmlSource)?.[1] ?? null;

  const variables = child(root, 'VARIABLES');
  const constantsEl = child(root, 'CONSTANTS');
  const methodsEl = child(root, 'METHODS');
  if (!variables || !methodsEl) throw new PapError('VARIABLES oder METHODS fehlt');
  const main = child(methodsEl, 'MAIN');
  if (!main) throw new PapError('MAIN fehlt');

  const scope: Scope = { types: new Map() };
  const inputs: PapVariable[] = [];
  const outputs: PapVariable[] = [];
  const defaults: { name: string; type: JavaType; expr: string | null }[] = [];

  const declare = (el: XmlElement) => {
    const vname = el.attrs.name;
    if (!vname || !/^[A-Za-z_]\w*$/.test(vname)) throw new PapError(`Ungültiger Name (Zeile ${el.line})`);
    if (scope.types.has(vname)) throw new PapError(`${vname} doppelt deklariert (Zeile ${el.line})`);
    const type = declType(el);
    scope.types.set(vname, type);
    // Die BMF-Datei 2026 schreibt einmal „defaul“ – trotzdem als Vorgabe lesen.
    defaults.push({ name: vname, type, expr: el.attrs.default ?? el.attrs.defaul ?? null });
    return { name: vname, type };
  };

  for (const group of variables.children) {
    if (group.name === 'INPUTS') for (const el of group.children) inputs.push(declare(el));
    else if (group.name === 'OUTPUTS') for (const el of group.children) outputs.push({ ...declare(el), group: group.attrs.type ?? 'STANDARD' });
    else if (group.name === 'INTERNALS') for (const el of group.children) declare(el);
    else throw new PapError(`Unbekannter Abschnitt <${group.name}> (Zeile ${group.line})`);
  }
  const constants: { name: string; type: JavaType; value: Expr }[] = [];
  for (const el of constantsEl?.children ?? []) {
    if (el.name !== 'CONSTANT') throw new PapError(`Unerwartet <${el.name}> in CONSTANTS (Zeile ${el.line})`);
    const { name: cname, type } = declare(el);
    defaults.pop(); // Konstanten werden unten aus value gesetzt
    constants.push({ name: cname, type, value: Parser.expr(el.attrs.value ?? '', scope) });
  }
  const defaultExprs = defaults.map(d => ({ ...d, value: d.expr === null ? null : Parser.expr(d.expr, scope) }));

  // Methoden: erst Namen sammeln, dann übersetzen (Aufrufe vor Definition erlaubt).
  const methodBodies = new Map<string, Stmt>();
  const methodEls = methodsEl.children.filter(c => c.name === 'METHOD');
  for (const m of methodEls) {
    if (!m.attrs.name) throw new PapError(`Methode ohne Namen (Zeile ${m.line})`);
    if (methodBodies.has(m.attrs.name)) throw new PapError(`Methode ${m.attrs.name} doppelt`);
    methodBodies.set(m.attrs.name, () => {});
  }
  const compileBlock = (els: XmlElement[]): Stmt => {
    const stmts = els.map(compileStmt);
    return env => { for (const s of stmts) s(env); };
  };
  const compileStmt = (el: XmlElement): Stmt => {
    switch (el.name) {
      case 'EVAL': {
        const exec = el.attrs.exec ?? '';
        const m = /^\s*([A-Za-z_]\w*)\s*=(?!=)([\s\S]*)$/.exec(exec);
        if (!m) throw new PapError(`Zuweisung erwartet: „${exec}“ (Zeile ${el.line})`);
        const target = m[1];
        const type = scope.types.get(target);
        if (!type) throw new PapError(`Unbekannte Variable ${target} (Zeile ${el.line})`);
        if (constants.some(c => c.name === target)) throw new PapError(`Konstante ${target} wird verändert (Zeile ${el.line})`);
        const rhs = Parser.expr(m[2], scope);
        return env => { env.vars.set(target, coerce(target, type, rhs(env), exec)); };
      }
      case 'EXECUTE': {
        const method = el.attrs.method ?? '';
        if (!methodBodies.has(method)) throw new PapError(`Unbekannte Methode ${method} (Zeile ${el.line})`);
        return env => methodBodies.get(method)!(env);
      }
      case 'IF': {
        const cond = Parser.expr(el.attrs.expr ?? '', scope);
        const thenEl = child(el, 'THEN');
        const elseEl = child(el, 'ELSE');
        if (!thenEl) throw new PapError(`IF ohne THEN (Zeile ${el.line})`);
        const unexpected = el.children.find(c => c.name !== 'THEN' && c.name !== 'ELSE');
        if (unexpected) throw new PapError(`Unerwartet <${unexpected.name}> in IF (Zeile ${unexpected.line})`);
        const thenS = compileBlock(thenEl.children);
        const elseS = elseEl ? compileBlock(elseEl.children) : () => {};
        const src = el.attrs.expr ?? '';
        return env => (asBool(cond(env), src) ? thenS(env) : elseS(env));
      }
      default:
        throw new PapError(`Unbekannte Anweisung <${el.name}> (Zeile ${el.line})`);
    }
  };
  for (const m of methodEls) methodBodies.set(m.attrs.name, compileBlock(m.children));
  const mainStmt = compileBlock(main.children);

  const inputTypes = new Map(inputs.map(i => [i.name, i.type]));

  return {
    name, year, stand, inputs, outputs,
    run(given) {
      const env: Env = { vars: new Map() };
      for (const c of constants) env.vars.set(c.name, coerce(c.name, c.type, c.value(env), c.name));
      // Wie in Java: Zahlen ohne Vorgabe sind 0, interne BigDecimal null.
      // Eingaben ohne Vorgabe zählen als 0 – so behandelt sie auch die BMF-Schnittstelle.
      for (const d of defaultExprs) {
        const fallback = d.type === 'int' || d.type === 'long' || d.type === 'double' ? 0
          : d.type === 'boolean' ? false
          : d.type === 'BigDecimal' && inputTypes.has(d.name) ? new D(0) : null;
        env.vars.set(d.name, d.value ? coerce(d.name, d.type, d.value(env), d.expr ?? '') : fallback);
      }
      for (const [k, v] of Object.entries(given)) {
        const type = inputTypes.get(k);
        if (!type) throw new PapError(`Unbekannte Eingabe ${k} für ${name}`);
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new PapError(`Eingabe ${k} ist keine Zahl`);
        env.vars.set(k, coerce(k, type, v, `${k}=${v}`));
      }
      mainStmt(env);
      const out: Record<string, number> = {};
      for (const o of outputs) {
        const v = env.vars.get(o.name);
        out[o.name] = isDec(v as Value) ? (v as Dec).toNumber() : typeof v === 'number' ? v : 0;
      }
      return out;
    },
  };
}
