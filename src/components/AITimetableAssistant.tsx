import React, { useMemo, useState } from 'react';
import { readSheet } from 'read-excel-file/browser';
import {
  AlertTriangle,
  Bot,
  Calendar,
  CheckCircle2,
  FileSpreadsheet,
  FileUp,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import type { AuthUser, ReferenceData } from '../types';
import { apiFetch } from '../lib/api';
import { AnimatedModal, PressableButton, useToast } from './MotionPrimitives';

export interface ExtractedSubjectSpec {
  code: string;
  name: string;
  facultyName: string;
  totalHours: number;
  weeklyLectureHours: number;
  weeklyLabHours: number;
  weeklyTutorialHours: number;
  labBatchSplit: boolean;
  modules: Array<{
    moduleNo: number;
    title: string;
    hours: number;
    classType: 'LECTURE' | 'LAB' | 'TUTORIAL';
  }>;
}

export interface ExtractedTimetableSpec {
  departmentCode: string;
  semester: number;
  sections: string[];
  subjects: ExtractedSubjectSpec[];
  examWindows: Array<{
    examType: 'CIE' | 'CCE' | 'SEE' | 'CLASS_TEST';
    title: string;
    startDate: string;
    endDate: string;
    session: 'MORNING' | 'AFTERNOON';
  }>;
  holidays: Array<{
    title: string;
    startDate: string;
    endDate: string;
  }>;
  constraints: Array<{
    type:
      | 'PREFER_MORNING'
      | 'PREFER_AFTERNOON'
      | 'FACULTY_FREE_DAY'
      | 'FACULTY_AVOID_SLOTS'
      | 'SUBJECT_AVOID_DAY'
      | 'MAX_DAILY_HOURS'
      | 'CUSTOM';
    targetName: string;
    detail: string;
    days: string[];
    slots: number[];
  }>;
  clarifyingQuestions: string[];
  missingItems: string[];
  summary: string;
}

interface GeneratedEntryView {
  dayOfWeek: string;
  slotIndex: number;
  startTime: string;
  endTime: string;
  durationSlots?: number;
  entryType: string;
  title: string;
  subjectCode?: string;
  facultyName?: string;
  roomNumber?: string;
  labBatch?: string | null;
  isLocked?: boolean;
}

interface GeneratedSectionView {
  sectionId: number;
  sectionName: string;
  timingGroup: string;
  entries: GeneratedEntryView[];
  periodsPlaced: number;
  periodsRequired: number;
  conflicts: Array<{ severity: string; message: string }>;
  unplaced: Array<{ subjectCode: string; subjectName: string; reason: string }>;
}

interface GeneratedExamView {
  examType: string;
  testLabel: string;
  subjectId: number | null;
  subjectCode: string;
  subjectName: string;
  examDate: string;
  session: string;
  startTime: string;
  endTime: string;
  roomNumber: string;
  invigilatorName: string;
}

interface GeneratedTimetableResult {
  departmentId: number;
  departmentCode: string;
  semester: number;
  seed: number;
  sections: GeneratedSectionView[];
  examSchedule: GeneratedExamView[];
  summary: {
    sectionsCount: number;
    periodsPlaced: number;
    periodsRequired: number;
    hardConflicts: number;
    softWarnings: number;
    examCount: number;
  };
  warnings: string[];
  globalConflicts: Array<{ severity: string; type?: string; message: string }>;
}

interface ImpactPreview {
  addedConstraints: ExtractedTimetableSpec['constraints'];
  explanation: string;
  slotsChanged: number;
  sectionsAffected: number;
  hardConflicts: number;
  periodsPlaced: number;
  periodsRequired: number;
}

interface ChatLogItem {
  id: string;
  sender: 'admin' | 'assistant' | 'system';
  text: string;
  timestamp: string;
  impact?: ImpactPreview;
}

interface AITimetableAssistantProps {
  user: AuthUser;
  reference: ReferenceData;
  onRefresh: () => void;
  onSwitchToManual: (tab: 'WIZARD' | 'EDITOR') => void;
}

const DAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

const SAMPLE_PROMPT = `Generate a timetable for CSE-AIML Semester 3, Section A.
Subjects and faculty:
- 24AIML301 Machine Learning Foundations (Dr. Asha Rao) — 3 lectures/wk, 1 tutorial/wk (48 total hrs, 5 modules)
- 24AIML302 Data Structures & Algorithms (Prof. Karthik Hegde) — 4 lectures/wk, 2 hrs lab/wk with B1/B2 batches
- 24AIML303 Discrete Mathematics & Probability (Prof. Meena Kulkarni) — 3 lectures/wk, 1 tutorial/wk
- 24AIML304 Operating Systems & Cloud Lab (Prof. Vinay Kumar) — 3 lectures/wk, 2 hrs lab/wk

Exam windows:
- CIE-1: 2026-10-12 to 2026-10-15 (Morning)
- SEE: 2026-12-07 to 2026-12-16 (Morning)

Holidays:
- Kannada Rajyotsava on 2026-11-01

Constraints:
- Prefer Machine Learning Foundations and Discrete Mathematics in morning slots.
- Avoid scheduling labs on Saturday.`;

export const AITimetableAssistant: React.FC<AITimetableAssistantProps> = ({
  user,
  reference,
  onRefresh,
  onSwitchToManual,
}) => {
  const toast = useToast();
  const isDeptScoped = user.role === 'HOD' || user.role === 'DEPT_ADMIN';
  const visibleDepts = useMemo(
    () =>
      isDeptScoped && user.departmentId
        ? reference.departments.filter((d) => d.id === user.departmentId)
        : reference.departments,
    [reference.departments, isDeptScoped, user.departmentId]
  );

  const [sessionId, setSessionId] = useState<number | null>(null);
  const [promptInput, setPromptInput] = useState('');
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [followingUp, setFollowingUp] = useState(false);
  const [committing, setCommitting] = useState(false);

  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const [spec, setSpec] = useState<ExtractedTimetableSpec | null>(null);
  const [generated, setGenerated] = useState<GeneratedTimetableResult | null>(null);
  const [activeSectionIdx, setActiveSectionIdx] = useState(0);
  const [seed, setSeed] = useState(1);

  const [followUpInput, setFollowUpInput] = useState('');
  const [showPublishConfirm, setShowPublishConfirm] = useState(false);
  const [commitBanner, setCommitBanner] = useState<string | null>(null);

  const [chatLog, setChatLog] = useState<ChatLogItem[]>([
    {
      id: 'welcome',
      sender: 'assistant',
      text: 'Paste your semester timetable requirements (subjects, faculty, module hours, labs, exam windows, holidays, and preferences) or upload a .txt / .csv / .xlsx file. I will extract a structured specification for your review, then run VVCE’s deterministic conflict-free scheduler.',
      timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
    },
  ]);

  const appendChat = (sender: ChatLogItem['sender'], text: string, impact?: ImpactPreview) => {
    setChatLog((prev) => [
      ...prev,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        sender,
        text,
        impact,
        timestamp: new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFallbackError(null);
    try {
      let textContent = '';
      if (file.name.toLowerCase().endsWith('.xlsx')) {
        const rows = await readSheet(file);
        textContent = rows
          .map((r) => r.map((cell) => String(cell ?? '').trim()).join(' | '))
          .filter((line) => line.replace(/\|/g, '').trim().length > 0)
          .slice(0, 200)
          .join('\n');
      } else {
        textContent = (await file.text()).slice(0, 18000);
      }
      if (!textContent.trim()) {
        toast.error('Empty file', 'The selected file did not contain readable text.');
        return;
      }
      setUploadedFileName(file.name);
      setPromptInput((prev) =>
        prev.trim() ? `${prev.trim()}\n\n--- Imported from ${file.name} ---\n${textContent}` : textContent
      );
      toast.success('File loaded', `Loaded ${file.name} into the prompt editor.`);
    } catch {
      toast.error('File read failed', 'Could not parse file. Upload a valid .txt, .csv, or .xlsx document.');
    } finally {
      e.target.value = '';
    }
  };

  // Step (a) & (b): Send text/file to server-side Gemini extraction
  const handleExtractSpec = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const clean = promptInput.trim();
    if (clean.length < 10) {
      toast.error('More details needed', 'Enter at least a short description of semester, subjects, and constraints.');
      return;
    }
    setExtracting(true);
    setFallbackError(null);
    setCommitBanner(null);
    appendChat(
      'admin',
      uploadedFileName ? `[File: ${uploadedFileName}]\n${clean.slice(0, 420)}${clean.length > 420 ? '…' : ''}` : clean
    );
    try {
      const res = await apiFetch<{
        sessionId: number;
        extractedSpec: ExtractedTimetableSpec;
      }>('/api/ai-timetable/extract', {
        method: 'POST',
        body: JSON.stringify({
          promptText: clean,
          fileName: uploadedFileName || undefined,
          sessionId: sessionId || undefined,
        }),
      });
      setSessionId(res.sessionId);
      setSpec(res.extractedSpec);
      setGenerated(null);
      setActiveSectionIdx(0);
      setSeed(1);
      appendChat(
        'assistant',
        `Extracted structured plan for ${res.extractedSpec.departmentCode} Semester ${res.extractedSpec.semester} (${res.extractedSpec.subjects.length} subjects, ${res.extractedSpec.examWindows.length} exam windows, ${res.extractedSpec.constraints.length} constraints). Review and edit the confirmation card below, then click "Confirm & Generate Timetable".`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI extraction service is temporarily unavailable.';
      setFallbackError(msg);
      appendChat('system', `AI extraction could not complete: ${msg}`);
    } finally {
      setExtracting(false);
    }
  };

  // Step (c) & (d): Run deterministic scheduler after admin confirms spec
  const handleGenerateTimetable = async (overrideSeed?: number) => {
    if (!spec) return;
    const nextSeed = overrideSeed ?? seed;
    setGenerating(true);
    setFallbackError(null);
    setCommitBanner(null);
    try {
      const result = await apiFetch<GeneratedTimetableResult>('/api/ai-timetable/generate', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: sessionId || undefined,
          confirmedSpec: spec,
          seed: nextSeed,
        }),
      });
      setGenerated(result);
      setSeed(nextSeed);
      setActiveSectionIdx(0);
      appendChat(
        'assistant',
        `Deterministic scheduler completed (Seed #${nextSeed}): placed ${result.summary.periodsPlaced}/${result.summary.periodsRequired} periods across ${result.summary.sectionsCount} section(s) with ${result.summary.hardConflicts} hard clashes and ${result.summary.examCount} exam slots.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Deterministic scheduler encountered an error.';
      toast.error('Generation failed', msg);
      setFallbackError(msg);
    } finally {
      setGenerating(false);
    }
  };

  // Step (e): Follow-up natural-language constraint -> deterministic re-run + Impact Preview
  const handleFollowUp = async (e: React.FormEvent) => {
    e.preventDefault();
    const cmd = followUpInput.trim();
    if (!cmd || !spec || !generated) return;
    setFollowingUp(true);
    setFallbackError(null);
    setCommitBanner(null);
    appendChat('admin', cmd);
    setFollowUpInput('');
    try {
      const res = await apiFetch<{
        updatedSpec: ExtractedTimetableSpec;
        generated: GeneratedTimetableResult;
        impactPreview: ImpactPreview;
      }>('/api/ai-timetable/followup', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: sessionId || undefined,
          command: cmd,
          currentSpec: spec,
          previousSections: generated.sections,
          seed,
        }),
      });
      setSpec(res.updatedSpec);
      setGenerated(res.generated);
      appendChat(
        'assistant',
        `Updated constraints and re-ran deterministic scheduler: ${res.impactPreview.explanation}`,
        res.impactPreview
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not apply follow-up constraint.';
      setFallbackError(msg);
      appendChat('system', `Follow-up error: ${msg}`);
    } finally {
      setFollowingUp(false);
    }
  };

  // Step (f): Save Draft or Publish (explicit confirmPublish: true required for PUBLISH)
  const handleCommit = async (mode: 'DRAFT' | 'PUBLISH') => {
    if (!generated) return;
    setCommitting(true);
    try {
      const res = await apiFetch<{
        committed: boolean;
        mode: string;
        versionId: number;
        versionNumber: number;
        publishedCount: number;
        examInserted: number;
      }>('/api/ai-timetable/commit', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: sessionId || undefined,
          mode,
          confirmPublish: mode === 'PUBLISH',
          generated,
        }),
      });
      setShowPublishConfirm(false);
      const msg =
        mode === 'PUBLISH'
          ? `Published Timetable Version v${res.versionNumber} (${res.publishedCount} live classes${res.examInserted ? ` and ${res.examInserted} exam slots` : ''}). Affected students and faculty have been notified.`
          : `Saved Timetable Version v${res.versionNumber} as Draft. You can compare or publish it anytime from Timetable Versions.`;
      setCommitBanner(msg);
      appendChat('assistant', msg);
      toast.success(mode === 'PUBLISH' ? 'Timetable Published' : 'Draft Saved', `Version v${res.versionNumber}`);
      onRefresh();
    } catch (err) {
      toast.error('Commit failed', err instanceof Error ? err.message : 'Unable to save/publish timetable.');
    } finally {
      setCommitting(false);
    }
  };

  const activeSection = generated?.sections[activeSectionIdx] || null;
  const uniqueSlots = useMemo(() => {
    if (!activeSection) return [];
    const byIdx = new Map<number, { slotIndex: number; startTime: string; endTime: string }>();
    for (const e of activeSection.entries) {
      if (!byIdx.has(e.slotIndex)) {
        byIdx.set(e.slotIndex, { slotIndex: e.slotIndex, startTime: e.startTime, endTime: e.endTime });
      }
    }
    return Array.from(byIdx.values()).sort((a, b) => a.slotIndex - b.slotIndex);
  }, [activeSection]);

  return (
    <div className="space-y-5">
      {/* Top Architecture Guarantee Banner */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-4 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              AI Timetable Assistant
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                Admin Only · Server-Side AI
              </span>
            </h2>
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              AI extracts structured subjects, module hours, exam windows &amp; constraints; VVCE&apos;s deterministic scheduler places every slot with strict clash checks. Publishing always requires your explicit confirmation.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setPromptInput(SAMPLE_PROMPT);
              setUploadedFileName(null);
            }}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            Load Sample Prompt
          </button>
          <button
            type="button"
            onClick={() => onSwitchToManual('WIZARD')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Wrench className="w-3.5 h-3.5" />
            Manual Builder
          </button>
        </div>
      </div>

      {/* Friendly Fallback Banner when Gemini fails */}
      {fallbackError && (
        <div className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-200">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <div>
              <p className="font-semibold">AI Extraction Unavailable — Manual Fallback Ready</p>
              <p className="mt-0.5">{fallbackError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onSwitchToManual('WIZARD')}
            className="px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold shrink-0 cursor-pointer"
          >
            Switch to Manual Builder Form
          </button>
        </div>
      )}

      {commitBanner && (
        <div className="rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/35 p-3.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{commitBanner}</span>
        </div>
      )}

      {/* Main Split: Chat + Input on Left, Confirmation Card & Generated Grid on Right/Below */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left: Chat History & Requirements Input */}
        <div className="xl:col-span-5 flex flex-col rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
              <Bot className="w-4 h-4 text-[#0F294A] dark:text-amber-400" />
              Assistant Conversation
            </span>
            {sessionId && (
              <span className="text-[11px] font-mono text-slate-400">Session #{sessionId}</span>
            )}
          </div>

          <div className="p-4 space-y-3 max-h-[380px] overflow-y-auto bg-slate-50/50 dark:bg-slate-950/30">
            {chatLog.map((item) => (
              <div
                key={item.id}
                className={`flex flex-col ${item.sender === 'admin' ? 'items-end' : 'items-start'}`}
              >
                <div
                  className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-wrap ${
                    item.sender === 'admin'
                      ? 'bg-[#0F294A] text-white'
                      : item.sender === 'system'
                      ? 'bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200'
                  }`}
                >
                  {item.text}
                  {item.impact && (
                    <div className="mt-2 pt-2 border-t border-slate-200 dark:border-slate-700 space-y-1 text-[11px]">
                      <div className="font-semibold text-[#0F294A] dark:text-amber-400">
                        Impact Preview: {item.impact.slotsChanged} slot(s) adjusted · {item.impact.periodsPlaced}/{item.impact.periodsRequired} placed · {item.impact.hardConflicts} hard clashes
                      </div>
                      {item.impact.addedConstraints.map((c, idx) => (
                        <div key={idx} className="text-slate-500 dark:text-slate-400">
                          + [{c.type}] {c.targetName}: {c.detail}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <span className="text-[10px] text-slate-400 mt-1 px-1">{item.timestamp}</span>
              </div>
            ))}
          </div>

          {/* Step (a): Prompt / File Input Form */}
          <form onSubmit={handleExtractSpec} className="p-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <label className="font-semibold text-slate-700 dark:text-slate-300">
                Paste Requirements or Upload File
              </label>
              <label className="inline-flex items-center gap-1.5 font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer">
                <FileUp className="w-3.5 h-3.5" />
                Upload .txt / .csv / .xlsx
                <input
                  type="file"
                  accept=".txt,.csv,.xlsx"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </label>
            </div>
            {uploadedFileName && (
              <div className="text-[11px] font-mono text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Loaded: {uploadedFileName}
              </div>
            )}
            <textarea
              rows={5}
              value={promptInput}
              onChange={(e) => setPromptInput(e.target.value)}
              placeholder="Paste department, semester, sections, faculty, subjects + module hours, labs/tutorials, CIE/SEE exam windows, holidays, and preferences..."
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 p-3 text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0F294A]/30"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-slate-500 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                Audited &amp; rate-limited
              </span>
              <PressableButton
                type="submit"
                disabled={extracting}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {extracting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                {extracting ? 'Extracting Plan...' : 'Extract & Review Plan'}
              </PressableButton>
            </div>
          </form>

          {/* Step (e): Follow-Up Refinement Bar (appears once a schedule is generated) */}
          {generated && (
            <form
              onSubmit={handleFollowUp}
              className="px-4 pb-4 pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2 bg-amber-50/40 dark:bg-amber-950/15"
            >
              <label className="block text-[11px] font-bold text-[#0F294A] dark:text-amber-400">
                Follow-Up Adjustment Command (re-runs scheduler with impact preview)
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={followUpInput}
                  onChange={(e) => setFollowUpInput(e.target.value)}
                  placeholder='e.g., "Move Maths to morning" or "Give Prof. Asha Friday free"'
                  className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white"
                />
                <button
                  type="submit"
                  disabled={followingUp || !followUpInput.trim()}
                  className="inline-flex items-center gap-1 px-3.5 py-2 rounded-lg bg-[#0F294A] dark:bg-amber-500 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {followingUp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                  Apply
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Right: Step (b) Editable Confirmation Card + Step (d) Generated Timetable & Exam Preview */}
        <div className="xl:col-span-7 space-y-5">
          {!spec && !generated && (
            <div className="rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111C2E] p-10 text-center space-y-2">
              <Sparkles className="w-8 h-8 text-amber-500 mx-auto" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Ready for Your Timetable Specification
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
                Click <strong>Load Sample Prompt</strong> or paste your department&apos;s semester allotment on the left to extract a structured, editable confirmation card.
              </p>
            </div>
          )}

          {/* STEP (b): EDITABLE "PLEASE CONFIRM" CARD */}
          {spec && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                    Step 2 · Please Confirm Extracted Specification
                  </span>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">
                    {spec.summary || `${spec.departmentCode} — Semester ${spec.semester}`}
                  </h3>
                </div>
                <PressableButton
                  type="button"
                  disabled={generating}
                  onClick={() => handleGenerateTimetable(seed)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0F294A] hover:bg-[#1A3F6E] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {generating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Layers className="w-3.5 h-3.5" />}
                  {generating ? 'Running Scheduler...' : 'Confirm & Generate Timetable'}
                </PressableButton>
              </div>

              {/* Clarifying Questions & Missing Items */}
              {(spec.clarifyingQuestions.length > 0 || spec.missingItems.length > 0) && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs space-y-1.5">
                  <div className="font-semibold text-amber-900 dark:text-amber-300 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Clarifying Questions &amp; Items to Verify Before Generating
                  </div>
                  <ul className="list-disc pl-5 space-y-0.5 text-amber-800 dark:text-amber-200">
                    {spec.clarifyingQuestions.map((q, i) => (
                      <li key={`q-${i}`}>{q}</li>
                    ))}
                    {spec.missingItems.map((m, i) => (
                      <li key={`m-${i}`}>Missing/assumed: {m}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Editable Core Scope */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-400 mb-1">Department</label>
                  <select
                    value={spec.departmentCode}
                    disabled={isDeptScoped}
                    onChange={(e) => setSpec({ ...spec, departmentCode: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white disabled:opacity-65"
                  >
                    {visibleDepts.map((d) => (
                      <option key={d.id} value={d.code}>
                        {d.code} — {d.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-400 mb-1">Semester</label>
                  <select
                    value={spec.semester}
                    onChange={(e) => setSpec({ ...spec, semester: Number(e.target.value) })}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs text-slate-900 dark:text-white"
                  >
                    {[1, 2, 3, 4, 5, 6, 7, 8].map((sem) => (
                      <option key={sem} value={sem}>Semester {sem}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 dark:text-slate-400 mb-1">
                    Sections (comma-separated)
                  </label>
                  <input
                    type="text"
                    value={spec.sections.join(', ')}
                    onChange={(e) =>
                      setSpec({
                        ...spec,
                        sections: e.target.value
                          .split(',')
                          .map((s) => s.trim().toUpperCase())
                          .filter(Boolean),
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              {/* Editable Subjects Table */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700 dark:text-slate-300">
                    Subjects &amp; Weekly Allotment ({spec.subjects.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSpec({
                        ...spec,
                        subjects: [
                          ...spec.subjects,
                          {
                            code: `SUB${spec.subjects.length + 1}`,
                            name: 'New Subject',
                            facultyName: '',
                            totalHours: 40,
                            weeklyLectureHours: 3,
                            weeklyLabHours: 0,
                            weeklyTutorialHours: 0,
                            labBatchSplit: false,
                            modules: [],
                          },
                        ],
                      })
                    }
                    className="inline-flex items-center gap-1 font-semibold text-[#0F294A] dark:text-amber-400 hover:underline cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Add Subject
                  </button>
                </div>
                <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                        <th className="py-2 px-2.5">Code</th>
                        <th className="py-2 px-2.5">Subject Name</th>
                        <th className="py-2 px-2.5">Faculty</th>
                        <th className="py-2 px-2 text-center">L</th>
                        <th className="py-2 px-2 text-center">T</th>
                        <th className="py-2 px-2 text-center">P (Lab)</th>
                        <th className="py-2 px-2 w-8"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {spec.subjects.map((subj, idx) => (
                        <tr key={idx}>
                          <td className="py-1.5 px-2">
                            <input
                              type="text"
                              value={subj.code}
                              onChange={(e) => {
                                const next = [...spec.subjects];
                                next[idx] = { ...subj, code: e.target.value };
                                setSpec({ ...spec, subjects: next });
                              }}
                              className="w-24 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 font-mono text-[11px]"
                            />
                          </td>
                          <td className="py-1.5 px-2">
                            <input
                              type="text"
                              value={subj.name}
                              onChange={(e) => {
                                const next = [...spec.subjects];
                                next[idx] = { ...subj, name: e.target.value };
                                setSpec({ ...spec, subjects: next });
                              }}
                              className="w-full min-w-[140px] rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 text-[11px]"
                            />
                          </td>
                          <td className="py-1.5 px-2">
                            <input
                              type="text"
                              value={subj.facultyName}
                              onChange={(e) => {
                                const next = [...spec.subjects];
                                next[idx] = { ...subj, facultyName: e.target.value };
                                setSpec({ ...spec, subjects: next });
                              }}
                              placeholder="Auto-match"
                              className="w-32 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-1 text-[11px]"
                            />
                          </td>
                          <td className="py-1.5 px-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={8}
                              value={subj.weeklyLectureHours}
                              onChange={(e) => {
                                const next = [...spec.subjects];
                                next[idx] = { ...subj, weeklyLectureHours: Number(e.target.value) || 0 };
                                setSpec({ ...spec, subjects: next });
                              }}
                              className="w-12 text-center rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-1 font-mono text-[11px]"
                            />
                          </td>
                          <td className="py-1.5 px-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={4}
                              value={subj.weeklyTutorialHours}
                              onChange={(e) => {
                                const next = [...spec.subjects];
                                next[idx] = { ...subj, weeklyTutorialHours: Number(e.target.value) || 0 };
                                setSpec({ ...spec, subjects: next });
                              }}
                              className="w-12 text-center rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-1 font-mono text-[11px]"
                            />
                          </td>
                          <td className="py-1.5 px-1.5 text-center">
                            <input
                              type="number"
                              min={0}
                              max={6}
                              value={subj.weeklyLabHours}
                              onChange={(e) => {
                                const next = [...spec.subjects];
                                next[idx] = { ...subj, weeklyLabHours: Number(e.target.value) || 0 };
                                setSpec({ ...spec, subjects: next });
                              }}
                              className="w-12 text-center rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 py-1 font-mono text-[11px]"
                            />
                          </td>
                          <td className="py-1.5 px-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setSpec({ ...spec, subjects: spec.subjects.filter((_, i) => i !== idx) })
                              }
                              className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Exam Windows & Active Constraints Chips */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                  <div className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
                    Exam Windows &amp; Holidays ({spec.examWindows.length + spec.holidays.length})
                  </div>
                  {spec.examWindows.length === 0 && spec.holidays.length === 0 ? (
                    <p className="text-[11px] text-slate-400">No exam windows or holidays extracted.</p>
                  ) : (
                    <div className="space-y-1 text-[11px]">
                      {spec.examWindows.map((w, i) => (
                        <div key={`ew-${i}`} className="flex justify-between gap-2 text-slate-600 dark:text-slate-300">
                          <span className="font-semibold">{w.examType}: {w.title}</span>
                          <span className="font-mono text-slate-500">{w.startDate} ({w.session})</span>
                        </div>
                      ))}
                      {spec.holidays.map((h, i) => (
                        <div key={`hol-${i}`} className="flex justify-between gap-2 text-amber-700 dark:text-amber-400">
                          <span>Holiday: {h.title}</span>
                          <span className="font-mono">{h.startDate}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3 space-y-1.5">
                  <div className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Sliders className="w-3.5 h-3.5 text-[#0F294A] dark:text-amber-400" />
                    Active Constraints ({spec.constraints.length})
                  </div>
                  {spec.constraints.length === 0 ? (
                    <p className="text-[11px] text-slate-400">Standard clash-free rules active.</p>
                  ) : (
                    <div className="space-y-1 text-[11px]">
                      {spec.constraints.map((c, i) => (
                        <div key={i} className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300">
                          <span className="truncate">
                            <strong>{c.targetName || c.type}:</strong> {c.detail}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSpec({ ...spec, constraints: spec.constraints.filter((_, j) => j !== i) })
                            }
                            className="text-slate-400 hover:text-rose-500 cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* STEP (d) & (f): GENERATED TIMETABLE GRID, EXAM SCHEDULE & COMMIT ACTIONS */}
          {generated && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111C2E] p-5 space-y-4">
              {/* Summary Metrics */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">Periods Placed</div>
                  <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                    {generated.summary.periodsPlaced} / {generated.summary.periodsRequired}
                  </div>
                </div>
                <div
                  className={`rounded-lg border p-3 ${
                    generated.summary.hardConflicts === 0
                      ? 'border-emerald-200 dark:border-emerald-900/50 bg-emerald-50/50 dark:bg-emerald-950/25'
                      : 'border-rose-200 dark:border-rose-900/50 bg-rose-50/50 dark:bg-rose-950/25'
                  }`}
                >
                  <div className="text-slate-500">Hard Clashes</div>
                  <div
                    className={`text-lg font-bold font-mono ${
                      generated.summary.hardConflicts === 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-700 dark:text-rose-400'
                    }`}
                  >
                    {generated.summary.hardConflicts}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">Sections Built</div>
                  <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                    {generated.summary.sectionsCount}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 dark:border-slate-800 p-3">
                  <div className="text-slate-500">Exam Dates</div>
                  <div className="text-lg font-bold font-mono text-slate-900 dark:text-white">
                    {generated.summary.examCount}
                  </div>
                </div>
              </div>

              {generated.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                  <div className="font-semibold">Scheduler Warnings ({generated.warnings.length})</div>
                  {generated.warnings.slice(0, 6).map((w, i) => (
                    <div key={i}>• {w}</div>
                  ))}
                </div>
              )}

              {/* Section Selector */}
              {generated.sections.length > 1 && (
                <div className="flex flex-wrap gap-2">
                  {generated.sections.map((s, idx) => (
                    <button
                      key={s.sectionId}
                      type="button"
                      onClick={() => setActiveSectionIdx(idx)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        activeSectionIdx === idx
                          ? 'bg-[#0F294A] text-white dark:bg-amber-500 dark:text-slate-950'
                          : 'border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {s.sectionName} ({s.periodsPlaced}/{s.periodsRequired})
                    </button>
                  ))}
                </div>
              )}

              {/* Timetable Grid */}
              {activeSection && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-slate-900 dark:text-white">
                      {activeSection.sectionName} · {activeSection.timingGroup}
                    </span>
                    <span className="font-mono text-slate-500">
                      {activeSection.entries.length} scheduled sessions
                    </span>
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left border-collapse text-[11px]">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                          <th className="py-2 px-2.5 w-24">Time Slot</th>
                          {DAYS.map((d) => (
                            <th key={d} className="py-2 px-2 text-center font-semibold">
                              {d}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {uniqueSlots.map((sl) => (
                          <tr key={sl.slotIndex}>
                            <td className="py-2 px-2.5 font-mono text-[10px] text-slate-500 whitespace-nowrap bg-slate-50/50 dark:bg-slate-950/30">
                              {sl.startTime}–{sl.endTime}
                            </td>
                            {DAYS.map((day) => {
                              const cellItems = activeSection.entries.filter(
                                (e) => e.dayOfWeek === day && e.slotIndex === sl.slotIndex
                              );
                              return (
                                <td key={day} className="p-1.5 align-top min-w-[110px]">
                                  {cellItems.length === 0 ? (
                                    <div className="text-center text-slate-300 dark:text-slate-700 py-2">—</div>
                                  ) : (
                                    <div className="space-y-1">
                                      {cellItems.map((item, idx) => (
                                        <div
                                          key={idx}
                                          className={`rounded-md p-1.5 border ${
                                            item.entryType === 'LAB'
                                              ? 'bg-sky-50/90 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800 border-l-2 border-l-sky-600'
                                              : item.entryType === 'TUTORIAL'
                                              ? 'bg-indigo-50/80 dark:bg-indigo-950/40 border-indigo-200 dark:border-indigo-800 border-l-2 border-l-indigo-600'
                                              : 'bg-slate-50 dark:bg-slate-800/80 border-slate-200 dark:border-slate-700 border-l-2 border-l-[#0F294A] dark:border-l-amber-500'
                                          }`}
                                        >
                                          <div className="font-semibold text-slate-900 dark:text-white leading-tight truncate" title={item.title}>
                                            {item.subjectCode || item.title}
                                            {item.labBatch ? ` (${item.labBatch})` : ''}
                                          </div>
                                          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                            {item.facultyName} · {item.roomNumber}
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Generated Exam Schedule Table */}
              {generated.examSchedule.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-bold text-slate-900 dark:text-white">
                    Generated Exam Schedule ({generated.examSchedule.length} Dates · Holidays Excluded)
                  </div>
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-800">
                    <table className="w-full text-left text-xs">
                      <thead>
                        <tr className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-[11px] text-slate-500">
                          <th className="py-2 px-3">Date</th>
                          <th className="py-2 px-3">Exam</th>
                          <th className="py-2 px-3">Subject</th>
                          <th className="py-2 px-3">Time</th>
                          <th className="py-2 px-3">Room &amp; Invigilator</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {generated.examSchedule.map((ex, i) => (
                          <tr key={i}>
                            <td className="py-2 px-3 font-mono font-semibold text-slate-900 dark:text-white">{ex.examDate}</td>
                            <td className="py-2 px-3 font-semibold text-rose-700 dark:text-rose-400">{ex.testLabel}</td>
                            <td className="py-2 px-3">
                              <span className="font-mono text-slate-500 mr-1">{ex.subjectCode}</span>
                              {ex.subjectName}
                            </td>
                            <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300">
                              {ex.startTime}–{ex.endTime}
                            </td>
                            <td className="py-2 px-3 text-slate-600 dark:text-slate-300">
                              {ex.roomNumber} · {ex.invigilatorName}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* STEP (f): Action Bar — Publish / Save Draft / Regenerate / Edit Manually */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={generating}
                    onClick={() => handleGenerateTimetable(seed + 1)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
                    Regenerate Variant
                  </button>
                  <button
                    type="button"
                    onClick={() => onSwitchToManual('EDITOR')}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                  >
                    <Wrench className="w-3.5 h-3.5" />
                    Edit Manually
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={committing}
                    onClick={() => handleCommit('DRAFT')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-[#0F294A] dark:border-amber-500 text-[#0F294A] dark:text-amber-400 text-xs font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5" />
                    Save Draft
                  </button>
                  <PressableButton
                    type="button"
                    disabled={committing}
                    onClick={() => setShowPublishConfirm(true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    Publish Live Timetable
                  </PressableButton>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* EXPLICIT PUBLISH CONFIRMATION MODAL */}
      <AnimatedModal
        open={showPublishConfirm}
        onClose={() => setShowPublishConfirm(false)}
        title="Confirm Live Timetable Publication"
        maxWidthClass="max-w-md"
      >
        {generated && (
          <div className="space-y-4 text-xs">
            <div className="rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 p-3 text-amber-900 dark:text-amber-200">
              You are about to publish a new live timetable for{' '}
              <strong>
                {generated.departmentCode} Semester {generated.semester}
              </strong>{' '}
              ({generated.summary.sectionsCount} section(s), {generated.summary.periodsPlaced} classes
              {generated.summary.examCount > 0 ? `, ${generated.summary.examCount} exam dates` : ''}).
            </div>
            <p className="text-slate-600 dark:text-slate-300">
              Existing unlocked slots for these sections will be updated, a rollback snapshot version will be archived, an audit entry will be recorded, and active students and faculty will be notified.
            </p>
            {generated.summary.hardConflicts > 0 && (
              <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 p-2.5 text-rose-700 dark:text-rose-300 font-semibold">
                Warning: {generated.summary.hardConflicts} hard conflict(s) remain. Consider saving as Draft or resolving clashes first.
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowPublishConfirm(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={committing}
                onClick={() => handleCommit('PUBLISH')}
                className="px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-semibold cursor-pointer disabled:opacity-50"
              >
                {committing ? 'Publishing...' : 'Confirm & Publish Now'}
              </button>
            </div>
          </div>
        )}
      </AnimatedModal>
    </div>
  );
};
