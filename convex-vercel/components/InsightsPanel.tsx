'use client';

import clsx from 'clsx';
import { useCallback, useEffect, useRef, useState } from 'react';

/** The on-screen data snapshot sent to the LLM. */
export interface InsightsContext {
  level: 'national' | 'state' | 'county';
  label: string;
  stats: Record<string, unknown>;
  rows: Record<string, unknown>[];
}

interface InsightsPanelProps {
  context: InsightsContext;
  /** False while the underlying Convex queries are still loading. */
  ready: boolean;
}

interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

const SUGGESTIONS = [
  'Which areas punch above their income level?',
  'How strong is the income–score relationship here?',
  'What are the biggest outliers and why might that be?',
];

/** Stable per-browser-session ID for server-side usage caps. */
function getSessionId(): string {
  if (typeof window === 'undefined') return 'ssr';
  let id = sessionStorage.getItem('insights-session-id');
  if (!id) {
    id = crypto.randomUUID();
    sessionStorage.setItem('insights-session-id', id);
  }
  return id;
}

async function streamInsights(
  body: unknown,
  onChunk: (text: string) => void,
  signal: AbortSignal
): Promise<void> {
  const res = await fetch('/api/insights', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    if (res.status === 503) {
      // Service (or its usage tracking) is down — keep it friendly.
      throw new Error('GenAI service currently offline, please check back tomorrow.');
    }
    const detail = await res.text().catch(() => '');
    throw new Error(detail || `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk(decoder.decode(value, { stream: true }));
  }
}

export default function InsightsPanel({ context, ready }: InsightsPanelProps) {
  const [summary, setSummary] = useState('');
  const [summaryStatus, setSummaryStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [summaryError, setSummaryError] = useState('');
  const [chat, setChat] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState('');
  const [tab, setTab] = useState<'read' | 'ask'>('read');

  // Latest context for chat sends; avoids stale closures
  const contextRef = useRef(context);
  contextRef.current = context;

  const summaryAbort = useRef<AbortController | null>(null);
  const chatAbort = useRef<AbortController | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const generateSummary = useCallback(() => {
    summaryAbort.current?.abort();
    const ctrl = new AbortController();
    summaryAbort.current = ctrl;
    setSummary('');
    setSummaryError('');
    setSummaryStatus('loading');
    streamInsights(
      { mode: 'summary', context: contextRef.current, sessionId: getSessionId() },
      chunk => setSummary(prev => prev + chunk),
      ctrl.signal
    )
      .then(() => { if (!ctrl.signal.aborted) setSummaryStatus('done'); })
      .catch((err: Error) => {
        if (ctrl.signal.aborted) return;
        setSummaryError(err.message);
        setSummaryStatus('error');
      });
  }, []);

  // Auto-generate when the drill level / selection changes (once data is ready)
  useEffect(() => {
    if (!ready || context.rows.length === 0) return;
    generateSummary();
    return () => summaryAbort.current?.abort();
    // Re-run only when the view identity changes, not on every data tick
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, context.level, context.label]);

  const ask = useCallback((questionRaw: string) => {
    const question = questionRaw.trim();
    if (!question || chatBusy) return;
    chatAbort.current?.abort();
    const ctrl = new AbortController();
    chatAbort.current = ctrl;
    setChatError('');
    setChatBusy(true);
    setInput('');

    setChat(prev => {
      const history = prev;
      const next: ChatTurn[] = [
        ...prev,
        { role: 'user', content: question },
        { role: 'assistant', content: '' },
      ];
      streamInsights(
        {
          mode: 'chat',
          context: contextRef.current,
          question,
          history,
          sessionId: getSessionId(),
        },
        chunk =>
          setChat(cur => {
            const copy = cur.slice();
            const last = copy[copy.length - 1];
            if (last?.role === 'assistant') {
              copy[copy.length - 1] = { ...last, content: last.content + chunk };
            }
            return copy;
          }),
        ctrl.signal
      )
        .then(() => { if (!ctrl.signal.aborted) setChatBusy(false); })
        .catch((err: Error) => {
          if (ctrl.signal.aborted) return;
          setChatError(err.message);
          setChatBusy(false);
        });
      return next;
    });
  }, [chatBusy]);

  useEffect(() => {
    if (chat.length) chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [chat]);

  const askAndShow = (q: string) => {
    setTab('ask');
    ask(q);
  };

  return (
    <div className="card flex h-full min-h-[420px] flex-col overflow-hidden">
      {/* ── Header: title + tabs ── */}
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 pt-4">
        <div role="tablist" aria-label="AI insights" className="flex gap-5">
          {(['read', 'ask'] as const).map(t => (
            <button
              key={t}
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
              className={clsx(
                '-mb-px border-b-2 pb-3 text-sm font-medium transition-colors',
                tab === t ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
              )}
            >
              {t === 'read' ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-accent">✦</span> AI summary
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  Ask the data
                  {chat.length > 0 && (
                    <span className="rounded-full bg-sunken px-1.5 font-mono text-[0.65rem] text-muted">
                      {chat.filter(c => c.role === 'user').length}
                    </span>
                  )}
                </span>
              )}
            </button>
          ))}
        </div>
        {tab === 'read' && (
          <button
            onClick={generateSummary}
            disabled={summaryStatus === 'loading' || !ready}
            title="Regenerate summary"
            aria-label="Regenerate summary"
            className="-mt-3 grid h-7 w-7 place-items-center rounded-full text-muted transition-colors hover:bg-hover hover:text-ink disabled:opacity-40"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className={clsx(summaryStatus === 'loading' && 'animate-spin')}
            >
              <path d="M21 12a9 9 0 1 1-2.64-6.36" />
              <path d="M21 3v6h-6" />
            </svg>
          </button>
        )}
      </div>

      {/* ── Body ── */}
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {tab === 'read' ? (
          <>
            <div className="kicker mb-3">The read on {context.label}</div>
            {summaryStatus === 'error' ? (
              <p className="text-sm text-negative">{summaryError}</p>
            ) : summary === '' && summaryStatus === 'loading' ? (
              <div className="space-y-2.5">
                <div className="skeleton h-4 w-full rounded" />
                <div className="skeleton h-4 w-11/12 rounded" />
                <div className="skeleton h-4 w-4/5 rounded" />
                <div className="skeleton h-4 w-full rounded" />
                <div className="skeleton h-4 w-2/3 rounded" />
              </div>
            ) : (
              <p className="font-serif text-[1.05rem] leading-[1.7] whitespace-pre-wrap">
                {summary || <span className="text-muted">Select data to generate a summary.</span>}
                {summaryStatus === 'loading' && <span className="animate-pulse text-accent">▍</span>}
              </p>
            )}
          </>
        ) : chat.length === 0 ? (
          <div className="flex flex-col gap-2">
            <div className="kicker mb-1">Try asking</div>
            {SUGGESTIONS.map(s => (
              <button
                key={s}
                onClick={() => ask(s)}
                disabled={chatBusy || !ready}
                className="group flex items-center justify-between gap-3 rounded-lg border border-line-strong bg-surface px-3.5 py-2.5 text-left text-sm transition-colors hover:border-accent disabled:opacity-50"
              >
                {s}
                <span className="text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-accent">→</span>
              </button>
            ))}
          </div>
        ) : (
          <div className="space-y-3">
            {chat.map((turn, i) => (
              <div
                key={i}
                className={
                  turn.role === 'user'
                    ? 'ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-accent px-3.5 py-2 text-sm text-accent-ink'
                    : 'max-w-[95%] whitespace-pre-wrap text-sm leading-relaxed'
                }
              >
                {turn.content}
                {turn.role === 'assistant' &&
                  chatBusy &&
                  i === chat.length - 1 && <span className="animate-pulse text-accent">▍</span>}
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>
        )}
        {tab === 'ask' && chatError && <p className="mt-3 text-sm text-negative">{chatError}</p>}
      </div>

      {/* ── Footer: ask box (always visible) ── */}
      <div className="border-t border-line bg-sunken/60 px-4 py-3">
        <form
          onSubmit={e => {
            e.preventDefault();
            askAndShow(input);
          }}
          className="flex gap-2 rounded-full border border-line-strong bg-surface p-1 pl-4 transition-colors focus-within:border-accent"
        >
          <input
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder={`Ask about ${context.label}…`}
            disabled={!ready}
            className="min-w-0 flex-1 bg-transparent text-sm placeholder:text-muted focus:outline-none"
          />
          <button
            type="submit"
            disabled={chatBusy || !input.trim() || !ready}
            className="rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            {chatBusy ? '…' : 'Ask'}
          </button>
        </form>
        <p className="mt-2 px-1 text-[0.7rem] leading-snug text-muted">
          AI-generated from the figures on screen — a starting point, not a finding.
        </p>
      </div>
    </div>
  );
}
