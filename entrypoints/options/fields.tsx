import type { ReactNode } from 'react';

/** A labelled row with its control on the right (System Settings style). */
export function Field(props: { label: string; children: ReactNode }) {
  return (
    <label className="row field">
      <span className="row-title">{props.label}</span>
      <span className="control">{props.children}</span>
    </label>
  );
}

export function TextInput(props: {
  value: string;
  onChange: (value: string) => void;
  type?: 'text' | 'url' | 'password';
  placeholder?: string;
  /** Offer the engine's model names (a datalist), fetched when the field is focused. */
  suggestModels?: () => void;
}) {
  return (
    <input
      type={props.type ?? 'text'}
      value={props.value}
      placeholder={props.placeholder}
      autoComplete="off"
      spellCheck={false}
      {...(props.suggestModels ? { list: 'model-list', onFocus: props.suggestModels } : {})}
      onChange={(e) => props.onChange(e.target.value)}
    />
  );
}

/** `emptyLabel`: label of the "" choice (e.g. "same as translation"); null = one must be picked. */
export function ModelSelect(props: {
  value: string;
  onChange: (value: string) => void;
  emptyLabel: string | null;
  models: readonly string[];
}) {
  const { value, models } = props;
  return (
    <select value={value} onChange={(e) => props.onChange(e.target.value)}>
      {props.emptyLabel !== null ? (
        <option value="">{props.emptyLabel}</option>
      ) : (
        !value && (
          <option value="" disabled>
            {models.length > 0 ? 'Choose a model' : 'Sign in to see models'}
          </option>
        )
      )}
      {value && !models.includes(value) && <option value={value}>{value}</option>}
      {models.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
    </select>
  );
}
