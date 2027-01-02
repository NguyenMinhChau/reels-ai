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
import { generateSceneArtworksBatch, generateSceneImage } from '@/services/aiClient';
import { mediaRegistry } from '@/services/mediaRegistry';
import {
  audioBufferToWavBlob,
  renderMixedMasterAudioBuffer,
  synthesizeVideoVoiceBatch
} from '@/services/ttsEngine';
import type { AspectRatio, ExportQuality } from '@/types/studio';

const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

interface ScrubberBarProps {
  isBusy: boolean;
  isPlaying: boolean;
  totalDuration: number;
  onTogglePlay: () => void;
  onScrub: (val: number) => void;
}

const PlaybackScrubberBar: React.FC<ScrubberBarProps> = React.memo(
  ({ isBusy, isPlaying, totalDuration, onTogglePlay, onScrub }) => {
    const currentTime = useStudioStore((s) => s.currentTime);
    return (
      <div className="flex items-center gap-2.5 sm:gap-3 px-2.5 sm:px-3 py-2 rounded-2xl bg-zinc-900 dark:bg-black/60 text-white border border-white/10 min-w-0">
        <button
          type="button"
          disabled={isBusy}
          onClick={onTogglePlay}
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
          onValueChange={onScrub}
        />

        <span className="font-mono text-[11px] text-zinc-300 shrink-0 tabular-nums">
          {formatTimeMMSS(currentTime)}/{formatTimeMMSS(totalDuration)}
        </span>
      </div>
    );
  }
);
PlaybackScrubberBar.displayName = 'PlaybackScrubberBar';

export const LiveStagePanel: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const masterAudioRef = useRef<HTMLAudioElement | null>(null);
  const masterMixUrlRef = useRef<string | null>(null);
  const masterMixSigRef = useRef<string>('');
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

  // Redraw whenever paused and visual state updates (isolated from 60fps currentTime subscription during playback)
  useEffect(() => {
    const liveTime = useStudioStore.getState().currentTime;
    currentTimeRef.current = liveTime;
    if (!isPlaying) {
      drawAtTime(liveTime);
    }
  }, [drawAtTime, isPlaying, buildVersion, scenes, format, aspectRatio, visualStyle, subtitleStyle, activeSlideIdx, slides, headline, subheadline, postText, postBgImageUrl, title, activePresetId]);

  const stopAudio = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    const audioEl = masterAudioRef.current;
    if (audioEl) {
      try {
        audioEl.pause();
      } catch {
        // Ignore
      }
    }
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

  /**
   * Synchronously unlocks both iOS AudioSession (<audio> bypasses hardware mute switch)
   * and WebAudio inside the direct user tap handler before any async work begins.
   */
  const unlockMobileAudioSync = useCallback(() => {
    try {
      const nav = navigator as Navigator & { audioSession?: { type: string } };
      if (nav.audioSession) {
        nav.audioSession.type = 'playback';
      }
    } catch {
      // Ignore unsupported audioSession
    }
    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      void ctx.resume();
      const sBuf = ctx.createBuffer(1, 1, 22050);
      const sSrc = ctx.createBufferSource();
      sSrc.buffer = sBuf;
      sSrc.connect(ctx.destination);
      sSrc.start(0);
    } catch {
      // Ignore AudioContext unlock errors
    }
    const audioEl = masterAudioRef.current;
    if (audioEl && !masterMixUrlRef.current) {
      try {
        audioEl.src = SILENT_WAV_DATA_URI;
        void audioEl.play()?.catch(() => {});
      } catch {
        // Ignore
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      stopAudio();
      if (masterMixUrlRef.current) {
        URL.revokeObjectURL(masterMixUrlRef.current);
        masterMixUrlRef.current = null;
      }
    };
  }, [stopAudio]);

  const startPlayback = useCallback(
    async (explicitOffset?: number) => {
      stopAudio();
      const st = useStudioStore.getState();
      const liveFmtMeta = FORMAT_META[st.format];
      if (!liveFmtMeta.isVideo || st.scenes.length === 0) return;

      const startOffset = explicitOffset ?? currentTimeRef.current;
      const safeStart = startOffset >= st.totalDuration - 0.05 ? 0 : Math.max(0, startOffset);

      // Build/reuse ONE stereo WAV mix for native <audio> playback (bypasses iOS mute switch!)
      const mixSig = [
        st.scenes.map((s) => `${s.id}:${s.audioUrl || 'none'}:${getEffectiveSceneDuration(s)}`).join('|'),
        st.bgmStyle,
        st.bgmVolume,
        st.voiceMastering,
        mediaRegistry.customBgmName || ''
      ].join('::');

      let masterBuf: AudioBuffer | null = null;
      const audioEl = masterAudioRef.current;
      if (masterMixSigRef.current !== mixSig || !masterMixUrlRef.current) {
        masterBuf = await renderMixedMasterAudioBuffer({
          scenes: st.scenes,
          audioBuffers: mediaRegistry.audioBuffers,
          bgmStyle: st.bgmStyle,
          bgmVolume: st.bgmVolume,
          voiceMastering: st.voiceMastering,
          customBgmBuffer: mediaRegistry.customBgmBuffer,
          getDuration: getEffectiveSceneDuration
        });
        if (masterMixUrlRef.current) {
          URL.revokeObjectURL(masterMixUrlRef.current);
        }
        masterMixUrlRef.current = URL.createObjectURL(audioBufferToWavBlob(masterBuf));
        masterMixSigRef.current = mixSig;
      }

      let usingHtmlAudio = false;
      if (audioEl && masterMixUrlRef.current) {
        try {
          if (audioEl.src !== masterMixUrlRef.current) {
            audioEl.src = masterMixUrlRef.current;
            if (safeStart > 0.05) {
              await new Promise<void>((resolve) => {
                const done = () => {
                  audioEl.removeEventListener('loadedmetadata', done);
                  resolve();
                };
                audioEl.addEventListener('loadedmetadata', done);
                setTimeout(done, 400);
              });
            }
          }
          if (safeStart > 0.05) {
            audioEl.currentTime = safeStart;
          } else if (audioEl.currentTime > 0.05) {
            audioEl.currentTime = 0;
          }
          await audioEl.play();
          usingHtmlAudio = true;
        } catch {
          usingHtmlAudio = false;
        }
      }

      // Fallback WebAudio playback if <audio>.play() rejected (e.g. headless browser without audio sink)
      let fallbackAudioCtx: AudioContext | null = null;
      let fallbackStartAt = 0;
      if (!usingHtmlAudio) {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioContext();
        }
        fallbackAudioCtx = audioCtxRef.current;
        await Promise.race([fallbackAudioCtx.resume(), new Promise((r) => setTimeout(r, 200))]);
        const buf =
          masterBuf ||
          (await renderMixedMasterAudioBuffer({
            scenes: st.scenes,
            audioBuffers: mediaRegistry.audioBuffers,
            bgmStyle: st.bgmStyle,
            bgmVolume: st.bgmVolume,
            voiceMastering: st.voiceMastering,
            customBgmBuffer: mediaRegistry.customBgmBuffer,
            getDuration: getEffectiveSceneDuration
          }));
        const src = fallbackAudioCtx.createBufferSource();
        src.buffer = buf;
        src.connect(fallbackAudioCtx.destination);
        fallbackStartAt = fallbackAudioCtx.currentTime + 0.04;
        src.start(fallbackStartAt, safeStart);
        activeSourcesRef.current.push(src);
      }

      mediaRegistry.assets.videos.forEach((v) => {
        v.play().catch(() => {});
      });

      currentTimeRef.current = safeStart;
      setPlayback({ isPlaying: true, currentTime: safeStart });
      const perfStart = performance.now();
      let lastUiSync = perfStart;

      const tick = () => {
        const liveTotal = useStudioStore.getState().totalDuration;
        let elapsed: number;
        if (usingHtmlAudio && audioEl) {
          elapsed = audioEl.ended ? liveTotal : audioEl.currentTime;
        } else if (fallbackAudioCtx && fallbackAudioCtx.state === 'running') {
          elapsed = safeStart + Math.max(0, fallbackAudioCtx.currentTime - fallbackStartAt);
        } else {
          elapsed = safeStart + Math.max(0, (performance.now() - perfStart) / 1000);
        }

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
    unlockMobileAudioSync();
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
    unlockMobileAudioSync();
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
      let aiArtAdded = 0;
      const canAi = autoVisuals && Boolean(capabilities.geminiConfigured || geminiKey.trim());
      const missingArtworkScenes = scenes.filter((sc) => !sc.mediaUrl && !sc.aiArtwork);
      if (canAi && missingArtworkScenes.length > 0) {
        setProgressPct(66);
        setProgressLabel(`AI đang vẽ hoạt cảnh khớp kịch bản (${missingArtworkScenes.length} cảnh)...`);
        try {
          const artMap = await generateSceneArtworksBatch(missingArtworkScenes, title);
          for (const [id, art] of Object.entries(artMap)) {
            updateScene(id, { aiArtwork: art });
            aiArtAdded++;
          }
        } catch {
          // Keep dynamic fallback illustrator if artwork batch skips
        }
      }

      const missingMedia = scenes.filter((sc) => !sc.mediaUrl);
      if (canAi && missingMedia.length > 0 && aiArtAdded === 0) {
        for (let m = 0; m < missingMedia.length; m++) {
          const sc = missingMedia[m];
          setProgressPct(75 + Math.round(((m + 0.5) / missingMedia.length) * 22));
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
          } catch (imgErr) {
            const msg = imgErr instanceof Error ? imgErr.message : '';
            if (/429|quota|giới hạn|limit/i.test(msg)) {
              break;
            }
          }
        }
      }

      setProgressPct(100);
      setProgressLabel('Hoàn tất! Sẵn sàng phát & xuất Full HD.');
      bumpBuildVersion();
      showToast(
        aiImagesAdded > 0
          ? `Đã dựng giọng đồng bộ & vẽ ${aiImagesAdded} ảnh minh họa AI!`
          : aiArtAdded > 0
            ? `Đã dựng giọng đồng bộ & AI thiết kế ${aiArtAdded} hoạt cảnh riêng theo từng câu thoại!`
            : 'Đã dựng xong giọng đọc đồng bộ & hoạt họa theo lời nói!',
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
    unlockMobileAudioSync();
    stopAudio();
    setExporting(true);
    setBusyTask('exporting-video');
    setProgressPct(2);
    setProgressLabel(`Đang chuẩn bị âm thanh & xuất video ${exportQuality}...`);

    try {
      // Auto-synthesize voice before export if any scene is missing speech audio
      const allVoiceReady = scenes.every((sc) => Boolean(sc.audioUrl) && mediaRegistry.audioBuffers.has(sc.id));
      if (!allVoiceReady) {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioContext();
        }
        const audioCtx = audioCtxRef.current;
        await audioCtx.resume();
        try {
          const { engineUsed, results } = await synthesizeVideoVoiceBatch({
            scenes,
            preferredEngine: ttsEngine,
            viVoice,
            geminiVoice,
            emotion: voiceEmotion,
            rate: speechRate,
            audioCtx,
            onSceneProgress: (idx, total) => {
              setProgressPct(2 + Math.round(((idx + 0.5) / Math.max(1, total)) * 20));
              setProgressLabel(`Đang tổng hợp giọng trước khi xuất (${idx + 1}/${total})...`);
            }
          });
          for (const item of results) {
            mediaRegistry.audioBuffers.set(item.sceneId, item.buffer);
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
        } catch {
          showToast('Chưa tổng hợp được giọng nói — video sẽ xuất kèm nhạc nền.', 'warning');
        }
      }

      const freshScenes = useStudioStore.getState().scenes;
      const { blob, ext } = await exportVideoRecording({
        scenes: freshScenes,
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
        unlockedAudioCtx: audioCtxRef.current,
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
      <audio ref={masterAudioRef} playsInline preload="auto" className="hidden" />
      {/* Stage Top Bar */}
      <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
        <div className="flex items-center gap-1 bg-zinc-100 dark:bg-white/8 p-1 rounded-xl max-w-full flex-wrap">
          {(['9:16', '4:5', '1:1', '16:9'] as AspectRatio[]).map((r) => (
            <button
              key={r}
              type="button"
              disabled={isBusy}
              onClick={() => setAspectRatio(r)}
              className={cn(
                'px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-mono font-bold transition cursor-pointer disabled:opacity-50 disabled:pointer-events-none',
                aspectRatio === r
                  ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-300 shadow-sm'
                  : 'text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-200'
              )}
            >
              {r}
            </button>
          ))}
        </div>

        <div className="w-full sm:w-28 min-w-0">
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
        <PlaybackScrubberBar
          isBusy={isBusy}
          isPlaying={isPlaying}
          totalDuration={totalDuration}
          onTogglePlay={handleTogglePlay}
          onScrub={useCallback(
            (val: number) => {
              if (isPlaying) stopAudio();
              currentTimeRef.current = val;
              setPlayback({ isPlaying: false, currentTime: val });
              drawAtTime(val);
            },
            [isPlaying, stopAudio, setPlayback, drawAtTime]
          )}
        />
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
