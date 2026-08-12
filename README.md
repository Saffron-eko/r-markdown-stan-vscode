# R Markdown Stan Highlighter

Syntax highlighting and RStan compile checks for Stan code embedded in R Markdown. The grammar is enabled
only inside a Stan fenced code chunk, so R code and ordinary Markdown keep their
normal highlighting.

The extension depends on **R Syntax** (`REditorSupport.r-syntax`) for the `.Rmd`
language grammar. R Syntax identifies R and Stan chunk boundaries; this extension
provides the `source.stan` grammar used inside its Stan chunks. Ordinary `.md`
documents are not modified.

## Check the current chunk with RStan

The check command uses the same RStan installation and C++ toolchain that the
user's R Markdown workflow relies on. It does not require CmdStan.

Requirements:

- `Rscript` available on `PATH`, or configured with `rmdStan.rscriptPath`;
- the `rstan` package installed for that R installation;
- a working C++ toolchain for RStan, such as the matching RTools version on
  Windows.

Click **Check with RStan** above a Stan chunk, or place the cursor inside it and
run **R Markdown Stan: Check Current Chunk with RStan** from the Command Palette
or editor context menu. Each CodeLens targets its own chunk directly. Compilation
output appears in the **R Markdown Stan** Output channel, and recognized Stan line
numbers are mapped back to diagnostics in the `.Rmd` document.

The check uses this pipeline:

```text
current Stan chunk
  -> temporary model.stan
  -> temporary-check.R
  -> rstan::stan_model(file = stan_file)
```

Stan source is never interpolated into an R string. Both temporary file paths
are passed to `Rscript` as process arguments without invoking a shell. Temporary
files are deleted after the check unless `rmdStan.keepTemporaryFiles` is enabled.

This command is an editor-time check only. During a real render, knitr's built-in
Stan engine remains authoritative and creates the `stanmodel` named by the
chunk's `output.var` option in the render's R session.

## Compile into the active R session

Click **Compile into R Session** above a Stan chunk to compile it in the active
R terminal managed by the VS Code R extension. If the chunk has
`output.var="normal_model"`, the command assigns the compiled `stanmodel` to
`normal_model` in `.GlobalEnv`, so later R chunks run in that session can use it.
If `output.var` is absent, the extension asks for an object name.

The Stan source is written to a temporary `.stan` file. A temporary R script is
sent to the existing session with `r.runSelection`; it calls
`rstan::stan_model(file = stan_file)`, assigns the result, and removes its own
temporary directory with `on.exit()` on either success or R error. This command
does not create a second R session.

## Supported chunk forms

````markdown
```{stan}
parameters {
  real mu;
}
```

```{stan, output.var="fit"}
model {
  y ~ normal(mu, sigma);
}
```

````

The R Markdown grammar supplied by R Syntax determines the supported fence forms.

## Run locally

1. Open this folder in VS Code.
2. Press `F5` and choose **Run Extension** if VS Code asks for a configuration.
3. In the Extension Development Host, open `examples/example.Rmd` from the source checkout.
4. Run **Developer: Inspect Editor Tokens and Scopes** from the Command Palette
   to inspect the applied `source.stan` scopes.

Syntax highlighting uses the R Markdown grammar's existing `source.stan` slot.
The RStan check runs only when explicitly invoked.

## Package

With `@vscode/vsce` installed, run:

```powershell
vsce package
```

Then install the generated `.vsix` with **Extensions: Install from VSIX...**.
