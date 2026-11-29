import ts from 'typescript';

import type { IExportLineRange } from '../binding-coverage/index.js';
import { createSourceLocator } from '../source-location/index.js';

import type { IExportInventory } from './types.js';

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind): boolean =>
  ts.canHaveModifiers(node) &&
  ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) === true;

/** Creates a syntax-only program without library files, import resolution, or type checking. */
const hasSyntaxError = (source: ts.SourceFile, text: string): boolean => {
  const host: ts.CompilerHost = {
    fileExists: (name) => name === source.fileName,
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => '/lib.d.ts',
    getDirectories: () => [],
    getNewLine: () => '\n',
    getSourceFile: (name) => (name === source.fileName ? source : undefined),
    readFile: (name) => (name === source.fileName ? text : undefined),
    useCaseSensitiveFileNames: () => true,
    writeFile: () => undefined,
  };
  const program = ts.createProgram({
    host,
    options: {
      allowJs: true,
      jsx: ts.JsxEmit.Preserve,
      module: ts.ModuleKind.ESNext,
      noLib: true,
      noResolve: true,
      target: ts.ScriptTarget.ES2023,
    },
    rootNames: [source.fileName],
  });
  return program
    .getSyntacticDiagnostics(source)
    .some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
};

/** Walks nested binding patterns without consuming stack space for each nesting level. */
const visitBindingNames = (name: ts.BindingName, visit: (name: string) => void): void => {
  const pending = [name];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (ts.isIdentifier(current)) visit(current.text);
    else
      for (const element of current.elements) {
        if (ts.isBindingElement(element)) pending.push(element.name);
      }
  }
};

/** Indexes same-file runtime declarations so local export aliases can resolve without type checking. */
const collectLocalDeclarations = (source: ts.SourceFile) => {
  const declarations = new Map<string, ts.Statement | null>();
  const typeOnlyNames = new Set<string>();
  const addLocalName = (
    name: string,
    isTypeOnly: boolean,
    statement: ts.Statement | null,
  ): void => {
    if (isTypeOnly) typeOnlyNames.add(name);
    // imports and multiple runtime declarations have no unique same-file declaration
    else declarations.set(name, declarations.has(name) ? null : statement);
  };
  for (const statement of source.statements) {
    const isTypeOnly =
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      hasModifier(statement, ts.SyntaxKind.DeclareKeyword) ||
      (ts.isFunctionDeclaration(statement) && statement.body === undefined);
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        visitBindingNames(declaration.name, (name) => addLocalName(name, isTypeOnly, statement));
      }
    } else if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      ts.isFunctionDeclaration(statement) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)
    ) {
      if (statement.name && ts.isIdentifier(statement.name))
        addLocalName(statement.name.text, isTypeOnly, statement);
    }
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (clause?.name) addLocalName(clause.name.text, clause.isTypeOnly, null);
      if (clause?.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings))
          addLocalName(clause.namedBindings.name.text, clause.isTypeOnly, null);
        else
          for (const element of clause.namedBindings.elements)
            addLocalName(element.name.text, clause.isTypeOnly || element.isTypeOnly, null);
      }
    } else if (ts.isImportEqualsDeclaration(statement)) {
      addLocalName(statement.name.text, statement.isTypeOnly, null);
    }
  }
  for (const name of declarations.keys()) typeOnlyNames.delete(name);
  return { declarations, typeOnlyNames };
};

/** Retains runtime export locations and whether absence can be concluded from this file. */
const collectExportInventory = (path: string, bytes: Uint8Array): IExportInventory => {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true })
      .decode(bytes)
      .replace(/^\uFEFF/, '')
      .replace(/\r\n?/g, '\n');
  } catch {
    return { kind: 'not-checked', reason: 'unparseable-source' };
  }
  if (text.includes('\0')) return { kind: 'not-checked', reason: 'unparseable-source' };
  const kind = path.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : path.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : /\.(?:js|mjs)$/.test(path)
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.ES2023, true, kind);
  if (hasSyntaxError(source, text)) return { kind: 'not-checked', reason: 'unparseable-source' };
  const { declarations, typeOnlyNames } = collectLocalDeclarations(source);
  const locator = createSourceLocator(text);
  const ranges = new Map<string, IExportLineRange>();
  let complete = true;
  const addExport = (name: string, declaration: ts.Statement): void => {
    const { start, end } = locator.locateRange(
      declaration.getStart(source),
      declaration.getEnd() - 1,
    );
    const present = ranges.get(name);
    ranges.set(name, {
      startLine: Math.min(present?.startLine ?? start.line, start.line),
      endLine: Math.max(present?.endLine ?? end.line, end.line),
    });
  };
  for (const statement of source.statements) {
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      hasModifier(statement, ts.SyntaxKind.DeclareKeyword)
    )
      continue;
    if (ts.isExportAssignment(statement)) {
      if (statement.isExportEquals) complete = false;
      else if (
        !ts.isIdentifier(statement.expression) ||
        !typeOnlyNames.has(statement.expression.text)
      )
        addExport('default', statement);
      continue;
    }
    if (hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
      addExport('default', statement);
      continue;
    }
    if (ts.isExportDeclaration(statement)) {
      if (statement.isTypeOnly) continue;
      const clause = statement.exportClause;
      if (clause === undefined) complete = false;
      else if (ts.isNamespaceExport(clause)) addExport(clause.name.text, statement);
      else
        for (const element of clause.elements) {
          const localName = element.propertyName?.text ?? element.name.text;
          if (
            !element.isTypeOnly &&
            (statement.moduleSpecifier !== undefined || !typeOnlyNames.has(localName))
          ) {
            const declaration =
              statement.moduleSpecifier === undefined ? declarations.get(localName) : undefined;
            addExport(element.name.text, declaration ?? statement);
          }
        }
      continue;
    }
    if (!hasModifier(statement, ts.SyntaxKind.ExportKeyword)) continue;
    if (ts.isImportEqualsDeclaration(statement)) {
      if (!statement.isTypeOnly) complete = false;
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) addExport(declaration.name.text, statement);
        else complete = false;
      }
    } else if (
      (ts.isFunctionDeclaration(statement) && statement.body !== undefined) ||
      ts.isClassDeclaration(statement) ||
      ts.isEnumDeclaration(statement) ||
      ts.isModuleDeclaration(statement)
    ) {
      if (statement.name && ts.isIdentifier(statement.name))
        addExport(statement.name.text, statement);
    }
  }
  // CommonJS aliases, helpers, deletes, and computed writes leave exports inconclusive.
  const pending: ts.Node[] = [source];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (ts.isIdentifier(node) && (node.text === 'module' || node.text === 'exports'))
      complete = false;
    ts.forEachChild(node, (child) => {
      pending.push(child);
    });
  }
  return { kind: 'parsed', ranges, complete };
};

/** Treats compiler stack exhaustion as an inconclusive parse without masking other failures. */
export const inventoryExports = (path: string, bytes: Uint8Array): IExportInventory => {
  try {
    return collectExportInventory(path, bytes);
  } catch (error) {
    if (error instanceof RangeError) return { kind: 'not-checked', reason: 'unparseable-source' };
    throw error;
  }
};
