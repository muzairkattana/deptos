import React, { useEffect, useRef, useState } from 'react';
import {
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Mic,
  MicOff,
  Send,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CopilotAction,
  CopilotMessage,
  DeptContact,
  DeptForm,
  DeptNote,
  DeptSettings,
  FormRecord,
} from '../types';
import {
  startSpeechDictation,
  type DictationHandle,
} from '../services/liveAudio';
import {
  buildOfflineFallbackReply,
  evaluateLocalCopilotCommand,
} from '../utils/copilotActions';
import { resilientFetch } from '../utils/networkResilience';
import { buildPortalAuthHeaders } from '../utils/clientAuthHeaders';

interface CopilotDrawerProps {
  open: boolean;
  initialMode?: 'chat' | 'voice';
  forms: DeptForm[];
  records: FormRecord[];
  contacts: DeptContact[];
  notes: DeptNote[];
  settings: DeptSettings;
  onExecuteAction: (action: CopilotAction) => string | void;
  onClose: () => void;
  onToast: (message: string, type?: 'success' | 'info' | 'warning' | 'error') => void;
}

const QUICK_PROMPTS = [
  "Show participants who haven't received their certificate yet",
  'Create a Workshop Registration form with max 100 participants',
  'Summarize total registrations, limits & duplicate entries across forms',
  'Draft a formal notice with our organization branding for all participants',
];

export const CopilotDrawer: React.FC<CopilotDrawerProps> = ({
  open,
  initialMode = 'chat',
  forms,
  records,
  contacts,
  notes,
  settings,
  onExecuteAction,
  onClose,
  onToast,
}) => {
  const [headerControlsVisible, setHeaderControlsVisible] = useState(true);
  const [highThinking, setHighThinking] = useState(settings.highThinkingDefault);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [messages, setMessages] = useState<CopilotMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: `Ready to assist ${settings.departmentName}, ${settings.universityName}. Give me live commands in English or Roman Urdu — create forms with seat limits, pause/close forms, filter pending certificates, analyze records, or draft branded notices.`,
      timestamp: new Date().toISOString(),
    },
  ]);

  const dictationRef = useRef<DictationHandle | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  useEffect(() => {
    if (!open) {
      dictationRef.current?.stop();
      setDictating(false);
      return;
    }
    if (initialMode === 'voice') {
      inputRef.current?.focus();
    }
  }, [open, initialMode]);

  if (!open) return null;

  const buildContextSummary = () => {
    const formLines = forms.map((f) => {
      const recs = records.filter((r) => r.formId === f.id);
      const sentCerts = recs.filter((r) => r.certificateStatus === 'Sent').length;
      const pendingCerts = recs.filter(
        (r) =>
          (r.certificateStatus || (f.certificateConfig?.enabled ? 'Pending' : 'Not Enabled')) ===
          'Pending'
      ).length;
      const sampleRows = recs
        .slice(0, 12)
        .map(
          (r) =>
            `[${r.status}|Cert:${r.certificateStatus || (f.certificateConfig?.enabled ? 'Pending' : 'Off')}] ${JSON.stringify(r.data)}`
        )
        .join('; ');
      return `Form id="${f.id}" title="${f.title}" status=${f.status} limit=${f.maxResponses ?? 'Unlimited'} deadline=${f.deadline || 'Open'} certsEnabled=${Boolean(f.certificateConfig?.enabled)} (${recs.length} records, ${sentCerts} certs sent, ${pendingCerts} pending): ${sampleRows}`;
    });
    const contactSummary = contacts.map((c) => `${c.name} (${c.role}, ${c.category})`).join('; ');
    const noteSummary = notes.map((n) => `${n.title}: ${n.content}`).join('; ');
    return `Organization: ${settings.universityName} — ${settings.departmentName} (Coordinator: ${settings.adminName}, Approver: ${settings.hodName})\n\nForms & Records:\n${formLines.join('\n')}\n\nContacts (${contacts.length}): ${contactSummary}\n\nActive Notes (${notes.length}): ${noteSummary}`;
  };

  const applyActions = (actions: CopilotAction[]): string[] => {
    const executed: string[] = [];
    for (const action of actions) {
      const summary = onExecuteAction(action);
      executed.push(typeof summary === 'string' && summary ? summary : action.label);
    }
    return executed;
  };

  const sendMessage = async (textOverride?: string) => {
    const text = (textOverride ?? input).trim();
    if (!text || sending) return;

    const userMsg: CopilotMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text,
      timestamp: new Date().toISOString(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setSending(true);

    // Check deterministic local actionable workspace command first
    const localCommand = evaluateLocalCopilotCommand(text, {
      forms,
      records,
      contacts,
      notes,
      settings,
    });

    try {
      if (localCommand && localCommand.actions.length > 0) {
        const executed = applyActions(localCommand.actions);
        setMessages((prev) => [
          ...prev,
          {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: localCommand.reply,
            timestamp: new Date().toISOString(),
            highThinking,
            executedActions: executed,
          },
        ]);
        return;
      }

      const res = await resilientFetch(
        '/api/gemini/copilot',
        {
          method: 'POST',
          headers: buildPortalAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            messages: nextHistory.slice(-12).map((m) => ({ role: m.role, text: m.text })),
            contextSummary: buildContextSummary(),
            highThinking,
            conciseness: settings.aiConciseness,
            deptName: settings.departmentName,
            universityName: settings.universityName,
          }),
        },
        { timeoutMs: 25_000, retries: 0 }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Copilot request failed.');

      const serverActions: CopilotAction[] = Array.isArray(data.actions) ? data.actions : [];
      const executed = serverActions.length > 0 ? applyActions(serverActions) : undefined;

      setMessages((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: data.reply || 'Done.',
          timestamp: new Date().toISOString(),
          highThinking: Boolean(data.usedHighThinking),
          executedActions: executed,
        },
      ]);
    } catch {
      // Seamless local workspace intelligence fallback when cloud AI key isn't active
      const fallback = buildOfflineFallbackReply(text, {
        forms,
        records,
        contacts,
        notes,
        settings,
      });
      const fallbackText = localCommand?.reply || fallback.reply;
      setMessages((prev) => [
        ...prev,
        {
          id: `fb-${Date.now()}`,
          role: 'assistant',
          text: fallbackText,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setSending(false);
    }
  };

  const toggleChatDictation = () => {
    if (dictating) {
      dictationRef.current?.stop();
      setDictating(false);
      return;
    }
    setDictating(true);
    dictationRef.current = startSpeechDictation(
      settings.voiceLanguage,
      (transcript) => setInput(transcript),
      (err) => {
        setDictating(false);
        onToast(err, 'warning');
      },
      () => setDictating(false)
    );
  };

  return (
    <div
      className="fixed inset-0 z-[80] flex justify-end bg-slate-900/45 backdrop-blur-[3px] sm:p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="copilot-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full sm:max-w-[440px] h-[100dvh] sm:h-full bg-white sm:rounded-[28px] border border-slate-200/90 shadow-2xl flex flex-col overflow-hidden">
        {/* Always-Visible Sticky Chatbot Header */}
        <div className="shrink-0 pt-safe bg-gradient-to-r from-[var(--brand-soft-bg)] via-white to-white border-b border-slate-200">
          <div className="px-4 sm:px-5 py-3.5 flex items-center justify-between gap-2.5">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-2xl bg-[var(--brand-primary)] text-white shadow-sm flex items-center justify-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <h2 id="copilot-title" className="text-sm font-bold text-slate-900 truncate">
                  OrgOS AI Copilot
                </h2>
                <p className="text-[11px] text-slate-600 truncate">
                  {settings.departmentName} · {forms.length} forms · {records.length} records
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setHeaderControlsVisible((v) => !v)}
                aria-label={headerControlsVisible ? 'Hide copilot toolbar' : 'Show copilot toolbar'}
                title={headerControlsVisible ? 'Hide toolbar' : 'Show toolbar'}
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
              >
                {headerControlsVisible ? (
                  <ChevronUp className="w-4 h-4" />
                ) : (
                  <ChevronDown className="w-4 h-4" />
                )}
              </button>
              <button
                type="button"
                onClick={() =>
                  setMessages([
                    {
                      id: 'reset',
                      role: 'assistant',
                      text: `Conversation cleared. How can I assist ${settings.departmentName}?`,
                      timestamp: new Date().toISOString(),
                    },
                  ])
                }
                aria-label="Clear chat history"
                title="Clear chat"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close AI Copilot"
                title="Close"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-800 hover:bg-slate-100 shadow-xs transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Collapsible Dictation & High Thinking Controls */}
          {headerControlsVisible && (
            <div className="px-4 sm:px-5 pb-3 pt-1 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={toggleChatDictation}
                className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  dictating
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                }`}
              >
                {dictating ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                {dictating ? 'Listening… Tap to Stop' : 'Voice Dictate'}
              </button>

              <button
                type="button"
                onClick={() => setHighThinking((h) => !h)}
                aria-pressed={highThinking}
                className={`min-h-[34px] px-3 rounded-xl border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                  highThinking
                    ? 'bg-white border-[var(--brand-primary)] text-[var(--brand-text-on-soft)] shadow-2xs'
                    : 'bg-white border-slate-200 text-slate-600'
                }`}
              >
                <Brain className="w-3.5 h-3.5" />
                High Thinking {highThinking ? 'On' : 'Off'}
              </button>
            </div>
          )}
        </div>

        <>
            {/* Scrollable Messages */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3.5">
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`flex flex-col ${m.role === 'user' ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[90%] rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-line ${
                      m.role === 'user'
                        ? 'bg-[var(--brand-primary)] text-white rounded-br-sm'
                        : 'bg-slate-100 text-slate-800 rounded-bl-sm'
                    }`}
                  >
                    {m.text}
                    {m.executedActions && m.executedActions.length > 0 && (
                      <div className="mt-2.5 pt-2 border-t border-slate-200/80 space-y-1">
                        {m.executedActions.map((act, idx) => (
                          <div
                            key={idx}
                            data-testid="copilot-action-badge"
                            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-white border border-[var(--brand-border)] text-[11px] font-semibold text-[var(--brand-text-on-soft)]"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                            <span>Executed: {act}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <span className="text-[10px] text-slate-400 mt-1 px-1">
                    {m.role === 'assistant' && m.highThinking ? 'High Thinking · ' : ''}
                    {new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              ))}
              {sending && (
                <div className="rounded-2xl bg-slate-100 px-4 py-3 text-xs text-slate-500 max-w-[75%]">
                  {highThinking ? 'Reasoning with High Thinking…' : 'Running command…'}
                </div>
              )}
              <div ref={threadEndRef} />
            </div>

            {/* Quick Actionable Command Buttons */}
            <div className="px-4 py-2.5 border-t border-slate-100 grid grid-cols-2 gap-1.5">
              {QUICK_PROMPTS.map((q, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => sendMessage(q)}
                  disabled={sending}
                  title={q}
                  className="px-2.5 py-2 rounded-lg bg-slate-100 hover:bg-slate-200/80 text-[11px] text-slate-700 text-left truncate transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>

            {/* Input Form with Voice Dictation */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              className="p-4 border-t border-slate-200 flex items-center gap-2"
            >
              <button
                type="button"
                onClick={toggleChatDictation}
                aria-label={dictating ? 'Stop voice dictation' : 'Dictate command by voice'}
                className={`min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl border transition-colors ${
                  dictating
                    ? 'bg-red-50 border-red-200 text-red-600'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                {dictating ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <input
                ref={inputRef}
                type="text"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Command Copilot in English or Roman Urdu…"
                aria-label="Message OrgOS AI Copilot"
                className="flex-1 min-h-[44px] rounded-xl border border-slate-200 px-3.5 text-sm text-slate-900 focus:outline-none focus:border-[var(--brand-primary)]"
              />
              <button
                type="submit"
                disabled={sending || !input.trim()}
                aria-label="Send message to Copilot"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] disabled:opacity-40 text-white"
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
        </>
      </div>
    </div>
  );
};
