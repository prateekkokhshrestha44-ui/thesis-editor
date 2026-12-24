import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save, confirm } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import CodeMirror from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { undo, redo, toggleComment } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { countWords, explain, outline } from "./latex";
import PdfView, { type Marker } from "./PdfView";
import { forward, parseSynctex, pathOf, reverse, tagsOf, type Sync } from "./synctex";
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

const WEBSITE = "https://prateekkokhshrestha44-ui.github.io/thesis-editor-download/";
const ISSUES = "https://github.com/prateekkokhshrestha44-ui/thesis-editor-download/issues";

const isText = (file: string) => /\.(tex|bib|sty|cls|bst|txt|md|csv)$/i.test(file);
const isImage = (file: string) => /\.(png|jpe?g|pdf)$/i.test(file);

const filters = [{ name: "LaTeX", extensions: ["tex", "bib"] }];
const latex = StreamLanguage.define(stex);
const folderOf = (file: string) => file.replace(/[\\/][^\\/]*$/, "");
const nameOf = (file: string) => file.split(/[\\/]/).pop() ?? file;

// A project is a folder of files with one main file that gets compiled
type Project = { root: string; files: string[]; main: string | null };

const sepOf = (root: string) => (root.includes("\\") ? "\\" : "/");
const fullPath = (root: string, file: string) =>
  root + sepOf(root) + file.split("/").join(sepOf(root));
const inProject = (root: string, file: string) =>
  file.startsWith(root + sepOf(root))
    ? file.slice(root.length + 1).replace(/\\/g, "/")
    : null;

type Item = { label: string; keys?: string; run: () => void; off?: boolean; checked?: boolean };
type Menu = { name: string; items: (Item | "line")[]; grid?: boolean };

// The row of drop-down menus
function MenuBar({ menus }: { menus: Menu[] }) {
  const [openName, setOpenName] = useState<string | null>(null);

  useEffect(() => {
    if (!openName) return;
    const onKey = (e: KeyboardEvent) => {
      // any shortcut or Escape closes the menu
      if (e.key === "Escape" || e.ctrlKey) setOpenName(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [openName]);

  return (
    <div className="menubar">
      {openName && <div className="backdrop" onClick={() => setOpenName(null)} />}
      {menus.map((menu) => (
        <div className="menu" key={menu.name}>
          <button
            className={openName === menu.name ? "title open" : "title"}
            onClick={() => setOpenName(openName === menu.name ? null : menu.name)}
            onMouseEnter={() => openName && setOpenName(menu.name)}
          >
            {menu.name}
          </button>
          {openName === menu.name && (
            <div className={menu.grid ? "dropdown grid" : "dropdown"}>
              {menu.items.map((item, index) =>
                item === "line" ? (
                  <hr key={index} />
                ) : (
                  <button
                    key={item.label}
                    disabled={item.off}
                    onClick={() => {
                      setOpenName(null);
                      item.run();
                    }}
                  >
                    {!menu.grid && <span className="tick">{item.checked ? "✓" : ""}</span>}
                    <span className="label">{item.label}</span>
                    {item.keys && <span className="keys">{item.keys}</span>}
                  </button>
                ),
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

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
  const [pdfData, setPdfData] = useState<Uint8Array | null>(null);
  const [marker, setMarker] = useState<Marker | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Ready");
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [dark, setDark] = useSetting("dark", true);
  const [fontSize, setFontSize] = useSetting("fontSize", 14);
  const [lineWrap, setLineWrap] = useSetting("lineWrap", true);
  const [showOutline, setShowOutline] = useSetting("outline", true);
  const [adding, setAdding] = useState<"menu" | "tex" | "bib" | null>(null);
  const [newName, setNewName] = useState("");
  const [showPreview, setShowPreview] = useSetting("preview", true);
  const [auto, setAuto] = useSetting("autoCompile", false);

  const [project, setProject] = useState<Project | null>(null);

  const viewRef = useRef<EditorView | null>(null);
  const pendingLine = useRef(0);
  const sync = useRef<{ data: Sync; folder: string } | null>(null); // links PDF and source
  const pdfSource = useRef<string | null>(null); // the .tex file the shown PDF came from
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

  // Reads citation keys from every .bib file in the project,
  // or from the one named in the document
  const bibName = content.match(/\\bibliography\{([^},]+)/)?.[1];
  useEffect(() => {
    bibKeys.current = [];
    let files: string[] = [];
    if (project) {
      files = project.files
        .filter((f) => f.toLowerCase().endsWith(".bib"))
        .map((f) => fullPath(project.root, f));
    } else if (path && bibName) {
      files = [`${folderOf(path)}${sepOf(path)}${bibName}.bib`];
    }
    Promise.all(files.map((f) => invoke<string>("open_file", { path: f }).catch(() => ""))).then(
      (texts) => {
        bibKeys.current = [...texts.join("\n").matchAll(/@\w+\{\s*([^,\s]+)\s*,/g)].map((m) => m[1]);
      },
    );
  }, [project, path, bibName, savedContent]);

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
        if (project && target !== path) {
          // Save As: update the file list, or leave the project if saved elsewhere
          if (inProject(project.root, target) === null) setProject(null);
          else {
            const [, files] = await invoke<[string, string[], string | null]>("open_folder", {
              path: project.root,
            });
            setProject({ ...project, files });
          }
        }
        setStatus("Saved");
        return target;
      } catch (e) {
        setError(String(e));
        setStatus("Could not save");
        return null;
      }
    },
    [path, content, project],
  );

  const show = (file: string | null, text: string, keepError = false) => {
    setPath(file);
    setContent(text);
    setSavedContent(text);
    setDocId((id) => id + 1);
    if (!keepError) setError("");
  };

  const canDiscard = async () => !dirtyRef.current || (await confirm("Discard unsaved changes?"));

  const newFile = useCallback(async () => {
    if (!(await canDiscard())) return;
    mainTex.current = null;
    setProject(null);
    show(null, STARTER);
    setPdfData(null);
    setStatus("New document");
  }, []);

  const openFile = useCallback(async () => {
    try {
      if (!(await canDiscard())) return;
      const selected = await open({ filters, multiple: false });
      if (!selected) return;
      const raw = await invoke<string>("open_file", { path: selected });
      setProject(null);
      show(selected, raw.replace(/\r\n/g, "\n"));
      if (selected.endsWith(".tex")) {
        mainTex.current = selected;
        setPdfData(null);
      }
      setStatus("Opened");
    } catch (e) {
      setError(String(e));
      setStatus("Could not open");
    }
  }, []);

  // Opens a ZIP (command "import_zip") or a folder (command "open_folder")
  const openProject = async (command: "import_zip" | "open_folder") => {
    try {
      if (!(await canDiscard())) return;
      const picked = await open(
        command === "import_zip"
          ? { multiple: false, filters: [{ name: "ZIP", extensions: ["zip"] }] }
          : { multiple: false, directory: true },
      );
      if (!picked) return;
      setStatus("Opening project...");
      const [root, files, found] = await invoke<[string, string[], string | null]>(command, {
        path: picked,
      });
      // keep the main file chosen last time
      let main = found;
      try {
        const chosen = localStorage.getItem(`main:${root}`);
        if (chosen && files.includes(chosen)) main = chosen;
      } catch {
        // use the one that was found
      }
      const first = main ?? files.find(isText);
      if (!first) throw `No LaTeX files were found in ${root}`;
      const raw = await invoke<string>("open_file", { path: fullPath(root, first) });
      setProject({ root, files, main });
      show(fullPath(root, first), raw.replace(/\r\n/g, "\n"));
      setPdfData(null);
      setStatus(`Project folder: ${root}`);
    } catch (e) {
      setError(String(e));
      setStatus("Could not open the project");
    }
  };

  // Switches to another file of the project, saving the current one first
  const openInProject = async (file: string, line = 0) => {
    if (!project || busy) return;
    const target = fullPath(project.root, file);
    if (target === path) {
      if (line) goToLine(line);
      return;
    }
    try {
      if (dirtyRef.current && !(await saveFile())) return;
      const raw = await invoke<string>("open_file", { path: target });
      pendingLine.current = line;
      show(target, raw.replace(/\r\n/g, "\n"), line > 0);
      setStatus(`Opened ${file}`);
    } catch (e) {
      setError(String(e));
      setStatus("Could not open");
    }
  };

  const setMainFile = (file: string) => {
    if (!project) return;
    setProject({ ...project, main: file });
    try {
      localStorage.setItem(`main:${project.root}`, file);
    } catch {
      // it just won't be remembered
    }
    setStatus(`Main file: ${file}`);
  };

  // Reads the position data the compiler wrote next to the PDF
  const loadSync = async (target: string): Promise<boolean> => {
    try {
      const bytes = new Uint8Array(await invoke<ArrayBuffer>("read_synctex", { path: target }));
      const zipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
      const text = zipped
        ? await new Response(
            new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
          ).text()
        : new TextDecoder().decode(bytes);
      sync.current = { data: parseSynctex(text), folder: folderOf(target) };
      return true;
    } catch {
      sync.current = null; // the PDF still works, only jumping does not
      return false;
    }
  };

  // Copies the PDF that was just compiled to a place the user picks
  const savePdf = async () => {
    const source = pdfSource.current;
    if (!source || !pdfData) return;
    try {
      const name = nameOf(source).replace(/\.tex$/i, "") + ".pdf";
      const target = await save({
        filters: [{ name: "PDF", extensions: ["pdf"] }],
        defaultPath: `${folderOf(source)}${sepOf(source)}${name}`,
      });
      if (!target) return;
      await invoke("copy_pdf", { from: source.replace(/\.tex$/i, ".pdf"), to: target });
      setStatus(`PDF saved: ${target}`);
    } catch (e) {
      setStatus(`Could not save the PDF: ${e}`);
    }
  };

  // The code line that a click on the PDF points to
  const pickFromPdf = (page: number, x: number, y: number) => {
    const known = sync.current;
    if (!known) return setStatus("Jumping needs a fresh compile first");
    const hit = reverse(known.data, page, x, y);
    const file = hit && pathOf(known.data, hit.tag, known.folder);
    if (!hit || !file) return setStatus("Nothing to jump to there");
    const name = file.replace(/\\/g, "/");
    if (project) {
      // match by the end of the path, in case the compiler spells the folder differently
      const lower = name.toLowerCase();
      const entry = project.files
        .filter((f) => lower.endsWith("/" + f.toLowerCase()))
        .sort((x, y) => y.length - x.length)[0];
      if (entry) return void openInProject(entry, hit.line);
    }
    if (path && nameOf(path).toLowerCase() === nameOf(name).toLowerCase()) goToLine(hit.line);
    else setStatus(`That text comes from ${nameOf(name)}. Open its folder (File > Open folder) to jump there.`);
  };

  // The place in the PDF that the cursor line produced
  const jumpToPdf = () => {
    const known = sync.current;
    if (!known || !pdfData) return setStatus("Compile first, then jump to the PDF");
    if (!path) return;
    const view = viewRef.current;
    const line = view ? view.state.doc.lineAt(view.state.selection.main.head).number : cursor.line;
    const spot = forward(known.data, tagsOf(known.data, path, known.folder), line);
    if (!spot) return setStatus("This line does not appear in the PDF");
    setMarker({ ...spot, id: Date.now() });
  };

  const compile = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const saved = await saveFile();
      if (!saved) return;
      // a project always compiles its main file;
      // otherwise, while editing a .bib file, compile the last .tex file
      const target =
        project?.main && inProject(project.root, saved) !== null
          ? fullPath(project.root, project.main)
          : saved.endsWith(".tex")
            ? saved
            : mainTex.current;
      if (!target) throw "Open a .tex file to compile.";
      setStatus("Compiling...");
      const bytes = await invoke<ArrayBuffer>("compile_tex", { path: target });
      const jumping = await loadSync(target);
      setPdfData(new Uint8Array(bytes));
      pdfSource.current = target;
      setError("");
      setStatus(jumping ? "Compiled" : "Compiled (jumping between code and PDF needs a newer Tectonic)");
    } catch (e) {
      setError(String(e));
      setStatus("Compile failed");
    } finally {
      setBusy(false);
    }
  }, [busy, saveFile, project]);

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
      else if (key === "j") jumpToPdf();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [saveFile, compile, openFile, newFile, busy, jumpToPdf]);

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
    placeFigure(view, picked);
  };

  // Puts a figure with this picture into the document
  const placeFigure = (view: EditorView, picture: string) => {
    let image = picture.replace(/\\/g, "/");
    // paths are read from the folder of the file being compiled
    const base = project?.main ? fullPath(project.root, project.main) : path;
    const folder = base ? folderOf(base).replace(/\\/g, "/") + "/" : "";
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
    } else if (!documentClass && project?.main) {
      // in a chapter: the package belongs in the main file
      invoke<string>("open_file", { path: fullPath(project.root, project.main) })
        .then((main) => {
          if (!/graphicx/.test(main)) setStatus("Add \\usepackage{graphicx} to your main file to show pictures");
        })
        .catch(() => {});
    }
  };

  // The project to add files to. A single open file makes its folder the project.
  const ensureProject = async (): Promise<Project | null> => {
    if (project) return project;
    if (!path) {
      setStatus("Save your file first, then add files next to it");
      return null;
    }
    const [root, files, found] = await invoke<[string, string[], string | null]>("open_folder", {
      path: folderOf(path),
    });
    const here = inProject(root, path);
    const made = { root, files, main: here && /\.tex$/i.test(here) ? here : found };
    setProject(made);
    return made;
  };

  // Copies files from the computer into the project. Pictures go to its figures folder.
  const addFiles = async (kind: "image" | "any") => {
    setAdding(null);
    try {
      const current = await ensureProject();
      if (!current) return;
      const picked = await open({
        multiple: true,
        filters: kind === "image" ? [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "pdf"] }] : undefined,
      });
      if (!picked || picked.length === 0) return;
      const [[root, files], added] = await invoke<[[string, string[], string | null], string[]]>(
        "add_files",
        { root: current.root, paths: picked },
      );
      setProject({ ...current, root, files });
      setStatus(`Added ${added.join(", ")}`);
    } catch (e) {
      setStatus(`Could not add files: ${e}`);
    }
  };

  // Opens the box where the name of a new file is typed
  const startNew = async (kind: "tex" | "bib") => {
    try {
      if (!(await ensureProject())) return;
      setShowOutline(true);
      setNewName("");
      setAdding(kind);
    } catch (e) {
      setStatus(`Could not start: ${e}`);
    }
  };

  // Makes a new .tex or .bib file in the project and opens it
  const createFile = async (kind: "tex" | "bib") => {
    try {
      const current = await ensureProject();
      if (!current) return;
      const clean = newName
        .trim()
        .replace(/\\/g, "/")
        .replace(/^\/+/, "")
        .split("/")
        .map((part) => part.replace(/[^\p{L}\p{N}._-]/gu, "_"))
        .join("/");
      if (!clean) return setStatus("Type a name for the new file");
      const file = clean.toLowerCase().endsWith("." + kind) ? clean : `${clean}.${kind}`;
      if (dirtyRef.current && !(await saveFile())) return;
      const text = kind === "tex" ? `% ${nameOf(file)}\n` : "";
      const [root, files] = await invoke<[string, string[], string | null]>("create_file", {
        root: current.root,
        file,
        content: text,
      });
      setProject({ ...current, root, files });
      setAdding(null);
      show(fullPath(root, file), text);
      const base = project?.main?.includes("/") ? folderOf(project.main) + "/" : "";
      const use = file.startsWith(base) ? file.slice(base.length) : file;
      setStatus(
        kind === "tex"
          ? `Created ${file}. To include it, write \\input{${use.replace(/\.tex$/i, "")}} in your document`
          : `Created ${file}. Use it with \\bibliography{${use.replace(/\.bib$/i, "")}}`,
      );
    } catch (e) {
      setStatus(`Could not create the file: ${e}`);
    }
  };

  // Clicking a file in the sidebar: text opens, a picture is inserted
  const useFile = (file: string) => {
    if (isText(file)) return void openInProject(file);
    const view = viewRef.current;
    if (!view) return;
    if (isImage(file)) {
      const mainFolder = project?.main?.includes("/") ? folderOf(project.main) + "/" : "";
      placeFigure(view, project ? fullPath(project.root, file) : file);
      setStatus(`Inserted ${mainFolder && file.startsWith(mainFolder) ? file.slice(mainFolder.length) : file}`);
      view.focus();
    } else setStatus(`${nameOf(file)} is in your project. Use it in your document, for example with \\input.`);
  };

  const insert = (template: string) => edit((v) => insertSnippet(v, template));

  const current = project && path ? inProject(project.root, path) : null;

  // The project file that an error points to
  let errorFile: string | null = null;
  if (project && problem?.file) {
    const wanted = problem.file.replace(/\\/g, "/").replace(/^\.\//, "");
    const mainFolder = project.main?.includes("/") ? folderOf(project.main) + "/" : "";
    errorFile =
      project.files.find((f) => f === mainFolder + wanted) ??
      project.files.find((f) => f.endsWith("/" + wanted) || nameOf(f) === wanted) ??
      null;
  }

  const menus: Menu[] = [
    {
      name: "File",
      items: [
        { label: "New", keys: "Ctrl+N", run: newFile, off: busy },
        { label: "Open...", keys: "Ctrl+O", run: openFile, off: busy },
        "line",
        { label: "Import ZIP...", run: () => openProject("import_zip"), off: busy },
        { label: "Open folder...", run: () => openProject("open_folder"), off: busy },
        { label: "New LaTeX file in project...", run: () => startNew("tex"), off: busy },
        { label: "New references file (.bib)...", run: () => startNew("bib"), off: busy },
        { label: "Add picture from computer...", run: () => addFiles("image"), off: busy },
        { label: "Add any file from computer...", run: () => addFiles("any"), off: busy },
        {
          label: "Set as main file",
          run: () => current && setMainFile(current),
          off: !current?.toLowerCase().endsWith(".tex") || current === project?.main,
        },
        "line",
        { label: "Save", keys: "Ctrl+S", run: () => saveFile() },
        { label: "Save As...", keys: "Ctrl+Shift+S", run: () => saveFile(true) },
        { label: "Save PDF...", run: savePdf, off: !pdfData || busy },
      ],
    },
    {
      name: "Edit",
      items: [
        { label: "Undo", keys: "Ctrl+Z", run: edit(undo) },
        { label: "Redo", keys: "Ctrl+Y", run: edit(redo) },
        "line",
        { label: "Find / Replace", keys: "Ctrl+F", run: edit(openSearchPanel) },
        { label: "Comment / Uncomment", keys: "Ctrl+/", run: edit(toggleComment) },
      ],
    },
    {
      name: "Insert",
      items: [
        { label: "Section", run: insert(SNIPPETS.section) },
        { label: "Subsection", run: insert(SNIPPETS.subsection) },
        { label: "Slide", run: insert(SNIPPETS.slide) },
        "line",
        { label: "Bulleted list", run: insert(SNIPPETS.bullets) },
        { label: "Numbered list", run: insert(SNIPPETS.numbers) },
        "line",
        { label: "Equation", run: insert(SNIPPETS.equation) },
        { label: "Table", run: insert(SNIPPETS.table) },
        { label: "Figure...", run: insertFigure },
      ],
    },
    {
      name: "Format",
      items: [
        { label: "Bold", keys: "Ctrl+B", run: edit((v) => wrap(v, "textbf")) },
        { label: "Italic", keys: "Ctrl+I", run: edit((v) => wrap(v, "textit")) },
        { label: "Underline", run: edit((v) => wrap(v, "underline")) },
      ],
    },
    {
      name: "Symbols",
      grid: true,
      items: SYMBOLS.map((name) => ({
        label: `\\${name}`,
        run: edit((v) => insertSymbol(v, name)),
      })),
    },
    {
      name: "View",
      items: [
        { label: "Sidebar", checked: showOutline, run: () => setShowOutline(!showOutline) },
        { label: "PDF preview", checked: showPreview, run: () => setShowPreview(!showPreview) },
        "line",
        { label: "Dark theme", checked: dark, run: () => setDark(!dark) },
        { label: "Wrap long lines", checked: lineWrap, run: () => setLineWrap(!lineWrap) },
        "line",
        { label: "Larger text", run: () => setFontSize(Math.min(28, fontSize + 1)) },
        { label: "Smaller text", run: () => setFontSize(Math.max(10, fontSize - 1)) },
      ],
    },
    {
      name: "Build",
      items: [
        { label: "Compile", keys: "Ctrl+Enter", run: compile, off: busy },
        { label: "Auto-compile", checked: auto, run: () => setAuto(!auto) },
        "line",
        { label: "Jump to PDF", keys: "Ctrl+J", run: jumpToPdf, off: !pdfData },
      ],
    },
    {
      name: "Help",
      items: [
        { label: "Support this project", run: () => openUrl(`${WEBSITE}#support`) },
        { label: "Website and updates", run: () => openUrl(WEBSITE) },
        { label: "Report a problem", run: () => openUrl(ISSUES) },
      ],
    },
  ];

  const columns = [showOutline && "200px", "minmax(0, 1fr)", showPreview && "minmax(0, 1fr)"]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={dark ? "app dark" : "app"}>
      <header>
        <MenuBar menus={menus} />
        <span className="file">{path ?? "Untitled"}{dirty ? " *" : ""}</span>
        <button className="secondary" onClick={savePdf} disabled={!pdfData || busy} title="Save the PDF">
          Save PDF
        </button>
        <button className="primary" onClick={compile} disabled={busy} title="Ctrl+Enter">
          {busy ? "Compiling..." : "▶ Compile"}
        </button>
      </header>

      <main style={{ gridTemplateColumns: columns }}>
        {showOutline && (
          <nav>
            {project && (
              <>
                <h4 title={project.root}>Files</h4>
                <button className="add" onClick={() => setAdding(adding ? null : "menu")}>
                  + Add to project
                </button>
                {adding === "menu" && (
                  <div className="addmenu">
                    <button onClick={() => startNew("tex")}>New .tex file</button>
                    <button onClick={() => startNew("bib")}>New .bib file</button>
                    <button onClick={() => addFiles("image")}>Add a picture...</button>
                    <button onClick={() => addFiles("any")}>Add any file...</button>
                  </div>
                )}
                {(adding === "tex" || adding === "bib") && (
                  <form
                    className="addmenu"
                    onSubmit={(e) => {
                      e.preventDefault();
                      createFile(adding);
                    }}
                  >
                    <label>
                      Name of the new .{adding} file
                      <input
                        autoFocus
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder={adding === "tex" ? "chapters/results" : "references"}
                      />
                    </label>
                    <button type="submit">Create</button>
                    <button type="button" onClick={() => setAdding(null)}>Cancel</button>
                  </form>
                )}
                {project.files.map((file) => (
                  <button
                    key={file}
                    className={file === current ? "active" : ""}
                    style={{ paddingLeft: 8 + (file.split("/").length - 1) * 10 }}
                    onClick={() => useFile(file)}
                    title={
                      file === project.main
                        ? `${file} (main file)`
                        : isText(file)
                          ? file
                          : isImage(file)
                            ? `${file} (click to insert into the document)`
                            : file
                    }
                  >
                    {file === project.main ? "★ " : isImage(file) ? "🖼 " : isText(file) ? "" : "📎 "}
                    {nameOf(file)}
                  </button>
                ))}
                <h4>Outline</h4>
              </>
            )}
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
        <section className="editor" style={{ fontSize }} onDoubleClick={jumpToPdf}>
          <CodeMirror
            key={docId}
            value={content}
            height="100%"
            theme={dark ? "dark" : "light"}
            extensions={extensions}
            onChange={setContent}
            onCreateEditor={(view) => {
              viewRef.current = view;
              if (pendingLine.current) {
                const line = pendingLine.current;
                pendingLine.current = 0;
                setTimeout(() => goToLine(line), 0);
              }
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
                    {problem.line > 0 && errorFile ? (
                      <button onClick={() => openInProject(errorFile, problem.line)}>
                        Go to {errorFile}, line {problem.line}
                      </button>
                    ) : problem.line > 0 && path && nameOf(path) === nameOf(problem.file) ? (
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
            ) : pdfData ? (
              <PdfView data={pdfData} marker={marker} onPick={pickFromPdf} onJump={jumpToPdf} />
            ) : (
              <p>Press Compile to see your PDF.</p>
            )}
          </section>
        )}
      </main>

      <footer>
        <span>{status}{auto ? " · Auto-compile on" : ""}</span>
        <span>Line {cursor.line}, column {cursor.column} · about {words} words</span>
      </footer>
    </div>
  );
}
