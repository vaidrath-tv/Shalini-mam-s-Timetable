import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  MessageSquarePlus,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import type { AuthUser } from '../types';
import { apiFetch } from '../lib/api';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: string[];
  timestamp?: string;
}

interface ChatSessionItem {
  id: number;
  title: string;
  messages: ChatMessage[];
  updatedAt: string;
}

interface CampusAssistantProps {
  user: AuthUser;
  mode: 'page' | 'drawer';
  onCloseDrawer?: () => void;
}

function getSuggestedPrompts(role: AuthUser['role']): string[] {
  if (role === 'STUDENT' || role === 'CR') {
    return [
      'What is my next class and room today?',
      'Show my free slots this week',
      'Which hackathons and workshops are coming up?',
      'Are there any timetable changes or room shifts this week?',
    ];
  }
  if (role === 'FACULTY') {
    return [
      'What is my teaching schedule today?',
      'Which free periods do I have this week?',
      'Are there any upcoming campus events or seminars?',
      'List my assigned subjects and sections',
    ];
  }
  return [
    'Are there any timetable conflicts right now?',
    'Which classrooms are free right now?',
    'Summarize pending change requests and overloaded faculty',
    'List upcoming college-wide events and exams',
  ];
}

export const CampusAssistant: React.FC<CampusAssistantProps> = ({
  user,
  mode,
  onCloseDrawer,
}) => {
  const [sessions, setSessions] = useState<ChatSessionItem[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const suggestions = getSuggestedPrompts(user.role);

  const loadSessions = async () => {
    try {
      const data = await apiFetch<ChatSessionItem[]>('/api/chat/sessions');
      setSessions(data || []);
      if (data && data.length > 0 && activeSessionId === null && messages.length === 0) {
        setActiveSessionId(data[0].id);
        setMessages(data[0].messages || []);
      }
    } catch {
      // ignore initial history load error
    }
  };

  useEffect(() => {
    loadSessions();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const handleSend = async (promptText?: string) => {
    const text = (promptText ?? input).trim();
    if (!text || sending) return;
    setInput('');
    setError(null);
    setSending(true);

    const optimisticUser: ChatMessage = {
      role: 'user',
      content: text,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    try {
      const res = await apiFetch<{
        sessionId: number;
        reply: string;
        sources: string[];
        usedFallback?: boolean;
        warning?: string;
      }>('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          sessionId: activeSessionId,
        }),
      });

      setActiveSessionId(res.sessionId);
      if (res.warning) setWarning(res.warning);
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: res.reply,
          sources: res.sources || [],
          timestamp: new Date().toISOString(),
        },
      ]);
      await loadSessions();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach SmartCampus Assistant.');
    } finally {
      setSending(false);
    }
  };

  const handleNewChat = () => {
    setActiveSessionId(null);
    setMessages([]);
    setWarning(null);
    setError(null);
  };

  const chatBody = (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-white dark:bg-slate-900 shrink-0">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white flex items-center justify-center">
            <Bot className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white leading-tight">
              VVCE Campus Assistant
            </h2>
            <p className="text-[11px] text-slate-500 flex items-center gap-1">
              <ShieldCheck className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
              Role-filtered to your {user.role.replace('_', ' ')} permissions
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleNewChat}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="New conversation"
          >
            <MessageSquarePlus className="w-4 h-4" />
          </button>
          {mode === 'drawer' && onCloseDrawer && (
            <button
              type="button"
              onClick={onCloseDrawer}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close assistant"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 bg-slate-50/70 dark:bg-slate-950/60">
        {warning && (
          <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-300">
            {warning}
          </div>
        )}
        {error && (
          <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        {messages.length === 0 ? (
          <div className="max-w-lg mx-auto py-8 text-center space-y-5">
            <div className="w-12 h-12 rounded-xl bg-[#0F294A]/10 dark:bg-amber-500/15 text-[#0F294A] dark:text-amber-400 flex items-center justify-center mx-auto">
              <Sparkles className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Ask about VVCE schedules, free slots, rooms & events
              </h3>
              <p className="text-xs text-slate-500 mt-1">
                Grounded strictly in live SmartCampus records for {user.fullName}.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-left">
              {suggestions.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => handleSend(q)}
                  className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-[#0F294A] dark:hover:border-amber-500 text-xs font-medium text-slate-700 dark:text-slate-200 transition-colors"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, idx) => (
            <div
              key={idx}
              className={`flex items-start gap-2.5 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              {m.role === 'assistant' && (
                <div className="w-7 h-7 rounded-lg bg-[#0F294A] dark:bg-amber-600 text-white flex items-center justify-center shrink-0 mt-0.5">
                  <Bot className="w-3.5 h-3.5" />
                </div>
              )}
              <div
                className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap ${
                  m.role === 'user'
                    ? 'bg-[#0F294A] dark:bg-amber-600 text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-slate-100'
                }`}
              >
                {m.content}
                {m.sources && m.sources.length > 0 && (
                  <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                    Sources: {m.sources.join(' · ')}
                  </div>
                )}
              </div>
              {m.role === 'user' && (
                <div className="w-7 h-7 rounded-lg bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 flex items-center justify-center shrink-0 mt-0.5">
                  <User className="w-3.5 h-3.5" />
                </div>
              )}
            </div>
          ))
        )}

        {sending && (
          <div className="flex items-center gap-2 text-xs text-slate-500 pl-9">
            Checking live VVCE SmartCampus records...
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Input form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSend();
        }}
        className="p-3.5 border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about your timetable, rooms, events, or deadlines..."
          className="flex-1 px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0F294A]/30 dark:focus:ring-amber-500/40"
        />
        <button
          type="submit"
          disabled={sending || !input.trim()}
          className="p-2.5 rounded-lg bg-[#0F294A] hover:bg-[#163A66] dark:bg-amber-600 text-white disabled:opacity-50"
          aria-label="Send message"
        >
          <Send className="w-4 h-4" />
        </button>
      </form>
    </div>
  );

  if (mode === 'drawer') {
    return (
      <div className="fixed inset-y-0 right-0 z-50 w-full max-w-md bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
        {chatBody}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400">
          Intelligent Campus Queries
        </p>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight mt-0.5">
          AI Campus Assistant
        </h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-5 h-[calc(100vh-220px)] min-h-[520px]">
        {/* Recent Sessions Sidebar */}
        <div className="hidden lg:flex flex-col bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Conversations</span>
            <button
              type="button"
              onClick={handleNewChat}
              className="text-xs font-semibold text-[#0F294A] dark:text-amber-400 hover:underline"
            >
              + New
            </button>
          </div>
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {sessions.length === 0 ? (
              <p className="p-4 text-xs text-slate-500">No recent conversations.</p>
            ) : (
              sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setActiveSessionId(s.id);
                    setMessages(s.messages || []);
                  }}
                  className={`w-full text-left px-4 py-3 text-xs transition-colors ${
                    activeSessionId === s.id
                      ? 'bg-[#0F294A]/10 dark:bg-amber-500/15 font-semibold text-[#0F294A] dark:text-amber-300'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                  }`}
                >
                  <div className="truncate">{s.title}</div>
                  <div className="text-[10px] text-slate-400 mt-0.5 font-mono">
                    {new Date(s.updatedAt).toLocaleDateString('en-IN')}
                  </div>
                </button>
              ))
            )}
          </div>
        </div>

        <div className="lg:col-span-3 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900 flex flex-col">
          {chatBody}
        </div>
      </div>
    </div>
  );
};
