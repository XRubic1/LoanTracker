/** One question of an AI check, kept so a person can see what was looked at and what came back. */
export interface LogStep {
  title: string;
  model: string;
  seconds: number;
  input: number;
  output: number;
  /** The pictures sent, in order: the page's file and number, what it was sent as, and the picture itself. */
  pages: { name: string; label: string; image: string }[];
  /** The rules and facts sent with them. */
  told: string;
  /** The answer as it came back. */
  answered: string;
}

/** The log as plain text, for the clipboard: everything but the pictures. */
export const logText = (steps: LogStep[]) =>
  steps
    .map((s, i) =>
      [
        `${i + 1}. ${s.title}`,
        `${s.model} · ${s.seconds}s · ${s.input} tokens in, ${s.output} out`,
        `Pages: ${s.pages.map((p) => `${p.name} (${p.label})`).join('; ')}`,
        `Told:\n${s.told}`,
        `Answered:\n${s.answered}`,
      ].join('\n')
    )
    .join('\n\n');
