/**
 * Talk instead of typing. The sound is recorded while the bars move. The browser's own speech recognition writes the
 * words as they are said; where it writes nothing (some browsers stay silent), the recording is written out by the
 * AI instead, every few seconds and once more at the end.
 */
import { useEffect, useRef, useState } from 'react';
import { transcribe } from '@/lib/transcribe';

interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start(): void;
  stop(): void;
}

const speech = () => {
  const w = window as unknown as { SpeechRecognition?: new () => Recognizer; webkitSpeechRecognition?: new () => Recognizer };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

const BARS = 16;
/** How often the recording is written out while the browser itself writes nothing. */
const EVERY_MS = 3000;
const BLOCKED = 'The microphone is blocked here. Open the app in Chrome or Edge and allow it, or click in the box and press Windows + H to dictate.';
const why = (err: unknown) => (err instanceof Error ? err.message : 'Voice did not work.');

interface Session {
  stream: MediaStream;
  recorder: MediaRecorder;
  context: AudioContext;
  analyser: AnalyserNode;
  chunks: Blob[];
  recognizer: Recognizer | null;
  /** What the browser wrote, and what the AI wrote when the browser wrote nothing. */
  browser: string;
  server: string;
  ended: boolean;
}

export function MicButton({ disabled, value, onChange }: { disabled?: boolean; /** The message box: what is said is added to it, and nothing is sent. */ value: string; onChange: (text: string) => void }) {
  const [state, setState] = useState<'idle' | 'talking' | 'writing'>('idle');
  const [problem, setProblem] = useState('');
  const session = useRef<Session | null>(null);
  const bars = useRef<HTMLSpanElement>(null);
  // The newest handler: the talking goes on across redraws.
  const change = useRef(onChange);
  change.current = onChange;
  /** What was in the box before talking started. */
  const before = useRef('');
  const put = (heard: string) => change.current([before.current, heard].filter(Boolean).join(' '));

  const release = (s: Session) => {
    s.ended = true;
    if (s.recognizer) {
      s.recognizer.onresult = null;
      s.recognizer.stop();
    }
    s.stream.getTracks().forEach((t) => t.stop());
    void s.context.close();
  };
  // Leaving the screen throws away what was being said.
  useEffect(
    () => () => {
      if (session.current && !session.current.ended) release(session.current);
      session.current = null;
    },
    []
  );

  // While talking: the bars follow the sound, the words flow into the box, and a silent browser is stood in for.
  useEffect(() => {
    const s = session.current;
    if (state !== 'talking' || !s) return;
    const data = new Uint8Array(s.analyser.frequencyBinCount);
    let frame = 0;
    const draw = () => {
      s.analyser.getByteFrequencyData(data);
      Array.from(bars.current?.children ?? []).forEach((bar, i) => ((bar as HTMLElement).style.height = `${3 + (data[i + 1] / 255) * 21}px`));
      frame = requestAnimationFrame(draw);
    };
    draw();
    let shown = '';
    const typing = window.setInterval(() => {
      const want = s.browser || s.server;
      if (shown === want) return;
      let same = 0;
      while (same < shown.length && shown[same] === want[same]) same++;
      // A corrected word is rewritten from where it differs; a long backlog is caught up faster.
      shown = want.slice(0, same + Math.max(1, Math.ceil((want.length - same) / 12)));
      put(shown);
    }, 25);
    let asking = false;
    const listening = window.setInterval(() => {
      if (asking || s.browser || !s.chunks.length) return;
      asking = true;
      void transcribe(new Blob(s.chunks, { type: s.recorder.mimeType }))
        .then((text) => {
          if (!s.ended && text) s.server = text;
          if (!s.ended) setProblem('');
        })
        .catch((err) => !s.ended && setProblem(why(err)))
        .finally(() => (asking = false));
    }, EVERY_MS);
    return () => {
      cancelAnimationFrame(frame);
      window.clearInterval(typing);
      window.clearInterval(listening);
    };
  }, [state]);

  const start = async () => {
    setProblem('');
    before.current = value.trim();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 64;
      context.createMediaStreamSource(stream).connect(analyser);
      const s: Session = { stream, context, analyser, recorder: new MediaRecorder(stream), chunks: [], recognizer: null, browser: '', server: '', ended: false };
      s.recorder.ondataavailable = (e) => {
        if (e.data.size) s.chunks.push(e.data);
      };
      s.recorder.start(1000);
      const Speech = speech();
      if (Speech) {
        const r = new Speech();
        r.continuous = true;
        r.interimResults = true;
        r.lang = navigator.language || 'en-US';
        r.onresult = (e) => {
          s.browser = Array.from(e.results, (result) => result[0].transcript.trim()).join(' ').trim();
        };
        // Its troubles are not shown: the recording stands in.
        r.onerror = () => {};
        try {
          r.start();
          s.recognizer = r;
        } catch {
          // The recording stands in.
        }
      }
      session.current = s;
      setState('talking');
    } catch (err) {
      setProblem(err instanceof DOMException && err.name === 'NotAllowedError' ? BLOCKED : why(err));
    }
  };

  const finish = async () => {
    const s = session.current;
    if (!s) return;
    setState('writing');
    // The last words are still on their way out of the recorder.
    await new Promise<void>((done) => {
      s.recorder.onstop = () => done();
      s.recorder.stop();
    });
    const browser = s.browser;
    release(s);
    try {
      const text = browser || (await transcribe(new Blob(s.chunks, { type: s.recorder.mimeType }))) || s.server;
      if (session.current !== s) return;
      if (text) {
        put(text);
      } else setProblem('Nothing was heard.');
    } catch (err) {
      setProblem(why(err));
    }
    if (session.current === s) setState('idle');
  };

  const talking = state === 'talking';
  return (
    <>
      {problem && <span className="order-last basis-full text-[11px] text-red" role="alert">{problem}</span>}
      {talking && (
        <span ref={bars} className="flex h-6 items-center gap-0.5 self-center" role="img" aria-label="Microphone level">
          {Array.from({ length: BARS }, (_, i) => (
            <span key={i} className="w-1 rounded-full bg-red" style={{ height: 3 }} />
          ))}
        </span>
      )}
      <button type="button" disabled={state === 'writing' || (disabled && !talking)} aria-pressed={talking} onClick={() => void (talking ? finish() : start())} title={talking ? 'Stop talking' : 'Talk instead of typing'} className={`shrink-0 whitespace-nowrap rounded-lg border px-3 py-1.5 text-sm font-semibold disabled:opacity-50 ${talking ? 'border-red bg-red text-white' : 'border-border text-ink hover:border-accent'}`}>
        {talking ? '■ Done talking' : state === 'writing' ? 'Writing it out…' : '🎤 Talk'}
      </button>
    </>
  );
}
