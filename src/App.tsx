import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save, confirm } from "@tauri-apps/plugin-dialog";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { undo, redo, toggleComment } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { countWords, explain, outline } from "./latex";
import { SNIPPETS, SYMBOLS, completions, insertSnippet, insertSymbol, wrap } from "./editing";
import "./App.css";

const STARTER = `\\documentclass[12pt]{article}
\\usepackage{amsmath}

\\title{My Document}
\\author{Your Name}

\\begin{document}
\\maketitle

\\section{Introduction}
Start writing here.

\\end{document}
`;

const filters = [{ name: "LaTeX", extensions: ["tex", "bib"] }];
const latex = StreamLanguage.define(stex);
const folderOf = (file: string) => file.replace(/[\\/][^\\/]*$/, "");
const nameOf = (file: string) => file.split(/[\\/]/).pop() ?? file;

// A setting that is remembered between sessions
function useSetting<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored === null ? initial : (JSON.parse(stored) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // the setting just won't be remembered
    }
  }, [key, value]);
  return [value, setValue] as const;
}

export default function App() {
  const [content, setContent] = useState(STARTER);
  const [savedContent, setSavedContent] = useState(STARTER);
  const [path, setPath] = useState<string | null>(null);
  const [docId, setDocId] = useState(0);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Ready");
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [dark, setDark] = useSetting("dark", true);
  const [fontSize, setFontSize] = useSetting("fontSize", 14);
  const [lineWrap, setLineWrap] = useSetting("lineWrap", true);
  const [showOutline, setShowOutline] = useSetting("outline", true);
  const [showPreview, setShowPreview] = useSetting("preview", true);
  const [auto, setAuto] = useSetting("autoCompile", false);

  const viewRef = useRef<EditorView | null>(null);
  const mainTex = useRef<string | null>(null);
  const bibKeys = useRef<string[]>([]);
  const lastAuto = useRef("");
  const dirty = content !== savedContent;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;

  const headings = useMemo(() => outline(content), [content]);
  const words = useMemo(() => countWords(content), [content]);
  const problem = useMemo(() => explain(error), [error]);

  const extensions = useMemo(
    () => [
      latex,
      latex.data.of({
        autocomplete: completions(() => bibKeys.current),
        commentTokens: { line: "%" },
      }),
      Prec.highest(
        keymap.of([
          { key: "Mod-b", run: (view) => (wrap(view, "textbf"), true) },
          { key: "Mod-i", run: (view) => (wrap(view, "textit"), true) },
        ]),
      ),
      ...(lineWrap ? [EditorView.lineWrapping] : []),
    ],
    [lineWrap],
  );

  // Reads citation keys from the .bib file named in the document
  const bibName = content.match(/\\bibliography\{([^},]+)/)?.[1];
  useEffect(() => {
    bibKeys.current = [];
    if (!path || !bibName) return;
    const sep = path.includes("\\") ? "\\" : "/";
    invoke<string>("open_file", { path: `${folderOf(path)}${sep}${bibName}.bib` })
      .then((bib) => {
        bibKeys.current = [...bib.matchAll(/@\w+\{\s*([^,\s]+)\s*,/g)].map((m) => m[1]);
      })
      .catch(() => {});
  }, [path, bibName, savedContent]);

  // Ask before closing with unsaved work
  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      if (dirtyRef.current && !(await confirm("You have unsaved changes. Close anyway?"))) {
        event.preventDefault();
      }
    });
    return () => {
      unlisten.then((stop) => stop());
    };
  }, []);

  // Free the old preview when a new one replaces it
  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  // Saves the document. Returns its path, or null if cancelled or failed.
  const saveFile = useCallback(
    async (saveAs = false) => {
      try {
        const target =
          !saveAs && path ? path : await save({ filters, defaultPath: path ?? "document.tex" });
        if (!target) return null;
        await invoke("save_file", { path: target, content });
        setPath(target);
        setSavedContent(content);
        if (target.endsWith(".tex")) mainTex.current = target;
        setStatus("Saved");
        return target;
      } catch (e) {
        setError(String(e));
        setStatus("Could not save");
        return null;
      }
    },
    [path, content],
  );

  const show = (file: string | null, text: string) => {
    setPath(file);
    setContent(text);
    setSavedContent(text);
    setDocId((id) => id + 1);
    setError("");
  };

  const canDiscard = async () => !dirtyRef.current || (await confirm("Discard unsaved changes?"));

  const newFile = useCallback(async () => {
    if (!(await canDiscard())) return;
    mainTex.current = null;
    show(null, STARTER);
    setPdfUrl(null);
    setStatus("New document");
  }, []);

  const openFile = useCallback(async () => {
    try {
      if (!(await canDiscard())) return;
      const selected = await open({ filters, multiple: false });
      if (!selected) return;
      const raw = await invoke<string>("open_file", { path: selected });
      show(selected, raw.replace(/\r\n/g, "\n"));
      if (selected.endsWith(".tex")) {
        mainTex.current = selected;
        setPdfUrl(null);
      }
      setStatus("Opened");
    } catch (e) {
      setError(String(e));
      setStatus("Could not open");
    }
  }, []);

  const compile = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await saveFile();
      if (!saved) return;
      // while editing a .bib file, compile the last .tex file
      const target = saved.endsWith(".tex") ? saved : mainTex.current;
      if (!target) throw "Open a .tex file to compile.";
      setStatus("Compiling...");
      const bytes = await invoke<ArrayBuffer>("compile_tex", { path: target });
      setPdfUrl(URL.createObjectURL(new Blob([bytes], { type: "application/pdf" })));
      setError("");
      setStatus("Compiled");
    } catch (e) {
      setError(String(e));
      setStatus("Compile failed");
    } finally {
      setBusy(false);
    }
  }, [busy, saveFile]);

  // Auto-compile shortly after typing stops
  useEffect(() => {
    if (!auto || !path || !dirty || busy || lastAuto.current === content) return;
    const timer = setTimeout(() => {
      lastAuto.current = content;
      compile();
    }, 2500);
    return () => clearTimeout(timer);
  }, [auto, path, dirty, busy, content, compile]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === "s") saveFile(e.shiftKey);
      else if (key === "enter") compile();
      else if (key === "o" && !busy) openFile();
      else if (key === "n" && !busy) newFile();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [saveFile, compile, openFile, newFile, busy]);

  const goToLine = (number: number) => {
    const view = viewRef.current;
    if (!view) return;
    const line = view.state.doc.line(Math.max(1, Math.min(number, view.state.doc.lines)));
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    view.focus();
  };

  const edit = (action: (view: EditorView) => void) => () => {
    const view = viewRef.current;
    if (!view) return;
    action(view);
    view.focus();
  };

  const insertFigure = async () => {
    const view = viewRef.current;
    if (!view) return;
    const picked = await open({
      multiple: false,
      filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "pdf"] }],
    });
    if (!picked) return;
    let image = picked.replace(/\\/g, "/");
    const folder = path ? folderOf(path).replace(/\\/g, "/") + "/" : "";
    if (folder && image.startsWith(folder)) image = image.slice(folder.length);
    insertSnippet(
      view,
      `\\begin{figure}[ht]\n  \\centering\n  \\includegraphics[width=0.8\\linewidth]{${image}}\n  \\caption{\${Caption}}\n\\end{figure}`,
    );
    // add the package the figure needs (slides already include it)
    const text = view.state.doc.toString();
    const documentClass = text.match(/\\documentclass(\[[^\]]*\])?\{(?!beamer)[^}]*\}/);
    if (documentClass && !/\\usepackage(\[[^\]]*\])?\{[^}]*graphicx/.test(text)) {
      const at = (documentClass.index ?? 0) + documentClass[0].length;
      view.dispatch({ changes: { from: at, insert: "\n\\usepackage{graphicx}" } });
    }
  };

  const columns = [showOutline && "200px", "minmax(0, 1fr)", showPreview && "minmax(0, 1fr)"]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={dark ? "app dark" : "app"}>
      <header>
        <button onClick={newFile} disabled={busy} title="Ctrl+N">New</button>
        <button onClick={openFile} disabled={busy} title="Ctrl+O">Open</button>
        <button onClick={() => saveFile()} title="Ctrl+S">Save</button>
        <button onClick={() => saveFile(true)} title="Ctrl+Shift+S">Save As</button>
        <button className="primary" onClick={compile} disabled={busy} title="Ctrl+Enter">Compile</button>
        <label>
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          Auto-compile
        </label>
        <span className="file">{path ?? "Untitled"}{dirty ? " *" : ""}</span>
        <button onClick={() => setShowOutline(!showOutline)}>Outline</button>
        <button onClick={() => setShowPreview(!showPreview)}>Preview</button>
        <button onClick={() => setDark(!dark)}>{dark ? "Light" : "Dark"}</button>
      </header>

      <div className="toolbar">
        <button onClick={edit(undo)} title="Ctrl+Z">Undo</button>
        <button onClick={edit(redo)} title="Ctrl+Y">Redo</button>
        <button onClick={edit(openSearchPanel)} title="Ctrl+F">Find / Replace</button>
        <button onClick={edit(toggleComment)} title="Ctrl+/">Comment</button>
        <i />
        <button onClick={edit((v) => wrap(v, "textbf"))} title="Bold (Ctrl+B)"><b>B</b></button>
        <button onClick={edit((v) => wrap(v, "textit"))} title="Italic (Ctrl+I)"><em>I</em></button>
        <button onClick={edit((v) => wrap(v, "underline"))} title="Underline"><u>U</u></button>
        <i />
        <button onClick={edit((v) => insertSnippet(v, SNIPPETS.section))}>Section</button>
        <button onClick={edit((v) => insertSnippet(v, SNIPPETS.subsection))}>Subsection</button>
        <button onClick={edit((v) => insertSnippet(v, SNIPPETS.bullets))}>Bullets</button>
        <button onClick={edit((v) => insertSnippet(v, SNIPPETS.numbers))}>Numbering</button>
        <button onClick={edit((v) => insertSnippet(v, SNIPPETS.equation))}>Equation</button>
        <button onClick={edit((v) => insertSnippet(v, SNIPPETS.table))}>Table</button>
        <button onClick={insertFigure}>Figure</button>
        <button onClick={edit((v) => insertSnippet(v, SNIPPETS.slide))}>Slide</button>
        <select
          value=""
          onChange={(e) => {
            if (viewRef.current) insertSymbol(viewRef.current, e.target.value);
          }}
        >
          <option value="" disabled>Symbols</option>
          {SYMBOLS.map((name) => (
            <option key={name} value={name}>\{name}</option>
          ))}
        </select>
        <i />
        <button onClick={() => setFontSize(Math.max(10, fontSize - 1))}>A−</button>
        <button onClick={() => setFontSize(Math.min(28, fontSize + 1))}>A+</button>
        <button onClick={() => setLineWrap(!lineWrap)}>{lineWrap ? "Wrap: on" : "Wrap: off"}</button>
      </div>

      <main style={{ gridTemplateColumns: columns }}>
        {showOutline && (
          <nav>
            {headings.length === 0 && <p>Sections and slides appear here.</p>}
            {headings.map((h) => (
              <button
                key={`${h.line}-${h.title}`}
                style={{ paddingLeft: 8 + h.level * 10 }}
                onClick={() => goToLine(h.line)}
                title={h.title}
              >
                {h.title || "(untitled)"}
              </button>
            ))}
          </nav>
        )}
        <section className="editor" style={{ fontSize }}>
          <CodeMirror
            key={docId}
            value={content}
            height="100%"
            theme={dark ? "dark" : "light"}
            extensions={extensions}
            onChange={setContent}
            onCreateEditor={(view) => {
              viewRef.current = view;
            }}
            onUpdate={(update) => {
              if (!update.selectionSet && !update.docChanged) return;
              const head = update.state.selection.main.head;
              const line = update.state.doc.lineAt(head);
              setCursor({ line: line.number, column: head - line.from + 1 });
            }}
          />
        </section>
        {showPreview && (
          <section className="preview">
            {error ? (
              <div className="error">
                {problem ? (
                  <>
                    <h3>{problem.message}</h3>
                    {problem.hint && <p>{problem.hint}</p>}
                    {problem.line > 0 && path && nameOf(path) === nameOf(problem.file) ? (
                      <button onClick={() => goToLine(problem.line)}>Go to line {problem.line}</button>
                    ) : (
                      problem.line > 0 && <p>In {problem.file}, line {problem.line}</p>
                    )}
                    <details>
                      <summary>Full log</summary>
                      <pre>{error}</pre>
                    </details>
                  </>
                ) : (
                  <pre>{error}</pre>
                )}
              </div>
            ) : pdfUrl ? (
              <iframe src={pdfUrl} title="PDF preview" />
            ) : (
              <p>Press Compile to see your PDF.</p>
            )}
          </section>
        )}
      </main>

      <footer>
        <span>{status}</span>
        <span>Line {cursor.line}, column {cursor.column} · about {words} words</span>
      </footer>
    </div>
  );
}
