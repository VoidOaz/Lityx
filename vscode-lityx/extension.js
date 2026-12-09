const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const lityxCli = require('./cli/lityx-cli');

const DIAGNOSTIC_SOURCE = 'lityx';

const KNOWLEDGE_PACKS = lityxCli.KNOWLEDGE_PACKS || {};
const STD_MODULES = Object.keys(lityxCli.STDLIB_DOCS);

const ATTRIBUTE_ITEMS = [
  { name: 'packed', insert: 'packed', doc: 'Zero-padding hardware struct/union layout.' },
  { name: 'align', insert: 'align(${1:4096})', doc: 'Explicit byte alignment.' },
  { name: 'section', insert: 'section("${1:.text.boot}")', doc: 'Place symbol into named ELF/PE/Mach-O section.' },
  { name: 'inline', insert: 'inline', doc: 'Hint LLVM to aggressively inline function.' },
  { name: 'naked', insert: 'naked', doc: 'Omit compiler prologue/epilogue.' },
  { name: 'interrupt', insert: 'interrupt', doc: 'Hardware interrupt handler calling convention.' },
  { name: 'no_mangle', insert: 'no_mangle', doc: 'Export unmangled C ABI symbol.' },
];

function findLityxTomlRoot(filePath) {
  let dir = path.dirname(filePath);
  while (true) {
    if (fs.existsSync(path.join(dir, 'lityx.toml'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function computeDefaultExpectedPackage(document) {
  const filePath = document.uri.fsPath;
  const parsed = path.parse(filePath);
  const tomlRoot = findLityxTomlRoot(filePath);
  if (tomlRoot) {
    const rel = path.relative(tomlRoot, filePath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.slice(0, -parsed.ext.length).split(path.sep).filter(Boolean).join('.');
    }
  }
  return parsed.name;
}

function makeRangeAt(document, lineOneBased, colOneBased, length = 1) {
  const lineIdx = Math.max(0, Math.min(document.lineCount - 1, (lineOneBased || 1) - 1));
  const lineText = document.lineAt(lineIdx).text;
  const colIdx = Math.max(0, Math.min(lineText.length, (colOneBased || 1) - 1));
  const endIdx = Math.min(lineText.length, Math.max(colIdx + 1, colIdx + length));
  return new vscode.Range(lineIdx, colIdx, lineIdx, endIdx);
}

function collectImportMap(mod) {
  const map = new Map();
  if (!mod || !mod.imports) return map;
  for (const imp of mod.imports) {
    const joined = imp.path.join('.');
    const leaf = imp.path[imp.path.length - 1];
    const ns = imp.alias || leaf;
    map.set(ns, joined);
    const normPack = lityxCli.normalizeKnowledgePackName ? lityxCli.normalizeKnowledgePackName(joined) : null;
    if (joined === 'std.ai' || joined === 'ai' || normPack) {
      if (!map.has('trainer')) map.set('trainer', 'std.trainer');
    }
    if (joined === 'trainer' || joined === 'std.trainer') {
      map.set(ns, 'std.trainer');
    }
  }
  return map;
}

function validateLityxDocument(document, collection) {
  if (document.languageId !== 'lityx' && !document.fileName.endsWith('.lx')) {
    return;
  }

  const diagnostics = [];
  const src = document.getText();
  const fsPath = document.uri && document.uri.scheme === 'file' ? document.uri.fsPath : null;

  try {
    const tokens = lityxCli.tokenize(src);
    const mod = new lityxCli.Parser(tokens).parseModule();
    const semDiags = lityxCli.checkModule(mod, fsPath);
    for (const d of semDiags) {
      let range;
      if (d.code === 'E0212' && mod.packageLine) {
        const lineText = document.lineAt(Math.max(0, mod.packageLine - 1)).text;
        const pkgStr = mod.package.join('.');
        const idx = lineText.indexOf(pkgStr);
        range = idx >= 0
          ? new vscode.Range(mod.packageLine - 1, idx, mod.packageLine - 1, idx + pkgStr.length)
          : makeRangeAt(document, d.line, d.col, pkgStr.length);
      } else {
        range = makeRangeAt(document, d.line, d.col, 1);
      }
      const diag = new vscode.Diagnostic(
        range,
        d.message,
        vscode.DiagnosticSeverity.Error
      );
      diag.source = DIAGNOSTIC_SOURCE;
      diag.code = d.code;
      diagnostics.push(diag);
    }
  } catch (err) {
    const line = err.line || 1;
    const col = err.col || 1;
    const code = err.code || 'E0109';
    const msg = String(err.message || err).replace(/^E\d+\s*\(\d+:\d+\):\s*/, '');
    const diag = new vscode.Diagnostic(
      makeRangeAt(document, line, col, 1),
      msg,
      vscode.DiagnosticSeverity.Error
    );
    diag.source = DIAGNOSTIC_SOURCE;
    diag.code = code;
    diagnostics.push(diag);
  }

  collection.set(document.uri, diagnostics);
}

class LityxPackageQuickFixProvider {
  provideCodeActions(document, _range, context) {
    const actions = [];
    const expectedPkg = computeDefaultExpectedPackage(document);

    for (const diag of context.diagnostics) {
      if (diag.source !== DIAGNOSTIC_SOURCE) continue;

      if (diag.code === 'E0212') {
        const fix = new vscode.CodeAction(
          `Change package to '${expectedPkg}'`,
          vscode.CodeActionKind.QuickFix
        );
        fix.edit = new vscode.WorkspaceEdit();
        fix.edit.replace(document.uri, diag.range, expectedPkg);
        fix.diagnostics = [diag];
        fix.isPreferred = true;
        actions.push(fix);
      } else if (diag.code === 'E0104') {
        const fix = new vscode.CodeAction(
          `Insert 'package ${expectedPkg}'`,
          vscode.CodeActionKind.QuickFix
        );
        fix.edit = new vscode.WorkspaceEdit();
        fix.edit.insert(document.uri, new vscode.Position(0, 0), `package ${expectedPkg}\n\n`);
        fix.diagnostics = [diag];
        fix.isPreferred = true;
        actions.push(fix);
      }
    }

    return actions;
  }
}

class LityxCompletionItemProvider {
  provideCompletionItems(document, position) {
    const linePrefix = document.lineAt(position).text.slice(0, position.character);
    const items = [];

    // 1. Attribute completion: `@`
    if (/@[A-Za-z_0-9]*$/.test(linePrefix)) {
      for (const attr of ATTRIBUTE_ITEMS) {
        const item = new vscode.CompletionItem(`@${attr.name}`, vscode.CompletionItemKind.Property);
        item.insertText = new vscode.SnippetString(attr.insert);
        item.documentation = attr.doc;
        items.push(item);
      }
      return items;
    }

    // 2. Import path completion: `import std.`, `import std:`, or `import `
    const impMatch = linePrefix.match(/^\s*(?:import|from)\s+([A-Za-z0-9_.:]*)$/);
    if (impMatch) {
      const typed = impMatch[1];
      const hasStdColon = typed.startsWith('std:');
      const hasStdDot = typed.startsWith('std.');
      for (const m of STD_MODULES) {
        if (hasStdColon) continue;
        const label = m.startsWith('std.') && hasStdDot ? m.slice(4) : m;
        const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Module);
        item.detail = `Lityx Standard Library (${m})`;
        items.push(item);
      }
      for (const [pk, info] of Object.entries(KNOWLEDGE_PACKS)) {
        const desc = typeof info === 'string' ? info : (info.desc || '');
        const title = typeof info === 'string' ? pk : (info.title || pk);
        const label = (hasStdColon || hasStdDot) ? pk : `std:${pk}`;
        const item = new vscode.CompletionItem(label, vscode.CompletionItemKind.Module);
        item.detail = `LAI Knowledge Pack — ${title}`;
        item.documentation = desc;
        items.push(item);
        if (!hasStdColon && !hasStdDot) {
          const shortItem = new vscode.CompletionItem(pk, vscode.CompletionItemKind.Module);
          shortItem.detail = `LAI Knowledge Pack (std:${pk})`;
          shortItem.documentation = desc;
          items.push(shortItem);
        }
      }
      if (!hasStdDot) {
        const allLabel = hasStdColon ? 'aiall' : 'std:aiall';
        const allItem = new vscode.CompletionItem(allLabel, vscode.CompletionItemKind.Module);
        allItem.detail = 'LAI Meta-Pack — Enables all built-in AI knowledge libraries';
        items.push(allItem);
      }
      return items;
    }

    // Parse current module safely for namespace/symbol completion
    let parsedMod = null;
    try {
      parsedMod = new lityxCli.Parser(lityxCli.tokenize(document.getText())).parseModule();
    } catch {}

    // 3. Namespace member completion: `io.`, `math.`, `gfx.`, `trainer.`, etc.
    const dotMatch = linePrefix.match(/([A-Za-z_][A-Za-z0-9_]*)\.[A-Za-z0-9_]*$/);
    if (dotMatch) {
      const ns = dotMatch[1];
      const impMap = collectImportMap(parsedMod);
      const mapped = impMap.get(ns);
      const modPath = mapped && lityxCli.STDLIB_DOCS[mapped]
        ? mapped
        : (STD_MODULES.includes(`std.${ns}`) ? `std.${ns}` : null);
      if (modPath && lityxCli.STDLIB_DOCS[modPath]) {
        for (const [name, info] of Object.entries(lityxCli.STDLIB_DOCS[modPath])) {
          const isConst = name === name.toUpperCase();
          const kind = isConst
            ? vscode.CompletionItemKind.Constant
            : /^[A-Z]/.test(name)
              ? vscode.CompletionItemKind.Struct
              : vscode.CompletionItemKind.Function;
          const item = new vscode.CompletionItem(name, kind);
          item.detail = info.sig;
          item.documentation = info.doc;
          items.push(item);
        }
        return items;
      }
    }

    // 4. Static path completion: `Instant::` or `Enum::`
    const pathMatch = linePrefix.match(/([A-Za-z_][A-Za-z0-9_]*)::[A-Za-z0-9_]*$/);
    if (pathMatch) {
      const typeName = pathMatch[1];
      if (typeName === 'Instant') {
        const item = new vscode.CompletionItem('now', vscode.CompletionItemKind.Method);
        item.detail = 'func now() -> Instant';
        items.push(item);
      } else if (typeName === 'Vec2') {
        const item = new vscode.CompletionItem('new', vscode.CompletionItemKind.Method);
        item.detail = 'func new(x: f64, y: f64) -> Vec2';
        items.push(item);
      } else if (typeName === 'Rect') {
        const item = new vscode.CompletionItem('new', vscode.CompletionItemKind.Method);
        item.detail = 'func new(x: f64, y: f64, w: f64, h: f64) -> Rect';
        items.push(item);
      }
      if (parsedMod) {
        for (const it of parsedMod.items) {
          if (it.kind === 'Enum' && it.name === typeName) {
            for (const v of it.variants) {
              items.push(new vscode.CompletionItem(v.name, vscode.CompletionItemKind.EnumMember));
            }
          } else if (it.kind === 'Impl' && it.target === typeName) {
            for (const m of it.methods) {
              items.push(new vscode.CompletionItem(m.name, vscode.CompletionItemKind.Method));
            }
          }
        }
      }
      return items;
    }

    // 5. General completions: keywords, primitives, built-ins, document symbols
    for (const kw of lityxCli.KEYWORDS) {
      items.push(new vscode.CompletionItem(kw, vscode.CompletionItemKind.Keyword));
    }
    for (const ty of lityxCli.PRIMITIVES) {
      items.push(new vscode.CompletionItem(ty, vscode.CompletionItemKind.TypeParameter));
    }
    for (const fn of ['print', 'println', 'eprint']) {
      const info = lityxCli.STDLIB_DOCS['std.io'][fn];
      const item = new vscode.CompletionItem(fn, vscode.CompletionItemKind.Function);
      item.detail = `${info.sig} (requires import std.io)`;
      item.documentation = info.doc;
      items.push(item);
    }

    if (parsedMod) {
      for (const it of parsedMod.items) {
        if (it.kind === 'Func') {
          const item = new vscode.CompletionItem(it.name, vscode.CompletionItemKind.Function);
          item.detail = `func ${it.name}(${it.params.map((p) => p.name).join(', ')})`;
          items.push(item);
        } else if (it.kind === 'Struct' || it.kind === 'Union') {
          items.push(new vscode.CompletionItem(it.name, vscode.CompletionItemKind.Struct));
        } else if (it.kind === 'Enum') {
          items.push(new vscode.CompletionItem(it.name, vscode.CompletionItemKind.Enum));
        } else if (it.kind === 'Const') {
          items.push(new vscode.CompletionItem(it.name, vscode.CompletionItemKind.Constant));
        }
      }
    }

    return items;
  }
}

class LityxHoverProvider {
  provideHover(document, position) {
    const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)?/);
    if (!wordRange) return null;
    const word = document.getText(wordRange);

    let parsedMod = null;
    try {
      parsedMod = new lityxCli.Parser(lityxCli.tokenize(document.getText())).parseModule();
    } catch {}

    if (word.includes('.')) {
      const [ns, member] = word.split('.');
      const impMap = collectImportMap(parsedMod);
      const mapped = impMap.get(ns);
      const modPath = mapped && lityxCli.STDLIB_DOCS[mapped]
        ? mapped
        : (STD_MODULES.includes(`std.${ns}`) ? `std.${ns}` : null);
      if (modPath && lityxCli.STDLIB_DOCS[modPath] && lityxCli.STDLIB_DOCS[modPath][member]) {
        const info = lityxCli.STDLIB_DOCS[modPath][member];
        const md = new vscode.MarkdownString();
        md.appendCodeblock(info.sig, 'lityx');
        md.appendMarkdown(`\n${info.doc}`);
        return new vscode.Hover(md, wordRange);
      }
    }

    if (KNOWLEDGE_PACKS[word]) {
      const info = KNOWLEDGE_PACKS[word];
      const desc = typeof info === 'string' ? info : (info.desc || '');
      const title = typeof info === 'string' ? word : (info.title || word);
      const md = new vscode.MarkdownString();
      md.appendCodeblock(`import std:${word}`, 'lityx');
      md.appendMarkdown(`\n**${title}** — ${desc}`);
      return new vscode.Hover(md, wordRange);
    }

    if (lityxCli.STDLIB_DOCS['std.io'][word]) {
      const info = lityxCli.STDLIB_DOCS['std.io'][word];
      const md = new vscode.MarkdownString();
      md.appendCodeblock(info.sig, 'lityx');
      md.appendMarkdown(`\n${info.doc} *(requires ` + '`import std.io`' + `)*`);
      return new vscode.Hover(md, wordRange);
    }

    if (parsedMod) {
      for (const it of parsedMod.items) {
        if (it.kind === 'Func' && it.name === word) {
          const md = new vscode.MarkdownString();
          md.appendCodeblock(`func ${it.name}(${it.params.map((p) => p.name).join(', ')})`, 'lityx');
          return new vscode.Hover(md, wordRange);
        }
        if ((it.kind === 'Struct' || it.kind === 'Union') && it.name === word) {
          const fields = it.fields.map((f) => `    ${f.name}`).join('\n');
          const md = new vscode.MarkdownString();
          md.appendCodeblock(`${it.kind.toLowerCase()} ${it.name} {\n${fields}\n}`, 'lityx');
          return new vscode.Hover(md, wordRange);
        }
        if (it.kind === 'Enum' && it.name === word) {
          const vars = it.variants.map((v) => `    ${v.name}`).join(',\n');
          const md = new vscode.MarkdownString();
          md.appendCodeblock(`enum ${it.name} {\n${vars}\n}`, 'lityx');
          return new vscode.Hover(md, wordRange);
        }
      }
    }

    return null;
  }
}

class LityxDocumentSymbolProvider {
  provideDocumentSymbols(document) {
    const symbols = [];
    try {
      const mod = new lityxCli.Parser(lityxCli.tokenize(document.getText())).parseModule();
      for (const it of mod.items) {
        if (it.kind === 'Func') {
          const range = makeRangeAt(document, it.line, it.col, it.name.length);
          symbols.push(new vscode.DocumentSymbol(it.name, 'func', vscode.SymbolKind.Function, range, range));
        } else if (it.kind === 'Struct' || it.kind === 'Union') {
          const range = makeRangeAt(document, it.line, it.col, it.name.length);
          const sym = new vscode.DocumentSymbol(it.name, it.kind.toLowerCase(), vscode.SymbolKind.Struct, range, range);
          symbols.push(sym);
        } else if (it.kind === 'Enum') {
          const range = makeRangeAt(document, it.line, it.col, it.name.length);
          symbols.push(new vscode.DocumentSymbol(it.name, 'enum', vscode.SymbolKind.Enum, range, range));
        } else if (it.kind === 'Impl') {
          const range = makeRangeAt(document, it.line, it.col, it.target.length);
          const parent = new vscode.DocumentSymbol(`impl ${it.target}`, '', vscode.SymbolKind.Class, range, range);
          for (const m of it.methods) {
            const mr = makeRangeAt(document, m.line, m.col, m.name.length);
            parent.children.push(new vscode.DocumentSymbol(m.name, 'method', vscode.SymbolKind.Method, mr, mr));
          }
          symbols.push(parent);
        } else if (it.kind === 'Const') {
          const range = makeRangeAt(document, it.line, it.col, it.name.length);
          symbols.push(new vscode.DocumentSymbol(it.name, 'const', vscode.SymbolKind.Constant, range, range));
        } else if (it.kind === 'TypeAlias') {
          const range = makeRangeAt(document, it.line, it.col, it.name.length);
          symbols.push(new vscode.DocumentSymbol(it.name, 'type', vscode.SymbolKind.Interface, range, range));
        }
      }
    } catch {}
    return symbols;
  }
}

function runLityxCommand(subcommand) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('Open a .lx file to run Lityx.');
    return;
  }
  const filePath = editor.document.fileName;
  if (!filePath.endsWith('.lx')) {
    vscode.window.showErrorMessage('Lityx commands only apply to .lx source files.');
    return;
  }

  editor.document.save().then(() => {
    const config = vscode.workspace.getConfiguration('lityx');
    const binary = config.get('compilerPath', 'lityx');
    const terminal =
      vscode.window.terminals.find((t) => t.name === 'Lityx') ||
      vscode.window.createTerminal('Lityx');
    terminal.show(true);
    terminal.sendText(`${binary} ${subcommand} "${filePath}"`);
  });
}

function activate(context) {
  const binDir = path.join(context.extensionPath, 'bin');
  context.environmentVariableCollection.prepend('PATH', binDir + path.delimiter);
  context.environmentVariableCollection.replace('LITYX_NODE_BIN', process.execPath);

  const diagnostics = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
  context.subscriptions.push(diagnostics);

  for (const doc of vscode.workspace.textDocuments) {
    validateLityxDocument(doc, diagnostics);
  }

  const selector = { language: 'lityx' };

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => validateLityxDocument(doc, diagnostics)),
    vscode.workspace.onDidChangeTextDocument((ev) => validateLityxDocument(ev.document, diagnostics)),
    vscode.workspace.onDidSaveTextDocument((doc) => validateLityxDocument(doc, diagnostics)),
    vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.delete(doc.uri)),
    vscode.languages.registerCodeActionsProvider(
      selector,
      new LityxPackageQuickFixProvider(),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    ),
    vscode.languages.registerCompletionItemProvider(
      selector,
      new LityxCompletionItemProvider(),
      '.', ':', '@'
    ),
    vscode.languages.registerHoverProvider(selector, new LityxHoverProvider()),
    vscode.languages.registerDocumentSymbolProvider(selector, new LityxDocumentSymbolProvider()),
    vscode.commands.registerCommand('lityx.runFile', () => runLityxCommand('run')),
    vscode.commands.registerCommand('lityx.buildFile', () => runLityxCommand('build')),
    vscode.commands.registerCommand('lityx.checkFile', () => runLityxCommand('check')),
    vscode.commands.registerCommand('lityx.emitIr', () => runLityxCommand('emit-ir')),
    vscode.commands.registerCommand('lityx.runAi', async () => {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { 'Lityx AI Model': ['lai'] },
        openLabel: 'Chat with .lai Model',
      });
      if (!picked || picked.length === 0) return;
      const modelPath = picked[0].fsPath;
      const terminal =
        vscode.window.terminals.find((t) => t.name === 'Lityx') ||
        vscode.window.createTerminal('Lityx');
      terminal.show(true);
      terminal.sendText(`lx runai "${modelPath}"`);
    }),
    vscode.commands.registerCommand('lityx.showCommands', () => {
      const terminal =
        vscode.window.terminals.find((t) => t.name === 'Lityx') ||
        vscode.window.createTerminal('Lityx');
      terminal.show(true);
      terminal.sendText('lityx');
    }),
    vscode.commands.registerCommand('lityx.enableFileIcons', async () => {
      await vscode.workspace
        .getConfiguration('workbench')
        .update('iconTheme', 'lityx-icons', vscode.ConfigurationTarget.Global);
      vscode.window.showInformationMessage('Lityx Folder & .lx Icons enabled.');
    })
  );
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
  validateLityxDocument,
  LityxPackageQuickFixProvider,
  LityxCompletionItemProvider,
  LityxHoverProvider,
  LityxDocumentSymbolProvider,
};
