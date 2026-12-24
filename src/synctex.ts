// Reads SyncTeX data, which links places in the PDF to lines of the source.
// Positions are kept in the file's own units; the functions below return points
// measured from the top-left corner of the page, as the PDF viewer uses them.

type Rec = {
  kind: string; // "(" hbox, "[" vbox, "h" or "v" empty box, "k" kern, "g" glue, "x", "$"
  tag: number;
  line: number;
  x: number;
  y: number;
  w: number;
  h: number;
  d: number;
  parent: number; // index of the enclosing box, or -1
};

export type Sync = {
  inputs: Map<number, string>;
  pages: Map<number, Rec[]>;
  perPoint: number; // file units in one PDF point
};

export type Spot = { page: number; x: number; y: number; w: number; h: number };

export function parseSynctex(text: string): Sync {
  const inputs = new Map<number, string>();
  const pages = new Map<number, Rec[]>();
  let unit = 1;
  let magnification = 1000;
  let page: Rec[] | null = null;
  const open: number[] = [];

  for (const line of text.split("\n")) {
    const first = line[0];
    if (!first) continue;
    if (first === "I" && line.startsWith("Input:")) {
      const at = line.indexOf(":", 6);
      inputs.set(Number(line.slice(6, at)), line.slice(at + 1).trim());
    } else if (first === "U" && line.startsWith("Unit:")) unit = Number(line.slice(5)) || 1;
    else if (first === "M" && line.startsWith("Magnification:")) magnification = Number(line.slice(14)) || 1000;
    else if (first === "P" && line.startsWith("Postamble:")) break;
    else if (first === "{") {
      page = [];
      pages.set(Number(line.slice(1)), page);
      open.length = 0;
    } else if (first === "}") page = null;
    else if (page && (first === ")" || first === "]")) open.pop();
    else if (page && "([hvkgx$".includes(first)) {
      // kind tag,line[,column]:x,y[:w,h,d]
      const [head, at, size] = line.slice(1).split(":");
      if (!at) continue;
      const [tag, lineNumber] = head.split(",").map(Number);
      const [x, y] = at.split(",").map(Number);
      const [w = 0, h = 0, d = 0] = size ? size.split(",").map(Number) : [];
      const rec: Rec = { kind: first, tag, line: lineNumber, x, y, w, h, d, parent: open.length ? open[open.length - 1] : -1 };
      page.push(rec);
      if (first === "(" || first === "[") open.push(page.length - 1);
    }
  }
  // file units -> TeX points (65536 per point) -> PDF points (72 per 72.27)
  const perPoint = (65536 * 72.27) / 72 / ((unit * magnification) / 1000);
  return { inputs, pages, perPoint };
}

const clean = (path: string) =>
  path.replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/\.\//g, "/").replace(/^\.\//, "").toLowerCase();
const isAbsolute = (path: string) => /^([a-z]:)?\//i.test(path);

// The numbers SyncTeX uses for a file. `folder` is where the main file lives.
export function tagsOf(sync: Sync, file: string, folder: string): number[] {
  const wanted = clean(file);
  const base = clean(folder);
  const found: number[] = [];
  let sameName: number[] = [];
  for (const [tag, input] of sync.inputs) {
    const path = clean(input);
    const full = isAbsolute(path) ? path : `${base}/${path}`;
    if (full === wanted) found.push(tag);
    else if (path.split("/").pop() === wanted.split("/").pop()) sameName.push(tag);
  }
  return found.length ? found : sameName.length === 1 ? sameName : [];
}

// Full path of a file as SyncTeX names it
export function pathOf(sync: Sync, tag: number, folder: string): string | null {
  const input = sync.inputs.get(tag);
  if (!input) return null;
  const path = input.replace(/\\/g, "/").replace(/\/\.\//g, "/").replace(/^\.\//, "");
  return isAbsolute(path.toLowerCase()) ? path : `${folder.replace(/\\/g, "/")}/${path}`;
}

// Where a line of the source ends up in the PDF
export function forward(sync: Sync, tags: number[], line: number): Spot | null {
  let best: { page: number; rec: Rec; gap: number } | null = null;
  for (const [number, recs] of [...sync.pages].sort((a, b) => a[0] - b[0])) {
    for (const rec of recs) {
      if (!tags.includes(rec.tag) || rec.line <= 0) continue;
      const gap = Math.abs(rec.line - line);
      if (!best || gap < best.gap) best = { page: number, rec, gap };
      if (best.gap === 0) break;
    }
    if (best?.gap === 0) break;
  }
  if (!best) return null;

  // everything from that line that sits on the first row of text it appears on
  const same = sync.pages.get(best.page)!.filter((r) => tags.includes(r.tag) && r.line === best!.rec.line);
  const top = Math.min(...same.map((r) => r.y));
  const unit = sync.perPoint;
  const row = same.filter((r) => Math.abs(r.y - top) < sync.perPoint * 2);
  let left = Math.min(...row.map((r) => Math.min(r.x, r.x + r.w)));
  let right = Math.max(...row.map((r) => Math.max(r.x, r.x + r.w)));
  // use the whole line of text when the row belongs to one
  const textLine = row[0].parent >= 0 ? sync.pages.get(best.page)![row[0].parent] : null;
  if (textLine && textLine.kind === "(" && Math.abs(textLine.y - row[0].y) < unit * 2) {
    left = Math.min(left, textLine.x);
    right = Math.max(right, textLine.x + textLine.w);
  }
  const above = Math.max(...row.map((r) => r.h), 9 * unit);
  const below = Math.max(...row.map((r) => r.d), 3 * unit);
  return {
    page: best.page,
    x: left / unit,
    y: (top - above) / unit,
    w: Math.max((right - left) / unit, 30),
    h: (above + below) / unit,
  };
}

// Which line of the source is at a place in the PDF (a click)
export function reverse(sync: Sync, page: number, xPoints: number, yPoints: number) {
  const recs = sync.pages.get(page);
  if (!recs) return null;
  const px = xPoints * sync.perPoint;
  const py = yPoints * sync.perPoint;

  // the innermost line of text under the click, or else the nearest one
  let box = -1;
  let score = Infinity;
  recs.forEach((r, i) => {
    if (r.kind !== "(") return;
    const x0 = Math.min(r.x, r.x + r.w);
    const x1 = Math.max(r.x, r.x + r.w);
    const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
    const dy = py < r.y - r.h ? r.y - r.h - py : py > r.y + r.d ? py - r.y - r.d : 0;
    const value = (dy * 4 + dx) * 1e3 + (x1 - x0) * (r.h + r.d) * 1e-12;
    if (value < score) {
      score = value;
      box = i;
    }
  });
  if (box < 0) return null;

  // text inside that box tells the line more exactly than the box does
  const inside = (i: number) => {
    for (let p = recs[i].parent; p >= 0; p = recs[p].parent) if (p === box) return true;
    return false;
  };
  let best: Rec = recs[box];
  let distance = Infinity;
  recs.forEach((r, i) => {
    if (r.kind === "(" || r.kind === "[" || r.line <= 0 || !inside(i)) return;
    const d = Math.abs(r.x + (r.kind === "k" ? r.w / 2 : 0) - px);
    if (d < distance) {
      distance = d;
      best = r;
    }
  });
  return { tag: best.tag, line: best.line };
}
