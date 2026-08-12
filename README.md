# R Markdown Stan Highlighter

Syntax highlighting and RStan compile checks for Stan code embedded in R Markdown. The grammar is enabled
only inside a Stan fenced code chunk, so R code and ordinary Markdown keep their
normal highlighting.

## Check the current chunk with RStan

The check command uses the same RStan installation and C++ toolchain that the
user's R Markdown workflow relies on. It does not require CmdStan.

Requirements:

- `Rscript` available on `PATH`, or configured with `rmdStan.rscriptPath`;
- the `rstan` package installed for that R installation;
- a working C++ toolchain for RStan, such as the matching RTools version on
  Windows.

Place the cursor inside a Stan chunk and run **R Markdown Stan: Check Current
Chunk with RStan** from the Command Palette or editor context menu. Compilation
output appears in the **R Markdown Stan** Output channel, and recognized Stan
line numbers are mapped back to diagnostics in the `.Rmd` document.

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

```stan
generated quantities {
  real y_rep = normal_rng(mu, sigma);
}
```
````

Backtick and tilde fences of three or more characters are supported. A closing
fence must match the opening fence.

## Run locally

1. Open this folder in VS Code.
2. Press `F5` and choose **Run Extension** if VS Code asks for a configuration.
3. In the Extension Development Host, open [`examples/example.Rmd`](examples/example.Rmd).
4. Run **Developer: Inspect Editor Tokens and Scopes** from the Command Palette
   to inspect the applied `source.stan` scopes.

Syntax highlighting uses TextMate grammar injection. The RStan check runs only
when explicitly invoked.

## Package

With `@vscode/vsce` installed, run:

```powershell
vsce package
```

Then install the generated `.vsix` with **Extensions: Install from VSIX...**.

## Scope compatibility

The injection targets the standard Markdown scopes `text.html.markdown` and
`text.md`. If another R Markdown extension replaces the document grammar with a
different root scope, add that scope to both `injectTo` in `package.json` and the
`injectionSelector` in `syntaxes/stan-injection.tmLanguage.json`.
