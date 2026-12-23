/**
 * Kapsamsız sorgu denetimi — çağrı grafiği üzerinden (yalnız ayrıştırma, tip denetimi yok).
 *
 * RLS açıkken kapsamı bildirmeden kurum tablosuna giden sorgu hata vermez, **0 satır**
 * döner: uç "çalışma bulunamadı" der, tarama hiçbir şey bulmaz. Dosyada
 * `enterTenantScope(` geçmesi yetmez; ilk sorgudan **önce** çalışması gerekir. Bu modül
 * her giriş noktasından (rota, sayfa, betik) başlayıp çağrıları izler ve kapsam
 * bildirilmeden ulaşılan kurum tablosu sorgularını listeler.
 *
 * `sql` parçalarındaki alt sorgular da sayılır (politikasız tabloyu kurum tablosuyla
 * süzen koşul). Değişken üzerinden çağrılan işlevler (`handlers[x]()`) ve sınıf
 * yöntemleri izlenmez.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export interface UnscopedQuery {
  table: string;
  /** Giriş noktasından sorguya giden çağrılar. */
  via: string[];
}

type Fn = { file: string; name: string; node: ts.FunctionLikeDeclaration };
type Ref = { file: string; name: string };
interface Module {
  source: ts.SourceFile;
  fns: Map<string, Fn>;
  imports: Map<string, Ref>;
}
type Env = Map<string, ts.FunctionLikeDeclaration | Ref>;
type State = { scoped: boolean };

const TABLE_METHODS = new Set(["from", "insert", "update", "delete", "innerJoin", "leftJoin", "rightJoin"]);
const isFn = (n: ts.Node | undefined): n is ts.FunctionLikeDeclaration => !!n && (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n));

export class ScopeFlow {
  private modules = new Map<string, Module | null>();
  private memo = new Map<string, UnscopedQuery[]>();

  /** @param tables şema değişkeni → veritabanı tablosu (yalnız RLS politikası olanlar) */
  constructor(private root: string, private tables: ReadonlyMap<string, string>) {}

  private resolve(from: string, spec: string): string | null {
    const base = spec.startsWith("@/") ? path.join(this.root, "src", spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
    if (!base) return null;
    return [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")].find((p) => /\.tsx?$/.test(p) && existsSync(p)) ?? null;
  }

  module(file: string): Module | null {
    if (this.modules.has(file)) return this.modules.get(file)!;
    if (!existsSync(file)) { this.modules.set(file, null); return null; }
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const m: Module = { source, fns: new Map(), imports: new Map() };
    this.modules.set(file, m);
    for (const st of source.statements) {
      if (ts.isFunctionDeclaration(st)) {
        const name = st.modifiers?.some((x) => x.kind === ts.SyntaxKind.DefaultKeyword) ? "default" : st.name?.text;
        if (name) m.fns.set(name, { file, name, node: st });
        if (st.name) m.fns.set(st.name.text, { file, name: st.name.text, node: st });
      } else if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && isFn(d.initializer)) m.fns.set(d.name.text, { file, name: d.name.text, node: d.initializer });
      } else if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause?.namedBindings) {
        const target = this.resolve(file, st.moduleSpecifier.text);
        const b = st.importClause.namedBindings;
        if (target && ts.isNamedImports(b)) for (const e of b.elements) m.imports.set(e.name.text, { file: target, name: (e.propertyName ?? e.name).text });
      }
    }
    return m;
  }

  private lookup(file: string, name: string, env: Env): Fn | null {
    const local = env.get(name);
    if (local) return "kind" in local ? { file, name, node: local } : this.exported(local);
    const m = this.module(file);
    const own = m?.fns.get(name);
    if (own) return own;
    const ref = m?.imports.get(name);
    return ref ? this.exported(ref) : null;
  }

  private exported(ref: Ref): Fn | null {
    return this.module(ref.file)?.fns.get(ref.name) ?? null;
  }

  private tablesIn(sqlText: string): string[] {
    return [...new Set(this.tables.values())].filter((t) => new RegExp(`\\b(from|join|into|update)\\s+"?${t}\\b`, "i").test(sqlText));
  }

  /** Giriş noktasından, kapsam bildirilmeden ulaşılan kurum tablosu sorguları. */
  from(file: string, name: string): UnscopedQuery[] {
    const fn = this.module(file)?.fns.get(name);
    return fn ? this.run(fn) : [];
  }

  /** Betiğin en üst düzeyindeki kod (işlev bildirimleri dışında). */
  fromTopLevel(file: string): UnscopedQuery[] {
    const m = this.module(file);
    if (!m) return [];
    const out: UnscopedQuery[] = [];
    const state: State = { scoped: false };
    for (const st of m.source.statements) if (!ts.isFunctionDeclaration(st) && !ts.isImportDeclaration(st)) this.walk(st, file, new Map(), state, out);
    return out;
  }

  private run(fn: Fn, env: Env = new Map()): UnscopedQuery[] {
    const key = `${fn.file}#${fn.name}#${fn.node.pos}`;
    const known = this.memo.get(key);
    if (known) return known;
    const out: UnscopedQuery[] = [];
    this.memo.set(key, out); // özyinelemede sonsuz döngüyü keser
    if (fn.node.body) this.walk(fn.node.body, fn.file, new Map(env), { scoped: false }, out);
    return out;
  }

  private walk(node: ts.Node, file: string, env: Env, state: State, out: UnscopedQuery[]): void {
    const go = (n: ts.Node | undefined, s: State = state) => { if (n) this.walk(n, file, env, s, out); };
    const label = (x: string) => `${path.relative(this.root, file)}:${ts.getLineAndCharacterOfPosition(node.getSourceFile(), node.getStart()).line + 1} ${x}`;
    const enter = (fn: Fn) => {
      if (state.scoped) return;
      for (const q of this.run(fn, "kind" in (env.get(fn.name) ?? {}) ? env : undefined)) if (!out.some((o) => o.table === q.table && o.via[0] === label(`${fn.name}()`))) out.push({ table: q.table, via: [label(`${fn.name}()`), ...q.via] });
    };

    if (isFn(node)) return; // gövde, çağrıldığı yerde izlenir
    if (ts.isVariableDeclaration(node)) {
      if (ts.isIdentifier(node.name) && isFn(node.initializer)) { env.set(node.name.text, node.initializer); return; }
      const spec = dynamicImport(node.initializer);
      const target = spec && this.resolve(file, spec);
      if (target && ts.isObjectBindingPattern(node.name)) {
        for (const e of node.name.elements) if (ts.isIdentifier(e.name)) env.set(e.name.text, { file: target, name: ((e.propertyName ?? e.name) as ts.Identifier).text });
        return;
      }
      go(node.initializer);
      return;
    }
    if (ts.isIfStatement(node)) {
      go(node.expression);
      const a = { ...state }, b = { ...state };
      go(node.thenStatement, a);
      go(node.elseStatement, b);
      // Dönen dal, devamında geçerli olan kapsamı etkilemez.
      state.scoped = exits(node.thenStatement) ? b.scoped : node.elseStatement && exits(node.elseStatement) ? a.scoped : a.scoped && b.scoped;
      return;
    }
    if (ts.isIterationStatement(node, false)) { ts.forEachChild(node, (c) => go(c, { ...state })); return; }
    if (ts.isTryStatement(node)) {
      const before = { ...state };
      go(node.tryBlock);
      if (node.catchClause) go(node.catchClause.block, before);
      go(node.finallyBlock, { ...state });
      return;
    }
    if (ts.isTaggedTemplateExpression(node) && node.tag.getText() === "sql" && !state.scoped) {
      for (const table of this.tablesIn(node.getText())) out.push({ table, via: [label(`sql(${table})`)] });
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
      if (ts.isPropertyAccessExpression(callee)) go(callee.expression);
      if (name === "enterTenantScope" || name === "enterMachineScope") { state.scoped = true; return; }
      const inner = name === "withTenantScope" ? { scoped: true } : state;
      if (!state.scoped) {
        if (ts.isPropertyAccessExpression(callee) && TABLE_METHODS.has(name) && node.arguments[0]) {
          const arg = node.arguments[0];
          const table = this.tables.get(ts.isIdentifier(arg) ? arg.text : ts.isPropertyAccessExpression(arg) ? arg.name.text : "");
          if (table) out.push({ table, via: [label(`${name}(${table})`)] });
        }
        if (name === "raw" && node.arguments[0]) for (const table of this.tablesIn(node.arguments[0].getText())) out.push({ table, via: [label(`raw(${table})`)] });
      }
      for (const a of node.arguments) {
        if (isFn(a)) { if (a.body) go(a.body, { ...inner }); }
        else if (ts.isIdentifier(a) && !inner.scoped) { const f = this.lookup(file, a.text, env); if (f) enter(f); }
        else go(a, inner);
      }
      if (ts.isIdentifier(callee)) { const f = this.lookup(file, name, env); if (f) enter(f); }
      else if (ts.isPropertyAccessExpression(callee)) {
        const spec = dynamicImport(callee.expression);
        const target = spec && this.resolve(file, spec);
        const f = target ? this.exported({ file: target, name }) : null;
        if (f) enter(f);
      }
      return;
    }
    ts.forEachChild(node, (c) => go(c));
  }
}

/** `await import("x")` → "x" (parantez içinde de). */
function dynamicImport(n: ts.Node | undefined): string | null {
  while (n && (ts.isParenthesizedExpression(n) || ts.isAwaitExpression(n))) n = n.expression;
  return n && ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && ts.isStringLiteral(n.arguments[0]) ? n.arguments[0].text : null;
}

function exits(n: ts.Statement): boolean {
  const last = ts.isBlock(n) ? n.statements[n.statements.length - 1] : n;
  return !!last && (ts.isReturnStatement(last) || ts.isThrowStatement(last) || ts.isContinueStatement(last) || ts.isBreakStatement(last));
}

/** `schema.ts` → şema değişkeni / tablo adı eşlemesi. */
export function schemaTables(root: string): Map<string, string> {
  const src = readFileSync(path.join(root, "src/db/schema.ts"), "utf8");
  return new Map([...src.matchAll(/export const (\w+)\s*=\s*pgTable\(\s*"(\w+)"/g)].map((m) => [m[1]!, m[2]!]));
}
