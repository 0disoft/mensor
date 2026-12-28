import * as path from "node:path";
import type { LinkedRoute, RouteScope, ContentDigest, SourceRange } from "@0disoft/mensor-contract";
import ts from "@typescript/typescript6";

const maxSourceStructuralDepth = 1_024;
export class HonoRouteIndexError extends Error {
  public constructor(
    public readonly code: string,
    message: string,
    public readonly file?: string,
  ) {
    super(message);
    this.name = "HonoRouteIndexError";
  }
}

export function extractRouteFacts(
  file: string,
  sourceText: string,
  digest: `sha256:${string}`,
  scope: RouteScope,
): readonly LinkedRoute[] {
  if (sourceStructuralDepthExceeds(sourceText, maxSourceStructuralDepth)) {
    throw new HonoRouteIndexError(
      "route_indexer.source_too_deep",
      `Route source structural depth exceeds ${maxSourceStructuralDepth}.`,
      file,
    );
  }
  const sourceFile = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.ES2022,
    true,
    scriptKind(file),
  );
  const diagnostics = sourceFileSyntaxDiagnostics(sourceFile, sourceText, file)
    .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  if (diagnostics.length > 0) {
    throw new HonoRouteIndexError(
      "route_indexer.source_syntax_invalid",
      "Route source contains syntax errors and cannot be indexed.",
      file,
    );
  }

  const imports = indexImports(sourceFile);
  if (scope.kind === "node") return nodeRoutes(sourceFile, scope, digest, imports);
  const receivers = new Set([scope.receiver]);
  const routes: LinkedRoute[] = [];
  const nodes: ts.Node[] = [sourceFile];
  while (nodes.length > 0) {
    const node = nodes.pop();
    if (node === undefined) {
      continue;
    }
    if (ts.isCallExpression(node)) {
      const route = routeCall(node, sourceFile, file, digest, receivers, imports);
      if (route !== undefined) {
        routes.push(route);
      }
    }
    node.forEachChild((child) => {
      nodes.push(child);
    });
  }
  return routes;
}

function routeCall(
  call: ts.CallExpression,
  sourceFile: ts.SourceFile,
  file: string,
  digest: `sha256:${string}`,
  receivers: ReadonlySet<string>,
  imports: ImportIndex,
): LinkedRoute | undefined {
  if (
    !ts.isPropertyAccessExpression(call.expression) ||
    receiverState(call.expression.expression, receivers) === "none"
  ) {
    return undefined;
  }
  const state = receiverState(call.expression.expression, receivers);
  const methodText = call.expression.name.text;
  if (
    state === "unsupported" ||
    call.questionDotToken !== undefined ||
    call.expression.questionDotToken !== undefined ||
    ["all", "on", "route"].includes(methodText)
  ) {
    throw new HonoRouteIndexError(
      "route_indexer.composed_receiver_unsupported",
      "Selected Hono receivers may use only direct or chained static get and post calls.",
      file,
    );
  }
  if (methodText !== "get" && methodText !== "post") {
    return undefined;
  }
  const pathArgument = call.arguments[0];
  if (
    pathArgument === undefined ||
    (!ts.isStringLiteral(pathArgument) && !ts.isNoSubstitutionTemplateLiteral(pathArgument))
  ) {
    throw new HonoRouteIndexError(
      "route_indexer.dynamic_path_unsupported",
      `Hono ${methodText.toUpperCase()} route on a selected receiver must use one static string path.`,
      file,
    );
  }
  if (!/^\/[^?#]*$/u.test(pathArgument.text)) {
    throw new HonoRouteIndexError(
      "route_indexer.path_invalid",
      `Hono route path ${JSON.stringify(pathArgument.text)} must be one static absolute path without query or fragment syntax.`,
      file,
    );
  }
  const start = sourceFile.getLineAndCharacterOfPosition(call.expression.getStart(sourceFile));
  const end = sourceFile.getLineAndCharacterOfPosition(call.getEnd());
  let unconditional = true;
  for (let node: ts.Node = call; node.parent; node = node.parent) {
    const parent = node.parent;
    if (ts.isIfStatement(parent) || ts.isConditionalExpression(parent) || ts.isBinaryExpression(parent) ||
        ts.isSwitchStatement(parent) || ts.isIterationStatement(parent, false) || ts.isTryStatement(parent)) {
      unconditional = false;
    }
  }
  const target = unconditional && call.arguments.length === 2 ? directTarget(sourceFile, imports, call.arguments[1]) : null;
  return {
    method: methodText === "get" ? "GET" : "POST",
    path: pathArgument.text,
    receiver: [...receivers][0]!, target, reason: target ? null : "no-single-direct-import",
    source: {
      file,
      contentDigest: digest,
      range: {
        start: { line: start.line, character: start.character },
        end: { line: end.line, character: end.character },
      },
    },
  };
}

function receiverState(
  expression: ts.Expression,
  receivers: ReadonlySet<string>,
): "none" | "selected" | "unsupported" {
  if (ts.isIdentifier(expression)) {
    return receivers.has(expression.text) ? "selected" : "none";
  }
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) {
    return "none";
  }
  const parentState = receiverState(expression.expression.expression, receivers);
  if (parentState === "none" || parentState === "unsupported") {
    return parentState;
  }
  const method = expression.expression.name.text;
  const routePath = expression.arguments[0];
  return (
    (method === "get" || method === "post") &&
    expression.questionDotToken === undefined &&
    expression.expression.questionDotToken === undefined &&
    routePath !== undefined &&
    (ts.isStringLiteral(routePath) || ts.isNoSubstitutionTemplateLiteral(routePath)) &&
    /^\/[^?#]*$/u.test(routePath.text)
  ) ? "selected" : "unsupported";
}

function sourceStructuralDepthExceeds(sourceText: string, limit: number): boolean {
  const scanner = ts.createScanner(
    ts.ScriptTarget.ES2022,
    true,
    ts.LanguageVariant.JSX,
    sourceText,
  );
  let depth = 0;
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (
      token === ts.SyntaxKind.OpenBraceToken ||
      token === ts.SyntaxKind.OpenBracketToken ||
      token === ts.SyntaxKind.OpenParenToken
    ) {
      depth += 1;
      if (depth > limit) {
        return true;
      }
    } else if (
      token === ts.SyntaxKind.CloseBraceToken ||
      token === ts.SyntaxKind.CloseBracketToken ||
      token === ts.SyntaxKind.CloseParenToken
    ) {
      depth = Math.max(0, depth - 1);
    }
  }
  return false;
}

function sourceFileSyntaxDiagnostics(
  sourceFile: ts.SourceFile,
  sourceText: string,
  fileName: string,
): readonly ts.Diagnostic[] {
  const diagnostics = (sourceFile as ts.SourceFile & {
    readonly parseDiagnostics?: readonly ts.Diagnostic[];
  }).parseDiagnostics;
  if (diagnostics !== undefined) {
    return diagnostics;
  }
  return ts.transpileModule(sourceText, {
    compilerOptions: {
      allowJs: true,
      checkJs: false,
      jsx: ts.JsxEmit.Preserve,
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
    fileName,
    reportDiagnostics: true,
  }).diagnostics ?? [];
}

function scriptKind(fileName: string): ts.ScriptKind {
  const extension = path.extname(fileName).toLowerCase();
  if (extension === ".tsx") return ts.ScriptKind.TSX;
  if (extension === ".jsx") return ts.ScriptKind.JSX;
  if ([".js", ".mjs", ".cjs"].includes(extension)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function sourceRange(file: ts.SourceFile, node: ts.Node): SourceRange {
  const point = (offset: number) => {
    const { line, character } = file.getLineAndCharacterOfPosition(offset);
    return { line, character };
  };
  return { start: point(node.getStart(file)), end: point(node.getEnd()) };
}

type ImportIndex = ReturnType<typeof indexImports>;

function indexImports(file: ts.SourceFile) {
  const bindings = new Map<string, { name: string; specifier: string }>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.importClause?.isTypeOnly) continue;
    const imports = statement.importClause?.namedBindings;
    if (!imports || !ts.isNamedImports(imports)) continue;
    for (const item of imports.elements) {
      if (item.isTypeOnly) continue;
      if (bindings.has(item.name.text)) return null;
      bindings.set(item.name.text, {
        name: item.propertyName?.text ?? item.name.text, specifier: statement.moduleSpecifier.text,
      });
    }
  }
  // Keep shadowed imports in bindings so ambiguous multi-call callbacks still fail closed.
  const shadowed = new Set<string>();
  if (bindings.size) {
    const pending: ts.Node[] = [file];
    while (pending.length) {
      const node = pending.pop()!;
      if (ts.isIdentifier(node) && bindings.has(node.text)) {
        const parent = node.parent;
        if (ts.isParameter(parent) || ts.isVariableDeclaration(parent) || ts.isBindingElement(parent) ||
            ts.isClassDeclaration(parent) || ts.isFunctionDeclaration(parent) ||
            ts.isFunctionExpression(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) {
          shadowed.add(node.text);
        }
      }
      node.forEachChild(child => { pending.push(child); });
    }
  }
  return { bindings, shadowed };
}

// Accept one named import called directly in the callback's outer block.
// A nested branch, alias through a local variable or ambiguous binding has no proof.
function directTarget(file: ts.SourceFile, imports: ImportIndex, callback: ts.Expression | undefined, skipGuards = 0): LinkedRoute["target"] {
  if (!callback || (!ts.isFunctionExpression(callback) && !ts.isArrowFunction(callback))) return null;
  if (!imports || !imports.bindings.size) return null;
  const { bindings, shadowed } = imports;
  const body = callback.body;
  // The Node profile verifies the four dispatch statements separately.
  // GET renderer calls are not candidates for the POST target.
  const statements = ts.isBlock(body) ? body.statements.slice(skipGuards) : [];
  const expressions: ts.Expression[] = [];
  if (!ts.isBlock(body)) expressions.push(body);
  for (const statement of statements) {
    if ((ts.isExpressionStatement(statement) || ts.isReturnStatement(statement)) && statement.expression) {
      expressions.push(statement.expression);
    }
    if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break;
  }
  // A direct call does not prove uniqueness if a different branch, an
  // initializer or a short-circuit expression also calls a named import.
  const pending: ts.Node[] = ts.isBlock(body) ? [...statements] : [body];
  let importedCalls = 0;
  while (pending.length) {
    const node = pending.pop()!;
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && bindings.has(node.expression.text)) {
      if (++importedCalls > 1) return null;
    }
    node.forEachChild(child => { pending.push(child); });
  }
  const matches: NonNullable<LinkedRoute["target"]>[] = [];
  for (const expression of expressions) {
    const call = ts.isAwaitExpression(expression) ? expression.expression : expression;
    if (!ts.isCallExpression(call) || call.questionDotToken || !ts.isIdentifier(call.expression)) continue;
    const name = call.expression.text;
    const imported = bindings.get(name);
    if (!imported) continue;
    if (shadowed.has(name)) return null;
    matches.push({ ...imported, range: sourceRange(file, call) });
  }
  return matches.length === 1 ? matches[0]! : null;
}

// The Node profile deliberately recognizes only a returned request function
// with explicit pathname rejection, GET return and POST rejection guards.
function nodeRoutes(file: ts.SourceFile, scope: RouteScope, digest: ContentDigest, imports: ImportIndex): LinkedRoute[] {
  const routes: LinkedRoute[] = [];
  for (const fn of file.statements) {
    if (!ts.isFunctionDeclaration(fn) || !fn.body) continue;
    for (const statement of fn.body.statements) {
      if (!ts.isReturnStatement(statement) || !statement.expression ||
          !ts.isFunctionExpression(statement.expression)) continue;
      const cb = statement.expression;
      const parameter = cb.parameters[0]?.name;
      if (!parameter || !ts.isIdentifier(parameter) || parameter.text !== scope.receiver) continue;
      const [url, guard, get, post] = cb.body.statements;
      if (!url || !ts.isVariableStatement(url)) continue;
      const declaration = url.declarationList.declarations[0];
      if (!declaration || !ts.isIdentifier(declaration.name) || !declaration.initializer ||
          !ts.isNewExpression(declaration.initializer) || declaration.initializer.expression.getText(file) !== "URL" ||
          declaration.initializer.arguments?.[0]?.getText(file) !== scope.receiver + ".url") continue;
      function test(node: ts.Statement | undefined, property: string, operator: ts.SyntaxKind): string | undefined {
        if (!node || !ts.isIfStatement(node) || node.elseStatement || !ts.isBlock(node.thenStatement) ||
            !node.thenStatement.statements[0] || !ts.isReturnStatement(node.thenStatement.statements[0])) return;
        const expr = node.expression;
        if (ts.isBinaryExpression(expr) && expr.left.getText(file) === property &&
            expr.operatorToken.kind === operator && ts.isStringLiteral(expr.right)) return expr.right.text;
        return undefined;
      }
      const route = test(guard, declaration.name.text + ".pathname", ts.SyntaxKind.ExclamationEqualsEqualsToken);
      if (!route || !get || !post || test(get, scope.receiver + ".method", ts.SyntaxKind.EqualsEqualsEqualsToken) !== "GET" ||
          test(post, scope.receiver + ".method", ts.SyntaxKind.ExclamationEqualsEqualsToken) !== "POST") continue;
      for (const method of ["GET", "POST"] as const) {
        const target = method === "POST" ? directTarget(file, imports, cb, 4) : null;
        routes.push({
          method, path: route, receiver: scope.receiver, target, reason: target ? null : "no-single-direct-import",
          source: { file: scope.file, contentDigest: digest, range: sourceRange(file, method === "GET" ? get : post) },
        });
      }
    }
  }
  return routes;
}
