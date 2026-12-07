import { describe, expect, it } from 'vitest';
import {
  analyzeProject,
  DecisionError,
  DEFAULT_POLICY,
  groupId,
  HUMAN_QUESTION_RULE,
  humanDecisionEvent,
  recordDecision,
  type Decision,
  type HumanQuestion,
  type MeToo,
  type NewDecision,
  type ProjectContext,
  type QuestionGroup,
} from '../src/index.js';

// R4 (docs/REFINEMENT-PLAN.md): a question can be deferred until a return date, next to a decision, accepted risk and
// "not applicable"; and people say "this is my question too" — a count of people, never a ranking.

const project = (): ProjectContext => ({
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
  fetchedAt: '2026-12-07T10:00:00Z',
});

const run = async (opts: { now?: string; decisions?: Decision[]; questions?: HumanQuestion[]; meToo?: MeToo[]; groups?: QuestionGroup[] } = {}) => {
  const { result } = await analyzeProject(project(), {
    now: new Date(opts.now ?? '2026-12-07T10:00:00Z'),
    policy: DEFAULT_POLICY,
    decisions: opts.decisions,
    humanQuestions: opts.questions,
    meToo: opts.meToo,
    questionGroups: opts.groups,
  });
  return result.items.find((i) => i.key === 'PAY-1')!;
};

/** The most severe open engine question on PAY-1: it counts for readiness. */
const target = async () => (await run()).findings.find((f) => f.question && f.blocks && f.origin === 'rule')!;

const deferral = async (over: Partial<NewDecision> = {}) => {
  const f = await target();
  return recordDecision([], {
    questionId: f.question!.id,
    findingId: f.id,
    itemKey: 'PAY-1',
    topic: f.question!.topic,
    question: f.question!.text,
    answer: 'Waiting for the payment provider’s answer',
    decidedBy: 'Ann',
    decidedAt: '2026-12-07T09:00:00.000Z',
    effect: 'defer',
    revisitOn: '2026-12-14',
    ...over,
  });
};

describe('deferred questions (R4)', () => {
  it('DEF-01: a deferral needs a return date after today; only a deferral has one', async () => {
    await expect(deferral({ revisitOn: undefined })).rejects.toBeInstanceOf(DecisionError);
    await expect(deferral({ revisitOn: '2026-12-07' })).rejects.toMatchObject({ code: 'revisit_date_required' });
    await expect(deferral({ revisitOn: '14.12.2026' })).rejects.toMatchObject({ code: 'revisit_date_required' });
    await expect(deferral({ effect: 'resolve' })).rejects.toMatchObject({ code: 'revisit_date_required' });
    expect((await deferral()).decision).toMatchObject({ effect: 'defer', revisitOn: '2026-12-14' });
  });

  it('DEF-02: until the date the question is deferred and does not count for readiness', async () => {
    const { decision } = await deferral();
    const f = (await run({ decisions: [decision], now: '2026-12-13T23:00:00Z' })).findings.find((x) => x.id === decision.findingId)!;
    expect(f.status).toBe('deferred');
    expect(f.blocks).toBeFalsy();
    expect(f.deferred).toEqual({ until: '2026-12-14', by: 'Ann', decisionId: decision.id, returned: false });
    expect(f.resolution?.summary).toBe('Waiting for the payment provider’s answer');
  });

  it('DEF-03: on the return date it is open again, counts again and is answered without a reason for the change', async () => {
    const { all, decision } = await deferral();
    const f = (await run({ decisions: [decision], now: '2026-12-14T08:00:00Z' })).findings.find((x) => x.id === decision.findingId)!;
    expect(f.status).toBe('open');
    expect(f.blocks).toBe(true);
    expect(f.deferred).toMatchObject({ until: '2026-12-14', returned: true });
    const answer = recordDecision(all, { ...decision, answer: 'Show the failure state', effect: 'resolve', revisitOn: undefined, decidedAt: '2026-12-14T09:00:00.000Z' });
    expect(answer.decision).toMatchObject({ version: 2, supersedes: decision.id });
    // Before the date, answering a deferred question is a change of mind: it needs a reason.
    expect(() => recordDecision(all, { ...decision, answer: 'Show the failure state', effect: 'resolve', revisitOn: undefined, decidedAt: '2026-12-10T09:00:00.000Z' })).toThrow(DecisionError);
  });

  it('DEF-04: pdi gets the deferral as finding.defer with its return date', async () => {
    const { decision } = await deferral();
    const e = humanDecisionEvent(decision);
    expect(e.payload).toMatchObject({ decision_type: 'finding.defer', kind: 'triage' });
    expect(String(e.payload.statement)).toContain('until 2026-12-14');
  });

  it('DEF-05: a deferral is never offered as the answer to another question', async () => {
    const { decision } = await deferral();
    const q: HumanQuestion = { id: 'hq-1', itemKey: 'PAY-1', text: decision.question, author: 'Ola', askedAt: '2026-12-07T09:30:00Z', accepted: false };
    const f = (await run({ decisions: [decision], questions: [q] })).findings.find((x) => x.ruleId === HUMAN_QUESTION_RULE)!;
    expect(f.answer).toBeUndefined();
  });
});

describe('"this is my question too" (R4)', () => {
  const me = (findingId: string, by: string, at = '2026-12-07T09:00:00Z'): MeToo => ({ itemKey: 'PAY-1', findingId, by, at });

  it('MT-01: the people who said so, once each, without the person who asked', async () => {
    const q: HumanQuestion = { id: 'hq-1', itemKey: 'PAY-1', text: 'Can the customer pay with Apple Pay?', author: 'Ola', askedAt: '2026-12-07T08:00:00Z', accepted: false };
    const id = `${HUMAN_QUESTION_RULE}:PAY-1:hq-1`;
    const a = await run({ questions: [q], meToo: [me(id, 'Piotr'), me(id, 'Ola'), me(id, 'Ann'), me(id, 'Piotr'), { ...me(id, 'Zoe'), itemKey: 'PAY-2' }] });
    expect(a.findings.find((f) => f.id === id)!.alsoAsked).toEqual(['Piotr', 'Ann']);
    expect(a.findings.filter((f) => f.id !== id).some((f) => f.alsoAsked)).toBe(false);
  });

  it('MT-02: a merged group gathers the people behind every question in it; the order of findings does not change', async () => {
    const qs: HumanQuestion[] = [
      { id: 'hq-1', itemKey: 'PAY-1', text: 'What happens when the retry fails?', author: 'Ola', askedAt: '2026-12-01T08:00:00Z', accepted: false },
      { id: 'hq-2', itemKey: 'PAY-1', text: 'retry fails - then what?', author: 'Piotr', askedAt: '2026-12-02T08:00:00Z', accepted: false },
    ];
    const base = await run({ questions: qs });
    const p = base.groupProposals![0]!;
    const members = p.members.map((m) => m.findingId);
    const g: QuestionGroup = { id: groupId(members), itemKey: 'PAY-1', members, primary: p.primary, reason: p.reason, state: 'merged', by: 'Ann', at: '2026-12-07T09:00:00Z' };
    const a = await run({ questions: qs, groups: [g], meToo: [me(`${HUMAN_QUESTION_RULE}:PAY-1:hq-2`, 'Ann'), me(p.primary, 'Zoe')] });
    expect(a.findings.find((f) => f.id === p.primary)!.alsoAsked?.sort()).toEqual(['Ann', 'Ola', 'Piotr', 'Zoe']);
    expect(a.findings.map((f) => f.id)).toEqual(base.findings.map((f) => f.id));
  });
});
