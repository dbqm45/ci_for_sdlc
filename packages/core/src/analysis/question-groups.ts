import { createHash } from 'node:crypto';
import type { Finding, GroupProposal, ItemAnalysis, MeToo, QuestionGroup } from '../model.js';

/**
 * R3 (docs/REFINEMENT-PLAN.md): questions of one work item that ask the same thing — people's questions and the
 * engine's — proposed as a group, merged only by a person, and split or undone at any time. The comparison is
 * deterministic (shared content words), so a proposal can always be explained: its reason lists the shared words.
 */

/** Two questions count as the same when this share of their content words (Jaccard) is shared… */
export const GROUP_SIMILARITY = 0.4;
/** …and at least this many words are. */
const MIN_SHARED = 2;

// Words that carry no subject in English and Polish refinement questions.
const STOP = new Set(
  (
    'the a an and or but if then than what which who whom whose when where why how does do did is are was were be been being will would should shall can could may might must ' +
    'this that these those there here with without for from into onto about over under after before during to of in on at by as it its we our you your they their he she them ' +
    'not no yes any all some each every other more most less also just only still yet very much many such same so too need needs happen happens happened case ' +
    'user users see sees show shows shown ' +
    'czy jak jaki jaka jakie jakim jakiej kto co gdy kiedy gdzie dlaczego czemu ile który która które którym którego których jest są był była było będzie będą być ' +
    'to ten ta te tego tej tym tych się nie tak oraz lub albo ale jeśli jeżeli wtedy też także już jeszcze tylko dla przez przy pod nad bez od do na w z ze za po o u i a ' +
    'ma mają można musi muszą powinien powinna powinno trzeba nas nam was wam ich im jego jej mu go'
  ).split(' '),
);

// What a question asks for. Two questions about the same words but asking who versus when are not the same question.
const ASKS: Record<string, string> = {
  who: 'who', whom: 'who', kto: 'who', kogo: 'who', komu: 'who',
  when: 'when', kiedy: 'when',
  where: 'where', gdzie: 'where',
  why: 'why', dlaczego: 'why', czemu: 'why',
  many: 'count', much: 'count', ile: 'count',
};

/** The first word that says what the question asks for (who, when, where, why, how many), if any. */
function asksFor(text: string): string | undefined {
  for (const w of text.toLowerCase().match(/[\p{L}]+/gu) ?? []) if (ASKS[w]) return ASKS[w];
  return undefined;
}

/** The content words of a question, cut to a five-letter stem so that inflections (card/cards, karta/karty) meet. */
export function questionStems(text: string): Map<string, string> {
  const out = new Map<string, string>();
  // "times out" and "timeout" are one word for the comparison.
  const normal = text.toLowerCase().replace(/\btime[sd]?[- ]out\b/g, 'timeout');
  for (const w of normal.match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (w.length < 3 || STOP.has(w)) continue;
    const stem = w.slice(0, 5);
    if (!out.has(stem)) out.set(stem, w);
  }
  return out;
}

/** How alike two questions are (Jaccard of their stems) and the words they share, in the first question's form. */
export function questionSimilarity(a: string, b: string): { score: number; shared: string[] } {
  const x = questionStems(a);
  const y = questionStems(b);
  const shared = [...x.keys()].filter((s) => y.has(s));
  const union = new Set([...x.keys(), ...y.keys()]).size;
  return { score: union ? shared.length / union : 0, shared: shared.map((s) => x.get(s)!) };
}

/** Whether two questions ask the same thing: enough shared content words, and not one asking who and the other when. */
export const isSameQuestion = (a: string, b: string) => sameQuestion(a, b).same;

function sameQuestion(a: string, b: string): { same: boolean; shared: string[] } {
  const s = questionSimilarity(a, b);
  const x = asksFor(a);
  const y = asksFor(b);
  return { same: s.score >= GROUP_SIMILARITY && s.shared.length >= MIN_SHARED && (!x || !y || x === y), shared: s.shared };
}

export const groupId = (members: readonly string[]) => `qg-${createHash('sha256').update([...members].sort().join('|')).digest('hex').slice(0, 12)}`;

const RANK = { critical: 0, warning: 1, info: 2 } as const;

const askable = (f: Finding) => f.status === 'open' && !!f.question && !f.mergedInto;

/**
 * Which question stands for a group: the engine's when there is one (the most severe; it counts for readiness as it
 * is), else an accepted person's question, else the oldest. So a merge never hides a finding that counts behind one that does not.
 */
export function choosePrimary(findings: readonly Finding[]): Finding {
  const engine = findings.filter((f) => !f.human).sort((a, b) => RANK[a.severity] - RANK[b.severity])[0];
  if (engine) return engine;
  const byAge = [...findings].sort((a, b) => a.human!.askedAt.localeCompare(b.human!.askedAt));
  return byAge.find((f) => f.human!.accepted) ?? byAge[0]!;
}

/**
 * R4: who else said "this is my question too", per finding, in the order they said it; the asking person is left out.
 * A count of people, never a ranking: nothing is sorted by it.
 */
export function applyMeToo(a: ItemAnalysis, meToo: readonly MeToo[]) {
  for (const f of a.findings) {
    delete f.alsoAsked;
    const names = [...new Set(meToo.filter((m) => m.itemKey === a.key && m.findingId === f.id).map((m) => m.by))].filter((n) => n !== f.human?.author);
    if (names.length) f.alsoAsked = names;
  }
}

/**
 * The item's merged groups on its findings: every other member points to the primary (`mergedInto`) and takes its
 * outcome once the primary's question is decided; the primary lists the members with their own words and authors.
 * A group with fewer than two findings left (a finding disappeared) is ignored.
 */
export function applyGroups(a: ItemAnalysis, groups: readonly QuestionGroup[]) {
  for (const f of a.findings) {
    delete f.mergedInto;
    delete f.group;
  }
  const byId = new Map(a.findings.map((f) => [f.id, f]));
  for (const g of groups) {
    if (g.itemKey !== a.key || g.state !== 'merged') continue;
    const members = g.members.flatMap((id) => (byId.has(id) && !byId.get(id)!.mergedInto && !byId.get(id)!.group ? [byId.get(id)!] : []));
    if (members.length < 2) continue;
    const primary = members.find((f) => f.id === g.primary) ?? choosePrimary(members);
    primary.group = {
      id: g.id,
      reason: g.reason,
      mergedBy: g.by,
      members: members.map((f) => ({
        findingId: f.id,
        text: f.human?.original ?? f.question?.text ?? f.title,
        origin: f.origin ?? 'rule',
        ...(f.human && { author: f.human.author }),
      })),
    };
    // R4: everyone who asked a merged question, or said it was theirs too, now stands behind the primary.
    const people = [...new Set(members.flatMap((f) => [...(f.human ? [f.human.author] : []), ...(f.alsoAsked ?? [])]))].filter((n) => n !== primary.human?.author);
    if (people.length) primary.alsoAsked = people;
    for (const f of members) {
      if (f === primary) continue;
      f.mergedInto = primary.id;
      if (primary.status !== 'open' && f.status === 'open') {
        f.status = primary.status;
        if (primary.resolution) f.resolution = primary.resolution;
      }
    }
  }
}

/**
 * Groups to propose on the item: open questions that ask the same thing, at least one of them a person's, none already
 * in a merged group, and not a set a person said is not the same (rejected), took apart (undone) or split a question off.
 */
export function proposeGroups(a: ItemAnalysis, groups: readonly QuestionGroup[]): GroupProposal[] {
  const mine = groups.filter((g) => g.itemKey === a.key);
  // A person said these are not the same: a whole declined or undone set, or a question split off from its group.
  const declined = (x: string, y: string) =>
    mine.some((g) => {
      const split = (g.split ?? []).map((s) => s.findingId);
      const all = new Set([...g.members, ...split]);
      if (!all.has(x) || !all.has(y)) return false;
      return g.state !== 'merged' || split.includes(x) || split.includes(y);
    });
  const candidates = a.findings.filter((f) => askable(f) && !f.group);
  const parent = new Map(candidates.map((f) => [f.id, f.id]));
  const root = (id: string): string => (parent.get(id) === id ? id : root(parent.get(id)!));
  const shared = new Map<string, Set<string>>();
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const x = candidates[i]!;
      const y = candidates[j]!;
      if (!x.human && !y.human) continue;
      const s = sameQuestion(x.question!.text, y.question!.text);
      if (!s.same) continue;
      if (declined(x.id, y.id)) continue;
      parent.set(root(y.id), root(x.id));
      const words = shared.get(x.id) ?? new Set<string>();
      for (const w of s.shared) words.add(w);
      shared.set(x.id, words);
    }
  }
  const clusters = new Map<string, Finding[]>();
  for (const f of candidates) clusters.set(root(f.id), [...(clusters.get(root(f.id)) ?? []), f]);
  return [...clusters.values()]
    .filter((c) => c.length > 1 && c.some((f) => f.human))
    .map((c) => {
      const members = c.map((f) => f.id);
      const words = [...new Set(c.flatMap((f) => [...(shared.get(f.id) ?? [])]))].slice(0, 6);
      return {
        id: groupId(members),
        members: c.map((f) => ({ findingId: f.id, text: f.human?.original ?? f.question!.text, origin: f.origin ?? 'rule', ...(f.human && { author: f.human.author }) })),
        primary: choosePrimary(c).id,
        reason: `They share the words ${words.map((w) => `“${w}”`).join(', ')}.`,
      };
    });
}
