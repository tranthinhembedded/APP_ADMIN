// Hiển thị Markdown gọn cho tài liệu dự án: tiêu đề, danh sách, checklist, bảng, code, trích dẫn, link, ảnh.
// Tự viết, không chèn HTML thô nên không có nguy cơ chạy script lạ.
import type { ReactNode } from "react";

type LinkFn = (url: string) => void;
interface Opts {
  onLink: LinkFn; // link http(s)
  onRelLink?: LinkFn; // link tương đối (VD: SO_DO.md); không có thì chỉ hiện chữ
  image?: (src: string) => string | null; // đổi đường dẫn ảnh tương đối thành địa chỉ tải được
}
const isWeb = (u: string) => /^https?:\/\//i.test(u);
const wordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);

function inline(text: string, o: Opts, key = 0): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(!\[([^\]]*)\]\(([^)\s]+)\))|(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*]+\*|_[^_]+_)|(\[([^\]]+)\]\(([^)\s]+)\))/g;
  let last = 0, m: RegExpExecArray | null, k = key;
  while ((m = re.exec(text))) {
    const t = m[0];
    // _ nằm giữa chữ (tên file h1_kien_truc.png) không phải chữ nghiêng
    if (m[6] && t[0] === "_" && (wordChar(text[m.index - 1]) || wordChar(text[m.index + t.length]))) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) {
      const src = isWeb(m[3]) ? m[3] : o.image?.(m[3]) ?? null;
      out.push(src ? <img key={k++} className="md-img" src={src} alt={m[2]} loading="lazy" />
        : <span key={k++} className="muted">[ảnh: {m[3]}]</span>);
    }
    else if (m[4]) out.push(<code key={k++}>{t.slice(1, -1)}</code>);
    else if (m[5]) out.push(<b key={k++}>{inline(t.slice(2, -2), o, k * 100)}</b>);
    else if (m[6]) out.push(<i key={k++}>{inline(t.slice(1, -1), o, k * 100)}</i>);
    else if (m[7]) {
      const label = m[8], url = m[9];
      const go = isWeb(url) ? o.onLink : o.onRelLink;
      out.push(go ? <a key={k++} href={url} onClick={(e) => { e.preventDefault(); go(url); }}>{label}</a> : label);
    }
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (l: string) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/** onToggle(lineIndex) khi bấm ô checklist "- [ ]" trong chế độ xem. */
export function Markdown({ text, onLink, onRelLink, image, onToggle }: {
  text: string; onLink: LinkFn; onRelLink?: LinkFn; image?: (src: string) => string | null; onToggle?: (line: number) => void;
}) {
  const o: Opts = { onLink, onRelLink, image };
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0, k = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) {
      const buf: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) buf.push(lines[i]);
      i++;
      blocks.push(<pre key={k++}><code>{buf.join("\n")}</code></pre>);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(l);
    if (h) { const T = (["h1", "h2", "h3"] as const)[h[1].length - 1]; blocks.push(<T key={k++}>{inline(h[2], o)}</T>); i++; continue; }
    if (/^\s*(---|\*\*\*)\s*$/.test(l)) { blocks.push(<hr key={k++} />); i++; continue; }
    if (/^>\s?/.test(l)) {
      const buf: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) buf.push(lines[i].replace(/^>\s?/, ""));
      blocks.push(<blockquote key={k++}>{inline(buf.join(" "), o)}</blockquote>);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
      const head = cells(l);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) rows.push(cells(lines[i]));
      blocks.push(
        <table key={k++}><thead><tr>{head.map((c, j) => <th key={j}>{inline(c, o)}</th>)}</tr></thead>
          <tbody>{rows.map((r, a) => <tr key={a}>{r.map((c, j) => <td key={j}>{inline(c, o)}</td>)}</tr>)}</tbody></table>);
      continue;
    }
    if (/^\s*([-*]|\d+\.)\s+/.test(l)) {
      const ordered = /^\s*\d+\./.test(l);
      const items: ReactNode[] = [];
      for (; i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]); i++) {
        const body = lines[i].replace(/^\s*([-*]|\d+\.)\s+/, "");
        const c = /^\[( |x|X)\]\s*(.*)$/.exec(body);
        const line = i;
        items.push(c
          ? <li key={i} className={`task ${c[1] !== " " ? "done" : ""}`}>
              <button className="mbox" onClick={() => onToggle?.(line)} aria-label="Đánh dấu">{c[1] !== " " ? "✓" : ""}</button>
              <span>{inline(c[2], o)}</span></li>
          : <li key={i}>{inline(body, o)}</li>);
      }
      blocks.push(ordered ? <ol key={k++}>{items}</ol> : <ul key={k++}>{items}</ul>);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    const buf: string[] = [];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,3}\s|```|>|\s*([-*]|\d+\.)\s|\s*\|)/.test(lines[i]); i++) buf.push(lines[i]);
    if (!buf.length) { buf.push(lines[i]); i++; }
    blocks.push(<p key={k++}>{inline(buf.join(" "), o)}</p>);
  }
  return <div className="md">{blocks}</div>;
}

/** Đảo trạng thái "- [ ]" / "- [x]" ở dòng line. */
export const toggleTaskLine = (text: string, line: number) =>
  text.replace(/\r\n/g, "\n").split("\n").map((l, i) =>
    i !== line ? l : l.replace(/\[( |x|X)\]/, (m) => (m === "[ ]" ? "[x]" : "[ ]"))).join("\n");
