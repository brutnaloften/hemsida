/**
 * A small evaluator for GitHub Actions `if:` expressions, for workflow tests that need to prove
 * how a condition behaves (bead hemsida-taop: the web-submission path must be inert while
 * `vars.SUBMISSION_WEB_BOT_LOGIN` is unset), not just that some text appears in the YAML.
 *
 * It follows GitHub's documented semantics for the subset the repository's job and step
 * conditions use (https://docs.github.com/en/actions/reference/workflows-and-actions/expressions):
 *
 *  - literals: `'single-quoted'` strings (`''` escapes a quote), numbers, `true`, `false`, `null`;
 *  - context access with `.name` and the object filter `.*` (`labels.*.name`); a missing property
 *    is `null`;
 *  - operators `!`, `==`, `!=`, `&&`, `||` and parentheses. `&&`/`||` return an operand, like
 *    JavaScript. `==` compares strings case-insensitively; operands of different types are both
 *    converted to numbers first (`null` and `''` become 0, `true` 1, other strings `Number(s)`,
 *    arrays and objects NaN), and NaN equals nothing;
 *  - functions `contains`, `startsWith`, `endsWith` (case-insensitive, as on GitHub).
 *
 * Status functions (`success()`, `always()`, ...) are deliberately unsupported: they depend on
 * run state a test does not have, so an expression using them throws instead of guessing.
 */

export type GhaValue = null | boolean | number | string | GhaValue[] | { [key: string]: GhaValue };
export type GhaContext = Record<string, GhaValue>;

type Token =
  | { kind: 'str'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'ident'; value: string }
  | { kind: 'op'; value: string };

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) {
      i++;
    } else if (c === "'") {
      let value = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new Error('unterminated string literal');
        if (src[i] === "'") {
          if (src[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += src[i];
        i++;
      }
      tokens.push({ kind: 'str', value });
    } else if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(?:\.[0-9]+)?/.exec(src.slice(i))!;
      tokens.push({ kind: 'num', value: Number(m[0]) });
      i += m[0].length;
    } else if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_-]*/.exec(src.slice(i))!;
      tokens.push({ kind: 'ident', value: m[0] });
      i += m[0].length;
    } else {
      const two = src.slice(i, i + 2);
      if (['==', '!=', '&&', '||'].includes(two)) {
        tokens.push({ kind: 'op', value: two });
        i += 2;
      } else if ('!().,*'.includes(c)) {
        tokens.push({ kind: 'op', value: c });
        i++;
      } else {
        throw new Error(`unsupported character in expression: ${c}`);
      }
    }
  }
  return tokens;
}

function truthy(v: GhaValue): boolean {
  if (v === null || v === false || v === '' || v === 0) return false;
  if (typeof v === 'number' && Number.isNaN(v)) return false;
  return true;
}

function toNumber(v: GhaValue): number {
  if (v === null) return 0;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') return v.trim() === '' ? 0 : Number(v);
  return NaN;
}

function looseEquals(a: GhaValue, b: GhaValue): boolean {
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase();
  const sameKind =
    (a === null && b === null) ||
    (typeof a === 'boolean' && typeof b === 'boolean') ||
    (typeof a === 'number' && typeof b === 'number');
  if (sameKind) return a === b;
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) return a === b;
  const na = toNumber(a);
  const nb = toNumber(b);
  return !Number.isNaN(na) && !Number.isNaN(nb) && na === nb;
}

function asString(v: GhaValue): string {
  if (v === null) return '';
  if (typeof v === 'object') return '';
  return String(v);
}

/** The object filter result is marked so a following `.name` maps over it. */
const FILTERED = Symbol('filtered');
type Filtered = GhaValue[] & { [FILTERED]?: true };

function member(target: GhaValue, name: string): GhaValue {
  if (Array.isArray(target) && (target as Filtered)[FILTERED]) {
    const mapped: Filtered = target
      .map((el) => member(el, name))
      .filter((el) => el !== null) as GhaValue[];
    mapped[FILTERED] = true;
    return mapped;
  }
  if (target !== null && typeof target === 'object' && !Array.isArray(target)) {
    return Object.hasOwn(target, name) ? target[name]! : null;
  }
  return null;
}

function filterAll(target: GhaValue): GhaValue {
  let out: Filtered;
  if (Array.isArray(target)) out = [...target];
  else if (target !== null && typeof target === 'object') out = Object.values(target);
  else out = [];
  out[FILTERED] = true;
  return out;
}

class Parser {
  private pos = 0;
  private readonly tokens: Token[];
  private readonly ctx: GhaContext;
  constructor(tokens: Token[], ctx: GhaContext) {
    this.tokens = tokens;
    this.ctx = ctx;
  }

  parse(): GhaValue {
    const v = this.or();
    if (this.pos !== this.tokens.length) throw new Error('unexpected trailing tokens');
    return v;
  }

  private peek(value: string): boolean {
    const t = this.tokens[this.pos];
    return t !== undefined && t.kind === 'op' && t.value === value;
  }

  private expect(value: string): void {
    if (!this.peek(value)) throw new Error(`expected "${value}"`);
    this.pos++;
  }

  private or(): GhaValue {
    let left = this.and();
    while (this.peek('||')) {
      this.pos++;
      const right = this.and();
      left = truthy(left) ? left : right;
    }
    return left;
  }

  private and(): GhaValue {
    let left = this.equality();
    while (this.peek('&&')) {
      this.pos++;
      const right = this.equality();
      left = truthy(left) ? right : left;
    }
    return left;
  }

  private equality(): GhaValue {
    let left = this.unary();
    while (this.peek('==') || this.peek('!=')) {
      const op = (this.tokens[this.pos++] as { value: string }).value;
      const right = this.unary();
      const eq = looseEquals(left, right);
      left = op === '==' ? eq : !eq;
    }
    return left;
  }

  private unary(): GhaValue {
    if (this.peek('!')) {
      this.pos++;
      return !truthy(this.unary());
    }
    return this.postfix();
  }

  private postfix(): GhaValue {
    let value = this.primary();
    while (this.peek('.')) {
      this.pos++;
      if (this.peek('*')) {
        this.pos++;
        value = filterAll(value);
        continue;
      }
      const t = this.tokens[this.pos++];
      if (!t || t.kind !== 'ident') throw new Error('expected a property name after "."');
      value = member(value, t.value);
    }
    return value;
  }

  private primary(): GhaValue {
    const t = this.tokens[this.pos++];
    if (!t) throw new Error('unexpected end of expression');
    if (t.kind === 'str' || t.kind === 'num') return t.value;
    if (t.kind === 'op' && t.value === '(') {
      const v = this.or();
      this.expect(')');
      return v;
    }
    if (t.kind === 'ident') {
      if (t.value === 'true') return true;
      if (t.value === 'false') return false;
      if (t.value === 'null') return null;
      if (this.peek('(')) return this.call(t.value);
      return Object.hasOwn(this.ctx, t.value) ? this.ctx[t.value]! : null;
    }
    throw new Error(`unexpected token "${t.value}"`);
  }

  private call(name: string): GhaValue {
    this.expect('(');
    const args: GhaValue[] = [];
    if (!this.peek(')')) {
      args.push(this.or());
      while (this.peek(',')) {
        this.pos++;
        args.push(this.or());
      }
    }
    this.expect(')');
    const [a = null, b = null] = args;
    switch (name) {
      case 'contains':
        if (Array.isArray(a)) return a.some((el) => looseEquals(el, b));
        return asString(a).toLowerCase().includes(asString(b).toLowerCase());
      case 'startsWith':
        return asString(a).toLowerCase().startsWith(asString(b).toLowerCase());
      case 'endsWith':
        return asString(a).toLowerCase().endsWith(asString(b).toLowerCase());
      default:
        throw new Error(`unsupported function in expression: ${name}()`);
    }
  }
}

/** Strips an optional `${{ ... }}` wrapper (GitHub accepts `if:` either way). */
function unwrap(expr: string): string {
  const m = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(expr);
  return m ? m[1]! : expr;
}

/** Evaluates an expression against a context (`github`, `vars`, ...). */
export function evaluateExpression(expr: string, ctx: GhaContext): GhaValue {
  return new Parser(tokenize(unwrap(expr)), ctx).parse();
}

/** Evaluates an `if:` condition to the boolean GitHub would act on. */
export function evaluateCondition(expr: string, ctx: GhaContext): boolean {
  return truthy(evaluateExpression(expr, ctx));
}
