import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  analyzeProject,
  choosePrimary,
  DEFAULT_POLICY,
  groupId,
  HUMAN_QUESTION_RULE,
  isSameQuestion,
  questionSimilarity,
  recordDecision,
  type Decision,
  type Finding,
  type HumanQuestion,
  type ProjectContext,
  type QuestionGroup,
} from '../src/index.js';

// R3 (docs/REFINEMENT-PLAN.md): questions of one item that ask the same thing are proposed as a group; a person
// merges, declines, splits or undoes it. The comparison is deterministic and explained by the words it shares.

const NOW = new Date('2026-12-07T10:00:00Z');

function project(): ProjectContext {
  return {
    project: { key: 'PAY', name: 'Payments' },
    requirements: [
      {
        key: 'PAY-1',
        type: 'story',
        title: 'Pay with a saved card',
        description: 'The customer pays with a saved card. The app sends the payment request to the payment service and the customer can retry the payment.',
        acceptanceCriteria: ['Given a saved card, when the customer pays, then the order is confirmed.'],
        businessRules: [],
        status: 'To Do',
        labels: [],
        components: [],
        links: [],
        remoteLinks: [],
        updatedAt: '2026-10-20T00:00:00Z',
        url: 'https://jira.example.com/browse/PAY-1',
      },
    ],
    documents: [],
    frames: [],
    fetchedAt: NOW.toISOString(),
  };
}

const human = (id: string, text: string, over: Partial<HumanQuestion> = {}): HumanQuestion => ({
  id,
  itemKey: 'PAY-1',
  text,
  author: 'Ola',
  askedAt: `2026-12-0${id.slice(-1)}T09:00:00Z`,
  accepted: false,
  ...over,
});

const run = async (opts: { questions?: HumanQuestion[]; groups?: QuestionGroup[]; decisions?: Decision[] } = {}) => {
  const { result } = await analyzeProject(project(), { now: NOW, policy: DEFAULT_POLICY, humanQuestions: opts.questions ?? [], questionGroups: opts.groups, decisions: opts.decisions });
  return result.items.find((i) => i.key === 'PAY-1')!;
};

const hid = (id: string) => `${HUMAN_QUESTION_RULE}:PAY-1:${id}`;
const RETRY_FAILS = [human('hq-1', 'What happens when the retry fails?'), human('hq-2', 'retry fails - then what?', { author: 'Piotr' })];

const group = (members: string[], over: Partial<QuestionGroup> = {}): QuestionGroup => ({
  id: groupId(members),
  itemKey: 'PAY-1',
  members,
  primary: members[0]!,
  reason: 'They share the words “retry”, “fails”.',
  state: 'merged',
  by: 'Ann',
  at: '2026-12-07T09:00:00Z',
  ...over,
});

describe('how alike two questions are', () => {
  it('QG-01: shared content words count, stop words and inflections do not separate them', () => {
    expect(questionSimilarity('What happens when the card expires?', 'card expired — what then?')).toMatchObject({ score: 1, shared: ['card', 'expires'] });
    expect(isSameQuestion('Does the request time out?', 'What is the timeout of the request?')).toBe(true);
    expect(isSameQuestion('Is a partial refund allowed?', 'Which currency does the receipt show?')).toBe(false);
  });

  it('QG-02: the same words asking who versus when are not the same question', () => {
    expect(isSameQuestion('Who approves the refund request?', 'When is the refund request approved?')).toBe(false);
    expect(isSameQuestion('Kto zatwierdza zwrot płatności?', 'Kto zatwierdza zwrot tej płatności?')).toBe(true);
  });

  it('QG-03: the labeled pairs: every "same" pair found, at most one "different" pair merged', () => {
    const cases = JSON.parse(readFileSync(new URL('../evals/question-groups.cases.json', import.meta.url), 'utf8')) as { id: string; same: boolean; a: string; b: string }[];
    expect(cases.length).toBeGreaterThanOrEqual(20);
    expect(new Set(cases.map((c) => c.id)).size).toBe(cases.length);
    const missed = cases.filter((c) => c.same && !isSameQuestion(c.a, c.b)).map((c) => c.id);
    const falseMerges = cases.filter((c) => !c.same && isSameQuestion(c.a, c.b)).map((c) => c.id);
    expect(missed).toEqual([]);
    expect(falseMerges.length).toBeLessThanOrEqual(1);
  });
});

describe('proposals', () => {
  it('QG-04: two people asking the same thing, and the engine question it matches, are proposed as one group', async () => {
    const a = await run({ questions: RETRY_FAILS });
    const err001 = a.findings.find((f) => f.ruleId === 'ERR-001')!;
    expect(a.groupProposals).toHaveLength(1);
    const p = a.groupProposals![0]!;
    expect(p.members.map((m) => m.findingId).sort()).toEqual([err001.id, hid('hq-1'), hid('hq-2')].sort());
    expect(p.primary).toBe(err001.id);
    expect(p.reason).toMatch(/“retry”/);
    expect(p.id).toBe(groupId(p.members.map((m) => m.findingId)));
    expect(p.members.find((m) => m.findingId === hid('hq-2'))).toMatchObject({ origin: 'human', author: 'Piotr', text: 'retry fails - then what?' });
  });

  it('QG-05: engine questions alone, or a question about something else, are never proposed', async () => {
    expect((await run()).groupProposals).toBeUndefined();
    expect((await run({ questions: [human('hq-1', 'Which currency does the receipt show?')] })).groupProposals).toBeUndefined();
  });

  it('QG-06: a set a person declined or took apart is not proposed again', async () => {
    const first = (await run({ questions: RETRY_FAILS })).groupProposals![0]!;
    const members = first.members.map((m) => m.findingId);
    for (const state of ['rejected', 'undone'] as const) {
      expect((await run({ questions: RETRY_FAILS, groups: [group(members, { state })] })).groupProposals, state).toBeUndefined();
    }
  });
});

describe('merged groups', () => {
  it('QG-07: the members point to the primary, which lists them with their own words and authors', async () => {
    const base = await run({ questions: RETRY_FAILS });
    const p = base.groupProposals![0]!;
    const a = await run({ questions: RETRY_FAILS, groups: [group(p.members.map((m) => m.findingId), { primary: p.primary })] });
    const primary = a.findings.find((f) => f.id === p.primary)!;
    expect(primary.group).toMatchObject({ id: p.id, mergedBy: 'Ann' });
    expect(primary.group!.members).toHaveLength(3);
    expect(a.findings.filter((f) => f.mergedInto === p.primary).map((f) => f.id).sort()).toEqual([hid('hq-1'), hid('hq-2')]);
    expect(a.groupProposals).toBeUndefined();
  });

  it('QG-08: deciding the primary closes the merged questions with it; readiness counts the group once', async () => {
    const base = await run({ questions: RETRY_FAILS.map((q) => ({ ...q, accepted: true })) });
    const p = base.groupProposals![0]!;
    const err001 = base.findings.find((f) => f.id === p.primary)!;
    const groups = [group(p.members.map((m) => m.findingId), { primary: p.primary })];
    const merged = await run({ questions: RETRY_FAILS.map((q) => ({ ...q, accepted: true })), groups });
    expect(merged.findings.filter((f) => f.mergedInto).every((f) => f.status === 'open' && !f.blocks)).toBe(true);
    const dec = recordDecision([], { questionId: err001.question!.id, findingId: err001.id, itemKey: 'PAY-1', topic: 'retry behavior', question: err001.question!.text, answer: 'Show the failure state with the support contact.', decidedBy: 'Ann', decidedAt: '2026-12-07T09:30:00Z', effect: 'resolve' }).decision;
    const decided = await run({ questions: RETRY_FAILS.map((q) => ({ ...q, accepted: true })), groups, decisions: [dec] });
    for (const id of [hid('hq-1'), hid('hq-2')]) expect(decided.findings.find((f) => f.id === id)!.status).toBe('resolved');
  });

  it('QG-12: a question split off goes back to the list and is not proposed with its group again', async () => {
    const p = (await run({ questions: RETRY_FAILS })).groupProposals![0]!;
    const rest = p.members.map((m) => m.findingId).filter((id) => id !== hid('hq-2'));
    const g = group(rest, { primary: p.primary, split: [{ findingId: hid('hq-2'), by: 'Ann', at: '2026-12-07T09:10:00Z' }] });
    const a = await run({ questions: RETRY_FAILS, groups: [g] });
    expect(a.findings.find((f) => f.id === hid('hq-2'))).toMatchObject({ status: 'open' });
    expect(a.findings.find((f) => f.id === hid('hq-2'))!.mergedInto).toBeUndefined();
    expect(a.groupProposals).toBeUndefined();
    const undone = await run({ questions: RETRY_FAILS, groups: [{ ...g, state: 'undone' }] });
    expect(undone.findings.some((f) => f.mergedInto)).toBe(false);
    expect(undone.groupProposals).toBeUndefined();
  });

  it('QG-09: a group with fewer than two findings left is ignored', async () => {
    const a = await run({ questions: [RETRY_FAILS[0]!], groups: [group([hid('hq-1'), hid('hq-9')])] });
    expect(a.findings.some((f) => f.group || f.mergedInto)).toBe(false);
  });
});

describe('the primary', () => {
  const f = (id: string, over: Partial<Finding>): Finding => ({ id, severity: 'info', ...over }) as Finding;
  it('QG-10: the most severe engine finding, else an accepted person\'s question, else the oldest', () => {
    const h = (id: string, askedAt: string, accepted: boolean) => f(id, { human: { author: 'x', askedAt, accepted } as Finding['human'] });
    expect(choosePrimary([h('h1', '2026-12-01', true), f('w', { severity: 'warning' }), f('c', { severity: 'critical' })]).id).toBe('c');
    expect(choosePrimary([h('h1', '2026-12-01', false), h('h2', '2026-12-02', true)]).id).toBe('h2');
    expect(choosePrimary([h('h2', '2026-12-02', false), h('h1', '2026-12-01', false)]).id).toBe('h1');
  });
});

describe('an earlier decision answers a person\'s question', () => {
  it('QG-11: a decision on a question that asks the same thing is proposed as the answer, quoted whole', async () => {
    const base = await run();
    const err001 = base.findings.find((f) => f.ruleId === 'ERR-001')!;
    const dec = recordDecision([], { questionId: err001.question!.id, findingId: err001.id, itemKey: 'PAY-1', topic: 'retry behavior', question: err001.question!.text, answer: 'Show the failure state with the support contact.', decidedBy: 'Ann', decidedAt: '2026-12-07T09:30:00Z', effect: 'resolve' }).decision;
    const a = await run({ questions: [RETRY_FAILS[0]!], decisions: [dec] });
    expect(a.findings.find((x) => x.id === hid('hq-1'))!.answer).toMatchObject({ rule: `auto-close:${HUMAN_QUESTION_RULE}`, source: { source: 'decision', entityId: `decision:${dec.id}` } });
    const other = await run({ questions: [human('hq-1', 'Which currency does the receipt show?')], decisions: [dec] });
    expect(other.findings.find((x) => x.id === hid('hq-1'))!.answer).toBeUndefined();
  });
});
