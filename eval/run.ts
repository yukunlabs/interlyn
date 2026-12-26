/**
 * Translation quality evaluation against a labeled case set.
 *
 * Calls REAL model APIs with your keys (costs a little): never run from automated tests.
 *
 *   pnpm eval [--engine anthropic|openai-compatible] [--model M] [--brief-model M]
 *             [--base-url URL] [--judge-model M] [--style faithful|fluent] [--cases eval/cases/v1.json]
 * Video captions: --cases eval/cases/captions-v1.json
 *
 * Keys come from .env.local (gitignored): ANTHROPIC_API_KEY and/or OPENAI_API_KEY
 * (+ optional OPENAI_BASE_URL). Results are archived in eval/results/ for comparison.
 *
 * Metrics: tag integrity (must be 100%), term adherence (target ≥ 95%), and an LLM judge's
 * faithfulness / fluency scores (1–5, fixed rubric below).
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { createAnthropicTransport } from '../src/background/engines/anthropic';
import { createLlmEngine } from '../src/background/engines/llm-engine';
import { createOpenAiCompatibleTransport } from '../src/background/engines/openai-compatible';
import type { ChatTransport, DocumentContext, Usage } from '../src/background/engines/types';
import { mergeGlossary, SEED_GLOSSARY, termsIn } from '../src/core/glossary';
import { parseTranslation } from '../src/core/serializer';
import type { Medium, Placeholders, Style } from '../src/shared/types';

const ROOT = resolve(import.meta.dirname, '..');

interface EvalCase {
  id: string;
  note: string;
  source: string;
  placeholders: Placeholders;
  /** Text the translation needs; "a|b" accepts either. */
  mustContain: string[];
}

interface EvalFile {
  version: number;
  /** Which prompts the cases are for; a page by default. */
  medium?: Medium;
  document: { title: string; url: string; summary_context: string };
  cases: EvalCase[];
}

const argv = process.argv.slice(2).filter((a) => a !== '--');
const { values: args } = parseArgs({
  args: argv,
  options: {
    engine: { type: 'string' },
    model: { type: 'string' },
    'brief-model': { type: 'string' },
    'base-url': { type: 'string' },
    'judge-model': { type: 'string' },
    style: { type: 'string', default: 'faithful' },
    cases: { type: 'string', default: 'eval/cases/v1.json' },
  },
});

function loadEnvLocal(): Record<string, string> {
  const path = resolve(ROOT, '.env.local');
  const env: Record<string, string> = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (match && !line.trimStart().startsWith('#'))
      env[match[1]!] = match[2]!.replace(/^['"]|['"]$/g, '');
  }
  return env;
}

for (const [option, allowed] of [
  ['engine', ['anthropic', 'openai-compatible']],
  ['style', ['faithful', 'fluent']],
] as const) {
  const value = args[option];
  if (value !== undefined && !(allowed as readonly string[]).includes(value)) {
    console.error(`--${option} must be one of: ${allowed.join(', ')}. No API was called.`);
    process.exit(1);
  }
}

const env = { ...loadEnvLocal(), ...process.env } as Record<string, string | undefined>;
const engineName =
  args.engine ??
  (env.ANTHROPIC_API_KEY ? 'anthropic' : env.OPENAI_API_KEY ? 'openai-compatible' : undefined);

if (!engineName || (engineName === 'anthropic' ? !env.ANTHROPIC_API_KEY : !env.OPENAI_API_KEY)) {
  console.error(
    'pnpm eval needs an API key. Create .env.local in the repo root (it is gitignored) with:\n' +
      '  ANTHROPIC_API_KEY=...   and/or   OPENAI_API_KEY=...   (optional OPENAI_BASE_URL=...)\n' +
      'No API was called.',
  );
  process.exit(1);
}

let transport: ChatTransport;
let model: string;
let briefModel: string;
if (engineName === 'anthropic') {
  transport = createAnthropicTransport({
    apiKey: env.ANTHROPIC_API_KEY!,
    ...(args['base-url'] ? { baseUrl: args['base-url'] } : {}),
  });
  model = args.model ?? 'claude-haiku-5-5';
  briefModel = args['brief-model'] ?? 'claude-opus-5-5';
} else {
  transport = createOpenAiCompatibleTransport({
    baseUrl: args['base-url'] ?? env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
    apiKey: env.OPENAI_API_KEY!,
  });
  model = args.model ?? 'gpt-5-mini';
  briefModel = args['brief-model'] ?? model;
}
const judgeModel = args['judge-model'] ?? (engineName === 'anthropic' ? 'claude-opus-5-5' : model);
const style: Style = args.style === 'fluent' ? 'fluent' : 'faithful';
const engine = createLlmEngine(transport, { translate: model, brief: briefModel });

const file = JSON.parse(readFileSync(resolve(ROOT, args.cases), 'utf8')) as EvalFile;
const medium = file.medium ?? 'page';

const PAGE_JUDGE = `Evaluate this English-to-Simplified-Chinese technical translation. Return one JSON object with integer scores and an explanatory comment in English.
{"faithfulness": 1-5, "fluency": 1-5, "comment": "One sentence identifying the main issue, if any."}

Faithfulness: 5 for accurate, complete meaning and terminology, 4 for a minor wording discrepancy, 3 for one meaning or terminology error, 2 for several errors, and 1 for a serious error or omission.
Fluency: 5 for natural Chinese technical writing, 4 for mostly fluent prose with slight awkwardness, 3 for comprehensible but conspicuously translated prose, 2 for difficult reading, and 1 for incoherent sentences.
Ignore the formatting placeholders <gN>…</gN> and <xN/> when assigning these scores.`;

const CAPTION_JUDGE = `Evaluate this English-to-Simplified-Chinese translation of one video caption. The viewer reads it while listening. Return one JSON object with integer scores and an explanatory comment in English.
{"faithfulness": 1-5, "fluency": 1-5, "comment": "One sentence identifying the main issue, if any."}

Faithfulness: 5 when every fact, number and the speaker's certainty are kept, 4 for a minor nuance, 3 for one wrong or missing meaning, 2 for several, and 1 for a serious error. Leaving out fillers and false starts is correct. The source may contain words misheard by speech recognition: translating what was evidently said is correct, and translating the misheard word is an error.
Fluency: 5 for what a Chinese speaker would say aloud, short enough to read at a glance, 4 for a slightly stiff or long line, 3 for conspicuously translated Chinese, 2 for difficult reading, and 1 for an incoherent line.`;
const JUDGE_SYSTEM = medium === 'captions' ? CAPTION_JUDGE : PAGE_JUDGE;

async function judge(
  source: string,
  translation: string,
): Promise<{ faithfulness: number; fluency: number; comment: string } | null> {
  let text = '';
  for await (const event of transport.stream(
    {
      model: judgeModel,
      system: JUDGE_SYSTEM,
      user: `Source:\n${source}\n\nTranslation:\n${translation}`,
      maxOutputTokens: 4000,
      purpose: 'brief',
    },
    AbortSignal.timeout(120_000),
  )) {
    if (event.type === 'text') text += event.text;
  }
  try {
    const parsed = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as {
      faithfulness: number;
      fluency: number;
      comment?: string;
    };
    const { faithfulness, fluency, comment = '' } = parsed;
    // An answer without proper scores is no score: it would turn the averages into NaN.
    const valid = [faithfulness, fluency].every((n) => Number.isInteger(n) && n >= 1 && n <= 5);
    return valid ? { faithfulness, fluency, comment } : null;
  } catch {
    return null;
  }
}

const mainText = [
  file.document.summary_context,
  ...file.cases.map((c) => c.source.replace(/<[^>]+>/g, '')),
].join('\n');
const total: Usage = { input: 0, output: 0, cached: 0 };
const add = (u: Usage) => {
  total.input += u.input;
  total.output += u.output;
  total.cached += u.cached;
};

console.log(
  `engine=${engineName} model=${model} brief=${briefModel} judge=${judgeModel} style=${style} cases=${file.cases.length}`,
);

const briefStarted = Date.now();
const { brief, usage: briefUsage } = await engine.brief(
  {
    medium,
    url: file.document.url,
    title: file.document.title,
    outline: [],
    mainText,
    userGlossary: [],
    sourceLang: 'en',
    targetLang: 'zh-CN',
  },
  AbortSignal.timeout(180_000),
);
add(briefUsage);
const briefMs = Date.now() - briefStarted;
const document: DocumentContext = {
  title: file.document.title,
  url: file.document.url,
  brief,
  glossary: mergeGlossary({ document: brief.glossary, seed: termsIn(mainText, SEED_GLOSSARY) }),
  outline: [],
  mainText,
};
console.log(`brief: ${briefMs} ms, ${brief.glossary.length} terms`);

const results = [];
for (const testCase of file.cases) {
  const started = Date.now();
  let translated = '';
  let firstTokenMs: number | null = null;
  for await (const item of engine.translate(
    {
      medium,
      segments: [
        {
          id: `${testCase.id}#0`,
          kind: testCase.source.length < 40 ? 'short' : 'block',
          source: testCase.source,
          placeholders: testCase.placeholders,
        },
      ],
      style,
      targetLang: 'zh-CN',
      document,
      firstMention: false,
    },
    AbortSignal.timeout(120_000),
  )) {
    if ('type' in item) {
      if (item.type === 'usage') add(item.usage);
    } else {
      translated = item.translated;
      firstTokenMs ??= Date.now() - started;
    }
  }
  const tagsOk = translated !== '' && parseTranslation(translated, testCase.placeholders).ok;
  const missingTerms = testCase.mustContain.filter(
    (term) => !term.split('|').some((form) => translated.includes(form)),
  );
  const score = translated ? await judge(testCase.source, translated) : null;
  results.push({
    ...testCase,
    translated,
    ms: Date.now() - started,
    firstResultMs: firstTokenMs,
    tagsOk,
    missingTerms,
    score,
  });
  console.log(
    `${tagsOk ? '✔' : '✘'} ${testCase.id.padEnd(22)} terms ${missingTerms.length === 0 ? 'ok ' : `✘ ${missingTerms.join(',')}`}  ` +
      `F${score?.faithfulness ?? '-'} L${score?.fluency ?? '-'}  ${translated}`,
  );
}

const withTerms = results.filter((r) => r.mustContain.length > 0);
const termHits = withTerms.reduce((n, r) => n + (r.mustContain.length - r.missingTerms.length), 0);
const termTotal = withTerms.reduce((n, r) => n + r.mustContain.length, 0);
const scored = results.filter((r) => r.score);
const avg = (pick: (r: (typeof scored)[number]) => number) =>
  scored.length
    ? Math.round((scored.reduce((n, r) => n + pick(r), 0) / scored.length) * 100) / 100
    : null;
const summary = {
  tagIntegrity: results.filter((r) => r.tagsOk).length / results.length,
  termAdherence: termTotal ? termHits / termTotal : 1,
  faithfulness: avg((r) => r.score!.faithfulness),
  fluency: avg((r) => r.score!.fluency),
  briefMs,
  medianCaseMs: [...results.map((r) => r.ms)].sort((a, b) => a - b)[Math.floor(results.length / 2)],
  usage: total,
};
console.log('\nsummary', JSON.stringify(summary, null, 2));

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outDir = resolve(ROOT, 'eval/results');
await mkdir(outDir, { recursive: true });
const outFile = resolve(outDir, `${stamp}-${engineName}-${model.replace(/[^\w.-]/g, '_')}.json`);
await writeFile(
  outFile,
  JSON.stringify(
    {
      engine: engineName,
      model,
      briefModel,
      judgeModel,
      style,
      casesFile: args.cases,
      brief,
      summary,
      results,
    },
    null,
    2,
  ),
);
console.log(`saved ${outFile}`);
if (summary.tagIntegrity < 1) process.exitCode = 1;
