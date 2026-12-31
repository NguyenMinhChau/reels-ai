import { get as idbGet, set as idbSet } from 'idb-keyval';
import { hashString } from '@/lib/utils';
import { useStudioStore } from '@/store/useStudioStore';
import type { BgmStyle, SceneItem, TtsEngine, VoiceEmotion, VoiceRole } from '@/types/studio';

const audioMemoryCache = new Map<string, ArrayBuffer>();

const EMOTION_STYLE_MAP: Record<VoiceEmotion, string> = {
  natural: 'natural, clear, authentic human storytelling',
  cheerful: 'cheerful, energetic, upbeat and engaging',
  warm: 'warm, heartfelt, intimate storytelling',
  dramatic: 'dramatic, intense, gripping and suspenseful',
  funny: 'playful, witty, lively and expressive'
};

const GEMINI_MALE_VOICES = new Set(['Charon', 'Fenrir', 'Puck', 'Orus']);

export function resolveViVoiceForRole(role: VoiceRole | undefined, defaultVoice: string): string {
  if (role === 'female') return 'vi-VN-HoaiMyNeural';
  if (role === 'male') return 'vi-VN-NamMinhNeural';
  return defaultVoice || 'vi-VN-HoaiMyNeural';
}

export function resolveGeminiVoiceForRole(role: VoiceRole | undefined, defaultVoice: string): string {
  const base = defaultVoice || 'Aoede';
  if (role === 'female') {
    if (GEMINI_MALE_VOICES.has(base)) return 'Aoede';
    return base === 'Aoede' ? 'Kore' : 'Aoede';
  }
  if (role === 'male') {
    if (GEMINI_MALE_VOICES.has(base)) {
      return base === 'Charon' ? 'Fenrir' : 'Charon';
    }
    return 'Charon';
  }
  return base;
}

export function resolveOpenAiVoiceForRole(role: VoiceRole | undefined): string {
  if (role === 'female') return 'shimmer';
  if (role === 'male') return 'onyx';
  return 'nova';
}

function buildGeminiExpressiveInput(params: {
  text: string;
  emotion: VoiceEmotion;
  rate: number;
}): { formattedText: string; style: string } {
  const speedRatio = Math.max(0.8, Math.min(1.35, params.rate || 1.0));
  const speedHint =
    speedRatio >= 1.14
      ? 'slightly brisk, steady, and uniform pace'
      : speedRatio <= 0.92
        ? 'slightly relaxed, steady, and uniform pace'
        : 'steady, medium, and completely consistent conversational pace';

  // Keep punctuation natural and omit varying per-scene speed directives so tempo stays rock-solid
  const formattedText = params.text
    .replace(/\s*[—–]\s*/g, ', ')
    .replace(/\.\.\.\s*/g, '... ')
    .replace(/\s+/g, ' ')
    .trim();

  const style = `${EMOTION_STYLE_MAP[params.emotion]}. Maintain a ${speedHint} throughout every sentence — smooth, clear, consistent Vietnamese narration without sudden speedups or slowdowns.`;
  return { formattedText, style };
}

function normalizeAudioBuffer(buffer: AudioBuffer): void {
  const data = buffer.getChannelData(0);
  if (data.length === 0) return;
  let activeSumSq = 0;
  let activeCount = 0;
  for (let i = 0; i < data.length; i++) {
    const a = Math.abs(data[i]);
    if (a > 0.012) {
      activeSumSq += data[i] * data[i];
      activeCount++;
    }
  }
  if (activeCount < 64) return;
  const rms = Math.sqrt(activeSumSq / activeCount);
  const gain = Math.max(0.45, Math.min(2.2, 0.13 / Math.max(0.01, rms)));
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const channelData = buffer.getChannelData(ch);
    for (let i = 0; i < channelData.length; i++) {
      channelData[i] = Math.max(-0.92, Math.min(0.92, channelData[i] * gain));
    }
  }
}

export function trimAudioSilence(buffer: AudioBuffer, audioCtx: AudioContext): AudioBuffer {
  const data = buffer.getChannelData(0);
  const threshold = 0.006;
  let start = 0;
  let end = data.length - 1;
  while (start < data.length && Math.abs(data[start]) < threshold) start++;
  while (end > start && Math.abs(data[end]) < threshold) end--;

  // Leave generous breath tails and smooth edge micro-fades so scene transitions never click or clip
  const headPad = Math.floor(buffer.sampleRate * 0.04);
  const tailPad = Math.floor(buffer.sampleRate * 0.14);
  const sIdx = Math.max(0, start - headPad);
  const eIdx = Math.min(data.length, end + tailPad);
  if (eIdx - sIdx < buffer.sampleRate * 0.2) return buffer;

  const len = eIdx - sIdx;
  const fadeIn = Math.min(Math.floor(buffer.sampleRate * 0.015), Math.floor(len * 0.15));
  const fadeOut = Math.min(Math.floor(buffer.sampleRate * 0.025), Math.floor(len * 0.2));

  const out = audioCtx.createBuffer(buffer.numberOfChannels, len, buffer.sampleRate);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const slice = new Float32Array(buffer.getChannelData(ch).subarray(sIdx, eIdx));
    for (let i = 0; i < fadeIn; i++) {
      slice[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeIn));
    }
    for (let i = 0; i < fadeOut; i++) {
      const idx = len - 1 - i;
      slice[idx] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeOut));
    }
    out.copyToChannel(slice, ch);
  }
  normalizeAudioBuffer(out);
  return out;
}

/**
 * Creates a single shared VoiceStudio mastering chain so multiple scene buffers
 * share one smooth compressor & EQ bus instead of allocating per-scene chains.
 */
export function createVoiceMasteringBus(
  audioCtx: BaseAudioContext,
  destination: AudioNode,
  enabled: boolean
): AudioNode {
  const inputGain = audioCtx.createGain();
  inputGain.gain.value = 1.0;
  connectWithMastering(audioCtx, inputGain, destination, enabled);
  return inputGain;
}

/**
 * VoiceStudio Studio Mastering Chain: Warmth High-Shelf + Presence + Dynamics Compressor
 */
export function connectWithMastering(
  audioCtx: BaseAudioContext,
  sourceNode: AudioNode,
  destination: AudioNode,
  enabled: boolean
): void {
  if (!enabled) {
    sourceNode.connect(destination);
    return;
  }
  const highpass = audioCtx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 85;

  const presence = audioCtx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 3200;
  presence.gain.value = 2.8;
  presence.Q.value = 1.0;

  const comp = audioCtx.createDynamicsCompressor();
  comp.threshold.value = -18;
  comp.knee.value = 18;
  comp.ratio.value = 3.5;
  comp.attack.value = 0.004;
  comp.release.value = 0.16;

  sourceNode.connect(highpass);
  highpass.connect(presence);
  presence.connect(comp);
  comp.connect(destination);
}

// Only Gemini 3.8 TTS models support turn-level speech_metadata + consistent high-fidelity Vietnamese
const GEMINI_TTS_MODELS = [
  'gemini-3.8-flash-lite-tts',
  'gemini-3.8-flash-tts'
] as const;

const geminiModelCooldownUntil = new Map<string, number>();

/**
 * Computes a normalized cumulative vocal-energy curve [0..1] across an AudioBuffer
 * so captions follow real spoken syllables & breathing pauses instead of lagging behind trailing silence.
 */
export function computeSpeechProgressLut(buffer: AudioBuffer, steps = 64): number[] {
  const data = buffer.getChannelData(0);
  const len = data.length;
  if (len === 0) return Array.from({ length: steps + 1 }, (_, i) => i / steps);

  const win = Math.max(1, Math.floor(len / steps));
  const energies: number[] = [];
  let sum = 0;

  for (let i = 0; i < steps; i++) {
    const start = i * win;
    const end = i === steps - 1 ? len : Math.min(len, start + win);
    let sq = 0;
    for (let j = start; j < end; j++) {
      const s = data[j];
      sq += s * s;
    }
    const rms = Math.sqrt(sq / Math.max(1, end - start));
    const active = rms > 0.014 ? Math.pow(rms, 0.72) : 0;
    energies.push(active);
    sum += active;
  }

  if (sum <= 1e-6) {
    return Array.from({ length: steps + 1 }, (_, i) => i / steps);
  }

  const lut = [0];
  let acc = 0;
  for (let i = 0; i < steps; i++) {
    acc += energies[i];
    lut.push(Math.round((acc / sum) * 10000) / 10000);
  }
  lut[lut.length - 1] = 1;
  return lut;
}

export async function synthesizeSceneSpeech(params: {
  text: string;
  engine: TtsEngine;
  viVoice: string;
  geminiVoice: string;
  geminiModel?: string;
  voiceRole?: VoiceRole;
  emotion?: VoiceEmotion;
  rate: number;
  sceneIndex?: number;
  totalScenes?: number;
  allowFallback?: boolean;
  allowMacFallback?: boolean;
  audioCtx: AudioContext;
  signal?: AbortSignal;
}): Promise<{ buffer: AudioBuffer; audioUrl: string; voiceUsed: string; speechProgressLut: number[] }> {
  const cleanText = String(params.text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
  if (!cleanText) throw new Error('Lời thoại trống');

  const emotion = params.emotion || 'natural';
  const resolvedViVoice = resolveViVoiceForRole(params.voiceRole, params.viVoice);
  const resolvedGeminiVoice = resolveGeminiVoiceForRole(params.voiceRole, params.geminiVoice);
  const resolvedOpenAiVoice = resolveOpenAiVoiceForRole(params.voiceRole);
  const allowFallback = params.allowFallback ?? true;

  const activeVoiceLabel =
    params.engine === 'gemini-tts'
      ? resolvedGeminiVoice
      : params.engine === 'openai-tts'
        ? resolvedOpenAiVoice
        : resolvedViVoice;

  const modelCacheKey = params.engine === 'gemini-tts' ? params.geminiModel || 'auto' : 'std';
  const cacheKey = `tts:v4:${params.engine}:${modelCacheKey}:${activeVoiceLabel}:${emotion}:${params.rate}:${hashString(cleanText)}`;

  const decodeAndWrap = async (rawBuf: ArrayBuffer, voiceUsed: string) => {
    const decoded = await params.audioCtx.decodeAudioData(rawBuf.slice(0));
    const trimmed = trimAudioSilence(decoded, params.audioCtx);
    const speechProgressLut = computeSpeechProgressLut(trimmed, 64);
    const wavBlob = audioBufferToWavBlob(trimmed);
    const audioUrl = URL.createObjectURL(wavBlob);
    return { buffer: trimmed, audioUrl, voiceUsed, speechProgressLut };
  };

  if (audioMemoryCache.has(cacheKey)) {
    return decodeAndWrap(audioMemoryCache.get(cacheKey)!, activeVoiceLabel);
  }

  const cachedIdb = await idbGet<ArrayBuffer>(cacheKey).catch(() => undefined);
  if (cachedIdb && cachedIdb.byteLength > 64) {
    audioMemoryCache.set(cacheKey, cachedIdb);
    return decodeAndWrap(cachedIdb, activeVoiceLabel);
  }

  const { geminiKey, openaiKey, studioPin, capabilities } = useStudioStore.getState();

  const tryOpenAiTts = async () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (openaiKey.trim()) headers['x-openai-key'] = openaiKey.trim();
    if (studioPin.trim()) headers['x-studio-token'] = studioPin.trim();
    const res = await fetch('/api/openai?endpoint=audio/speech', {
      method: 'POST',
      headers,
      signal: params.signal,
      body: JSON.stringify({
        model: 'tts-1',
        voice: resolvedOpenAiVoice,
        input: cleanText,
        speed: Math.max(0.5, Math.min(2.0, params.rate)),
        response_format: 'mp3'
      })
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `OpenAI TTS HTTP ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    audioMemoryCache.set(cacheKey, buf);
    idbSet(cacheKey, buf).catch(() => {});
    return decodeAndWrap(buf, resolvedOpenAiVoice);
  };

  const tryGeminiTts = async () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (geminiKey.trim()) headers['x-goog-api-key'] = geminiKey.trim();
    if (studioPin.trim()) headers['x-studio-token'] = studioPin.trim();
    const { formattedText, style } = buildGeminiExpressiveInput({
      text: cleanText,
      emotion,
      rate: params.rate
    });

    const candidateModels: string[] = params.geminiModel
      ? [params.geminiModel]
      : [...GEMINI_TTS_MODELS].filter((m) => (geminiModelCooldownUntil.get(m) || 0) <= Date.now());

    for (const ttsModel of candidateModels) {
      if ((geminiModelCooldownUntil.get(ttsModel) || 0) > Date.now()) continue;
      // Official Gemini 3.8 TTS Interactions API with uniform steady style
      const interRes = await fetch('/api/gemini?sub=interactions', {
        method: 'POST',
        headers,
        signal: params.signal,
        body: JSON.stringify({
          model: ttsModel,
          input: [
            {
              type: 'user_input',
              content: [
                {
                  type: 'text',
                  text: formattedText,
                  annotations: [{ type: 'speech_metadata', style }]
                }
              ]
            }
          ],
          response_format: { type: 'audio' },
          generation_config: {
            speech_config: [{ voice: resolvedGeminiVoice }]
          }
        })
      });

      if (interRes.status === 429 || interRes.status === 503) {
        geminiModelCooldownUntil.set(ttsModel, Date.now() + 90_000);
        continue;
      }

      if (interRes.ok) {
        const data = await interRes.json();
        const steps = Array.isArray(data?.steps) ? data.steps : [];
        for (let i = steps.length - 1; i >= 0; i--) {
          for (const part of steps[i]?.content || []) {
            if (part?.data && (part.type === 'audio' || String(part.mime_type || '').startsWith('audio/'))) {
              const rawBytes = Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0));
              const mime = String(part.mime_type || '').toLowerCase();
              const audioBuf = mime.includes('wav') || mime.includes('mp3') || mime.includes('mpeg')
                ? rawBytes.buffer
                : await pcm16ToWavBlob(rawBytes, 24000).arrayBuffer();
              audioMemoryCache.set(cacheKey, audioBuf);
              idbSet(cacheKey, audioBuf).catch(() => {});
              return decodeAndWrap(audioBuf, resolvedGeminiVoice);
            }
          }
        }
      }
    }
    return null;
  };

  if (params.engine === 'openai-tts') {
    return tryOpenAiTts();
  }

  if (params.engine === 'gemini-tts') {
    const gRes = await tryGeminiTts();
    if (gRes) return gRes;
    if (!allowFallback) {
      throw new Error('Gemini 3.8 TTS tạm thời không phản hồi.');
    }
  }

  // Edge Neural TTS ($0): normalize dash pauses slightly while keeping exact uniform voice & speed
  const edgeText = cleanText.replace(/\s*[—–]\s*/g, ', ').replace(/\.\.\.\s*/g, ', ');
  const res = await fetch('/api/vi-tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: params.signal,
    body: JSON.stringify({
      text: edgeText,
      voice: resolvedViVoice,
      rate: params.rate || 1.0,
      allowMacFallback: Boolean(params.allowMacFallback)
    })
  });
  if (res.ok) {
    const buf = await res.arrayBuffer();
    audioMemoryCache.set(cacheKey, buf);
    idbSet(cacheKey, buf).catch(() => {});
    return decodeAndWrap(buf, resolvedViVoice);
  }

  if (!allowFallback) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error || `Edge TTS HTTP ${res.status}`);
  }

  if (capabilities.geminiConfigured || geminiKey.trim()) {
    const gFallback = await tryGeminiTts().catch(() => null);
    if (gFallback) return gFallback;
  }
  if (capabilities.openaiConfigured || openaiKey.trim()) {
    try {
      return await tryOpenAiTts();
    } catch {
      // Fall through to Edge TTS error below
    }
  }

  const err = await res.json().catch(() => ({}));
  throw new Error(err?.error || `Edge TTS HTTP ${res.status}`);
}

function sliceAudioBuffer(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number,
  audioCtx: AudioContext
): AudioBuffer {
  const sr = buffer.sampleRate;
  const sIdx = Math.max(0, Math.floor(startSec * sr));
  const eIdx = Math.min(buffer.length, Math.ceil(endSec * sr));
  const raw = audioCtx.createBuffer(buffer.numberOfChannels, Math.max(1, eIdx - sIdx), sr);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    raw.copyToChannel(buffer.getChannelData(ch).subarray(sIdx, eIdx), ch);
  }
  return trimAudioSilence(raw, audioCtx);
}

/**
 * Splits a single continuous multi-scene AudioBuffer cleanly at N-1 real silence pauses
 * matching cumulative spoken character offsets via order-preserving dynamic programming.
 */
function splitMasterBufferAtPauses(
  master: AudioBuffer,
  scenes: SceneItem[],
  audioCtx: AudioContext
): AudioBuffer[] | null {
  const n = scenes.length;
  if (n <= 1) return [master];

  const data = master.getChannelData(0);
  const sr = master.sampleRate;
  const totalSec = master.duration;
  const stepSamples = Math.max(1, Math.floor(sr * 0.02)); // 20ms windows

  // Detect all silence valleys >= 140ms (7 consecutive quiet windows)
  const valleys: Array<{ midSec: number; durSec: number }> = [];
  let quietRunStart = -1;
  const numWins = Math.floor(data.length / stepSamples);

  for (let w = 0; w < numWins; w++) {
    let peak = 0;
    const base = w * stepSamples;
    for (let j = 0; j < stepSamples; j++) {
      const v = Math.abs(data[base + j]);
      if (v > peak) peak = v;
    }
    if (peak < 0.014) {
      if (quietRunStart < 0) quietRunStart = w;
    } else if (quietRunStart >= 0) {
      const lenWins = w - quietRunStart;
      if (lenWins >= 7) {
        const sSec = (quietRunStart * stepSamples) / sr;
        const eSec = (w * stepSamples) / sr;
        // Skip leading/trailing outer silence margins
        if (sSec > 0.35 && eSec < totalSec - 0.35) {
          valleys.push({ midSec: (sSec + eSec) / 2, durSec: eSec - sSec });
        }
      }
      quietRunStart = -1;
    }
  }

  if (valleys.length < n - 1) return null;

  // Expected normalized split positions based on clean syllable/char counts
  const cleanCounts = scenes.map((s) =>
    Math.max(4, s.text.replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').replace(/\s+/g, ' ').trim().length)
  );
  const totalChars = cleanCounts.reduce((a, b) => a + b, 0);
  const targets: number[] = [];
  let acc = 0;
  for (let i = 0; i < n - 1; i++) {
    acc += cleanCounts[i];
    targets.push((acc / totalChars) * totalSec);
  }

  // Order-preserving DP over valleys to pick N-1 distinct boundary pauses closest to targets
  const M = valleys.length;
  const K = n - 1;
  const dp: number[][] = Array.from({ length: K }, () => Array(M).fill(Infinity));
  const parent: number[][] = Array.from({ length: K }, () => Array(M).fill(-1));

  for (let j = 0; j < M; j++) {
    const err = Math.abs(valleys[j].midSec - targets[0]) / totalSec;
    const pauseBonus = Math.min(0.12, valleys[j].durSec * 0.12);
    dp[0][j] = err - pauseBonus;
  }

  for (let k = 1; k < K; k++) {
    for (let j = k; j < M; j++) {
      const err = Math.abs(valleys[j].midSec - targets[k]) / totalSec;
      const pauseBonus = Math.min(0.12, valleys[j].durSec * 0.12);
      for (let p = k - 1; p < j; p++) {
        if (valleys[j].midSec - valleys[p].midSec < 0.8) continue;
        const cand = dp[k - 1][p] + err - pauseBonus;
        if (cand < dp[k][j]) {
          dp[k][j] = cand;
          parent[k][j] = p;
        }
      }
    }
  }

  let bestLast = -1;
  let bestCost = Infinity;
  for (let j = K - 1; j < M; j++) {
    if (dp[K - 1][j] < bestCost) {
      bestCost = dp[K - 1][j];
      bestLast = j;
    }
  }
  if (bestLast < 0) return null;

  const chosenIndices: number[] = Array(K).fill(0);
  let cur = bestLast;
  for (let k = K - 1; k >= 0; k--) {
    chosenIndices[k] = cur;
    cur = parent[k][cur];
  }

  const cuts = [0, ...chosenIndices.map((idx) => valleys[idx].midSec), totalSec];
  const slices: AudioBuffer[] = [];
  for (let i = 0; i < n; i++) {
    const slice = sliceAudioBuffer(master, cuts[i], cuts[i + 1], audioCtx);
    const wc = scenes[i].text.trim().split(/\s+/).filter(Boolean).length;
    const wps = wc / Math.max(0.4, slice.duration);
    // Reject implausible alignment so captions and audio never desync
    if (slice.duration < 0.7 || wps < 1.1 || wps > 5.8) return null;
    slices.push(slice);
  }
  return slices;
}

async function trySingleCallGeminiBatch(params: {
  scenes: SceneItem[];
  geminiModel: string;
  geminiVoice: string;
  emotion: VoiceEmotion;
  rate: number;
  audioCtx: AudioContext;
  signal?: AbortSignal;
}): Promise<Array<{
  sceneId: string;
  buffer: AudioBuffer;
  audioUrl: string;
  voiceUsed: string;
  speechProgressLut: number[];
}> | null> {
  if (params.scenes.length < 2) return null;
  if ((geminiModelCooldownUntil.get(params.geminiModel) || 0) > Date.now()) return null;

  // Single-call continuous narration when all scenes use the narrator voice
  const firstVoice = resolveGeminiVoiceForRole(params.scenes[0].voiceRole, params.geminiVoice);
  const sameVoice = params.scenes.every(
    (s) => resolveGeminiVoiceForRole(s.voiceRole, params.geminiVoice) === firstVoice
  );
  if (!sameVoice) return null;

  const joinedText = params.scenes
    .map((s) => {
      const clean = s.text.replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
      const end = /[.!?]$/.test(clean) ? clean : `${clean}.`;
      return end;
    })
    .join(' <short pause> ');

  const { style } = buildGeminiExpressiveInput({
    text: joinedText,
    emotion: params.emotion,
    rate: params.rate
  });

  const batchKey = `tts:v4:batch:${params.geminiModel}:${firstVoice}:${params.emotion}:${params.rate}:${hashString(joinedText)}`;
  let rawAudioBuf = audioMemoryCache.get(batchKey) || (await idbGet<ArrayBuffer>(batchKey).catch(() => undefined));

  if (!rawAudioBuf || rawAudioBuf.byteLength <= 64) {
    const { geminiKey, studioPin } = useStudioStore.getState();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (geminiKey.trim()) headers['x-goog-api-key'] = geminiKey.trim();
    if (studioPin.trim()) headers['x-studio-token'] = studioPin.trim();

    const interRes = await fetch('/api/gemini?sub=interactions', {
      method: 'POST',
      headers,
      signal: params.signal,
      body: JSON.stringify({
        model: params.geminiModel,
        input: [
          {
            type: 'user_input',
            content: [
              {
                type: 'text',
                text: joinedText,
                annotations: [{ type: 'speech_metadata', style }]
              }
            ]
          }
        ],
        response_format: { type: 'audio' },
        generation_config: { speech_config: [{ voice: firstVoice }] }
      })
    });

    if (interRes.status === 429 || interRes.status === 503) {
      geminiModelCooldownUntil.set(params.geminiModel, Date.now() + 90_000);
      return null;
    }
    if (!interRes.ok) return null;

    const data = await interRes.json();
    const steps = Array.isArray(data?.steps) ? data.steps : [];
    for (let i = steps.length - 1; i >= 0; i--) {
      for (const part of steps[i]?.content || []) {
        if (part?.data && (part.type === 'audio' || String(part.mime_type || '').startsWith('audio/'))) {
          const rawBytes = Uint8Array.from(atob(part.data), (c) => c.charCodeAt(0));
          const mime = String(part.mime_type || '').toLowerCase();
          rawAudioBuf =
            mime.includes('wav') || mime.includes('mp3') || mime.includes('mpeg')
              ? rawBytes.buffer
              : await pcm16ToWavBlob(rawBytes, 24000).arrayBuffer();
          break;
        }
      }
      if (rawAudioBuf) break;
    }
    if (!rawAudioBuf || rawAudioBuf.byteLength <= 64) return null;
    audioMemoryCache.set(batchKey, rawAudioBuf);
    idbSet(batchKey, rawAudioBuf).catch(() => {});
  }

  const decoded = await params.audioCtx.decodeAudioData(rawAudioBuf.slice(0));
  const slices = splitMasterBufferAtPauses(decoded, params.scenes, params.audioCtx);
  if (!slices) return null;

  return slices.map((slice, idx) => ({
    sceneId: params.scenes[idx].id,
    buffer: slice,
    audioUrl: URL.createObjectURL(audioBufferToWavBlob(slice)),
    voiceUsed: firstVoice,
    speechProgressLut: computeSpeechProgressLut(slice, 64)
  }));
}

/**
 * Synthesizes all scenes using ONE locked engine & ONE locked model across the entire video
 * so voices, character roles, and speaking rate never shift randomly mid-video.
 */
export async function synthesizeVideoVoiceBatch(params: {
  scenes: SceneItem[];
  preferredEngine: TtsEngine;
  viVoice: string;
  geminiVoice: string;
  emotion: VoiceEmotion;
  rate: number;
  audioCtx: AudioContext;
  signal?: AbortSignal;
  onSceneProgress?: (sceneIdx: number, total: number, engine: TtsEngine) => void;
  onEngineFallback?: (fromEngine: TtsEngine, toEngine: TtsEngine) => void;
}): Promise<{
  engineUsed: TtsEngine;
  results: Array<{
    sceneId: string;
    buffer: AudioBuffer;
    audioUrl: string;
    voiceUsed: string;
    speechProgressLut: number[];
  }>;
}> {
  const { geminiKey, openaiKey, capabilities } = useStudioStore.getState();
  const canGemini = Boolean(capabilities.geminiConfigured || geminiKey.trim());
  const canOpenAi = Boolean(capabilities.openaiConfigured || openaiKey.trim());

  const attempts: Array<{ engine: TtsEngine; geminiModel?: string; allowMacFallback: boolean }> = [];
  const pushAttempt = (engine: TtsEngine, geminiModel?: string, allowMacFallback = false) => {
    if (engine === 'browser-speech') return;
    if (!attempts.some((a) => a.engine === engine && a.geminiModel === geminiModel && a.allowMacFallback === allowMacFallback)) {
      attempts.push({ engine, geminiModel, allowMacFallback });
    }
  };

  if (params.preferredEngine === 'gemini-tts' && canGemini) {
    for (const gm of GEMINI_TTS_MODELS) pushAttempt('gemini-tts', gm, false);
  } else {
    pushAttempt(params.preferredEngine, undefined, false);
  }
  if (canGemini) {
    for (const gm of GEMINI_TTS_MODELS) pushAttempt('gemini-tts', gm, false);
  }
  pushAttempt('vi-neural', undefined, false);
  if (canOpenAi) pushAttempt('openai-tts', undefined, false);
  if (typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname)) {
    pushAttempt('vi-neural', undefined, true);
  }

  let lastErr: unknown = null;

  for (let cIdx = 0; cIdx < attempts.length; cIdx++) {
    const { engine, geminiModel, allowMacFallback } = attempts[cIdx];

    if (engine === 'gemini-tts' && geminiModel) {
      params.onSceneProgress?.(0, params.scenes.length, engine);
      const batchRes = await trySingleCallGeminiBatch({
        scenes: params.scenes,
        geminiModel,
        geminiVoice: params.geminiVoice,
        emotion: params.emotion,
        rate: params.rate,
        audioCtx: params.audioCtx,
        signal: params.signal
      }).catch(() => null);
      if (batchRes && batchRes.length === params.scenes.length) {
        return { engineUsed: 'gemini-tts', results: batchRes };
      }
    }

    const results: Array<{
      sceneId: string;
      buffer: AudioBuffer;
      audioUrl: string;
      voiceUsed: string;
      speechProgressLut: number[];
    }> = [];
    let failed = false;

    for (let i = 0; i < params.scenes.length; i++) {
      const sc = params.scenes[i];
      params.onSceneProgress?.(i, params.scenes.length, engine);
      try {
        const res = await synthesizeSceneSpeech({
          text: sc.text,
          engine,
          viVoice: params.viVoice,
          geminiVoice: params.geminiVoice,
          geminiModel,
          voiceRole: sc.voiceRole,
          emotion: params.emotion,
          rate: params.rate,
          sceneIndex: i,
          totalScenes: params.scenes.length,
          allowFallback: false,
          allowMacFallback,
          audioCtx: params.audioCtx,
          signal: params.signal
        });
        results.push({ sceneId: sc.id, ...res });
      } catch (err) {
        lastErr = err;
        failed = true;
        if (cIdx < attempts.length - 1 && attempts[cIdx + 1].engine !== engine) {
          params.onEngineFallback?.(engine, attempts[cIdx + 1].engine);
        }
        break;
      }
    }

    if (!failed && results.length === params.scenes.length) {
      return { engineUsed: engine, results };
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error('Không thể tổng hợp giọng đọc đồng bộ cho video.');
}

function pcm16ToWavBlob(pcmBytes: Uint8Array, sampleRate = 24000): Blob {
  const header = new ArrayBuffer(44);
  const v = new DataView(header);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  v.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, 'data');
  v.setUint32(40, pcmBytes.byteLength, true);
  return new Blob([header, new Uint8Array(pcmBytes)], { type: 'audio/wav' });
}

export function audioBufferToWavBlob(audioBuffer: AudioBuffer): Blob {
  const sr = audioBuffer.sampleRate || 44100;
  const numCh = Math.min(2, Math.max(1, audioBuffer.numberOfChannels));
  const len = audioBuffer.length;
  const dataSize = len * numCh * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  v.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, numCh, true);
  v.setUint32(24, sr, true);
  v.setUint32(28, sr * numCh * 2, true);
  v.setUint16(32, numCh * 2, true);
  v.setUint16(34, 16, true);
  writeStr(36, 'data');
  v.setUint32(40, dataSize, true);

  const channels = Array.from({ length: numCh }, (_, c) => audioBuffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      v.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buf], { type: 'audio/wav' });
}

export function createProceduralBgmBuffer(
  style: BgmStyle,
  durationSec: number,
  audioCtx: BaseAudioContext
): AudioBuffer | null {
  if (style === 'none' || style === 'custom') return null;
  const sr = audioCtx.sampleRate || 44100;
  const totalSamples = Math.max(sr, Math.floor(durationSec * sr));
  const buf = audioCtx.createBuffer(1, totalSamples, sr);
  const ch = buf.getChannelData(0);

  const scales: Record<string, number[]> = {
    upbeat: [261.63, 329.63, 392.0, 523.25],
    chill: [220.0, 261.63, 329.63, 392.0],
    story: [196.0, 246.94, 293.66, 392.0],
    tension: [146.83, 174.61, 207.65, 220.0]
  };
  const notes = scales[style] || scales.upbeat;
  const beatDur = style === 'upbeat' ? 0.38 : style === 'tension' ? 0.45 : 0.65;

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sr;
    const beatIdx = Math.floor(t / beatDur);
    const beatPhase = (t % beatDur) / beatDur;
    const freq = notes[beatIdx % notes.length];
    const env = Math.exp(-beatPhase * (style === 'chill' ? 3.2 : 4.8));
    const pad = Math.sin(2 * Math.PI * (freq * 0.5) * t) * 0.08;
    const pluck = Math.sin(2 * Math.PI * freq * t) * env * 0.14;
    const kick = style === 'upbeat' && beatIdx % 2 === 0 ? Math.sin(2 * Math.PI * (90 * Math.exp(-beatPhase * 10)) * t) * Math.exp(-beatPhase * 12) * 0.18 : 0;
    ch[i] = Math.max(-0.5, Math.min(0.5, pad + pluck + kick));
  }
  return buf;
}

/**
 * Renders the complete stereo master audio track (voice mastering + auto-ducked BGM)
 * using OfflineAudioContext so both iOS Safari playback and MP4 export always have crisp,
 * perfectly synced audio regardless of mute-switch or tab state.
 */
export async function renderMixedMasterAudioBuffer(params: {
  scenes: SceneItem[];
  audioBuffers: Map<string, AudioBuffer>;
  bgmStyle: BgmStyle;
  bgmVolume: number;
  voiceMastering?: boolean;
  customBgmBuffer?: AudioBuffer | null;
  getDuration: (sc: SceneItem) => number;
}): Promise<AudioBuffer> {
  const sampleRate = 48000;
  const totalDuration = Math.max(
    1,
    params.scenes.reduce((sum, s) => sum + params.getDuration(s), 0)
  );
  const totalFrames = Math.ceil(totalDuration * sampleRate);
  const offlineCtx = new OfflineAudioContext(2, totalFrames, sampleRate);

  const voiceBus = createVoiceMasteringBus(offlineCtx, offlineCtx.destination, Boolean(params.voiceMastering));
  let cursor = 0;
  for (const sc of params.scenes) {
    const dur = params.getDuration(sc);
    const buf = params.audioBuffers.get(sc.id);
    if (buf) {
      const src = offlineCtx.createBufferSource();
      src.buffer = buf;
      src.connect(voiceBus);
      src.start(cursor);
    }
    cursor += dur;
  }

  const bgmBuf =
    params.bgmStyle === 'custom'
      ? params.customBgmBuffer || null
      : createProceduralBgmBuffer(params.bgmStyle, totalDuration, offlineCtx);
  if (bgmBuf) {
    const bgmSrc = offlineCtx.createBufferSource();
    bgmSrc.buffer = bgmBuf;
    bgmSrc.loop = true;
    const gain = offlineCtx.createGain();
    const targetVol = Math.max(0, Math.min(1, params.bgmVolume * 0.45));
    gain.gain.setValueAtTime(0.001, 0);
    gain.gain.linearRampToValueAtTime(targetVol, Math.min(0.2, totalDuration * 0.2));
    if (totalDuration > 0.5) {
      gain.gain.setValueAtTime(targetVol, totalDuration - 0.25);
      gain.gain.linearRampToValueAtTime(0.001, totalDuration);
    }
    bgmSrc.connect(gain);
    gain.connect(offlineCtx.destination);
    bgmSrc.start(0);
    bgmSrc.stop(totalDuration);
  }

  return offlineCtx.startRendering();
}
