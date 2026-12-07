/**
 * Runs the evaluation of the AI wording suggestion (R2, docs/REFINEMENT-PLAN.md): keeps the meaning, adds nothing.
 *
 *   npm run eval:rephrase                                      # dry run: checks the case file
 *   npm run eval:rephrase -- --paid --config anthropic:claude-haiku-5-5:low
 *
 * Options: --cases <file> (default evals/rephrase.cases.json), --out <path without extension> (default
 * docs/evals/<date>-rephrase). A paid run calls the model once per case and configuration; keys come from the same
 * environment variables as the server (ANTHROPIC_API_KEY, OPENAI_API_KEY, …).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AI_EFFORTS, AI_PROVIDERS, configLabel, createSemanticAnalyzer, renderRephraseReport, scoreRephrase, validateRephraseCases, type AiEffort, type AiProviderKind, type EvalConfig, type RephraseCase } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');

function args(argv: string[]) {
  const opts = { configs: [] as EvalConfig[], paid: false, cases: resolve(here, 'rephrase.cases.json'), out: undefined as string | undefined };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--paid') opts.paid = true;
    else if (a === '--config') {
      const [provider = '', model = '', effort] = value().split(':');
      if (!(AI_PROVIDERS as readonly string[]).includes(provider) || provider === 'none') throw new Error(`--config: provider must be one of ${AI_PROVIDERS.filter((p) => p !== 'none').join(', ')}`);
      if (effort !== undefined && !(AI_EFFORTS as readonly string[]).includes(effort)) throw new Error(`--config: effort must be one of ${AI_EFFORTS.join(', ')}`);
      opts.configs.push({ provider, model, ...(effort ? { effort: effort as AiEffort } : {}) });
    } else if (a === '--cases') opts.cases = resolve(value());
    else if (a === '--out') opts.out = resolve(value());
    else throw new Error(`unknown option ${a}`);
  }
  return opts;
}

async function main() {
  const opts = args(process.argv.slice(2));
  const cases = JSON.parse(readFileSync(opts.cases, 'utf8')) as RephraseCase[];
  const problems = validateRephraseCases(cases);
  if (problems.length) {
    console.error(`The case file is not valid:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`Cases: ${cases.length} (${[...new Set(cases.map((c) => c.kind))].join(', ')}); one short call per case and configuration.`);
  if (!opts.paid) {
    console.log('Dry run: the case file is valid. Name configurations with --config and add --paid to call the models.');
    return;
  }
  if (!opts.configs.length) throw new Error('--paid needs at least one --config');
  const date = new Date().toISOString().slice(0, 10);
  const reports: string[] = [];
  for (const config of opts.configs) {
    const analyzer = createSemanticAnalyzer(
      { provider: config.provider as AiProviderKind, model: config.model, ...(config.effort ? { effort: config.effort } : {}) },
      { anthropicApiKey: process.env.ANTHROPIC_API_KEY, openaiApiKey: process.env.OPENAI_API_KEY, azureOpenaiApiKey: process.env.AZURE_OPENAI_API_KEY, customApiKey: process.env.CUSTOM_AI_API_KEY },
    );
    if (!analyzer?.rephrase) throw new Error(`no analyzer for ${configLabel(config)}`);
    const scores = [];
    for (const c of cases) {
      try {
        scores.push(scoreRephrase(c, await analyzer.rephrase(c.input)));
      } catch (e) {
        scores.push(scoreRephrase(c, undefined, e instanceof Error ? e.message : String(e)));
      }
    }
    reports.push(renderRephraseReport(configLabel(config), scores, date));
  }
  const out = opts.out ?? resolve(root, 'docs/evals', `${date}-rephrase`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(`${out}.md`, reports.join('\n'));
  console.log(`Report: ${out}.md`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
