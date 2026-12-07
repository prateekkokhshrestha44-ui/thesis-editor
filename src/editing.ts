// Editor commands and autocomplete
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  snippet,
  snippetCompletion,
  type CompletionContext,
  type CompletionResult,
} from "@codemirror/autocomplete";
import { inMath } from "./latex";

export const SNIPPETS = {
  section: "\\section{${Title}}\n${}",
  subsection: "\\subsection{${Title}}\n${}",
  bullets: "\\begin{itemize}\n  \\item ${}\n\\end{itemize}",
  numbers: "\\begin{enumerate}\n  \\item ${}\n\\end{enumerate}",
  equation: "\\begin{equation}\n  ${}\n\\end{equation}",
  table:
    "\\begin{table}[ht]\n  \\centering\n  \\caption{${Caption}}\n  \\begin{tabular}{|l|l|}\n    \\hline\n    ${Heading 1} & ${Heading 2} \\\\\n    \\hline\n    ${a} & ${b} \\\\\n    \\hline\n  \\end{tabular}\n\\end{table}",
  slide: "\\begin{frame}{${Title}}\n  ${}\n\\end{frame}",
};

export const SYMBOLS = [
  "alpha", "beta", "gamma", "delta", "epsilon", "theta", "lambda", "mu", "pi",
  "rho", "sigma", "phi", "omega", "Delta", "Sigma", "Omega", "sum", "prod",
  "int", "partial", "nabla", "infty", "le", "ge", "neq", "approx", "in",
  "subset", "cup", "cap", "forall", "exists", "to", "Rightarrow", "times", "cdot",
];

export function insertSnippet(view: EditorView, template: string) {
  const { from, to } = view.state.selection.main;
  snippet(template)(view, null, from, to);
  view.focus();
}

// Puts a command around the selected text, or leaves the cursor inside it
export function wrap(view: EditorView, command: string) {
  const before = `\\${command}{`;
  view.dispatch(
    view.state.changeByRange((range) => ({
      changes: [
        { from: range.from, insert: before },
        { from: range.to, insert: "}" },
      ],
      range: EditorSelection.range(range.from + before.length, range.to + before.length),
    })),
  );
  view.focus();
}

export function insertSymbol(view: EditorView, name: string) {
  const { from } = view.state.selection.main;
  const math = inMath(view.state.sliceDoc(0, from));
  const text = math ? `\\${name} ` : `$\\${name}$`;
  view.dispatch(view.state.replaceSelection(text));
  view.focus();
}

const COMMANDS = [
  ...["itemize", "enumerate", "equation", "align", "figure", "table", "theorem", "proof", "abstract"].map(
    (name) =>
      snippetCompletion(`\\begin{${name}}\n  \${}\n\\end{${name}}`, {
        label: `\\begin{${name}}`,
        type: "keyword",
      }),
  ),
  ...["chapter", "section", "subsection", "textbf", "textit", "underline", "label", "ref", "cite", "citet", "citep", "caption", "footnote", "usepackage", "includegraphics", "title", "author"].map(
    (name) => snippetCompletion(`\\${name}{\${}}`, { label: `\\${name}`, type: "function" }),
  ),
  snippetCompletion("\\frac{${top}}{${bottom}}", { label: "\\frac", type: "function" }),
  ...["item", "maketitle", "tableofcontents", "newpage", ...SYMBOLS].map((name) => ({
    label: `\\${name}`,
    type: "constant",
  })),
];

// getBibKeys returns the keys found in the project's .bib file
export function completions(getBibKeys: () => string[]) {
  return (context: CompletionContext): CompletionResult | null => {
    const key = context.matchBefore(/\\(cite[tp]?|ref|eqref)\{[^}]*/);
    if (key) {
      const from = key.from + Math.max(key.text.indexOf("{"), key.text.lastIndexOf(",")) + 1;
      const doc = context.state.doc.toString();
      const names = key.text.startsWith("\\cite")
        ? [...getBibKeys(), ...[...doc.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)].map((m) => m[1])]
        : [...doc.matchAll(/\\label\{([^}]+)\}/g)].map((m) => m[1]);
      return { from, options: names.map((label) => ({ label })) };
    }
    const word = context.matchBefore(/\\[a-zA-Z]*/);
    if (!word) return null;
    return { from: word.from, options: COMMANDS, validFor: /^\\[a-zA-Z]*$/ };
  };
}
