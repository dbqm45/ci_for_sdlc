import { parseAcceptanceCriteria, type RequirementItem } from '@ci/core';
import { acceptedFindings, type StoryCommentFindings } from './comment-findings.js';
import { TokenRefused } from './suite-criteria.js';
import { ORGANIZATION_PATTERN } from './suite-alias.js';

/**
 * A story for the agent factory (AN12 step 5, pdi docs/plan-an12-ustalenia-z-komentarzy.md, decision 5):
 * `GET /api/suite/stories/<KEY>?organization=<alias>&workspace=<id>`. tf's intake reads it with the person's token of
 * `tf login` (client di-agent-factory-cli), which carries this application's audience without any of its roles (DI
 * Identity 0.1.63). Only that client's person tokens, only on this route, only for an organization the token names.
 * What leaves: the story's criteria and the findings a person accepted from its comments, in the shapes of contract
 * 0.46.0 (`$defs/scenario`, `$defs/finding` of `story.schema.json`); never a proposal, a struck finding or a comment.
 */
export const SUITE_STORIES_PREFIX = '/api/suite/stories/';
export const SUITE_STORIES_PER_MINUTE = 120;
/** The clients whose person tokens read stories: `tf login` of DI Agent Factory. */
export const STORY_CLIENTS = ['di-agent-factory-cli'];

const text = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const record = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** The person behind a token of `tf login`: their suite id, shown name and the organizations the token names. */
export interface StoryReader {
  sub: string;
  name: string;
  organizations: string[];
}

/**
 * Checks that verified claims are a person's token of an allowed client: not a service account and not an agent (those
 * read criteria and agent data elsewhere), with a subject. 403 otherwise.
 */
export function storyReader(c: Record<string, unknown>, clients: string[] = STORY_CLIENTS): StoryReader {
  const azp = text(c.azp);
  const service = !!azp && text(c.client_id) === azp && text(c.preferred_username) === `service-account-${azp}`;
  if (c.kind !== undefined || service || !azp) throw new TokenRefused(403, 'Only a person signed in with tf login may read stories.');
  if (!clients.includes(azp)) throw new TokenRefused(403, `The application ${azp} may not read stories.`);
  const sub = text(c.sub);
  if (!sub) throw new TokenRefused(401, 'The token names no person.');
  const byAlias = record(c.organization);
  const list = byAlias ? Object.keys(byAlias) : Array.isArray(c.organization) ? c.organization.filter((a): a is string => typeof a === 'string') : [];
  return { sub, name: text(c.name) ?? text(c.preferred_username) ?? sub, organizations: list.filter((a) => ORGANIZATION_PATTERN.test(a)) };
}

/**
 * The organization the request reads: the one named in `?organization=`, which the token must name too, or the token's
 * only one. 400 without a usable alias, 403 for an organization the token does not name (the same answer whether the
 * alias exists or not).
 */
export function storyOrganization(reader: StoryReader, asked: unknown): string {
  if (asked === undefined) {
    if (reader.organizations.length === 1) return reader.organizations[0]!;
    throw new TokenRefused(400, 'Name the suite organization: ?organization=<alias>.');
  }
  if (typeof asked !== 'string' || !ORGANIZATION_PATTERN.test(asked)) throw new TokenRefused(400, 'organization must be a suite organization alias (a-z, 0-9 and -, at most 63 characters).');
  if (!reader.organizations.includes(asked)) throw new TokenRefused(403, 'You are not a member of this organization.');
  return asked;
}

/** A criterion in the contract's shape (`$defs/scenario`): GWT and EARS when they parse, else the text as is. */
export interface ContractScenario {
  id: string;
  format: 'gwt' | 'ears' | 'free';
  given?: string[];
  when?: string;
  then?: string[];
  text?: string;
}

export function contractScenarios(r: Pick<RequirementItem, 'acScenarios' | 'acceptanceCriteria'>): ContractScenario[] {
  return (r.acScenarios ?? parseAcceptanceCriteria(r.acceptanceCriteria)).map((s): ContractScenario => {
    const then = (s.then ?? []).filter(Boolean);
    const given = (s.given ?? []).filter(Boolean);
    if (s.format === 'gwt' && s.when && then.length) return { id: s.id, format: 'gwt', ...(given.length && { given }), when: s.when, then, ...(s.text && { text: s.text }) };
    if (s.format === 'ears' && then.length) return { id: s.id, format: 'ears', ...(given.length && { given }), ...(s.when && { when: s.when }), then, ...(s.text && { text: s.text }) };
    return { id: s.id, format: 'free', text: s.text || s.id };
  });
}

export interface SuiteStory {
  organization: string;
  workspace: string;
  key: string;
  type: string;
  title: string;
  url?: string;
  scenarios: ContractScenario[];
  /** Only what a person accepted (contract 0.46.0 `$defs/finding`); empty when nothing was, or comments are not read. */
  findings: ReturnType<typeof acceptedFindings>;
  /** When DI Definition last read the story's comments; absent when it never did. */
  comments_read_at?: string;
}

export function suiteStory(input: { organization: string; workspace: string; item: RequirementItem; findings?: StoryCommentFindings; url?: string }): SuiteStory {
  const { item, findings } = input;
  return {
    organization: input.organization,
    workspace: input.workspace,
    key: item.key,
    type: item.type,
    title: item.title,
    ...(input.url && { url: input.url }),
    scenarios: contractScenarios(item),
    findings: acceptedFindings(findings),
    ...(findings?.readAt && { comments_read_at: findings.readAt.replace(/\.\d{3}Z$/, 'Z') }),
  };
}
