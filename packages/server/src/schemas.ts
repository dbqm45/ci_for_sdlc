/**
 * JSON Schemas for request validation and the OpenAPI document. Bodies reject
 * unknown properties; the server still trims and caps free text.
 */
import { AC_FORMATS, AUTO_CLOSE_MODES, CLAIM_PACKS, AI_EFFORTS, AI_FINDINGS_ACTIONS, AI_PROVIDERS, AI_RUN_ON, DECISION_EFFECTS, DRIFT_REACTIONS, ISSUE_TYPES, SCHEDULE_MODES, SETTINGS_MODES, SEVERITY_ACTIONS, REQUIRE_FLAG, RELEASE_LINE_SOURCES } from '@ci/core';

const str = (maxLength: number, extra: object = {}) => ({ type: 'string', maxLength, ...extra }) as const;
const bool = { type: 'boolean' } as const;
const strings = { type: 'array', maxItems: 200, items: str(200) } as const;
const obj = <P extends Record<string, object>>(properties: P, required: string[] = []) => ({ type: 'object', additionalProperties: false, properties, ...(required.length && { required }) }) as const;

export const itemKeyParams = obj({ key: str(64, { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$' }) }, ['key']);
export const idParams = obj({ id: str(128, { minLength: 1 }) }, ['id']);

/** Settings are a partial update; the UI sends the whole object. */
export const settingsBody = obj({
  mode: { enum: SETTINGS_MODES },
  project: obj({ key: str(40), name: str(200), claimPack: { enum: CLAIM_PACKS } }),
  integrations: obj({
    jira: obj({
      enabled: bool,
      baseUrl: str(500),
      email: str(320),
      projectKey: str(40),
      acceptanceCriteriaField: str(100),
      storyPointsField: str(100),
      releaseLineSource: { enum: RELEASE_LINE_SOURCES },
      releaseLabelPrefix: str(50),
      releaseLineField: str(100),
      flagLabelPrefix: str(50),
      flagField: str(100),
      changeLabelPrefix: str(50),
      jqlFilter: str(4000),
      readComments: bool,
      issueTypeMap: { type: 'object', maxProperties: 100, propertyNames: { minLength: 1, maxLength: 100, pattern: '\\S' }, additionalProperties: { enum: ISSUE_TYPES } },
    }),
    confluence: obj({ enabled: bool, baseUrl: str(500), email: str(320), spaceKeys: strings }),
    figma: obj({ enabled: bool, fileKeys: strings }),
    code: obj({ enabled: bool, reconstructionPath: str(1000), repoUrl: str(500, { pattern: '^(https://[^\\s]+)?$' }) }),
    tests: obj({ enabled: bool, reportsPath: str(1000) }),
    openapi: obj({ enabled: bool, specPath: str(1000) }),
  }),
  ai: obj({
    provider: { enum: AI_PROVIDERS },
    model: str(200),
    temperature: { type: 'number', minimum: 0, maximum: 2 },
    effort: { enum: AI_EFFORTS },
    region: str(50),
    baseUrl: str(500),
    apiVersion: str(50),
    runOn: { enum: AI_RUN_ON },
  }),
  security: obj({
    organizationManagedAi: bool,
    redactPersonalData: bool,
    maxCharsPerSource: { type: 'integer', minimum: 100, maximum: 200000 },
    localCacheOnly: bool,
    encryptStoredContext: bool,
    auditAiDecisions: bool,
    recordEvidenceSources: bool,
  }),
  schedule: obj({
    mode: { enum: SCHEDULE_MODES },
    intervalMinutes: { type: 'integer', minimum: 1, maximum: 10080 },
    onJiraChange: bool,
    onConfluenceChange: bool,
    onFigmaChange: bool,
  }),
  policy: obj({
    actions: obj({ critical: { enum: SEVERITY_ACTIONS }, warning: { enum: SEVERITY_ACTIONS }, info: { enum: SEVERITY_ACTIONS } }),
    disabledRules: strings,
    aiFindings: { enum: AI_FINDINGS_ACTIONS },
    driftReaction: { enum: DRIFT_REACTIONS },
    storyShape: obj({
      acFormat: { enum: AC_FORMATS },
      maxScenarios: { type: 'integer', minimum: 1, maximum: 50 },
      maxActions: { type: 'integer', minimum: 1, maximum: 20 },
      maxStoryPoints: { type: 'integer', minimum: 1, maximum: 100 },
    }),
    release: obj({
      maxMvpPercent: { type: 'integer', minimum: 1, maximum: 100 },
      requireFlag: { enum: REQUIRE_FLAG },
    }),
    autoClose: { enum: AUTO_CLOSE_MODES },
  }),
});

/** Limits on what a person types match what is stored; topic and question echo server text and are truncated. */
export const decisionBody = obj(
  {
    questionId: str(200, { minLength: 1 }),
    findingId: str(200),
    itemKey: str(64, { minLength: 1 }),
    topic: str(200),
    question: str(5000),
    answer: str(500),
    note: str(2000),
    decidedBy: str(200),
    by: str(200),
    effect: { enum: DECISION_EFFECTS },
    reason: str(2000),
    changeReason: str(2000),
    /** R4: with `effect: 'defer'`, the date the question comes back open. */
    revisitOn: str(10, { pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }),
  },
  ['questionId', 'itemKey', 'answer'],
);

export const approveBody = obj({ by: str(200), force: bool, reason: str(5000) });
/** DELETE bodies are optional. */
export const withdrawBody = { ...obj({ by: str(200), reason: str(5000) }), nullable: true } as const;
/** F5: the id a new workspace is asked for (docs/WORKSPACES-F5-PLAN.md): lower-case letters, digits and `-`, up to 40. */
export const NEW_WORKSPACE_ID_PATTERN = '^[a-z0-9][a-z0-9-]{0,39}$';
/**
 * A workspace's id. Outside the first organization the server ends it with `~<mark of the organization>`, so two
 * organizations may ask for the same one (docs/plan-wielodostepnosc.md, decision 9).
 */
export const WORKSPACE_ID_PATTERN = '^[a-z0-9][a-z0-9-]{0,39}(~[a-z0-9][a-z0-9-]{0,62})?$';
const WORKSPACE_ID_MAX = 104;
export const workspaceParams = obj({ ws: str(WORKSPACE_ID_MAX, { pattern: WORKSPACE_ID_PATTERN }) }, ['ws']);
export const workspaceRenameBody = obj({ name: str(100, { minLength: 1 }), by: str(200) }, ['name']);
/** Deleting needs the id typed back. */
export const workspaceDeleteBody = obj({ confirm: str(WORKSPACE_ID_MAX), by: str(200) }, ['confirm']);
export const workspaceBody = obj({ id: str(40, { pattern: NEW_WORKSPACE_ID_PATTERN }), name: str(100), by: str(200) }, ['id']);
/** F4: a request for approval of a change in pdi (`gate.requested`). */
export const changeParams = obj({ change: str(64, { pattern: '^[A-Z][A-Z0-9]+-[0-9]+$' }) }, ['change']);
export const approvalRequestBody = { ...obj({ by: str(200), note: str(500) }), nullable: true } as const;
/** A2a: what a person does with an answer proposal; `answer` is the edited text. */
/** R1: a question a person adds to a work item; the author comes from the session. */
export const humanQuestionBody = obj({ text: str(2000, { minLength: 1 }), link: str(500), by: str(200) }, ['text']);
export const humanQuestionParams = obj({ key: str(64, { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$' }), id: str(64, { pattern: '^hq-[a-f0-9]{12}$' }) }, ['key', 'id']);
/** AN12: a finding proposed from a story's comments, and what a person does with it. */
export const commentFindingParams = obj({ key: str(64, { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$' }), id: str(64, { pattern: '^cf:[a-z0-9]{1,32}$' }) }, ['key', 'id']);
export const commentFindingBody = obj({ action: { enum: ['accept', 'strike', 'undo'] }, by: str(200) }, ['action']);
/** R2: the author takes, edits or rejects the AI's suggested wording of their question. */
export const wordingActionBody = obj({ action: { enum: ['accept', 'edit', 'reject'] }, text: str(2000), by: str(200) }, ['action']);
/** R4: "this is my question too" on an open question of the item, or taking it back. */
export const meTooParams = obj({ key: str(64, { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$' }), findingId: str(300, { minLength: 1 }) }, ['key', 'findingId']);
export const meTooBody = obj({ mine: bool, by: str(200) }, ['mine']);
/** R3: merge or decline a proposed group, split a question off a merged one, or undo it. */
export const questionGroupParams = obj({ key: str(64, { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$' }), groupId: str(64, { pattern: '^qg-[a-f0-9]{12}$' }) }, ['key', 'groupId']);
export const questionGroupBody = obj({ action: { enum: ['merge', 'reject', 'split', 'undo'] }, findingId: str(300, { minLength: 1 }), by: str(200) }, ['action']);
export const answerActionBody = obj({ action: { enum: ['accept', 'edit', 'reject'] }, answer: str(5000), by: str(200) }, ['action']);
export const answerParams = obj({ key: str(64, { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$' }), proposalId: str(128, { minLength: 1 }) }, ['key', 'proposalId']);

/**
 * The pre-check of a task given as text (POST /check): stateless, nothing is stored. Criteria as a list or as one text
 * with one criterion per line.
 */
export const CHECK_LIMITS = { title: 300, description: 20_000, criteria: 50, criterion: 2_000, criteriaText: 20_000, relatedKeys: 20 } as const;
export const checkBody = obj(
  {
    title: str(CHECK_LIMITS.title, { minLength: 1, pattern: '\\S' }),
    description: str(CHECK_LIMITS.description),
    acceptanceCriteria: { anyOf: [{ type: 'array', maxItems: CHECK_LIMITS.criteria, items: str(CHECK_LIMITS.criterion) }, str(CHECK_LIMITS.criteriaText)] },
    type: { enum: ISSUE_TYPES },
    relatedKeys: { type: 'array', maxItems: CHECK_LIMITS.relatedKeys, items: str(64, { pattern: '^[A-Za-z0-9][A-Za-z0-9_.-]*$' }) },
    ai: bool,
  },
  ['title'],
);
/** A read sent as POST (its body is too large for a query): the read token or the admin token, never only the admin token. */
export const READ_POST = { security: [{ readToken: [] }, { adminToken: [] }] as Record<string, string[]>[] };

export const impactQuery = obj({ q: str(500) });
/** D9: the suite decisions of a change and/or matching words. */
export const suiteDecisionsQuery = obj({ change: str(40), q: str(500) });

/** Which Atlassian site of the connection the analysis reads. */
export const atlassianSiteBody = obj({ cloudId: str(100, { minLength: 1 }) }, ['cloudId']);
/** The workspace's own Figma token (a personal access token); it is stored encrypted and never returned. */
export const figmaTokenBody = obj({ token: str(200, { minLength: 1 }) }, ['token']);
/** What Atlassian sends back to the callback; extra parameters are ignored, not refused. */
export const oauthCallbackQuery = { type: 'object', properties: { code: str(2000), state: str(200), error: str(200), error_description: str(2000) } } as const;

export const problem = {
  $id: 'Problem',
  type: 'object',
  description: 'RFC 9457 problem details. 5xx responses carry a generic detail; the cause is in the server log.',
  properties: {
    type: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'integer' },
    detail: { type: 'string' },
    instance: { type: 'string' },
    errors: { type: 'array', items: { type: 'object', properties: { field: { type: 'string' }, message: { type: 'string' } } } },
  },
} as const;

const problemRef = { $ref: 'Problem#' };
/** Error responses documented for a route. */
export const errors = (...codes: number[]) => Object.fromEntries(codes.map((c) => [c, { ...problemRef, description: 'Problem details' }]));
export const MUTATION = { security: [{ adminToken: [] }] };

/** The subset of JSON Schema that pruneToSchema understands. */
export interface JsonSchemaNode {
  type?: string;
  enum?: readonly unknown[];
  properties?: Readonly<Record<string, JsonSchemaNode>>;
  additionalProperties?: boolean | JsonSchemaNode;
  propertyNames?: JsonSchemaNode;
  maxProperties?: number;
  items?: JsonSchemaNode;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
}

/**
 * Keeps only what `schema` accepts: unknown keys and invalid values are dropped
 * (returns undefined for an invalid value). Used to migrate settings saved by an
 * older version, so the UI can save them back without a 422.
 */
export function pruneToSchema(value: unknown, schema: JsonSchemaNode): unknown {
  if (schema.enum) return schema.enum.includes(value) ? value : undefined;
  switch (schema.type) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        const declared = schema.properties && Object.hasOwn(schema.properties, k) ? schema.properties[k] : undefined;
        const sub = declared ?? (typeof schema.additionalProperties === 'object' ? schema.additionalProperties : undefined);
        if (!sub || (schema.propertyNames && pruneToSchema(k, { type: 'string', ...schema.propertyNames }) === undefined)) continue;
        const p = pruneToSchema(v, sub);
        if (p !== undefined) out[k] = p;
      }
      return schema.maxProperties && Object.keys(out).length > schema.maxProperties ? undefined : out;
    }
    case 'array': {
      const items = schema.items;
      return Array.isArray(value) && items ? value.map((v) => pruneToSchema(v, items)).filter((v) => v !== undefined).slice(0, schema.maxItems) : undefined;
    }
    case 'string':
      return typeof value === 'string' && value.length <= (schema.maxLength ?? Infinity) && value.length >= (schema.minLength ?? 0) && (!schema.pattern || new RegExp(schema.pattern).test(value)) ? value : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'number':
    case 'integer':
      return typeof value === 'number' && Number.isFinite(value) && (schema.type === 'number' || Number.isInteger(value)) && value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity) ? value : undefined;
    default:
      return undefined;
  }
}
