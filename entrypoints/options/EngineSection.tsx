import { useRef, useState } from 'react';
import { browser } from 'wxt/browser';

import { toPlainText } from '../../src/core/serializer';
import { sendToBackground } from '../../src/shared/messages';
import { ENGINES, type EngineChoice } from '../../src/shared/types';
import {
  ANTHROPIC_DEFAULT_BASE_URL,
  configurationProblem,
  engineOrigin,
  normalizeSettings,
  OPENAI_DEFAULT_BASE_URL,
  type Settings,
} from '../../src/storage/settings';
import { loadSettings } from '../../src/storage/settings-store';
import { ENGINE_LABELS } from '../../src/ui/engines';
import { ChatGptPanel, defaultChatGptModel } from './ChatGptPanel';
import { Field, ModelSelect, TextInput } from './fields';
import { saveChange } from './settings';

type Status = { state: 'idle' | 'busy' | 'ok' | 'error'; text: string };
const idle: Status = { state: 'idle', text: '' };

/** The service and account a list of models came from. */
function serviceOf(settings: Settings): string {
  const { engine, openai, anthropic } = settings;
  const account =
    engine === 'openai-compatible' ? openai : engine === 'anthropic' ? anthropic : null;
  return JSON.stringify([engine, account?.baseUrl, account?.apiKey]);
}

export function EngineSection(props: {
  settings: Settings;
  apply: (next: Settings) => void;
  /** Resolves once every edit made on the page is stored. */
  persist: () => Promise<void>;
}) {
  const { settings, persist } = props;
  const [test, setTest] = useState<Status>(idle);
  const [found, setFound] = useState<{ service: string; models: string[] } | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const problem = configurationProblem(settings);

  // Model names belong to the service that listed them, not to whatever is chosen when they arrive.
  const service = serviceOf(settings);
  const models = found?.service === service ? found.models : [];
  /** The latest edit: the result of a test that ran before it says nothing about it. */
  const edits = useRef(0);

  const apply = (next: Settings) => {
    edits.current++;
    setTest(idle);
    props.apply(next);
  };
  const setEngine = (engine: EngineChoice) => {
    setModelsError(null);
    apply({ ...settings, engine });
  };
  const setOpenAi = (key: keyof Settings['openai'], value: string) =>
    apply({ ...settings, openai: { ...settings.openai, [key]: value } });
  const setAnthropic = (key: keyof Settings['anthropic'], value: string) =>
    apply({ ...settings, anthropic: { ...settings.anthropic, [key]: value } });
  const setChatGpt = (key: keyof Settings['chatgpt'], value: string) =>
    apply({ ...settings, chatgpt: { ...settings.chatgpt, [key]: value } });

  /** After signing in to ChatGPT: list the plan's models and pick a default if none is set. */
  const onChatGptReady = async () => {
    const stored = await loadSettings();
    if (stored.engine !== 'chatgpt-subscription') return;
    setModelsError(null);
    const result = await sendToBackground<'engine/models'>({ type: 'engine/models' }).catch(
      (e: unknown) => ({ ok: false as const, message: String(e) }),
    );
    if (!result.ok) {
      setModelsError(result.message);
      return;
    }
    setFound({ service: serviceOf(stored), models: result.models });
    if (stored.chatgpt.model || result.models.length === 0) return;
    const model = defaultChatGptModel(result.models);
    await saveChange({ kind: 'default-chatgpt-model', model });
  };

  /** Model suggestions for the API-key engines, fetched quietly when a model field is focused. */
  const suggestModels = async () => {
    if (models.length > 0 || problem) return;
    await persist();
    const result = await sendToBackground<'engine/models'>({ type: 'engine/models' }).catch(
      () => null,
    );
    if (result?.ok) setFound({ service, models: result.models });
  };
  const suggest = () => void suggestModels();

  const runTest = async () => {
    // First await of the click: lets the background reach endpoints without CORS (e.g. Ollama).
    const origin = engineOrigin(normalizeSettings(settings));
    if (origin) await browser.permissions.request({ origins: [`${origin}/*`] }).catch(() => false);
    const tested = edits.current;
    setTest({ state: 'busy', text: 'Testing connection…' });
    await persist();
    const result = await sendToBackground<'engine/test'>({ type: 'engine/test' }).catch(
      (e: unknown) => ({ ok: false as const, message: String(e) }),
    );
    if (tested !== edits.current) return;
    setTest(
      result.ok
        ? { state: 'ok', text: `Connection successful. ${toPlainText(result.sample)}` }
        : { state: 'error', text: result.message },
    );
  };

  // The Mock engine is for development builds (or if it is already chosen).
  const choices = ENGINES.filter(
    (engine) => engine !== 'mock' || settings.engine === 'mock' || import.meta.env.DEV,
  );

  return (
    <>
      <h2 className="section-title">Translation engine</h2>
      <p className="footnote provider-disclosure">
        Your chosen provider receives the text you translate or look up, along with page context
        such as the title, site and nearby text. This also applies to sites you set to translate
        automatically.{' '}
        <a
          href="https://github.com/yukunlabs/interlyn/blob/main/docs/privacy.md"
          target="_blank"
          rel="noreferrer"
        >
          Privacy policy
        </a>
      </p>
      <div className="group">
        {choices.map((engine) => (
          <label className="row" key={engine}>
            <span className="row-text">
              <span className="row-title">{ENGINE_LABELS[engine].name}</span>
              <span className="row-subtitle">{ENGINE_LABELS[engine].hint}</span>
            </span>
            <input
              type="radio"
              className="checkmark"
              name="engine"
              value={engine}
              checked={settings.engine === engine}
              onChange={() => setEngine(engine)}
            />
          </label>
        ))}
      </div>

      {settings.engine === 'chatgpt-subscription' && (
        <>
          <h2 className="section-title">ChatGPT account</h2>
          <ChatGptPanel persist={persist} onReady={() => void onChatGptReady()}>
            <Field label="Translation model">
              <ModelSelect
                value={settings.chatgpt.model}
                onChange={(v) => setChatGpt('model', v)}
                emptyLabel={null}
                models={models}
              />
            </Field>
            <Field label="Context model">
              <ModelSelect
                value={settings.chatgpt.briefModel}
                onChange={(v) => setChatGpt('briefModel', v)}
                emptyLabel="Same as translation model"
                models={models}
              />
            </Field>
            {modelsError && (
              <div className="row">
                <span className="row-subtitle" data-state="error" data-testid="chatgpt-models">
                  {modelsError}{' '}
                  <button type="button" className="btn-link" onClick={() => void onChatGptReady()}>
                    Retry
                  </button>
                </span>
              </div>
            )}
          </ChatGptPanel>
        </>
      )}

      {settings.engine === 'openai-compatible' && (
        <>
          <h2 className="section-title">OpenAI-compatible API</h2>
          <div className="group">
            <Field label="Base URL">
              <TextInput
                type="url"
                value={settings.openai.baseUrl}
                onChange={(v) => setOpenAi('baseUrl', v)}
                placeholder={OPENAI_DEFAULT_BASE_URL}
              />
            </Field>
            <Field label="API key">
              <TextInput
                type="password"
                value={settings.openai.apiKey}
                onChange={(v) => setOpenAi('apiKey', v)}
                placeholder="sk-…"
              />
            </Field>
            <Field label="Translation model">
              <TextInput
                value={settings.openai.model}
                onChange={(v) => setOpenAi('model', v)}
                placeholder="A fast model"
                suggestModels={suggest}
              />
            </Field>
            <Field label="Context model">
              <TextInput
                value={settings.openai.briefModel}
                onChange={(v) => setOpenAi('briefModel', v)}
                placeholder="Same as translation model"
                suggestModels={suggest}
              />
            </Field>
          </div>
        </>
      )}

      {settings.engine === 'anthropic' && (
        <>
          <h2 className="section-title">Anthropic</h2>
          <div className="group">
            <Field label="API key">
              <TextInput
                type="password"
                value={settings.anthropic.apiKey}
                onChange={(v) => setAnthropic('apiKey', v)}
                placeholder="sk-ant-…"
              />
            </Field>
            <Field label="Translation model">
              <TextInput
                value={settings.anthropic.model}
                onChange={(v) => setAnthropic('model', v)}
                suggestModels={suggest}
              />
            </Field>
            <Field label="Context model">
              <TextInput
                value={settings.anthropic.briefModel}
                onChange={(v) => setAnthropic('briefModel', v)}
                placeholder="Same as translation model"
                suggestModels={suggest}
              />
            </Field>
            <Field label="Base URL">
              <TextInput
                type="url"
                value={settings.anthropic.baseUrl}
                onChange={(v) => setAnthropic('baseUrl', v)}
                placeholder={ANTHROPIC_DEFAULT_BASE_URL}
              />
            </Field>
          </div>
        </>
      )}

      <datalist id="model-list">
        {models.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>

      <div className="group group-gap">
        <div className="row">
          <span className="row-text">
            <span className="row-title">Connection</span>
            {test.state !== 'idle' ? (
              <span className="row-subtitle" data-state={test.state} data-testid="test-result">
                {test.text}
              </span>
            ) : problem ? (
              <span className="row-subtitle" data-state="error" data-testid="problem">
                {problem}
              </span>
            ) : (
              <span className="row-subtitle">Translate a sample sentence with this engine.</span>
            )}
          </span>
          <button
            type="button"
            className="btn"
            data-testid="test"
            disabled={!!problem || test.state === 'busy'}
            onClick={() => void runTest()}
          >
            Test connection
          </button>
        </div>
      </div>
    </>
  );
}
