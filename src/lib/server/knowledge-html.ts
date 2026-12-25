/**
 * Small, safe Markdown to HTML for approved knowledge documents. Everything is
 * escaped first; only the few constructs below become tags, and links must be
 * plain http(s) or site-relative.
 */

/** Some imported guides were stored on one line with a literal backslash-n for each line break. */
export function restoreLineBreaks(value: string | null | undefined): string {
  const text = String(value ?? "").replace(/\r\n?/g, "\n");
  return text.includes("\n") ? text : text.replace(/\\n/g, "\n");
}

/** Plain one-line text for previews, search results and page descriptions. */
export function knowledgePlainText(value: string | null | undefined): string {
  return restoreLineBreaks(value)
    .replace(/^\s*```.*$/gm, "")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const escapeHtml = (value: string) => value
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function inline(value: string): string {
  // Code spans are set aside first so bold or a link can wrap around them.
  const code: string[] = [];
  const text = value.replace(/\u0000/g, "").replace(/`([^`]+)`/g, (_m, body: string) => `\u0000${code.push(body) - 1}\u0000`);
  return escapeHtml(text)
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|\/(?!\/))[^\s)]+)\)/g, (_m, label, href) =>
      `<a href="${href}"${href.startsWith("/") ? "" : ' rel="noopener noreferrer"'}>${label}</a>`)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\u0000(\d+)\u0000/g, (_m, index) => `<code>${escapeHtml(code[Number(index)] ?? "")}</code>`);
}

const LIST_ITEM = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/;
const isTableRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());

export function renderKnowledgeHtml(value: string | null | undefined): string {
  const lines = restoreLineBreaks(value).split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) out.push(`<p>${inline(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const heading = /^\s*#{1,6}\s+(.+?)\s*$/.exec(line);
    if (heading) { flush(); out.push(`<h3>${inline(heading[1])}</h3>`); continue; }
    if (isTableRow(line) && /^[\s|:-]+$/.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("-")) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      i += 1;
      while (i + 1 < lines.length && isTableRow(lines[i + 1])) rows.push(cells(lines[++i]));
      out.push(`<div style="overflow-x:auto"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${
        rows.map((row) => `<tr>${row.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first) {
      flush();
      const tag = first[1] ? "ul" : "ol";
      const items = [first[2]];
      while (i + 1 < lines.length) {
        const next = LIST_ITEM.exec(lines[i + 1]);
        if (next && Boolean(next[1]) === (tag === "ul")) { items.push(next[2]); i += 1; continue; }
        if (!next && /^\s{2,}\S/.test(lines[i + 1])) { items[items.length - 1] += ` ${lines[++i].trim()}`; continue; }
        break;
      }
      out.push(`<${tag}>${items.map((item) => `<li>${inline(item)}</li>`).join("")}</${tag}>`);
      continue;
    }
    paragraph.push(line.trim().replace(/^>\s?/, ""));
  }
  flush();
  return out.join("\n");
}
