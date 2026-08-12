const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const output = vscode.window.createOutputChannel('R Markdown Stan');
const diagnostics = vscode.languages.createDiagnosticCollection('rmd-stan');
const TEMPORARY_DIRECTORY_PREFIX = 'rmd-stan-';
const STALE_TEMPORARY_DIRECTORY_AGE_MS = 24 * 60 * 60 * 1000;
const STAN_CHUNK_OPENER = /^\s*(`{3,}|~{3,})\s*(?:\{\s*stan\b[^}]*\}|stan\b.*)$/i;

const CHECK_SCRIPT = `args <- commandArgs(trailingOnly = TRUE)
if (length(args) != 1L) {
  stop("Expected exactly one path to a Stan source file", call. = FALSE)
}
if (!requireNamespace("rstan", quietly = TRUE)) {
  stop("R package 'rstan' is not installed in this R environment", call. = FALSE)
}
stan_file <- normalizePath(args[[1L]], winslash = "/", mustWork = TRUE)
options(warn = 1)
rstan::stan_model(file = stan_file, auto_write = FALSE, verbose = FALSE)
cat("RMD_STAN_CHECK_OK\\n")
`;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findStanChunk(document, cursorLine) {
  return findStanChunks(document).find(
    (chunk) => cursorLine >= chunk.openingLine && cursorLine <= chunk.closingLine
  );
}

function findStanChunks(document) {
  const chunks = [];
  for (let openingLine = 0; openingLine < document.lineCount; openingLine += 1) {
    const match = STAN_CHUNK_OPENER.exec(document.lineAt(openingLine).text);
    if (!match) continue;

    const closingFence = new RegExp(`^\\s*${escapeRegExp(match[1])}\\s*$`);
    for (let closingLine = openingLine + 1; closingLine < document.lineCount; closingLine += 1) {
      if (!closingFence.test(document.lineAt(closingLine).text)) continue;
      chunks.push({
        openingLine,
        sourceStartLine: openingLine + 1,
        closingLine,
        header: document.lineAt(openingLine).text
      });
      openingLine = closingLine;
      break;
    }
  }
  return chunks;
}

function outputVariableFromHeader(header) {
  const match = /\boutput\.var\s*=\s*(["'])(.*?)\1/.exec(header);
  return match?.[2].trim() || undefined;
}

async function outputVariableForChunk(chunk) {
  const configured = outputVariableFromHeader(chunk.header);
  if (configured) return configured;
  return vscode.window.showInputBox({
    title: 'Compile Stan chunk into R session',
    prompt: 'R object name for the compiled stanmodel (equivalent to knitr output.var)',
    placeHolder: 'stan_model',
    validateInput: (value) => value.trim() ? undefined : 'Enter an R object name.'
  });
}

function extractStanSource(document, chunk) {
  return document.getText(new vscode.Range(chunk.sourceStartLine, 0, chunk.closingLine, 0));
}

function stanErrorLines(log, stanFile) {
  const escapedPath = escapeRegExp(stanFile.replace(/\\/g, '/'));
  const normalized = log.replace(/\\/g, '/');
  const patterns = [
    new RegExp(`(?:${escapedPath}|model\\.stan)[^\\r\\n]*?line\\s+(\\d+)`, 'gi'),
    /(?:syntax|semantic) error[^\r\n]*?line\s+(\d+)/gi,
    /error in ['"][^'"]+['"], line\s+(\d+)/gi
  ];
  const lines = new Set();
  for (const pattern of patterns) {
    for (const match of normalized.matchAll(pattern)) lines.add(Number(match[1]));
  }
  return [...lines].filter((line) => Number.isInteger(line) && line > 0);
}

function setFailureDiagnostics(document, chunk, log, stanFile) {
  const sourceLineCount = Math.max(1, chunk.closingLine - chunk.sourceStartLine);
  const reportedLines = stanErrorLines(log, stanFile);
  const locations = reportedLines.length > 0 ? reportedLines : [1];
  const items = locations.map((stanLine) => {
    const offset = Math.min(Math.max(stanLine - 1, 0), sourceLineCount - 1);
    const documentLine = chunk.sourceStartLine + offset;
    const line = document.lineAt(documentLine);
    const range = new vscode.Range(documentLine, 0, documentLine, Math.max(1, line.text.length));
    return new vscode.Diagnostic(
      range,
      reportedLines.length > 0
        ? `RStan reported an error at Stan line ${stanLine}. See the R Markdown Stan output.`
        : 'RStan compilation failed. See the R Markdown Stan output.',
      vscode.DiagnosticSeverity.Error
    );
  });
  diagnostics.set(document.uri, items);
}

function runProcess(command, args, cwd) {
  return new Promise((resolve) => {
    let log = '';
    let settled = false;
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true });

    const append = (data) => {
      const text = data.toString();
      log += text;
      output.append(text);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      const message = `Unable to start ${command}: ${error.message}`;
      log += `${message}\n`;
      output.appendLine(message);
      resolve({ code: undefined, log, startError: error });
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      resolve({ code, log });
    });
  });
}

async function removeTemporaryDirectory(temporaryDirectory) {
  try {
    await fs.promises.rm(temporaryDirectory, { recursive: true, force: true });
  } catch (error) {
    output.appendLine(`Could not remove temporary directory ${temporaryDirectory}: ${error.message}`);
  }
}

async function cleanupStaleTemporaryDirectories() {
  const temporaryRoot = os.tmpdir();
  let entries;
  try {
    entries = await fs.promises.readdir(temporaryRoot, { withFileTypes: true });
  } catch (error) {
    output.appendLine(`Could not scan temporary directory ${temporaryRoot}: ${error.message}`);
    return;
  }

  const cutoff = Date.now() - STALE_TEMPORARY_DIRECTORY_AGE_MS;
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(TEMPORARY_DIRECTORY_PREFIX)) continue;

    const candidate = path.join(temporaryRoot, entry.name);
    try {
      const stat = await fs.promises.stat(candidate);
      if (stat.mtimeMs < cutoff) await removeTemporaryDirectory(candidate);
    } catch (error) {
      output.appendLine(`Could not inspect temporary directory ${candidate}: ${error.message}`);
    }
  }
}

async function checkCurrentChunk(targetUri, targetLine) {
  const activeEditor = vscode.window.activeTextEditor;
  if (!targetUri && !activeEditor) {
    vscode.window.showErrorMessage('Open an R Markdown document first.');
    return;
  }

  const document = targetUri
    ? await vscode.workspace.openTextDocument(targetUri)
    : activeEditor.document;
  if (document.languageId !== 'rmd') {
    vscode.window.showErrorMessage('The RStan chunk check is available only in R Markdown (.Rmd) documents.');
    return;
  }
  const line = Number.isInteger(targetLine) ? targetLine : activeEditor.selection.active.line;
  const chunk = findStanChunk(document, line);
  if (!chunk) {
    vscode.window.showErrorMessage('Place the cursor inside a Stan fenced code chunk.');
    return;
  }

  diagnostics.delete(document.uri);
  const temporaryDirectory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), TEMPORARY_DIRECTORY_PREFIX)
  );
  let keepTemporaryFiles = false;
  try {
    const stanFile = path.join(temporaryDirectory, 'model.stan');
    const checkScript = path.join(temporaryDirectory, 'temporary-check.R');
    await Promise.all([
      fs.promises.writeFile(stanFile, extractStanSource(document, chunk), 'utf8'),
      fs.promises.writeFile(checkScript, CHECK_SCRIPT, 'utf8')
    ]);

    const configuration = vscode.workspace.getConfiguration('rmdStan');
    keepTemporaryFiles = configuration.get('keepTemporaryFiles', false);
    const rscript = configuration.get('rscriptPath', 'Rscript').trim() || 'Rscript';
    const workspace = vscode.workspace.getWorkspaceFolder(document.uri);
    const cwd = workspace?.uri.fsPath || path.dirname(document.fileName);

    output.clear();
    output.show(true);
    output.appendLine(`Document: ${document.fileName}`);
    output.appendLine(`Stan chunk starts at line ${chunk.sourceStartLine + 1}`);
    output.appendLine(`Temporary Stan file: ${stanFile}`);
    output.appendLine(`Rscript: ${rscript}`);
    output.appendLine('');

    const result = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Compiling current Stan chunk with RStan',
        cancellable: false
      },
      () => runProcess(rscript, [checkScript, stanFile], cwd)
    );

    if (result.code === 0 && result.log.includes('RMD_STAN_CHECK_OK')) {
      vscode.window.showInformationMessage('RStan successfully compiled the current Stan chunk.');
    } else {
      setFailureDiagnostics(document, chunk, result.log, stanFile);
      const message = result.startError
        ? `Could not start ${rscript}. Configure rmdStan.rscriptPath.`
        : 'RStan compilation failed. See the R Markdown Stan output.';
      vscode.window.showErrorMessage(message);
    }
  } finally {
    if (!keepTemporaryFiles) {
      await removeTemporaryDirectory(temporaryDirectory);
    } else {
      output.appendLine(`Temporary files retained in: ${temporaryDirectory}`);
    }
  }
}

async function compileIntoSession(targetUri, targetLine) {
  const activeEditor = vscode.window.activeTextEditor;
  if (!targetUri && !activeEditor) {
    vscode.window.showErrorMessage('Open an R Markdown document first.');
    return;
  }

  const document = targetUri
    ? await vscode.workspace.openTextDocument(targetUri)
    : activeEditor.document;
  if (document.languageId !== 'rmd') {
    vscode.window.showErrorMessage('Compile into R Session is available only in R Markdown (.Rmd) documents.');
    return;
  }

  const line = Number.isInteger(targetLine) ? targetLine : activeEditor.selection.active.line;
  const chunk = findStanChunk(document, line);
  if (!chunk) {
    vscode.window.showErrorMessage('Place the cursor inside a Stan fenced code chunk.');
    return;
  }

  const outputVariable = await outputVariableForChunk(chunk);
  if (!outputVariable) return;

  const temporaryDirectory = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), TEMPORARY_DIRECTORY_PREFIX)
  );
  let sentToSession = false;
  try {
    const stanFile = path.join(temporaryDirectory, 'model.stan');
    const sessionScript = path.join(temporaryDirectory, 'compile-into-session.R');
    const temporaryDirectoryForR = temporaryDirectory.replace(/\\/g, '/');
    const stanFileForR = stanFile.replace(/\\/g, '/');
    const sessionScriptForR = sessionScript.replace(/\\/g, '/');
    const script = `local({
  temporary_directory <- ${JSON.stringify(temporaryDirectoryForR)}
  on.exit(unlink(temporary_directory, recursive = TRUE, force = TRUE), add = TRUE)
  stan_file <- normalizePath(${JSON.stringify(stanFileForR)}, winslash = "/", mustWork = TRUE)
  if (!requireNamespace("rstan", quietly = TRUE)) {
    stop("R package 'rstan' is not installed in this R session", call. = FALSE)
  }
  compiled_model <- rstan::stan_model(file = stan_file, auto_write = FALSE, verbose = FALSE)
  assign(${JSON.stringify(outputVariable)}, compiled_model, envir = .GlobalEnv)
  message(${JSON.stringify(`Compiled Stan model assigned to ${outputVariable}`)})
})
`;

    await Promise.all([
      fs.promises.writeFile(stanFile, extractStanSource(document, chunk), 'utf8'),
      fs.promises.writeFile(sessionScript, script, 'utf8')
    ]);

    const sourceCommand = `source(${JSON.stringify(sessionScriptForR)}, echo = FALSE)`;
    await vscode.commands.executeCommand('r.runSelection', sourceCommand);
    sentToSession = true;
    vscode.window.showInformationMessage(
      `Sent Stan compilation to the active R session; result will be assigned to ${outputVariable}.`
    );
  } finally {
    if (!sentToSession) await removeTemporaryDirectory(temporaryDirectory);
  }
}

class StanChunkCodeLensProvider {
  provideCodeLenses(document) {
    return findStanChunks(document).flatMap((chunk) => {
      const range = new vscode.Range(chunk.openingLine, 0, chunk.openingLine, 0);
      const checkLens = new vscode.CodeLens(range, {
        title: '$(check) Check with RStan',
        tooltip: 'Compile this Stan chunk with rstan::stan_model()',
        command: 'rmdStan.checkCurrentChunk',
        arguments: [document.uri, chunk.openingLine]
      });
      const outputVariable = outputVariableFromHeader(chunk.header);
      const compileLens = new vscode.CodeLens(checkLens.range, {
        title: outputVariable
          ? `$(play) Compile into R Session (${outputVariable})`
          : '$(play) Compile into R Session',
        tooltip: 'Compile this Stan chunk in the active R terminal and assign its stanmodel to output.var',
        command: 'rmdStan.compileIntoSession',
        arguments: [document.uri, chunk.openingLine]
      });
      return [checkLens, compileLens];
    });
  }
}

function activate(context) {
  void cleanupStaleTemporaryDirectories();
  context.subscriptions.push(
    output,
    diagnostics,
    vscode.commands.registerCommand('rmdStan.checkCurrentChunk', checkCurrentChunk),
    vscode.commands.registerCommand('rmdStan.compileIntoSession', compileIntoSession),
    vscode.languages.registerCodeLensProvider(
      { language: 'rmd' },
      new StanChunkCodeLensProvider()
    )
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
