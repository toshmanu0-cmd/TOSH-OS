import { useState } from 'react';
import {
  CheckCircle2,
  CheckSquare,
  Lock,
  Pause,
  Play,
  Reply,
  ShieldCheck,
  SkipForward,
  Sparkles,
  Terminal as TerminalIcon,
} from 'lucide-react';
import {
  AppId,
  AppModule,
  CalendarEvent,
  EmailMessage,
  MediaTrack,
  NoteItem,
  TaskItem,
} from '../types/tosh';

interface AppVaultProps {
  apps: AppModule[];
  onToggleAppAuth: (appId: AppId) => void;
  emails: EmailMessage[];
  onMarkAllEmailsRead: () => void;
  events: CalendarEvent[];
  tasks: TaskItem[];
  onToggleTask: (taskId: string) => void;
  notes: NoteItem[];
  mediaTracks: MediaTrack[];
  activeTrackIndex: number;
  isMediaPlaying: boolean;
  onToggleMediaPlay: () => void;
  onNextTrack: () => void;
  terminalLines: string[];
  onRunTerminalCmd: (cmd: string) => void;
  onAiAssistEmail?: (email: EmailMessage, mode: 'draft_reply' | 'extract_tasks') => Promise<void>;
  onAiSummarizeInbox?: () => Promise<string | null>;
  onAiAssistNotes?: (mode: 'summarize' | 'extract_tasks') => Promise<string | null>;
}

export function AppVault({
  apps,
  onToggleAppAuth,
  emails,
  onMarkAllEmailsRead,
  events,
  tasks,
  onToggleTask,
  notes,
  mediaTracks,
  activeTrackIndex,
  isMediaPlaying,
  onToggleMediaPlay,
  onNextTrack,
  terminalLines,
  onRunTerminalCmd,
  onAiAssistEmail,
  onAiSummarizeInbox,
  onAiAssistNotes,
}: AppVaultProps) {
  const [filter, setFilter] = useState<'all' | 'authorized' | 'restricted'>('all');
  const [inspectorTab, setInspectorTab] = useState<'mail' | 'calendar' | 'notes' | 'media' | 'terminal'>('mail');
  const [shellInput, setShellInput] = useState('');
  const [aiBusyKey, setAiBusyKey] = useState<string | null>(null);
  const [aiSummaryBox, setAiSummaryBox] = useState<string | null>(null);

  const filteredApps = apps.filter((a) => {
    if (filter === 'authorized') return a.authorized;
    if (filter === 'restricted') return !a.authorized;
    return true;
  });

  const authorizedCount = apps.filter((a) => a.authorized).length;
  const activeTrack = mediaTracks[activeTrackIndex] || mediaTracks[0];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-slate-900 dark:text-[#F3F5F8]">
            App Authorization Vault
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Grant or revoke TOSH&apos;s real-time access per application ({authorizedCount}/{apps.length} authorized).
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg bg-slate-200/70 p-1 dark:bg-white/[0.06]">
          {(['all', 'authorized', 'restricted'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize cursor-pointer whitespace-nowrap ${
                filter === tab
                  ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* App Authorization Matrix */}
      <div className="rounded-xl border border-slate-200 bg-white divide-y divide-slate-200 dark:border-white/10 dark:bg-[#12151C] dark:divide-white/10">
        {filteredApps.map((app) => (
          <div
            key={app.id}
            className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  {app.name}
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  {app.category} · {app.platforms.join(' / ')}
                </span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">{app.description}</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-500">
                Scopes: {app.scopes.join(' · ')}
                {app.lastAccessed ? ` · Last accessed ${app.lastAccessed}` : ''}
              </p>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <span
                className={`inline-flex items-center gap-1 text-xs font-medium ${
                  app.authorized
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-amber-700 dark:text-amber-400'
                }`}
              >
                {app.authorized ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" />
                    <span>Authorized</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-3.5 w-3.5" />
                    <span>Restricted</span>
                  </>
                )}
              </span>

              <button
                type="button"
                onClick={() => onToggleAppAuth(app.id)}
                className={`min-h-[38px] rounded-lg px-3.5 py-1.5 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  app.authorized
                    ? 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-200 dark:hover:bg-white/10'
                    : 'bg-amber-600 text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400'
                }`}
              >
                {app.authorized ? 'Revoke' : 'Authorize'}
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Live App State Inspector */}
      <div className="rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-[#12151C]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3 dark:border-white/10">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Connected App State
          </h2>
          <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-white/[0.06]">
            {(
              [
                { id: 'mail', label: 'Mail' },
                { id: 'calendar', label: 'Calendar & Tasks' },
                { id: 'notes', label: 'Notes' },
                { id: 'media', label: 'Media' },
                { id: 'terminal', label: 'Terminal' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setInspectorTab(t.id);
                  setAiSummaryBox(null);
                }}
                className={`rounded-md px-2.5 py-1 text-xs font-medium cursor-pointer whitespace-nowrap ${
                  inspectorTab === t.id
                    ? 'bg-white text-slate-900 shadow-sm dark:bg-[#1E232E] dark:text-white'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-4">
          {aiSummaryBox && (
            <div className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/[0.08] p-3 text-xs leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
              {aiSummaryBox}
            </div>
          )}

          {inspectorTab === 'mail' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {emails.filter((m) => m.unread).length} unread · {emails.filter((m) => m.status === 'draft').length} drafts
                </p>
                <div className="flex items-center gap-3">
                  {onAiSummarizeInbox && (
                    <button
                      type="button"
                      disabled={aiBusyKey === 'inbox-sum'}
                      onClick={async () => {
                        setAiBusyKey('inbox-sum');
                        try {
                          const res = await onAiSummarizeInbox();
                          if (res) setAiSummaryBox(res);
                        } finally {
                          setAiBusyKey(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline disabled:opacity-50 dark:text-amber-400 cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>{aiBusyKey === 'inbox-sum' ? 'Summarizing...' : 'AI Summarize Inbox'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onMarkAllEmailsRead}
                    className="text-xs font-medium text-slate-600 hover:underline dark:text-slate-300 cursor-pointer"
                  >
                    Mark all read
                  </button>
                </div>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-white/10">
                {emails.map((m) => (
                  <div key={m.id} className="py-2.5 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-900 dark:text-white truncate">
                        {m.subject}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 shrink-0">
                        {m.status === 'draft' ? 'Draft' : m.status === 'sent' ? 'Sent' : m.timestamp}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      {m.status === 'inbox' ? `From ${m.from}` : `To ${m.to}`}
                    </p>
                    <p className="text-xs text-slate-700 dark:text-slate-300">{m.preview}</p>
                    {m.status === 'inbox' && onAiAssistEmail && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          disabled={aiBusyKey !== null}
                          onClick={async () => {
                            setAiBusyKey(`reply-${m.id}`);
                            try {
                              await onAiAssistEmail(m, 'draft_reply');
                            } finally {
                              setAiBusyKey(null);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.05] cursor-pointer"
                        >
                          <Reply className="h-3 w-3" />
                          <span>{aiBusyKey === `reply-${m.id}` ? 'Drafting...' : 'AI Draft Reply'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={aiBusyKey !== null}
                          onClick={async () => {
                            setAiBusyKey(`tasks-${m.id}`);
                            try {
                              await onAiAssistEmail(m, 'extract_tasks');
                            } finally {
                              setAiBusyKey(null);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.05] cursor-pointer"
                        >
                          <CheckSquare className="h-3 w-3" />
                          <span>{aiBusyKey === `tasks-${m.id}` ? 'Extracting...' : 'AI Extract Tasks'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {inspectorTab === 'calendar' && (
            <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white">Upcoming Events</h3>
                <div className="divide-y divide-slate-200 dark:divide-white/10">
                  {events.map((ev) => (
                    <div key={ev.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 dark:text-white truncate">{ev.title}</p>
                        <p className="text-slate-500 dark:text-slate-400 truncate">{ev.location}</p>
                      </div>
                      <span className="font-mono text-[11px] text-amber-600 dark:text-amber-400 shrink-0 tabular-nums">
                        {ev.time}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-xs font-semibold text-slate-900 dark:text-white">Action Items</h3>
                <div className="space-y-2">
                  {tasks.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => onToggleTask(task.id)}
                      className="flex w-full items-center gap-2.5 rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:bg-slate-50 dark:border-white/10 dark:hover:bg-white/[0.03] cursor-pointer"
                    >
                      <CheckCircle2
                        className={`h-4 w-4 shrink-0 ${
                          task.done ? 'text-emerald-500' : 'text-slate-400'
                        }`}
                      />
                      <span
                        className={
                          task.done
                            ? 'line-through text-slate-400'
                            : 'text-slate-800 dark:text-slate-200'
                        }
                      >
                        {task.title}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {inspectorTab === 'notes' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {notes.length} saved notes & lists
                </p>
                {onAiAssistNotes && notes.length > 0 && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={aiBusyKey !== null}
                      onClick={async () => {
                        setAiBusyKey('notes-sum');
                        try {
                          const res = await onAiAssistNotes('summarize');
                          if (res) setAiSummaryBox(res);
                        } finally {
                          setAiBusyKey(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 cursor-pointer"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                      <span>{aiBusyKey === 'notes-sum' ? 'Summarizing...' : 'AI Summarize'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={aiBusyKey !== null}
                      onClick={async () => {
                        setAiBusyKey('notes-tasks');
                        try {
                          const res = await onAiAssistNotes('extract_tasks');
                          if (res) setAiSummaryBox(res);
                        } finally {
                          setAiBusyKey(null);
                        }
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 cursor-pointer"
                    >
                      <CheckSquare className="h-3.5 w-3.5" />
                      <span>{aiBusyKey === 'notes-tasks' ? 'Extracting...' : 'Extract to Tasks'}</span>
                    </button>
                  </div>
                )}
              </div>

              {notes.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  No notes yet. Ask TOSH to create a note or shopping list.
                </p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-white/10">
                  {notes.map((n) => (
                    <div key={n.id} className="py-2.5 space-y-1 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900 dark:text-white">{n.title}</span>
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {n.updatedAt}
                        </span>
                      </div>
                      <p className="whitespace-pre-wrap text-slate-700 dark:text-slate-300">{n.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {inspectorTab === 'media' && activeTrack && (
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {activeTrack.title}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {activeTrack.artist} · <span className="font-mono tabular-nums">{activeTrack.duration}</span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onToggleMediaPlay}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-amber-600 px-4 py-2 text-xs font-medium text-white hover:bg-amber-700 dark:bg-amber-500 dark:text-slate-950 cursor-pointer"
                >
                  {isMediaPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  <span>{isMediaPlaying ? 'Pause' : 'Play'}</span>
                </button>
                <button
                  type="button"
                  onClick={onNextTrack}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.05] cursor-pointer"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                  <span>Next</span>
                </button>
              </div>
            </div>
          )}

          {inspectorTab === 'terminal' && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-slate-950 p-3 font-mono text-xs text-slate-200 space-y-1 max-h-48 overflow-y-auto dark:border-white/10">
                {terminalLines.map((line, i) => (
                  <div key={i} className="whitespace-pre-wrap break-words">{line}</div>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!shellInput.trim()) return;
                  onRunTerminalCmd(shellInput.trim());
                  setShellInput('');
                }}
                className="flex items-center gap-2"
              >
                <div className="relative flex-1">
                  <TerminalIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={shellInput}
                    onChange={(e) => setShellInput(e.target.value)}
                    placeholder="Run shell command (e.g., ls, status, sysinfo, weather Tokyo)..."
                    className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 font-mono text-xs text-slate-900 focus:border-amber-500 focus:outline-none dark:border-white/10 dark:bg-[#0B0D11] dark:text-white"
                  />
                </div>
                <button
                  type="submit"
                  className="h-9 rounded-lg bg-slate-900 px-3.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 cursor-pointer"
                >
                  Run
                </button>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
