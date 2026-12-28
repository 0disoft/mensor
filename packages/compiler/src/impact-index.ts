import ts from "@typescript/typescript6";
import {
  actionRegistryKey, type EvidenceSnapshot, type ImpactEdge, type ImpactIndex,
  type ImpactSymbol, type SourceRange, type SymbolRef,
} from "@0disoft/mensor-contract";
import { createContentDigest } from "./form-index.js";
import { resolveImport } from "./module-boundary-rule.js";
import { compareText, InputFailure } from "./paths.js";
import { maxSourceStructuralDepth, scriptKind, sourceFileSyntaxDiagnostics, sourceStructuralDepthExceeds } from "./typescript-source.js";

export function symbolId(ref: SymbolRef): string {
  return JSON.stringify([ref.file, ref.name]);
}

function moduleSymbols(file: string, text: string, files: ReadonlySet<string>): ImpactSymbol[] {
  if (sourceStructuralDepthExceeds(text, maxSourceStructuralDepth)) {
    throw new InputFailure("configuration", "impact.depth", "Source nesting limit exceeded.", file);
  }
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true, scriptKind(file));
  if (sourceFileSyntaxDiagnostics(source, text, file).some(d => d.category === ts.DiagnosticCategory.Error)) {
    throw new InputFailure("configuration", "impact.syntax", "Cannot index malformed source.", file);
  }
  function range(node: ts.Node): SourceRange {
    const point = (offset: number) => {
      const { line, character } = source.getLineAndCharacterOfPosition(offset);
      return { line, character };
    };
    return { start: point(node.getStart(source)), end: point(node.getEnd()) };
  }
  function imported(specifier: string, name: string): SymbolRef | undefined {
    try {
      const resolved = resolveImport(file, specifier, files);
      return resolved ? { file: resolved, name } : undefined;
    } catch (error) {
      if (error instanceof InputFailure) return undefined;
      throw error;
    }
  }

  const bindings = new Map<string, SymbolRef | undefined>();
  const declarations = new Map<string, ts.Node>();
  const aliases: { name: string; original: string; node: ts.Node; specifier?: string }[] = [];
  const moduleCode: ts.Node[] = [];
  const declare = (name: string, node: ts.Node) => {
    bindings.set(name, { file, name });
    declarations.set(name, node);
  };
  function unresolvedBinding(name: ts.BindingName): void {
    if (ts.isIdentifier(name)) bindings.set(name.text, undefined);
    else for (const element of name.elements) {
      if (ts.isBindingElement(element)) unresolvedBinding(element.name);
    }
  }
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const clause = statement.importClause;
      if (!clause) { moduleCode.push(statement); continue; }
      if (clause.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier.text;
      if (clause.name) bindings.set(clause.name.text, imported(specifier, "default"));
      const named = clause.namedBindings;
      if (named && ts.isNamedImports(named)) {
        for (const item of named.elements) {
          if (!item.isTypeOnly) bindings.set(item.name.text, imported(specifier, item.propertyName?.text ?? item.name.text));
        }
      } else if (named) bindings.set(named.name.text, imported(specifier, "*"));
    } else if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const specifier = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text : undefined;
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const item of statement.exportClause.elements) {
          if (!item.isTypeOnly) aliases.push({
            name: item.name.text, original: item.propertyName?.text ?? item.name.text,
            node: item, ...(specifier ? { specifier } : {}),
          });
        }
      } else moduleCode.push(statement);
    } else if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      if (statement.name) declare(statement.name.text, statement);
      if (statement.modifiers?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) declare("default", statement);
    } else if (ts.isVariableStatement(statement)) {
      for (const d of statement.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) declare(d.name.text, d);
        else {
          // A destructured namespace or require result can be picked dynamically.
          // Keep its consumers in the uncertain set even if this binding is unchanged.
          unresolvedBinding(d.name);
          moduleCode.push(d);
        }
      }
    } else if (ts.isExportAssignment(statement)) declare("default", statement);
    else if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) moduleCode.push(statement);
  }

  const result = new Map<string, ImpactSymbol>();
  for (const [name, declaration] of declarations) {
    const dependencies: ImpactEdge[] = [];
    let unknown = false;
    const shadowed = new Set<string>();
    function visit(node: ts.Node): void {
      if (ts.isTypeNode(node)) return;
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))) unknown = true;
      if (ts.isIdentifier(node) && bindings.has(node.text)) {
        const parent = node.parent;
        if (ts.isParameter(parent) || ts.isBindingElement(parent) ||
            (ts.isVariableDeclaration(parent) && parent.name === node && parent !== declaration)) {
          shadowed.add(node.text);
        }
        if ((ts.isPropertyAccessExpression(parent) && parent.name === node) ||
            (ts.isPropertyAssignment(parent) && parent.name === node) ||
            (ts.isDeclarationStatement(parent) && parent.name === node) ||
            (ts.isVariableDeclaration(parent) && parent.name === node)) return;
        const target = bindings.get(node.text);
        if (!target) unknown = true;
        else if (target.file !== file || target.name !== name) {
          const direct = ts.isCallExpression(parent) && parent.expression === node && !parent.questionDotToken;
          dependencies.push({ ...target, range: range(node), indirect: !direct || target.name === "*" || shadowed.has(node.text) });
        }
      }
      node.forEachChild(visit);
    }
    visit(declaration);
    result.set(name, {
      file, name, range: range(declaration), digest: createContentDigest(declaration.getText(source)),
      unknown, dependencies,
    });
  }
  for (const alias of aliases) {
    const ref = alias.specifier ? imported(alias.specifier, alias.original) : bindings.get(alias.original);
    if (ref?.file === file && ref.name === alias.name) continue;
    result.set(alias.name, {
      file, name: alias.name, range: range(alias.node), digest: createContentDigest(alias.node.getText(source)),
      unknown: !ref, dependencies: ref ? [{ ...ref, range: range(alias.node), indirect: false }] : [],
    });
  }
  if (moduleCode.length) {
    result.set("@module", {
      file, name: "@module", range: range(moduleCode[0]!),
      digest: createContentDigest(JSON.stringify(moduleCode.map(n => n.getText(source)))),
      unknown: true, dependencies: [],
    });
  }
  return [...result.values()];
}

export async function buildImpactIndex(snapshot: EvidenceSnapshot, files: ReadonlySet<string>,
  read: (file: string) => Promise<string>): Promise<ImpactIndex> {
  const symbols = new Map<string, ImpactSymbol>();
  let edges = 0;
  for (const file of [...files].sort(compareText)) {
    if (!/\.[cm]?[jt]sx?$/iu.test(file) || /\.d\.[cm]?ts$/iu.test(file)) continue;
    for (const symbol of moduleSymbols(file, await read(file), files)) {
      edges += symbol.dependencies.length;
      if (symbols.size >= 50000 || edges > 100000 || symbol.dependencies.length > 10000) {
        throw new InputFailure("configuration", "impact.limit", "Impact graph exceeds the symbol or edge limit.", file);
      }
      symbols.set(symbolId(symbol), symbol);
    }
  }
  const targets = new Map(snapshot.targets.map(t => [actionRegistryKey(t.key), t]));
  for (const action of snapshot.report.actions) {
    const target = targets.get(actionRegistryKey(action.key))!;
    const ref = { file: action.handler.file, name: target.handlerExport };
    if (!symbols.has(symbolId(ref))) {
      if (symbols.size >= 50000) throw new InputFailure("configuration", "impact.limit", "Too many impact symbols.");
      // A failed export check or an unsupported module format still needs
      // an endpoint for review. Do not silently discard the affected action.
      symbols.set(symbolId(ref), {
        ...ref, range: action.handler.range, digest: action.handler.contentDigest, unknown: true, dependencies: [],
      });
    }
  }
  return { schemaVersion: 1, snapshot, symbols: [...symbols.values()].sort((a,b) => compareText(symbolId(a),symbolId(b))) };
}
