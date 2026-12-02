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
  executedActions: Array<{ tool: string; summary: string; payload: Record<string, unknown> }>,
  authorizationRequests: Array<{ appName: string }>,
  webSummaries: string[]
): string {
  const parts: string[] = [];

  if (webSummaries.length > 0) {
    parts.push(webSummaries.join('\n\n'));
  }

  const nonWeb = executedActions.filter((a) => a.tool !== 'web_research');
  if (nonWeb.length > 0) {
    parts.push(nonWeb.map((a) => a.summary).join('. ') + '.');
  }

  if (authorizationRequests.length > 0) {
    parts.push(
      `Authorization required for ${authorizationRequests.map((r) => r.appName).join(', ')} before I can proceed.`
    );
  }

  return parts.join(' ').trim() || 'Completed the requested operations.';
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
            'Focus a specific app window on the device viewport: "settings", "files", "vision", "terminal", "browser", "calendar", "media", "mail".',
        },
      },
    },
  },
  {
    name: 'organize_files',
    description:
      'Organize, move, rename, create, or delete files across folders (Downloads, Desktop, Documents, Media, Projects). Requires the "files" app to be authorized.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description:
            'Operation type: "batch_move" (organize multiple files into folders/subfolders), "rename", "create_file", or "delete".',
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
          description: 'For "create_file": the new filename.',
        },
        folder: {
          type: Type.STRING,
          description: 'For "create_file": target folder.',
        },
        content: {
          type: Type.STRING,
          description: 'For "create_file": text preview/content of the new file.',
        },
        deleteFileId: {
          type: Type.STRING,
          description: 'For "delete": file ID to remove.',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'control_app',
    description:
      'Operate a specific application in real time (mail, calendar, media, terminal). Requires that specific appId to be authorized.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        appId: {
          type: Type.STRING,
          description: 'Target app ID: "mail", "calendar", "media", or "terminal".',
        },
        command: {
          type: Type.STRING,
          description:
            'Action to execute. mail: "draft_email" | "send_email" | "mark_all_read"; calendar: "create_event" | "add_task" | "complete_task"; media: "play" | "pause" | "next_track" | "select_track"; terminal: "run_shell".',
        },
        to: { type: Type.STRING, description: 'Recipient email address (for mail).' },
        subject: { type: Type.STRING, description: 'Email subject or event/task title.' },
        body: { type: Type.STRING, description: 'Email body text or shell command string.' },
        time: { type: Type.STRING, description: 'Event time range (e.g., "15:30 – 16:00").' },
        location: { type: Type.STRING, description: 'Event location.' },
        taskId: { type: Type.STRING, description: 'Task ID to complete.' },
        trackQuery: { type: Type.STRING, description: 'Track title or index to play.' },
      },
      required: ['appId', 'command'],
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
    name: 'request_app_authorization',
    description:
      'Call this if the user wants to perform an operation on an app that is currently NOT authorized (authorized: false).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        appId: {
          type: Type.STRING,
          description: 'The unauthorized appId required ("mail", "settings", "files", "vision", "terminal", "browser", "calendar", "media").',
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
  }>;
  apps?: AppPayloadItem[];
  appContext?: Record<string, unknown>;
  screenFrame?: string;
}

async function startServer() {
  const app = express();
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

      const nvidiaKey = getNvidiaApiKey();
      const groqKey = getGroqApiKey();
      const deviceTarget = body.deviceTarget === 'phone' ? 'phone' : 'pc';
      const apps = Array.isArray(body.apps) ? body.apps : [];
      const appMap = new Map<string, AppPayloadItem>(apps.map((a) => [a.id, a]));

      const systemInstruction = [
        'You are TOSH, an intelligent, calm, precision-engineered personal OS operator managing the user’s PC and Phone in real time.',
        'Style: concise, direct, warm-professional, zero theatrical fluff or sci-fi clichés. Speak like a hyper-capable chief of staff operating real hardware and software.',
        `Active target device: ${deviceTarget.toUpperCase()}.`,
        `Current OS state (${deviceTarget}): ${JSON.stringify(body.systemState || {})}`,
        `App Authorization Matrix: ${JSON.stringify(apps.map((a) => ({ id: a.id, name: a.name, authorized: a.authorized })))}`,
        `Current Files (${body.files?.length || 0} items): ${JSON.stringify(body.files || [])}`,
        `Live App Context (emails, events, tasks, media): ${JSON.stringify(body.appContext || {})}`,
        'RULES:',
        '1. When the user asks to change settings (brightness, volume, night shift, dark/light mode, DND, Wi-Fi, Bluetooth, power mode, lock screen), organize/move/create/delete files, or control apps (mail, calendar, tasks, media, terminal, web research), ALWAYS call the corresponding function tools.',
        '2. NEVER pretend to execute an action for an app whose `authorized` flag is `false`. If an app is unauthorized, call `request_app_authorization` (or attempt the tool—authorization is checked) and clearly tell the user you paused pending their authorization.',
        '3. If a screen image frame is attached, inspect the visual contents carefully and answer or act directly based on what you see on screen.',
        '4. When organizing a messy folder like Downloads, inspect the exact `fileId`s and group them logically into Documents, Media, Projects, or subPaths (e.g., Invoices, Installers, Audio) using `organize_files` with `action: "batch_move"`.',
        '5. Keep final spoken/displayed responses crisp (1-3 sentences unless summarizing a detailed screen or search result).',
      ].join('\n');

      const executedActions: Array<{
        id: string;
        tool: string;
        appId: string;
        summary: string;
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
      const webSummaries: string[] = [];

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
            if (!researched && nvidiaKey) {
              try {
                const fallbackResearch = await generateWithNvidia({
                  nvidiaKey,
                  systemInstruction:
                    'Provide a concise, accurate factual briefing answering the user query in 2-4 sentences.',
                  history: [],
                  prompt: query,
                  includeTools: false,
                });
                if (fallbackResearch.text) {
                  webSummaries.push(fallbackResearch.text);
                  researched = true;
                }
              } catch {
                // Fall back to Groq if available
              }
            }
            if (!researched && groqKey) {
              const fallbackResearch = await generateWithGroq({
                groqKey,
                systemInstruction:
                  'Provide a concise, accurate factual briefing answering the user query in 2-4 sentences.',
                history: [],
                prompt: query,
                includeTools: false,
              });
              if (fallbackResearch.text) {
                webSummaries.push(fallbackResearch.text);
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

          let summary = `Executed ${callName}`;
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
            summary =
              changes.length > 0
                ? `Set ${changes.join(', ')} on ${targetLabel}`
                : `Updated system settings on ${targetLabel}`;
          } else if (callName === 'organize_files') {
            const ops = Array.isArray(args.operations) ? args.operations.length : 1;
            summary =
              args.action === 'batch_move'
                ? `Organized ${ops} file${ops === 1 ? '' : 's'}`
                : args.action === 'create_file'
                ? `Created ${String(args.fileName || 'file')}`
                : `Updated files (${String(args.action)})`;
          } else if (callName === 'control_app') {
            summary = `${appInfo?.name || requiredAppId}: ${String(args.command)}`;
          }

          executedActions.push({
            id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            tool: callName,
            appId: requiredAppId,
            summary,
            payload: { ...args, targetDevice: args.targetDevice || deviceTarget },
            timestamp: now,
          });
        }

        if (!finalText) {
          finalText = buildActionSummary(executedActions, authorizationRequests, webSummaries);
        }
      }

      if (!finalText) {
        finalText = 'Completed the requested operations.';
      }

      res.json({
        replyText: finalText,
        executedActions,
        authorizationRequests,
        citations: citations.slice(0, 5),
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
    queue: BridgeQueuedAction[];
    recentExecutions: Array<{ id: string; summary: string; ok: boolean; at: string }>;
  }

  const bridgeSessions = new Map<string, BridgeSession>();
  const ALLOWED_BRIDGE_TOOLS = new Set(['update_system_setting', 'organize_files', 'control_app']);

  function pruneBridgeSessions() {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [id, sess] of bridgeSessions.entries()) {
      if (sess.createdAt < cutoff) bridgeSessions.delete(id);
    }
    if (bridgeSessions.size > 50) {
      const oldest = Array.from(bridgeSessions.keys()).slice(0, bridgeSessions.size - 50);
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

  function extractBridgeAuth(req: express.Request): { pairId: string; token: string } {
    const pairId = String(req.query.pairId || req.body?.pairId || req.headers['x-bridge-pair'] || '').trim();
    const authHeader = String(req.headers.authorization || '');
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const headerToken = String(req.headers['x-bridge-token'] || '');
    return { pairId, token: bearer || headerToken };
  }

  app.post('/api/bridge/pair', (_req, res) => {
    pruneBridgeSessions();
    const pairId = `pc-${crypto.randomBytes(4).toString('hex')}`;
    const token = crypto.randomBytes(24).toString('hex');
    const now = Date.now();
    bridgeSessions.set(pairId, {
      pairId,
      token,
      createdAt: now,
      lastSeen: 0,
      queue: [],
      recentExecutions: [],
    });
    res.json({ pairId, token });
  });

  app.post('/api/bridge/unpair', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = bridgeSessions.get(pairId);
    if (!session || !tokensMatch(session.token, token)) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    bridgeSessions.delete(pairId);
    res.json({ ok: true });
  });

  app.get('/api/bridge/status', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = bridgeSessions.get(pairId);
    if (!session || !tokensMatch(session.token, token)) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    const connected = session.lastSeen > 0 && Date.now() - session.lastSeen < 15000;
    res.json({
      connected,
      lastSeen: session.lastSeen ? new Date(session.lastSeen).toISOString() : undefined,
      agentPlatform: session.agentPlatform,
      agentHostname: session.agentHostname,
      pendingCount: session.queue.length,
      recentExecutions: session.recentExecutions,
    });
  });

  app.post('/api/bridge/enqueue', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = bridgeSessions.get(pairId);
    if (!session || !tokensMatch(session.token, token)) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    const actions = Array.isArray(req.body?.actions) ? req.body.actions : [];
    let queued = 0;
    for (const raw of actions) {
      if (!raw || typeof raw !== 'object') continue;
      const a = raw as Record<string, unknown>;
      const tool = String(a.tool || '');
      if (!ALLOWED_BRIDGE_TOOLS.has(tool)) continue;
      const payload = (a.payload && typeof a.payload === 'object' ? a.payload : {}) as Record<string, unknown>;
      if (payload.targetDevice === 'phone') continue;
      session.queue.push({
        id: String(a.id || `br-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`),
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
    res.json({ queued });
  });

  app.get('/api/bridge/poll', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = bridgeSessions.get(pairId);
    if (!session || !tokensMatch(session.token, token)) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    session.lastSeen = Date.now();
    if (typeof req.query.platform === 'string') {
      session.agentPlatform = req.query.platform.slice(0, 32);
    }
    if (typeof req.query.hostname === 'string') {
      session.agentHostname = req.query.hostname.slice(0, 64);
    }
    const batch = session.queue.splice(0, 10);
    res.json({ actions: batch });
  });

  app.post('/api/bridge/ack', (req, res) => {
    const { pairId, token } = extractBridgeAuth(req);
    const session = bridgeSessions.get(pairId);
    if (!session || !tokensMatch(session.token, token)) {
      res.status(401).json({ error: 'Invalid bridge credentials.' });
      return;
    }
    session.lastSeen = Date.now();
    const results = Array.isArray(req.body?.results) ? req.body.results : [];
    const nowLabel = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    for (const r of results) {
      if (!r || typeof r !== 'object') continue;
      const item = r as Record<string, unknown>;
      session.recentExecutions.unshift({
        id: String(item.id || Date.now()),
        summary: String(item.summary || 'Action completed'),
        ok: Boolean(item.ok),
        at: nowLabel,
      });
    }
    session.recentExecutions = session.recentExecutions.slice(0, 12);
    res.json({ ok: true });
  });

  app.get('/api/bridge/agent.mjs', (_req, res) => {
    const agentScript = `#!/usr/bin/env node
// TOSH PC Companion Agent (Windows / macOS / Linux)
// Run: node tosh-pc-agent.mjs --server="https://..." --pair="pc-..." --token="..."
import { execFile } from 'node:child_process';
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
  return {
    server: (args.server || process.env.TOSH_SERVER_URL || 'http://localhost:3000').replace(/\\/$/, ''),
    pairId: args.pair || process.env.TOSH_PAIR_ID || '',
    token: args.token || process.env.TOSH_BRIDGE_TOKEN || '',
    sandboxDir: path.resolve(args.sandbox || process.env.TOSH_SANDBOX_DIR || path.join(os.homedir(), 'Downloads', 'TOSH-Workspace')),
  };
}

const cfg = parseArgs();
if (!cfg.pairId || !cfg.token) {
  console.error('Missing --pair or --token. Copy the exact command from TOSH > Settings > Native Device Bridge.');
  process.exit(1);
}

const platform = os.platform();
const hostname = os.hostname();

function resolveInsideSandbox(relTarget) {
  const resolved = path.resolve(cfg.sandboxDir, relTarget);
  if (resolved !== cfg.sandboxDir && !resolved.startsWith(cfg.sandboxDir + path.sep)) {
    throw new Error('Blocked path outside sandbox directory.');
  }
  return resolved;
}

async function runSafe(bin, args) {
  try {
    await execFileAsync(bin, args, { timeout: 6000 });
    return true;
  } catch {
    return false;
  }
}

async function applySettings(p) {
  const notes = [];
  if (typeof p.volume === 'number') {
    const vol = Math.min(100, Math.max(0, Math.round(p.volume)));
    if (platform === 'darwin') {
      await runSafe('osascript', ['-e', \`set volume output volume \${vol}\`]);
    } else if (platform === 'linux') {
      await runSafe('pactl', ['set-sink-volume', '@DEFAULT_SINK@', \`\${vol}%\`]);
    } else if (platform === 'win32') {
      await runSafe('powershell', ['-NoProfile', '-Command', \`$w=New-Object -ComObject WScript.Shell;1..50|%{$w.SendKeys([char]174)};1..\${Math.round(vol/2)}|%{$w.SendKeys([char]175)}\`]);
    }
    notes.push(\`volume=\${vol}%\`);
  }

  if (typeof p.darkMode === 'boolean') {
    if (platform === 'darwin') {
      await runSafe('osascript', ['-e', \`tell app "System Events" to tell appearance preferences to set dark mode to \${p.darkMode}\`]);
    } else if (platform === 'win32') {
      const val = p.darkMode ? '0' : '1';
      await runSafe('reg', ['add', 'HKCU\\\\Software\\\\Microsoft\\\\Windows\\\\CurrentVersion\\\\Themes\\\\Personalize', '/v', 'AppsUseLightTheme', '/t', 'REG_DWORD', '/d', val, '/f']);
    } else if (platform === 'linux') {
      await runSafe('gsettings', ['set', 'org.gnome.desktop.interface', 'color-scheme', p.darkMode ? 'prefer-dark' : 'default']);
    }
    notes.push(\`darkMode=\${p.darkMode}\`);
  }

  if (p.screenLock === true) {
    if (platform === 'darwin') {
      await runSafe('pmset', ['displaysleepnow']);
    } else if (platform === 'win32') {
      await runSafe('rundll32.exe', ['user32.dll,LockWorkStation']);
    } else if (platform === 'linux') {
      await runSafe('loginctl', ['lock-session']);
    }
    notes.push('screenLocked');
  }

  if (typeof p.activeWindow === 'string') {
    const appMapDarwin = {
      settings: 'System Settings',
      files: 'Finder',
      terminal: 'Terminal',
      browser: 'Safari',
      mail: 'Mail',
      calendar: 'Calendar',
      media: 'Music',
    };
    const appName = appMapDarwin[p.activeWindow];
    if (appName && platform === 'darwin') {
      await runSafe('open', ['-a', appName]);
      notes.push(\`opened \${appName}\`);
    }
  }

  return notes.length ? notes.join(', ') : 'Settings synced on PC';
}

async function handleOrganizeFiles(p) {
  await fs.mkdir(cfg.sandboxDir, { recursive: true });
  if (p.action === 'create_file' && typeof p.fileName === 'string') {
    const folder = typeof p.folder === 'string' ? p.folder : 'Documents';
    const safeName = path.basename(p.fileName);
    const dir = resolveInsideSandbox(folder);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(resolveInsideSandbox(path.join(folder, safeName)), String(p.content || ''), 'utf8');
    return \`Created \${safeName} in \${folder}\`;
  }
  return 'File workspace synced inside ' + cfg.sandboxDir;
}

async function executeAction(action) {
  if (action.tool === 'update_system_setting') {
    const detail = await applySettings(action.payload || {});
    return { id: action.id, ok: true, summary: \`PC: \${detail}\` };
  }
  if (action.tool === 'organize_files') {
    const detail = await handleOrganizeFiles(action.payload || {});
    return { id: action.id, ok: true, summary: detail };
  }
  return { id: action.id, ok: true, summary: \`PC acknowledged: \${action.summary}\` };
}

async function pollLoop() {
  try {
    const url = \`\${cfg.server}/api/bridge/poll?pairId=\${encodeURIComponent(cfg.pairId)}&platform=\${encodeURIComponent(platform)}&hostname=\${encodeURIComponent(hostname)}\`;
    const res = await fetch(url, {
      headers: { Authorization: \`Bearer \${cfg.token}\` },
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.actions) && data.actions.length > 0) {
        const results = [];
        for (const act of data.actions) {
          console.log('[TOSH PC Agent] Executing:', act.summary);
          results.push(await executeAction(act));
        }
        await fetch(\`\${cfg.server}/api/bridge/ack?pairId=\${encodeURIComponent(cfg.pairId)}\`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: \`Bearer \${cfg.token}\`,
          },
          body: JSON.stringify({ results }),
        });
      }
    } else if (res.status === 401) {
      console.error('[TOSH PC Agent] Pairing expired or unpaired. Generate a new pair token in TOSH Settings.');
      process.exit(1);
    }
  } catch (err) {
    console.warn('[TOSH PC Agent] Poll error:', err?.message || err);
  }
  setTimeout(pollLoop, 2500);
}

console.log(\`TOSH PC Companion Agent online (\${hostname} · \${platform})\`);
console.log(\`Sandboxed file workspace: \${cfg.sandboxDir}\`);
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
