import { GoogleGenAI, ThinkingLevel, Type, type GenerateContentConfig, type GenerateContentResponse } from '@google/genai';

export const PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
// Verified against official Gemini docs & @google/genai model reference:
// - gemini-4-hydrogen: supports thinkingLevel LOW | MEDIUM | HIGH (default) | XHIGH (no MINIMAL, no thinkingBudget)
// - gemini-3.8-flash:  supports thinkingLevel LOW | MEDIUM (default) | HIGH (no XHIGH, no thinkingBudget)
// - gemini-3.5-flash-lite: supports thinkingLevel MINIMAL (default) | LOW | MEDIUM | HIGH
export const FALLBACK_GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite'] as const;
export const PRIMARY_RETRY_DELAYS_MS = [1000, 3000] as const;

const NON_RETRYABLE_STATUS_CODES = new Set([400, 401, 403]);
const TRANSIENT_STATUS_CODES = new Set([429, 503]);

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  return raw
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
}

export function extractGeminiStatusCode(err: unknown): number | null {
  if (!err || typeof err !== 'object') {
    if (typeof err === 'string') {
      const m = err.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
      return m ? Number(m[1]) : null;
    }
    return null;
  }

  const obj = err as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
    error?: { code?: unknown; status?: unknown; message?: unknown };
    response?: { status?: unknown };
  };

  for (const candidate of [obj.status, obj.statusCode, obj.code, obj.error?.code, obj.response?.status]) {
    if (typeof candidate === 'number' && Number.isInteger(candidate) && candidate >= 100 && candidate <= 599) {
      return candidate;
    }
    if (typeof candidate === 'string' && /^\d{3}$/.test(candidate)) {
      return Number(candidate);
    }
  }

  const message = typeof obj.message === 'string' ? obj.message : '';
  const statusText = `${typeof obj.error?.status === 'string' ? obj.error.status : ''} ${typeof obj.status === 'string' ? obj.status : ''} ${message}`;

  // Check JSON error payload embedded inside error.message (common in @google/genai ApiError)
  if (message.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(message) as { error?: { code?: unknown } };
      if (typeof parsed?.error?.code === 'number') {
        return parsed.error.code;
      }
    } catch {
      // fall through to regex inspection
    }
  }

  const codeMatch = statusText.match(/\b(400|401|403|404|429|500|502|503|504)\b/);
  if (codeMatch) {
    return Number(codeMatch[1]);
  }

  if (/\b(INVALID_ARGUMENT|API_KEY_INVALID)\b/i.test(statusText)) return 400;
  if (/\bUNAUTHENTICATED\b/i.test(statusText)) return 401;
  if (/\bPERMISSION_DENIED\b/i.test(statusText)) return 403;
  if (/\bRESOURCE_EXHAUSTED\b/i.test(statusText)) return 429;
  if (/\bUNAVAILABLE\b|high demand|overloaded/i.test(statusText)) return 503;

  return null;
}

export function isNonRetryableGeminiError(err: unknown): boolean {
  const status = extractGeminiStatusCode(err);
  return status !== null && NON_RETRYABLE_STATUS_CODES.has(status);
}

export function isTransientGeminiError(err: unknown): boolean {
  if (isNonRetryableGeminiError(err)) return false;
  const status = extractGeminiStatusCode(err);
  return status !== null && TRANSIENT_STATUS_CODES.has(status);
}

export function buildConfigForModel(model: string, baseConfig: GenerateContentConfig): GenerateContentConfig {
  const config: GenerateContentConfig = { ...baseConfig };

  if (baseConfig.thinkingConfig) {
    const thinkingConfig = { ...baseConfig.thinkingConfig };
    // Guard against unsupported thinkingLevel values per model family (all 3 target models support LOW/MEDIUM/HIGH).
    if (model === 'gemini-4-hydrogen' && thinkingConfig.thinkingLevel === ThinkingLevel.MINIMAL) {
      thinkingConfig.thinkingLevel = ThinkingLevel.LOW;
    } else if (
      (model === 'gemini-3.8-flash' || model === 'gemini-3.5-flash-lite') &&
      thinkingConfig.thinkingLevel === ('XHIGH' as ThinkingLevel)
    ) {
      thinkingConfig.thinkingLevel = ThinkingLevel.HIGH;
    } else if (model === 'gemini-3.8-flash' && thinkingConfig.thinkingLevel === ThinkingLevel.MINIMAL) {
      thinkingConfig.thinkingLevel = ThinkingLevel.LOW;
    }
    config.thinkingConfig = thinkingConfig;
  }

  return config;
}

export interface GeminiClientLike {
  models: {
    generateContent(params: {
      model: string;
      contents: string;
      config?: GenerateContentConfig;
    }): Promise<GenerateContentResponse>;
  };
}

export interface GenerateWithRetryOptions {
  primaryModel?: string;
  fallbackModels?: readonly string[];
  retryDelaysMs?: readonly number[];
  sleepFn?: (ms: number) => Promise<void>;
  logFn?: (message: string) => void;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function generateContentWithRetry(
  ai: GeminiClientLike,
  params: {
    contents: string;
    config: GenerateContentConfig;
  },
  options: GenerateWithRetryOptions = {}
): Promise<GenerateContentResponse> {
  const primaryModel = options.primaryModel ?? PRIMARY_GEMINI_MODEL;
  const fallbackModels = options.fallbackModels ?? FALLBACK_GEMINI_MODELS;
  const retryDelaysMs = options.retryDelaysMs ?? PRIMARY_RETRY_DELAYS_MS;
  const sleepFn = options.sleepFn ?? defaultSleep;
  const logFn = options.logFn ?? ((msg: string) => console.warn(msg));

  let lastError: unknown;

  // Attempt primary model, retrying up to retryDelaysMs.length times on 503/429 only.
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    try {
      return await ai.models.generateContent({
        model: primaryModel,
        contents: params.contents,
        config: buildConfigForModel(primaryModel, params.config),
      });
    } catch (err: unknown) {
      lastError = err;
      if (isNonRetryableGeminiError(err)) {
        throw err;
      }

      const status = extractGeminiStatusCode(err);
      const transient = isTransientGeminiError(err);
      const hasRetryLeft = attempt < retryDelaysMs.length;

      if (transient && hasRetryLeft) {
        const delayMs = retryDelaysMs[attempt];
        logFn(
          `[Gemini] ${primaryModel} returned ${status ?? 'transient error'} on attempt ${attempt + 1}; retrying in ${delayMs}ms.`
        );
        await sleepFn(delayMs);
        continue;
      }

      logFn(
        `[Gemini] ${primaryModel} failed (${status ?? 'unknown'}): ${sanitizeErrorMessage(err)}`
      );
      break;
    }
  }

  // Fallback models: try each once in order (never retry 400/401/403).
  for (const fallbackModel of fallbackModels) {
    try {
      logFn(`[Gemini] Falling back to ${fallbackModel}.`);
      return await ai.models.generateContent({
        model: fallbackModel,
        contents: params.contents,
        config: buildConfigForModel(fallbackModel, params.config),
      });
    } catch (err: unknown) {
      lastError = err;
      if (isNonRetryableGeminiError(err)) {
        throw err;
      }
      const status = extractGeminiStatusCode(err);
      logFn(
        `[Gemini] Fallback model ${fallbackModel} failed (${status ?? 'unknown'}): ${sanitizeErrorMessage(err)}`
      );
    }
  }

  throw lastError;
}

export interface AssistantContext {
  userName: string;
  role: string;
  prn: string | null;
  departmentName: string | null;
  semester: number | null;
  sectionName: string | null;
  labBatch: string | null;
  todayDayOfWeek: string;
  currentTime: string;
  timetable: Array<{
    dayOfWeek: string;
    startTime: string;
    endTime: string;
    title: string;
    entryType: string;
    room: string;
    faculty: string;
    labBatch: string | null;
    isCancelled: boolean;
    substitutionReason: string | null;
  }>;
  freeSlotsByDay: Record<string, string[]>;
  upcomingEvents: Array<{
    title: string;
    category: string;
    eventDate: string;
    startTime: string;
    venue: string;
    organizer: string;
  }>;
  recentNotifications: Array<{
    category: string;
    title: string;
    message: string;
  }>;
  adminDiagnostics?: {
    totalConflicts: number;
    unassignedCount: number;
    overloadedFaculty: string[];
    freeRoomsRightNow: string[];
    pendingChangeRequests: number;
  };
}

export function runDeterministicFallback(question: string, ctx: AssistantContext): {
  reply: string;
  sources: string[];
} {
  const q = question.toLowerCase();
  const sources: string[] = [];

  if (q.includes('hackathon') || q.includes('workshop') || q.includes('sport') || q.includes('event')) {
    sources.push('VVCE Campus Events Database');
    let filtered = ctx.upcomingEvents;
    if (q.includes('hackathon')) filtered = filtered.filter((e) => e.category === 'HACKATHON');
    else if (q.includes('workshop')) filtered = filtered.filter((e) => e.category === 'WORKSHOP');
    else if (q.includes('sport')) filtered = filtered.filter((e) => e.category === 'SPORTS');

    if (filtered.length === 0) {
      return {
        reply: 'I could not find any matching upcoming campus events right now in the VVCE events calendar.',
        sources,
      };
    }
    const lines = filtered.slice(0, 5).map(
      (e) => `- **${e.title}** (${e.category}) on ${e.eventDate} at ${e.startTime}, Venue: ${e.venue}`
    );
    return {
      reply: `Here are the upcoming VVCE events matching your request:\n${lines.join('\n')}`,
      sources,
    };
  }

  if (q.includes('free') || q.includes('gap') || q.includes('available')) {
    sources.push('VVCE Personal Timetable');
    const days = Object.entries(ctx.freeSlotsByDay)
      .map(([day, slots]) => `- **${day}**: ${slots.length > 0 ? slots.join(', ') : 'Fully booked'}`)
      .join('\n');
    return {
      reply: `Here are your available free periods this week:\n${days}`,
      sources,
    };
  }

  if (q.includes('conflict') || q.includes('overload') || q.includes('unassigned') || q.includes('free room')) {
    sources.push('VVCE Scheduling Control Center');
    if (!ctx.adminDiagnostics) {
      return {
        reply: 'Administrative scheduling diagnostics are restricted to authorized department and college administrators.',
        sources,
      };
    }
    return {
      reply: `Scheduling diagnostics summary:\n- Active timetable conflicts: **${ctx.adminDiagnostics.totalConflicts}**\n- Pending change requests: **${ctx.adminDiagnostics.pendingChangeRequests}**\n- Overloaded faculty: ${ctx.adminDiagnostics.overloadedFaculty.length > 0 ? ctx.adminDiagnostics.overloadedFaculty.join(', ') : 'None'}\n- Currently free classrooms/labs: ${ctx.adminDiagnostics.freeRoomsRightNow.slice(0, 6).join(', ') || 'None detected'}`,
      sources,
    };
  }

  if (q.includes('cancel') || q.includes('change') || q.includes('shift') || q.includes('substit')) {
    sources.push('Timetable Updates & Notifications');
    const changed = ctx.timetable.filter((t) => t.isCancelled || t.substitutionReason);
    const items = [
      ...changed.map((c) => `- ${c.dayOfWeek} ${c.startTime}: **${c.title}** — ${c.substitutionReason || 'Cancelled'}`),
      ...ctx.recentNotifications
        .filter((n) => ['TIMETABLE_CHANGE', 'ROOM_CHANGE', 'SUBSTITUTION', 'CANCELLATION'].includes(n.category))
        .map((n) => `- ${n.title}: ${n.message}`),
    ];
    return {
      reply: items.length > 0 ? `Recent timetable updates & substitutions:\n${items.join('\n')}` : 'No class cancellations or substitutions are currently recorded for your schedule.',
      sources,
    };
  }

  // Default: Today's or Tomorrow's timetable
  sources.push('VVCE Official Timetable');
  const dayOrder = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const targetDay = q.includes('tomorrow')
    ? dayOrder[(Math.max(0, dayOrder.indexOf(ctx.todayDayOfWeek)) + 1) % dayOrder.length]
    : ctx.todayDayOfWeek;
  const dayClasses = ctx.timetable.filter((t) => t.dayOfWeek === targetDay);
  if (dayClasses.length === 0) {
    return {
      reply: `You have no scheduled classes on **${targetDay}** in the current timetable.`,
      sources,
    };
  }
  const rows = dayClasses.map(
    (c) => `- **${c.startTime}–${c.endTime}**: ${c.title} (${c.entryType}) · Room ${c.room} · ${c.faculty}${c.isCancelled ? ' [CANCELLED]' : ''}`
  );
  return {
    reply: `Schedule for **${targetDay}**:\n${rows.join('\n')}`,
    sources,
  };
}

export async function askCampusAssistant(
  question: string,
  ctx: AssistantContext,
  history: Array<{ role: 'user' | 'assistant'; content: string }>
): Promise<{
  reply: string;
  sources: string[];
  usedFallback: boolean;
  warning?: string;
}> {
  const ai = createGeminiClient();
  if (!ai) {
    const fb = runDeterministicFallback(question, ctx);
    return {
      ...fb,
      usedFallback: true,
      warning: 'AI model key unavailable; answered using verified VVCE SmartCampus database search.',
    };
  }

  const systemInstruction = [
    'You are the VVCE SmartCampus Assistant for Vidyavardhaka College of Engineering (VVCE), Gokulam 3rd Stage, Mysuru, Karnataka - 570002.',
    'STRICT ACCURACY RULES:',
    '1. Answer ONLY using the authenticated, permission-filtered JSON context supplied below.',
    '2. NEVER invent classes, timings, faculty assignments, room numbers, events, or notices.',
    '3. If the requested information is not present in the context, state clearly that the record is not available in SmartCampus.',
    '4. Respect privacy boundaries: never speculate about other students or private staff details.',
    '5. Keep answers concise, structured with crisp bullet points, and reference the exact day, time, and room when citing schedules.',
  ].join('\n');

  const compactContext = JSON.stringify(ctx);
  const recentHistory = history
    .slice(-6)
    .map((h) => `${h.role === 'user' ? 'User' : 'Assistant'}: ${h.content}`)
    .join('\n');

  const prompt = `AUTHENTICATED CAMPUS CONTEXT (JSON):\n${compactContext}\n\n${
    recentHistory ? `RECENT CONVERSATION:\n${recentHistory}\n\n` : ''
  }USER QUESTION: ${question}`;

  try {
    const response = await generateContentWithRetry(ai, {
      contents: prompt,
      config: {
        systemInstruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      },
    });

    const text = (response.text || '').trim();
    if (!text) {
      const fb = runDeterministicFallback(question, ctx);
      return { ...fb, usedFallback: true };
    }

    const sources: string[] = ['VVCE SmartCampus Live Database'];
    if (ctx.timetable.length > 0) sources.push('Role-Filtered Timetable');
    if (ctx.upcomingEvents.length > 0) sources.push('Campus Events Calendar');

    return {
      reply: text,
      sources,
      usedFallback: false,
    };
  } catch (err: unknown) {
    console.error('Gemini assistant call failed, falling back to deterministic search:', sanitizeErrorMessage(err));
    const fb = runDeterministicFallback(question, ctx);
    return {
      ...fb,
      usedFallback: true,
      warning: 'Live AI service encountered a temporary error; answered from verified campus database records.',
    };
  }
}

// ============================================================================
// AI TIMETABLE ASSISTANT — SERVER-ONLY STRUCTURED EXTRACTION & CONSTRAINTS
// Note: Gemini ONLY extracts structured academic specs & scheduling constraints.
//       It NEVER places timetable slots directly (deterministic scheduler does).
// ============================================================================

export interface ExtractedTimetableSpec {
  departmentCode: string;
  semester: number;
  sections: string[];
  subjects: Array<{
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
  }>;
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

export interface CampusReferenceSummary {
  departments: Array<{ id: number; code: string; name: string }>;
  faculty: Array<{ id: number; code: string; fullName: string; departmentCode: string }>;
  subjects: Array<{ id: number; code: string; name: string; departmentCode: string; semester: number }>;
  sections: Array<{ id: number; departmentCode: string; semester: number; name: string }>;
}

export async function extractTimetableSpecWithGemini(
  rawInput: string,
  campus: CampusReferenceSummary
): Promise<ExtractedTimetableSpec> {
  const ai = createGeminiClient();
  if (!ai) {
    throw new Error(
      'Gemini API key is not configured on the server. Please configure GEMINI_API_KEY in Settings > Secrets or use the Manual Form fallback.'
    );
  }

  const systemInstruction = [
    'You are an academic timetable requirements extractor for VVCE SmartCampus (Vidyavardhaka College of Engineering, Mysuru).',
    'Your ONLY job is to extract structured JSON scheduling parameters from the admin text/file.',
    'NEVER assign specific period slots or generate a timetable grid yourself — a deterministic scheduler will place all slots.',
    'Match department codes, faculty names, and subject codes against the provided campus reference list whenever possible.',
    'For day codes use: MON, TUE, WED, THU, FRI, SAT. For dates use YYYY-MM-DD.',
    'For morning preference constraints use slots [0, 1, 3]; for afternoon preference use slots [5, 6, 7].',
    'If any required information is missing or ambiguous (e.g., unknown faculty, missing weekly hours, missing exam dates, missing sections), list concise actionable items in missingItems and clarifyingQuestions.',
  ].join('\n');

  const prompt = `CAMPUS REFERENCE CATALOG (match against these where possible):
Departments: ${JSON.stringify(campus.departments)}
Faculty: ${JSON.stringify(campus.faculty.slice(0, 60))}
Subjects: ${JSON.stringify(campus.subjects.slice(0, 60))}
Sections: ${JSON.stringify(campus.sections.slice(0, 40))}

ADMIN TIMETABLE INPUT:
${rawInput.slice(0, 24000)}`;

  const response = await generateContentWithRetry(ai, {
    contents: prompt,
    config: {
      systemInstruction,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          departmentCode: { type: Type.STRING, description: 'Department code such as CSE-AIML, CSE, ECE' },
          semester: { type: Type.INTEGER, description: 'Semester number 1 to 8' },
          sections: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Section names like A, B, C',
          },
          subjects: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                code: { type: Type.STRING },
                name: { type: Type.STRING },
                facultyName: { type: Type.STRING },
                totalHours: { type: Type.INTEGER },
                weeklyLectureHours: { type: Type.INTEGER },
                weeklyLabHours: { type: Type.INTEGER },
                weeklyTutorialHours: { type: Type.INTEGER },
                labBatchSplit: { type: Type.BOOLEAN },
                modules: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      moduleNo: { type: Type.INTEGER },
                      title: { type: Type.STRING },
                      hours: { type: Type.INTEGER },
                      classType: { type: Type.STRING },
                    },
                  },
                },
              },
            },
          },
          examWindows: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                examType: { type: Type.STRING },
                title: { type: Type.STRING },
                startDate: { type: Type.STRING },
                endDate: { type: Type.STRING },
                session: { type: Type.STRING },
              },
            },
          },
          holidays: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                startDate: { type: Type.STRING },
                endDate: { type: Type.STRING },
              },
            },
          },
          constraints: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING },
                targetName: { type: Type.STRING },
                detail: { type: Type.STRING },
                days: { type: Type.ARRAY, items: { type: Type.STRING } },
                slots: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
            },
          },
          clarifyingQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
          missingItems: { type: Type.ARRAY, items: { type: Type.STRING } },
          summary: { type: Type.STRING },
        },
      },
    },
  });

  const raw = (response.text || '').trim();
  if (!raw) {
    throw new Error('Gemini returned an empty response while extracting the timetable specification.');
  }

  const parsed = JSON.parse(raw) as Partial<ExtractedTimetableSpec>;
  return {
    departmentCode: String(parsed.departmentCode || campus.departments[0]?.code || 'CSE-AIML').toUpperCase(),
    semester: Math.min(8, Math.max(1, Number(parsed.semester) || 3)),
    sections: Array.isArray(parsed.sections) && parsed.sections.length > 0
      ? parsed.sections.map((s) => String(s).trim().toUpperCase()).filter(Boolean)
      : ['A'],
    subjects: Array.isArray(parsed.subjects)
      ? parsed.subjects.map((s) => ({
          code: String(s.code || '').trim().toUpperCase(),
          name: String(s.name || '').trim(),
          facultyName: String(s.facultyName || '').trim(),
          totalHours: Math.max(0, Number(s.totalHours) || 40),
          weeklyLectureHours: Math.max(0, Number(s.weeklyLectureHours) || 3),
          weeklyLabHours: Math.max(0, Number(s.weeklyLabHours) || 0),
          weeklyTutorialHours: Math.max(0, Number(s.weeklyTutorialHours) || 0),
          labBatchSplit: Boolean(s.labBatchSplit || Number(s.weeklyLabHours) > 0),
          modules: Array.isArray(s.modules)
            ? s.modules.map((m, idx) => ({
                moduleNo: Number(m.moduleNo) || idx + 1,
                title: String(m.title || `Module ${idx + 1}`).trim(),
                hours: Math.max(1, Number(m.hours) || 8),
                classType: (['LECTURE', 'LAB', 'TUTORIAL'].includes(String(m.classType || '').toUpperCase())
                  ? String(m.classType).toUpperCase()
                  : 'LECTURE') as 'LECTURE' | 'LAB' | 'TUTORIAL',
              }))
            : [],
        }))
      : [],
    examWindows: Array.isArray(parsed.examWindows)
      ? parsed.examWindows.map((ex) => ({
          examType: (['CIE', 'CCE', 'SEE', 'CLASS_TEST'].includes(String(ex.examType || '').toUpperCase())
            ? String(ex.examType).toUpperCase()
            : 'CIE') as 'CIE' | 'CCE' | 'SEE' | 'CLASS_TEST',
          title: String(ex.title || 'CIE-1').trim(),
          startDate: String(ex.startDate || '').trim(),
          endDate: String(ex.endDate || ex.startDate || '').trim(),
          session: String(ex.session || 'MORNING').toUpperCase() === 'AFTERNOON' ? 'AFTERNOON' : 'MORNING',
        }))
      : [],
    holidays: Array.isArray(parsed.holidays)
      ? parsed.holidays.map((h) => ({
          title: String(h.title || 'Holiday').trim(),
          startDate: String(h.startDate || '').trim(),
          endDate: String(h.endDate || h.startDate || '').trim(),
        }))
      : [],
    constraints: Array.isArray(parsed.constraints)
      ? parsed.constraints.map((c) => ({
          type: ([
            'PREFER_MORNING',
            'PREFER_AFTERNOON',
            'FACULTY_FREE_DAY',
            'FACULTY_AVOID_SLOTS',
            'SUBJECT_AVOID_DAY',
            'MAX_DAILY_HOURS',
            'CUSTOM',
          ].includes(String(c.type || '').toUpperCase())
            ? String(c.type).toUpperCase()
            : 'CUSTOM') as ExtractedTimetableSpec['constraints'][number]['type'],
          targetName: String(c.targetName || '').trim(),
          detail: String(c.detail || '').trim(),
          days: Array.isArray(c.days) ? c.days.map((d) => String(d).trim().toUpperCase().slice(0, 3)) : [],
          slots: Array.isArray(c.slots) ? c.slots.map((n) => Number(n)).filter((n) => !Number.isNaN(n)) : [],
        }))
      : [],
    clarifyingQuestions: Array.isArray(parsed.clarifyingQuestions)
      ? parsed.clarifyingQuestions.map((q) => String(q).trim()).filter(Boolean)
      : [],
    missingItems: Array.isArray(parsed.missingItems)
      ? parsed.missingItems.map((m) => String(m).trim()).filter(Boolean)
      : [],
    summary: String(parsed.summary || 'Extracted timetable specification ready for admin review.').trim(),
  };
}

export async function parseFollowUpConstraintWithGemini(
  command: string,
  currentSpec: ExtractedTimetableSpec
): Promise<{
  explanation: string;
  addedConstraints: ExtractedTimetableSpec['constraints'];
  updatedExamWindows?: ExtractedTimetableSpec['examWindows'];
}> {
  const ai = createGeminiClient();
  if (!ai) {
    throw new Error(
      'Gemini API key is not configured on the server. Please add constraints manually or configure GEMINI_API_KEY in Settings > Secrets.'
    );
  }

  const systemInstruction = [
    'You convert an admin follow-up instruction for a college timetable into structured deterministic scheduler constraints.',
    'NEVER place slots directly. Output ONLY structured constraint items that will be enforced by the deterministic scheduler.',
    'Constraint types:',
    '- PREFER_MORNING: targetName = subject code or name, slots = [0, 1, 3]',
    '- PREFER_AFTERNOON: targetName = subject code or name, slots = [5, 6, 7]',
    '- FACULTY_FREE_DAY: targetName = faculty name, days = ["FRI"] (or requested days)',
    '- FACULTY_AVOID_SLOTS: targetName = faculty name, days = [...], slots = [...]',
    '- SUBJECT_AVOID_DAY: targetName = subject code or name, days = [...]',
    '- MAX_DAILY_HOURS: targetName = faculty name, slots = [maxHoursNumber]',
    'Day codes MUST be 3-letter uppercase: MON, TUE, WED, THU, FRI, SAT.',
  ].join('\n');

  const prompt = `CURRENT CONFIRMED SPEC:
Subjects: ${JSON.stringify(currentSpec.subjects.map((s) => ({ code: s.code, name: s.name, faculty: s.facultyName })))}
Existing Constraints: ${JSON.stringify(currentSpec.constraints)}
Exam Windows: ${JSON.stringify(currentSpec.examWindows)}

FOLLOW-UP ADMIN COMMAND:
${command.slice(0, 2000)}`;

  const response = await generateContentWithRetry(ai, {
    contents: prompt,
    config: {
      systemInstruction,
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          explanation: { type: Type.STRING },
          addedConstraints: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: { type: Type.STRING },
                targetName: { type: Type.STRING },
                detail: { type: Type.STRING },
                days: { type: Type.ARRAY, items: { type: Type.STRING } },
                slots: { type: Type.ARRAY, items: { type: Type.INTEGER } },
              },
            },
          },
        },
      },
    },
  });

  const raw = (response.text || '').trim();
  if (!raw) {
    throw new Error('Gemini did not return structured constraint changes.');
  }
  const parsed = JSON.parse(raw) as {
    explanation?: string;
    addedConstraints?: ExtractedTimetableSpec['constraints'];
  };

  return {
    explanation: String(parsed.explanation || 'Parsed follow-up constraint for deterministic re-scheduling.').trim(),
    addedConstraints: Array.isArray(parsed.addedConstraints)
      ? parsed.addedConstraints.map((c) => ({
          type: ([
            'PREFER_MORNING',
            'PREFER_AFTERNOON',
            'FACULTY_FREE_DAY',
            'FACULTY_AVOID_SLOTS',
            'SUBJECT_AVOID_DAY',
            'MAX_DAILY_HOURS',
            'CUSTOM',
          ].includes(String(c.type || '').toUpperCase())
            ? String(c.type).toUpperCase()
            : 'CUSTOM') as ExtractedTimetableSpec['constraints'][number]['type'],
          targetName: String(c.targetName || '').trim(),
          detail: String(c.detail || command).trim(),
          days: Array.isArray(c.days) ? c.days.map((d) => String(d).trim().toUpperCase().slice(0, 3)) : [],
          slots: Array.isArray(c.slots) ? c.slots.map((n) => Number(n)).filter((n) => !Number.isNaN(n)) : [],
        }))
      : [],
  };
}

