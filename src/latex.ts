// Plain text helpers: outline, word count, maths detection and error messages.

export type Heading = { level: number; title: string; line: number };
export type Problem = { file: string; line: number; message: string; hint: string };

const LEVELS: Record<string, number> = {
  part: 0, chapter: 0, section: 1, subsection: 2, subsubsection: 3,
};

const stripComment = (line: string) => line.replace(/(^|[^\\])%.*$/, "$1");

// Reads the text of a {...} group that starts just after its opening brace
function group(text: string, start: number) {
  let depth = 1;
  let i = start;
  for (; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) break;
  }
  return text.slice(start, i);
}

export function outline(source: string): Heading[] {
  const found: Heading[] = [];
  const pattern =
    /\\(part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{|\\begin\{frame\}(?:<[^>]*>)?(?:\[[^\]]*\])?\{|\\frametitle\{/g;
  source.split("\n").forEach((raw, index) => {
    const line = stripComment(raw);
    for (const match of line.matchAll(pattern)) {
      found.push({
        level: match[1] ? LEVELS[match[1]] : 2,
        title: group(line, (match.index ?? 0) + match[0].length),
        line: index + 1,
      });
    }
  });
  return found;
}

export function countWords(source: string) {
  const body = source.split("\\begin{document}").pop() ?? "";
  const text = body
    .split("\n")
    .map(stripComment)
    .join("\n")
    .replace(/\\begin\{(equation|align|gather)\*?\}[\s\S]*?\\end\{\1\*?\}/g, " ")
    .replace(/\\\[[\s\S]*?\\\]/g, " ")
    .replace(/(?<!\\)\$[^$]*\$/g, " ")
    .replace(/\\(begin|end|label|ref|eqref|cite[tp]?|includegraphics|usepackage)\*?(\[[^\]]*\])?\{[^}]*\}/g, " ")
    .replace(/\\[a-zA-Z]+\*?/g, " ");
  return text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}'’-]*/gu)?.length ?? 0;
}

// Is the cursor already inside maths? Takes the text before the cursor.
export function inMath(before: string) {
  const text = before.split("\n").map(stripComment).join("\n").replace(/\\\\|\\\$/g, "");
  const paragraph = text.split(/\n\s*\n/).pop() ?? "";
  if ((paragraph.match(/\$/g)?.length ?? 0) % 2 === 1) return true;
  const count = (p: RegExp) => text.match(p)?.length ?? 0;
  return (
    count(/\\\[/g) > count(/\\\]/g) ||
    count(/\\\(/g) > count(/\\\)/g) ||
    count(/\\begin\{(equation|align|gather|multline)\*?\}/g) >
      count(/\\end\{(equation|align|gather|multline)\*?\}/g)
  );
}

const HINTS: [RegExp, string][] = [
  [/Missing \\begin\{document\}/, "Add \\documentclass{...} and \\begin{document} above your text."],
  [/no legal \\end found/, "Add \\end{document} as the last line."],
  [/Undefined control sequence/, "A command here is misspelled, or its package is not loaded."],
  [/File `[^']+' not found/, "Check the file or package name. A new package needs internet the first time."],
  [/Missing \$ inserted/, "A maths symbol such as _ or ^ is outside maths. Use $...$, or write \\_ in text."],
  [/Misplaced alignment tab/, "To print an ampersand, write \\&."],
  [/ended by \\end/, "A \\begin and \\end do not match."],
  [/Environment .* undefined/, "This environment is misspelled, or its package is not loaded."],
  [/Runaway argument|Missing \} inserted|Extra \}|Too many \}/, "Check that every { has a matching }."],
  [/Lonely \\item|missing \\item/, "Lists need \\item inside \\begin{itemize} or \\begin{enumerate}."],
];

export function explain(log: string): Problem | null {
  const located = log.match(/^error: (.+?):(\d+): (.*)$/m);
  const message = located?.[3] ?? log.match(/no legal \\end found/)?.[0];
  if (!message) return null;
  return {
    file: located?.[1] ?? "",
    line: Number(located?.[2] ?? 0),
    message,
    hint: HINTS.find(([pattern]) => pattern.test(message))?.[1] ?? "",
  };
}
