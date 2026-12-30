import { createHash } from 'node:crypto';
import { isRecord, records, str } from '../guards.js';
import { adfToText, ATLASSIAN_API, type JiraConfig } from './atlassian.js';

/**
 * An issue's comments before a model reads them (AN12, decision 1): the suite's shared noise filter, the same rules
 * tf's `intake.py comments` applies, pinned by di-contract `fixtures/comment-noise` (0.46.0). A comment's number is
 * its place at the source, counted before anything is dropped, so `#N` names the same comment in Jira, tf and here.
 * The bodies are data, never instructions: nothing here acts on what a comment says.
 */

export interface CommentNoiseRules {
  max_comments: number;
  max_comment_chars: number;
  cut_marker: string;
  case_insensitive: boolean;
  bot_author: string;
  ack_words: string[];
  ack_max_words: number;
  status_line: string;
  status_max_chars: number;
  signature: string;
  quote_prefix: string;
  author_max_chars: number;
}

/** di-contract 0.46.0 `fixtures/comment-noise/rules.json`; `test/comments.test.ts` compares the two. */
export const COMMENT_NOISE_RULES: CommentNoiseRules = {
  max_comments: 50,
  max_comment_chars: 2000,
  cut_marker: ' … (cut after {max} characters)',
  case_insensitive: true,
  bot_author: '(\\[bot\\]$|-bot$|^bot$|github-actions|dependabot|renovate|jenkins|automation)',
  ack_words: ['1', 'lgtm', 'thanks', 'thank', 'you', 'thx', 'ty', 'dzięki', 'dziękuję', 'ok', 'okay', 'same', 'here', 'me', 'too', 'bump', 'any', 'update', 'updates', 'ping', 'nice', 'great', 'super', 'agreed', 'zgoda'],
  ack_max_words: 6,
  status_line: '^(status changed|changed the status|issue moved to|moved (this |the )?(issue |ticket )?(to|from)\\b|closed this|reopened this|marked (this )?as|transitioned|zmieniono status)',
  status_max_chars: 120,
  signature: '^(--|sent from\\b|best regards|kind regards|regards,?$|cheers,?$|pozdrawiam|pozdrowienia)',
  quote_prefix: '>',
  author_max_chars: 60,
};

export const COMMENT_DROP_REASONS = ['bot', 'empty', 'status', 'ack', 'limit'] as const;
export type CommentDropReason = (typeof COMMENT_DROP_REASONS)[number];

/** A comment as the tracker gave it. `bot`: the tracker marks the account as an app or a bot. */
export interface RawComment {
  author: string | null;
  date: string;
  body: string;
  bot?: boolean;
}

/** A comment the filter kept: its number at the source, a display name (never an e-mail field), the day, the text. */
export interface KeptComment {
  n: number;
  author: string;
  date: string;
  body: string;
}

export interface FilteredComments {
  kept: KeptComment[];
  dropped: Partial<Record<CommentDropReason, number>>;
}

// Python's str.splitlines() breaks, which the reference filter uses.
const LINE_BREAK = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
const WORD = /[\p{L}\p{N}\p{M}_]+/gu;
const chars = (s: string) => Array.from(s);

/** The reference filter of di-contract (`filter_comments()` in tools/check_contract.py), rule for rule. */
export function filterComments(raw: RawComment[], rules: CommentNoiseRules = COMMENT_NOISE_RULES): FilteredComments {
  const flags = rules.case_insensitive ? 'i' : '';
  const bot = new RegExp(rules.bot_author, flags);
  const status = new RegExp(rules.status_line, flags);
  const signature = new RegExp(rules.signature, flags);
  const ack = new Set(rules.ack_words);

  const clean = (body: string): string => {
    const out: string[] = [];
    const lines = body.replace(/\r\n/g, '\n').split(LINE_BREAK);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    for (const line of lines) {
      if (signature.test(line.trim())) break;
      if (!line.trimStart().startsWith(rules.quote_prefix)) out.push(line.trimEnd());
    }
    return out.join('\n').trim();
  };

  const reason = (c: RawComment, kept: number): CommentDropReason | undefined => {
    if (c.bot || bot.test((c.author ?? '').trim())) return 'bot';
    const text = clean(c.body ?? '');
    if (!text) return 'empty';
    if (text.split('\n').filter((l) => l.trim()).length === 1 && chars(text).length <= rules.status_max_chars && status.test(text)) return 'status';
    const words = text.toLowerCase().match(WORD) ?? [];
    if (words.length <= rules.ack_max_words && words.every((w) => ack.has(w))) return 'ack';
    return kept >= rules.max_comments ? 'limit' : undefined;
  };

  const kept: KeptComment[] = [];
  const dropped: FilteredComments['dropped'] = {};
  raw.forEach((c, i) => {
    const why = reason(c, kept.length);
    if (why) {
      dropped[why] = (dropped[why] ?? 0) + 1;
      return;
    }
    let body = clean(c.body ?? '');
    const limit = rules.max_comment_chars;
    if (chars(body).length > limit) body = chars(body).slice(0, limit).join('').trimEnd() + rules.cut_marker.replace('{max}', String(limit));
    const author = (c.author || '?').replace(/·/g, '-').replace(/#/g, '').split(/\s+/).filter(Boolean).join(' ');
    kept.push({ n: i + 1, author: chars(author).slice(0, rules.author_max_chars).join('') || '?', date: String(c.date ?? '').slice(0, 10), body });
  });
  return { kept, dropped };
}

/**
 * What decides whether the model reads an issue's comments again (decision 7): the kept comments' numbers, authors,
 * days and text. A comment added, edited or removed changes it; a dropped one (a bot, a "+1") does not.
 */
export function commentsDigest(kept: KeptComment[]): string {
  return createHash('sha256')
    .update(JSON.stringify(kept.map((c) => [c.n, c.author, c.date, c.body])))
    .digest('hex');
}

// ---------------------------------------------------------------------------------------------------------- Jira

/** The most comments read from one issue: the numbering needs them from the first, the filter keeps 50 at most. */
export const MAX_RAW_COMMENTS = 500;

/** Jira's comment (`GET /rest/api/3/issue/<key>/comment`): ADF body, an app account is a bot. */
export function jiraCommentToRaw(v: Record<string, unknown>): RawComment {
  const author = isRecord(v.author) ? v.author : {};
  return {
    author: str(author.displayName) ?? null,
    date: str(v.created) ?? '',
    body: typeof v.body === 'string' ? v.body : adfToText(v.body),
    ...(str(author.accountType) === 'app' && { bot: true }),
  };
}

/** Only an issue key Jira itself could have given: the key goes into a request path. */
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,49}-[1-9][0-9]{0,9}$/;

/**
 * An issue's comments, oldest first, read only (the same access as the rest of the sync). The caller filters them;
 * nothing of them is kept but the findings a person accepts (decision 6).
 */
export async function fetchJiraComments(cfg: Pick<JiraConfig, 'baseUrl' | 'email' | 'apiToken' | 'oauth'>, key: string, opts: { fetch?: typeof fetch; max?: number } = {}): Promise<RawComment[]> {
  if (!ISSUE_KEY.test(key)) throw new Error(`Not an issue key: ${key.slice(0, 60)}`);
  const doFetch = opts.fetch ?? fetch;
  const max = Math.min(opts.max ?? MAX_RAW_COMMENTS, MAX_RAW_COMMENTS);
  const { api, headers } = cfg.oauth
    ? { api: `${ATLASSIAN_API}/ex/jira/${encodeURIComponent(cfg.oauth.cloudId)}`, headers: { Authorization: `Bearer ${cfg.oauth.accessToken}` } }
    : { api: cfg.baseUrl.replace(/\/$/, ''), headers: { Authorization: `Basic ${Buffer.from(`${cfg.email}:${cfg.apiToken}`).toString('base64')}` } };
  const out: RawComment[] = [];
  for (let startAt = 0; out.length < max; ) {
    const path = `/rest/api/3/issue/${key}/comment`;
    const res = await doFetch(`${api}${path}?orderBy=created&startAt=${startAt}&maxResults=100`, { headers: { Accept: 'application/json', ...headers } });
    if (!res.ok) throw new Error(`GET ${path} → HTTP ${res.status}`);
    const page: unknown = await res.json();
    if (!isRecord(page)) throw new Error(`GET ${path} → unexpected response`);
    const comments = records(page.comments);
    out.push(...comments.map(jiraCommentToRaw));
    const total = typeof page.total === 'number' ? page.total : 0;
    startAt += comments.length;
    if (!comments.length || startAt >= total) break;
  }
  return out.slice(0, max);
}
