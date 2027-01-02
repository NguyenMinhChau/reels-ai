import React, { useEffect, useRef, useState } from 'react';
import { Download, Languages, Sliders, Sparkles, Square, Volume2, Wand2 } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { Slider } from '@/components/ui/Slider';
import { downloadBlob } from '@/lib/utils';
import { audioBufferToWavBlob, connectWithMastering, synthesizeSceneSpeech } from '@/services/ttsEngine';
import { translateScenesForDubbing } from '@/services/aiClient';
import { mediaRegistry } from '@/services/mediaRegistry';
import type { TtsEngine, VoiceEmotion } from '@/types/studio';

const VOICE_CARDS = [
  { id: 'vi-VN-HoaiMyNeural', gemini: 'Aoede', name: 'Hoài My / Aoede', lang: 'Tiếng Việt (Nữ)', badge: 'Neural + 3.8 TTS', tone: 'Ấm áp, tự nhiên' },
  { id: 'vi-VN-NamMinhNeural', gemini: 'Charon', name: 'Nam Minh / Charon', lang: 'Tiếng Việt (Nam)', badge: 'Neural + 3.8 TTS', tone: 'Trầm, rõ nét' },
  { id: 'en-US-AriaNeural', gemini: 'Kore', name: 'Aria / Kore', lang: 'English / Đa ngữ (Nữ)', badge: 'Neural + 3.8 TTS', tone: 'Expressive Storytelling' },
  { id: 'en-US-GuyNeural', gemini: 'Fenrir', name: 'Guy / Fenrir', lang: 'English / Đa ngữ (Nam)', badge: 'Neural + 3.8 TTS', tone: 'Documentary / Tech' }
] as const;

export const VoiceStudioWorkspace: React.FC = () => {
  const ttsEngine = useStudioStore((s) => s.ttsEngine);
  const viVoice = useStudioStore((s) => s.viVoice);
  const geminiVoice = useStudioStore((s) => s.geminiVoice);
  const voiceEmotion = useStudioStore((s) => s.voiceEmotion);
  const voiceMastering = useStudioStore((s) => s.voiceMastering);
  const speechRate = useStudioStore((s) => s.speechRate);
  const scenes = useStudioStore((s) => s.scenes);

  const setTtsEngine = useStudioStore((s) => s.setTtsEngine);
  const setViVoice = useStudioStore((s) => s.setViVoice);
  const setGeminiVoice = useStudioStore((s) => s.setGeminiVoice);
  const setVoiceEmotion = useStudioStore((s) => s.setVoiceEmotion);
  const setVoiceMastering = useStudioStore((s) => s.setVoiceMastering);
  const setSpeechRate = useStudioStore((s) => s.setSpeechRate);
  const updateScene = useStudioStore((s) => s.updateScene);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const showToast = useStudioStore((s) => s.showToast);

  const [sampleText, setSampleText] = useState(
    'Chào cả nhà! Chỉ mất 30 giây để biến ý tưởng thành video triệu view với giọng đọc AI siêu tự nhiên.'
  );
  const [dubLang, setDubLang] = useState<'en' | 'ja' | 'ko' | 'vi'>('en');
  const [loading, setLoading] = useState(false);
  const [dubbing, setDubbing] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [lastBuffer, setLastBuffer] = useState<AudioBuffer | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const drawWaveform = (buf: AudioBuffer) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const data = buf.getChannelData(0);
    const bars = 72;
    const step = Math.max(1, Math.floor(data.length / bars));
    const barW = W / bars - 2;

    for (let i = 0; i < bars; i++) {
      let peak = 0;
      for (let j = 0; j < step; j++) {
        const v = Math.abs(data[i * step + j] || 0);
        if (v > peak) peak = v;
      }
      const h = Math.max(4, peak * (H - 8));
      const grad = ctx.createLinearGradient(0, 0, 0, H);
      grad.addColorStop(0, '#6366f1');
      grad.addColorStop(1, '#f97316');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.roundRect(i * (barW + 2), (H - h) / 2, barW, h, 3);
      ctx.fill();
    }
  };

  useEffect(() => {
    return () => {
      try {
        sourceRef.current?.stop();
      } catch {
        // Ignore
      }
    };
  }, []);

  const handleSynthesizeAndPlay = async () => {
    if (!sampleText.trim()) return;
    setLoading(true);
    try {
      sourceRef.current?.stop();
    } catch {
      // Ignore
    }

    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      await ctx.resume();

      const { buffer } = await synthesizeSceneSpeech({
        text: sampleText,
        engine: ttsEngine,
        viVoice,
        geminiVoice,
        emotion: voiceEmotion,
        rate: speechRate,
        audioCtx: ctx
      });
      setLastBuffer(buffer);
      drawWaveform(buffer);

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      connectWithMastering(ctx, src, ctx.destination, voiceMastering);
      src.onended = () => setPlaying(false);
      sourceRef.current = src;
      src.start();
      setPlaying(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lỗi tổng hợp giọng nói.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleBatchSyncToStudio = async () => {
    if (scenes.length === 0) return;
    setLoading(true);
    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      await ctx.resume();
      for (const sc of scenes) {
        const roleVoice =
          sc.voiceRole === 'male'
            ? 'vi-VN-NamMinhNeural'
            : sc.voiceRole === 'female'
              ? 'vi-VN-HoaiMyNeural'
              : viVoice;
        const { buffer, audioUrl } = await synthesizeSceneSpeech({
          text: sc.text,
          engine: ttsEngine,
          viVoice: roleVoice,
          geminiVoice,
          emotion: voiceEmotion,
          rate: speechRate,
          audioCtx: ctx
        });
        mediaRegistry.audioBuffers.set(sc.id, buffer);
        updateScene(sc.id, {
          audioUrl,
          audioDurationSec: Math.round(buffer.duration * 100) / 100,
          durationSec: Math.round(buffer.duration * 100) / 100
        });
      }
      showToast(`Đã đồng bộ giọng đọc cho ${scenes.length} cảnh trong Studio!`, 'success');
      setActiveTab('studio');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không đồng bộ được giọng.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleTranslateAndDub = async () => {
    if (scenes.length === 0) return;
    setDubbing(true);
    try {
      const translated = await translateScenesForDubbing(scenes, dubLang);
      if (translated.length === 0) throw new Error('Không dịch được kịch bản.');
      translated.forEach((txt, idx) => {
        if (scenes[idx] && txt) {
          mediaRegistry.audioBuffers.delete(scenes[idx].id);
          updateScene(scenes[idx].id, { text: txt, audioUrl: undefined });
        }
      });
      if (dubLang === 'en') setViVoice('en-US-AriaNeural');
      else if (dubLang === 'vi') setViVoice('vi-VN-HoaiMyNeural');
      else setTtsEngine('gemini-tts');
      showToast(`Đã dịch ${translated.length} cảnh sang ${dubLang.toUpperCase()} — bấm Dựng Giọng để lồng tiếng!`, 'success');
      setActiveTab('studio');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lỗi dịch kịch bản Dubbing.', 'warning');
    } finally {
      setDubbing(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 text-[11px] font-bold mb-1">
            <Volume2 className="w-3.5 h-3.5" />
            <span>VoiceStudio AI (Gemini 3.8 TTS + Edge Neural)</span>
          </div>
          <h1 className="text-lg sm:text-xl font-extrabold tracking-tight">
            Phòng Thu Giọng Đọc, Cảm Xúc, Mastering & Dubbing Đa Ngôn Ngữ
          </h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Hỗ trợ chỉ đạo cảm xúc (Gemini 3.8 TTS), nén giọng Studio EQ và dịch lồng tiếng toàn bộ kịch bản.
          </p>
        </div>

        <Button variant="primary" loading={loading} disabled={dubbing} onClick={handleBatchSyncToStudio}>
          <Wand2 className="w-4 h-4" />
          <span>Lồng tiếng {scenes.length} cảnh Studio</span>
        </Button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 min-w-0 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-2.5">
            {VOICE_CARDS.map((vc) => {
              const active = viVoice === vc.id;
              return (
                <button
                  key={vc.id}
                  type="button"
                  disabled={loading || dubbing}
                  onClick={() => {
                    setViVoice(vc.id);
                    setGeminiVoice(vc.gemini);
                  }}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none ${
                    active
                      ? 'border-indigo-500 bg-indigo-500/10 ring-1 ring-indigo-500/30'
                      : 'border-zinc-200 dark:border-white/10 bg-white dark:bg-[#111115] hover:border-zinc-300 dark:hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-sm">{vc.name}</span>
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-mono text-[10px] font-bold">
                      {vc.badge}
                    </span>
                  </div>
                  <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
                    {vc.lang} • {vc.tone}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Video Dubbing Translator Card */}
          <div className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-4 space-y-3">
            <div className="flex items-center gap-2 text-xs font-extrabold">
              <Languages className="w-4 h-4 text-orange-500" />
              <span>Dịch & Lồng Tiếng Toàn Bộ Video (Dubbing)</span>
            </div>
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 min-w-0">
              <div className="flex-1 min-w-[160px]">
                <Select
                  disabled={loading || dubbing}
                  value={dubLang}
                  onValueChange={(v) => setDubLang(v as typeof dubLang)}
                  options={[
                    { value: 'en', label: '🇺🇸 Sang Tiếng Anh (Global)' },
                    { value: 'ja', label: '🇯🇵 Sang Tiếng Nhật' },
                    { value: 'ko', label: '🇰🇷 Sang Tiếng Hàn' },
                    { value: 'vi', label: '🇻🇳 Sang Tiếng Việt' }
                  ]}
                />
              </div>
              <Button variant="accent" size="sm" loading={dubbing} disabled={loading} onClick={handleTranslateAndDub}>
                <span>Dịch ngay</span>
              </Button>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 min-w-0 rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-4 sm:p-5 shadow-sm space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-semibold text-zinc-500">Engine TTS</label>
              <Select
                disabled={loading || dubbing}
                value={ttsEngine}
                onValueChange={(v) => setTtsEngine(v as TtsEngine)}
                options={[
                  { value: 'vi-neural', label: '🇻🇳 Edge Neural ($0)' },
                  { value: 'gemini-tts', label: '✨ Gemini 3.8 TTS' },
                  { value: 'openai-tts', label: '💬 OpenAI TTS' }
                ]}
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-zinc-500">Cảm xúc (Gemini 3.8)</label>
              <Select
                disabled={loading || dubbing}
                value={voiceEmotion}
                onValueChange={(v) => setVoiceEmotion(v as VoiceEmotion)}
                options={[
                  { value: 'cheerful', label: '😄 Hào hứng / Vui' },
                  { value: 'warm', label: '☕ Trầm ấm / Kể chuyện' },
                  { value: 'dramatic', label: '⚡ Kịch tính' },
                  { value: 'funny', label: '😜 Nhí nhảnh / Hài' },
                  { value: 'natural', label: '🎙️ Tự nhiên' }
                ]}
              />
            </div>

            <div className="space-y-1">
              <label className="text-xs font-semibold text-zinc-500">
                Tốc độ: <span className="font-mono text-indigo-500">{speechRate.toFixed(2)}x</span>
              </label>
              <div className="pt-2">
                <Slider disabled={loading || dubbing} value={speechRate} min={0.85} max={1.35} step={0.05} onValueChange={setSpeechRate} />
              </div>
            </div>
          </div>

          <label className="flex items-center justify-between p-3 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/80 dark:border-white/10 text-xs font-semibold cursor-pointer">
            <span className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-indigo-500" />
              Studio Audio Mastering (Warm EQ + Nén giọng sạch tạp âm)
            </span>
            <input
              type="checkbox"
              disabled={loading || dubbing}
              checked={voiceMastering}
              onChange={(e) => setVoiceMastering(e.target.checked)}
              className="accent-indigo-600"
            />
          </label>

          <textarea
            rows={4}
            disabled={loading || dubbing}
            value={sampleText}
            onChange={(e) => setSampleText(e.target.value)}
            placeholder="Nhập đoạn thoại để nghe thử và xuất file WAV..."
            className="w-full p-3.5 rounded-2xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 disabled:opacity-60"
          />

          <div className="p-3 rounded-2xl bg-zinc-950 border border-white/10">
            <canvas ref={canvasRef} width={560} height={72} className="w-full h-[72px] block" />
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Button variant="primary" loading={loading} disabled={dubbing} onClick={handleSynthesizeAndPlay}>
                <Sparkles className="w-4 h-4" />
                <span>Tạo & Nghe Thử</span>
              </Button>
              {playing && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    try {
                      sourceRef.current?.stop();
                    } catch {
                      // Ignore
                    }
                    setPlaying(false);
                  }}
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Dừng</span>
                </Button>
              )}
            </div>

            {lastBuffer && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  const wav = audioBufferToWavBlob(lastBuffer);
                  downloadBlob(wav, `voicestudio-${Date.now()}.wav`);
                  showToast('Đã tải file giọng đọc .WAV!', 'success');
                }}
              >
                <Download className="w-3.5 h-3.5" />
                <span>Tải .WAV ({lastBuffer.duration.toFixed(1)}s)</span>
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
