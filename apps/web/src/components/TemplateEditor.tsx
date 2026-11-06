import { useEffect, useId, useState } from "react";
import { lintTemplate } from "@rpi/shared";

export interface TemplateEditorProps {
  /** The template the preview uses. */
  value: string;
  /** The template of the executed run, if any. */
  executed: string | undefined;
  defaultTemplate: string | undefined;
  /** Called 100 ms after typing stops, and immediately on reset or when focus leaves. */
  onChange: (template: string) => void;
  debounceMs?: number;
}

/** Edits the system prompt template; the prompt preview follows without a request. */
export function TemplateEditor({
  value,
  executed,
  defaultTemplate,
  onChange,
  debounceMs = 100,
}: TemplateEditorProps) {
  const [text, setText] = useState(value);
  const [previousValue, setPreviousValue] = useState(value);
  const warningsId = useId();

  // External changes (reset, a new run) replace the text and cancel a pending edit.
  if (value !== previousValue) {
    setPreviousValue(value);
    setText(value);
  }
  useEffect(() => {
    if (text === value) return;
    const timer = setTimeout(() => onChange(text), debounceMs);
    return () => clearTimeout(timer);
  }, [text, value, onChange, debounceMs]);

  const reset = (template: string) => {
    setText(template);
    onChange(template);
  };
  const issues = lintTemplate(text);

  return (
    <div className="template-editor">
      <label htmlFor={`${warningsId}-input`}>System prompt template</label>
      <textarea
        id={`${warningsId}-input`}
        aria-describedby={issues.length ? warningsId : undefined}
        className="template-input"
        rows={6}
        spellCheck={false}
        value={text}
        onChange={(e) => setText(e.target.value)}
        // Clicking Run moves focus first, so a run never misses an edit still in its debounce.
        onBlur={() => text !== value && onChange(text)}
      />
      <div className="template-actions">
        <button
          type="button"
          disabled={executed === undefined || text === executed}
          onClick={() => executed !== undefined && reset(executed)}
        >
          Reset to executed
        </button>
        <button
          type="button"
          disabled={defaultTemplate === undefined || text === defaultTemplate}
          onClick={() => defaultTemplate !== undefined && reset(defaultTemplate)}
        >
          Reset to default
        </button>
      </div>
      {issues.length > 0 && (
        <ul id={warningsId} className="template-warnings" aria-label="Template warnings">
          {issues.map((issue) => (
            <li key={`${issue.kind}-${issue.start ?? 0}`} data-kind={issue.kind}>
              {issue.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
