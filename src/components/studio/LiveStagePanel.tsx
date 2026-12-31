import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CalendarPlus,
  Download,
  FileText,
  Film,
  Image as ImageIcon,
  Package,
  Pause,
  Play,
  Wand2
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { Slider } from '@/components/ui/Slider';
import {
  buildWeeklyScheduleSlots,
  cn,
  copyToClipboard,
  downloadBlob,
  FORMAT_META,
  formatTimeMMSS,
  getEffectiveSceneDuration,
  getTomorrowSlot,
  RATIO_SPECS,
  slugify
} from '@/lib/utils';
import { renderPostCardFrame, renderVideoFrame } from '@/services/canvasRenderer';
import {
  buildSrtFromScenes,
  createZipBlob,
  exportPostCardPng,
  exportSlidesZip,
  exportVideoRecording
} from '@/services/exportEngine';
import { generateSceneImage } from '@/services/aiClient';
import { mediaRegistry } from '@/services/mediaRegistry';
import { audioBufferToWavBlob, createProceduralBgmBuffer, createVoiceMasteringBus, synthesizeVideoVoiceBatch } from '@/services/ttsEngine';
import type { AspectRatio, ExportQuality } from '@/types/studio';

export const LiveStagePanel: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const activeSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const rafRef = useRef<number>(0);
  const currentTimeRef = useRef<number>(0);

  const format = useStudioStore((s) => s.format);
  const aspectRatio = useStudioStore((s) => s.aspectRatio);
  const exportQuality = useStudioStore((s) => s.exportQuality);
  const title = useStudioStore((s) => s.title);
  const visualStyle = useStudioStore((s) => s.visualStyle);
  const subtitleStyle = useStudioStore((s) => s.subtitleStyle);
  const scenes = useStudioStore((s) => s.scenes);
  const slides = useStudioStore((s) => s.slides);
  const activeSlideIdx = useStudioStore((s) => s.activeSlideIdx);
  const headline = useStudioStore((s) => s.headline);
  const subheadline = useStudioStore((s) => s.subheadline);
  const postText = useStudioStore((s) => s.postText);
  const hashtags = useStudioStore((s) => s.hashtags);
  const postBgImageUrl = useStudioStore((s) => s.postBgImageUrl);
  const totalDuration = useStudioStore((s) => s.totalDuration);
  const currentTime = useStudioStore((s) => s.currentTime);
  const isPlaying = useStudioStore((s) => s.isPlaying);
  const buildVersion = useStudioStore((s) => s.buildVersion);
  const ttsEngine = useStudioStore((s) => s.ttsEngine);
  const viVoice = useStudioStore((s) => s.viVoice);
  const geminiVoice = useStudioStore((s) => s.geminiVoice);
  const voiceEmotion = useStudioStore((s) => s.voiceEmotion);
  const voiceMastering = useStudioStore((s) => s.voiceMastering);
  const speechRate = useStudioStore((s) => s.speechRate);
  const autoVisuals = useStudioStore((s) => s.autoVisuals);
  const cameraPreset = useStudioStore((s) => s.cameraPreset);
  const anchorImageUrl = useStudioStore((s) => s.anchorImageUrl);
  const capabilities = useStudioStore((s) => s.capabilities);
  const geminiKey = useStudioStore((s) => s.geminiKey);
  const bgmStyle = useStudioStore((s) => s.bgmStyle);
  const bgmVolume = useStudioStore((s) => s.bgmVolume);
  const presets = useStudioStore((s) => s.presets);
  const activePresetId = useStudioStore((s) => s.activePresetId);

  const setAspectRatio = useStudioStore((s) => s.setAspectRatio);
  const setExportQuality = useStudioStore((s) => s.setExportQuality);
  const setPlayback = useStudioStore((s) => s.setPlayback);
  const updateScene = useStudioStore((s) => s.updateScene);
  const bumpBuildVersion = useStudioStore((s) => s.bumpBuildVersion);
  const upsertPlannerItem = useStudioStore((s) => s.upsertPlannerItem);
  const busyTask = useStudioStore((s) => s.busyTask);
  const setBusyTask = useStudioStore((s) => s.setBusyTask);
  const showToast = useStudioStore((s) => s.showToast);

  const [building, setBuilding] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [progressPct, setProgressPct] = useState(0);
  const [progressLabel, setProgressLabel] = useState('');
  const isBusy = Boolean(busyTask) || building || exporting;

  const activePreset = presets.find((p) => p.id === activePresetId);
  const watermarkText = activePreset?.showWatermark ? activePreset.name : undefined;
  const fmtMeta = FORMAT_META[format];

  const drawAtTime = useCallback(
    (timeSec: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      // Read live state from Zustand store so playback ticks NEVER use stale closures
      const st = useStudioStore.getState();
      const liveFmt = st.format;
      const liveRatio = st.aspectRatio;
      const liveSpec = RATIO_SPECS[liveRatio];
      const livePreset = st.presets.find((p) => p.id === st.activePresetId);
      const liveWatermark = livePreset?.showWatermark ? livePreset.name : undefined;

      if (liveFmt === 'carousel') {
        const sl = st.slides[st.activeSlideIdx] || {
          id: 'default',
          headline: st.headline || st.title,
          subheadline: st.subheadline,
          body: st.postText
        };
        const targetW = liveSpec.w * 2;
        const targetH = liveSpec.h * 2;
        if (canvas.width !== targetW) canvas.width = targetW;
        if (canvas.height !== targetH) canvas.height = targetH;
        renderPostCardFrame({
          ctx,
          aspectRatio: liveRatio,
          headline: sl.headline || st.title,
          subheadline: sl.subheadline,
          body: sl.body,
          slideIndex: st.activeSlideIdx,
          totalSlides: Math.max(1, st.slides.length),
          visualStyle: st.visualStyle,
          bgImage: mediaRegistry.assets.images.get(sl.id) || null,
          watermarkText: liveWatermark
        });
        return;
      }

      if (liveFmt === 'post-image' || liveFmt === 'post-text') {
        const targetW = liveSpec.w * 2;
        const targetH = liveSpec.h * 2;
        if (canvas.width !== targetW) canvas.width = targetW;
        if (canvas.height !== targetH) canvas.height = targetH;
        renderPostCardFrame({
          ctx,
          aspectRatio: liveRatio,
          headline: st.headline || st.title,
          subheadline: st.subheadline,
          body: liveFmt === 'post-text' ? st.postText : undefined,
          visualStyle: st.visualStyle,
          bgImage: st.postBgImageUrl ? mediaRegistry.assets.images.get('post-bg') || null : null,
          watermarkText: liveWatermark
        });
        return;
      }

      if (canvas.width !== liveSpec.w) canvas.width = liveSpec.w;
      if (canvas.height !== liveSpec.h) canvas.height = liveSpec.h;
      renderVideoFrame({
        ctx,
        width: liveSpec.w,
        height: liveSpec.h,
        aspectRatio: liveRatio,
        scenes: st.scenes,
        currentTime: timeSec,
        totalDuration: st.totalDuration,
        title: st.title,
        visualStyle: st.visualStyle,
        subtitleStyle: st.subtitleStyle,
        watermarkText: liveWatermark,
        assets: mediaRegistry.assets
      });
    },
    []
  );

  // Redraw whenever paused and visual state updates
  useEffect(() => {
    currentTimeRef.current = currentTime;
    if (!isPlaying) {
      drawAtTime(currentTime);
    }
  }, [drawAtTime, currentTime, isPlaying, buildVersion, scenes, format, aspectRatio, visualStyle, subtitleStyle, activeSlideIdx, slides, headline, subheadline, postText, postBgImageUrl, title, activePresetId]);

  const stopAudio = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Ignore already stopped
      }
    });
    activeSourcesRef.current = [];
    mediaRegistry.assets.videos.forEach((v) => {
      try {
        v.pause();
      } catch {
        // Ignore
      }
    });
  }, []);

  useEffect(() => () => stopAudio(), [stopAudio]);

  const startPlayback = useCallback(
    async (explicitOffset?: number) => {
      stopAudio();
      const st = useStudioStore.getState();
      const liveFmtMeta = FORMAT_META[st.format];
      if (!liveFmtMeta.isVideo || st.scenes.length === 0) return;

      const startOffset = explicitOffset ?? currentTimeRef.current;
      const safeStart = startOffset >= st.totalDuration - 0.05 ? 0 : Math.max(0, startOffset);
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContext();
      }
      const audioCtx = audioCtxRef.current;
      await Promise.race([audioCtx.resume(), new Promise((r) => setTimeout(r, 250))]);

      const now = audioCtx.currentTime + 0.06;
      const voiceBus = createVoiceMasteringBus(audioCtx, audioCtx.destination, st.voiceMastering);
      let cursor = 0;

      // Schedule voice buffers cleanly on hardware WebAudio clock through ONE mastering bus
      for (const sc of st.scenes) {
        const dur = getEffectiveSceneDuration(sc);
        const buf = mediaRegistry.audioBuffers.get(sc.id);
        if (buf && cursor + dur > safeStart) {
          const offsetInBuf = Math.max(0, safeStart - cursor);
          const delay = Math.max(0, cursor - safeStart);
          if (offsetInBuf < buf.duration - 0.02) {
            const src = audioCtx.createBufferSource();
            src.buffer = buf;
            src.connect(voiceBus);
            src.start(now + delay, offsetInBuf);
            activeSourcesRef.current.push(src);
          }
        }
        cursor += dur;
      }

      // Schedule BGM smoothly with gentle start fade-in
      const remaining = Math.max(0.2, st.totalDuration - safeStart);
      const bgmBuf =
        st.bgmStyle === 'custom'
          ? mediaRegistry.customBgmBuffer
          : createProceduralBgmBuffer(st.bgmStyle, st.totalDuration, audioCtx);
      if (bgmBuf) {
        const src = audioCtx.createBufferSource();
        src.buffer = bgmBuf;
        src.loop = true;
        const gain = audioCtx.createGain();
        const targetGain = Math.max(0, Math.min(1, st.bgmVolume * 0.45));
        gain.gain.setValueAtTime(0.001, now);
        gain.gain.linearRampToValueAtTime(targetGain, now + 0.18);
        src.connect(gain);
        gain.connect(audioCtx.destination);
        src.start(now, safeStart % Math.max(0.5, bgmBuf.duration));
        src.stop(now + remaining + 0.1);
        activeSourcesRef.current.push(src);
      }

      mediaRegistry.assets.videos.forEach((v) => {
        v.play().catch(() => {});
      });

      currentTimeRef.current = safeStart;
      setPlayback({ isPlaying: true, currentTime: safeStart });
      const perfStart = performance.now();
      let lastUiSync = perfStart;
      const outLatency = Math.min(0.12, Math.max(0, Number((audioCtx as AudioContext & { outputLatency?: number }).outputLatency) || 0));

      const tick = () => {
        const liveTotal = useStudioStore.getState().totalDuration;
        const hwDelta = audioCtx.currentTime - now - outLatency;
        const wallDelta = (performance.now() - perfStart) / 1000 - 0.06 - outLatency;
        const delta = audioCtx.state === 'running' ? Math.max(0, hwDelta) : Math.max(0, wallDelta);
        const elapsed = safeStart + delta;
        if (elapsed >= liveTotal) {
          stopAudio();
          currentTimeRef.current = 0;
          drawAtTime(liveTotal);
          setPlayback({ isPlaying: false, currentTime: 0 });
          return;
        }
        drawAtTime(elapsed);
        currentTimeRef.current = elapsed;
        const perfNow = performance.now();
        if (perfNow - lastUiSync >= 140) {
          lastUiSync = perfNow;
          setPlayback({ currentTime: elapsed });
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    },
    [stopAudio, setPlayback, drawAtTime]
  );

  const handleTogglePlay = () => {
    if (isPlaying) {
      stopAudio();
      setPlayback({ isPlaying: false, currentTime: currentTimeRef.current });
    } else {
      const hasAnyVoice = scenes.some((sc) => mediaRegistry.audioBuffers.has(sc.id));
      if (!hasAnyVoice) {
        showToast('Chưa dựng giọng nói cho kịch bản — hãy bấm "Dựng Giọng & Video" để nghe full tiếng!', 'info');
      }
      startPlayback(currentTimeRef.current);
    }
  };

  const handleBuildVoiceAndVideo = async () => {
    if (scenes.length === 0) {
      showToast('Chưa có cảnh nào để dựng.', 'warning');
      return;
    }
    stopAudio();
    setBuilding(true);
    setBusyTask('building-video');
    setProgressPct(10);
    setProgressLabel('Đang tổng hợp giọng đọc AI cho từng cảnh...');

    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContext();
      }
      const audioCtx = audioCtxRef.current;
      await audioCtx.resume();

      const allVoiceReady = scenes.every((sc) => Boolean(sc.audioUrl) && mediaRegistry.audioBuffers.has(sc.id));

      if (!allVoiceReady) {
        const { engineUsed, results } = await synthesizeVideoVoiceBatch({
          scenes,
          preferredEngine: ttsEngine,
          viVoice,
          geminiVoice,
          emotion: voiceEmotion,
          rate: speechRate,
          audioCtx,
          onSceneProgress: (idx, total, activeEngine) => {
            const labelEngine = activeEngine === 'gemini-tts' ? 'Gemini 3.8' : activeEngine === 'openai-tts' ? 'OpenAI' : 'Edge Neural';
            setProgressPct(12 + Math.round(((idx + 0.5) / Math.max(1, total)) * 48));
            setProgressLabel(`Đang dựng giọng ${labelEngine} — Cảnh ${idx + 1}/${total}...`);
          },
          onEngineFallback: (fromEng, toEng) => {
            showToast(`Engine ${fromEng} gián đoạn — chuyển toàn bộ video sang ${toEng} để đồng nhất giọng!`, 'info');
          }
        });

        for (const item of results) {
          mediaRegistry.audioBuffers.set(item.sceneId, item.buffer);
          // Snap scene duration cleanly to actual spoken duration so there is zero silent dead air
          const dur = Math.round(item.buffer.duration * 100) / 100;
          updateScene(item.sceneId, {
            audioUrl: item.audioUrl,
            audioDurationSec: dur,
            durationSec: dur,
            speechProgressLut: item.speechProgressLut
          });
        }
        if (engineUsed !== ttsEngine) {
          useStudioStore.setState({ ttsEngine: engineUsed });
        }
      }

      let aiImagesAdded = 0;
      const canGenImg = autoVisuals && Boolean(capabilities.geminiConfigured || geminiKey.trim());
      const missingMedia = scenes.filter((sc) => !sc.mediaUrl);
      if (canGenImg && missingMedia.length > 0) {
        for (let m = 0; m < missingMedia.length; m++) {
          const sc = missingMedia[m];
          setProgressPct(62 + Math.round(((m + 0.5) / missingMedia.length) * 35));
          setProgressLabel(`Đang vẽ ảnh minh họa AI (${m + 1}/${missingMedia.length})...`);
          try {
            const prompt = sc.visualPrompt?.trim() || sc.text;
            const dataUrl = await generateSceneImage(prompt, aspectRatio, {
              cameraPreset,
              anchorImageUrl,
              sceneIndex: scenes.findIndex((x) => x.id === sc.id)
            });
            await mediaRegistry.loadImageForKey(sc.id, dataUrl);
            updateScene(sc.id, { mediaUrl: dataUrl, mediaKind: 'image' });
            aiImagesAdded++;
          } catch {
            // Keep procedural vector illustration for this scene if image generation skips
          }
        }
      }

      setProgressPct(100);
      setProgressLabel('Hoàn tất! Sẵn sàng phát & xuất Full HD.');
      bumpBuildVersion();
      showToast(
        aiImagesAdded > 0
          ? `Đã dựng giọng đồng bộ & tự vẽ ${aiImagesAdded} ảnh minh họa AI!`
          : 'Đã dựng xong giọng đọc đồng bộ & minh họa chuyển động!',
        'success'
      );
      setTimeout(() => startPlayback(0), 120);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lỗi dựng giọng đọc.', 'error');
      setProgressLabel('');
    } finally {
      setBuilding(false);
      setBusyTask(null);
    }
  };

  const handleExportVideo = async () => {
    if (scenes.length === 0) return;
    stopAudio();
    setExporting(true);
    setBusyTask('exporting-video');
    setProgressPct(2);
    setProgressLabel(`Đang kết xuất video ${exportQuality}...`);

    try {
      const { blob, ext } = await exportVideoRecording({
        scenes,
        audioBuffers: mediaRegistry.audioBuffers,
        assets: mediaRegistry.assets,
        aspectRatio,
        quality: exportQuality,
        title,
        visualStyle,
        subtitleStyle,
        bgmStyle,
        bgmVolume,
        voiceMastering,
        customBgmBuffer: mediaRegistry.customBgmBuffer,
        watermarkText,
        onProgress: (pct) => {
          setProgressPct(pct);
          setProgressLabel(`Đang ghi hình ${exportQuality}: ${pct}%`);
        }
      });
      downloadBlob(blob, `${slugify(title)}-${aspectRatio.replace(':', 'x')}.${ext}`);
      showToast(`Đã xuất video ${exportQuality} (.${ext.toUpperCase()}) thành công!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không xuất được video.', 'error');
    } finally {
      setExporting(false);
      setBusyTask(null);
      setProgressLabel('');
    }
  };

  const handleExportPng = async () => {
    try {
      const sl = format === 'carousel' ? slides[activeSlideIdx] : undefined;
      const blob = await exportPostCardPng({
        aspectRatio,
        headline: sl?.headline || headline || title,
        subheadline: sl?.subheadline || subheadline,
        body: sl?.body || (format === 'post-text' ? postText : undefined),
        slideIndex: sl ? activeSlideIdx : undefined,
        totalSlides: sl ? slides.length : undefined,
        visualStyle,
        bgImage: sl
          ? mediaRegistry.assets.images.get(sl.id) || null
          : postBgImageUrl
            ? mediaRegistry.assets.images.get('post-bg') || null
            : null,
        watermarkText
      });
      downloadBlob(blob, `${slugify(title)}${sl ? `-slide-${activeSlideIdx + 1}` : ''}.png`);
      showToast('Đã tải xuống ảnh PNG sắc nét!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lỗi xuất PNG.', 'error');
    }
  };

  const handleExportCarouselZip = async () => {
    if (slides.length === 0) {
      showToast('Chưa có slide nào để xuất ZIP.', 'warning');
      return;
    }
    const zip = await exportSlidesZip({
      slides,
      aspectRatio,
      visualStyle,
      watermarkText,
      captionText: [postText, hashtags].filter(Boolean).join('\n\n'),
      assets: mediaRegistry.assets
    });
    downloadBlob(zip, `${slugify(title)}-carousel.zip`);
    showToast(`Đã tải bộ ${slides.length} slide (.ZIP)!`, 'success');
  };

  const handleExportCapCutZip = async () => {
    const files: Array<{ name: string; content?: string; bytes?: Uint8Array }> = [
      { name: 'subtitles.srt', content: buildSrtFromScenes(scenes) },
      {
        name: 'script-and-prompts.txt',
        content: scenes
          .map((s, i) => `CẢNH ${i + 1} (${s.durationSec.toFixed(1)}s)\nThoại: ${s.text}\nPrompt: ${s.visualPrompt}\n`)
          .join('\n')
      }
    ];
    // Include WAV files for any synthesized scene audio
    for (let i = 0; i < scenes.length; i++) {
      const buf = mediaRegistry.audioBuffers.get(scenes[i].id);
      if (buf) {
        const wav = audioBufferToWavBlob(buf);
        files.push({
          name: `voice-scene-${String(i + 1).padStart(2, '0')}.wav`,
          bytes: new Uint8Array(await wav.arrayBuffer())
        });
      }
    }
    const zip = createZipBlob(files);
    downloadBlob(zip, `${slugify(title)}-capcut-bundle.zip`);
    showToast('Đã xuất gói CapCut (.SRT + .WAV + Script)!', 'success');
  };

  const handleAddToPlanner = () => {
    const slots = buildWeeklyScheduleSlots(14);
    upsertPlannerItem({
      id: `plan-${Date.now()}`,
      title: title || 'Nội dung mới',
      format,
      aspectRatio,
      status: 'scheduled',
      scheduleIso: slots[0] || getTomorrowSlot(11, 30),
      hook: scenes[0]?.text || headline,
      body: scenes.slice(1, -1).map((s) => s.text).join('\n') || postText,
      cta: scenes[scenes.length - 1]?.text || subheadline,
      hashtags,
      scenes: scenes.map((s) => s.text),
      updatedAt: new Date().toISOString()
    });
    showToast('Đã đưa dự án vào Lịch Đăng 2×6!', 'success');
  };

  return (
    <aside className="lg:sticky lg:top-20 w-full min-w-0 rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/85 dark:bg-[#111115]/90 p-3.5 sm:p-4 shadow-xl shadow-black/5 space-y-3.5 stage-dot-grid overflow-hidden">
      {/* Stage Top Bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 bg-zinc-100 dark:bg-white/8 p-1 rounded-xl">
          {(['9:16', '4:5', '1:1', '16:9'] as AspectRatio[]).map((r) => (
            <button
              key={r}
              type="button"
              disabled={isBusy}
              onClick={() => setAspectRatio(r)}
              className={cn(
                'px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition cursor-pointer disabled:opacity-50 disabled:pointer-events-none',
                aspectRatio === r
                  ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
              )}
            >
              {r}
            </button>
          ))}
        </div>

        <div className="w-28">
          <Select
            ariaLabel="Chất lượng xuất"
            disabled={isBusy}
            value={exportQuality}
            onValueChange={(v) => setExportQuality(v as ExportQuality)}
            options={[
              { value: '1080p', label: '1080p FHD' },
              { value: '720p', label: '720p HD' },
              { value: '540p', label: '540p Nhanh' }
            ]}
          />
        </div>
      </div>

      {/* Live Canvas Stage */}
      <div className="flex justify-center py-1">
        <div
          className={cn(
            'relative w-full rounded-2xl overflow-hidden bg-zinc-950 border-2 border-zinc-900 dark:border-white/15 shadow-2xl transition-all duration-300',
            aspectRatio === '9:16' && 'max-w-[260px] aspect-[9/16]',
            aspectRatio === '4:5' && 'max-w-[290px] aspect-[4/5]',
            aspectRatio === '1:1' && 'max-w-[310px] aspect-square',
            aspectRatio === '16:9' && 'max-w-full aspect-video'
          )}
        >
          <canvas ref={canvasRef} className="w-full h-full block object-contain" />
        </div>
      </div>

      {/* Playback Scrubber */}
      {fmtMeta.isVideo && (
        <div className="flex items-center gap-3 px-3 py-2 rounded-2xl bg-zinc-900 dark:bg-black/60 text-white border border-white/10">
          <button
            type="button"
            disabled={isBusy}
            onClick={handleTogglePlay}
            aria-label={isPlaying ? 'Tạm dừng' : 'Phát'}
            className="w-8 h-8 rounded-xl bg-gradient-to-r from-indigo-500 to-orange-500 text-white flex items-center justify-center shrink-0 hover:brightness-110 active:scale-95 transition cursor-pointer disabled:opacity-50 disabled:pointer-events-none"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
          </button>

          <Slider
            ariaLabel="Tua thời gian video"
            disabled={isBusy}
            value={currentTime}
            min={0}
            max={Math.max(1, totalDuration)}
            step={0.05}
            onValueChange={(val) => {
              if (isPlaying) stopAudio();
              setPlayback({ isPlaying: false, currentTime: val });
              drawAtTime(val);
            }}
          />

          <span className="font-mono text-[11px] text-zinc-300 shrink-0">
            {formatTimeMMSS(currentTime)}/{formatTimeMMSS(totalDuration)}
          </span>
        </div>
      )}

      {/* Progress Bar */}
      {(building || exporting || progressLabel) && (
        <div className="p-2.5 rounded-xl bg-indigo-500/10 border border-indigo-500/20 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
            <span className="truncate">{progressLabel}</span>
            <span className="font-mono">{progressPct}%</span>
          </div>
          <div className="h-1.5 rounded-full bg-indigo-500/15 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-indigo-500 to-orange-500 transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      )}

      {/* Export & Action Dock */}
      <div className="space-y-2 pt-1 border-t border-zinc-200/70 dark:border-white/8">
        {fmtMeta.isVideo ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Button variant="primary" className="min-w-0" loading={building} disabled={isBusy && !building} onClick={handleBuildVoiceAndVideo}>
                <Wand2 className="w-4 h-4 shrink-0" />
                <span className="truncate">Dựng Giọng & Video</span>
              </Button>
              <Button variant="accent" className="min-w-0" loading={exporting} disabled={isBusy && !exporting} onClick={handleExportVideo}>
                <Download className="w-4 h-4 shrink-0" />
                <span className="truncate">Xuất Video</span>
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="outline"
                size="sm"
                className="min-w-0"
                disabled={isBusy}
                onClick={() => {
                  const srt = buildSrtFromScenes(scenes);
                  downloadBlob(new Blob([srt], { type: 'text/plain;charset=utf-8' }), `${slugify(title)}.srt`);
                  showToast('Đã tải file phụ đề .SRT!', 'success');
                }}
              >
                <FileText className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Tải .SRT</span>
              </Button>
              <Button variant="outline" size="sm" className="min-w-0" disabled={isBusy} onClick={handleExportCapCutZip}>
                <Package className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">Gói CapCut</span>
              </Button>
            </div>
          </>
        ) : format === 'carousel' ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <Button variant="primary" className="min-w-0" disabled={isBusy} onClick={handleExportCarouselZip}>
              <Package className="w-4 h-4 shrink-0" />
              <span className="truncate">Tải Bộ Slide (.ZIP)</span>
            </Button>
            <Button variant="outline" className="min-w-0" disabled={isBusy} onClick={handleExportPng}>
              <ImageIcon className="w-4 h-4 shrink-0" />
              <span className="truncate">Tải Slide (.PNG)</span>
            </Button>
          </div>
        ) : format === 'post-image' ? (
          <Button variant="primary" className="w-full" disabled={isBusy} onClick={handleExportPng}>
            <ImageIcon className="w-4 h-4" />
            <span>Tải Ảnh Card Full HD (.PNG)</span>
          </Button>
        ) : (
          <Button
            variant="primary"
            className="w-full"
            disabled={isBusy}
            onClick={async () => {
              await copyToClipboard([headline, postText, hashtags].filter(Boolean).join('\n\n'));
              showToast('Đã copy toàn bộ bài viết!', 'success');
            }}
          >
            <Film className="w-4 h-4" />
            <span>Copy Toàn Bộ Bài Viết</span>
          </Button>
        )}

        <Button variant="ghost" size="sm" className="w-full" disabled={isBusy} onClick={handleAddToPlanner}>
          <CalendarPlus className="w-3.5 h-3.5 text-indigo-500" />
          <span>Lưu & Đưa vào Lịch Đăng 2×6</span>
        </Button>
      </div>
    </aside>
  );
};
