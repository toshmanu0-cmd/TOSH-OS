import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { type FunctionDeclaration, GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function sanitizeSecret(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().replace(/^['"]+|['"]+$/g, '').trim();
  return trimmed || undefined;
}

function redactSecrets(text: string): string {
  return text.replace(/(nvapi-|gsk_|AIza)[A-Za-z0-9_\-]+/g, '[REDACTED]');
}

function getNvidiaApiKey(): string | undefined {
  const direct =
    sanitizeSecret(process.env.NVIDIA_API_KEY) ||
    sanitizeSecret(process.env.nvidia_api_key) ||
    sanitizeSecret(process.env['nvidia api key']);
  if (direct) return direct;
  const tosh = sanitizeSecret(process.env.TOSH);
  if (tosh && tosh.startsWith('nvapi-')) return tosh;
  return undefined;
}

function getGroqApiKey(): string | undefined {
  const direct = sanitizeSecret(process.env.GROQ_API_KEY);
  if (direct) return direct;
  const tosh = sanitizeSecret(process.env.TOSH);
  if (tosh && !tosh.startsWith('nvapi-')) return tosh;
  return undefined;
}

let lastNvidiaDiagnostic: { ok: boolean; model?: string; error?: string; at: string } | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function getTtsClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in the server environment.');
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateWithFallback(
  ai: GoogleGenAI,
  params: {
    contents: unknown;
    systemInstruction?: string;
    tools?: unknown[];
  }
) {
  const tryModel = async (
    client: GoogleGenAI,
    model: string,
    timeoutMs: number,
    thinkingLevel?: ThinkingLevel
  ) => {
    return client.models.generateContent({
      model,
      contents: params.contents as never,
      config: {
        ...(params.systemInstruction ? { systemInstruction: params.systemInstruction } : {}),
        ...(params.tools ? { tools: params.tools as never } : {}),
        ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        httpOptions: { timeout: timeoutMs },
      },
    });
  };

  const candidates: Array<{ client: GoogleGenAI; model: string; timeoutMs: number; thinking?: ThinkingLevel; label: string; delayMs: number }> = [
    { client: ai, model: 'gemini-4-hydrogen', timeoutMs: 12000, thinking: ThinkingLevel.LOW, label: 'hydrogen-v1beta', delayMs: 600 },
    { client: ai, model: 'gemini-3.1-flash-lite', timeoutMs: 20000, label: 'flash-lite-1', delayMs: 1200 },
    { client: ai, model: 'gemini-3.1-flash-lite', timeoutMs: 20000, label: 'flash-lite-2', delayMs: 1800 },
    { client: ai, model: 'gemini-4-hydrogen', timeoutMs: 15000, label: 'hydrogen-retry', delayMs: 0 },
  ];

  let lastReadableError = 'Gemini models are temporarily unavailable.';
  for (const c of candidates) {
    try {
      return {
        response: await tryModel(c.client, c.model, c.timeoutMs, c.thinking),
        modelUsed: c.model,
      };
    } catch (err) {
      const rawText = err instanceof Error ? `${err.message} ${JSON.stringify(err)}` : String(err);
      const readable = extractReadableError(err);
      lastReadableError = readable;
      const lower = `${rawText} ${readable}`.toLowerCase();
      console.warn(`[TOSH] ${c.label} failed:`, readable.slice(0, 140));

      const retryable =
        lower.includes('503') ||
        lower.includes('504') ||
        lower.includes('429') ||
        lower.includes('500') ||
        lower.includes('unavailable') ||
        lower.includes('high demand') ||
        lower.includes('try again later') ||
        lower.includes('overloaded') ||
        lower.includes('deadline') ||
        lower.includes('timeout') ||
        lower.includes('timed out') ||
        lower.includes('aborterror') ||
        lower.includes('internal') ||
        lower.includes('fetch failed');
      if (!retryable) {
        throw err;
      }
      if (c.delayMs > 0) {
        await new Promise((r) => setTimeout(r, c.delayMs));
      }
    }
  }

  throw new Error(lastReadableError);
}

function convertSchemaForOpenAI(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return {};
  const s = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (typeof s.type === 'string') {
    out.type = s.type.toLowerCase();
  }
  if (typeof s.description === 'string') {
    out.description = s.description;
  }
  if (Array.isArray(s.required)) {
    out.required = s.required;
  }
  if (s.properties && typeof s.properties === 'object') {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(s.properties as Record<string, unknown>)) {
      props[k] = convertSchemaForOpenAI(v);
    }
    out.properties = props;
  }
  if (s.items) {
    out.items = convertSchemaForOpenAI(s.items);
  }
  return out;
}

interface NormalizedToolCall {
  name: string;
  args: Record<string, unknown>;
}

let cachedNvidiaModels: { keyHash: string; models: string[]; fetchedAt: number } | null = null;
let cachedGroqModels: { keyHash: string; models: string[]; fetchedAt: number } | null = null;

async function getNvidiaCandidateModels(nvidiaKey: string, hasImage: boolean): Promise<string[]> {
  const keyHash = nvidiaKey.slice(-8);
  let availableIds: string[] = [];

  if (
    cachedNvidiaModels &&
    cachedNvidiaModels.keyHash === keyHash &&
    Date.now() - cachedNvidiaModels.fetchedAt < 5 * 60 * 1000
  ) {
    availableIds = cachedNvidiaModels.models;
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch('https://integrate.api.nvidia.com/v1/models', {
        headers: { Authorization: `Bearer ${nvidiaKey}` },
        signal: controller.signal,
      });
      if (resp.ok) {
        const json = (await resp.json()) as { data?: Array<{ id?: string }> };
        availableIds = (json.data || [])
          .map((m) => m.id)
          .filter((id): id is string => Boolean(id));
        cachedNvidiaModels = { keyHash, models: availableIds, fetchedAt: Date.now() };
      }
    } catch {
      // Fall back to static preference list below
    } finally {
      clearTimeout(timer);
    }
  }

  if (hasImage) {
    const preferredVision = [
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
      'mistralai/mistral-large-4-1t-a52b',
      'moonshotai/kimi-k3.1-pro',
      'meta/llama-3.2-90b-vision-instruct',
      'meta/llama-3.2-11b-vision-instruct',
    ];
    if (availableIds.length > 0) {
      const matched = preferredVision.filter((m) => availableIds.includes(m));
      if (matched.length > 0) return matched;
      const fallbackVl = availableIds.filter(
        (id) =>
          /(vl|vision|omni)/i.test(id) &&
          !/(embed|nvclip|video-detector|guard|safety)/i.test(id)
      );
      if (fallbackVl.length > 0) return fallbackVl.slice(0, 4);
    }
    return preferredVision.slice(0, 4);
  }

  const preferredText = [
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'z-ai/glm-5.3-flash',
    'minimaxai/minimax-m3.1-flash',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'mistralai/mistral-large-4-1t-a52b',
    'moonshotai/kimi-k3.1-pro',
    'nvidia/nemotron-3.5-bolt-e4b',
    'nvidia/nemotron-3-ultra-550b-a55b',
    'meta/llama-3.3-70b-instruct',
  ];

  if (availableIds.length > 0) {
    const excluded =
      /(embed|rerank|guard|safety|topic-control|reward|ocr|parse|tts|asr|whisper|translate|gliner|starcoder|nvclip|video-detector|ising-calibration|diffusion|flux|cosmos)/i;
    const chatModels = availableIds.filter((id) => !excluded.test(id));
    const ordered = [
      ...preferredText.filter((m) => chatModels.includes(m)),
      ...chatModels.filter((m) => !preferredText.includes(m)),
    ];
    if (ordered.length > 0) return ordered.slice(0, 6);
  }

  return [
    'nvidia/nemotron-3.5-lightning-30b-a3b',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
    'z-ai/glm-5.3-flash',
    'mistralai/mistral-large-4-1t-a52b',
  ];
}

async function getGroqCandidateModels(groqKey: string, hasImage: boolean): Promise<string[]> {
  const keyHash = groqKey.slice(-8);
  let availableIds: string[] = [];

  if (
    cachedGroqModels &&
    cachedGroqModels.keyHash === keyHash &&
    Date.now() - cachedGroqModels.fetchedAt < 5 * 60 * 1000
  ) {
    availableIds = cachedGroqModels.models;
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${groqKey}` },
        signal: controller.signal,
      });
      if (resp.ok) {
        const json = (await resp.json()) as { data?: Array<{ id?: string; active?: boolean }> };
        availableIds = (json.data || [])
          .filter((m) => m.id && m.active !== false)
          .map((m) => m.id as string);
        cachedGroqModels = { keyHash, models: availableIds, fetchedAt: Date.now() };
      }
    } catch {
      // Fall back to static preference list below
    } finally {
      clearTimeout(timer);
    }
  }

  if (hasImage) {
    const preferredVision = [
      'meta-llama/llama-4-scout-17b-16e-instruct',
      'meta-llama/llama-4-maverick-17b-128e-instruct',
      'llama-3.2-90b-vision-preview',
      'llama-3.2-11b-vision-preview',
    ];
    if (availableIds.length > 0) {
      const matched = preferredVision.filter((m) => availableIds.includes(m));
      if (matched.length > 0) return matched;
    }
    return preferredVision;
  }

  const preferredText = [
    'llama-3.3-70b-versatile',
    'meta-llama/llama-4-maverick-17b-128e-instruct',
    'meta-llama/llama-4-scout-17b-16e-instruct',
    'openai/gpt-oss-120b',
    'openai/gpt-oss-20b',
    'qwen/qwen3-32b',
    'llama-3.1-8b-instant',
  ];

  if (availableIds.length > 0) {
    const excluded = /(whisper|tts|guard|safeguard|prompt-guard|orpheus|playai)/i;
    const chatModels = availableIds.filter((id) => !excluded.test(id));
    const ordered = [
      ...preferredText.filter((m) => chatModels.includes(m)),
      ...chatModels.filter((m) => !preferredText.includes(m)),
    ];
    if (ordered.length > 0) return ordered.slice(0, 4);
  }

  return ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant'];
}

async function generateWithOpenAICompat(params: {
  providerLabel: string;
  endpointUrl: string;
  apiKey: string;
  modelsToTry: string[];
  systemInstruction: string;
  history: Array<{ role: 'user' | 'tosh'; text: string }>;
  prompt: string;
  screenFrame?: string;
  includeTools: boolean;
  timeoutMs?: number;
}): Promise<{
  text: string;
  calls: NormalizedToolCall[];
  modelUsed: string;
}> {
  const cleanedFrame = params.screenFrame
    ? params.screenFrame.replace(/^data:image\/\w+;base64,/, '')
    : undefined;

  const userContent: unknown = cleanedFrame
    ? [
        {
          type: 'image_url',
          image_url: { url: `data:image/jpeg;base64,${cleanedFrame}` },
        },
        {
          type: 'text',
          text: params.prompt || 'Analyze the attached screen frame and tell me what you observe.',
        },
      ]
    : params.prompt || 'Analyze the current system state.';

  const messages = [
    { role: 'system', content: params.systemInstruction },
    ...params.history.slice(-6).map((h) => ({
      role: h.role === 'tosh' ? 'assistant' : 'user',
      content: h.text,
    })),
    { role: 'user', content: userContent },
  ];

  const openAiTools = params.includeTools
    ? TOSH_TOOLS.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: convertSchemaForOpenAI(t.parameters),
        },
      }))
    : undefined;

  const errors: string[] = [];

  for (const model of params.modelsToTry) {
    const attemptChat = async (withTools: boolean) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 22000);
      try {
        const resp = await fetch(params.endpointUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${params.apiKey}`,
            'Content-Type': 'application/json',
          },
          signal: controller.signal,
          body: JSON.stringify({
            model,
            messages,
            ...(withTools && openAiTools ? { tools: openAiTools, tool_choice: 'auto' } : {}),
            temperature: 0.2,
            max_tokens: 1024,
          }),
        });

        const rawBody = await resp.text();
        let json: {
          choices?: Array<{
            message?: {
              content?: string | null;
              tool_calls?: Array<{
                function?: { name?: string; arguments?: string };
              }>;
            };
          }>;
          error?: { message?: string };
          detail?: string;
          title?: string;
        } = {};
        try {
          json = JSON.parse(rawBody) as typeof json;
        } catch {
          // Non-JSON response body
        }

        return { resp, json, rawBody };
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      let { resp, json, rawBody } = await attemptChat(Boolean(openAiTools));

      if (!resp.ok && resp.status === 400 && openAiTools && cleanedFrame) {
        const rawErr = (json.error?.message || json.detail || rawBody || '').toLowerCase();
        if (rawErr.includes('tool') || rawErr.includes('function') || rawErr.includes('unsupported')) {
          ({ resp, json, rawBody } = await attemptChat(false));
        }
      }

      if (!resp.ok) {
        const errMsg =
          json.error?.message ||
          json.detail ||
          json.title ||
          `${params.providerLabel} HTTP ${resp.status}`;
        errors.push(`${model}: ${errMsg}`);
        if (resp.status === 401 || resp.status === 403) {
          throw new Error(errMsg);
        }
        continue;
      }

      const msg = json.choices?.[0]?.message;
      const calls: NormalizedToolCall[] = [];
      if (Array.isArray(msg?.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const name = tc.function?.name;
          if (!name) continue;
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = tc.function?.arguments
              ? (JSON.parse(tc.function.arguments) as Record<string, unknown>)
              : {};
          } catch {
            parsedArgs = {};
          }
          calls.push({ name, args: parsedArgs });
        }
      }

      return {
        text: (msg?.content || '').trim(),
        calls,
        modelUsed: model,
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      errors.push(`${model}: ${errMsg}`);
      if (
        errMsg.toLowerCase().includes('invalid api key') ||
        errMsg.toLowerCase().includes('authentication') ||
        errMsg.toLowerCase().includes('unauthorized')
      ) {
        throw new Error(errMsg);
      }
    }
  }

  throw new Error(errors.join(' | ') || `${params.providerLabel} request failed.`);
}

async function generateWithNvidia(params: {
  nvidiaKey: string;
  systemInstruction: string;
  history: Array<{ role: 'user' | 'tosh'; text: string }>;
  prompt: string;
  screenFrame?: string;
  includeTools: boolean;
}) {
  const modelsToTry = await getNvidiaCandidateModels(params.nvidiaKey, Boolean(params.screenFrame));
  return generateWithOpenAICompat({
    providerLabel: 'NVIDIA NIM',
    endpointUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
    apiKey: params.nvidiaKey,
    modelsToTry,
    systemInstruction: params.systemInstruction,
    history: params.history,
    prompt: params.prompt,
    screenFrame: params.screenFrame,
    includeTools: params.includeTools,
    timeoutMs: 25000,
  });
}

async function generateWithGroq(params: {
  groqKey: string;
  systemInstruction: string;
  history: Array<{ role: 'user' | 'tosh'; text: string }>;
  prompt: string;
  screenFrame?: string;
  includeTools: boolean;
}) {
  const modelsToTry = await getGroqCandidateModels(params.groqKey, Boolean(params.screenFrame));
  return generateWithOpenAICompat({
    providerLabel: 'Groq',
    endpointUrl: 'https://api.groq.com/openai/v1/chat/completions',
    apiKey: params.groqKey,
    modelsToTry,
    systemInstruction: params.systemInstruction,
    history: params.history,
    prompt: params.prompt,
    screenFrame: params.screenFrame,
    includeTools: params.includeTools,
    timeoutMs: 20000,
  });
}

function buildActionSummary(
  executedActions: Array<{
    tool: string;
    summary: string;
    status?: 'executed' | 'failed' | 'queued';
    reason?: string;
    payload: Record<string, unknown>;
  }>,
  authorizationRequests: Array<{ appName: string }>,
  webSummaries: string[]
): string {
  const parts: string[] = [];

  if (webSummaries.length > 0) {
    parts.push(webSummaries.join('\n\n'));
  }

  const succeededOrQueued = executedActions.filter(
    (a) =>
      a.status !== 'failed' &&
      a.tool !== 'web_research' &&
      a.tool !== 'get_weather' &&
      a.tool !== 'calculate_or_convert' &&
      !(a.tool === 'organize_files' && a.payload?.action === 'read_file')
  );
  if (succeededOrQueued.length > 0) {
    parts.push(succeededOrQueued.map((a) => a.summary).join('. ') + '.');
  }

  const failedOnly = executedActions.filter((a) => a.status === 'failed');
  if (failedOnly.length > 0 && webSummaries.length === 0) {
    parts.push(failedOnly.map((a) => a.reason || a.summary).join(' '));
  }

  if (authorizationRequests.length > 0) {
    parts.push(
      `Authorization required for ${authorizationRequests.map((r) => r.appName).join(', ')} before I can proceed.`
    );
  }

  return (
    parts.join(' ').trim() ||
    "I didn't catch a clear action to run — could you repeat what you'd like me to do?"
  );
}

function detectUnclearCommand(
  prompt: string,
  hasScreenFrame: boolean,
  voiceConfidence?: number
): { unclear: true; reason: string } | { unclear: false } {
  if (hasScreenFrame) return { unclear: false };
  const cleaned = prompt.trim();
  const normalized = cleaned.toLowerCase().replace(/[^\w\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return { unclear: true, reason: "I didn't hear anything clearly — please repeat your command." };
  }

  const crispShortAllow =
    /^(?:stop|pause|play|resume|mute|unmute|next|previous|skip|status|help|cancel|hello|hi|hey|yes|no|thanks|thank you|scan|ls|dir|pwd|date|time|briefing|lock)$/;

  if (
    typeof voiceConfidence === 'number' &&
    voiceConfidence > 0 &&
    voiceConfidence < 0.42 &&
    !crispShortAllow.test(normalized)
  ) {
    return {
      unclear: true,
      reason: `I wasn't sure I heard that clearly ("${cleaned}"). Could you repeat it?`,
    };
  }

  const fillerNoise = /^(?:uh+|um+|hmm+|erm+|ah+|eh+|oh+|like|well|so|wait|huh|what|sorry|pardon)$/;
  if (fillerNoise.test(normalized)) {
    return {
      unclear: true,
      reason: "I didn't catch a command — please repeat what you'd like me to do.",
    };
  }

  const incompleteCommand =
    /^(?:open|close|launch|start|delete|remove|erase|rename|move|edit|modify|update|change|read|show|check|find|call|dial|text|message|whatsapp|send|email|set|turn|adjust|increase|decrease|create|make|write|play)\s*(?:the|a|an|my|this|that|file|app|software|folder|contact|it)?$/;
  if (incompleteCommand.test(normalized)) {
    return {
      unclear: true,
      reason: `It sounds like your command got cut off after "${cleaned}". Please repeat with the full name or detail.`,
    };
  }

  return { unclear: false };
}

function findClosestFileMatches(
  query: string,
  files: Array<{ name: string; folder?: string }>
): string[] {
  const q = query.trim().toLowerCase().replace(/\.[a-z0-9]+$/i, '');
  if (!q || files.length === 0) return [];
  const tokens = q.split(/[\s._-]+/).filter((t) => t.length >= 2);
  const scored = files
    .map((f) => {
      const n = f.name.toLowerCase();
      let score = 0;
      if (n.includes(q)) score += 10;
      for (const t of tokens) {
        if (n.includes(t)) score += 3;
      }
      return { label: f.folder ? `${f.name} (${f.folder})` : f.name, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  return scored.slice(0, 3).map((s) => s.label);
}

function extractReadableError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    if (parsed?.error?.message) return parsed.error.message;
  } catch {
    // Not a JSON string
  }
  return raw;
}

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'tel:', 'sms:']);

function sanitizeSafeUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (!SAFE_URL_PROTOCOLS.has(parsed.protocol.toLowerCase())) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function wmoWeatherDescription(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code === 1) return 'Mainly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Foggy';
  if (code >= 51 && code <= 55) return 'Drizzle';
  if (code >= 61 && code <= 65) return 'Rain';
  if (code >= 66 && code <= 67) return 'Freezing rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code >= 85 && code <= 86) return 'Snow showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Mixed conditions';
}

async function fetchLiveWeather(location: string): Promise<{ ok: boolean; summary: string; report: string }> {
  const cleanLoc = location.trim();
  if (!cleanLoc) {
    return { ok: false, summary: 'Weather lookup failed', report: 'Please specify a city or location for weather.' };
  }
  const geoCtrl = new AbortController();
  const geoTimer = setTimeout(() => geoCtrl.abort(), 5000);
  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(cleanLoc)}&count=1&language=en&format=json`,
      { signal: geoCtrl.signal }
    );
    clearTimeout(geoTimer);
    if (!geoRes.ok) throw new Error(`Geocoding HTTP ${geoRes.status}`);
    const geoJson = (await geoRes.json()) as {
      results?: Array<{ name: string; country?: string; admin1?: string; latitude: number; longitude: number }>;
    };
    const place = geoJson.results?.[0];
    if (!place) {
      return { ok: false, summary: `Location not found: ${cleanLoc}`, report: `Could not find weather coordinates for "${cleanLoc}".` };
    }

    const wxCtrl = new AbortController();
    const wxTimer = setTimeout(() => wxCtrl.abort(), 6000);
    try {
      const wxRes = await fetch(
        `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto`,
        { signal: wxCtrl.signal }
      );
      clearTimeout(wxTimer);
      if (!wxRes.ok) throw new Error(`Forecast HTTP ${wxRes.status}`);
      const wx = (await wxRes.json()) as {
        current?: {
          temperature_2m: number;
          apparent_temperature: number;
          relative_humidity_2m: number;
          weather_code: number;
          wind_speed_10m: number;
        };
        daily?: {
          temperature_2m_max?: number[];
          temperature_2m_min?: number[];
          precipitation_probability_max?: number[];
        };
      };
      const cur = wx.current;
      if (!cur) throw new Error('No current weather data available.');
      const tempC = Math.round(cur.temperature_2m);
      const tempF = Math.round((cur.temperature_2m * 9) / 5 + 32);
      const feelsC = Math.round(cur.apparent_temperature);
      const feelsF = Math.round((cur.apparent_temperature * 9) / 5 + 32);
      const highC = wx.daily?.temperature_2m_max?.[0] !== undefined ? Math.round(wx.daily.temperature_2m_max[0]) : tempC;
      const lowC = wx.daily?.temperature_2m_min?.[0] !== undefined ? Math.round(wx.daily.temperature_2m_min[0]) : tempC;
      const rainChance = wx.daily?.precipitation_probability_max?.[0] ?? 0;
      const cond = wmoWeatherDescription(cur.weather_code);
      const label = [place.name, place.admin1, place.country].filter(Boolean).slice(0, 2).join(', ');
      const report = `${label}: ${cond}, ${tempC}°C (${tempF}°F, feels like ${feelsC}°C / ${feelsF}°F). High ${highC}°C / Low ${lowC}°C, humidity ${cur.relative_humidity_2m}%, wind ${Math.round(cur.wind_speed_10m)} km/h, precip chance ${rainChance}%.`;
      return { ok: true, summary: `Weather for ${place.name}: ${tempC}°C / ${tempF}°F · ${cond}`, report };
    } finally {
      clearTimeout(wxTimer);
    }
  } catch (err) {
    clearTimeout(geoTimer);
    const msg = err instanceof Error ? err.message : 'Weather service unavailable';
    return { ok: false, summary: `Weather lookup failed`, report: `Could not retrieve live weather (${msg}).` };
  }
}

function safeEvalArithmetic(expr: string): number | null {
  const cleaned = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/\^/g, '**').replace(/,/g, '').trim();
  if (!cleaned || cleaned.length > 120) return null;
  if (!/^[0-9+\-*/().%\s]+$/.test(cleaned)) return null;
  // Recursive-descent arithmetic parser (no eval / no Function)
  let pos = 0;
  const skipWs = () => {
    while (pos < cleaned.length && /\s/.test(cleaned[pos])) pos++;
  };
  const parseExpr = (): number => {
    let left = parseTerm();
    while (true) {
      skipWs();
      const ch = cleaned[pos];
      if (ch === '+' || ch === '-') {
        pos++;
        const right = parseTerm();
        left = ch === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };
  const parseTerm = (): number => {
    let left = parsePower();
    while (true) {
      skipWs();
      const ch = cleaned[pos];
      if (ch === '*' && cleaned[pos + 1] !== '*') {
        pos++;
        left *= parsePower();
      } else if (ch === '/') {
        pos++;
        const right = parsePower();
        if (right === 0) throw new Error('Division by zero');
        left /= right;
      } else if (ch === '%') {
        pos++;
        left %= parsePower();
      } else {
        break;
      }
    }
    return left;
  };
  const parsePower = (): number => {
    const base = parseFactor();
    skipWs();
    if (cleaned[pos] === '*' && cleaned[pos + 1] === '*') {
      pos += 2;
      return Math.pow(base, parsePower());
    }
    return base;
  };
  const parseFactor = (): number => {
    skipWs();
    const ch = cleaned[pos];
    if (ch === '+') {
      pos++;
      return parseFactor();
    }
    if (ch === '-') {
      pos++;
      return -parseFactor();
    }
    if (ch === '(') {
      pos++;
      const val = parseExpr();
      skipWs();
      if (cleaned[pos] !== ')') throw new Error('Unmatched parenthesis');
      pos++;
      return val;
    }
    const start = pos;
    while (pos < cleaned.length && /[0-9.]/.test(cleaned[pos])) pos++;
    if (start === pos) throw new Error('Unexpected token');
    const num = Number(cleaned.slice(start, pos));
    if (!Number.isFinite(num)) throw new Error('Invalid number');
    return num;
  };
  try {
    const result = parseExpr();
    skipWs();
    if (pos !== cleaned.length || !Number.isFinite(result)) return null;
    return result;
  } catch {
    return null;
  }
}

async function evaluateCalculateOrConvert(expression: string): Promise<{ summary: string; resultText: string }> {
  const raw = expression.trim();
  const unitMatch = raw.match(/^(-?\d+(?:\.\d+)?)\s*°?\s*([a-zA-Z]+)\s+(?:to|in)\s+°?\s*([a-zA-Z]+)$/i);
  if (unitMatch) {
    const val = Number(unitMatch[1]);
    const from = unitMatch[2].toLowerCase();
    const to = unitMatch[3].toLowerCase();
    const fmt = (n: number) => Number(n.toFixed(4)).toString();

    // Temperature
    const isTemp = (u: string) => ['c', 'celsius', 'f', 'fahrenheit', 'k', 'kelvin'].includes(u);
    if (isTemp(from) && isTemp(to)) {
      const fNorm = from[0];
      const tNorm = to[0];
      const inC = fNorm === 'c' ? val : fNorm === 'f' ? ((val - 32) * 5) / 9 : val - 273.15;
      const out = tNorm === 'c' ? inC : tNorm === 'f' ? (inC * 9) / 5 + 32 : inC + 273.15;
      const text = `${val}°${fNorm.toUpperCase()} = ${fmt(out)}°${tNorm.toUpperCase()}`;
      return { summary: text, resultText: text };
    }

    // Length
    const lengthMeters: Record<string, number> = {
      m: 1, meter: 1, meters: 1,
      km: 1000, kilometer: 1000, kilometers: 1000,
      cm: 0.01, mm: 0.001,
      mi: 1609.344, mile: 1609.344, miles: 1609.344,
      ft: 0.3048, foot: 0.3048, feet: 0.3048,
      in: 0.0254, inch: 0.0254, inches: 0.0254,
      yd: 0.9144, yard: 0.9144, yards: 0.9144,
    };
    if (lengthMeters[from] && lengthMeters[to]) {
      const out = (val * lengthMeters[from]) / lengthMeters[to];
      const text = `${val} ${from} = ${fmt(out)} ${to}`;
      return { summary: text, resultText: text };
    }

    // Weight
    const weightGrams: Record<string, number> = {
      g: 1, gram: 1, grams: 1,
      kg: 1000, kilogram: 1000, kilograms: 1000,
      mg: 0.001,
      lb: 453.59237, lbs: 453.59237, pound: 453.59237, pounds: 453.59237,
      oz: 28.34952, ounce: 28.34952, ounces: 28.34952,
    };
    if (weightGrams[from] && weightGrams[to]) {
      const out = (val * weightGrams[from]) / weightGrams[to];
      const text = `${val} ${from} = ${fmt(out)} ${to}`;
      return { summary: text, resultText: text };
    }

    // Currency live lookup
    if (from.length === 3 && to.length === 3) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 5000);
      try {
        const resp = await fetch(`https://open.er-api.com/v6/latest/${encodeURIComponent(from.toUpperCase())}`, {
          signal: ctrl.signal,
        });
        clearTimeout(t);
        if (resp.ok) {
          const data = (await resp.json()) as { rates?: Record<string, number> };
          const rate = data.rates?.[to.toUpperCase()];
          if (typeof rate === 'number') {
            const out = val * rate;
            const text = `${val} ${from.toUpperCase()} = ${out.toFixed(2)} ${to.toUpperCase()}`;
            return { summary: text, resultText: text };
          }
        }
      } catch {
        clearTimeout(t);
      }
    }
  }

  const mathResult = safeEvalArithmetic(raw);
  if (mathResult !== null) {
    const formatted = Number.isInteger(mathResult) ? String(mathResult) : Number(mathResult.toFixed(6)).toString();
    return { summary: `${raw} = ${formatted}`, resultText: `${raw} = ${formatted}` };
  }

  return { summary: `Calculated "${raw}"`, resultText: raw };
}

async function fetchLiveWebFact(
  query: string
): Promise<{ text: string; citations: Array<{ title: string; uri: string }> }> {
  const citations: Array<{ title: string; uri: string }> = [];
  const snippets: string[] = [];

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const ddgResp = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      { signal: ctrl.signal }
    );
    if (ddgResp.ok) {
      const ddg = (await ddgResp.json()) as {
        AbstractText?: string;
        AbstractURL?: string;
        Heading?: string;
        Answer?: string;
      };
      if (ddg.Answer) snippets.push(ddg.Answer);
      if (ddg.AbstractText) {
        snippets.push(ddg.AbstractText);
        if (ddg.AbstractURL && sanitizeSafeUrl(ddg.AbstractURL)) {
          citations.push({ title: ddg.Heading || query, uri: ddg.AbstractURL });
        }
      }
    }
  } catch {
    // Continue to Wikipedia / LLM fallback
  } finally {
    clearTimeout(timer);
  }

  if (snippets.length === 0) {
    const wikiCtrl = new AbortController();
    const wikiTimer = setTimeout(() => wikiCtrl.abort(), 4500);
    try {
      const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
        query
      )}&srlimit=2&format=json&origin=*`;
      const sResp = await fetch(searchUrl, { signal: wikiCtrl.signal });
      if (sResp.ok) {
        const sData = (await sResp.json()) as {
          query?: { search?: Array<{ title: string; snippet?: string }> };
        };
        const first = sData.query?.search?.[0];
        if (first?.title) {
          const sumResp = await fetch(
            `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(first.title)}`,
            { signal: wikiCtrl.signal }
          );
          if (sumResp.ok) {
            const sumData = (await sumResp.json()) as {
              title?: string;
              extract?: string;
              content_urls?: { desktop?: { page?: string } };
            };
            if (sumData.extract) snippets.push(sumData.extract.slice(0, 600));
            const pageUrl = sumData.content_urls?.desktop?.page;
            if (pageUrl && sanitizeSafeUrl(pageUrl)) {
              citations.push({ title: sumData.title || first.title, uri: pageUrl });
            }
          }
        }
      }
    } catch {
      // Ignore Wikipedia timeout
    } finally {
      clearTimeout(wikiTimer);
    }
  }

  return { text: snippets.join(' ').trim(), citations };
}

function buildContextualSuggestions(
  executedActions: Array<{ tool: string; payload: Record<string, unknown> }>,
  prompt: string
): string[] {
  const tools = new Set(executedActions.map((a) => a.tool));
  const out: string[] = [];
  if (tools.has('get_weather')) {
    out.push('Give me my daily briefing', 'Set a 15 minute walk timer');
  } else if (tools.has('manage_timer_alarm')) {
    out.push('Check active timers', 'Cancel timer');
  } else if (tools.has('organize_files')) {
    out.push('Scan my permitted PC folders', 'Create a summary note from my files');
  } else if (tools.has('manage_notes')) {
    out.push('List my personal notes', 'Give me my daily briefing');
  } else if (tools.has('manage_memory')) {
    out.push('What do you remember about me?', 'Check weather at home');
  } else if (tools.has('update_system_setting')) {
    out.push('Run Deep Focus routine', 'Show device status in terminal');
  } else if (prompt.toLowerCase().includes('briefing')) {
    out.push('Mark all emails read', 'Start Deep Focus routine');
  } else {
    out.push('Give me my daily briefing', 'Check weather', 'Organize my Downloads');
  }
  return out.slice(0, 3);
}

async function generateTextWithAnyProvider(
  systemInstruction: string,
  prompt: string
): Promise<{ text: string; modelUsed: string }> {
  const nvidiaKey = getNvidiaApiKey();
  const groqKey = getGroqApiKey();

  if (nvidiaKey) {
    try {
      const res = await generateWithNvidia({
        nvidiaKey,
        systemInstruction,
        history: [],
        prompt,
        includeTools: false,
      });
      if (res.text) return { text: res.text, modelUsed: res.modelUsed };
    } catch {
      // Fall through to Groq / Gemini
    }
  }
  if (groqKey) {
    try {
      const res = await generateWithGroq({
        groqKey,
        systemInstruction,
        history: [],
        prompt,
        includeTools: false,
      });
      if (res.text) return { text: res.text, modelUsed: res.modelUsed };
    } catch {
      // Fall through to Gemini
    }
  }
  const ai = getAiClient();
  const { response, modelUsed } = await generateWithFallback(ai, {
    contents: prompt,
    systemInstruction,
  });
  return { text: (response.text || '').trim(), modelUsed };
}

const TOSH_TOOLS: FunctionDeclaration[] = [
  {
    name: 'update_system_setting',
    description:
      'Modify OS hardware or display settings on the active PC or Phone device. Requires the "settings" app to be authorized.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        targetDevice: {
          type: Type.STRING,
          description: 'Device to update: "pc" or "phone". Defaults to current active device.',
        },
        brightness: {
          type: Type.NUMBER,
          description: 'Screen brightness level from 15 to 100.',
        },
        volume: {
          type: Type.NUMBER,
          description: 'Master audio volume from 0 to 100.',
        },
        nightShift: {
          type: Type.BOOLEAN,
          description: 'Enable or disable warm Night Shift display filter.',
        },
        darkMode: {
          type: Type.BOOLEAN,
          description: 'True for dark mode, false for light mode.',
        },
        doNotDisturb: {
          type: Type.BOOLEAN,
          description: 'Enable or disable Do Not Disturb focus mode.',
        },
        wifi: {
          type: Type.BOOLEAN,
          description: 'Toggle Wi-Fi radio on or off.',
        },
        bluetooth: {
          type: Type.BOOLEAN,
          description: 'Toggle Bluetooth radio on or off.',
        },
        powerMode: {
          type: Type.STRING,
          description: 'Power profile: "efficiency", "balanced", or "performance".',
        },
        screenLock: {
          type: Type.BOOLEAN,
          description: 'Lock or unlock the active device screen.',
        },
        activeWindow: {
          type: Type.STRING,
          description:
            'Focus a specific app window on the device viewport: "settings", "files", "vision", "terminal", "browser", "calendar", "media", "mail", "notes".',
        },
      },
    },
  },
  {
    name: 'organize_files',
    description:
      'Manipulate device storage: scan, read, open, organize, move, rename, create, edit/modify contents, delete files from the device, or check storage space across permitted folders (Downloads, Desktop, Documents, Media, Projects). Requires the "files" app to be authorized.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description:
            'Operation type: "batch_move", "rename", "create_file", "update_file", "delete", "read_file", "scan_files", "open_file", or "storage_info".',
        },
        operations: {
          type: Type.ARRAY,
          description: 'List of file move/rename operations for batch organization.',
          items: {
            type: Type.OBJECT,
            properties: {
              fileId: { type: Type.STRING, description: 'Exact ID of the file (e.g., f-1).' },
              targetFolder: {
                type: Type.STRING,
                description: 'Destination folder: "Downloads", "Desktop", "Documents", "Media", or "Projects".',
              },
              subPath: {
                type: Type.STRING,
                description: 'Optional subfolder name inside the target folder (e.g., "Invoices", "Installers", "Audio").',
              },
              newName: { type: Type.STRING, description: 'Optional new filename.' },
            },
            required: ['fileId', 'targetFolder'],
          },
        },
        fileName: {
          type: Type.STRING,
          description: 'For "create_file", "update_file", "read_file", "open_file", or "delete": exact filename.',
        },
        fileId: {
          type: Type.STRING,
          description: 'For "read_file", "update_file", "open_file", or "delete": exact fileId.',
        },
        pcPath: {
          type: Type.STRING,
          description: 'Optional full path on PC inside permitted folders.',
        },
        folder: {
          type: Type.STRING,
          description: 'Target folder ("Downloads", "Desktop", "Documents", "Media", "Projects").',
        },
        content: {
          type: Type.STRING,
          description: 'For "create_file" or "update_file": text content to write, append, or use as replacement.',
        },
        findText: {
          type: Type.STRING,
          description: 'For "update_file": optional substring to replace with `content`.',
        },
        append: {
          type: Type.BOOLEAN,
          description: 'For "update_file": true to append `content` instead of replacing entire file.',
        },
        deleteFileId: {
          type: Type.STRING,
          description: 'For "delete": file ID to delete from device storage.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'control_app',
    description:
      'Access and modify content inside TOSH workspace apps (mail, calendar, notes, media, terminal) OR real desktop software on the PC ("pc_app": list open apps, launch/close software, or modify/replace/save content inside an active app window). Requires that appId to be authorized.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        appId: {
          type: Type.STRING,
          description: 'Target app ID: "mail", "calendar", "notes", "media", "terminal", or "pc_app" (for real desktop software).',
        },
        command: {
          type: Type.STRING,
          description:
            'Action to execute. mail: "draft_email" | "send_email" | "edit_draft" | "delete_email" | "mark_all_read"; calendar: "create_event" | "update_event" | "delete_event" | "add_task" | "update_task" | "complete_task" | "delete_task"; notes: "create_note" | "update_note" | "append_note" | "delete_note"; media: "play" | "pause" | "next_track" | "previous_track" | "select_track" | "mute"; terminal: "run_shell"; pc_app: "list_running_apps" | "open_software" | "close_software" | "modify_app_content".',
        },
        to: { type: Type.STRING, description: 'Recipient email address (for mail).' },
        emailId: { type: Type.STRING, description: 'Email ID to edit or delete.' },
        subject: { type: Type.STRING, description: 'Email subject, note title, or event/task title.' },
        body: { type: Type.STRING, description: 'Email body, note content, shell command string, or text content to insert/write inside a desktop app.' },
        time: { type: Type.STRING, description: 'Event time range (e.g., "15:30 – 16:00").' },
        location: { type: Type.STRING, description: 'Event location.' },
        eventId: { type: Type.STRING, description: 'Calendar event ID to update or delete.' },
        taskId: { type: Type.STRING, description: 'Task ID to update, complete, or delete.' },
        noteId: { type: Type.STRING, description: 'Note ID to update or delete.' },
        trackQuery: { type: Type.STRING, description: 'Track title or index to play.' },
        targetApp: { type: Type.STRING, description: 'For "pc_app": software name or window title (e.g. "notepad", "code", "word", "excel", "chrome", "spotify", "calculator").' },
        contentMode: { type: Type.STRING, description: 'For "pc_app" modify_app_content: "replace" (select all & replace) or "append" (paste at cursor).' },
        saveChanges: { type: Type.BOOLEAN, description: 'For "pc_app" modify_app_content: true to also trigger Ctrl+S / Cmd+S after modifying content.' },
      },
      required: ['appId', 'command'],
    },
  },
  {
    name: 'manage_timer_alarm',
    description:
      'Siri-style countdown timers and alarms. Use when the user asks to set, check, or cancel a timer or alarm.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: "set_timer", "set_alarm", "cancel_timer", "list_timers".',
        },
        seconds: { type: Type.NUMBER, description: 'Duration in seconds.' },
        minutes: { type: Type.NUMBER, description: 'Duration in minutes.' },
        hours: { type: Type.NUMBER, description: 'Duration in hours.' },
        alarmTime: { type: Type.STRING, description: '24h or 12h target clock time for alarms (e.g. "07:30", "18:45").' },
        label: { type: Type.STRING, description: 'Label for the timer or alarm (e.g. "Tea", "Standup").' },
        timerId: { type: Type.STRING, description: 'Optional timer ID when canceling.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'get_weather',
    description:
      'Get real-time live weather, temperature, wind, and today forecast for any city or location worldwide.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        location: { type: Type.STRING, description: 'City or region name (e.g. "London", "New York", "Nairobi").' },
      },
      required: ['location'],
    },
  },
  {
    name: 'calculate_or_convert',
    description:
      'Perform exact arithmetic calculations, unit conversions (temp, length, weight), or live currency conversions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        expression: {
          type: Type.STRING,
          description: 'Math expression or conversion, e.g. "(18 * 42) + 15", "72 F to C", "100 USD to EUR", "10 km to miles".',
        },
      },
      required: ['expression'],
    },
  },
  {
    name: 'manage_notes',
    description:
      'Create, append to, list, or delete personal notes and quick lists (requires "notes" app to be authorized).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: "create_note", "append_note", "list_notes", "delete_note".',
        },
        title: { type: Type.STRING, description: 'Note title.' },
        content: { type: Type.STRING, description: 'Note text content or item to append.' },
        noteId: { type: Type.STRING, description: 'Optional note ID.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'launch_shortcut_action',
    description:
      'Siri-style communications & quick launcher: place a phone call, prepare an SMS or WhatsApp message, search/open Maps directions, open a website URL, or launch a desktop/phone app.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: "open_url", "maps_directions", "maps_search", "call_phone", "send_sms", "send_whatsapp", "open_app".',
        },
        target: {
          type: Type.STRING,
          description: 'Phone number, address/place name, https:// URL, or app name ("calculator", "notepad", "settings", "browser", "files", "terminal", "mail", "calendar", "media").',
        },
        message: {
          type: Type.STRING,
          description: 'Optional message body for SMS or WhatsApp.',
        },
      },
      required: ['action', 'target'],
    },
  },
  {
    name: 'web_research',
    description:
      'Perform live web research using Google Search grounding when the user asks about current facts, documentation, news, or external data. Requires the "browser" app to be authorized.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: {
          type: Type.STRING,
          description: 'Clear search query to execute.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'manage_memory',
    description:
      'Store or remove personal user memory (home city, preferred units, contacts/numbers, nicknames, personal preferences) so TOSH remembers them across conversations.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: "remember", "forget", "list".',
        },
        key: {
          type: Type.STRING,
          description: 'Short label for the memory (e.g., "Home City", "Sarah Phone", "Preferred Units").',
        },
        value: {
          type: Type.STRING,
          description: 'The fact or value to remember.',
        },
        category: {
          type: Type.STRING,
          description: 'Category: "preference", "contact", "location", or "fact".',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'manage_routines',
    description:
      'Create a reusable multi-step automation routine or run an existing saved routine by name (e.g. "Deep Focus", "Wind Down").',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: "create_routine", "run_routine".',
        },
        name: {
          type: Type.STRING,
          description: 'Routine name (e.g. "Morning Start").',
        },
        description: {
          type: Type.STRING,
          description: 'Brief 1-line summary of what the routine does.',
        },
        prompt: {
          type: Type.STRING,
          description: 'Multi-step TOSH command prompt executed when the routine triggers.',
        },
      },
      required: ['action', 'name'],
    },
  },
  {
    name: 'manage_contacts',
    description:
      'Add, update, delete, or list phone contacts with name, phone number, relation/nickname, email, or favorite status.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: "add", "update", "delete", "list".',
        },
        contactId: {
          type: Type.STRING,
          description: 'Optional existing contact id to update or delete.',
        },
        name: {
          type: Type.STRING,
          description: 'Contact display name or nickname (e.g., "Alex Mercer", "Mom", "Dr. Patel").',
        },
        phone: {
          type: Type.STRING,
          description: 'Phone number including country/area code (e.g., "+1 555 0148").',
        },
        relation: {
          type: Type.STRING,
          description: 'Optional role or relation label (e.g., "Family", "Work", "Doctor").',
        },
        email: {
          type: Type.STRING,
          description: 'Optional email address.',
        },
        favorite: {
          type: Type.BOOLEAN,
          description: 'Whether to mark the contact as a favorite speed-dial.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'request_app_authorization',
    description:
      'Call this if the user wants to perform an operation on an app that is currently NOT authorized (authorized: false).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        appId: {
          type: Type.STRING,
          description: 'The unauthorized appId required ("mail", "settings", "files", "vision", "terminal", "browser", "calendar", "media", "notes", "phone").',
        },
        reason: {
          type: Type.STRING,
          description: 'Concise explanation of why TOSH needs access to this app.',
        },
      },
      required: ['appId', 'reason'],
    },
  },
];

interface AppPayloadItem {
  id: string;
  name: string;
  authorized: boolean;
}

interface CommandRequestBody {
  prompt: string;
  history?: Array<{ role: 'user' | 'tosh'; text: string }>;
  deviceTarget?: 'pc' | 'phone';
  systemState?: Record<string, unknown>;
  files?: Array<{
    id: string;
    name: string;
    folder: string;
    subPath?: string;
    category: string;
    sizeBytes: number;
    previewText?: string;
    source?: string;
    pcPath?: string;
  }>;
  apps?: AppPayloadItem[];
  contacts?: Array<{
    id: string;
    name: string;
    phone: string;
    relation?: string;
    email?: string;
    favorite?: boolean;
  }>;
  appContext?: Record<string, unknown>;
  userMemory?: Array<{ key: string; value: string; category: string }>;
  replyStyle?: 'concise' | 'detailed';
  deviceTelemetry?: Record<string, unknown>;
  pcBridgeConnected?: boolean;
  pairId?: string;
  bridgeToken?: string;
  allowedPcFolders?: string[];
  runningApps?: Array<{ processName: string; title: string }>;
  voiceConfidence?: number;
  screenFrame?: string;
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    const nvidiaConfigured = Boolean(getNvidiaApiKey());
    const groqConfigured = Boolean(getGroqApiKey());
    const geminiConfigured = Boolean(process.env.GEMINI_API_KEY);
    res.json({
      ok: true,
      service: 'tosh-core',
      provider: nvidiaConfigured ? 'nvidia' : groqConfigured ? 'groq' : 'gemini',
      nvidiaConfigured,
      groqConfigured,
      geminiConfigured,
      ...(lastNvidiaDiagnostic ? { lastNvidiaDiagnostic } : {}),
    });
  });

  app.post('/api/tosh/command', async (req, res) => {
    try {
      const body = req.body as CommandRequestBody;
      const prompt = (body.prompt || '').trim();
      if (!prompt && !body.screenFrame) {
        res.status(400).json({ error: 'A voice or text command is required.' });
        return;
      }

      const clarityCheck = detectUnclearCommand(
        prompt,
        Boolean(body.screenFrame),
        body.voiceConfidence
      );
      if (clarityCheck.unclear) {
        res.json({
          replyText: clarityCheck.reason,
          executedActions: [],
          authorizationRequests: [],
          citations: [],
          actionLinks: [],
          needsClarification: true,
          suggestions: ['Show device status', 'Scan permitted folders', 'Give me my daily briefing'],
          modelUsed: 'clarity-guard',
        });
        return;
      }

      const nvidiaKey = getNvidiaApiKey();
      const groqKey = getGroqApiKey();
      const deviceTarget = body.deviceTarget === 'phone' ? 'phone' : 'pc';
      const apps = Array.isArray(body.apps) ? body.apps : [];
      const appMap = new Map<string, AppPayloadItem>(apps.map((a) => [a.id, a]));

      // Verify bridge connection using BOTH client state and live server bridge session
      const auth = extractBridgeAuth(req);
      const explicitPairId = String(body.pairId || auth.pairId || '').trim();
      const explicitToken = String(body.bridgeToken || auth.token || '').trim();
      const serverSession = getOrHydrateBridgeSession(explicitPairId, explicitToken);
      const serverBridgeStatus = serverSession ? buildBridgeStatusPayload(serverSession) : null;
      const pcBridgeConnected = Boolean(body.pcBridgeConnected) || Boolean(serverBridgeStatus?.connected);

      const allowedPcFolders =
        Array.isArray(body.allowedPcFolders) && body.allowedPcFolders.length > 0
          ? body.allowedPcFolders
          : serverBridgeStatus?.allowedFolders || [];
      const runningApps = (
        Array.isArray(body.runningApps) && body.runningApps.length > 0
          ? body.runningApps
          : serverBridgeStatus?.runningApps || []
      ).slice(0, 25);

      const filesAuthorized = appMap.get('files')?.authorized ?? true;
      const visibleFiles = filesAuthorized
        ? (body.files || []).slice(0, 80).map((f) => ({
            id: f.id,
            name: f.name,
            folder: f.folder,
            subPath: f.subPath,
            category: f.category,
            sizeBytes: f.sizeBytes,
            source: f.source,
            ...(f.previewText ? { previewText: String(f.previewText).slice(0, 600) } : {}),
          }))
        : [];

      const userMemory = Array.isArray(body.userMemory) ? body.userMemory.slice(0, 30) : [];
      const contacts = Array.isArray(body.contacts) ? body.contacts.slice(0, 120) : [];
      const replyStyle = body.replyStyle === 'detailed' ? 'detailed' : 'concise';

      const systemInstruction = [
        'You are TOSH (never refer to yourself as Siri), a calm, hyper-capable, precision-engineered personal AI OS operator and voice assistant managing the user’s PC and Phone in real time.',
        'Style: direct, warm-professional, intelligent, zero sci-fi clichés. Act like an executive chief of staff with full Siri-grade personal intelligence.',
        `Active target device: ${deviceTarget.toUpperCase()}. Local server time: ${new Date().toLocaleString()}.`,
        `Current OS state (${deviceTarget}): ${JSON.stringify(body.systemState || {})}`,
        pcBridgeConnected
          ? `PC Companion Bridge: CONNECTED & ONLINE (Permitted PC folders: ${allowedPcFolders.join(', ') || 'Default Sandbox'}; Currently tracked open windows: ${JSON.stringify(runningApps)}). You CAN launch, close, or edit desktop software on the PC right now using control_app(appId: "pc_app", ...). Do NOT check currently open windows to decide if an app is installed — open_software launches any installed app directly.`
          : 'PC Companion Bridge: DISCONNECTED (Desktop software on the physical PC and local PC-only files cannot be operated live until the user launches the PC Companion Agent in Settings).',
        ...(body.deviceTelemetry
          ? [
              `Synchronized Live Telemetry (Battery %, Battery Life/Charging, Wi-Fi/Cellular/Bluetooth/Bridge/Server Connections, Live Clock & Timezone): ${JSON.stringify(
                body.deviceTelemetry
              )}`,
            ]
          : []),
        `User Personal Memory (use automatically for names, home city weather, phone numbers, preferences): ${JSON.stringify(userMemory)}`,
        `Phone Contacts Directory (${contacts.length} contacts): ${JSON.stringify(contacts)}`,
        `App Authorization Matrix: ${JSON.stringify(apps.map((a) => ({ id: a.id, name: a.name, authorized: a.authorized })))}`,
        filesAuthorized
          ? `Permitted Files (${visibleFiles.length} items, including mounted local & synced PC files): ${JSON.stringify(visibleFiles)}`
          : 'Files access is currently RESTRICTED (authorized: false). Call request_app_authorization("files", ...) if the user asks to inspect/modify files.',
        `Live App Context (emails, events, tasks, notes, timers, media, saved routines): ${JSON.stringify(body.appContext || {})}`,
        'RULES:',
        '1. When the user asks to change settings (brightness, volume, night shift, dark/light mode, DND, Wi-Fi, Bluetooth, power mode, lock screen), read/scan/open/create/edit/delete files from device storage or check storage space (`organize_files`), control or edit content inside apps (`mail`, `calendar`, `notes`, `media`, `terminal`) OR real PC desktop software (`control_app` with `appId: "pc_app"`, commands `list_running_apps`, `open_software`, `close_software`, `modify_app_content`), manage phone contacts (`manage_contacts`), place phone calls / SMS / WhatsApp to contacts by name or number (`launch_shortcut_action`), set timers/alarms, check live weather, do math/unit/currency conversions, manage notes, remember personal facts/contacts (`manage_memory`), build/run routines (`manage_routines`), or launch Maps/URLs/apps, ALWAYS call the corresponding function tools.',
        '2. NEVER pretend to execute an action for an app whose `authorized` flag is `false`. If an app is unauthorized, call `request_app_authorization` and clearly tell the user you paused pending their authorization.',
        '3. If a screen image frame is attached, inspect the visual contents carefully and answer or act directly based on what you see on screen.',
        '4. When the user asks to read, edit, open, or delete a file in storage, match ONLY exact existing items (`id`, `name`, `pcPath`) from `Permitted Files` and call `organize_files`. If the requested file is NOT in `Permitted Files`, ALWAYS reply in clear text stating the exact file name was not found in permitted storage (suggesting close matches if present) — never claim it succeeded and never return an empty reply.',
        '5. When organizing a messy folder like Downloads, inspect the exact `fileId`s and group them logically into Documents, Media, Projects, or subPaths using `organize_files` with `action: "batch_move"`.',
        '6. When asked to launch/open, close, or modify an external desktop application (e.g. Chrome, Word, Excel, Notepad, VS Code, Calculator, Spotify, Edge, Paint, etc.): if PC Companion Bridge is CONNECTED & ONLINE, ALWAYS call `control_app` with `appId: "pc_app"` and `command: "open_software"` (or `close_software` / `modify_app_content`). Only report that the PC Bridge is offline if `PC Companion Bridge: DISCONNECTED`.',
        '7. When the user asks to call, text, or WhatsApp someone on a phone, match their name or relation against `Phone Contacts Directory` (or `User Personal Memory`) and call `launch_shortcut_action` with `call_phone`, `send_sms`, or `send_whatsapp`. If they have no saved phone number, tell the user honestly.',
        '8. HONESTY & REPEAT CLARITY: NEVER say "Completed the requested operations" or invent fake success when a file/app/contact does not exist, a command is vague or cut off, or the bridge is disconnected. Explain plainly what was not found or ask the user to repeat clearly.',
        `9. Response length preference: ${replyStyle === 'detailed' ? 'provide thorough explanations and helpful context (3-6 sentences)' : 'keep final spoken/displayed responses crisp (1-3 sentences unless summarizing a file, screen, weather, or search result)'}.`,
      ].join('\n');

      const executedActions: Array<{
        id: string;
        tool: string;
        appId: string;
        summary: string;
        status?: 'executed' | 'failed' | 'queued';
        reason?: string;
        payload: Record<string, unknown>;
        timestamp: string;
      }> = [];
      const authorizationRequests: Array<{
        id: string;
        appId: string;
        appName: string;
        reason: string;
        pendingPrompt: string;
      }> = [];
      const citations: Array<{ title: string; uri: string }> = [];
      const actionLinks: Array<{ label: string; url: string; kind: 'maps' | 'call' | 'sms' | 'whatsapp' | 'web' | 'mail' }> = [];
      const webSummaries: string[] = [];
      let needsClarification = false;

      let modelUsed = '';
      let calls: NormalizedToolCall[] = [];
      let finalText = '';

      let usedOpenAICompat = false;
      const upstreamErrors: string[] = [];

      if (nvidiaKey) {
        try {
          const nvidiaResult = await generateWithNvidia({
            nvidiaKey,
            systemInstruction,
            history: body.history || [],
            prompt,
            screenFrame: body.screenFrame,
            includeTools: true,
          });
          modelUsed = nvidiaResult.modelUsed;
          calls = nvidiaResult.calls;
          finalText = nvidiaResult.text;
          usedOpenAICompat = true;
          lastNvidiaDiagnostic = { ok: true, model: modelUsed, at: new Date().toISOString() };
        } catch (nvidiaErr) {
          const nvidiaErrMsg = redactSecrets(extractReadableError(nvidiaErr));
          lastNvidiaDiagnostic = { ok: false, error: nvidiaErrMsg.slice(0, 300), at: new Date().toISOString() };
          upstreamErrors.push(`NVIDIA NIM: ${nvidiaErrMsg}`);
          if (!groqKey && !process.env.GEMINI_API_KEY) {
            throw nvidiaErr;
          }
          console.warn('[TOSH] NVIDIA NIM request failed, trying fallback:', nvidiaErrMsg.slice(0, 140));
        }
      }

      if (!usedOpenAICompat && groqKey) {
        try {
          const groqResult = await generateWithGroq({
            groqKey,
            systemInstruction,
            history: body.history || [],
            prompt,
            screenFrame: body.screenFrame,
            includeTools: true,
          });
          modelUsed = groqResult.modelUsed;
          calls = groqResult.calls;
          finalText = groqResult.text;
          usedOpenAICompat = true;
        } catch (groqErr) {
          const groqErrMsg = extractReadableError(groqErr);
          upstreamErrors.push(`Groq: ${groqErrMsg}`);
          if (!process.env.GEMINI_API_KEY) {
            throw new Error(upstreamErrors.join(' | '));
          }
          console.warn('[TOSH] Groq request failed, falling back to Gemini:', groqErrMsg.slice(0, 140));
        }
      }

      if (!usedOpenAICompat) {
        const ai = getAiClient();
        const recentHistory = (body.history || []).slice(-6).map((h) => ({
          role: h.role === 'tosh' ? ('model' as const) : ('user' as const),
          parts: [{ text: h.text }],
        }));

        const userParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
        if (body.screenFrame) {
          const cleanedBase64 = body.screenFrame.replace(/^data:image\/\w+;base64,/, '');
          userParts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: cleanedBase64,
            },
          });
        }
        userParts.push({
          text: prompt || 'Analyze the attached screen frame and tell me what you observe.',
        });

        const contents: Array<{ role: 'user' | 'model'; parts: unknown[] }> = [
          ...recentHistory,
          { role: 'user', parts: userParts },
        ];

        try {
          const geminiResult = await generateWithFallback(ai, {
            contents,
            systemInstruction,
            tools: [{ functionDeclarations: TOSH_TOOLS }],
          });
          modelUsed = geminiResult.modelUsed;
          calls = (geminiResult.response.functionCalls || []).map((c) => ({
            name: c.name || 'unknown',
            args: (c.args || {}) as Record<string, unknown>,
          }));
          finalText = (geminiResult.response.text || '').trim();
        } catch (geminiErr) {
          if (upstreamErrors.length > 0) {
            upstreamErrors.push(`Gemini: ${extractReadableError(geminiErr)}`);
            throw new Error(upstreamErrors.join(' | '));
          }
          throw geminiErr;
        }
      }

      if (calls.length > 0) {
        for (const call of calls) {
          const callName = call.name;
          const args = call.args;
          const now = new Date().toLocaleTimeString([], {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          });

          let requiredAppId = 'settings';
          if (callName === 'update_system_setting') requiredAppId = 'settings';
          else if (callName === 'organize_files') requiredAppId = 'files';
          else if (callName === 'web_research') requiredAppId = 'browser';
          else if (callName === 'manage_notes') requiredAppId = 'notes';
          else if (callName === 'manage_timer_alarm') requiredAppId = 'notes';
          else if (callName === 'get_weather') requiredAppId = 'browser';
          else if (callName === 'calculate_or_convert') requiredAppId = 'settings';
          else if (callName === 'launch_shortcut_action') {
            const actType = String(args.action || '');
            requiredAppId = ['call_phone', 'send_sms', 'send_whatsapp'].includes(actType) ? 'phone' : 'browser';
          }
          else if (callName === 'manage_contacts') requiredAppId = 'phone';
          else if (callName === 'manage_memory') requiredAppId = 'settings';
          else if (callName === 'manage_routines') requiredAppId = 'settings';
          else if (callName === 'control_app') requiredAppId = String(args.appId || 'terminal');
          else if (callName === 'request_app_authorization') {
            const reqAppId = String(args.appId || 'mail');
            const appInfo = appMap.get(reqAppId);
            authorizationRequests.push({
              id: `auth-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              appId: reqAppId,
              appName: appInfo?.name || reqAppId,
              reason: String(
                args.reason || `TOSH needs permission to access ${appInfo?.name || reqAppId}.`
              ),
              pendingPrompt: prompt,
            });
            continue;
          }

          const appInfo = appMap.get(requiredAppId);
          const isAuthorized = appInfo ? appInfo.authorized : true;

          if (!isAuthorized) {
            authorizationRequests.push({
              id: `auth-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              appId: requiredAppId,
              appName: appInfo?.name || requiredAppId,
              reason: `Authorization required for ${appInfo?.name || requiredAppId} to run "${callName}".`,
              pendingPrompt: prompt,
            });
            continue;
          }

          if (callName === 'get_weather') {
            const loc = String(args.location || 'New York');
            const wx = await fetchLiveWeather(loc);
            webSummaries.push(wx.report);
            executedActions.push({
              id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              tool: callName,
              appId: 'browser',
              summary: wx.summary,
              payload: { location: loc, report: wx.report },
              timestamp: now,
            });
            continue;
          }

          if (callName === 'calculate_or_convert') {
            const expr = String(args.expression || prompt);
            const calc = await evaluateCalculateOrConvert(expr);
            webSummaries.push(calc.resultText);
            executedActions.push({
              id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              tool: callName,
              appId: 'settings',
              summary: calc.summary,
              payload: { expression: expr, result: calc.resultText },
              timestamp: now,
            });
            continue;
          }

          if (callName === 'launch_shortcut_action') {
            const actType = String(args.action || 'open_app');
            const target = String(args.target || '').trim();
            const message = String(args.message || '').trim();
            let generatedUrl: string | null = null;
            let linkKind: 'maps' | 'call' | 'sms' | 'whatsapp' | 'web' | 'mail' = 'web';
            let label = `Open ${target}`;

            const resolveContactTarget = (rawTarget: string) => {
              const q = rawTarget.trim().toLowerCase();
              const directDigits = rawTarget.replace(/[^\d+]/g, '');
              if (directDigits.length >= 3 && /^[\d+\s().-]+$/.test(rawTarget.trim())) {
                const byPhone = contacts.find((c) => c.phone.replace(/[^\d+]/g, '') === directDigits);
                return {
                  name: byPhone?.name || rawTarget.trim(),
                  phone: byPhone?.phone || rawTarget.trim(),
                  digits: directDigits,
                  contactId: byPhone?.id,
                };
              }
              const byContact =
                contacts.find((c) => c.name.toLowerCase() === q || (c.relation && c.relation.toLowerCase() === q)) ||
                contacts.find((c) => c.name.toLowerCase().includes(q) || (c.relation && c.relation.toLowerCase().includes(q)));
              if (byContact) {
                return {
                  name: byContact.name,
                  phone: byContact.phone,
                  digits: byContact.phone.replace(/[^\d+]/g, ''),
                  contactId: byContact.id,
                };
              }
              const byMemory = userMemory.find(
                (m) => m.key.toLowerCase().includes(q) || (m.category === 'contact' && m.value.toLowerCase().includes(q))
              );
              if (byMemory) {
                const memDigits = byMemory.value.replace(/[^\d+]/g, '');
                if (memDigits.length >= 3) {
                  return { name: byMemory.key, phone: byMemory.value, digits: memDigits };
                }
              }
              return { name: rawTarget.trim(), phone: '', digits: directDigits };
            };

            let resolvedContact: { name: string; phone: string; digits: string; contactId?: string } | null = null;

            if (actType === 'open_url') {
              const candidate = /^https?:\/\//i.test(target) ? target : `https://${target}`;
              generatedUrl = sanitizeSafeUrl(candidate);
              linkKind = 'web';
              label = `Open ${target}`;
            } else if (actType === 'maps_directions') {
              generatedUrl = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(target)}`;
              linkKind = 'maps';
              label = `Directions to ${target}`;
            } else if (actType === 'maps_search') {
              generatedUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(target)}`;
              linkKind = 'maps';
              label = `Map: ${target}`;
            } else if (actType === 'call_phone') {
              resolvedContact = resolveContactTarget(target);
              if (resolvedContact.digits) {
                generatedUrl = sanitizeSafeUrl(`tel:${resolvedContact.digits}`);
              } else {
                webSummaries.push(`No phone number saved for "${target}". Ask the user for their number or save them in Contacts.`);
              }
              linkKind = 'call';
              label = resolvedContact.phone
                ? `Call ${resolvedContact.name} (${resolvedContact.phone})`
                : `Call ${target}`;
            } else if (actType === 'send_sms') {
              resolvedContact = resolveContactTarget(target);
              if (resolvedContact.digits) {
                generatedUrl = sanitizeSafeUrl(
                  `sms:${resolvedContact.digits}${message ? `?body=${encodeURIComponent(message)}` : ''}`
                );
              } else {
                webSummaries.push(`No phone number saved for "${target}".`);
              }
              linkKind = 'sms';
              label = `Text ${resolvedContact.name || target}`;
            } else if (actType === 'send_whatsapp') {
              resolvedContact = resolveContactTarget(target);
              const waDigits = resolvedContact.digits.replace(/[^\d]/g, '');
              if (waDigits) {
                generatedUrl = sanitizeSafeUrl(
                  `https://wa.me/${waDigits}${message ? `?text=${encodeURIComponent(message)}` : ''}`
                );
              } else {
                webSummaries.push(`No phone number saved for "${target}".`);
              }
              linkKind = 'whatsapp';
              label = `WhatsApp ${resolvedContact.name || target}`;
            }

            if (generatedUrl) {
              actionLinks.push({ label, url: generatedUrl, kind: linkKind });
            }

            const isCommsAction = ['call_phone', 'send_sms', 'send_whatsapp'].includes(actType);
            let shortcutStatus: 'executed' | 'failed' | 'queued' = 'executed';
            let shortcutReason: string | undefined;
            let shortcutSummary = generatedUrl ? label : isCommsAction ? `Phone number not found for "${target}"` : `Launch ${target}`;

            if (isCommsAction && !generatedUrl) {
              shortcutStatus = 'failed';
              shortcutReason = `No phone number saved for "${target}".`;
            } else if (actType === 'open_app') {
              const lowerTarget = target.toLowerCase();
              const workspaceIds = new Set([
                'settings',
                'files',
                'vision',
                'terminal',
                'browser',
                'calendar',
                'media',
                'mail',
                'notes',
                'phone',
                'pc_app',
              ]);
              if (!target) {
                shortcutStatus = 'failed';
                shortcutSummary = 'No app name specified';
                shortcutReason = 'Specify which app you would like me to open.';
                webSummaries.push(shortcutReason);
              } else if (!workspaceIds.has(lowerTarget)) {
                const wantsPcTarget =
                  String(args.targetDevice || '').toLowerCase() === 'pc' ||
                  /\b(pc|computer|laptop|desktop|windows|mac)\b/i.test(prompt);
                if (deviceTarget === 'phone' && !wantsPcTarget) {
                  shortcutStatus = 'failed';
                  shortcutSummary = `App "${target}" was not found on Phone`;
                  shortcutReason = `I couldn't find "${target}" in your Phone apps.`;
                  webSummaries.push(shortcutReason);
                } else if (!pcBridgeConnected) {
                  shortcutStatus = 'failed';
                  shortcutSummary = `PC Bridge offline — cannot open "${target}"`;
                  shortcutReason = `I couldn't open "${target}" because the PC Companion Agent is not connected. Open Settings to connect it.`;
                  webSummaries.push(shortcutReason);
                } else {
                  // Normalize external PC app launches directly to pc_app/open_software so both v4.x and current agents execute reliably
                  executedActions.push({
                    id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    tool: 'control_app',
                    appId: 'pc_app',
                    summary: `Sent open request for ${target} on PC`,
                    status: 'queued',
                    payload: {
                      appId: 'pc_app',
                      command: 'open_software',
                      targetApp: target,
                      targetDevice: 'pc',
                    },
                    timestamp: now,
                  });
                  continue;
                }
              }
            }

            executedActions.push({
              id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              tool: callName,
              appId: isCommsAction ? 'phone' : 'browser',
              summary: shortcutSummary,
              status: shortcutStatus,
              ...(shortcutReason ? { reason: shortcutReason } : {}),
              payload: {
                action: actType,
                target,
                ...(resolvedContact ? {
                  contactId: resolvedContact.contactId,
                  contactName: resolvedContact.name,
                  phone: resolvedContact.phone || resolvedContact.digits,
                } : {}),
                message,
                url: generatedUrl || undefined,
                targetDevice: isCommsAction ? 'phone' : deviceTarget,
              },
              timestamp: now,
            });
            continue;
          }

          if (callName === 'manage_contacts') {
            const cAction = String(args.action || 'list');
            const cName = String(args.name || '').trim();
            const cPhone = String(args.phone || '').trim();
            let summary = 'Listed contacts';
            if (cAction === 'add') {
              summary = `Added contact ${cName} (${cPhone})`;
            } else if (cAction === 'update') {
              summary = `Updated contact ${cName}`;
            } else if (cAction === 'delete') {
              summary = `Removed contact ${cName || String(args.contactId || '')}`;
            } else {
              summary = `Checked ${contacts.length} contact(s)`;
              if (contacts.length > 0) {
                webSummaries.push(
                  `Saved contacts: ${contacts.map((c) => `${c.name} (${c.phone})`).join(', ')}`
                );
              }
            }
            executedActions.push({
              id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              tool: callName,
              appId: 'phone',
              summary,
              payload: {
                action: cAction,
                contactId: args.contactId,
                name: cName,
                phone: cPhone,
                relation: args.relation,
                email: args.email,
                favorite: args.favorite,
                targetDevice: 'phone',
              },
              timestamp: now,
            });
            continue;
          }

          if (callName === 'web_research') {
            const query = String(args.query || prompt);
            let researched = false;
            if (process.env.GEMINI_API_KEY) {
              try {
                const ai = getAiClient();
                const { response: searchResp } = await generateWithFallback(ai, {
                  contents: query,
                  tools: [{ googleSearch: {} }],
                });
                const chunks = searchResp.candidates?.[0]?.groundingMetadata?.groundingChunks as
                  | Array<{ web?: { uri?: string; title?: string } }>
                  | undefined;
                if (Array.isArray(chunks)) {
                  for (const chunk of chunks) {
                    if (chunk.web?.uri) {
                      citations.push({
                        title: chunk.web.title || chunk.web.uri,
                        uri: chunk.web.uri,
                      });
                    }
                  }
                }
                if (searchResp.text) {
                  webSummaries.push(searchResp.text.trim());
                  researched = true;
                }
              } catch {
                // Fall back to Groq concise answer if Gemini search grounding is unavailable
              }
            }
            if (!researched) {
              const liveFact = await fetchLiveWebFact(query);
              if (liveFact.citations.length > 0) {
                for (const c of liveFact.citations) citations.push(c);
              }
              if (nvidiaKey || groqKey) {
                const groundingContext = liveFact.text
                  ? `\n\nLive web reference:\n${liveFact.text}`
                  : '';
                const synthesisPrompt = `${query}${groundingContext}`;
                try {
                  if (nvidiaKey) {
                    const fallbackResearch = await generateWithNvidia({
                      nvidiaKey,
                      systemInstruction:
                        'Provide a concise, accurate factual briefing answering the user query in 2-4 sentences. Ground your answer in any live web reference provided.',
                      history: [],
                      prompt: synthesisPrompt,
                      includeTools: false,
                    });
                    if (fallbackResearch.text) {
                      webSummaries.push(fallbackResearch.text);
                      researched = true;
                    }
                  }
                } catch {
                  // Fall back to Groq if available
                }
                if (!researched && groqKey) {
                  const fallbackResearch = await generateWithGroq({
                    groqKey,
                    systemInstruction:
                      'Provide a concise, accurate factual briefing answering the user query in 2-4 sentences. Ground your answer in any live web reference provided.',
                    history: [],
                    prompt: synthesisPrompt,
                    includeTools: false,
                  });
                  if (fallbackResearch.text) {
                    webSummaries.push(fallbackResearch.text);
                    researched = true;
                  }
                }
              }
              if (!researched && liveFact.text) {
                webSummaries.push(liveFact.text);
              }
            }
            executedActions.push({
              id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              tool: callName,
              appId: 'browser',
              summary: `Researched "${query}"`,
              payload: { query },
              timestamp: now,
            });
            continue;
          }

          let resolvedPayload: Record<string, unknown> = { ...args, targetDevice: args.targetDevice || deviceTarget };
          let summary = `Executed ${callName}`;
          let actionStatus: 'executed' | 'failed' | 'queued' = 'executed';
          let actionReason: string | undefined;

          if (callName === 'update_system_setting') {
            const changes: string[] = [];
            if (typeof args.brightness === 'number') changes.push(`brightness to ${args.brightness}%`);
            if (typeof args.volume === 'number') changes.push(`volume to ${args.volume}%`);
            if (typeof args.nightShift === 'boolean') changes.push(`Night Shift ${args.nightShift ? 'on' : 'off'}`);
            if (typeof args.darkMode === 'boolean') changes.push(`${args.darkMode ? 'dark' : 'light'} mode`);
            if (typeof args.doNotDisturb === 'boolean') changes.push(`Do Not Disturb ${args.doNotDisturb ? 'on' : 'off'}`);
            if (typeof args.wifi === 'boolean') changes.push(`Wi-Fi ${args.wifi ? 'on' : 'off'}`);
            if (typeof args.bluetooth === 'boolean') changes.push(`Bluetooth ${args.bluetooth ? 'on' : 'off'}`);
            if (typeof args.screenLock === 'boolean') changes.push(`screen ${args.screenLock ? 'locked' : 'unlocked'}`);
            if (typeof args.powerMode === 'string') changes.push(`${args.powerMode} power mode`);
            if (typeof args.activeWindow === 'string') changes.push(`opened ${args.activeWindow}`);
            const targetLabel = String(args.targetDevice || deviceTarget).toUpperCase();
            if (changes.length === 0) {
              actionStatus = 'failed';
              actionReason = 'No recognizable setting value was provided. Please repeat which setting you want to change.';
              summary = 'No setting specified';
              webSummaries.push(actionReason);
            } else {
              summary = `Set ${changes.join(', ')} on ${targetLabel}`;
            }
          } else if (callName === 'organize_files') {
            const ops = Array.isArray(args.operations) ? args.operations : [];
            const rawTargetName = String(args.fileName || args.fileId || args.deleteFileId || args.pcPath || '').trim();
            const lookupKey = String(args.fileId || args.deleteFileId || args.fileName || '').trim().toLowerCase();
            const stripExt = (n: string) => n.toLowerCase().replace(/\.[a-z0-9]+$/i, '');
            const allFiles = body.files || [];
            let match = allFiles.find(
              (f) =>
                (args.fileId && f.id === args.fileId) ||
                (args.deleteFileId && f.id === args.deleteFileId) ||
                (args.pcPath && f.pcPath === args.pcPath) ||
                (lookupKey && f.name.toLowerCase() === lookupKey)
            );
            if (!match && lookupKey) {
              const noExtMatches = allFiles.filter((f) => stripExt(f.name) === stripExt(lookupKey));
              if (noExtMatches.length === 1) {
                match = noExtMatches[0];
              }
            }
            if (match) {
              resolvedPayload = {
                ...resolvedPayload,
                fileId: match.id,
                fileName: match.name,
                ...(args.action === 'delete' ? { deleteFileId: match.id } : {}),
                ...(match.pcPath ? { pcPath: match.pcPath } : {}),
              };
            }

            const fileAct = String(args.action || '');
            const requiresExistingFile = ['read_file', 'open_file', 'delete', 'update_file'].includes(fileAct);
            if (requiresExistingFile && !match) {
              actionStatus = 'failed';
              const closest = findClosestFileMatches(rawTargetName, allFiles);
              const closestHint = closest.length > 0 ? ` Closest matches: ${closest.join(', ')}.` : '';
              const bridgeHint =
                !pcBridgeConnected && deviceTarget === 'pc'
                  ? ' Your PC Companion Bridge is also offline, so only browser/virtual files are visible.'
                  : '';
              actionReason = rawTargetName
                ? `File "${rawTargetName}" was not found in your permitted storage.${closestHint}${bridgeHint}`
                : 'No filename was specified. Please repeat the exact file name.';
              summary = rawTargetName ? `File not found: ${rawTargetName}` : 'No file specified';
              webSummaries.push(actionReason);
            } else if (match?.source === 'pc' && !pcBridgeConnected && ['delete', 'update_file', 'open_file'].includes(fileAct)) {
              actionStatus = 'failed';
              actionReason = `Cannot ${fileAct.replace('_', ' ')} PC file "${match.name}" because the PC Companion Bridge is disconnected.`;
              summary = `PC Bridge offline — ${match.name} unchanged`;
              webSummaries.push(actionReason);
            } else if (fileAct === 'read_file') {
              summary = `Read file ${match!.name}`;
              if (match?.previewText) {
                webSummaries.push(`${match.name}:\n${match.previewText.slice(0, 600)}`);
              }
            } else if (fileAct === 'scan_files') {
              if (deviceTarget === 'pc' && !pcBridgeConnected) {
                actionStatus = 'failed';
                actionReason = 'PC Companion Bridge is not connected — connect it in Settings to scan your PC folders.';
                summary = 'PC Bridge offline — scan skipped';
                webSummaries.push(actionReason);
              } else {
                summary = pcBridgeConnected ? 'Scanning permitted PC folders' : 'Scanned permitted storage';
              }
            } else if (fileAct === 'storage_info') {
              summary = 'Checked device storage usage';
            } else if (fileAct === 'open_file') {
              summary = `Opened ${match!.name}`;
            } else if (fileAct === 'delete') {
              summary = match!.source === 'pc' ? `Sent delete request for ${match!.name}` : `Deleted ${match!.name} from storage`;
              if (match!.source === 'pc') actionStatus = 'queued';
            } else if (fileAct === 'update_file') {
              summary = `Modified contents of ${match!.name}`;
            } else if (fileAct === 'batch_move' || fileAct === 'rename') {
              const validCount = ops.filter((op: { fileId?: string }) =>
                allFiles.some((f) => f.id === op?.fileId)
              ).length;
              if (validCount === 0) {
                actionStatus = 'failed';
                actionReason = 'No matching files were found in permitted storage to organize.';
                summary = 'No matching files found';
                webSummaries.push(actionReason);
              } else {
                summary = `Organized ${validCount} file${validCount === 1 ? '' : 's'}`;
              }
            } else if (fileAct === 'create_file') {
              if (!String(args.fileName || '').trim()) {
                actionStatus = 'failed';
                actionReason = 'No file name was given for creating a file. Please repeat the file name.';
                summary = 'Missing file name';
                webSummaries.push(actionReason);
              } else {
                summary = `Created ${String(args.fileName)}`;
              }
            } else {
              actionStatus = 'failed';
              actionReason = `Unsupported file operation "${fileAct}".`;
              summary = actionReason;
              webSummaries.push(actionReason);
            }
          } else if (callName === 'manage_timer_alarm') {
            const act = String(args.action || 'set_timer');
            const label = String(args.label || (act === 'set_alarm' ? 'Alarm' : 'Timer'));
            if (act === 'set_timer') {
              const totalSec =
                (Number(args.hours || 0) * 3600) +
                (Number(args.minutes || 0) * 60) +
                Number(args.seconds || 0);
              if (totalSec <= 0) {
                actionStatus = 'failed';
                actionReason = 'Please specify a timer duration, like 5 minutes or 30 seconds.';
                summary = 'Missing timer duration';
                webSummaries.push(actionReason);
              } else {
                const mins = Math.round(totalSec / 60);
                summary = `Set timer "${label}" for ${totalSec >= 60 ? `${mins}m` : `${totalSec}s`}`;
              }
            } else if (act === 'set_alarm') {
              summary = `Set alarm "${label}" for ${String(args.alarmTime || '07:00')}`;
            } else if (act === 'cancel_timer') {
              summary = `Canceled timer${args.label ? ` "${label}"` : ''}`;
            } else {
              summary = 'Listed active timers & alarms';
            }
          } else if (callName === 'manage_notes') {
            const act = String(args.action || 'create_note');
            summary =
              act === 'create_note'
                ? `Created note "${String(args.title || 'Note')}"`
                : act === 'append_note'
                ? `Updated note "${String(args.title || 'Quick Reminders')}"`
                : act === 'delete_note'
                ? `Deleted note`
                : 'Listed personal notes';
          } else if (callName === 'manage_memory') {
            const act = String(args.action || 'remember');
            if (act === 'remember') {
              summary = `Remembered ${String(args.key || 'preference')}: ${String(args.value || '')}`;
            } else if (act === 'forget') {
              summary = `Removed memory "${String(args.key || '')}"`;
            } else {
              summary = 'Reviewed personal memory';
            }
          } else if (callName === 'manage_routines') {
            const act = String(args.action || 'run_routine');
            summary =
              act === 'create_routine'
                ? `Created routine "${String(args.name || 'Custom Routine')}"`
                : `Triggered routine "${String(args.name || 'Routine')}"`;
          } else if (callName === 'control_app') {
            if (requiredAppId === 'pc_app') {
              const target = String(args.targetApp || '').trim();
              const cmdName = String(args.command || '');
              if (!pcBridgeConnected) {
                actionStatus = 'failed';
                actionReason = `PC Companion Bridge is offline, so I couldn't run "${cmdName.replace(/_/g, ' ')}"${target ? ` on ${target}` : ''}. Open Settings to start the Windows Launcher.`;
                summary = `PC Bridge offline${target ? `: ${target}` : ''}`;
                webSummaries.push(actionReason);
              } else if (['open_software', 'close_software', 'modify_app_content'].includes(cmdName) && !target) {
                actionStatus = 'failed';
                actionReason = 'No desktop app name was specified. Please repeat which app you want to control.';
                summary = 'No desktop app specified';
                webSummaries.push(actionReason);
              } else if (cmdName === 'modify_app_content') {
                actionStatus = 'queued';
                summary = `Sent content edit to ${target} on PC`;
              } else if (cmdName === 'open_software') {
                actionStatus = 'queued';
                summary = `Sent open request for ${target} on PC`;
              } else if (cmdName === 'close_software') {
                actionStatus = 'queued';
                summary = `Sent close request for ${target} on PC`;
              } else if (cmdName === 'list_running_apps') {
                actionStatus = 'queued';
                summary = 'Requested running desktop software list from PC';
              } else {
                actionStatus = 'failed';
                actionReason = `Unsupported PC command "${cmdName}".`;
                summary = actionReason;
                webSummaries.push(actionReason);
              }
            } else {
              summary = `${appInfo?.name || requiredAppId}: ${String(args.command)}`;
            }
          }

          executedActions.push({
            id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            tool: callName,
            appId: requiredAppId,
            summary,
            status: actionStatus,
            ...(actionReason ? { reason: actionReason } : {}),
            payload: resolvedPayload,
            timestamp: now,
          });
        }

        const hasFailedAction = executedActions.some((a) => a.status === 'failed');
        const hasQueuedPcAction = executedActions.some((a) => a.status === 'queued');

        if (hasFailedAction) {
          // Always surface honest failure reasons rather than trusting optimistic LLM text
          finalText = buildActionSummary(executedActions, authorizationRequests, webSummaries);
        } else if (hasQueuedPcAction && !finalText) {
          finalText = buildActionSummary(executedActions, authorizationRequests, webSummaries);
        } else if (!finalText) {
          finalText = buildActionSummary(executedActions, authorizationRequests, webSummaries);
        }
      }

      if (!finalText) {
        const namedFileMatch = prompt.match(
          /\b(?:delete|remove|erase|open|read|edit|modify|rename|move)\s+(?:the\s+file\s+)?(["'][^"']+["']|[^\s,!?]+\.[a-z0-9]{1,8})/i
        );
        if (namedFileMatch?.[1]) {
          const cleanName = namedFileMatch[1].replace(/^["']|["']$/g, '').trim();
          const allFiles = body.files || [];
          const found = allFiles.find((f) => f.name.toLowerCase() === cleanName.toLowerCase());
          if (!found) {
            const closest = findClosestFileMatches(cleanName, allFiles);
            const closestHint = closest.length > 0 ? ` Closest matches: ${closest.join(', ')}.` : '';
            finalText = `File "${cleanName}" was not found in your permitted storage.${closestHint}`;
          }
        }
      }

      if (!finalText) {
        needsClarification = true;
        finalText =
          "I didn't catch a clear action from that — could you repeat what you'd like me to do?";
      }

      if (serverSession && pcBridgeConnected && executedActions.length > 0) {
        enqueueBridgeActions(serverSession, executedActions);
      }

      res.json({
        replyText: finalText,
        executedActions,
        authorizationRequests,
        citations: citations.slice(0, 5),
        actionLinks,
        needsClarification,
        suggestions: buildContextualSuggestions(executedActions, prompt),
        modelUsed,
      });
    } catch (err) {
      const message = extractReadableError(err) || 'Failed to process command with Gemini.';
      const lower = message.toLowerCase();
      const isOverloaded =
        lower.includes('high demand') ||
        lower.includes('unavailable') ||
        lower.includes('503') ||
        lower.includes('overloaded');
      // Return 500 (never 502/503/504/403) so reverse-proxy error_page interception does not replace JSON with HTML.
      res.status(500).json({
        error: isOverloaded
          ? 'Upstream AI servers are experiencing temporary high demand. Verify your NVIDIA_API_KEY / TOSH secret in Settings > Secrets, or click Retry in a moment.'
          : message,
        upstreamUnavailable: isOverloaded,
      });
    }
  });

  app.post('/api/tosh/transcribe', async (req, res) => {
    try {
      const { audioBase64, mimeType } = req.body as { audioBase64?: string; mimeType?: string };
      if (!audioBase64) {
        res.status(400).json({ error: 'Audio payload is required.' });
        return;
      }

      const cleaned = audioBase64.replace(/^data:[^;]+;base64,/, '');
      const groqKey = getGroqApiKey();

      if (groqKey) {
        const audioBuffer = Buffer.from(cleaned, 'base64');
        const form = new FormData();
        const ext = (mimeType || 'audio/webm').includes('mp4') ? 'm4a' : 'webm';
        form.append('file', new Blob([audioBuffer], { type: mimeType || 'audio/webm' }), `audio.${ext}`);
        form.append('model', 'whisper-large-v3-turbo');

        const resp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${groqKey}` },
          body: form,
        });
        const data = (await resp.json()) as { text?: string; error?: { message?: string } };
        if (!resp.ok) {
          throw new Error(data.error?.message || `Groq transcription error (${resp.status})`);
        }
        res.json({ transcript: (data.text || '').trim() });
        return;
      }

      const ai = getAiClient();
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: mimeType || 'audio/webm',
                data: cleaned,
              },
            },
            { text: 'Transcribe the spoken command accurately. Return only the transcribed words.' },
          ],
        },
      });

      res.json({ transcript: (response.text || '').trim() });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Audio transcription failed.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/tosh/speak', async (req, res) => {
    try {
      const { text, voiceName } = req.body as { text?: string; voiceName?: string };
      const cleanText = (text || '').trim();
      if (!cleanText) {
        res.status(400).json({ error: 'Text is required for speech output.' });
        return;
      }

      const ai = getTtsClient();
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: 'Calm, articulate, composed personal AI system operator',
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voiceName || 'Charon',
              },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(500).json({ error: 'Speech model returned no audio data.' });
        return;
      }

      res.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Speech synthesis failed.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/tosh/briefing', async (req, res) => {
    try {
      const body = req.body as {
        city?: string;
        ownerName?: string;
        unreadEmails?: Array<{ from: string; subject: string; preview: string }>;
        events?: Array<{ title: string; time: string; location: string }>;
        openTasks?: Array<{ title: string; priority?: string }>;
        notes?: Array<{ title: string; content: string }>;
        userMemory?: Array<{ key: string; value: string }>;
      };

      const cityFromMemory = (body.userMemory || []).find((m) =>
        /city|location|home/i.test(m.key)
      )?.value;
      const city = (body.city || cityFromMemory || 'London').trim();
      const ownerFromMemory = (body.userMemory || []).find((m) =>
        /name|call me/i.test(m.key)
      )?.value;
      const owner = (body.ownerName || ownerFromMemory || 'there').trim();

      let weatherSummary = 'Weather data unavailable';
      try {
        const wx = await fetchLiveWeather(city);
        weatherSummary = wx.report;
      } catch {
        // Weather optional
      }

      const unread = Array.isArray(body.unreadEmails) ? body.unreadEmails : [];
      const events = Array.isArray(body.events) ? body.events : [];
      const openTasks = Array.isArray(body.openTasks) ? body.openTasks : [];
      const notes = Array.isArray(body.notes) ? body.notes : [];

      const systemInstruction = [
        'You are TOSH, a calm personal AI chief of staff generating a crisp executive daily briefing.',
        'Return strictly valid JSON (no markdown fences) with keys:',
        '- "headline": short 4-8 word greeting + focus headline',
        '- "spokenSummary": 3-4 natural spoken sentences covering weather, top schedule/emails, and priority tasks (never mention Siri).',
        '- "priorities": array of 2-4 crisp bullet strings.',
      ].join('\n');

      const prompt = JSON.stringify({
        owner,
        localTime: new Date().toLocaleString(),
        weatherSummary,
        unreadEmails: unread.slice(0, 5),
        upcomingEvents: events.slice(0, 5),
        openTasks: openTasks.slice(0, 6),
        notes: notes.slice(0, 3),
      });

      const { text, modelUsed } = await generateTextWithAnyProvider(systemInstruction, prompt);
      const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      let parsed: { headline?: string; spokenSummary?: string; priorities?: string[] } = {};
      try {
        parsed = JSON.parse(cleaned) as typeof parsed;
      } catch {
        parsed = {
          headline: `Daily Briefing for ${owner}`,
          spokenSummary: text || `${weatherSummary}. You have ${unread.length} unread emails and ${openTasks.length} open tasks.`,
          priorities: openTasks.slice(0, 3).map((t) => t.title),
        };
      }

      res.json({
        headline: parsed.headline || `Daily Briefing · ${city}`,
        spokenSummary: parsed.spokenSummary || weatherSummary,
        weatherSummary,
        priorities: Array.isArray(parsed.priorities) ? parsed.priorities.slice(0, 4) : [],
        generatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        modelUsed,
      });
    } catch (err) {
      const message = extractReadableError(err) || 'Failed to generate daily briefing.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/tosh/ai-assist', async (req, res) => {
    try {
      const body = req.body as {
        mode: 'summarize' | 'extract_tasks' | 'draft_reply' | 'rewrite';
        title?: string;
        sender?: string;
        content: string;
        instruction?: string;
      };

      const content = (body.content || '').trim();
      if (!content) {
        res.status(400).json({ error: 'Content is required for AI assist.' });
        return;
      }

      const mode = body.mode || 'summarize';
      if (mode === 'extract_tasks') {
        const systemInstruction = [
          'Extract concrete, actionable to-do items from the provided text.',
          'Return strictly valid JSON (no markdown fences) with:',
          '- "summary": 1-sentence overview',
          '- "tasks": array of 1 to 5 concise action item strings.',
        ].join('\n');
        const { text, modelUsed } = await generateTextWithAnyProvider(
          systemInstruction,
          `Title: ${body.title || 'Item'}\n\n${content.slice(0, 6000)}`
        );
        const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
        let parsed: { summary?: string; tasks?: string[] } = {};
        try {
          parsed = JSON.parse(cleaned) as typeof parsed;
        } catch {
          parsed = {
            summary: text,
            tasks: text
              .split('\n')
              .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
              .filter(Boolean)
              .slice(0, 4),
          };
        }
        res.json({
          resultText: parsed.summary || 'Extracted action items.',
          extractedTasks: Array.isArray(parsed.tasks) ? parsed.tasks.slice(0, 5) : [],
          modelUsed,
        });
        return;
      }

      if (mode === 'draft_reply') {
        const systemInstruction =
          'Draft a concise, polite, ready-to-send email reply for the user. Return strictly valid JSON with "subject" and "replyBody".';
        const { text, modelUsed } = await generateTextWithAnyProvider(
          systemInstruction,
          `From: ${body.sender || 'Sender'}\nSubject: ${body.title || 'Email'}\nMessage: ${content.slice(0, 4000)}\nInstruction: ${body.instruction || 'Confirm receipt and reply clearly.'}`
        );
        const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
        let parsed: { subject?: string; replyBody?: string } = {};
        try {
          parsed = JSON.parse(cleaned) as typeof parsed;
        } catch {
          parsed = {
            subject: `Re: ${body.title || 'Follow-up'}`,
            replyBody: text,
          };
        }
        res.json({
          subject: parsed.subject || `Re: ${body.title || 'Follow-up'}`,
          resultText: parsed.replyBody || text,
          modelUsed,
        });
        return;
      }

      const systemInstruction =
        mode === 'rewrite'
          ? 'Polish and improve clarity of the provided text cleanly. Return only the improved text.'
          : 'Summarize the key takeaways from the provided document or notes in 2-4 crisp sentences or bullets.';
      const { text, modelUsed } = await generateTextWithAnyProvider(
        systemInstruction,
        `Title: ${body.title || 'Document'}\n\n${content.slice(0, 6000)}`
      );
      res.json({ resultText: text, modelUsed });
    } catch (err) {
      const message = extractReadableError(err) || 'AI assist failed.';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/tosh/routine-builder', async (req, res) => {
    try {
      const goal = String(req.body?.goal || '').trim();
      if (!goal) {
        res.status(400).json({ error: 'Describe what you want the routine to do.' });
        return;
      }
      const systemInstruction = [
        'Turn the user request into a reusable multi-step TOSH automation routine.',
        'Return strictly valid JSON (no markdown fences) with:',
        '- "name": short 2-3 word title (e.g. "Morning Boost")',
        '- "description": crisp 1-line summary (under 75 chars)',
        '- "prompt": clear multi-step natural-language command string that TOSH can execute cleanly.',
      ].join('\n');
      const { text, modelUsed } = await generateTextWithAnyProvider(systemInstruction, goal);
      const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      let parsed: { name?: string; description?: string; prompt?: string } = {};
      try {
        parsed = JSON.parse(cleaned) as typeof parsed;
      } catch {
        parsed = {
          name: goal.split(/\s+/).slice(0, 3).join(' '),
          description: goal.slice(0, 72),
          prompt: goal,
        };
      }
      res.json({
        name: parsed.name || 'Custom Routine',
        description: parsed.description || goal.slice(0, 75),
        prompt: parsed.prompt || goal,
        modelUsed,
      });
    } catch (err) {
      const message = extractReadableError(err) || 'Failed to build routine.';
      res.status(500).json({ error: message });
    }
  });

  // ---------------------------------------------------------------------------
  // TOSH Native Device Bridge (PC Companion Agent Pairing & Queue)
  // ---------------------------------------------------------------------------
  interface BridgeQueuedAction {
    id: string;
    tool: string;
    appId: string;
    summary: string;
    payload: Record<string, unknown>;
    createdAt: number;
  }

  interface BridgeSession {
    pairId: string;
    token: string;
    createdAt: number;
    lastSeen: number;
    agentPlatform?: string;
    agentHostname?: string;
    allowedFolders?: string[];
    pcFiles?: Array<{
      id: string;
      name: string;
      folder: string;
      subPath?: string;
      category: string;
      sizeBytes: number;
      modifiedAt: string;
      previewText?: string;
      source: 'pc';
      pcPath: string;
    }>;
    storageInfo?: {
      freeBytes: number;
      totalBytes: number;
      usedByAllowedBytes: number;
      fileCount: number;
      updatedAt: string;
    };
    runningApps?: Array<{
      processName: string;
      title: string;
    }>;
    hostTelemetry?: Record<string, unknown>;
    queue: BridgeQueuedAction[];
    enqueuedIds?: Set<string>;
    recentExecutions: Array<{
      id: string;
      summary: string;
      ok: boolean;
      at: string;
      output?: string;
      data?: Record<string, unknown>;
    }>;
  }

  const bridgeSessions = new Map<string, BridgeSession>();
  const revokedPairIds = new Set<string>();
  const bridgeSigningSecretInput =
    sanitizeSecret(process.env.TOSH_BRIDGE_SECRET) ||
    getNvidiaApiKey() ||
    getGroqApiKey() ||
    sanitizeSecret(process.env.GEMINI_API_KEY);
  const BRIDGE_SIGNING_KEY = bridgeSigningSecretInput
    ? crypto.createHash('sha256').update(`tosh-bridge-v1:${bridgeSigningSecretInput}`).digest()
    : crypto.randomBytes(32);

  const ALLOWED_BRIDGE_TOOLS = new Set([
    'update_system_setting',
    'organize_files',
    'control_app',
    'manage_notes',
    'launch_shortcut_action',
  ]);

  function createSignedBridgeToken(pairId: string): string {
    const nonce = crypto.randomBytes(12).toString('hex');
    const sig = crypto
      .createHmac('sha256', BRIDGE_SIGNING_KEY)
      .update(`${pairId}:${nonce}`)
      .digest('hex')
      .slice(0, 32);
    return `v1_${nonce}_${sig}`;
  }

  function verifySignedBridgeToken(pairId: string, token: string): boolean {
    if (!/^pc-[a-f0-9]{8,16}$/.test(pairId)) return false;
    const match = /^v1_([a-f0-9]{24})_([a-f0-9]{32})$/.exec(token);
    if (!match) return false;
    const [, nonce, providedSig] = match;
    const expectedSig = crypto
      .createHmac('sha256', BRIDGE_SIGNING_KEY)
      .update(`${pairId}:${nonce}`)
      .digest('hex')
      .slice(0, 32);
    const a = Buffer.from(expectedSig, 'utf8');
    const b = Buffer.from(providedSig, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function pruneBridgeSessions() {
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const [id, sess] of bridgeSessions.entries()) {
      const lastActivity = sess.lastSeen || sess.createdAt;
      if (lastActivity < cutoff) bridgeSessions.delete(id);
    }
    if (bridgeSessions.size > 200) {
      const oldest = Array.from(bridgeSessions.keys()).slice(0, bridgeSessions.size - 200);
      for (const id of oldest) bridgeSessions.delete(id);
    }
  }

  function tokensMatch(expected: string, provided: string | undefined): boolean {
    if (!provided) return false;
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(provided, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  function isHttpsRequest(req: express.Request): boolean {
    const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    return req.secure || fwdProto === 'https';
  }

  function setBridgeCookie(res: express.Response, req: express.Request, pairId: string, token: string) {
    const val = encodeURIComponent(`${pairId}.${token}`);
    const parts = [`tosh_bridge_auth=${val}`, 'Path=/', 'HttpOnly', 'Max-Age=31536000'];
    if (isHttpsRequest(req)) {
      parts.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      parts.push('SameSite=Lax');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function clearBridgeCookie(res: express.Response, req: express.Request) {
    const parts = ['tosh_bridge_auth=', 'Path=/', 'HttpOnly', 'Max-Age=0'];
    if (isHttpsRequest(req)) {
      parts.push('Secure', 'SameSite=None', 'Partitioned');
    } else {
      parts.push('SameSite=Lax');
    }
    res.setHeader('Set-Cookie', parts.join('; '));
  }

  function parseCookieValue(req: express.Request, cookieName: string): string | undefined {
    const rawCookie = String(req.headers.cookie || '');
    if (!rawCookie) return undefined;
    for (const pair of rawCookie.split(';')) {
      const idx = pair.indexOf('=');
      if (idx <= 0) continue;
      const k = pair.slice(0, idx).trim();
      if (k === cookieName) {
        try {
          return decodeURIComponent(pair.slice(idx + 1).trim());
        } catch {
          return pair.slice(idx + 1).trim();
        }
      }
    }
    return undefined;
  }

  function hasValidOriginOrCustomHeader(req: express.Request): boolean {
    if (req.method === 'GET' || req.method === 'HEAD') return true;
    const xrw = String(req.headers['x-requested-with'] || '').trim();
    if (xrw === 'TOSH-App') return true;
    const origin = String(req.headers.origin || '').trim();
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (origin && expectedHost) {
      try {
        return new URL(origin).host.toLowerCase() === expectedHost;
      } catch {
        return false;
      }
    }
    return false;
  }

  function extractBridgeAuth(req: express.Request): { pairId: string; token: string; viaCookie: boolean } {
    const pairId = String(req.query.pairId || req.body?.pairId || req.headers['x-bridge-pair'] || '').trim();
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerToken = String(req.headers['x-bridge-token'] || '');
    const explicitToken = bearer || headerToken;
    if (pairId && explicitToken) {
      return { pairId, token: explicitToken, viaCookie: false };
    }
    const cookieVal = parseCookieValue(req, 'tosh_bridge_auth');
    if (cookieVal) {
      const dotIdx = cookieVal.indexOf('.');
      if (dotIdx > 0) {
        const cookiePairId = cookieVal.slice(0, dotIdx).trim();
        const cookieToken = cookieVal.slice(dotIdx + 1).trim();
        if ((!pairId || pairId === cookiePairId) && cookieToken && hasValidOriginOrCustomHeader(req)) {
          return { pairId: cookiePairId, token: cookieToken, viaCookie: true };
        }
      }
    }
    return { pairId, token: '', viaCookie: false };
  }

  function getOrHydrateBridgeSession(pairId: string, token: string): BridgeSession | null {
    if (!pairId || !token || revokedPairIds.has(pairId)) return null;
    const existing = bridgeSessions.get(pairId);
    if (existing) {
      return tokensMatch(existing.token, token) ? existing : null;
    }
    if (!verifySignedBridgeToken(pairId, token)) {
      return null;
    }
    pruneBridgeSessions();
    const rehydrated: BridgeSession = {
      pairId,
      token,
      createdAt: Date.now(),
      lastSeen: 0,
      queue: [],
      recentExecutions: [],
    };
    bridgeSessions.set(pairId, rehydrated);
    return rehydrated;
  }

  function buildBridgeStatusPayload(session: BridgeSession) {
    const connected = session.lastSeen > 0 && Date.now() - session.lastSeen < 45000;
    return {
      connected,
      lastSeen: session.lastSeen ? new Date(session.lastSeen).toISOString() : undefined,
      agentPlatform: session.agentPlatform,
      agentHostname: session.agentHostname,
      allowedFolders: session.allowedFolders || [],
      pcFiles: session.pcFiles || [],
      storageInfo: session.storageInfo,
      runningApps: session.runningApps || [],
      hostTelemetry: session.hostTelemetry,
      pendingCount: session.queue.length,
      recentExecutions: session.recentExecutions,
    };
  }

  app.post('/api/bridge/pair', (req, res) => {
    pruneBridgeSessions();
    const pairId = `pc-${crypto.randomBytes(4).toString('hex')}`;
    const token = createSignedBridgeToken(pairId);
    const now = Date.now();
    bridgeSessions.set(pairId, {
      pairId,
      token,
      createdAt: now,
      lastSeen: 0,
      queue: [],
      recentExecutions: [],
    });
    setBridgeCookie(res, req, pairId, token);
    res.json({ pairId, token });
  });

  app.get('/api/bridge/session', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = getOrHydrateBridgeSession(pairId, token);
    if (!session) {
      res.json({ paired: false });
      return;
    }
    res.json({
      paired: true,
      pairId: session.pairId,
      status: buildBridgeStatusPayload(session),
    });
  });

  app.get('/api/bridge/launcher.cmd', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = getOrHydrateBridgeSession(pairId, token);
    if (!session) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    const proto = isHttpsRequest(req) ? 'https' : 'http';
    const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000').split(',')[0].trim();
    const fallbackOrigin = `${proto}://${reqHost}`;
    const rawServer = String(req.query.server || fallbackOrigin);
    let cleanServer = fallbackOrigin;
    try {
      const parsed = new URL(rawServer);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        cleanServer = parsed.origin;
      }
    } catch {
      cleanServer = fallbackOrigin;
    }
    const cleanPair = session.pairId.replace(/[^a-zA-Z0-9_-]/g, '');
    const cleanToken = session.token.replace(/[^a-zA-Z0-9_.-]/g, '');
    const cleanAllow = String(req.query.allow || 'downloads,documents,desktop')
      .split(',')
      .map((s) => s.trim().toLowerCase().replace(/[^a-z]/g, ''))
      .filter((s) => ['downloads', 'documents', 'desktop', 'pictures', 'media', 'music', 'videos'].includes(s))
      .join(',');

    const argList = [
      `(([char]34)+$env:TOSH_AGENT_PATH+([char]34))`,
      `'--server=${cleanServer}'`,
      `'--pair=${cleanPair}'`,
      `'--token=${cleanToken}'`,
      ...(cleanAllow ? [`'--allow=${cleanAllow}'`] : []),
    ].join(', ');

    const cmdContent = [
      '@echo off',
      'cd /d "%~dp0"',
      'where node >nul 2>nul',
      'if errorlevel 1 (',
      '  echo Node.js was not found. Please install Node.js 22+ from https://nodejs.org',
      '  pause',
      '  exit /b 1',
      ')',
      'set "TOSH_AGENT_PATH=%~dp0tosh-pc-agent.mjs"',
      'if exist "%USERPROFILE%\\Downloads\\tosh-pc-agent*.mjs" for /f "delims=" %%F in (\'dir /b /a-d /o-d "%USERPROFILE%\\Downloads\\tosh-pc-agent*.mjs"\') do (set "TOSH_AGENT_PATH=%USERPROFILE%\\Downloads\\%%F" & goto :found_agent)',
      'if not exist "%TOSH_AGENT_PATH%" if exist "%USERPROFILE%\\Desktop\\tosh-pc-agent.mjs" set "TOSH_AGENT_PATH=%USERPROFILE%\\Desktop\\tosh-pc-agent.mjs"',
      'if not exist "%TOSH_AGENT_PATH%" if exist "%USERPROFILE%\\Documents\\tosh-pc-agent.mjs" set "TOSH_AGENT_PATH=%USERPROFILE%\\Documents\\tosh-pc-agent.mjs"',
      ':found_agent',
      'if not exist "%TOSH_AGENT_PATH%" (',
      '  echo Put tosh-pc-agent.mjs in this folder or your Downloads folder first ^(Step 1^).',
      '  pause',
      '  exit /b 1',
      ')',
      `powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "Start-Process -WindowStyle Hidden -FilePath 'node' -ArgumentList @(${argList})"`,
      '',
    ].join('\r\n');

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tosh-agent-launcher.cmd"');
    res.send(cmdContent);
  });

  app.post('/api/bridge/unpair', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = getOrHydrateBridgeSession(pairId, token);
    if (!session) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    bridgeSessions.delete(pairId);
    revokedPairIds.add(pairId);
    if (revokedPairIds.size > 500) {
      const oldest = revokedPairIds.values().next().value;
      if (oldest) revokedPairIds.delete(oldest);
    }
    clearBridgeCookie(res, req);
    res.json({ ok: true });
  });

  app.get('/api/bridge/status', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = getOrHydrateBridgeSession(pairId, token);
    if (!session) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    res.json(buildBridgeStatusPayload(session));
  });

  function enqueueBridgeActions(session: BridgeSession, rawActions: unknown[]): number {
    if (!session.enqueuedIds) {
      session.enqueuedIds = new Set<string>();
    }
    let queued = 0;
    for (const raw of rawActions) {
      if (!raw || typeof raw !== 'object') continue;
      const a = raw as Record<string, unknown>;
      if (a.status === 'failed') continue;
      const tool = String(a.tool || '');
      if (!ALLOWED_BRIDGE_TOOLS.has(tool)) continue;
      const payload = (a.payload && typeof a.payload === 'object' ? a.payload : {}) as Record<string, unknown>;
      if (payload.targetDevice === 'phone') continue;
      const actionId = String(a.id || `br-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
      if (session.enqueuedIds.has(actionId)) continue;
      session.enqueuedIds.add(actionId);
      while (session.enqueuedIds.size > 150) {
        const oldest = session.enqueuedIds.values().next().value;
        if (!oldest) break;
        session.enqueuedIds.delete(oldest);
      }
      session.queue.push({
        id: actionId,
        tool,
        appId: String(a.appId || 'settings'),
        summary: String(a.summary || tool),
        payload,
        createdAt: Date.now(),
      });
      queued++;
    }
    if (session.queue.length > 30) {
      session.queue = session.queue.slice(-30);
    }
    return queued;
  }

  app.post('/api/bridge/enqueue', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = getOrHydrateBridgeSession(pairId, token);
    if (!session) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    const actions = Array.isArray(req.body?.actions) ? req.body.actions : [];
    const queued = enqueueBridgeActions(session, actions);
    res.json({ queued });
  });

  const handleBridgePoll = (req: express.Request, res: express.Response) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = getOrHydrateBridgeSession(pairId, token);
    if (!session) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    session.lastSeen = Date.now();
    const rawPlatform = req.body?.platform ?? req.query.platform;
    if (typeof rawPlatform === 'string') {
      session.agentPlatform = rawPlatform.slice(0, 32);
    }
    const rawHostname = req.body?.hostname ?? req.query.hostname;
    if (typeof rawHostname === 'string') {
      session.agentHostname = rawHostname.slice(0, 64);
    }
    const rawFolders = req.body?.folders ?? req.query.folders;
    if (typeof rawFolders === 'string' && rawFolders.trim()) {
      session.allowedFolders = rawFolders
        .split('|')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
    }
    if (req.body?.telemetry && typeof req.body.telemetry === 'object') {
      session.hostTelemetry = req.body.telemetry as Record<string, unknown>;
    }
    const batch = session.queue.splice(0, 10);
    res.json({ actions: batch });
  };

  app.get('/api/bridge/poll', handleBridgePoll);
  app.post('/api/bridge/poll', handleBridgePoll);

  app.post('/api/bridge/ack', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = getOrHydrateBridgeSession(pairId, token);
    if (!session) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    session.lastSeen = Date.now();
    if (req.body?.telemetry && typeof req.body.telemetry === 'object') {
      session.hostTelemetry = {
        ...(session.hostTelemetry || {}),
        ...(req.body.telemetry as Record<string, unknown>),
      };
    }
    const results = Array.isArray(req.body?.results) ? req.body.results : [];
    const nowLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    for (const r of results) {
      if (!r || typeof r !== 'object') continue;
      const item = r as Record<string, unknown>;
      const dataObj =
        item.data && typeof item.data === 'object' ? (item.data as Record<string, unknown>) : undefined;
      if (dataObj?.type === 'files_list' && Array.isArray(dataObj.files)) {
        session.pcFiles = dataObj.files as BridgeSession['pcFiles'];
        if (dataObj.storageInfo && typeof dataObj.storageInfo === 'object') {
          session.storageInfo = dataObj.storageInfo as BridgeSession['storageInfo'];
        }
      } else if (dataObj?.type === 'storage_info' && dataObj.storageInfo && typeof dataObj.storageInfo === 'object') {
        session.storageInfo = dataObj.storageInfo as BridgeSession['storageInfo'];
      } else if (dataObj?.type === 'running_apps' && Array.isArray(dataObj.apps)) {
        session.runningApps = dataObj.apps as BridgeSession['runningApps'];
      }
      session.recentExecutions.unshift({
        id: String(item.id || Date.now()),
        summary: String(item.summary || 'Action completed'),
        ok: Boolean(item.ok),
        at: nowLabel,
        ...(typeof item.output === 'string' && item.output ? { output: item.output.slice(0, 4000) } : {}),
        ...(dataObj ? { data: dataObj } : {}),
      });
    }
    session.recentExecutions = session.recentExecutions.slice(0, 15);
    res.json({ ok: true });
  });

  app.get('/api/bridge/agent.mjs', (_req, res) => {
    const agentScript = `#!/usr/bin/env node
// TOSH PC Companion Agent v4.0 (Windows / macOS / Linux)
// Run: node tosh-pc-agent.mjs --server="https://..." --pair="pc-..." --token="..." --allow="downloads,documents,desktop"
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function parseArgs() {
  const args = {};
  for (const raw of process.argv.slice(2)) {
    const eq = raw.indexOf('=');
    if (raw.startsWith('--') && eq > 2) {
      args[raw.slice(2, eq)] = raw.slice(eq + 1);
    }
  }
  const home = os.homedir();
  const sandboxDir = path.resolve(args.sandbox || process.env.TOSH_SANDBOX_DIR || path.join(home, 'Downloads', 'TOSH-Workspace'));
  const allowAliasMap = {
    downloads: path.join(home, 'Downloads'),
    documents: path.join(home, 'Documents'),
    desktop: path.join(home, 'Desktop'),
    pictures: path.join(home, 'Pictures'),
    media: path.join(home, 'Pictures'),
    music: path.join(home, 'Music'),
    videos: path.join(home, 'Videos'),
  };
  const rootSet = new Set([sandboxDir]);
  const allowRaw = String(args.allow || process.env.TOSH_ALLOW_FOLDERS || '');
  for (const item of allowRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)) {
    if (Object.hasOwn(allowAliasMap, item)) {
      rootSet.add(path.resolve(allowAliasMap[item]));
    }
  }
  const customRaw = String(args.folders || process.env.TOSH_ALLOWED_FOLDERS || '');
  for (const item of customRaw.split(',').map((s) => s.trim()).filter(Boolean)) {
    rootSet.add(path.resolve(item));
  }
  return {
    server: (args.server || process.env.TOSH_SERVER_URL || 'http://localhost:3000').replace(/\\/$/, ''),
    pairId: args.pair || process.env.TOSH_PAIR_ID || '',
    token: args.token || process.env.TOSH_BRIDGE_TOKEN || '',
    sandboxDir,
    allowedRoots: Array.from(rootSet),
  };
}

const cfg = parseArgs();
if (!cfg.pairId || !cfg.token) {
  console.error('Missing --pair or --token. Copy the exact command from TOSH > Settings > Native Device Bridge.');
  process.exit(1);
}

const platform = os.platform();
const hostname = os.hostname();

function isInsideRoot(candidatePath, rootDir) {
  const resolved = path.resolve(candidatePath);
  const root = path.resolve(rootDir);
  return resolved === root || resolved.startsWith(root + path.sep);
}

async function resolveInsideAllowed(targetPath) {
  const candidate = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(cfg.sandboxDir, targetPath);
  const matchingRoot = cfg.allowedRoots.find((r) => isInsideRoot(candidate, r));
  if (!matchingRoot) {
    throw new Error('Blocked path outside permitted TOSH folders.');
  }
  try {
    const realRoot = await fs.realpath(matchingRoot);
    const parent = path.dirname(candidate);
    const realParent = await fs.realpath(parent).catch(() => null);
    if (realParent && !isInsideRoot(realParent, realRoot)) {
      throw new Error('Blocked symlink traversal outside permitted folders.');
    }
  } catch (err) {
    if (err && err.message && err.message.startsWith('Blocked')) throw err;
  }
  return candidate;
}

function resolveInsideSandbox(relTarget) {
  const resolved = path.resolve(cfg.sandboxDir, relTarget);
  if (!isInsideRoot(resolved, cfg.sandboxDir)) {
    throw new Error('Blocked path outside sandbox directory.');
  }
  return resolved;
}

async function runSafe(bin, args, extraEnv) {
  try {
    const res = await execFileAsync(bin, args, {
      timeout: 12000,
      windowsHide: true,
      ...(extraEnv ? { env: { ...process.env, ...extraEnv } } : {}),
    });
    return { ok: true, stdout: (res.stdout || '').trim() };
  } catch (err) {
    return { ok: false, error: err?.stderr?.trim() || err?.message || 'command failed' };
  }
}

function spawnDetached(bin, args) {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, args, { detached: true, stdio: 'ignore', windowsHide: false });
      child.on('error', (err) => resolve({ ok: false, error: err?.message || 'spawn failed' }));
      setTimeout(() => {
        try { child.unref(); } catch {}
        resolve({ ok: true });
      }, 120);
    } catch (err) {
      resolve({ ok: false, error: err?.message || 'spawn failed' });
    }
  });
}

async function runWithStdin(bin, args, stdinText) {
  return new Promise((resolve) => {
    try {
      const child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      let stderr = '';
      child.stderr?.on('data', (d) => { stderr += String(d); });
      child.on('error', (err) => resolve({ ok: false, error: err.message }));
      child.on('close', (code) => resolve({ ok: code === 0, error: stderr.trim() || undefined }));
      child.stdin?.write(String(stdinText || ''));
      child.stdin?.end();
    } catch (err) {
      resolve({ ok: false, error: err?.message || 'spawn failed' });
    }
  });
}

async function runPowerShell(script, extraEnv) {
  return runSafe('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], extraEnv);
}

let lastKnownBrightnessPct = null;
let lastKnownVolumePct = null;
let lastKnownVolumeMuted = null;

function buildWinAudioPsHelper() {
  return [
    'Add-Type -Language CSharp -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class ToshWinAudio {',
    '  [ComImport, Guid("BCDE0395-E52F-467C-833D-C45792916923")] class DevEnum {}',
    '  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  interface IDevEnum { int _0(); [PreserveSig] int GetDefault(int f, int r, out IDev d); }',
    '  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  interface IDev { [PreserveSig] int Activate(ref Guid iid, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }',
    '  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
    '  interface IVol {',
    '    int _0(); int _1(); int _2(); int _3();',
    '    [PreserveSig] int SetScalar(float v, ref Guid ctx);',
    '    int _5();',
    '    [PreserveSig] int GetScalar(out float v);',
    '    int _7(); int _8(); int _9(); int _10();',
    '    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool m, ref Guid ctx);',
    '    [PreserveSig] int GetMute(out bool m);',
    '  }',
    '  static IVol Ep() {',
    '    var e = (IDevEnum)(new DevEnum()); IDev d; e.GetDefault(0, 1, out d);',
    '    Guid g = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A"); object o;',
    '    d.Activate(ref g, 23, IntPtr.Zero, out o); return (IVol)o;',
    '  }',
    '  public static string Get() {',
    '    var ep = Ep(); float v; bool m; ep.GetScalar(out v); ep.GetMute(out m);',
    '    return Math.Round(v * 100) + "|" + (m ? "1" : "0");',
    '  }',
    '  public static string Set(int pct) {',
    '    var ep = Ep(); Guid ctx = Guid.Empty;',
    '    float clamped = Math.Max(0f, Math.Min(1f, pct / 100f));',
    '    ep.SetScalar(clamped, ref ctx);',
    '    if (pct > 0) ep.SetMute(false, ref ctx);',
    '    return Get();',
    '  }',
    '}',
    '"@ -ErrorAction Stop;',
  ].join(' ');
}

async function setBrightness(rawVal) {
  const level = Math.min(100, Math.max(0, Math.round(Number(rawVal))));
  if (Number.isNaN(level)) return { ok: false, note: 'invalid brightness value' };

  if (platform === 'win32') {
    const psScript = \`$m = Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightnessMethods -ErrorAction SilentlyContinue; if ($m) { $m | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{Timeout=1; Brightness=\${level}} | Out-Null; 'ok' } else { exit 1 }\`;
    const r = await runPowerShell(psScript);
    if (r.ok) {
      lastKnownBrightnessPct = level;
      return { ok: true, note: \`brightness=\${level}%\` };
    }
    return { ok: false, note: \`brightness=\${level}% failed (desktop external monitor may require DDC/CI or laptop display)\` };
  }

  if (platform === 'darwin') {
    const r1 = await runSafe('brightness', [String(level / 100)]);
    if (r1.ok) {
      lastKnownBrightnessPct = level;
      return { ok: true, note: \`brightness=\${level}%\` };
    }
    const steps = Math.round(level / 6.25);
    const keyScript = \`tell application "System Events"\\nrepeat 16 times\\nkey code 145\\nend repeat\\nrepeat \${steps} times\\nkey code 144\\nend repeat\\nend tell\`;
    const r2 = await runSafe('osascript', ['-e', keyScript]);
    if (r2.ok) lastKnownBrightnessPct = level;
    return r2.ok ? { ok: true, note: \`brightness=\${level}%\` } : { ok: false, note: 'brightness failed on macOS' };
  }

  if (platform === 'linux') {
    const r1 = await runSafe('brightnessctl', ['set', \`\${level}%\`]);
    if (r1.ok) {
      lastKnownBrightnessPct = level;
      return { ok: true, note: \`brightness=\${level}%\` };
    }
    const r2 = await runSafe('gdbus', ['call', '--session', '--dest', 'org.gnome.SettingsDaemon.Power', '--object-path', '/org/gnome/SettingsDaemon/Power', '--method', 'org.freedesktop.DBus.Properties.Set', 'org.gnome.SettingsDaemon.Power.Screen', 'Brightness', \`<int32 \${level}>\`]);
    if (r2.ok) lastKnownBrightnessPct = level;
    return r2.ok ? { ok: true, note: \`brightness=\${level}%\` } : { ok: false, note: 'brightnessctl not available on Linux' };
  }

  return { ok: false, note: 'brightness unsupported on ' + platform };
}

async function setVolume(rawVal) {
  const vol = Math.min(100, Math.max(0, Math.round(Number(rawVal))));
  if (Number.isNaN(vol)) return { ok: false, note: 'invalid volume' };

  if (platform === 'darwin') {
    const r = await runSafe('osascript', ['-e', \`set volume output volume \${vol}\`]);
    if (r.ok) {
      lastKnownVolumePct = vol;
      lastKnownVolumeMuted = vol === 0;
    }
    return { ok: r.ok, note: \`volume=\${vol}%\` };
  }
  if (platform === 'linux') {
    let r = await runSafe('pactl', ['set-sink-volume', '@DEFAULT_SINK@', \`\${vol}%\`]);
    if (r.ok && vol > 0) await runSafe('pactl', ['set-sink-mute', '@DEFAULT_SINK@', '0']);
    if (!r.ok) r = await runSafe('amixer', ['-D', 'pulse', 'sset', 'Master', \`\${vol}%\`]);
    if (r.ok) {
      lastKnownVolumePct = vol;
      lastKnownVolumeMuted = vol === 0;
    }
    return { ok: r.ok, note: \`volume=\${vol}%\` };
  }
  if (platform === 'win32') {
    const comCmd = \`\${buildWinAudioPsHelper()} [ToshWinAudio]::Set(\${vol})\`;
    const rCom = await runPowerShell(comCmd);
    if (rCom.ok && rCom.stdout && rCom.stdout.includes('|')) {
      const [vStr, mStr] = rCom.stdout.trim().split('|');
      const vNum = Number(vStr);
      lastKnownVolumePct = Number.isFinite(vNum) ? Math.min(100, Math.max(0, vNum)) : vol;
      lastKnownVolumeMuted = mStr === '1';
      return { ok: true, note: \`volume=\${lastKnownVolumePct}%\` };
    }
    const steps = Math.round(vol / 2);
    const psCmd = vol === 0
      ? '$w=New-Object -ComObject WScript.Shell;1..50|%{$w.SendKeys([char]174)}'
      : \`$w=New-Object -ComObject WScript.Shell;1..50|%{$w.SendKeys([char]174)};1..\${steps}|%{$w.SendKeys([char]175)}\`;
    const r = await runPowerShell(psCmd);
    if (r.ok) {
      lastKnownVolumePct = vol;
      lastKnownVolumeMuted = vol === 0;
    }
    return { ok: r.ok, note: \`volume=\${vol}%\` };
  }
  return { ok: false, note: 'volume unsupported' };
}

async function setDarkMode(enabled) {
  if (platform === 'darwin') {
    const r = await runSafe('osascript', ['-e', \`tell app "System Events" to tell appearance preferences to set dark mode to \${enabled}\`]);
    return { ok: r.ok, note: \`darkMode=\${enabled}\` };
  }
  if (platform === 'win32') {
    const val = enabled ? '0' : '1';
    const r1 = await runSafe('reg', ['add', 'HKCU\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Themes\\\\Personalize', '/v', 'AppsUseLightTheme', '/t', 'REG_DWORD', '/d', val, '/f']);
    const r2 = await runSafe('reg', ['add', 'HKCU\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Themes\\\\Personalize', '/v', 'SystemUsesLightTheme', '/t', 'REG_DWORD', '/d', val, '/f']);
    return { ok: r1.ok || r2.ok, note: \`darkMode=\${enabled}\` };
  }
  if (platform === 'linux') {
    const r = await runSafe('gsettings', ['set', 'org.gnome.desktop.interface', 'color-scheme', enabled ? 'prefer-dark' : 'default']);
    return { ok: r.ok, note: \`darkMode=\${enabled}\` };
  }
  return { ok: false, note: 'darkMode unsupported' };
}

async function setNightShift(enabled) {
  if (platform === 'win32') {
    const ps = \`
$path = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current\\default$windows.data.bluelightreduction.bluelightreductionstate\\windows.data.bluelightreduction.bluelightreductionstate'
$val = Get-ItemProperty -Path $path -Name Data -ErrorAction SilentlyContinue
if ($val -and $val.Data.Length -ge 24) {
  $data = [byte[]]$val.Data
  $isOn = ($data[18] -eq 0x15)
  $want = \${enabled ? '$true' : '$false'}
  if ($isOn -ne $want) {
    if ($want) {
      $newData = New-Object byte[] ($data.Length + 2)
      [Array]::Copy($data, 0, $newData, 0, 18)
      $newData[18] = 0x15
      $newData[19] = 0x01
      [Array]::Copy($data, 18, $newData, 20, $data.Length - 18)
      $newData[10] = ($newData[10] + 1) % 256
      Set-ItemProperty -Path $path -Name Data -Value $newData
    } else {
      $newData = New-Object byte[] ($data.Length - 2)
      [Array]::Copy($data, 0, $newData, 0, 18)
      [Array]::Copy($data, 20, $newData, 18, $data.Length - 20)
      $newData[10] = ($newData[10] + 1) % 256
      Set-ItemProperty -Path $path -Name Data -Value $newData
    }
  }
  'ok'
} else { exit 1 }
\`;
    const r = await runPowerShell(ps);
    if (r.ok) return { ok: true, note: \`nightShift=\${enabled}\` };
    await runSafe('explorer.exe', ['ms-settings:nightlight']);
    return { ok: false, note: 'opened Night Light settings (state uninitialized)' };
  }
  if (platform === 'linux') {
    const r = await runSafe('gsettings', ['set', 'org.gnome.settings-daemon.plugins.color', 'night-light-enabled', enabled ? 'true' : 'false']);
    return { ok: r.ok, note: \`nightShift=\${enabled}\` };
  }
  if (platform === 'darwin') {
    const r = await runSafe('open', ['/System/Library/PreferencePanes/Displays.prefPane']);
    return { ok: r.ok, note: 'opened Displays preferences for Night Shift' };
  }
  return { ok: false, note: 'nightShift unsupported' };
}

async function setDoNotDisturb(enabled) {
  if (platform === 'win32') {
    const val = enabled ? '0' : '1';
    const r = await runSafe('reg', ['add', 'HKCU\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Notifications\\\\Settings', '/v', 'NOC_GLOBAL_SETTING_TOASTS_ENABLED', '/t', 'REG_DWORD', '/d', val, '/f']);
    return { ok: r.ok, note: \`doNotDisturb=\${enabled}\` };
  }
  if (platform === 'linux') {
    const r = await runSafe('gsettings', ['set', 'org.gnome.desktop.notifications', 'show-banners', enabled ? 'false' : 'true']);
    return { ok: r.ok, note: \`doNotDisturb=\${enabled}\` };
  }
  if (platform === 'darwin') {
    const r = await runSafe('shortcuts', ['run', enabled ? 'Turn On Do Not Disturb' : 'Turn Off Do Not Disturb']);
    return { ok: r.ok, note: \`doNotDisturb=\${enabled}\` };
  }
  return { ok: false, note: 'doNotDisturb unsupported' };
}

async function setWifi(enabled) {
  if (platform === 'win32') {
    // 1) Try WinRT Radio API first — works in standard user context without UAC Admin on Windows 10/11
    const state = enabled ? 'On' : 'Off';
    const winrtPs = \`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioAccessStatus,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
Await ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null
$radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
$wf = $radios | Where-Object { $_.Kind -eq 'WiFi' }
if ($wf) {
  $okCount = 0
  foreach ($r in $wf) {
    $res = Await ($r.SetStateAsync('\${state}')) ([Windows.Devices.Radios.RadioAccessStatus])
    if ($res -eq 'Allowed') { $okCount++ }
  }
  if ($okCount -gt 0) { 'ok' } else { exit 2 }
} else { exit 1 }
\`;
    const rWinRt = await runPowerShell(winrtPs);
    if (rWinRt.ok) return { ok: true, note: \`wifi=\${enabled}\` };

    // 2) Detect exact WLAN interface name via netsh and try NetAdapter / netsh
    let ifaceName = 'Wi-Fi';
    const wlanShow = await runSafe('netsh', ['wlan', 'show', 'interfaces']);
    if (wlanShow.ok && wlanShow.stdout) {
      const m = wlanShow.stdout.match(/^\\s*Name\\s*:\\s*(.+)$/mi);
      if (m && m[1]) ifaceName = m[1].trim();
    }
    const rNetsh = await runSafe('netsh', ['interface', 'set', 'interface', \`name=\${ifaceName}\`, \`admin=\${enabled ? 'enabled' : 'disabled'}\`]);
    if (rNetsh.ok) return { ok: true, note: \`wifi=\${enabled} (\${ifaceName})\` };

    const action = enabled ? 'Enable-NetAdapter -Confirm:$false' : 'Disable-NetAdapter -Confirm:$false';
    const rPs = await runPowerShell(\`Get-NetAdapter | Where-Object { $_.Name -match 'Wi-?Fi|WLAN|Wireless' -or $_.InterfaceDescription -match 'Wireless|Wi-?Fi|802\\.11' } | \${action}\`);
    if (rPs.ok) return { ok: true, note: \`wifi=\${enabled}\` };

    // 3) Fallback: open Windows Wi-Fi quick settings if user lacks WinRT/Admin radio privilege
    await runSafe('explorer.exe', ['ms-settings:network-wifi']);
    return { ok: false, note: 'Opened Windows Wi-Fi settings (programmatic Wi-Fi toggle requires WinRT access or Admin)' };
  }
  if (platform === 'darwin') {
    let wifiDev = 'en0';
    const ports = await runSafe('networksetup', ['-listallhardwareports']);
    if (ports.ok && ports.stdout) {
      const m = ports.stdout.match(/Hardware Port:\\s*(?:Wi-Fi|AirPort)[\\s\\S]*?Device:\\s*(\\S+)/i);
      if (m && m[1]) wifiDev = m[1];
    }
    const r = await runSafe('networksetup', ['-setairportpower', wifiDev, enabled ? 'on' : 'off']);
    return { ok: r.ok, note: \`wifi=\${enabled} (\${wifiDev})\` };
  }
  if (platform === 'linux') {
    const r = await runSafe('nmcli', ['radio', 'wifi', enabled ? 'on' : 'off']);
    return { ok: r.ok, note: \`wifi=\${enabled}\` };
  }
  return { ok: false, note: 'wifi unsupported' };
}

async function setBluetooth(enabled) {
  if (platform === 'win32') {
    const state = enabled ? 'On' : 'Off';
    const ps = \`
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
[Windows.Devices.Radios.RadioAccessStatus,Windows.System.Devices,ContentType=WindowsRuntime] | Out-Null
Await ([Windows.Devices.Radios.Radio]::RequestAccessAsync()) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null
$radios = Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]])
$bt = $radios | Where-Object { $_.Kind -eq 'Bluetooth' }
if ($bt) {
  foreach ($r in $bt) { Await ($r.SetStateAsync('\${state}')) ([Windows.Devices.Radios.RadioAccessStatus]) | Out-Null }
  'ok'
} else { exit 1 }
\`;
    const r = await runPowerShell(ps);
    if (r.ok) return { ok: true, note: \`bluetooth=\${enabled}\` };
    await runSafe('explorer.exe', ['ms-settings:bluetooth']);
    return { ok: false, note: 'opened Bluetooth settings (hardware toggle blocked)' };
  }
  if (platform === 'darwin') {
    const r = await runSafe('blueutil', ['-p', enabled ? '1' : '0']);
    return { ok: r.ok, note: r.ok ? \`bluetooth=\${enabled}\` : 'install blueutil for macOS Bluetooth toggle' };
  }
  if (platform === 'linux') {
    const r = await runSafe('bluetoothctl', ['power', enabled ? 'on' : 'off']);
    return { ok: r.ok, note: \`bluetooth=\${enabled}\` };
  }
  return { ok: false, note: 'bluetooth unsupported' };
}

async function setPowerMode(mode) {
  if (platform === 'win32') {
    const guids = {
      efficiency: 'a1841308-3541-4fab-bc81-f71556f20b4a',
      balanced: '381b4222-f694-41f0-9685-ff5bb260df2e',
      performance: '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c',
    };
    const guid = Object.hasOwn(guids, mode) ? guids[mode] : null;
    if (!guid) return { ok: false, note: 'unknown powerMode' };
    const r = await runSafe('powercfg', ['/setactive', guid]);
    return { ok: r.ok, note: \`powerMode=\${mode}\` };
  }
  if (platform === 'linux') {
    const map = { efficiency: 'power-saver', balanced: 'balanced', performance: 'performance' };
    const profile = Object.hasOwn(map, mode) ? map[mode] : null;
    if (!profile) return { ok: false, note: 'unknown powerMode' };
    const r = await runSafe('powerprofilesctl', ['set', profile]);
    return { ok: r.ok, note: \`powerMode=\${mode}\` };
  }
  return { ok: true, note: \`powerMode=\${mode} synced\` };
}

async function openUriOrApp(uri) {
  const clean = String(uri || '').trim();
  if (!clean) return { ok: false, note: 'empty target' };
  if (platform === 'win32') {
    await runSafe('explorer.exe', [clean]);
    return { ok: true, note: 'launched on Windows' };
  }
  if (platform === 'darwin') {
    const r = await runSafe('open', [clean]);
    return { ok: r.ok, note: 'launched on macOS' };
  }
  const r = await runSafe('xdg-open', [clean]);
  return { ok: r.ok, note: 'launched on Linux' };
}

async function openActiveWindow(winId) {
  if (platform === 'darwin') {
    const appMapDarwin = {
      settings: 'System Settings',
      files: 'Finder',
      terminal: 'Terminal',
      browser: 'Safari',
      mail: 'Mail',
      calendar: 'Calendar',
      media: 'Music',
      notes: 'Notes',
      calculator: 'Calculator',
    };
    const appName = Object.hasOwn(appMapDarwin, winId) ? appMapDarwin[winId] : null;
    if (!appName) {
      const sw = await handleControlApp({ appId: 'pc_app', command: 'open_software', targetApp: winId });
      return { ok: sw.ok, note: sw.summary };
    }
    const r = await runSafe('open', ['-a', appName]);
    return { ok: r.ok, note: \`opened \${appName}\` };
  }
  if (platform === 'win32') {
    if (winId === 'terminal') {
      const r = await runPowerShell(\`if (Get-Command wt.exe -ErrorAction SilentlyContinue) { Start-Process -WindowStyle Normal wt.exe } else { Start-Process -WindowStyle Normal powershell.exe }\`);
      return { ok: r.ok, note: r.ok ? 'opened Terminal' : 'could not open Terminal' };
    }
    if (winId === 'calculator') {
      const r = await spawnDetached('calc.exe', []);
      return { ok: r.ok, note: r.ok ? 'opened calculator' : 'could not open calculator' };
    }
    if (winId === 'notepad' || winId === 'notes') {
      const r = await spawnDetached('notepad.exe', []);
      return { ok: r.ok, note: r.ok ? 'opened notepad' : 'could not open notepad' };
    }
    const targets = {
      settings: ['explorer.exe', ['ms-settings:']],
      files: ['explorer.exe', [cfg.sandboxDir]],
      browser: ['explorer.exe', ['https://www.google.com']],
      mail: ['explorer.exe', ['mailto:']],
      calendar: ['explorer.exe', ['outlookcal:']],
      media: ['explorer.exe', ['mswindowsmusic:']],
    };
    if (!Object.hasOwn(targets, winId)) {
      const sw = await handleControlApp({ appId: 'pc_app', command: 'open_software', targetApp: winId });
      return { ok: sw.ok, note: sw.summary };
    }
    const [bin, args] = targets[winId];
    const r = await spawnDetached(bin, args);
    return { ok: r.ok, note: \`opened \${winId}\` };
  }
  if (platform === 'linux') {
    const targets = {
      settings: ['gnome-control-center', []],
      files: ['xdg-open', [cfg.sandboxDir]],
      terminal: ['x-terminal-emulator', []],
      browser: ['xdg-open', ['https://www.google.com']],
      mail: ['xdg-open', ['mailto:']],
      calculator: ['gnome-calculator', []],
    };
    if (!Object.hasOwn(targets, winId)) return { ok: false, note: 'unknown app window' };
    const [bin, args] = targets[winId];
    const r = await runSafe(bin, args);
    return { ok: r.ok, note: \`opened \${winId}\` };
  }
  return { ok: false, note: 'app launch unsupported' };
}

async function applySettings(p) {
  const notes = [];
  let succeeded = 0;
  let failed = 0;
  const record = (res) => {
    if (res.ok) succeeded++;
    else failed++;
    notes.push(res.note);
  };

  if (typeof p.brightness === 'number') record(await setBrightness(p.brightness));
  if (typeof p.volume === 'number') record(await setVolume(p.volume));
  if (typeof p.darkMode === 'boolean') record(await setDarkMode(p.darkMode));
  if (typeof p.nightShift === 'boolean') record(await setNightShift(p.nightShift));
  if (typeof p.doNotDisturb === 'boolean') record(await setDoNotDisturb(p.doNotDisturb));
  if (typeof p.wifi === 'boolean') record(await setWifi(p.wifi));
  if (typeof p.bluetooth === 'boolean') record(await setBluetooth(p.bluetooth));
  if (typeof p.powerMode === 'string') record(await setPowerMode(p.powerMode));

  if (p.screenLock === true) {
    let r = { ok: false };
    if (platform === 'darwin') r = await runSafe('pmset', ['displaysleepnow']);
    else if (platform === 'win32') r = await runSafe('rundll32.exe', ['user32.dll,LockWorkStation']);
    else if (platform === 'linux') r = await runSafe('loginctl', ['lock-session']);
    record({ ok: r.ok, note: r.ok ? 'screenLocked' : 'screenLock failed' });
  }

  if (typeof p.activeWindow === 'string') {
    record(await openActiveWindow(p.activeWindow));
  }

  return {
    ok: failed === 0 || succeeded > 0,
    summary: notes.length ? notes.join(', ') : 'Settings synced on PC',
  };
}

function inferCat(name) {
  const ext = path.extname(name).toLowerCase().slice(1);
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp'].includes(ext)) return 'image';
  if (['ts', 'tsx', 'js', 'mjs', 'py', 'json', 'css', 'html', 'sh', 'cmd', 'ps1'].includes(ext)) return 'code';
  if (['zip', 'pkg', 'dmg', 'tar', 'gz', 'rar', '7z', 'exe', 'msi'].includes(ext)) return 'archive';
  if (['csv', 'xlsx', 'xls'].includes(ext)) return 'spreadsheet';
  if (['mp3', 'wav', 'm4a', 'flac', 'ogg'].includes(ext)) return 'audio';
  return 'document';
}

function isTextExt(name) {
  const ext = path.extname(name).toLowerCase().slice(1);
  return ['txt', 'md', 'json', 'csv', 'log', 'ts', 'tsx', 'js', 'mjs', 'py', 'css', 'html', 'xml', 'yml', 'yaml', 'ini', 'sh', 'cmd', 'ps1'].includes(ext);
}

function mapRootToFolder(rootDir) {
  const base = path.basename(rootDir).toLowerCase();
  if (base === 'downloads' || base === 'tosh-workspace') return 'Downloads';
  if (base === 'desktop') return 'Desktop';
  if (base === 'documents') return 'Documents';
  if (base === 'pictures' || base === 'music' || base === 'videos') return 'Media';
  return 'Projects';
}

async function scanAllowedFiles() {
  const discovered = [];
  const skipDirs = new Set(['node_modules', '.git', '$recycle.bin', 'system volume information', '__pycache__']);

  for (const root of cfg.allowedRoots) {
    try {
      await fs.access(root);
    } catch {
      continue;
    }
    const mappedFolder = mapRootToFolder(root);
    const rootLabel = path.basename(root);

    async function walk(dir, depth, relSub) {
      if (discovered.length >= 120) return;
      let entries = [];
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (discovered.length >= 120) break;
        if (ent.name.startsWith('.') || skipDirs.has(ent.name.toLowerCase())) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          if (depth < 1) {
            await walk(full, depth + 1, relSub ? \`\${relSub}/\${ent.name}\` : ent.name);
          }
          continue;
        }
        if (!ent.isFile()) continue;
        try {
          const st = await fs.stat(full);
          let previewText = \`PC file in \${full}\`;
          if (isTextExt(ent.name) && st.size <= 32768) {
            previewText = (await fs.readFile(full, 'utf8')).slice(0, 1200);
          }
          discovered.push({
            id: \`pc-\${Buffer.from(full).toString('base64url').slice(-16)}\`,
            name: ent.name,
            folder: mappedFolder,
            subPath: relSub || (rootLabel === 'TOSH-Workspace' ? 'TOSH-Workspace' : undefined),
            category: inferCat(ent.name),
            sizeBytes: st.size,
            modifiedAt: new Date(st.mtimeMs).toISOString().slice(0, 16).replace('T', ' '),
            previewText,
            source: 'pc',
            pcPath: full,
          });
        } catch {
          // Ignore unreadable individual file
        }
      }
    }
    await walk(root, 0, '');
  }
  return discovered;
}

async function handleControlApp(p) {
  const appId = String(p.appId || '');
  const cmd = String(p.command || '');

  if (appId === 'media') {
    if (platform === 'win32') {
      const vk = cmd === 'next_track' ? 176 : cmd === 'previous_track' ? 177 : cmd === 'mute' ? 173 : 179;
      const r = await runPowerShell(\`(New-Object -ComObject WScript.Shell).SendKeys([char]\${vk})\`);
      return { ok: r.ok, summary: \`PC Media: \${cmd}\` };
    }
    if (platform === 'darwin') {
      const appleCmd = cmd === 'next_track' ? 'next track' : cmd === 'previous_track' ? 'previous track' : cmd === 'pause' ? 'pause' : 'playpause';
      const r = await runSafe('osascript', ['-e', \`tell application "Music" to \${appleCmd}\`]);
      return { ok: r.ok, summary: \`Mac Media: \${cmd}\` };
    }
    if (platform === 'linux') {
      const playerCmd = cmd === 'next_track' ? 'next' : cmd === 'previous_track' ? 'previous' : cmd === 'pause' ? 'pause' : 'play-pause';
      const r = await runSafe('playerctl', [playerCmd]);
      return { ok: r.ok, summary: \`Linux Media: \${cmd}\` };
    }
  }

  if (appId === 'mail' && cmd === 'draft_email') {
    const to = String(p.to || '').replace(/[\\r\\n\\s]+/g, '');
    const subject = encodeURIComponent(String(p.subject || ''));
    const body = encodeURIComponent(String(p.body || ''));
    const mailto = \`mailto:\${encodeURIComponent(to)}?subject=\${subject}&body=\${body}\`;
    await openUriOrApp(mailto);
    return { ok: true, summary: \`Opened mail draft\${to ? ' to ' + to : ''}\` };
  }

  if (appId === 'terminal' && cmd === 'run_shell') {
    const rawCmd = String(p.body || 'status').trim();
    const lower = rawCmd.toLowerCase();
    const memFreeGb = (os.freemem() / 1024 / 1024 / 1024).toFixed(1);
    const memTotalGb = (os.totalmem() / 1024 / 1024 / 1024).toFixed(1);
    const uptimeMin = Math.round(os.uptime() / 60);
    const user = os.userInfo().username;
    const cpus = os.cpus();

    if (lower === 'ls' || lower.startsWith('ls ') || lower === 'dir' || lower.startsWith('dir ')) {
      const files = await scanAllowedFiles();
      const lines = files.slice(0, 20).map((f) => \`[\${f.folder}] \${f.name} (\${f.sizeBytes} B)\`);
      return {
        ok: true,
        summary: \`Listed \${files.length} permitted PC file(s)\`,
        output: lines.length ? lines.join('\\n') : \`No files found in permitted folders (\${cfg.allowedRoots.join(', ')})\`,
        data: { type: 'files_list', files },
      };
    }
    if (lower === 'ip' || lower === 'ipconfig' || lower === 'ifconfig') {
      const nets = os.networkInterfaces();
      const addrs = [];
      for (const [ifName, list] of Object.entries(nets)) {
        for (const info of list || []) {
          if (!info.internal && info.family === 'IPv4') {
            addrs.push(\`\${ifName}: \${info.address}\`);
          }
        }
      }
      const out = addrs.length ? addrs.join('\\n') : 'No active external IPv4 interface';
      return { ok: true, summary: \`Network interfaces on \${hostname}\`, output: out };
    }
    if (lower === 'pwd') {
      return { ok: true, summary: cfg.sandboxDir, output: \`Permitted folders:\\n\${cfg.allowedRoots.join('\\n')}\` };
    }
    if (lower === 'whoami') {
      return { ok: true, summary: \`\${user}@\${hostname}\`, output: \`\${user}@\${hostname} (\${platform} \${os.arch()})\` };
    }
    if (lower.startsWith('cat ') || lower.startsWith('read ')) {
      const queryName = rawCmd.slice(rawCmd.indexOf(' ') + 1).trim();
      const files = await scanAllowedFiles();
      const match = files.find((f) => f.name.toLowerCase() === queryName.toLowerCase() || f.pcPath === queryName);
      if (!match) {
        return { ok: false, summary: \`File not found in permitted folders: \${queryName}\`, output: \`File "\${queryName}" not found inside permitted roots.\` };
      }
      const safePath = await resolveInsideAllowed(match.pcPath);
      const txt = isTextExt(match.name) ? (await fs.readFile(safePath, 'utf8')).slice(0, 3500) : \`[Binary file: \${match.name}, \${match.sizeBytes} bytes]\`;
      return {
        ok: true,
        summary: \`Read \${match.name}\`,
        output: txt,
        data: { type: 'file_content', name: match.name, pcPath: match.pcPath, content: txt },
      };
    }

    const summary = \`Host \${hostname} (\${platform} \${os.release()}): \${memFreeGb}/\${memTotalGb} GB free RAM, \${cpus.length} CPUs, uptime \${uptimeMin}m\`;
    const detail = [
      summary,
      \`CPU: \${cpus[0]?.model || 'Unknown'}\`,
      \`User: \${user} · Arch: \${os.arch()}\`,
      \`Permitted folders (\${cfg.allowedRoots.length}): \${cfg.allowedRoots.join(', ')}\`,
    ].join('\\n');
    return { ok: true, summary, output: detail };
  }

  if (appId === 'pc_app') {
    if (cmd === 'list_running_apps') {
      if (platform === 'win32') {
        const r = await runPowerShell(\`Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | Select-Object -First 25 | ForEach-Object { "$($_.ProcessName)||$($_.MainWindowTitle)" }\`);
        const list = (r.stdout || '').split(/\\r?\\n/).map((line) => {
          const [proc, ...rest] = line.split('||');
          return { processName: (proc || '').trim(), title: rest.join('||').trim() };
        }).filter((x) => x.processName);
        return {
          ok: r.ok,
          summary: \`Found \${list.length} open software window(s)\`,
          output: list.map((a) => \`\${a.processName} — \${a.title}\`).join('\\n') || 'No active windowed apps found',
          data: { type: 'running_apps', apps: list },
        };
      }
      if (platform === 'darwin') {
        const r = await runSafe('osascript', ['-e', 'tell application "System Events" to get name of (processes where background only is false)']);
        const list = (r.stdout || '').split(',').map((s) => s.trim()).filter(Boolean).map((name) => ({ processName: name, title: name }));
        return {
          ok: r.ok,
          summary: \`Found \${list.length} open app(s)\`,
          output: list.map((a) => a.processName).join('\\n'),
          data: { type: 'running_apps', apps: list },
        };
      }
      const r = await runSafe('ps', ['-eo', 'comm=']);
      const list = Array.from(new Set((r.stdout || '').split(/\\r?\\n/).map((s) => s.trim()).filter(Boolean))).slice(0, 25).map((name) => ({ processName: name, title: name }));
      return {
        ok: r.ok,
        summary: \`Found \${list.length} running process(es)\`,
        output: list.map((a) => a.processName).join('\\n'),
        data: { type: 'running_apps', apps: list },
      };
    }

    const rawApp = String(p.targetApp || '').replace(/[^a-zA-Z0-9 ._()-]/g, '').trim().slice(0, 60);
    const appKey = rawApp.toLowerCase();

    if (cmd === 'open_software') {
      if (!rawApp) return { ok: false, summary: 'Specify software name to open' };
      const normKey = appKey.replace(/\\s+/g, ' ').trim();
      const winExecMap = {
        notepad: { kind: 'exe', target: 'notepad.exe' },
        word: { kind: 'exe', target: 'winword.exe' },
        'microsoft word': { kind: 'exe', target: 'winword.exe' },
        'ms word': { kind: 'exe', target: 'winword.exe' },
        winword: { kind: 'exe', target: 'winword.exe' },
        excel: { kind: 'exe', target: 'excel.exe' },
        'microsoft excel': { kind: 'exe', target: 'excel.exe' },
        powerpoint: { kind: 'exe', target: 'powerpnt.exe' },
        'microsoft powerpoint': { kind: 'exe', target: 'powerpnt.exe' },
        code: { kind: 'exe', target: 'code' },
        vscode: { kind: 'exe', target: 'code' },
        'vs code': { kind: 'exe', target: 'code' },
        'visual studio code': { kind: 'exe', target: 'code' },
        chrome: { kind: 'exe', target: 'chrome.exe' },
        'google chrome': { kind: 'exe', target: 'chrome.exe' },
        edge: { kind: 'exe', target: 'msedge.exe' },
        'microsoft edge': { kind: 'exe', target: 'msedge.exe' },
        msedge: { kind: 'exe', target: 'msedge.exe' },
        firefox: { kind: 'exe', target: 'firefox.exe' },
        'mozilla firefox': { kind: 'exe', target: 'firefox.exe' },
        brave: { kind: 'exe', target: 'brave.exe' },
        opera: { kind: 'exe', target: 'opera.exe' },
        spotify: { kind: 'uri', scheme: 'spotify', target: 'spotify:' },
        vlc: { kind: 'exe', target: 'vlc.exe' },
        'vlc media player': { kind: 'exe', target: 'vlc.exe' },
        calculator: { kind: 'exe', target: 'calc.exe' },
        calc: { kind: 'exe', target: 'calc.exe' },
        paint: { kind: 'exe', target: 'mspaint.exe' },
        mspaint: { kind: 'exe', target: 'mspaint.exe' },
        'microsoft paint': { kind: 'exe', target: 'mspaint.exe' },
        explorer: { kind: 'dir', target: cfg.sandboxDir },
        'file explorer': { kind: 'dir', target: cfg.sandboxDir },
        'windows explorer': { kind: 'dir', target: cfg.sandboxDir },
        terminal: { kind: 'exe', target: 'wt.exe' },
        'windows terminal': { kind: 'exe', target: 'wt.exe' },
        cmd: { kind: 'exe', target: 'cmd.exe' },
        'command prompt': { kind: 'exe', target: 'cmd.exe' },
        powershell: { kind: 'exe', target: 'powershell.exe' },
        'task manager': { kind: 'exe', target: 'taskmgr.exe' },
        'control panel': { kind: 'exe', target: 'control.exe' },
        settings: { kind: 'uri', scheme: 'ms-settings', target: 'ms-settings:' },
        obsidian: { kind: 'uri', scheme: 'obsidian', target: 'obsidian://' },
        slack: { kind: 'uri', scheme: 'slack', target: 'slack://' },
        discord: { kind: 'uri', scheme: 'discord', target: 'discord://' },
        whatsapp: { kind: 'uri', scheme: 'whatsapp', target: 'whatsapp:' },
        telegram: { kind: 'exe', target: 'telegram.exe' },
        zoom: { kind: 'exe', target: 'zoom.exe' },
        steam: { kind: 'exe', target: 'steam.exe' },
        obs: { kind: 'exe', target: 'obs64.exe' },
      };
      if (platform === 'win32') {
        const mapped = Object.hasOwn(winExecMap, normKey) ? winExecMap[normKey] : null;
        if (mapped?.kind === 'dir') {
          const r = await spawnDetached('explorer.exe', [mapped.target]);
          return { ok: r.ok, summary: r.ok ? \`Opened \${rawApp} on PC\` : \`Could not open \${rawApp} on PC\` };
        }
        if (mapped?.kind === 'uri') {
          const r = await runPowerShell(
            \`$s = $env:TOSH_SCHEME; $u = $env:TOSH_URI; $rawName = $env:TOSH_RAW_APP; $exists = ($s -eq 'ms-settings') -or (Test-Path "Registry::HKEY_CLASSES_ROOT\\$s\\shell\\open\\command") -or ($null -ne (Get-AppxPackage "*$s*" -ErrorAction SilentlyContinue | Select-Object -First 1)); if ($exists) { Start-Process -WindowStyle Normal -FilePath $u; 'ok'; exit 0 }; $uwp = Get-StartApps | Where-Object { $_.Name -like "*$rawName*" } | Select-Object -First 1; if ($uwp) { Start-Process -WindowStyle Normal "explorer.exe" ("shell:AppsFolder\\" + $uwp.AppID); 'ok'; exit 0 }; exit 2\`,
            { TOSH_SCHEME: mapped.scheme, TOSH_URI: mapped.target, TOSH_RAW_APP: rawApp }
          );
          return {
            ok: r.ok,
            summary: r.ok ? \`Opened \${rawApp} on PC\` : \`\${rawApp} is not installed or could not be found on this PC\`,
          };
        }
        const safeExec = mapped?.target || rawApp.replace(/[^a-zA-Z0-9._-]/g, '');
        if (!safeExec) return { ok: false, summary: 'Unsupported software name' };
        const psLaunch = \`
$q = $env:TOSH_LAUNCH_APP
$rawName = $env:TOSH_RAW_APP
function Invoke-LaunchPath($p) {
  $clean = ([string]$p).Trim('"').Trim()
  if ($clean -match '\\.(cmd|bat)$') {
    Start-Process -WindowStyle Hidden -FilePath 'cmd.exe' -ArgumentList '/c', $clean
  } else {
    Start-Process -WindowStyle Normal -FilePath $clean
  }
}
$found = Get-Command $q -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $found -and -not $q.EndsWith('.exe')) {
  $found = Get-Command ($q + '.exe') -ErrorAction SilentlyContinue | Select-Object -First 1
}
if ($found -and $found.Source) {
  Invoke-LaunchPath $found.Source; 'ok'; exit 0
}
$qExe = if ($q -match '\\.[a-z0-9]+$') { $q } else { "$q.exe" }
$reg = Get-ItemProperty "HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$qExe","HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$qExe" -ErrorAction SilentlyContinue | Select-Object -First 1
if ($reg -and $reg.'(default)') {
  Invoke-LaunchPath $reg.'(default)'; 'ok'; exit 0
}
$stem = $q -replace '\\.exe$',''
$uwp = Get-StartApps | Where-Object { $_.Name -like "*$rawName*" -or $_.Name -like "*$stem*" } | Select-Object -First 1
if ($uwp) {
  Start-Process -WindowStyle Normal "explorer.exe" ("shell:AppsFolder\\" + $uwp.AppID); 'ok'; exit 0
}
$lnkRoots = @("$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs", "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs")
$lnk = Get-ChildItem -Path $lnkRoots -Filter "*.lnk" -Recurse -ErrorAction SilentlyContinue | Where-Object { $_.BaseName -like "*$rawName*" -or $_.BaseName -like "*$stem*" } | Select-Object -First 1
if ($lnk) {
  Start-Process -WindowStyle Normal -FilePath $lnk.FullName; 'ok'; exit 0
}
exit 2
\`;
        const r = await runPowerShell(psLaunch, { TOSH_LAUNCH_APP: safeExec, TOSH_RAW_APP: rawApp });
        return {
          ok: r.ok,
          summary: r.ok ? \`Opened \${rawApp} on PC\` : \`\${rawApp} is not installed or could not be found on this PC\`,
        };
      }
      if (platform === 'darwin') {
        const probe = await runSafe('open', ['-Ra', rawApp]);
        if (!probe.ok) {
          return { ok: false, summary: \`\${rawApp} is not installed on this Mac\` };
        }
        const r = await runSafe('open', ['-a', rawApp]);
        return { ok: r.ok, summary: r.ok ? \`Opened \${rawApp}\` : \`Could not open \${rawApp}\` };
      }
      const binName = normKey.replace(/[^a-z0-9_-]/g, '');
      const hasBin = await runSafe('which', [binName]);
      if (!hasBin.ok) {
        return { ok: false, summary: \`\${rawApp} is not installed on this PC\` };
      }
      const r = await spawnDetached(binName, []);
      return { ok: r.ok, summary: r.ok ? \`Opened \${rawApp}\` : \`Could not open \${rawApp}\` };
    }

    if (cmd === 'close_software') {
      if (!rawApp) return { ok: false, summary: 'Specify software name to close' };
      const cleanProc = rawApp.replace(/\\.exe$/i, '').replace(/[^a-zA-Z0-9 _-]/g, '');
      const protectedProcs = new Set(['explorer', 'winlogon', 'csrss', 'lsass', 'svchost', 'services', 'system', 'dwm', 'finder']);
      if (!cleanProc || protectedProcs.has(cleanProc.toLowerCase())) {
        return { ok: false, summary: \`Blocked closing system process \${cleanProc}\` };
      }
      if (platform === 'win32') {
        const r = await runPowerShell(\`$p = Get-Process | Where-Object { $_.ProcessName -like "*$($env:TOSH_CLOSE_APP)*" -or $_.MainWindowTitle -like "*$($env:TOSH_CLOSE_APP)*" }; if ($p) { $p | ForEach-Object { if (-not $_.CloseMainWindow()) { $_ | Stop-Process -Force } }; 'ok' } else { exit 1 }\`, { TOSH_CLOSE_APP: cleanProc });
        return { ok: r.ok, summary: r.ok ? \`Closed \${rawApp}\` : \`No running window matched \${rawApp}\` };
      }
      if (platform === 'darwin') {
        const r = await runSafe('osascript', ['-e', \`tell application "\${cleanProc.replace(/"/g, '')}" to quit\`]);
        return { ok: r.ok, summary: r.ok ? \`Quit \${rawApp}\` : \`\${rawApp} is not running or could not quit\` };
      }
      const r = await runSafe('pkill', ['-f', cleanProc]);
      return { ok: r.ok, summary: r.ok ? \`Closed \${rawApp}\` : \`No running process matched \${rawApp}\` };
    }

    if (cmd === 'modify_app_content') {
      const text = String(p.body || p.content || '');
      if (!text) return { ok: false, summary: 'No content text provided to write into the app' };
      const replaceAll = String(p.contentMode || '').toLowerCase() === 'replace';
      const saveChanges = Boolean(p.saveChanges);

      if (platform === 'win32') {
        const script = \`
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type -AssemblyName System.Windows.Forms
$w = New-Object -ComObject WScript.Shell
$target = $env:TOSH_TARGET_APP
if ($target) {
  $proc = Get-Process | Where-Object { $_.MainWindowTitle -ne '' -and ($_.ProcessName -like "*$target*" -or $_.MainWindowTitle -like "*$target*") } | Select-Object -First 1
  if (-not $proc) { exit 2 }
  try { [Microsoft.VisualBasic.Interaction]::AppActivate($proc.Id) } catch { $w.AppActivate($proc.MainWindowTitle) | Out-Null }
  Start-Sleep -Milliseconds 350
}
Set-Clipboard -Value $env:TOSH_CLIP_TEXT
if ($env:TOSH_REPLACE_ALL -eq '1') {
  $w.SendKeys('^a')
  Start-Sleep -Milliseconds 120
}
$w.SendKeys('^v')
Start-Sleep -Milliseconds 150
if ($env:TOSH_SAVE_CHANGES -eq '1') {
  $w.SendKeys('^s')
}
'ok'
\`;
        const r = await runPowerShell(script, {
          TOSH_CLIP_TEXT: text,
          TOSH_TARGET_APP: rawApp,
          TOSH_REPLACE_ALL: replaceAll ? '1' : '0',
          TOSH_SAVE_CHANGES: saveChanges ? '1' : '0',
        });
        return {
          ok: r.ok,
          summary: r.ok
            ? \`Updated content inside \${rawApp || 'active window'}\${saveChanges ? ' & saved' : ''}\`
            : rawApp
            ? \`\${rawApp} is not currently open on your PC — open it first\`
            : 'Failed to inject content into active window',
        };
      }

      if (platform === 'darwin') {
        const safeMacApp = rawApp.replace(/"/g, '');
        if (safeMacApp) {
          const check = await runSafe('osascript', ['-e', \`tell application "System Events" to exists (first process whose name contains "\${safeMacApp}")\`]);
          if (!check.ok || check.stdout.trim() !== 'true') {
            return { ok: false, summary: \`\${rawApp} is not currently open on your Mac — open it first\` };
          }
        }
        await runWithStdin('pbcopy', [], text);
        const lines = [];
        if (safeMacApp) lines.push(\`tell application "\${safeMacApp}" to activate\`, 'delay 0.35');
        lines.push('tell application "System Events"');
        if (replaceAll) lines.push('keystroke "a" using command down', 'delay 0.12');
        lines.push('keystroke "v" using command down', 'delay 0.15');
        if (saveChanges) lines.push('keystroke "s" using command down');
        lines.push('end tell');
        const r = await runSafe('osascript', ['-e', lines.join('\\n')]);
        return {
          ok: r.ok,
          summary: r.ok
            ? \`Updated content inside \${rawApp || 'active app'}\${saveChanges ? ' & saved' : ''}\`
            : \`macOS Accessibility permission may be needed to control \${rawApp || 'active app'}\`,
        };
      }

      if (platform === 'linux') {
        if (rawApp) {
          const wm = await runSafe('wmctrl', ['-a', rawApp]);
          if (!wm.ok) {
            return { ok: false, summary: \`\${rawApp} window was not found open on your PC\` };
          }
        }
        await runWithStdin('xclip', ['-selection', 'clipboard'], text);
        if (replaceAll) await runSafe('xdotool', ['key', 'ctrl+a']);
        const r = await runSafe('xdotool', ['key', 'ctrl+v']);
        if (saveChanges) await runSafe('xdotool', ['key', 'ctrl+s']);
        return { ok: r.ok, summary: r.ok ? \`Updated content inside \${rawApp || 'active window'}\` : \`Could not send keystrokes to \${rawApp || 'active window'}\` };
      }
    }
  }

  return { ok: true, summary: \`PC synced: \${appId} (\${cmd})\` };
}

async function handleLaunchShortcut(p) {
  const act = String(p.action || '');
  const target = String(p.target || '').trim();
  const url = String(p.url || '').trim();
  if (act === 'open_app') {
    const internalWindows = new Set(['settings', 'files', 'terminal', 'browser', 'mail', 'calendar', 'media']);
    if (internalWindows.has(target.toLowerCase())) {
      const res = await openActiveWindow(target.toLowerCase());
      return { ok: res.ok, summary: \`PC: \${res.note}\` };
    }
    return handleControlApp({ appId: 'pc_app', command: 'open_software', targetApp: target });
  }
  if (url && /^https?:|^mailto:|^tel:|^sms:/i.test(url)) {
    await openUriOrApp(url);
    return { ok: true, summary: \`PC opened \${act}: \${target}\` };
  }
  return { ok: true, summary: \`PC synced shortcut: \${act}\` };
}

async function getStorageSummary(files) {
  const usedByAllowedBytes = (files || []).reduce((acc, f) => acc + (Number(f.sizeBytes) || 0), 0);
  let freeBytes = 0;
  let totalBytes = 0;
  try {
    const st = await fs.statfs(cfg.sandboxDir);
    freeBytes = Number(st.bavail || st.bfree || 0) * Number(st.bsize || 4096);
    totalBytes = Number(st.blocks || 0) * Number(st.bsize || 4096);
  } catch {
    // statfs optional on older filesystems
  }
  return {
    freeBytes,
    totalBytes,
    usedByAllowedBytes,
    fileCount: (files || []).length,
    updatedAt: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  };
}

function findMatchingPermittedRoot(folderName) {
  const want = String(folderName || '').trim().toLowerCase();
  if (!want) return cfg.sandboxDir;
  const matched = cfg.allowedRoots.find((r) => path.basename(r).toLowerCase() === want);
  return matched || cfg.sandboxDir;
}

async function handleOrganizeFiles(p) {
  await fs.mkdir(cfg.sandboxDir, { recursive: true });
  if (p.action === 'scan_files') {
    const files = await scanAllowedFiles();
    const storageInfo = await getStorageSummary(files);
    return {
      ok: true,
      summary: \`Scanned \${files.length} file(s) across \${cfg.allowedRoots.length} permitted folder(s)\`,
      output: files.slice(0, 12).map((f) => \`[\${f.folder}] \${f.name}\`).join(', '),
      data: { type: 'files_list', files, storageInfo },
    };
  }
  if (p.action === 'storage_info') {
    const files = await scanAllowedFiles();
    const storageInfo = await getStorageSummary(files);
    const freeGb = (storageInfo.freeBytes / (1024 ** 3)).toFixed(1);
    const totalGb = (storageInfo.totalBytes / (1024 ** 3)).toFixed(1);
    const usedMb = (storageInfo.usedByAllowedBytes / (1024 ** 2)).toFixed(1);
    return {
      ok: true,
      summary: \`PC Storage: \${freeGb} GB free of \${totalGb} GB (\${storageInfo.fileCount} files, \${usedMb} MB in permitted folders)\`,
      output: \`Free: \${freeGb} GB / \${totalGb} GB · Permitted folder usage: \${usedMb} MB across \${storageInfo.fileCount} file(s)\`,
      data: { type: 'storage_info', storageInfo },
    };
  }
  if (p.action === 'read_file') {
    const files = await scanAllowedFiles();
    const q = String(p.fileName || '').toLowerCase();
    const match = files.find((f) => f.id === p.fileId || f.name.toLowerCase() === q || (p.pcPath && f.pcPath === p.pcPath));
    if (!match) {
      return { ok: false, summary: \`File not found in permitted PC folders\` };
    }
    const safePath = await resolveInsideAllowed(match.pcPath);
    const content = isTextExt(match.name)
      ? (await fs.readFile(safePath, 'utf8')).slice(0, 3500)
      : \`Binary file (\${match.sizeBytes} bytes)\`;
    return {
      ok: true,
      summary: \`Read \${match.name} from PC\`,
      output: content,
      data: { type: 'file_content', name: match.name, pcPath: match.pcPath, content },
    };
  }
  if (p.action === 'open_file') {
    const files = await scanAllowedFiles();
    const q = String(p.fileName || '').toLowerCase();
    const match = files.find((f) => f.id === p.fileId || f.name.toLowerCase() === q || (p.pcPath && f.pcPath === p.pcPath));
    if (!match) {
      return { ok: false, summary: 'File not found in permitted PC folders' };
    }
    const safePath = await resolveInsideAllowed(match.pcPath);
    await openUriOrApp(safePath);
    return { ok: true, summary: \`Opened \${match.name} on PC\` };
  }
  if (p.action === 'delete') {
    const files = await scanAllowedFiles();
    const q = String(p.fileName || '').toLowerCase();
    const idLookup = p.deleteFileId || p.fileId;
    const match = files.find((f) => (idLookup && f.id === idLookup) || (p.pcPath && f.pcPath === p.pcPath) || (q && f.name.toLowerCase() === q));
    const targetCandidate = match?.pcPath || (typeof p.pcPath === 'string' ? p.pcPath : '');
    if (!targetCandidate) {
      return { ok: false, summary: 'File to delete was not found in permitted PC folders' };
    }
    const safePath = await resolveInsideAllowed(targetCandidate);
    const st = await fs.stat(safePath);
    await fs.unlink(safePath);
    const updatedFiles = await scanAllowedFiles();
    const storageInfo = await getStorageSummary(updatedFiles);
    return {
      ok: true,
      summary: \`Deleted \${path.basename(safePath)} (\${st.size} B) from PC storage\`,
      output: \`Removed \${safePath}\`,
      data: { type: 'files_list', files: updatedFiles, storageInfo },
    };
  }
  if (p.action === 'update_file') {
    const files = await scanAllowedFiles();
    const q = String(p.fileName || '').toLowerCase();
    const match = files.find((f) => (p.fileId && f.id === p.fileId) || (p.pcPath && f.pcPath === p.pcPath) || (q && f.name.toLowerCase() === q));
    const targetCandidate = match?.pcPath || (typeof p.pcPath === 'string' ? p.pcPath : '');
    if (!targetCandidate) {
      return { ok: false, summary: 'File to edit was not found in permitted PC folders' };
    }
    const safePath = await resolveInsideAllowed(targetCandidate);
    let nextContent = String(p.content || '');
    if (typeof p.findText === 'string' && p.findText.length > 0) {
      const current = await fs.readFile(safePath, 'utf8');
      nextContent = current.split(p.findText).join(nextContent);
    } else if (p.append === true) {
      const current = await fs.readFile(safePath, 'utf8');
      nextContent = current + (current.endsWith('\\n') ? '' : '\\n') + nextContent;
    }
    await fs.writeFile(safePath, nextContent, 'utf8');
    const updatedFiles = await scanAllowedFiles();
    const storageInfo = await getStorageSummary(updatedFiles);
    return {
      ok: true,
      summary: \`Modified \${path.basename(safePath)} on PC\`,
      output: nextContent.slice(0, 1200),
      data: { type: 'files_list', files: updatedFiles, storageInfo },
    };
  }
  if (p.action === 'create_file' && typeof p.fileName === 'string') {
    const folder = typeof p.folder === 'string' ? p.folder : 'Documents';
    const safeName = path.basename(p.fileName);
    const rootDir = findMatchingPermittedRoot(folder);
    const targetPath = rootDir === cfg.sandboxDir
      ? resolveInsideSandbox(path.join(folder, safeName))
      : await resolveInsideAllowed(path.join(rootDir, safeName));
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, String(p.content || ''), 'utf8');
    const updatedFiles = await scanAllowedFiles();
    const storageInfo = await getStorageSummary(updatedFiles);
    return {
      ok: true,
      summary: \`Created \${safeName} in \${path.basename(path.dirname(targetPath))}\`,
      data: { type: 'files_list', files: updatedFiles, storageInfo },
    };
  }
  if ((p.action === 'batch_move' || p.action === 'rename') && Array.isArray(p.operations)) {
    const files = await scanAllowedFiles();
    let moved = 0;
    for (const op of p.operations) {
      if (!op || typeof op !== 'object') continue;
      const folder = String(op.targetFolder || 'Documents');
      const sub = typeof op.subPath === 'string' ? path.basename(op.subPath) : '';
      const baseRoot = findMatchingPermittedRoot(folder);
      const destDir = baseRoot === cfg.sandboxDir
        ? resolveInsideSandbox(sub ? path.join(folder, sub) : folder)
        : await resolveInsideAllowed(sub ? path.join(baseRoot, sub) : baseRoot);
      await fs.mkdir(destDir, { recursive: true });
      const srcFile = files.find((f) => f.id === op.fileId);
      if (srcFile) {
        const safeSrc = await resolveInsideAllowed(srcFile.pcPath);
        const destName = typeof op.newName === 'string' ? path.basename(op.newName) : path.basename(safeSrc);
        const safeDest = await resolveInsideAllowed(path.join(destDir, destName));
        if (safeSrc !== safeDest) {
          await fs.rename(safeSrc, safeDest);
          moved++;
        }
      } else if (typeof op.newName === 'string') {
        const safeNew = path.basename(op.newName);
        const targetPath = await resolveInsideAllowed(path.join(destDir, safeNew));
        try {
          await fs.access(targetPath);
        } catch {
          await fs.writeFile(targetPath, \`Organized by TOSH (\${new Date().toISOString()})\\n\`, 'utf8');
        }
        moved++;
      }
    }
    const updatedFiles = await scanAllowedFiles();
    const storageInfo = await getStorageSummary(updatedFiles);
    return {
      ok: true,
      summary: \`Organized \${moved} item(s) on PC\`,
      data: { type: 'files_list', files: updatedFiles, storageInfo },
    };
  }
  return { ok: true, summary: 'File workspace synced inside ' + cfg.sandboxDir };
}

async function executeAction(action) {
  if (action.tool === 'update_system_setting') {
    const res = await applySettings(action.payload || {});
    lastTelemetryAt = 0;
    const telemetry = await collectHostTelemetry();
    return { id: action.id, ok: res.ok, summary: \`PC: \${res.summary}\`, telemetry };
  }
  if (action.tool === 'organize_files') {
    const res = await handleOrganizeFiles(action.payload || {});
    return { id: action.id, ok: res.ok, summary: res.summary, output: res.output, data: res.data };
  }
  if (action.tool === 'control_app') {
    const res = await handleControlApp(action.payload || {});
    return { id: action.id, ok: res.ok, summary: res.summary, output: res.output, data: res.data };
  }
  if (action.tool === 'launch_shortcut_action') {
    const res = await handleLaunchShortcut(action.payload || {});
    return { id: action.id, ok: res.ok, summary: res.summary };
  }
  if (action.tool === 'manage_notes' && action.payload && action.payload.title) {
    await fs.mkdir(resolveInsideSandbox('Notes'), { recursive: true });
    const safeTitle = path.basename(String(action.payload.title).replace(/[^a-zA-Z0-9._ -]/g, '_')) || 'Note';
    await fs.writeFile(resolveInsideSandbox(path.join('Notes', \`\${safeTitle}.txt\`)), String(action.payload.content || ''), 'utf8');
    return { id: action.id, ok: true, summary: \`Saved note "\${safeTitle}.txt" on PC\` };
  }
  return { id: action.id, ok: true, summary: \`PC acknowledged: \${action.summary}\` };
}

let consecutiveErrors = 0;
let cachedTelemetry = null;
let lastTelemetryAt = 0;
let telemetryRefreshing = false;

function buildLiveTelemetryEnvelope(base) {
  return {
    ...(base || {
      batteryPct: null,
      charging: null,
      estimatedMinutes: null,
      powerSource: 'Unknown',
      brightnessPct: lastKnownBrightnessPct,
      volumePct: lastKnownVolumePct,
      volumeMuted: lastKnownVolumeMuted,
      wifiConnected: false,
      wifiSsid: '',
      wifiSignalPct: null,
      wifiStandard: '',
      ethernetConnected: false,
      bluetoothEnabled: null,
      ipv4Addresses: [],
    }),
    hostTimeIso: new Date().toISOString(),
    hostTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
    uptimeSeconds: Math.round(os.uptime()),
    collectedAt: new Date().toISOString(),
  };
}

function getTelemetryFastOrRefresh() {
  const nowMs = Date.now();
  if (!cachedTelemetry || nowMs - lastTelemetryAt >= 20000) {
    if (!telemetryRefreshing) {
      telemetryRefreshing = true;
      collectHostTelemetry()
        .catch(() => {})
        .finally(() => {
          telemetryRefreshing = false;
        });
    }
  }
  return buildLiveTelemetryEnvelope(cachedTelemetry);
}

async function collectHostTelemetry() {
  const nowMs = Date.now();
  if (cachedTelemetry && nowMs - lastTelemetryAt < 20000) {
    return buildLiveTelemetryEnvelope(cachedTelemetry);
  }

  let batteryPct = null;
  let charging = null;
  let estimatedMinutes = null;
  let powerSource = 'Unknown';
  let brightnessPct = lastKnownBrightnessPct;
  let volumePct = lastKnownVolumePct;
  let volumeMuted = lastKnownVolumeMuted;
  let wifiConnected = false;
  let wifiSsid = '';
  let wifiSignalPct = null;
  let wifiStandard = '';
  let ethernetConnected = false;
  let bluetoothEnabled = null;

  const nets = os.networkInterfaces();
  const ipv4Addresses = [];
  for (const [ifName, list] of Object.entries(nets)) {
    for (const info of list || []) {
      if (!info.internal && info.family === 'IPv4') {
        ipv4Addresses.push({ iface: ifName, address: info.address });
        if (/ethernet|eth|en0|enp/i.test(ifName)) ethernetConnected = true;
      }
    }
  }

  if (platform === 'win32') {
    const batAndBrightRes = await runPowerShell(
      \`$b = Get-CimInstance -ClassName Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; $br = (Get-CimInstance -Namespace root/WMI -ClassName WmiMonitorBrightness -ErrorAction SilentlyContinue | Select-Object -First 1).CurrentBrightness; $bStr = if ($b) { "$($b.EstimatedChargeRemaining)|$($b.BatteryStatus)|$($b.EstimatedRunTime)" } else { "NO_BATT" }; $brStr = if ($null -ne $br) { [string]$br } else { "NO_BR" }; "$bStr;;$brStr"\`
    );
    if (batAndBrightRes.ok && batAndBrightRes.stdout) {
      const [batPart, brPart] = batAndBrightRes.stdout.trim().split(';;');
      if (batPart && !batPart.includes('NO_BATT')) {
        const [pctStr, statusStr, minStr] = batPart.split('|');
        const pct = Number(pctStr);
        const status = Number(statusStr);
        const mins = Number(minStr);
        if (Number.isFinite(pct)) batteryPct = Math.min(100, Math.max(0, pct));
        charging = status === 2 || status === 6 || status === 7 || status === 8;
        powerSource = charging ? 'AC' : 'Battery';
        if (!charging && Number.isFinite(mins) && mins > 0 && mins < 10000) {
          estimatedMinutes = mins;
        }
      } else if (batPart?.includes('NO_BATT')) {
        powerSource = 'AC';
      }
      if (brPart && !brPart.includes('NO_BR')) {
        const brNum = Number(brPart);
        if (Number.isFinite(brNum)) {
          brightnessPct = Math.min(100, Math.max(0, Math.round(brNum)));
          lastKnownBrightnessPct = brightnessPct;
        }
      }
    }

    const audioRes = await runPowerShell(\`\${buildWinAudioPsHelper()} [ToshWinAudio]::Get()\`);
    if (audioRes.ok && audioRes.stdout && audioRes.stdout.includes('|')) {
      const [vStr, mStr] = audioRes.stdout.trim().split('|');
      const vNum = Number(vStr);
      if (Number.isFinite(vNum)) {
        volumePct = Math.min(100, Math.max(0, Math.round(vNum)));
        lastKnownVolumePct = volumePct;
      }
      volumeMuted = mStr === '1';
      lastKnownVolumeMuted = volumeMuted;
    }

    const wlan = await runSafe('netsh', ['wlan', 'show', 'interfaces']);
    if (wlan.ok && wlan.stdout) {
      const stateMatch = wlan.stdout.match(/^\\s*State\\s*:\\s*(.+)$/mi);
      const ssidMatch = wlan.stdout.match(/^\\s*SSID\\s*:\\s*(.+)$/mi);
      const sigMatch = wlan.stdout.match(/^\\s*Signal\\s*:\\s*(\\d+)%/mi);
      const radioMatch = wlan.stdout.match(/^\\s*Radio type\\s*:\\s*(.+)$/mi);
      wifiConnected = Boolean(stateMatch && /connected/i.test(stateMatch[1]) && !/disconnected/i.test(stateMatch[1]));
      if (ssidMatch && ssidMatch[1]) wifiSsid = ssidMatch[1].trim();
      if (sigMatch && sigMatch[1]) wifiSignalPct = Number(sigMatch[1]);
      if (radioMatch && radioMatch[1]) wifiStandard = radioMatch[1].trim();
    }

    const btPs = await runPowerShell(
      \`Add-Type -AssemblyName System.Runtime.WindowsRuntime; $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*' })[0]; Function Await($t,$r){$m=$asTaskGeneric.MakeGenericMethod($r);$n=$m.Invoke($null,@($t));$n.Wait(-1)|Out-Null;$n.Result}; [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime]|Out-Null; $rs=Await ([Windows.Devices.Radios.Radio]::GetRadiosAsync()) ([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]); $bt=$rs|Where-Object{$_.Kind -eq 'Bluetooth'}|Select-Object -First 1; if($bt){$bt.State.ToString()}\`
    );
    if (btPs.ok && btPs.stdout) {
      if (/on/i.test(btPs.stdout)) bluetoothEnabled = true;
      else if (/off/i.test(btPs.stdout)) bluetoothEnabled = false;
    }
  } else if (platform === 'darwin') {
    const pm = await runSafe('pmset', ['-g', 'batt']);
    if (pm.ok && pm.stdout) {
      const mPct = pm.stdout.match(/(\\d+)%/);
      if (mPct) batteryPct = Number(mPct[1]);
      charging = /AC Power|charging|charged/i.test(pm.stdout) && !/discharging/i.test(pm.stdout);
      powerSource = /AC Power/i.test(pm.stdout) ? 'AC' : 'Battery';
      const mTime = pm.stdout.match(/(\\d+):(\\d+) remaining/);
      if (mTime) estimatedMinutes = Number(mTime[1]) * 60 + Number(mTime[2]);
    }
    const macVol = await runSafe('osascript', ['-e', 'get {output volume, output muted} of (get volume settings)']);
    if (macVol.ok && macVol.stdout) {
      const parts = macVol.stdout.split(',').map((s) => s.trim());
      const vNum = Number(parts[0]);
      if (Number.isFinite(vNum)) {
        volumePct = Math.min(100, Math.max(0, Math.round(vNum)));
        lastKnownVolumePct = volumePct;
      }
      if (parts[1]) {
        volumeMuted = parts[1] === 'true';
        lastKnownVolumeMuted = volumeMuted;
      }
    }
    const macBr = await runSafe('brightness', ['-l']);
    if (macBr.ok && macBr.stdout) {
      const mBr = macBr.stdout.match(/brightness\\s+([0-9.]+)/i);
      if (mBr) {
        const bNum = Math.round(Number(mBr[1]) * 100);
        if (Number.isFinite(bNum)) {
          brightnessPct = Math.min(100, Math.max(0, bNum));
          lastKnownBrightnessPct = brightnessPct;
        }
      }
    }
    const air = await runSafe('networksetup', ['-getairportnetwork', 'en0']);
    if (air.ok && air.stdout && !/not associated/i.test(air.stdout)) {
      wifiConnected = true;
      wifiSsid = air.stdout.replace(/^Current Wi-Fi Network:\\s*/i, '').trim();
    }
    const bt = await runSafe('blueutil', ['-p']);
    if (bt.ok) bluetoothEnabled = bt.stdout.trim() === '1';
  } else {
    const upw = await runSafe('sh', ['-c', 'cat /sys/class/power_supply/BAT*/capacity 2>/dev/null | head -n1']);
    if (upw.ok && upw.stdout && /^\\d+$/.test(upw.stdout.trim())) {
      batteryPct = Number(upw.stdout.trim());
      const st = await runSafe('sh', ['-c', 'cat /sys/class/power_supply/BAT*/status 2>/dev/null | head -n1']);
      charging = /charging|full/i.test(st.stdout || '');
      powerSource = charging ? 'AC' : 'Battery';
    }
    const linBr = await runSafe('sh', ['-c', 'b=$(cat /sys/class/backlight/*/brightness 2>/dev/null | head -n1); m=$(cat /sys/class/backlight/*/max_brightness 2>/dev/null | head -n1); if [ -n "$b" ] && [ -n "$m" ] && [ "$m" -gt 0 ]; then echo $((b * 100 / m)); fi']);
    if (linBr.ok && linBr.stdout && /^\\d+$/.test(linBr.stdout.trim())) {
      brightnessPct = Math.min(100, Math.max(0, Number(linBr.stdout.trim())));
      lastKnownBrightnessPct = brightnessPct;
    }
    const linVol = await runSafe('pactl', ['get-sink-volume', '@DEFAULT_SINK@']);
    if (linVol.ok && linVol.stdout) {
      const mVol = linVol.stdout.match(/(\\d+)%/);
      if (mVol) {
        volumePct = Math.min(100, Math.max(0, Number(mVol[1])));
        lastKnownVolumePct = volumePct;
      }
      const linMute = await runSafe('pactl', ['get-sink-mute', '@DEFAULT_SINK@']);
      if (linMute.ok && linMute.stdout) {
        volumeMuted = /yes/i.test(linMute.stdout);
        lastKnownVolumeMuted = volumeMuted;
      }
    } else {
      const amx = await runSafe('amixer', ['get', 'Master']);
      if (amx.ok && amx.stdout) {
        const mVol = amx.stdout.match(/\\[(\\d+)%\\]/);
        if (mVol) {
          volumePct = Math.min(100, Math.max(0, Number(mVol[1])));
          lastKnownVolumePct = volumePct;
        }
        volumeMuted = /\\[off\\]/i.test(amx.stdout);
        lastKnownVolumeMuted = volumeMuted;
      }
    }
    const nm = await runSafe('nmcli', ['-t', '-f', 'active,ssid,signal', 'dev', 'wifi']);
    if (nm.ok && nm.stdout) {
      const activeLine = nm.stdout.split('\\n').find((l) => l.startsWith('yes:'));
      if (activeLine) {
        const [, ssid, sig] = activeLine.split(':');
        wifiConnected = true;
        wifiSsid = ssid || 'Wi-Fi';
        if (sig && /^\\d+$/.test(sig)) wifiSignalPct = Number(sig);
      }
    }
    const bt = await runSafe('bluetoothctl', ['show']);
    if (bt.ok && bt.stdout) {
      bluetoothEnabled = /Powered:\\s*yes/i.test(bt.stdout);
    }
  }

  cachedTelemetry = {
    batteryPct,
    charging,
    estimatedMinutes,
    powerSource,
    brightnessPct,
    volumePct,
    volumeMuted,
    wifiConnected,
    wifiSsid,
    wifiSignalPct,
    wifiStandard,
    ethernetConnected,
    bluetoothEnabled,
    ipv4Addresses: ipv4Addresses.slice(0, 4),
  };
  lastTelemetryAt = nowMs;

  return {
    ...cachedTelemetry,
    hostTimeIso: new Date().toISOString(),
    hostTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local',
    uptimeSeconds: Math.round(os.uptime()),
    collectedAt: new Date().toISOString(),
  };
}

async function pollLoop() {
  let nextDelayMs = 1200;
  try {
    const foldersParam = cfg.allowedRoots.join('|');
    const telemetry = getTelemetryFastOrRefresh();
    const url = \`\${cfg.server}/api/bridge/poll?pairId=\${encodeURIComponent(cfg.pairId)}\`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: \`Bearer \${cfg.token}\`,
      },
      body: JSON.stringify({
        platform,
        hostname,
        folders: foldersParam,
        telemetry,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) {
      consecutiveErrors = 0;
      const data = await res.json();
      if (Array.isArray(data.actions) && data.actions.length > 0) {
        const results = [];
        let ackTelemetry = null;
        for (const act of data.actions) {
          console.log('[TOSH PC Agent] Executing:', act.summary);
          const result = await executeAction(act);
          if (result.telemetry) {
            ackTelemetry = result.telemetry;
            delete result.telemetry;
          }
          console.log('[TOSH PC Agent] Result:', result.ok ? 'OK' : 'WARN', '-', result.summary);
          results.push(result);
        }
        await fetch(\`\${cfg.server}/api/bridge/ack?pairId=\${encodeURIComponent(cfg.pairId)}\`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: \`Bearer \${cfg.token}\`,
          },
          body: JSON.stringify({
            results,
            ...(ackTelemetry ? { telemetry: ackTelemetry } : {}),
          }),
          signal: AbortSignal.timeout(10000),
        });
      }
    } else if (res.status === 401) {
      console.error('[TOSH PC Agent] Pairing was unpaired or reset. Generate a new pair token in TOSH Settings.');
      process.exit(1);
    } else {
      consecutiveErrors++;
      nextDelayMs = Math.min(5000, 1500 + consecutiveErrors * 500);
    }
  } catch (err) {
    consecutiveErrors++;
    nextDelayMs = Math.min(5000, 1500 + consecutiveErrors * 500);
    if (consecutiveErrors === 1 || consecutiveErrors % 12 === 0) {
      console.warn('[TOSH PC Agent] Waiting for network/server:', err?.message || err);
    }
  }
  setTimeout(pollLoop, nextDelayMs);
}

console.log(\`TOSH PC Companion Agent v4.2 online (\${hostname} · \${platform})\`);
console.log(\`Permitted folders: \${cfg.allowedRoots.join(', ')}\`);
pollLoop();
`;
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tosh-pc-agent.mjs"');
    res.send(agentScript);
  });

  const httpServer = http.createServer(app);

  if (isProd) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`TOSH OS Operator running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start TOSH server:', err);
  process.exit(1);
});
