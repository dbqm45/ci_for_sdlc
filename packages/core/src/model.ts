/**
 * Core domain model of Continuous Intelligence.
 *
 * Scope (MVP): product definition only — Jira (requirements), Confluence
 * (knowledge / business rules / decisions) and Figma (design). Source code is
 * intentionally out of scope: the product answers "do we know what we are
 * building?", not "is the code correct?".
 */

export type SourceSystem = 'jira' | 'confluence' | 'figma' | 'decision' | 'code' | 'test' | 'api' | 'security';

// ---------------------------------------------------------------------------
// Normalized source contexts (output of connectors + normalizer)
// ---------------------------------------------------------------------------

export const ISSUE_TYPES = ['epic', 'feature', 'story', 'task', 'subtask', 'bug'] as const;
export type IssueType = (typeof ISSUE_TYPES)[number];

export interface IssueLink {
  /** e.g. "blocks", "relates to", "is caused by", "duplicates" */
  type: string;
  key: string;
}

/** Format of an acceptance-criteria unit (pdi contract 0.4.0, story.schema.json `scenario.format`). */
export type AcFormat = 'gwt' | 'ears' | 'free';

/**
 * One acceptance-criteria unit: a GWT scenario, an EARS sentence or a free-text point (analysis/acceptance.ts).
 * `id`, `format`, `given`, `when`, `then` and `text` follow the pdi contract (story.schema.json `scenario`);
 * `mainAction` and `extraActions` are derived here and are not part of the contract.
 */
export interface AcScenario {
  /** AC-1…AC-n in the order of the criteria. */
  id: string;
  format: AcFormat;
  /** GWT: conditions; EARS: state (While/Where). */
  given?: string[];
  /** GWT: the first action (When/Gdy); EARS: the trigger (When/If). */
  when?: string;
  /** Observable result (GWT Then, EARS shall). */
  then?: string[];
  /** The original text of the unit. */
  text: string;
  /** GWT: the action of `when` as verb + object, without actor and data variants. */
  mainAction?: string;
  /** GWT: further actions in the same scenario (second When, or And directly after When). */
  extraActions?: string[];
}

/** RequirementContext — one Jira issue. */
export interface RequirementItem {
  key: string;
  type: IssueType;
  title: string;
  description: string;
  acceptanceCriteria: string[];
  /** The acceptance criteria grouped into units with AC-n ids; absent when the source does not group them. */
  acScenarios?: AcScenario[];
  /** Estimate from the configured story points field. */
  storyPoints?: number;
  /** Release line R1…Rn (R1 = MVP) read by the configured convention, `release:R1` labels by default (pdi contract 0.4.0). */
  releaseLine?: string;
  /** Names of the Jira fix versions. */
  fixVersions?: string[];
  /** Feature flags linked to the issue, read like ShipScope does (`flag:` labels by default, or a field). */
  flagKeys?: string[];
  /** Epics: the "MVP" section of the description (outcome and metric of release R1). */
  mvp?: string;
  businessRules: string[];
  status: string;
  epicKey?: string;
  parentKey?: string;
  labels: string[];
  components: string[];
  links: IssueLink[];
  /** URLs to Confluence pages / Figma frames attached to the issue. */
  remoteLinks: string[];
  /** Bug-only structured fields (parsed from description sections). */
  bug?: {
    stepsToReproduce?: string;
    expected?: string;
    actual?: string;
    environment?: string;
  };
  updatedAt: string;
  url?: string;
  /** Items read from a repository's `docs/project/changes/CHG-n` (pdi contract 0.5.0); absent in Jira mode. */
  repo?: RepoFacts;
}

/** A change file, relative to the repository root, with its link when the repository URL is known. */
export interface RepoFile {
  path: string;
  url?: string;
}

/** A feature flag of `release.yaml` with its plan (REL-007). */
export interface FlagPlan {
  key: string;
  tasks: string[];
  owner?: string;
  /** The day the flag is to be removed, YYYY-MM-DD. */
  removeBy?: string;
  rollout: { stage: string; minDays?: number; exit?: string }[];
  /** The line of its `key:` in `release.yaml`. */
  line?: number;
}

/** What only a change from a repository gives (REL-007, REL-008). */
export interface RepoFacts {
  /** The file the item is read from: `intent.md` for a change, `plan.md` (else `release.yaml`) for a slice. */
  path: string;
  /** Slices: the line of their row in `plan.md`. */
  line?: number;
  /** Changes: their `plan.md`, when they have one. */
  plan?: RepoFile;
  /** Changes: their `release.yaml`, when they have one, with its flags. */
  release?: RepoFile & { flags: FlagPlan[] };
  /** Slices in `plan.md`: a vertical slice (S-NN in tf) or a foundation (F-NN). */
  kind?: 'slice' | 'foundation';
  /** Slices in `plan.md`: the "Odblokowuje"/"Unblocks" column, as written. */
  unblocks?: string;
  /** Slices in `plan.md`: requirement ids of the "Wymagania"/"Requirements" column (US-02, FR-007, AC-1). */
  requirements?: string[];
  /** The change and its slices: the items of the intent's "Out of scope" / "Poza zakresem" section (DV5, SCOPE-001). */
  outOfScope?: string[];
  /** Changes: the frame table of their `design.md` (pdi contract 0.9.0), when it has one that parses. */
  design?: { path: string; url?: string; rows: import('./connectors/design.js').DesignRow[] };
}

/** DocumentationContext — one Confluence page, or one item of tf's reconstruction from code (`source: 'code'`). */
export interface DocumentItem {
  id: string;
  title: string;
  space: string;
  body: string;
  labels: string[];
  updatedAt: string;
  url?: string;
  /** Where the item comes from; absent means Confluence. */
  source?: 'confluence' | 'code' | 'api';
  /** Set for `source: 'code'`: what tf's reconstruction says about the item (connectors/reconstruction.ts). */
  code?: CodeFacts;
  /** Set for `source: 'api'`: one operation of an OpenAPI contract (connectors/openapi.ts). */
  api?: ApiOperationFacts;
}

/** One operation of an OpenAPI 3.x contract (docs/OPENAPI-PLAN.md). */
export interface ApiOperationFacts {
  /** The specification file it was read from. */
  file: string;
  /** `info.title` and `info.version`. */
  spec: string;
  method: string;
  path: string;
  operationId?: string;
  /** 2xx response codes as written (`200`, `202`, `2XX`). */
  successCodes: string[];
  /** 4xx and 5xx responses with their description. */
  errorCodes: { code: string; description: string }[];
  /** The operation takes an `Idempotency-Key` header. */
  idempotencyKey: boolean;
  /** `maxItems` of an array in the request body. */
  maxItems?: number;
  /** Item keys of `x-requirements` / `x-jira`. */
  requirements: string[];
}

/** One rule, requirement or domain term reconstructed from code by tf, with its evidence `path:line`. */
export interface CodeFacts {
  kind: 'rules' | 'requirements' | 'domain';
  /** `evidence`: backed by code; `assumption`, `unverified` and `question` are context only, never claims. */
  status: 'evidence' | 'assumption' | 'unverified' | 'question';
  module: string | null;
  evidence: { path: string; line: number; lineEnd: number; verified?: boolean }[];
  quote?: string;
  /** tf's confidence, e.g. "test", "kod". */
  confidence?: string;
  /** Commit of the code the reconstruction describes. */
  commit: string | null;
}

/** DesignContext — one Figma frame / screen / component set. */
export interface DesignFrame {
  id: string;
  fileKey: string;
  fileName: string;
  page: string;
  name: string;
  /** Text layers + variant names found inside the frame. */
  texts: string[];
  /** Prototype transitions: ids of frames this frame navigates to. */
  transitions: string[];
  updatedAt: string;
  url?: string;
}

/** A test the item's criterion names: `<KEY>/AC-n` in its name or class (G4, connectors/tests.ts). */
export interface TestRef {
  itemKey: string;
  ac: string;
}

/** One test case of a JUnit XML report. */
export interface TestCase {
  name: string;
  classname?: string;
  /** The test file, when the report names it (`file` of the test case or its suite). */
  file?: string;
  /** The report it was read from. */
  report: string;
  status: 'passed' | 'failed' | 'skipped';
  /** Failures: the first line of the failure or error message. */
  message?: string;
  refs: TestRef[];
}

/** One criterion of an item with the tests that name it (G4): `failed` if any failed, `passed` if all ran and passed. */
export interface AcTestResult {
  ac: string;
  status: 'passed' | 'failed' | 'untested';
  tests: { name: string; status: TestCase['status']; message?: string }[];
}

/** One result of a security scan in SARIF 2.1.0 (Z8c, docs/SECURITY-SCAN-PLAN.md, connectors/sarif.ts). */
export interface ScanResult {
  /** `tool.driver.name` of the run (`Semgrep OSS`, `npm audit`). */
  tool: string;
  ruleId: string;
  level: 'error' | 'warning' | 'note';
  /** The first line of the result's message. */
  message: string;
  /** The file of the first location, relative to the repository root, and the line in it. */
  path?: string;
  line?: number;
  /** CWE numbers of the rule and the result (`CWE-78: …`, `external/cwe/cwe-078`, `properties.cwe`). */
  cwes: number[];
  helpUri?: string;
  /** The report it was read from. */
  report: string;
}

/** Security scan results with what is needed to give each one to a slice or a change (Z8c). */
export interface SecurityScan {
  results: ScanResult[];
  /** Files each slice touched: commits with a `Change: TSK-n` trailer, per slice key. */
  sliceFiles: Record<string, string[]>;
  /** With a base ref: the files the pull request changes and the slices its commits name. */
  pr?: { files: string[]; slices: string[] };
}

export interface ProjectContext {
  /** `claimPack`: the claim vocabulary of the project's domain (settings `project.claimPack`); absent = general. */
  project: { key: string; name: string; claimPack?: ClaimPackId };
  requirements: RequirementItem[];
  documents: DocumentItem[];
  frames: DesignFrame[];
  fetchedAt: string;
  /** Test results (`analyze --tests`, G4); absent = no results given, and the TEST rules stay silent. */
  tests?: TestCase[];
  /** Security scan results (`analyze --sarif`, Z8c); absent = no scan given, and the SEC rules stay silent. */
  securityScan?: SecurityScan;
  /**
   * Decisions on findings kept in the repository with the change (`decisions.md`, PRB-16); they take the place of a
   * stored decision on the same question.
   */
  decisions?: ActiveDecision[];
  /**
   * Change targets (`release.yaml` → `targets`; pdi contract 0.12.0, Z7b-1b). Absent = no targets given, and the TGT
   * rules stay silent for the change.
   */
  targetsByChange?: Map<string, ChangeTargets>;
  /** Coverage and mutation reports (`analyze --coverage`, `--mutation`; Z7b-1b). Absent = no reports read. */
  targetReports?: TargetReports;
}

export interface TargetReports {
  coverage?: import('./connectors/coverage.js').CoverageRead;
  mutation?: import('./connectors/mutation.js').MutationRead;
}

/** The `targets` block of a change's release.yaml (pdi contract 0.12.0 release_plan.targets). */
export interface ChangeTargets {
  coverage?: CoverageTarget;
  mutation?: MutationTarget;
  performance?: PerformanceTarget[];
  evaluations?: EvaluationTarget[];
}

export interface TargetExclusion {
  pattern: string;
  reason: string;
}

export interface CoverageTarget {
  kind?: 'changed_lines' | 'whole_project';
  min_percent: number;
  tool?: string;
  exclusions?: TargetExclusion[];
}

export interface MutationTarget {
  kind?: 'changed_lines' | 'whole_project';
  min_score: number;
  tool?: string;
  exclusions?: TargetExclusion[];
}

export interface PerformanceTarget {
  name: string;
  metric: string;
  limit: string;
  note?: string;
}

export interface EvaluationTarget {
  name: string;
  dataset: string;
  metric: string;
  min: number;
  note?: string;
}

// ---------------------------------------------------------------------------
// Context graph
// ---------------------------------------------------------------------------

export type EntityKind =
  | 'product'
  | 'epic'
  | 'story'
  | 'task'
  | 'subtask'
  | 'bug'
  | 'document'
  | 'figma_frame'
  | 'domain'
  | 'decision';

export interface Entity {
  id: string;
  kind: EntityKind;
  source?: SourceSystem;
  title: string;
  url?: string;
  updatedAt?: string;
  /** Plain text used for semantic matching. */
  text: string;
  /** Hash of the normalized content — any edit changes it (history). */
  contentHash: string;
  /** Hash of what the artifact says (claims, acceptance criteria, states) — drives the drift reaction (P5). */
  meaningHash?: string;
}

export type RelationType =
  | 'belongs_to'
  | 'implements'
  | 'documented_by'
  | 'designed_by'
  | 'depends_on'
  | 'related_to'
  | 'supersedes'
  | 'contradicts'
  | 'affects'
  | 'references'
  | 'in_domain'
  | 'decided_by';

export interface Relation {
  from: string;
  to: string;
  type: RelationType;
  confidence: number;
  /** explicit = link that exists in a source system; semantic = discovered. */
  via: 'explicit' | 'semantic';
  reason: string;
}

// ---------------------------------------------------------------------------
// Evidence, claims, findings, questions, decisions
// ---------------------------------------------------------------------------

export interface Evidence {
  source: SourceSystem;
  entityId: string;
  title: string;
  url?: string;
  /** Short excerpt that supports the statement. */
  excerpt?: string;
  /** A change file of a repository the evidence points at (relative to its root), and the line in it. */
  path?: string;
  line?: number;
}

/**
 * A normalized, comparable statement extracted from a source.
 * e.g. { subject: 'payment', attribute: 'timeout', value: 30, unit: 's' }
 */
export interface Claim {
  id: string;
  subject: string;
  attribute: ClaimAttribute;
  value: string | number | boolean;
  unit?: string;
  text: string;
  evidence: Evidence;
  updatedAt?: string;
  confidence: 'high' | 'medium' | 'low';
}

export type ClaimAttribute =
  | 'timeout'
  | 'retry_limit'
  | 'idempotent'
  | 'processing_mode'
  | 'session_lifetime'
  | 'max_items'
  | 'max_file_size'
  | 'min_length'
  | 'max_length'
  // EV pack (analysis/claim-pack-ev.ts)
  | 'power'
  | 'energy'
  | 'ocpp_version'
  | 'uptime_target'
  | 'uptime_definition'
  | 'connector_status';

/** Claim vocabularies per domain: `general` (checkout and other web products, the default) and `ev` (EV charging). */
export const CLAIM_PACKS = ['general', 'ev'] as const;
export type ClaimPackId = (typeof CLAIM_PACKS)[number];

export type FindingCategory =
  | 'GAP'
  | 'CONFLICT'
  | 'AMBIGUITY'
  | 'OUTDATED'
  | 'MISSING_COVERAGE'
  | 'DRIFT';

export type Severity = 'critical' | 'warning' | 'info';

export type Dimension =
  | 'requirements'
  | 'design'
  | 'documentation'
  | 'architecture'
  | 'userJourneys'
  | 'errorHandling'
  | 'dependencies'
  /** Release plan: epics and features only (`dimensionsFor`). */
  | 'delivery';

export const DIMENSIONS: Dimension[] = [
  'requirements',
  'design',
  'documentation',
  'architecture',
  'userJourneys',
  'errorHandling',
  'dependencies',
  'delivery',
];

/** The dimensions scored for an item type: `delivery` belongs to epics and features. */
export const dimensionsFor = (type: IssueType): Dimension[] => (type === 'epic' || type === 'feature' ? DIMENSIONS : DIMENSIONS.filter((d) => d !== 'delivery'));

export const DIMENSION_LABELS: Record<Dimension, string> = {
  requirements: 'Requirements',
  design: 'Design',
  documentation: 'Documentation',
  architecture: 'Architecture',
  userJourneys: 'User Journeys',
  errorHandling: 'Error Handling',
  dependencies: 'Dependencies',
  delivery: 'Release plan',
};

export interface QuestionOption {
  id: string;
  label: string;
}

export interface Question {
  /** Stable id: same gap on the same item ⇒ same question id across runs. */
  id: string;
  text: string;
  options: QuestionOption[];
  /** Decision topic, used for Decision Debt grouping (e.g. "retry behavior"). */
  topic: string;
}

/** `deferred` (R4): a person put the question off until a return date; on that date it is open again. */
export type FindingStatus = 'open' | 'resolved' | 'accepted_risk' | 'dismissed' | 'deferred';

export interface Finding {
  /** Stable id (rule + item + discriminator). */
  id: string;
  ruleId: string;
  itemKey: string;
  category: FindingCategory;
  severity: Severity;
  dimension: Dimension;
  title: string;
  explanation: string;
  evidence: Evidence[];
  question?: Question;
  status: FindingStatus;
  /** Where the finding came from; `human`: a question a person asked on the item (R1, docs/REFINEMENT-PLAN.md). */
  origin: 'rule' | 'ai' | 'drift' | 'human';
  /** R1: who asked the question and whether the Product Owner accepted it (only then it counts for readiness). */
  human?: {
    author: string;
    askedAt: string;
    accepted: boolean;
    acceptedBy?: string;
    link?: string;
    /** R2: the person's own text, when the question shows a reworded version of it. */
    original?: string;
    /** R2: the AI's suggested wording, waiting for the author to accept, edit or reject it. */
    suggestion?: string;
  };
  /** Set when a human decision resolved the finding. */
  resolution?: { decisionId: string; summary: string };
  /** AI finding that would block but waits for a human to confirm it (policy `require_confirmation`). */
  needsConfirmation?: boolean;
  /** Set by scoring: the open finding makes the item NOT READY under the current policy. */
  blocks?: boolean;
  /** Set when a human confirmed an AI finding; it stays open and counts at full severity. */
  confirmation?: { decisionId: string; by: string; at: string };
  /** A2a: the answer to the finding's question found in one of the item's sources, with a verbatim quote. */
  answer?: AnswerProposal;
  /** R4: put off until `until` (a date) by a decision; `returned` once that date came and the question is open again. */
  deferred?: { until: string; by: string; decisionId: string; returned: boolean };
  /**
   * R4: other people who said "this is my question too" — a count of people, never a ranking. On a group's primary it
   * also holds the merged questions' authors and their supporters. The asking person is not repeated here.
   */
  alsoAsked?: string[];
  /** R3: merged into another finding's question (its id): decided with it and not counted on its own. */
  mergedInto?: string;
  /** R3: this finding's question stands for a merged group; every member with its own words and author. */
  group?: { id: string; reason: string; mergedBy: string; members: GroupMember[] };
}

/** R3: one question of a group, in its own words. */
export interface GroupMember {
  findingId: string;
  text: string;
  origin: Finding['origin'];
  author?: string;
}

/** R3: questions of one item that look like the same question, for a person to merge or decline. */
export interface GroupProposal {
  /** Stable for the same set of findings. */
  id: string;
  members: GroupMember[];
  /** The finding that would stand for the group (`choosePrimary`). */
  primary: string;
  reason: string;
}

/** R4: a person says an open question on an item is theirs too (one entry per person and question). */
export interface MeToo {
  readonly itemKey: string;
  readonly findingId: string;
  readonly by: string;
  readonly at: string;
}

/**
 * R3: a group a person merged (`merged`), declined as not the same question (`rejected`) or took apart (`undone`).
 * Members are finding ids; one split off leaves the group (`split`). Declined and undone sets are not proposed again.
 */
export interface QuestionGroup {
  readonly id: string;
  readonly itemKey: string;
  readonly members: readonly string[];
  readonly primary: string;
  readonly reason: string;
  readonly state: 'merged' | 'rejected' | 'undone';
  readonly by: string;
  readonly at: string;
  readonly changedBy?: string;
  readonly changedAt?: string;
  readonly split?: readonly { readonly findingId: string; readonly by: string; readonly at: string }[];
}

/**
 * A question or thought a person adds to a work item before refinement (R1, docs/REFINEMENT-PLAN.md). It becomes a
 * finding with `origin: 'human'` and is closed like any other finding (decision, accepted risk, not applicable). It
 * lowers readiness only once accepted by the Product Owner; until then it is visible but does not count. The original
 * text is kept as written.
 */
export interface HumanQuestion {
  readonly id: string;
  readonly itemKey: string;
  /** The question as the person wrote it (kept verbatim). */
  readonly text: string;
  /** An optional link (a page, a frame, a screenshot elsewhere). */
  readonly link?: string;
  readonly author: string;
  /** The author's id (`sub`) in the suite identity service, when the chat user was matched to a suite person. */
  readonly authorId?: string;
  readonly askedAt: string;
  readonly accepted: boolean;
  readonly acceptedBy?: string;
  readonly acceptedAt?: string;
  /** Asked from a chat app through DI Channels (step 16): the platform, its user id and the event id (deduplication). */
  readonly via?: { readonly platform: 'slack'; readonly user: string; readonly event: string };
  /** R2: the wording the team sees, once the author took the AI's suggestion or edited it; `text` stays as written. */
  readonly wording?: string;
  /** R2: the AI's suggestion and what the author did with it (absent: none was made). */
  readonly rephrase?: QuestionRephrase;
}

/** R2: an AI suggestion for a person's question. Pending while `outcome` is absent. */
export interface QuestionRephrase {
  readonly suggested: string;
  /** `provider/model` that made it. */
  readonly by: string;
  readonly at: string;
  readonly outcome?: 'accepted' | 'edited' | 'rejected';
  readonly decidedBy?: string;
  readonly decidedAt?: string;
}

/** The decision type of closing a finding with an answer found in a source (pdi contract 0.5.0, `autonomy.decision_types`). */
export const AUTO_CLOSE_DECISION_TYPE = 'finding.auto_close';

/** An answer to a finding's question found in a Confluence page, a Figma frame or an earlier decision (A2a). */
export interface AnswerProposal {
  /** Stable for the same question, source and quote: a rejected proposal stays rejected. */
  id: string;
  origin: 'rule' | 'ai';
  /** What found it: `auto-close:<rule id>` for a pattern, `auto-close:ai` for the AI reviewer. */
  rule: string;
  /** Verbatim text of the source. */
  quote: string;
  source: Evidence;
}

interface DecisionBase {
  readonly id: string;
  readonly questionId: string;
  readonly findingId: string;
  readonly itemKey: string;
  readonly topic: string;
  readonly question: string;
  readonly answer: string;
  readonly note?: string;
  readonly decidedBy: string;
  readonly decidedAt: string;
  /** What the decision does to the finding. `confirm` keeps it open and confirms an AI finding. */
  readonly effect: DecisionEffect;
  /**
   * Decisions are immutable. A change creates a new version that supersedes
   * the previous one; removal is a withdrawal.
   */
  readonly version: number;
  /** Id of the version this one replaced. */
  readonly supersedes?: string;
  /** Why the previous version was changed (required when superseding an active decision). */
  readonly changeReason?: string;
  /** R4: with `effect: 'defer'`, the date (YYYY-MM-DD) the question comes back open. */
  readonly revisitOn?: string;
  /** pdi contract 0.5.0: the decision type, e.g. `finding.auto_close` (A2a). */
  readonly decisionType?: string;
  /** Who drafted the answer: an AI proposal accepted or edited by a person, or a person alone. */
  readonly draftedBy?: 'ai' | 'human';
  /** Whether the person changed the AI draft before deciding (the acceptance measure, DA2). */
  readonly draftEdited?: boolean;
  /** Set when an automat recorded the decision (`autoClose: apply`): level 1 = automatic with a log entry. */
  readonly automation?: { readonly level: 1; readonly rule: string };
  /** The quote and its source the answer rests on. */
  readonly evidence?: readonly Evidence[];
  /** The answer proposal this decision accepted. */
  readonly proposalId?: string;
  /** A2b: the number pdi's registry gave this decision (e.g. DEC-41); absent until pdi recorded it. */
  readonly pdiDecision?: string;
}

export interface ActiveDecision extends DecisionBase {
  readonly status: 'active';
}

export interface SupersededDecision extends DecisionBase {
  readonly status: 'superseded';
  readonly supersededBy: string;
  readonly supersededAt: string;
}

export interface WithdrawnDecision extends DecisionBase {
  readonly status: 'withdrawn';
  readonly withdrawnBy: string;
  readonly withdrawnAt: string;
  readonly withdrawReason?: string;
}

export type Decision = ActiveDecision | SupersededDecision | WithdrawnDecision;

/**
 * A decision as found in decisions.json. Versions written before versioning
 * lack `version` and `status`; normalizeDecision is the only way to a Decision.
 */
export type StoredDecision = Omit<DecisionBase, 'version'> & {
  version?: number;
  status?: DecisionStatus;
  supersededBy?: string;
  supersededAt?: string;
  withdrawnBy?: string;
  withdrawnAt?: string;
  withdrawReason?: string;
};

export const DECISION_EFFECTS = ['resolve', 'accept_risk', 'dismiss', 'defer', 'confirm'] as const;
export type DecisionEffect = (typeof DECISION_EFFECTS)[number];

export type DecisionStatus = 'active' | 'superseded' | 'withdrawn';

// ---------------------------------------------------------------------------
// State machine / journeys / coverage
// ---------------------------------------------------------------------------

export type UiState =
  | 'idle'
  | 'loading'
  | 'processing'
  | 'success'
  | 'validation_error'
  | 'server_error'
  | 'timeout'
  | 'retry'
  | 'empty'
  | 'confirmation'
  | 'session_expired'
  | 'network_failure'
  | 'permission_denied';

export interface StateCoverage {
  required: { state: UiState; because: string }[];
  inRequirements: UiState[];
  inDesign: UiState[];
  missingInDesign: UiState[];
  missingInRequirements: UiState[];
}

export type Journey =
  | 'happy_path'
  | 'validation_error'
  | 'server_error'
  | 'timeout'
  | 'retry'
  | 'session_expired'
  | 'network_failure'
  | 'permission_denied'
  | 'empty_state'
  | 'cancel';

export interface JourneyCoverage {
  journeys: { journey: Journey; covered: boolean; where: SourceSystem[] }[];
  percent: number;
}

export interface TaskCoverage {
  requirements: { criterion: string; coveredBy: string[] }[];
  percent: number;
}

// ---------------------------------------------------------------------------
// Readiness
// ---------------------------------------------------------------------------

export type HealthStatus = 'healthy' | 'needs_attention' | 'critical';
export type ReadinessStatus = 'ready' | 'not_ready' | 'needs_attention';

export interface DimensionScore {
  dimension: Dimension;
  score: number;
  status: 'ok' | 'warn' | 'fail';
  notes: string[];
}

export interface ItemAnalysis {
  key: string;
  type: IssueType;
  title: string;
  url?: string;
  /** The epic, also when the item belongs to it through a feature. */
  epicKey?: string;
  /** Set for stories under a feature (P1). */
  featureKey?: string;
  domain?: { name: string; confidence: number; alternatives: { name: string; confidence: number }[] };
  health: number;
  healthStatus: HealthStatus;
  readiness: ReadinessStatus;
  blockingIssues: string[];
  dimensions: DimensionScore[];
  findings: Finding[];
  context: ContextBundle;
  claims: Claim[];
  states?: StateCoverage;
  journeys?: JourneyCoverage;
  tasks?: TaskCoverage;
  traits: string[];
  /** Adversarial review: scenarios the specification may not answer yet. */
  challenges: Challenge[];
  /** For epics: aggregated child stats. */
  rollup?: EpicRollup;
  /** For epics and features: release lines of their stories. */
  releasePlan?: ReleasePlan;
  /** Each criterion with the tests that name it, when some test names the item (G4). */
  acTests?: AcTestResult[];
  /** R3: open questions that look like the same question, to merge or decline. */
  groupProposals?: GroupProposal[];
  checklist: ChecklistGroup[];
}

export interface Challenge {
  id: string;
  question: Question;
  rationale: string;
  answered: boolean;
  answeredBy?: Evidence;
  /** Answer text when a human decision closed the challenge. */
  decision?: string;
  origin: 'rule' | 'ai';
}

export interface Approval {
  itemKey: string;
  approvedAt: string;
  approvedBy: string;
  /** Content hashes of the item and every entity in its context at approval time. */
  contextHashes: Record<string, string>;
  /** Set when the item was approved despite blocking issues. */
  forced?: true;
  /** Required justification of a forced approval. */
  reason?: string;
  /** The pdi decision (DEC-n) behind an approval that came from the pdi gate inbox (F4). */
  decision?: string;
  /**
   * Meaning fingerprints at approval time (P5). Approvals stored before this
   * existed fall back to `contextHashes`, so any edit counts as drift.
   */
  meaningHashes?: Record<string, string>;
}

export interface ChecklistGroup {
  group: string;
  items: { label: string; status: 'ok' | 'warn' | 'fail' }[];
}

/** Release lines of an epic's stories (G1.2): R1 is the MVP. */
export interface ReleasePlan {
  /** Lines in release order (R1, R2, …, R10), each with its stories' keys. */
  lines: { id: string; stories: string[] }[];
  /** Stories without a release line. */
  unassigned: string[];
  stories: number;
  /** Share of the stories in R1, 0–100; null without stories. */
  mvpPercent: number | null;
}

export interface EpicRollup {
  stories: number;
  healthy: number;
  needsAttention: number;
  critical: number;
  designCoverage: number;
  documentationCoverage: number;
  requirementsCoverage: number;
  highlights: string[];
}

export interface ContextRef {
  entityId: string;
  kind: EntityKind;
  source?: SourceSystem;
  title: string;
  url?: string;
  relation: RelationType;
  via: 'explicit' | 'semantic';
  confidence: number;
  reason: string;
}

export interface ContextBundle {
  requirements: ContextRef[];
  documents: ContextRef[];
  frames: ContextRef[];
}

// ---------------------------------------------------------------------------
// Project-level results
// ---------------------------------------------------------------------------

export interface DriftEvent {
  id: string;
  at: string;
  kind: 'changed' | 'added' | 'removed' | 'claim_changed' | 'new_finding' | 'status_change';
  entityId: string;
  entityTitle: string;
  source?: SourceSystem;
  summary: string;
  /** Items (stories / epics) whose context includes the changed entity. */
  impactedItems: string[];
  severity: Severity;
}

export interface ProjectMetrics {
  specificationHealth: number;
  designCoverage: number;
  journeyCoverage: number;
  documentationConsistency: number;
  readiness: number;
  drift: number;
  decisionDebt: { critical: number; important: number; minor: number; topics: { topic: string; count: number }[] };
}

export interface AnalysisResult {
  id: string;
  project: { key: string; name: string };
  analyzedAt: string;
  durationMs: number;
  items: ItemAnalysis[];
  counts: {
    epics: number;
    features: number;
    stories: number;
    bugs: number;
    tasks: number;
    healthy: number;
    needsAttention: number;
    critical: number;
    warnings: number;
    criticalFindings: number;
  };
  metrics: ProjectMetrics;
  topRisks: { key: string; title: string; reason: string; severity: Severity }[];
  domains: { name: string; items: number; critical: number; needsAttention: number }[];
  drift: DriftEvent[];
  /** Approvals the drift reaction `invalidate` revoked in this run; the server removes them. */
  invalidatedApprovals?: string[];
  ai: { enabled: boolean; provider?: string; model?: string; errors: string[] };
}
