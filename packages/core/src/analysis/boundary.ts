import { evJira } from './context.js';
import type { FindingDraft, Rule } from './rules.js';

/**
 * AC-005, a threshold without a scenario at its boundary (TODO.md, source: "Failing Example as the Start of a Spec",
 * 2026-10-28: a discount "od 100,00" was built as `>` instead of `>=`, and only an example of exactly 100,00 caught
 * it). An acceptance criterion or business rule that sets a numeric threshold ("co najmniej / powyżej / do N",
 * "at least / above / up to N", `≥`, `>`) needs some criterion or rule that gives N itself or a value just on the
 * other side of it; without one, the rule asks whether exactly N meets the condition.
 */

interface Phrase {
  /** Regular expression source of the words before the number. */
  words: string;
  /** The words alone do not say whether N itself meets the condition ("powyżej", "do", "above", "up to"). */
  open: boolean;
}

const PHRASES: Phrase[] = [
  { words: 'co\\s*najmniej|nie\\s+mniej\\s+niż|minimum|minimalnie|nie\\s+więcej\\s+niż|najwyżej|maksymalnie|maksimum|więcej\\s+niż|mniej\\s+niż', open: false },
  { words: 'at\\s+least|at\\s+most|no\\s+(?:more|less|fewer)\\s+than|not\\s+(?:more|less|fewer)\\s+than|(?:a\\s+)?(?:minimum|maximum)(?:\\s+of)?|more\\s+than|greater\\s+than|less\\s+than|fewer\\s+than', open: false },
  { words: 'powyżej|ponad|poniżej|od|do', open: true },
  { words: 'above|over|below|under|up\\s+to|from', open: true },
];
const NUMBER = '(\\d+(?:[.,]\\d+)?)';
/** Not a date, a time or a version ("do 1.12.2026", "do 10:00", "od 2.0.1"). */
const NOT_DATE = '(?!\\d|[.,:/-]\\d)';
const SYMBOL = new RegExp(`(≥|≤|>=|<=|=<|=>|>|<)\\s*${NUMBER}${NOT_DATE}`, 'gu');
const WORDED = PHRASES.map((p) => ({ ...p, re: new RegExp(`(?<![\\p{L}\\d])(${p.words})\\s+${NUMBER}${NOT_DATE}`, 'giu') }));
/** Words that settle whether N itself counts ("do 14 dni włącznie", "above 100 exclusive", "100 or more"). */
const CLARIFIED = /^\s*\S*\s*(?:\S+\s+)?(?:włącznie|wyłącznie|inclusive|inclusively|exclusive|or\s+(?:more|less|fewer|above|below)|lub\s+(?:więcej|mniej)|i\s+(?:więcej|mniej))\b/iu;
const ANY_NUMBER = /\d+(?:[.,]\d+)?/g;
const UPPER = /^(?:<|≤|=<|at\s+most|no\s+more|not\s+more|(?:a\s+)?maximum|less|fewer|below|under|up\s+to|najwyżej|maksym|nie\s+więcej|mniej|poniżej|do\b)/iu;

export interface Threshold {
  /** The phrase as written, e.g. "co najmniej 100,00". */
  phrase: string;
  value: number;
  /** As written ("100,00"). */
  written: string;
  /** One unit of the last written digit: 1 for "100", 0.01 for "100,00". */
  step: number;
  /** The wording leaves open whether the value itself meets the condition. */
  open: boolean;
  /** An upper bound ("up to", "do", ≤): the other side lies above the value. */
  upper: boolean;
  /** Where the number stands in the text, so examples skip it. */
  numberAt: number;
}

const toNumber = (s: string) => Number(s.replace(',', '.'));
const decimalsOf = (s: string) => /[.,](\d+)$/.exec(s)?.[1]!.length ?? 0;

/** The numeric thresholds of a line, in order. */
export function thresholdsIn(text: string): Threshold[] {
  const out: Threshold[] = [];
  const add = (m: RegExpExecArray, open: boolean) => {
    const written = m[2]!;
    const numberAt = m.index + m[0].length - written.length;
    if (out.some((t) => t.numberAt === numberAt)) return;
    const clarified = CLARIFIED.test(text.slice(numberAt + written.length));
    out.push({ phrase: m[0], value: toNumber(written), written, step: 10 ** -decimalsOf(written), open: open && !clarified, upper: UPPER.test(m[1]!), numberAt });
  };
  for (const m of text.matchAll(SYMBOL)) add(m, false);
  for (const { re, open } of WORDED) for (const m of text.matchAll(re)) add(m, open);
  return out.sort((a, b) => a.numberAt - b.numberAt);
}

/** Numbers a line gives as examples: every number except the thresholds' own. */
function examplesIn(text: string): number[] {
  const own = new Set(thresholdsIn(text).map((t) => t.numberAt));
  return [...text.matchAll(ANY_NUMBER)].filter((m) => !own.has(m.index)).map((m) => toNumber(m[0]));
}

/** An example of the value itself, or one at most one step on the other side. */
export function coversBoundary(t: Threshold, examples: number[]): boolean {
  const eps = t.step / 1000;
  return examples.some((x) => Math.abs(x - t.value) <= t.step + eps);
}

function formatLike(n: number, t: Threshold): string {
  const s = n.toFixed(decimalsOf(t.written));
  return t.written.includes(',') ? s.replace('.', ',') : s;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const BOUNDARY_RULES: Rule[] = [
  {
    id: 'AC-005',
    name: 'Scenario at the threshold',
    description:
      'An acceptance criterion or business rule with a numeric threshold ("co najmniej / powyżej / do N", "at least / above / up to N", ≥, >) needs a criterion or rule that gives N or a value just on the other side.',
    appliesTo: ['story'],
    run: (c) => {
      const lines = [...c.r.acceptanceCriteria, ...c.r.businessRules];
      const examples = lines.flatMap(examplesIn);
      const out: FindingDraft[] = [];
      const seen = new Set<string>();
      for (const line of lines)
        for (const t of thresholdsIn(line)) {
          const key = `${t.phrase.toLowerCase().replace(/\s+/g, ' ')}`;
          if (seen.has(key) || coversBoundary(t, examples)) continue;
          seen.add(key);
          const quote = line.length > 140 ? `${line.slice(0, 137)}…` : line;
          const other = formatLike(t.upper ? t.value + t.step : t.value - t.step, t);
          out.push({
            disc: key,
            category: 'MISSING_COVERAGE',
            severity: 'warning',
            dimension: 'requirements',
            title: `No scenario at the threshold "${t.phrase}"`,
            explanation:
              `"${quote}" sets a threshold at ${t.written}, but no acceptance criterion or business rule gives ${t.written} itself or a value just on the other side (such as ${other}). ` +
              (t.open ? `"${t.phrase.replace(/\s*[\d.,]+$/, '')}" alone does not say whether ${t.written} meets the condition. ` : '') +
              'A boundary built as > instead of ≥ passes every example away from the threshold.',
            evidence: [evJira(c.r, new RegExp(escapeRe(t.phrase), 'i'))],
            question: { text: `Does exactly ${t.written} meet "${t.phrase}" in "${c.r.title}"?`, options: [`Yes — ${t.written} meets it`, `No — ${t.written} does not meet it`, "Don't know"], topic: 'acceptance criteria' },
          });
        }
      return out.slice(0, 3);
    },
  },
];
