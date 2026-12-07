/** Lightweight, dependency-free text utilities for semantic-ish matching. */

const STOPWORDS = new Set(
  `a an the and or but if then else when while of to in on at by for with from into onto as is are was were be been being
  this that these those it its it's he she they them we you your our their his her i me my mine us
  can could should would will shall may might must do does did done have has had not no yes so than too very just
  all any each every some such only own same other more most less least few many much
  user users able allow allows allowed via per also about after before during over under again further once here there
  what which who whom why how where new using use used make made get gets got see shown show shows
  given then story task epic as want so that acceptance criteria`.split(/\s+/),
);

/** Very small suffix stripper — good enough to match retry/retries/retried. */
export function stem(word: string): string {
  let w = word;
  if (w.length > 5 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
  else if (w.length > 5 && w.endsWith('ied')) w = w.slice(0, -3) + 'y';
  else if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  else if (w.length > 4 && w.endsWith('es') && !w.endsWith('ses')) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  return w;
}

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? [])
    .filter((t) => !STOPWORDS.has(t) && t.length > 2)
    .map(stem);
}

export type Vector = Map<string, number>;

export class TfIdf {
  private df = new Map<string, number>();
  private docs = 0;

  constructor(corpus: string[]) {
    for (const doc of corpus) {
      this.docs++;
      for (const t of new Set(tokenize(doc))) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    }
  }

  vector(text: string): Vector {
    const tf = new Map<string, number>();
    for (const t of tokenize(text)) tf.set(t, (tf.get(t) ?? 0) + 1);
    const v: Vector = new Map();
    for (const [t, n] of tf) {
      const idf = Math.log((this.docs + 1) / ((this.df.get(t) ?? 0) + 1)) + 1;
      v.set(t, (1 + Math.log(n)) * idf);
    }
    return v;
  }
}

export function cosine(a: Vector, b: Vector): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const [, x] of a) na += x * x;
  for (const [, y] of b) nb += y * y;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const [t, x] of small) {
    const y = big.get(t);
    if (y) dot += x * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Top shared terms between two vectors (for explainability). */
export function sharedTerms(a: Vector, b: Vector, n = 4): string[] {
  const out: [string, number][] = [];
  for (const [t, x] of a) {
    const y = b.get(t);
    if (y) out.push([t, x * y]);
  }
  return out
    .sort((p, q) => q[1] - p[1])
    .slice(0, n)
    .map(([t]) => t);
}

/** FNV-1a 32-bit — stable content hash for drift detection and ids. */
export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function excerpt(text: string, needle: RegExp, radius = 90): string | undefined {
  const m = needle.exec(text);
  if (!m) return undefined;
  const start = Math.max(0, m.index - radius);
  const end = Math.min(text.length, m.index + m[0].length + radius);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ').trim() + (end < text.length ? '…' : '');
}

/** Split text into sentences / bullet lines. */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[\s*•\-–\d.)]+/, '').trim())
    .filter((s) => s.length > 3);
}

/** Named entities Confluence storage format uses for typography; `&nbsp;` becomes a plain space. */
const ENTITIES: Record<string, string> = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  mdash: '—', ndash: '–', hellip: '…', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', laquo: '«', raquo: '»',
  larr: '←', rarr: '→', harr: '↔', uarr: '↑', darr: '↓', le: '≤', ge: '≥', ne: '≠',
  times: '×', divide: '÷', plusmn: '±', deg: '°', euro: '€', pound: '£', sect: '§', para: '¶',
  copy: '©', reg: '®', trade: '™', oacute: 'ó', Oacute: 'Ó',
};

/** One pass, so `&amp;lt;` stays `&lt;`; unknown or invalid entities are left as they are. */
function decodeEntities(text: string): string {
  return text.replace(/&(#[xX][0-9a-fA-F]+|#\d+|[A-Za-z]+);/g, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name] ?? whole;
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

interface Cell {
  header: boolean;
  span: number;
  rows: number;
  text: string;
}

/** A row laid out in columns: a cell from a row above that spans this one keeps its place (and its text). */
interface Placed {
  col: number;
  cell: Cell;
}

/** A cell's text as one line: inner tags and line breaks become spaces. */
function cellText(inner: string): string {
  return decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function tableRows(table: string): { rows: Cell[][]; headRows: number } {
  const rows: Cell[][] = [];
  let headRows = 0;
  const parts = /<thead\b[^>]*>([\s\S]*?)<\/thead>/i.exec(table);
  for (const m of table.matchAll(/<tr\b[^>]*>([\s\S]*?)(?=<\/tr>|<tr\b|<\/t(?:head|body|foot)>|$)/gi)) {
    const cells: Cell[] = [];
    for (const c of m[1]!.matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)(?=<\/t[hd]>|<t[hd]\b|$)/gi)) {
      const attr = (name: string) => Math.min(Math.max(Number(new RegExp(`\\b${name}\\s*=\\s*["']?(\\d+)`, 'i').exec(c[2]!)?.[1] ?? 1), 1), 50);
      cells.push({ header: c[1]!.toLowerCase() === 'th', span: attr('colspan'), rows: attr('rowspan'), text: cellText(c[3]!) });
    }
    if (!cells.length) continue;
    if (parts && m.index! >= parts.index && m.index! < parts.index + parts[0].length) headRows = rows.length + 1;
    rows.push(cells);
  }
  if (!headRows && rows[0]?.every((c) => c.header)) headRows = 1;
  return { rows, headRows };
}

function placeRows(rows: Cell[][]): Placed[][] {
  const carried: { cell: Cell; left: number }[] = [];
  return rows.map((row) => {
    const placed: Placed[] = [];
    let col = 0;
    const next = (): number => {
      while (carried[col]?.left) {
        placed.push({ col, cell: carried[col]!.cell });
        carried[col]!.left--;
        col += carried[col]!.cell.span;
      }
      return col;
    };
    for (const cell of row) {
      const at = next();
      placed.push({ col: at, cell });
      if (cell.rows > 1) carried[at] = { cell, left: cell.rows - 1 };
      col = at + cell.span;
    }
    next();
    return placed.sort((a, b) => a.col - b.col);
  });
}

/**
 * A table with a header (a `<thead>` row, else a first row of `<th>` only) becomes one line per row,
 * `Plan: Pro; Limit EU: 5`, so a row reads as a sentence the claim extractors understand. A header cell
 * spanning several columns names each of them; a data cell spanning columns takes their headers, joined
 * by " / ". A table without a header stays one line per row, cells separated by spaces.
 */
function tableToText(table: string): string {
  const { rows, headRows } = tableRows(table);
  if (!headRows) return rows.map((r) => r.map((c) => c.text).filter(Boolean).join(' ')).join('\n');
  const grid = placeRows(rows);
  const headers: string[] = [];
  for (const row of grid.slice(0, headRows))
    for (const { col, cell } of row) {
      if (!cell.text) continue;
      for (let i = col; i < col + cell.span; i++) if (!headers[i]?.endsWith(cell.text)) headers[i] = headers[i] ? `${headers[i]} ${cell.text}` : cell.text;
    }
  const lines: string[] = [];
  for (const row of grid.slice(headRows)) {
    const pairs: string[] = [];
    for (const { col, cell: c } of row) {
      const names = [...new Set(headers.slice(col, col + c.span).filter(Boolean))];
      if (!c.text) continue;
      pairs.push(names.length ? `${names.join(' / ')}: ${c.text}` : c.text);
    }
    if (pairs.length) lines.push(pairs.join('; '));
  }
  return lines.join('\n');
}

/** Innermost tables first, so a table nested in a cell is read as that cell's text. */
function replaceTables(html: string): string {
  let out = html;
  for (let i = 0; i < 20; i++) {
    const next = out.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi, (_, inner: string) => `\n${escapeText(tableToText(inner))}\n`);
    if (next === out) break;
    out = next;
  }
  return out;
}

/** Table text goes back into the HTML, so it is re-escaped for the one decoding pass after. */
function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function htmlToText(html: string): string {
  return decodeEntities(
    replaceTables(html)
      .replace(/<\s*(br|\/p|\/li|\/h\d|\/tr|\/div)\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '\n- ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .trim();
}
