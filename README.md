# R Markdown Stan Highlighter

Syntax highlighting for Stan code embedded in R Markdown. The grammar is enabled
only inside a Stan fenced code chunk, so R code and ordinary Markdown keep their
normal highlighting.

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

This is a declarative extension: it uses TextMate grammar injection and does not
run extension-host JavaScript.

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
