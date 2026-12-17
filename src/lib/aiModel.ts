/**
 * Which AI model this browser asks. "" is the server's own choice (its AI_MODEL secrets). Sent with every question to
 * the rate-con-ai function, so models can be compared by switching. Only this browser is affected.
 */
import { useSyncExternalStore } from 'react';

/** Two jobs: a cheap model reads and sorts, a stronger one reviews. */
export type AiRole = 'read' | 'review';
const KEYS: Record<AiRole, string> = { read: 'opsdesk.aiReadModel', review: 'opsdesk.aiModel' };
const CUSTOM = 'opsdesk.aiModels';
const BUILT_IN = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'gpt-4o-mini', 'gpt-4o'];
/** The same shape the server accepts. */
export const isModelId = (id: string) => /^(claude-|gpt-|o\d)[\w.-]{0,60}$/.test(id);

const listeners = new Set<() => void>();
const read = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered; the server's own model is used next time.
  }
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  window.addEventListener('storage', l);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', l);
  };
};

/** What to send with a question: nothing when the server should choose. */
export const chosenModel = (role: AiRole = 'review'): { model?: string } => (isModelId(read(KEYS[role])) ? { model: read(KEYS[role]) } : {});

export function useAiModel(role: AiRole) {
  const model = useSyncExternalStore(subscribe, () => read(KEYS[role]));
  const added = useSyncExternalStore(subscribe, () => read(CUSTOM));
  const models = [...new Set([...BUILT_IN, ...added.split(',').filter(isModelId)])];
  return {
    model,
    models,
    pick: (id: string) => write(KEYS[role], id),
    /** A model not in the list, typed once and kept. */
    add: (id: string) => {
      write(CUSTOM, [...new Set([...added.split(',').filter(Boolean), id])].join(','));
      write(KEYS[role], id);
    },
  };
}
