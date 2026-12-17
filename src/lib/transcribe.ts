/** A recording written out as words by the AI (the "transcribe" mode of the rate-con-ai function). */
import { getSupabase } from '@/lib/supabase';
import { errorMessage } from '@/lib/brokerAi';

export async function transcribe(sound: Blob): Promise<string> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Supabase not configured');
  const url = await new Promise<string>((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result));
    reader.onerror = () => failed(new Error('The recording could not be read.'));
    reader.readAsDataURL(sound);
  });
  const { data, error } = await supabase.functions.invoke('rate-con-ai', { body: { mode: 'transcribe', audio: url.slice(url.indexOf(',') + 1), mime: sound.type } });
  const payload = data as { text?: string; error?: string } | null;
  const failed = payload?.error ?? (error ? ((await errorMessage(error)) ?? 'The AI could not be reached.') : '');
  // The function as deployed before voice does not know this question.
  if (failed === 'Nothing to read.') throw new Error('Writing out your voice needs the updated rate-con-ai function to be deployed.');
  if (failed) throw new Error(failed);
  return payload?.text?.trim() ?? '';
}
