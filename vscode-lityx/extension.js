const path = require('path');
const vscode = require('vscode');

const DIAGNOSTIC_SOURCE = 'lityx';

function findLityxTomlRoot(filePath) {
  let dir = path.dirname(filePath);
  while (true) {
    if (require('fs').existsSync(path.join(dir, 'lityx.toml'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/**
 * Computes the expected package path for a .lx file:
 * - If lityx.toml exists: relative path from lityx.toml directory.
 * - Otherwise: allows `package <filename>` or `package <project_subfolders>.<filename>`
 *   matching trailing directories, without forcing parent OS folders like `Downloads.testler`.
 */
function checkPackageMatchesFile(document, actualPkg) {
  const filePath = document.uri.fsPath;
  const parsed = path.parse(filePath);
  const stem = parsed.name;
  const tomlRoot = findLityxTomlRoot(filePath);

  if (tomlRoot) {
    const rel = path.relative(tomlRoot, filePath);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
      const withoutExt = rel.slice(0, -parsed.ext.length);
      const expected = withoutExt.split(path.sep).filter(Boolean).join('.');
      return { valid: actualPkg === expected, expected };
    }
  }

  const actualParts = actualPkg.split('.');
  const dirParts = parsed.dir.split(path.sep).filter(Boolean);
  const fullChain = [...dirParts, stem];

  if (actualParts[actualParts.length - 1] !== stem || actualParts.length > fullChain.length) {
    return { valid: false, expected: stem };
  }

  const offset = fullChain.length - actualParts.length;
  for (let i = 0; i < actualParts.length; i++) {
    if (actualParts[i] !== fullChain[offset + i]) {
      return { valid: false, expected: stem };
    }
  }
  return { valid: true, expected: actualPkg };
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

function validateLityxDocument(document, collection) {
  if (document.languageId !== 'lityx' && !document.fileName.endsWith('.lx')) {
    return;
  }

  const diagnostics = [];
  const defaultPkg = computeDefaultExpectedPackage(document);
  const lineCount = document.lineCount;

  let firstCodeLineIdx = -1;
  let inBlockComment = false;

  for (let i = 0; i < lineCount; i++) {
    let text = document.lineAt(i).text;
    let trimmed = text.trim();

    if (inBlockComment) {
      const endIdx = trimmed.indexOf('*/');
      if (endIdx !== -1) {
        inBlockComment = false;
        trimmed = trimmed.slice(endIdx + 2).trim();
      } else {
        continue;
      }
    }

    while (trimmed.startsWith('/*')) {
      const endIdx = trimmed.indexOf('*/', 2);
      if (endIdx !== -1) {
        trimmed = trimmed.slice(endIdx + 2).trim();
      } else {
        inBlockComment = true;
        trimmed = '';
        break;
      }
    }

    if (!trimmed || trimmed.startsWith('//')) {
      continue;
    }

    firstCodeLineIdx = i;
    break;
  }

  if (firstCodeLineIdx === -1) {
    const range = new vscode.Range(0, 0, 0, 0);
    const diag = new vscode.Diagnostic(
      range,
      `Missing package declaration. Expected 'package ${defaultPkg}'.`,
      vscode.DiagnosticSeverity.Error
    );
    diag.source = DIAGNOSTIC_SOURCE;
    diag.code = 'E0104';
    diagnostics.push(diag);
  } else {
    const lineObj = document.lineAt(firstCodeLineIdx);
    const lineText = lineObj.text;
    const pkgMatch = lineText.match(
      /^\s*package\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\s*(?:\/\/.*)?$/
    );

    if (!pkgMatch) {
      const diag = new vscode.Diagnostic(
        lineObj.range,
        `First statement must be 'package ${defaultPkg}'.`,
        vscode.DiagnosticSeverity.Error
      );
      diag.source = DIAGNOSTIC_SOURCE;
      diag.code = 'E0104';
      diagnostics.push(diag);
    } else {
      const actualPkg = pkgMatch[1];
      const check = checkPackageMatchesFile(document, actualPkg);
      if (!check.valid) {
        const startCol = lineText.indexOf(actualPkg);
        const range = new vscode.Range(
          firstCodeLineIdx,
          startCol,
          firstCodeLineIdx,
          startCol + actualPkg.length
        );
        const diag = new vscode.Diagnostic(
          range,
          `Package '${actualPkg}' does not match file name/path. Expected 'package ${check.expected}'.`,
          vscode.DiagnosticSeverity.Error
        );
        diag.source = DIAGNOSTIC_SOURCE;
        diag.code = 'E0212';
        diagnostics.push(diag);
      }
    }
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

async function ensureLityxIconTheme(context) {
  const wbConfig = vscode.workspace.getConfiguration('workbench');
  const currentTheme = wbConfig.get('iconTheme');
  if (currentTheme === 'lityx-icons') {
    return;
  }
  const dismissed = context.globalState.get('lityx.iconPromptDismissed', false);
  if (dismissed) {
    return;
  }

  const choice = await vscode.window.showInformationMessage(
    "Lityx: Activate 'Lityx File Icons' so .lx files display the Lityx logo in Explorer?",
    'Activate Icons',
    "Don't Ask Again"
  );

  if (choice === 'Activate Icons') {
    await wbConfig.update('iconTheme', 'lityx-icons', vscode.ConfigurationTarget.Global);
  } else if (choice === "Don't Ask Again") {
    await context.globalState.update('lityx.iconPromptDismissed', true);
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
  // Automatically add bundled `lityx` and `lx` commands to every VS Code terminal PATH
  const binDir = path.join(context.extensionPath, 'bin');
  context.environmentVariableCollection.prepend('PATH', binDir + path.delimiter);
  context.environmentVariableCollection.replace('LITYX_NODE_BIN', process.execPath);

  const diagnostics = vscode.languages.createDiagnosticCollection(DIAGNOSTIC_SOURCE);
  context.subscriptions.push(diagnostics);

  for (const doc of vscode.workspace.textDocuments) {
    validateLityxDocument(doc, diagnostics);
  }

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((doc) => validateLityxDocument(doc, diagnostics)),
    vscode.workspace.onDidChangeTextDocument((ev) => validateLityxDocument(ev.document, diagnostics)),
    vscode.workspace.onDidSaveTextDocument((doc) => validateLityxDocument(doc, diagnostics)),
    vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.delete(doc.uri)),
    vscode.languages.registerCodeActionsProvider(
      { language: 'lityx', scheme: 'file' },
      new LityxPackageQuickFixProvider(),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    ),
    vscode.commands.registerCommand('lityx.runFile', () => runLityxCommand('run')),
    vscode.commands.registerCommand('lityx.buildFile', () => runLityxCommand('build')),
    vscode.commands.registerCommand('lityx.checkFile', () => runLityxCommand('check')),
    vscode.commands.registerCommand('lityx.emitIr', () => runLityxCommand('emit-ir')),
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
      vscode.window.showInformationMessage('Lityx File Icons enabled.');
    })
  );

  ensureLityxIconTheme(context);
}

function deactivate() {}

module.exports = { activate, deactivate };
