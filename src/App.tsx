import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save, confirm } from "@tauri-apps/plugin-dialog";
import CodeMirror, { EditorView } from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import "./App.css";

const STARTER = `\\documentclass[12pt]{report}
\\usepackage{amsmath}

\\title{My Thesis}
\\author{Your Name}

\\begin{document}
\\maketitle

\\chapter{Introduction}
Start writing here.

\\begin{equation}
  \\max z = 3x_1 + 5x_2
\\end{equation}

\\end{document}
`;

const extensions = [StreamLanguage.define(stex), EditorView.lineWrapping];
const filters = [{ name: "LaTeX", extensions: ["tex"] }];

export default function App() {
  const [content, setContent] = useState(STARTER);
  const [savedContent, setSavedContent] = useState(STARTER);
  const [path, setPath] = useState<string | null>(null);
  const [pdfUrl, setPdfUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Ready");
  const [busy, setBusy] = useState(false);
  const dirty = content !== savedContent;

  // Free the old preview when a new one replaces it
  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  // Saves the document. Returns its path, or null if cancelled or failed.
  const saveFile = useCallback(async () => {
    try {
      const target = path ?? (await save({ filters, defaultPath: "thesis.tex" }));
      if (!target) return null;
      await invoke("save_file", { path: target, content });
      setPath(target);
      setSavedContent(content);
      setStatus("Saved");
      return target;
    } catch (e) {
      setError(String(e));
      setStatus("Could not save");
      return null;
    }
  }, [path, content]);

  const openFile = async () => {
    try {
      if (dirty && !(await confirm("Discard unsaved changes?"))) return;
      const selected = await open({ filters, multiple: false });
      if (!selected) return;
      const raw = await invoke<string>("open_file", { path: selected });
      const text = raw.replace(/\r\n/g, "\n");
      setPath(selected);
      setContent(text);
      setSavedContent(text);
      setPdfUrl(null);
      setError("");
      setStatus("Opened");
    } catch (e) {
      setError(String(e));
      setStatus("Could not open");
    }
  };

  const compile = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const target = await saveFile();
      if (!target) return;
      setStatus("Compiling... (the first time can take a few minutes)");
      const bytes = await invoke<ArrayBuffer>("compile_tex", { path: target });
      const blob = new Blob([bytes], { type: "application/pdf" });
      setPdfUrl(URL.createObjectURL(blob));
      setStatus("Compiled");
    } catch (e) {
      setError(String(e));
      setStatus("Compile failed");
    } finally {
      setBusy(false);
    }
  }, [busy, saveFile]);

  // Ctrl+S saves, Ctrl+Enter compiles
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey) return;
      const key = e.key.toLowerCase();
      if (key !== "s" && key !== "enter") return;
      e.preventDefault();
      e.stopPropagation();
      if (key === "s") saveFile();
      else compile();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [saveFile, compile]);

  return (
    <div className="app">
      <header>
        <button onClick={openFile} disabled={busy}>Open</button>
        <button onClick={saveFile} disabled={busy}>Save</button>
        <button className="primary" onClick={compile} disabled={busy}>Compile</button>
        <span className="file">{path ?? "Untitled"}{dirty ? " *" : ""}</span>
        <span className="status">{status}</span>
      </header>
      <main>
        <section className="editor">
          <CodeMirror
            value={content}
            height="100%"
            theme="dark"
            extensions={extensions}
            onChange={setContent}
            editable={!busy}
          />
        </section>
        <section className="preview">
          {error ? (
            <pre className="error">{error}</pre>
          ) : pdfUrl ? (
            <iframe src={pdfUrl} title="PDF preview" />
          ) : (
            <p>Press Compile to see your PDF.</p>
          )}
        </section>
      </main>
    </div>
  );
}
