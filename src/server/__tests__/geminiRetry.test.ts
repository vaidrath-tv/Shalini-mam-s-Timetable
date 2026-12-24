import { describe, expect, it, vi } from 'vitest';
import { ThinkingLevel } from '@google/genai';
import {
  buildConfigForModel,
  extractGeminiStatusCode,
  FALLBACK_GEMINI_MODELS,
  generateContentWithRetry,
  isNonRetryableGeminiError,
  isTransientGeminiError,
  PRIMARY_GEMINI_MODEL,
  PRIMARY_RETRY_DELAYS_MS,
  askCampusAssistant,
  type AssistantContext,
  type GeminiClientLike,
} from '../gemini.ts';

function makeApiError(status: number, message = `HTTP ${status} error`) {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  return err;
}

function makeResponse(text: string) {
  return { text } as Awaited<ReturnType<GeminiClientLike['models']['generateContent']>>;
}

const sampleCtx: AssistantContext = {
  userName: 'Test Student',
  role: 'STUDENT',
  prn: '4VV23AI001',
  departmentName: 'CSE (AI & ML)',
  semester: 3,
  sectionName: 'A',
  labBatch: 'B1',
  todayDayOfWeek: 'MON',
  currentTime: '10:00',
  timetable: [
    {
      dayOfWeek: 'MON',
      startTime: '09:00',
      endTime: '10:00',
      title: 'Data Structures',
      entryType: 'LECTURE',
      room: 'M-201',
      faculty: 'Dr. Rao',
      labBatch: null,
      isCancelled: false,
      substitutionReason: null,
    },
  ],
  freeSlotsByDay: { MON: ['11:00–12:00'] },
  upcomingEvents: [],
  recentNotifications: [],
};

describe('Gemini retry & fallback helper', () => {
  it('uses the verified primary, fallback models, and retry delays', () => {
    expect(PRIMARY_GEMINI_MODEL).toBe('gemini-4-hydrogen');
    expect(FALLBACK_GEMINI_MODELS).toEqual(['gemini-3.8-flash', 'gemini-3.5-flash-lite']);
    expect(PRIMARY_RETRY_DELAYS_MS).toEqual([1000, 3000]);
  });

  it('classifies status codes from SDK errors and embedded JSON messages', () => {
    expect(extractGeminiStatusCode(makeApiError(503, 'UNAVAILABLE'))).toBe(503);
    expect(extractGeminiStatusCode(makeApiError(429, 'RESOURCE_EXHAUSTED'))).toBe(429);
    expect(
      extractGeminiStatusCode(
        new Error('{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}')
      )
    ).toBe(503);
    expect(extractGeminiStatusCode(makeApiError(400, 'INVALID_ARGUMENT'))).toBe(400);
    expect(extractGeminiStatusCode(makeApiError(401, 'UNAUTHENTICATED'))).toBe(401);
    expect(extractGeminiStatusCode(makeApiError(403, 'PERMISSION_DENIED'))).toBe(403);

    expect(isTransientGeminiError(makeApiError(503))).toBe(true);
    expect(isTransientGeminiError(makeApiError(429))).toBe(true);
    expect(isTransientGeminiError(makeApiError(400))).toBe(false);
    expect(isNonRetryableGeminiError(makeApiError(400))).toBe(true);
    expect(isNonRetryableGeminiError(makeApiError(401))).toBe(true);
    expect(isNonRetryableGeminiError(makeApiError(403))).toBe(true);
  });

  it('succeeds on the first attempt with gemini-4-hydrogen without delays', async () => {
    const generateContent = vi.fn().mockResolvedValueOnce(makeResponse('ok'));
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const logFn = vi.fn();

    const res = await generateContentWithRetry(
      { models: { generateContent } },
      { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
      { sleepFn, logFn }
    );

    expect(res.text).toBe('ok');
    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(generateContent).toHaveBeenCalledWith(expect.objectContaining({ model: 'gemini-4-hydrogen' }));
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it('retries gemini-4-hydrogen twice with 1s then 3s delay on 503 and succeeds on the 3rd attempt', async () => {
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(makeApiError(503, 'This model is currently experiencing high demand'))
      .mockRejectedValueOnce(makeApiError(503, 'UNAVAILABLE'))
      .mockResolvedValueOnce(makeResponse('recovered'));
    const delays: number[] = [];
    const sleepFn = vi.fn(async (ms: number) => {
      delays.push(ms);
    });

    const res = await generateContentWithRetry(
      { models: { generateContent } },
      { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
      { sleepFn, logFn: vi.fn() }
    );

    expect(res.text).toBe('recovered');
    expect(generateContent.mock.calls.map((c) => c[0].model)).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
    ]);
    expect(delays).toEqual([1000, 3000]);
  });

  it('retries gemini-4-hydrogen twice on 429 then falls back to gemini-3.8-flash once', async () => {
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(makeApiError(429, 'RESOURCE_EXHAUSTED'))
      .mockRejectedValueOnce(makeApiError(429, 'RESOURCE_EXHAUSTED'))
      .mockRejectedValueOnce(makeApiError(503, 'UNAVAILABLE'))
      .mockResolvedValueOnce(makeResponse('from-3.8-flash'));
    const delays: number[] = [];
    const sleepFn = vi.fn(async (ms: number) => {
      delays.push(ms);
    });

    const res = await generateContentWithRetry(
      { models: { generateContent } },
      { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
      { sleepFn, logFn: vi.fn() }
    );

    expect(res.text).toBe('from-3.8-flash');
    expect(generateContent.mock.calls.map((c) => c[0].model)).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
    ]);
    expect(delays).toEqual([1000, 3000]);
  });

  it('falls back to gemini-3.5-flash-lite once after gemini-3.8-flash fails', async () => {
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(503))
      .mockResolvedValueOnce(makeResponse('from-3.5-flash-lite'));
    const sleepFn = vi.fn().mockResolvedValue(undefined);

    const res = await generateContentWithRetry(
      { models: { generateContent } },
      { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
      { sleepFn, logFn: vi.fn() }
    );

    expect(res.text).toBe('from-3.5-flash-lite');
    expect(generateContent.mock.calls.map((c) => c[0].model)).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.5-flash-lite',
    ]);
  });

  it('throws the last error after all primary retries and both fallbacks fail', async () => {
    const finalErr = makeApiError(503, 'Final fallback unavailable');
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(429))
      .mockRejectedValueOnce(finalErr);
    const sleepFn = vi.fn().mockResolvedValue(undefined);

    await expect(
      generateContentWithRetry(
        { models: { generateContent } },
        { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
        { sleepFn, logFn: vi.fn() }
      )
    ).rejects.toBe(finalErr);

    expect(generateContent).toHaveBeenCalledTimes(5);
    expect(sleepFn).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403])('does NOT retry or fall back on HTTP %i errors', async (status) => {
    const err = makeApiError(status, `HTTP ${status}`);
    const generateContent = vi.fn().mockRejectedValueOnce(err);
    const sleepFn = vi.fn().mockResolvedValue(undefined);

    await expect(
      generateContentWithRetry(
        { models: { generateContent } },
        { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
        { sleepFn, logFn: vi.fn() }
      )
    ).rejects.toBe(err);

    expect(generateContent).toHaveBeenCalledTimes(1);
    expect(sleepFn).not.toHaveBeenCalled();
  });

  it('does NOT retry a 403 returned by a fallback model', async () => {
    const forbiddenErr = makeApiError(403, 'PERMISSION_DENIED');
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(makeApiError(503))
      .mockRejectedValueOnce(forbiddenErr);
    const sleepFn = vi.fn().mockResolvedValue(undefined);

    await expect(
      generateContentWithRetry(
        { models: { generateContent } },
        { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
        { sleepFn, logFn: vi.fn() }
      )
    ).rejects.toBe(forbiddenErr);

    expect(generateContent.mock.calls.map((c) => c[0].model)).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
    ]);
  });

  it('never leaks an API key value inside logs', async () => {
    const leakedKeyErr = makeApiError(503, 'Failed calling https://example.com?key=SECRET12345 with AIzaSyDUMMYKEY123456789012345');
    const generateContent = vi
      .fn()
      .mockRejectedValueOnce(leakedKeyErr)
      .mockRejectedValueOnce(leakedKeyErr)
      .mockRejectedValueOnce(leakedKeyErr)
      .mockRejectedValueOnce(leakedKeyErr)
      .mockRejectedValueOnce(leakedKeyErr);
    const logs: string[] = [];

    await expect(
      generateContentWithRetry(
        { models: { generateContent } },
        { contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } },
        { sleepFn: vi.fn().mockResolvedValue(undefined), logFn: (m) => logs.push(m) }
      )
    ).rejects.toBe(leakedKeyErr);

    const combined = logs.join('\n');
    expect(combined).not.toContain('SECRET12345');
    expect(combined).not.toContain('AIzaSyDUMMYKEY123456789012345');
  });

  it('guards unsupported thinkingConfig levels per model while keeping LOW intact on all 3 models', () => {
    for (const model of [PRIMARY_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS]) {
      const cfg = buildConfigForModel(model, {
        thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      });
      expect(cfg.thinkingConfig?.thinkingLevel).toBe(ThinkingLevel.LOW);
    }

    expect(
      buildConfigForModel('gemini-4-hydrogen', {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      }).thinkingConfig?.thinkingLevel
    ).toBe(ThinkingLevel.LOW);

    expect(
      buildConfigForModel('gemini-3.8-flash', {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      }).thinkingConfig?.thinkingLevel
    ).toBe(ThinkingLevel.LOW);

    expect(
      buildConfigForModel('gemini-3.8-flash', {
        thinkingConfig: { thinkingLevel: 'XHIGH' as ThinkingLevel },
      }).thinkingConfig?.thinkingLevel
    ).toBe(ThinkingLevel.HIGH);

    expect(
      buildConfigForModel('gemini-3.5-flash-lite', {
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      }).thinkingConfig?.thinkingLevel
    ).toBe(ThinkingLevel.MINIMAL);
  });

  it('keeps the existing database fallback and warning message in askCampusAssistant when key is absent', async () => {
    const prev = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const res = await askCampusAssistant('What is my schedule today?', sampleCtx, []);
      expect(res.usedFallback).toBe(true);
      expect(res.warning).toBe('AI model key unavailable; answered using verified VVCE SmartCampus database search.');
      expect(res.reply).toContain('Data Structures');
    } finally {
      if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
    }
  });
});
