/**
 * Parses a SimHub binding formula into a `DashExpr` tree, at bake time (scripts/dash/bake-simhub-dash.ts) and in the
 * checks (scripts/verify/verify-simhub-dash.ts). Two languages:
 *   - NCalc (Interpreter 0): `[Prop]`, numbers, 'strings', true / false, `and or not && || !`, `= == != <>`,
 *     `< <= > >=`, `+ - * / %`, and the functions `if isnull changed timespantoseconds replace format abs round min max`
 *     (names in any case, as SimHub takes them)
 *   - the JavaScript subset the dashes use (Interpreter 1): `if (...) { return ...; } else if (...) { ... } else { ... }`
 *     over `$prop('Prop')`, literals and the same operators. Anything else (variables, loops, calls) is refused, so the
 *     game never runs a dash's script: the chain is folded into `if` expressions that fall through to null.
 * Property names go through `resolve` (props.ts `canonicalPropName`) so `[SpeedKmh]`, `GameRawData.X` and odd casings
 * reach one name each.
 */
import { DASH_FUNCTIONS, type DashBinaryOp, type DashExpr, type DashFunction } from "./types";

export interface FormulaParseContext {
  /** Canonical property name for a name as a dash writes it */
  resolve?: (name: string) => string;
  /** The next free `changed()` slot; advanced for each call site */
  slots: { next: number };
}

type Tok =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "prop"; v: string }
  | { t: "id"; v: string }
  | { t: "op"; v: string }
  | { t: "end" };

const OPS = ["===", "!==", "==", "!=", "<>", "<=", ">=", "&&", "||", "<", ">", "=", "+", "-", "*", "/", "%", "!", "(", ")", ",", "{", "}", ";"];

function readString(src: string, i: number, quote: string): [string, number] {
  let out = "";
  i++;
  while (i < src.length && src[i] !== quote) {
    if (src[i] === "\\" && i + 1 < src.length) {
      const c = src[i + 1];
      if (c === "n") out += "\n";
      else if (c === "t") out += "\t";
      else if (c === "r") out += "\r";
      else if (c === "u" && /^[0-9a-fA-F]{4}$/.test(src.slice(i + 2, i + 6))) {
        out += String.fromCharCode(parseInt(src.slice(i + 2, i + 6), 16));
        i += 6;
        continue;
      } else out += c;
      i += 2;
      continue;
    }
    out += src[i++];
  }
  if (i >= src.length) throw new Error("unterminated string");
  return [out, i + 1];
}

function tokenize(src: string, js: boolean): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    if (js && c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
      if (!m) throw new Error(`bad number at ${i}`);
      toks.push({ t: "num", v: parseFloat(m[0]) });
      i += m[0].length;
      continue;
    }
    if (c === "'" || (c === '"' && js) || (c === '"' && !js)) {
      const [v, next] = readString(src, i, c);
      toks.push({ t: "str", v });
      i = next;
      continue;
    }
    if (c === "[" && !js) {
      const end = src.indexOf("]", i);
      if (end < 0) throw new Error("unterminated [property]");
      toks.push({ t: "prop", v: src.slice(i + 1, end).trim() });
      i = end + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(c)) {
      const m = /^[A-Za-z_$][A-Za-z0-9_$.]*/.exec(src.slice(i));
      toks.push({ t: "id", v: m![0] });
      i += m![0].length;
      continue;
    }
    const op = OPS.find((o) => src.startsWith(o, i));
    if (!op) throw new Error(`unexpected '${c}' at ${i}`);
    toks.push({ t: "op", v: op });
    i += op.length;
  }
  toks.push({ t: "end" });
  return toks;
}

class Parser {
  private i = 0;
  constructor(
    private readonly toks: Tok[],
    private readonly js: boolean,
    private readonly ctx: FormulaParseContext
  ) {}

  private peek(): Tok {
    return this.toks[this.i];
  }
  private next(): Tok {
    return this.toks[this.i++];
  }
  private isOp(v: string): boolean {
    const t = this.peek();
    return t.t === "op" && t.v === v;
  }
  private isWord(v: string): boolean {
    const t = this.peek();
    return t.t === "id" && t.v.toLowerCase() === v;
  }
  private expectOp(v: string): void {
    const t = this.next();
    if (t.t !== "op" || t.v !== v) throw new Error(`expected '${v}', got ${JSON.stringify(t)}`);
  }
  atEnd(): boolean {
    return this.peek().t === "end";
  }
  private prop(name: string): DashExpr {
    return ["p", this.ctx.resolve ? this.ctx.resolve(name) : name];
  }

  expr(): DashExpr {
    return this.or();
  }
  private or(): DashExpr {
    let a = this.and();
    while (this.isOp("||") || (!this.js && this.isWord("or"))) {
      this.next();
      a = ["op", "or", a, this.and()];
    }
    return a;
  }
  private and(): DashExpr {
    let a = this.eq();
    while (this.isOp("&&") || (!this.js && this.isWord("and"))) {
      this.next();
      a = ["op", "and", a, this.eq()];
    }
    return a;
  }
  private eq(): DashExpr {
    let a = this.rel();
    for (;;) {
      const t = this.peek();
      if (t.t !== "op") return a;
      const op: DashBinaryOp | null =
        t.v === "=" || t.v === "==" || t.v === "===" ? "==" : t.v === "!=" || t.v === "<>" || t.v === "!==" ? "!=" : null;
      if (!op || (this.js && t.v === "=")) return a;
      this.next();
      a = ["op", op, a, this.rel()];
    }
  }
  private rel(): DashExpr {
    let a = this.add();
    for (;;) {
      const t = this.peek();
      if (t.t !== "op" || !["<", "<=", ">", ">="].includes(t.v)) return a;
      this.next();
      a = ["op", t.v as DashBinaryOp, a, this.add()];
    }
  }
  private add(): DashExpr {
    let a = this.mul();
    for (;;) {
      const t = this.peek();
      if (t.t !== "op" || (t.v !== "+" && t.v !== "-")) return a;
      this.next();
      a = ["op", t.v, a, this.mul()];
    }
  }
  private mul(): DashExpr {
    let a = this.unary();
    for (;;) {
      const t = this.peek();
      if (t.t !== "op" || !["*", "/", "%"].includes(t.v)) return a;
      this.next();
      a = ["op", t.v as DashBinaryOp, a, this.unary()];
    }
  }
  private unary(): DashExpr {
    if (this.isOp("!") || (!this.js && this.isWord("not"))) {
      this.next();
      return ["!", this.unary()];
    }
    if (this.isOp("-")) {
      this.next();
      const a = this.unary();
      return a[0] === "n" ? ["n", -a[1]] : ["neg", a];
    }
    if (this.isOp("+")) {
      this.next();
      return this.unary();
    }
    return this.primary();
  }
  private args(): DashExpr[] {
    this.expectOp("(");
    const out: DashExpr[] = [];
    if (this.isOp(")")) {
      this.next();
      return out;
    }
    for (;;) {
      out.push(this.expr());
      if (this.isOp(",")) {
        this.next();
        continue;
      }
      this.expectOp(")");
      return out;
    }
  }
  private primary(): DashExpr {
    const t = this.next();
    if (t.t === "num") return ["n", t.v];
    if (t.t === "str") return ["s", t.v];
    if (t.t === "prop") return this.prop(t.v);
    if (t.t === "op" && t.v === "(") {
      const e = this.expr();
      this.expectOp(")");
      return e;
    }
    if (t.t === "id") {
      const lower = t.v.toLowerCase();
      if (lower === "true" || lower === "false") return ["b", lower === "true"];
      if (lower === "null" || lower === "undefined") return ["0"];
      if (!this.isOp("(")) throw new Error(`unknown name '${t.v}'`);
      const args = this.args();
      if (this.js) {
        if (t.v !== "$prop" || args.length !== 1 || args[0][0] !== "s") throw new Error(`unsupported call '${t.v}'`);
        return this.prop(args[0][1]);
      }
      if (lower === "if") {
        if (args.length !== 3) throw new Error("if() takes 3 arguments");
        return ["?", args[0], args[1], args[2]];
      }
      if (lower === "changed") {
        if (args.length !== 2 || args[0][0] !== "n") throw new Error("changed(ms, value) takes a number of ms and a value");
        return ["chg", this.ctx.slots.next++, args[0][1], args[1]];
      }
      if ((DASH_FUNCTIONS as readonly string[]).includes(lower)) return ["f", lower as DashFunction, ...args];
      throw new Error(`unsupported function '${t.v}'`);
    }
    throw new Error(`unexpected ${JSON.stringify(t)}`);
  }

  /** A JS statement list, folded into one expression: `cont` is what running off its end gives */
  statements(cont: DashExpr, untilBrace: boolean): DashExpr {
    if (this.atEnd() || (untilBrace && this.isOp("}"))) return cont;
    if (this.isOp(";")) {
      this.next();
      return this.statements(cont, untilBrace);
    }
    if (this.isWord("return")) {
      this.next();
      const value: DashExpr = this.isOp(";") || this.isOp("}") || this.atEnd() ? ["0"] : this.expr();
      if (this.isOp(";")) this.next();
      // Nothing after a return runs: skip to the block's end
      let depth = 0;
      while (!this.atEnd()) {
        if (this.isOp("{")) depth++;
        if (this.isOp("}")) {
          if (depth === 0) break;
          depth--;
        }
        this.next();
      }
      if (!untilBrace && !this.atEnd()) throw new Error("unbalanced braces");
      return value;
    }
    if (this.isWord("if")) {
      this.next();
      this.expectOp("(");
      const cond = this.expr();
      this.expectOp(")");
      const thenStart = this.i;
      this.skipBlockOrStatement();
      let elseStart = -1;
      if (this.isWord("else")) {
        this.next();
        elseStart = this.i;
        this.skipBlockOrStatement();
      }
      const afterIf = this.i;
      const rest = this.statements(cont, untilBrace);
      const restEnd = this.i;
      this.i = thenStart;
      const thenExpr = this.blockOrStatement(rest);
      let elseExpr: DashExpr = rest;
      if (elseStart >= 0) {
        this.i = elseStart;
        elseExpr = this.blockOrStatement(rest);
      }
      if (this.i !== afterIf) throw new Error("if statement parsed twice to different ends");
      this.i = restEnd;
      return ["?", cond, thenExpr, elseExpr];
    }
    throw new Error(`unsupported statement at ${JSON.stringify(this.peek())}`);
  }

  private blockOrStatement(cont: DashExpr): DashExpr {
    if (this.isOp("{")) {
      this.next();
      const e = this.statements(cont, true);
      this.expectOp("}");
      return e;
    }
    if (this.isWord("if") || this.isWord("return")) {
      // A single statement: parse it alone (up to its own end), as a one-statement list
      const start = this.i;
      this.skipBlockOrStatement();
      const end = this.i;
      const sub = new Parser([...this.toks.slice(start, end), { t: "end" }], true, this.ctx);
      const e = sub.statements(cont, false);
      this.i = end;
      return e;
    }
    throw new Error("expected a block");
  }

  /** Skips one `{ ... }` block or one `if`/`return` statement, leaving the index after it */
  private skipBlockOrStatement(): void {
    if (this.isOp("{")) {
      let depth = 0;
      do {
        if (this.isOp("{")) depth++;
        else if (this.isOp("}")) depth--;
        if (this.atEnd()) throw new Error("unbalanced braces");
        this.next();
      } while (depth > 0);
      return;
    }
    if (this.isWord("return")) {
      while (!this.atEnd() && !this.isOp(";") && !this.isOp("}")) this.next();
      if (this.isOp(";")) this.next();
      return;
    }
    if (this.isWord("if")) {
      this.next();
      this.expectOp("(");
      let depth = 1;
      while (depth > 0) {
        if (this.atEnd()) throw new Error("unbalanced parentheses");
        const t = this.next();
        if (t.t === "op" && t.v === "(") depth++;
        if (t.t === "op" && t.v === ")") depth--;
      }
      this.skipBlockOrStatement();
      if (this.isWord("else")) {
        this.next();
        this.skipBlockOrStatement();
      }
      return;
    }
    throw new Error(`unsupported statement at ${JSON.stringify(this.peek())}`);
  }
}

/** Parses an NCalc formula (Interpreter 0) */
export function parseNcalc(src: string, ctx: FormulaParseContext): DashExpr {
  const p = new Parser(tokenize(src, false), false, ctx);
  const e = p.expr();
  if (!p.atEnd()) throw new Error("trailing input");
  return e;
}

/** Parses the JavaScript subset (Interpreter 1): an if / else-if / return chain, or a bare `return` */
export function parseJsSubset(src: string, ctx: FormulaParseContext): DashExpr {
  const p = new Parser(tokenize(src, true), true, ctx);
  const e = p.statements(["0"], false);
  if (!p.atEnd()) throw new Error("trailing input");
  return e;
}

/** Parses a binding formula in its interpreter (SimHub's `Interpreter`: 1 = JavaScript, else NCalc) */
export function parseFormula(src: string, interpreter: number, ctx: FormulaParseContext): DashExpr {
  return interpreter === 1 ? parseJsSubset(src, ctx) : parseNcalc(src, ctx);
}

/** Every property an expression reads */
export function exprProps(e: DashExpr, out: Set<string> = new Set()): Set<string> {
  if (e[0] === "p") out.add(e[1]);
  for (const x of e.slice(1)) if (Array.isArray(x)) exprProps(x as DashExpr, out);
  return out;
}

/**
 * Folds the parts of an expression that are known at bake time: properties `constants` gives a value for, and the
 * operators and `if`s over them. Used for SimHub's game name (a dash asks which game it is reading to pick a
 * property; the game is always this one)
 */
export function foldConstants(e: DashExpr, constants: Readonly<Record<string, string | number | boolean>>): DashExpr {
  const lit = (v: string | number | boolean): DashExpr => (typeof v === "string" ? ["s", v] : typeof v === "number" ? ["n", v] : ["b", v]);
  const value = (x: DashExpr): string | number | boolean | null | undefined =>
    x[0] === "n" || x[0] === "s" || x[0] === "b" ? x[1] : x[0] === "0" ? null : undefined;
  switch (e[0]) {
    case "p":
      return e[1] in constants ? lit(constants[e[1]]) : e;
    case "op": {
      const a = foldConstants(e[2], constants);
      const b = foldConstants(e[3], constants);
      const va = value(a);
      const vb = value(b);
      if (e[1] === "and" || e[1] === "or") {
        if (typeof va === "boolean") return e[1] === "and" ? (va ? b : ["b", false]) : va ? ["b", true] : b;
        if (typeof vb === "boolean" && vb === (e[1] === "or")) return ["b", vb];
        if (typeof vb === "boolean") return a;
      }
      if ((e[1] === "==" || e[1] === "!=") && va !== undefined && vb !== undefined && typeof va === typeof vb) {
        return ["b", (va === vb) === (e[1] === "==")];
      }
      return ["op", e[1], a, b];
    }
    case "!": {
      const a = foldConstants(e[1], constants);
      const v = value(a);
      return typeof v === "boolean" ? ["b", !v] : ["!", a];
    }
    case "neg":
      return ["neg", foldConstants(e[1], constants)];
    case "?": {
      const c = foldConstants(e[1], constants);
      const v = value(c);
      if (typeof v === "boolean") return foldConstants(v ? e[2] : e[3], constants);
      return ["?", c, foldConstants(e[2], constants), foldConstants(e[3], constants)];
    }
    case "f": {
      const [, name, ...args] = e;
      if (name === "isnull" && args.length === 2) {
        const a = foldConstants(args[0], constants);
        const v = value(a);
        if (v !== undefined && v !== null) return a;
        return ["f", "isnull", a, foldConstants(args[1], constants)];
      }
      return ["f", name, ...args.map((a) => foldConstants(a, constants))];
    }
    case "chg":
      return ["chg", e[1], e[2], foldConstants(e[3], constants)];
    default:
      return e;
  }
}
