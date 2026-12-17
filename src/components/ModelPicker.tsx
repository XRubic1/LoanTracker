/** The AI model switch: one click on a model, and the next question goes to it. */
import { isModelId, useAiModel, type AiRole } from '@/lib/aiModel';

export function ModelPickers() {
  return (
    <div className="space-y-1">
      <ModelPicker role="read" label="Reads and sorts" />
      <ModelPicker role="review" label="Reviews" />
    </div>
  );
}

function ModelPicker({ role, label }: { role: AiRole; label: string }) {
  const { model, models, pick, add } = useAiModel(role);
  const chip = (on: boolean) => `rounded-full border px-2 py-0.5 text-[11px] ${on ? 'border-accent bg-accent font-semibold text-white' : 'border-border text-muted hover:border-accent hover:text-ink'}`;
  return (
    <div className="flex flex-wrap items-center gap-1" role="group" aria-label={`AI model: ${label}`}>
      <span className="mr-1 text-[10px] font-medium uppercase tracking-widest text-label">{label}</span>
      {['', ...models].map((id) => (
        <button key={id} type="button" aria-pressed={model === id} className={chip(model === id)} onClick={() => pick(id)}>
          {id || 'Default'}
        </button>
      ))}
      <button
        type="button"
        className={chip(false)}
        title="Use another model ID"
        onClick={() => {
          const id = window.prompt('Model ID (claude-…, gpt-…, o…)')?.trim();
          if (!id) return;
          if (isModelId(id)) add(id);
          else window.alert('That does not look like a model ID.');
        }}
      >
        +
      </button>
    </div>
  );
}
