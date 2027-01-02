import React, { memo, useCallback, useState } from 'react';
import {
  Anchor,
  ArrowDown,
  ArrowUp,
  Clapperboard,
  ClipboardPaste,
  Clock,
  ImagePlus,
  Mic,
  Minus,
  Plus,
  Scale,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  X
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { Select } from '@/components/ui/Select';
import { Slider } from '@/components/ui/Slider';
import { LiveStagePanel } from './LiveStagePanel';
import { FORMAT_META, cn, getEffectiveSceneDuration } from '@/lib/utils';
import {
  enhanceFullScriptPack,
  generateSceneArtworksBatch,
  generateSceneImage,
  generateSceneVideoClip,
  generateScriptPack,
  rewriteSingleScene
} from '@/services/aiClient';
import { mediaRegistry } from '@/services/mediaRegistry';
import type {
  BgmStyle,
  CameraPreset,
  ContentFormat,
  SceneItem,
  SubtitleStyle,
  ToneStyle,
  TtsEngine,
  VisualStyle,
  VoiceRole
} from '@/types/studio';

interface SceneCardProps {
  scene: SceneItem;
  index: number;
  total: number;
  canDelete: boolean;
  isBusy: boolean;
  onUpdate: (id: string, patch: Partial<SceneItem>) => void;
  onDelete: (id: string) => void;
  onMove: (from: number, to: number) => void;
  onGenImage: (scene: SceneItem) => void;
  onGenVideo: (scene: SceneItem) => void;
  onPolish: (scene: SceneItem, index: number) => void;
  onUploadMedia: (sceneId: string, file: File) => void;
  generatingId: string | null;
  generatingKind: 'image' | 'video' | 'polish' | null;
}

const SceneRowCard = memo<SceneCardProps>(
  ({
    scene,
    index,
    total,
    canDelete,
    isBusy,
    onUpdate,
    onDelete,
    onMove,
    onGenImage,
    onGenVideo,
    onPolish,
    onUploadMedia,
    generatingId,
    generatingKind
  }) => {
    const isGenImg = generatingId === scene.id && generatingKind === 'image';
    const isGenVid = generatingId === scene.id && generatingKind === 'video';
    const isPolishing = generatingId === scene.id && generatingKind === 'polish';
    const effectiveDur = getEffectiveSceneDuration(scene);
    const minDur = Math.max(1.5, scene.audioDurationSec || 0);
    const beatTag =
      index === 0 ? '🔥 Hook 3s' : index === total - 1 && total > 2 ? '🎯 CTA' : `🎬 Cảnh ${index + 1}`;

    const setSceneDuration = (nextVal: number) => {
      const clamped = Math.round(Math.max(minDur, Math.min(30, nextVal)) * 10) / 10;
      onUpdate(scene.id, { durationSec: clamped });
    };

    return (
      <div className="group min-w-0 overflow-hidden rounded-2xl border border-zinc-200/90 dark:border-white/10 bg-zinc-50/70 dark:bg-white/[0.03] p-3 space-y-2.5 transition hover:border-indigo-400/50">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="px-2 py-0.5 rounded-lg bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 font-mono text-[11px] font-bold">
              {beatTag}
            </span>

            <div className="inline-flex items-center rounded-lg border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 overflow-hidden h-7">
              <button
                type="button"
                disabled={effectiveDur <= minDur}
                onClick={() => setSceneDuration(effectiveDur - 0.5)}
                aria-label="Giảm 0.5 giây"
                className="w-6 h-full inline-flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="px-1.5 font-mono text-[11px] font-bold text-zinc-700 dark:text-zinc-200 tabular-nums">
                {effectiveDur.toFixed(1)}s
              </span>
              <button
                type="button"
                disabled={effectiveDur >= 30}
                onClick={() => setSceneDuration(effectiveDur + 0.5)}
                aria-label="Tăng 0.5 giây"
                className="w-6 h-full inline-flex items-center justify-center text-zinc-500 hover:bg-zinc-100 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
              </button>
            </div>

            {scene.audioDurationSec && (
              <span className="text-[10px] font-mono text-zinc-400">
                (giọng {scene.audioDurationSec.toFixed(1)}s)
              </span>
            )}

            {scene.mediaUrl ? (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 text-[10px] font-semibold">
                {scene.mediaKind === 'video' ? '🎬 Clip AI' : '🖼️ Ảnh'}
              </span>
            ) : scene.aiArtwork ? (
              <span className="px-1.5 py-0.5 rounded bg-violet-500/15 text-violet-600 dark:text-violet-300 text-[10px] font-semibold">
                🎨 Hoạt cảnh AI
              </span>
            ) : null}
          </div>

          <div className="flex items-center gap-1 flex-wrap">
            <select
              aria-label={`Vai giọng cảnh ${index + 1}`}
              value={scene.voiceRole}
              onChange={(e) => onUpdate(scene.id, { voiceRole: e.target.value as VoiceRole, audioUrl: undefined })}
              className="h-7 px-2 rounded-lg border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-[11px] font-semibold"
            >
              <option value="narrator">🎙️ Dẫn chuyện</option>
              <option value="female">👩 Giọng Nữ</option>
              <option value="male">👨 Giọng Nam</option>
            </select>

            <select
              aria-label={`Chuyển động cảnh ${index + 1}`}
              value={scene.motionType || 'zoomIn'}
              onChange={(e) =>
                onUpdate(scene.id, {
                  motionType: e.target.value as SceneItem['motionType']
                })
              }
              className="h-7 px-1.5 rounded-lg border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-[11px] font-semibold"
            >
              <option value="zoomIn">🔍 Zoom In</option>
              <option value="zoomOut">🔎 Zoom Out</option>
              <option value="panRight">➡️ Lướt Phải</option>
              <option value="panLeft">⬅️ Lướt Trái</option>
            </select>

            <button
              type="button"
              disabled={index === 0}
              onClick={() => onMove(index, index - 1)}
              aria-label="Đưa lên"
              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={index === total - 1}
              onClick={() => onMove(index, index + 1)}
              aria-label="Đưa xuống"
              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-zinc-500 hover:bg-zinc-200/70 dark:hover:bg-white/10 disabled:opacity-30 cursor-pointer"
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!canDelete}
              onClick={() => onDelete(scene.id)}
              aria-label="Xóa cảnh"
              className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-zinc-400 hover:text-rose-500 hover:bg-rose-500/10 disabled:opacity-30 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <textarea
          rows={2}
          value={scene.text}
          onChange={(e) => {
            const val = e.target.value;
            const wc = val.trim().split(/\s+/).filter(Boolean).length;
            onUpdate(scene.id, {
              text: val,
              durationSec: Math.max(2.2, Math.round((wc / 2.6) * 10) / 10),
              audioUrl: undefined,
              audioDurationSec: undefined,
              aiArtwork: undefined
            });
          }}
          placeholder="Nhập lời thoại cảnh này..."
          className="w-full px-3 py-2 rounded-xl border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-950/80 text-xs sm:text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500/40 resize-y"
        />

        <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
          <div className="w-full sm:w-auto sm:flex-1 min-w-0 flex items-center gap-2">
            {scene.mediaUrl && scene.mediaKind !== 'video' && (
              <img
                src={scene.mediaUrl}
                alt={`Preview cảnh ${index + 1}`}
                className="w-8 h-8 rounded-lg object-cover border border-zinc-200 dark:border-white/15 shrink-0"
              />
            )}
            <input
              type="text"
              value={scene.visualPrompt}
              onChange={(e) => onUpdate(scene.id, { visualPrompt: e.target.value })}
              placeholder="Mô tả hình ảnh/video AI cho cảnh này..."
              className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-zinc-200/80 dark:border-white/10 bg-white/70 dark:bg-zinc-900/60 text-[11px] font-mono text-zinc-600 dark:text-zinc-300 focus:outline-none focus:border-indigo-400"
            />
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <Button
              size="xs"
              variant="ghost"
              loading={isPolishing}
              disabled={isBusy && !isPolishing}
              onClick={() => onPolish(scene, index)}
              title="Dùng AI viết lại lời thoại cảnh này sâu & cuốn hút hơn"
              className="text-amber-600 dark:text-amber-300 hover:bg-amber-500/10"
            >
              <Sparkles className="w-3 h-3" />
              <span>Cuốn hơn</span>
            </Button>
            <Button
              size="xs"
              variant="outline"
              loading={isGenImg}
              disabled={isBusy && !isGenImg}
              onClick={() => onGenImage(scene)}
              title="Vẽ ảnh Nano Banana 2.1"
            >
              <ImagePlus className="w-3 h-3 text-indigo-500" />
              <span>Vẽ AI</span>
            </Button>

            <Button
              size="xs"
              variant="outline"
              loading={isGenVid}
              disabled={isBusy && !isGenVid}
              onClick={() => onGenVideo(scene)}
              title="Tạo clip video AI bằng Gemini Omni 1.2 Flash"
            >
              <Clapperboard className="w-3 h-3 text-violet-500" />
              <span>Clip AI</span>
            </Button>

            <label
              className={cn(
                'h-7 px-2.5 rounded-lg border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-800',
                isBusy && 'opacity-50 pointer-events-none'
              )}
            >
              <Upload className="w-3 h-3 text-orange-500" />
              <span>Tải lên</span>
              <input
                type="file"
                accept="image/*,video/*"
                disabled={isBusy}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onUploadMedia(scene.id, f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>
      </div>
    );
  }
);
SceneRowCard.displayName = 'SceneRowCard';

export const StudioWorkspace: React.FC = () => {
  const topic = useStudioStore((s) => s.topic);
  const title = useStudioStore((s) => s.title);
  const format = useStudioStore((s) => s.format);
  const aspectRatio = useStudioStore((s) => s.aspectRatio);
  const targetDurationSec = useStudioStore((s) => s.targetDurationSec);
  const totalDuration = useStudioStore((s) => s.totalDuration);
  const tone = useStudioStore((s) => s.tone);
  const visualStyle = useStudioStore((s) => s.visualStyle);
  const cameraPreset = useStudioStore((s) => s.cameraPreset);
  const anchorImageUrl = useStudioStore((s) => s.anchorImageUrl);
  const subtitleStyle = useStudioStore((s) => s.subtitleStyle);
  const ttsEngine = useStudioStore((s) => s.ttsEngine);
  const viVoice = useStudioStore((s) => s.viVoice);
  const geminiVoice = useStudioStore((s) => s.geminiVoice);
  const voiceEmotion = useStudioStore((s) => s.voiceEmotion);
  const speechRate = useStudioStore((s) => s.speechRate);
  const autoVisuals = useStudioStore((s) => s.autoVisuals);
  const bgmStyle = useStudioStore((s) => s.bgmStyle);
  const bgmVolume = useStudioStore((s) => s.bgmVolume);
  const scenes = useStudioStore((s) => s.scenes);
  const hooks = useStudioStore((s) => s.hooks);
  const headline = useStudioStore((s) => s.headline);
  const subheadline = useStudioStore((s) => s.subheadline);
  const postText = useStudioStore((s) => s.postText);
  const slides = useStudioStore((s) => s.slides);
  const activeSlideIdx = useStudioStore((s) => s.activeSlideIdx);
  const presets = useStudioStore((s) => s.presets);
  const activePresetId = useStudioStore((s) => s.activePresetId);
  const activeSeriesContext = useStudioStore((s) => s.activeSeriesContext);
  const busyTask = useStudioStore((s) => s.busyTask);

  const setActiveSeriesContext = useStudioStore((s) => s.setActiveSeriesContext);
  const updateSeriesEpisode = useStudioStore((s) => s.updateSeriesEpisode);
  const setTopic = useStudioStore((s) => s.setTopic);
  const setTitle = useStudioStore((s) => s.setTitle);
  const setFormat = useStudioStore((s) => s.setFormat);
  const setTargetDurationSec = useStudioStore((s) => s.setTargetDurationSec);
  const scaleScenesToDuration = useStudioStore((s) => s.scaleScenesToDuration);
  const setTone = useStudioStore((s) => s.setTone);
  const setVisualStyle = useStudioStore((s) => s.setVisualStyle);
  const setCameraPreset = useStudioStore((s) => s.setCameraPreset);
  const setAnchorImageUrl = useStudioStore((s) => s.setAnchorImageUrl);
  const setSubtitleStyle = useStudioStore((s) => s.setSubtitleStyle);
  const setTtsEngine = useStudioStore((s) => s.setTtsEngine);
  const setViVoice = useStudioStore((s) => s.setViVoice);
  const setGeminiVoice = useStudioStore((s) => s.setGeminiVoice);
  const setVoiceEmotion = useStudioStore((s) => s.setVoiceEmotion);
  const setSpeechRate = useStudioStore((s) => s.setSpeechRate);
  const setAutoVisuals = useStudioStore((s) => s.setAutoVisuals);
  const setBgmStyle = useStudioStore((s) => s.setBgmStyle);
  const setBgmVolume = useStudioStore((s) => s.setBgmVolume);
  const setScenes = useStudioStore((s) => s.setScenes);
  const updateScene = useStudioStore((s) => s.updateScene);
  const addScene = useStudioStore((s) => s.addScene);
  const removeScene = useStudioStore((s) => s.removeScene);
  const reorderScene = useStudioStore((s) => s.reorderScene);
  const setHooks = useStudioStore((s) => s.setHooks);
  const setPostFields = useStudioStore((s) => s.setPostFields);
  const setSlides = useStudioStore((s) => s.setSlides);
  const setActiveSlideIdx = useStudioStore((s) => s.setActiveSlideIdx);
  const updateSlide = useStudioStore((s) => s.updateSlide);
  const setWhisprOpen = useStudioStore((s) => s.setWhisprOpen);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const bumpBuildVersion = useStudioStore((s) => s.bumpBuildVersion);
  const setBusyTask = useStudioStore((s) => s.setBusyTask);
  const showToast = useStudioStore((s) => s.showToast);

  const [generatingPack, setGeneratingPack] = useState(false);
  const [enhancingScript, setEnhancingScript] = useState(false);
  const [generatingSceneId, setGeneratingSceneId] = useState<string | null>(null);
  const [generatingKind, setGeneratingKind] = useState<'image' | 'video' | 'polish' | null>(null);
  const [batchGenerating, setBatchGenerating] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');

  const isBusy =
    Boolean(busyTask) || generatingPack || enhancingScript || Boolean(generatingSceneId) || batchGenerating;
  const fmtMeta = FORMAT_META[format];
  const activePreset = presets.find((p) => p.id === activePresetId);

  const handleGeneratePack = async () => {
    const cleanTopic = topic.trim() || title.trim();
    if (!cleanTopic) {
      showToast('Hãy nhập ý tưởng hoặc chủ đề trước nhé!', 'warning');
      return;
    }
    setGeneratingPack(true);
    setBusyTask('generating-pack');
    try {
      const res = await generateScriptPack({
        topic: cleanTopic,
        format,
        tone,
        aspectRatio,
        targetDurationSec,
        characterBible: activePreset?.characterBible,
        seriesContext: activeSeriesContext
      });
      setTitle(res.title);
      setHooks(res.hooks);
      setPostFields({
        headline: res.headline,
        subheadline: res.subheadline,
        postText: res.postText,
        hashtags: res.hashtags
      });
      if (res.scenes.length > 0) setScenes(res.scenes);
      if (res.slides.length > 0) setSlides(res.slides);
      if (activeSeriesContext) {
        updateSeriesEpisode(activeSeriesContext.seriesId, activeSeriesContext.episodeNumber, { status: 'drafted' });
      }
      showToast(`Đã tạo trọn gói ${fmtMeta.label}: "${res.title}"!`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chưa tạo được kịch bản AI.';
      const isAuthErr = /401|403|api key|pin|chưa cấu hình/i.test(msg);
      showToast(msg, 'warning', isAuthErr ? {
        actionLabel: 'Kiểm tra AI',
        onAction: () => setSettingsOpen(true)
      } : undefined);
    } finally {
      setGeneratingPack(false);
      setBusyTask(null);
    }
  };

  const handleEnhanceFullScript = async () => {
    if (scenes.length === 0) return;
    setEnhancingScript(true);
    setBusyTask('enhancing-script');
    try {
      const upgraded = await enhanceFullScriptPack({
        title,
        topic,
        tone,
        targetDurationSec,
        scenes,
        characterBible: activePreset?.characterBible
      });
      setScenes(upgraded);
      bumpBuildVersion();
      showToast(`Đã nâng cấp kịch bản lên ${upgraded.length} cảnh cuốn hút (~${targetDurationSec}s)!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Chưa nâng cấp được kịch bản.', 'warning');
    } finally {
      setEnhancingScript(false);
      setBusyTask(null);
    }
  };

  const handlePolishSingleScene = useCallback(async (scene: SceneItem, index: number) => {
    setGeneratingSceneId(scene.id);
    setGeneratingKind('polish');
    setBusyTask('enhancing-script');
    try {
      const polished = await rewriteSingleScene({
        scene,
        sceneIndex: index,
        totalScenes: scenes.length,
        title,
        tone,
        prevText: scenes[index - 1]?.text,
        nextText: scenes[index + 1]?.text
      });
      updateScene(scene.id, {
        text: polished.text,
        visualPrompt: polished.visualPrompt,
        durationSec: polished.durationSec,
        audioUrl: undefined,
        audioDurationSec: undefined,
        aiArtwork: undefined
      });
      bumpBuildVersion();
      showToast(`Đã viết lại Cảnh ${index + 1} sắc nét & cuốn hút hơn!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Chưa viết lại được cảnh.', 'warning');
    } finally {
      setGeneratingSceneId(null);
      setGeneratingKind(null);
      setBusyTask(null);
    }
  }, [scenes, title, tone, updateScene, bumpBuildVersion, showToast, setBusyTask]);

  const handleGenerateSceneImage = useCallback(async (scene: SceneItem) => {
    setGeneratingSceneId(scene.id);
    setGeneratingKind('image');
    setBusyTask('generating-image');
    try {
      const prompt = scene.visualPrompt.trim() || scene.text;
      const dataUrl = await generateSceneImage(prompt, aspectRatio, {
        cameraPreset,
        anchorImageUrl,
        sceneIndex: scenes.findIndex((x) => x.id === scene.id)
      });
      await mediaRegistry.loadImageForKey(scene.id, dataUrl);
      updateScene(scene.id, { mediaUrl: dataUrl, mediaKind: 'image' });
      bumpBuildVersion();
      showToast('Đã vẽ xong ảnh AI cho cảnh!', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không vẽ được ảnh AI.';
      const isAuthErr = /401|403|api key|pin|chưa cấu hình/i.test(msg);
      showToast(msg, 'warning', isAuthErr ? {
        actionLabel: 'Kiểm tra AI',
        onAction: () => setSettingsOpen(true)
      } : undefined);
    } finally {
      setGeneratingSceneId(null);
      setGeneratingKind(null);
      setBusyTask(null);
    }
  }, [aspectRatio, cameraPreset, anchorImageUrl, scenes, updateScene, bumpBuildVersion, showToast, setBusyTask, setSettingsOpen]);

  const handleGenerateSceneVideo = useCallback(async (scene: SceneItem) => {
    setGeneratingSceneId(scene.id);
    setGeneratingKind('video');
    setBusyTask('generating-video');
    try {
      const prompt = scene.visualPrompt.trim() || scene.text;
      const videoDataUrl = await generateSceneVideoClip(prompt, aspectRatio, {
        cameraPreset,
        anchorImageUrl: scene.mediaKind === 'image' && scene.mediaUrl ? scene.mediaUrl : anchorImageUrl
      });
      await mediaRegistry.loadVideoForKey(scene.id, videoDataUrl);
      updateScene(scene.id, { mediaUrl: videoDataUrl, mediaKind: 'video' });
      bumpBuildVersion();
      showToast('Đã tạo clip video Gemini Omni cho cảnh!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không tạo được clip Omni AI.', 'warning');
    } finally {
      setGeneratingSceneId(null);
      setGeneratingKind(null);
      setBusyTask(null);
    }
  }, [aspectRatio, cameraPreset, anchorImageUrl, updateScene, bumpBuildVersion, showToast, setBusyTask]);

  const handleBatchGenerateImages = async () => {
    if (scenes.length === 0) return;
    setBatchGenerating(true);
    setBusyTask('generating-image');
    try {
      // 1. Always generate bespoke AI-directed Canvas artworks matching exact script & dialogue ($0, ~2.7s)
      const artMap = await generateSceneArtworksBatch(scenes, title);
      let artCount = 0;
      for (const [id, art] of Object.entries(artMap)) {
        updateScene(id, { aiArtwork: art });
        artCount++;
      }
      bumpBuildVersion();
      if (artCount > 0) {
        showToast(`AI đã thiết kế ${artCount} hoạt cảnh Canvas riêng khớp từng câu thoại!`, 'success');
      } else {
        showToast('AI chưa trả về hoạt cảnh mới.', 'warning');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Chưa vẽ được hoạt cảnh AI.';
      const isAuthErr = /401|403|api key|pin|chưa cấu hình/i.test(msg);
      showToast(msg, 'warning', isAuthErr ? {
        actionLabel: 'Kiểm tra AI',
        onAction: () => setSettingsOpen(true)
      } : undefined);
    } finally {
      setBatchGenerating(false);
      setGeneratingSceneId(null);
      setGeneratingKind(null);
      setBusyTask(null);
    }
  };

  const handleUploadSceneMedia = async (sceneId: string, file: File) => {
    const url = URL.createObjectURL(file);
    try {
      if (file.type.startsWith('video/')) {
        await mediaRegistry.loadVideoForKey(sceneId, url);
        updateScene(sceneId, { mediaUrl: url, mediaKind: 'video' });
      } else {
        await mediaRegistry.loadImageForKey(sceneId, url);
        updateScene(sceneId, { mediaUrl: url, mediaKind: 'image' });
      }
      bumpBuildVersion();
      showToast(`Đã nạp ${file.name} vào cảnh!`, 'success');
    } catch (err) {
      URL.revokeObjectURL(url);
      showToast(err instanceof Error ? err.message : 'Không đọc được media.', 'error');
    }
  };

  const handleUploadAnchor = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAnchorImageUrl(reader.result);
        showToast('Đã khóa ảnh tham chiếu (Reference Anchor) cho toàn bộ cảnh!', 'success');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleApplyPaste = () => {
    const raw = pasteText.trim();
    if (!raw) return;
    const lines = raw
      .split(/\r?\n+/)
      .map((l) => l.replace(/^\s*(?:\d+[.):-]\s*|[-*•]\s*)/, '').trim())
      .filter(Boolean);
    if (lines.length === 0) {
      showToast('Không tìm thấy câu thoại hợp lệ.', 'warning');
      return;
    }
    const next: SceneItem[] = lines.slice(0, 30).map((text, idx) => {
      const wc = text.split(/\s+/).filter(Boolean).length;
      return {
        id: `sc-${Date.now()}-${idx}`,
        text,
        voiceRole: 'narrator',
        visualPrompt: '',
        durationSec: Math.max(2.4, Math.round((wc / 2.6) * 10) / 10),
        motionType: idx % 2 === 0 ? 'zoomIn' : 'panRight'
      };
    });
    setScenes(next);
    setPasteOpen(false);
    setPasteText('');
    showToast(`Đã tách thành ${next.length} cảnh mượt mà!`, 'success');
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* LEFT WORKFLOW COLUMN */}
      <fieldset disabled={isBusy} className="lg:col-span-7 space-y-4 min-w-0 w-full [min-inline-size:0] disabled:opacity-80 transition-opacity">
        {/* Card 1: Format & Prompt Composer */}
        <section className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-4 sm:p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div>
              <h2 className="text-sm sm:text-base font-extrabold tracking-tight">
                1. Định Dạng & Ý Tưởng (Open Generative AI)
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Nhập chủ đề hoặc nói bằng OpenWhispr để AI viết trọn gói kịch bản, Hook & Prompt hình/video.
              </p>
            </div>
            <Button variant="accent" size="sm" onClick={() => setWhisprOpen(true)}>
              <Mic className="w-3.5 h-3.5" />
              <span>Nói thành Kịch bản</span>
            </Button>
          </div>

          {activeSeriesContext && (
            <div className="p-3 rounded-2xl border border-indigo-500/30 bg-indigo-500/10 space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-xs font-extrabold text-indigo-700 dark:text-indigo-200">
                  🎬 Đang dựng Series: {activeSeriesContext.seriesName} — Tập {activeSeriesContext.episodeNumber}/{activeSeriesContext.totalEpisodes}
                  {activeSeriesContext.isFinale ? ' (Tập cuối)' : ''}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveSeriesContext(null)}
                  className="text-[11px] font-semibold text-zinc-500 hover:text-zinc-800 dark:hover:text-white cursor-pointer"
                >
                  Tách khỏi Series
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {activeSeriesContext.episodeNumber > 1 && (
                  <input
                    type="text"
                    value={activeSeriesContext.prevRecapPrompt}
                    onChange={(e) =>
                      setActiveSeriesContext({ ...activeSeriesContext, prevRecapPrompt: e.target.value })
                    }
                    placeholder="Mở đầu nhắc tập trước..."
                    className="h-8 px-2.5 rounded-lg border border-indigo-500/20 bg-white/80 dark:bg-zinc-950/80 text-[11px]"
                  />
                )}
                <input
                  type="text"
                  value={activeSeriesContext.nextTeaserPrompt}
                  onChange={(e) =>
                    setActiveSeriesContext({ ...activeSeriesContext, nextTeaserPrompt: e.target.value })
                  }
                  placeholder={activeSeriesContext.isFinale ? 'Lời kết Series...' : 'Hé lộ tập sau...'}
                  className={`h-8 px-2.5 rounded-lg border border-indigo-500/20 bg-white/80 dark:bg-zinc-950/80 text-[11px] ${
                    activeSeriesContext.episodeNumber === 1 ? 'sm:col-span-2' : ''
                  }`}
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {(Object.keys(FORMAT_META) as ContentFormat[]).map((key) => {
              const m = FORMAT_META[key];
              const active = format === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setFormat(key)}
                  className={cn(
                    'p-2.5 rounded-2xl text-left border transition-all duration-150 cursor-pointer active:scale-[0.98]',
                    active
                      ? 'border-indigo-500 bg-indigo-500/10 dark:bg-indigo-500/15 ring-1 ring-indigo-500/30'
                      : 'border-zinc-200/80 dark:border-white/10 bg-zinc-50/70 dark:bg-white/[0.02] hover:border-zinc-300 dark:hover:border-white/20'
                  )}
                >
                  <div className="text-xs font-bold text-zinc-900 dark:text-zinc-100">{m.label}</div>
                  <div className="text-[10px] font-mono text-zinc-500 dark:text-zinc-400 mt-0.5">{m.shortDesc}</div>
                </button>
              );
            })}
          </div>

          <div className="flex flex-col sm:flex-row gap-2 min-w-0">
            <input
              type="text"
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleGeneratePack();
              }}
              placeholder="Ví dụ: 3 sai lầm khiến video TikTok bị flop ngay 3 giây đầu..."
              className="w-full sm:flex-1 min-w-0 h-11 px-3.5 rounded-2xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950/70 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
            />
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
              <div className="w-32 shrink-0">
                <Select
                  ariaLabel="Giọng văn"
                  disabled={isBusy}
                  value={tone}
                  onValueChange={(v) => setTone(v as ToneStyle)}
                  options={[
                    { value: 'viral', label: '🔥 Viral' },
                    { value: 'comedy', label: '😂 Hài hước' },
                    { value: 'story', label: '☕ Kể chuyện' },
                    { value: 'drama', label: '⚡ Kịch tính' },
                    { value: 'educational', label: '💡 Chia sẻ' }
                  ]}
                />
              </div>
              {fmtMeta.isVideo && (
                <div className="w-24 shrink-0">
                  <Select
                    ariaLabel="Thời lượng video"
                    disabled={isBusy}
                    value={String(targetDurationSec)}
                    onValueChange={(v) => setTargetDurationSec(Number(v) || 45)}
                    options={[
                      { value: '15', label: '⏱️ 15s' },
                      { value: '30', label: '⏱️ 30s' },
                      { value: '45', label: '⏱️ 45s' },
                      { value: '60', label: '⏱️ 60s' },
                      { value: '90', label: '⏱️ 90s' },
                      { value: '120', label: '⏱️ 120s' },
                      { value: '180', label: '⏱️ 3 phút' }
                    ]}
                  />
                </div>
              )}
              <Button variant="primary" size="md" className="w-full sm:w-auto" loading={generatingPack} disabled={isBusy && !generatingPack} onClick={handleGeneratePack}>
                <Sparkles className="w-4 h-4" />
                <span>AI Tạo Trọn Gói</span>
              </Button>
            </div>
          </div>

          {hooks.length > 0 && (
            <div className="p-3 rounded-2xl bg-indigo-500/6 border border-indigo-500/20 space-y-1.5">
              <div className="text-[11px] font-bold text-indigo-600 dark:text-indigo-300">
                ⚡ Chọn Hook 3 giây đầu (click để thay vào Cảnh 1):
              </div>
              <div className="grid gap-1.5">
                {hooks.map((h, i) => (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      if (scenes[0]) updateScene(scenes[0].id, { text: h, audioUrl: undefined });
                      else setPostFields({ headline: h });
                      showToast('Đã áp dụng Hook mới!', 'success');
                    }}
                    className="text-left px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-white/10 hover:border-indigo-400 text-xs transition cursor-pointer"
                  >
                    <span className="font-mono font-bold text-indigo-500 mr-1.5">#{i + 1}</span>
                    {h}
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* Card 2: Script / Cinema Studio */}
        <section className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-4 sm:p-5 shadow-sm space-y-3.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm sm:text-base font-extrabold tracking-tight">
                2. Kịch Bản, Phân Cảnh & Cinema Studio
              </h2>
              {fmtMeta.isVideo && (
                <span className="px-2 py-0.5 rounded-full bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 font-mono text-[11px] font-bold">
                  ⏱️ {totalDuration.toFixed(1)}s • {scenes.length} cảnh
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {fmtMeta.isVideo && (
                <>
                  <Button variant="accent" size="xs" loading={enhancingScript} disabled={isBusy && !enhancingScript} onClick={handleEnhanceFullScript}>
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Viết Cuốn Hơn ({targetDurationSec}s)</span>
                  </Button>
                  <Button variant="outline" size="xs" loading={batchGenerating} onClick={handleBatchGenerateImages}>
                    <ImagePlus className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Vẽ Hoạt Cảnh AI</span>
                  </Button>
                  <Button variant="outline" size="xs" onClick={() => setPasteOpen(true)}>
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span>Dán nhanh</span>
                  </Button>
                  <Button variant="outline" size="xs" onClick={() => addScene('')}>
                    <Plus className="w-3.5 h-3.5" />
                    <span>Thêm cảnh</span>
                  </Button>
                </>
              )}
            </div>
          </div>

          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Tiêu đề dự án..."
            className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-zinc-950/70 text-xs sm:text-sm font-bold focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
          />

          {/* Duration Target & Pacing Controls */}
          {fmtMeta.isVideo && (
            <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-2xl bg-indigo-500/6 dark:bg-indigo-500/10 border border-indigo-500/20">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 dark:text-indigo-300 mr-1">
                  <Clock className="w-3.5 h-3.5" />
                  Thời lượng mục tiêu:
                </span>
                {[15, 30, 45, 60, 90, 120].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => setTargetDurationSec(sec)}
                    className={cn(
                      'h-7 px-2 rounded-lg font-mono text-[11px] font-bold border transition cursor-pointer',
                      targetDurationSec === sec
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white dark:bg-zinc-900 border-zinc-200 dark:border-white/12 text-zinc-600 dark:text-zinc-300 hover:border-indigo-400'
                    )}
                  >
                    {sec}s
                  </button>
                ))}
                <input
                  type="number"
                  aria-label="Tùy chỉnh tổng số giây"
                  min={10}
                  max={300}
                  value={targetDurationSec}
                  onChange={(e) => setTargetDurationSec(Number(e.target.value) || 45)}
                  className="w-16 h-7 px-2 rounded-lg border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 font-mono text-[11px] font-bold text-center"
                />
              </div>

              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  scaleScenesToDuration(targetDurationSec);
                  bumpBuildVersion();
                  showToast(`Đã căn nhịp ${scenes.length} cảnh về tổng ~${targetDurationSec} giây!`, 'success');
                }}
                title="Chia lại thời lượng các cảnh hiện có khớp với mục tiêu"
              >
                <Scale className="w-3.5 h-3.5 text-indigo-500" />
                <span>Khớp {targetDurationSec}s ngay</span>
              </Button>
            </div>
          )}

          {/* Cinema Controls + Character Reference Anchor */}
          {fmtMeta.isVideo && (
            <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-2xl bg-zinc-50 dark:bg-white/[0.02] border border-zinc-200/80 dark:border-white/8">
              <div className="w-full sm:w-44 min-w-0">
                <Select
                  ariaLabel="Góc máy Cinema"
                  disabled={isBusy}
                  value={cameraPreset}
                  onValueChange={(v) => setCameraPreset(v as CameraPreset)}
                  options={[
                    { value: 'auto', label: '🎥 Góc máy: Tự động' },
                    { value: 'closeup', label: '🔍 Cận cảnh (Close-up)' },
                    { value: 'wide-cinematic', label: '🎞️ Góc rộng 24mm' },
                    { value: 'dolly-zoom', label: '⚡ Dolly Zoom' },
                    { value: 'golden-hour', label: '🌅 Ánh sáng Giờ Vàng' },
                    { value: 'neon-night', label: '🌃 Đêm Cyber Neon' }
                  ]}
                />
              </div>

              <label
                className={cn(
                  'h-9 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer hover:border-indigo-400',
                  isBusy && 'opacity-50 pointer-events-none'
                )}
              >
                <Anchor className="w-3.5 h-3.5 text-indigo-500" />
                <span>{anchorImageUrl ? 'Đã khóa Ảnh Gốc' : 'Khóa Nhân Vật Gốc'}</span>
                <input
                  type="file"
                  accept="image/*"
                  disabled={isBusy}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleUploadAnchor(f);
                    e.target.value = '';
                  }}
                />
              </label>

              {anchorImageUrl && (
                <button
                  type="button"
                  onClick={() => setAnchorImageUrl(undefined)}
                  className="h-8 px-2.5 rounded-xl text-[11px] font-semibold text-rose-500 hover:bg-rose-500/10 inline-flex items-center gap-1 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Gỡ khóa</span>
                </button>
              )}
            </div>
          )}

          {fmtMeta.isVideo ? (
            <div className="space-y-2.5 lg:max-h-[580px] lg:overflow-y-auto lg:pr-1">
              {scenes.map((sc, idx) => (
                <SceneRowCard
                  key={sc.id}
                  scene={sc}
                  index={idx}
                  total={scenes.length}
                  canDelete={scenes.length > 1}
                  isBusy={isBusy}
                  onUpdate={updateScene}
                  onDelete={removeScene}
                  onMove={reorderScene}
                  onGenImage={handleGenerateSceneImage}
                  onGenVideo={handleGenerateSceneVideo}
                  onPolish={handlePolishSingleScene}
                  onUploadMedia={handleUploadSceneMedia}
                  generatingId={generatingSceneId}
                  generatingKind={generatingKind}
                />
              ))}
            </div>
          ) : format === 'carousel' ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 overflow-x-auto">
                  {slides.map((sl, i) => (
                    <button
                      key={sl.id}
                      type="button"
                      onClick={() => setActiveSlideIdx(i)}
                      className={cn(
                        'h-8 px-3 rounded-xl text-xs font-bold border transition cursor-pointer shrink-0',
                        activeSlideIdx === i
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-zinc-50 dark:bg-zinc-900 border-zinc-200 dark:border-white/10'
                      )}
                    >
                      Slide {i + 1}
                    </button>
                  ))}
                  {slides.length === 0 && (
                    <span className="text-xs text-zinc-500">Bấm AI Tạo Trọn Gói để sinh 5 slide Carousel</span>
                  )}
                </div>
              </div>
              {slides[activeSlideIdx] && (
                <div className="space-y-2 p-3 rounded-2xl border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-white/[0.02]">
                  <input
                    type="text"
                    value={slides[activeSlideIdx].headline}
                    onChange={(e) => updateSlide(activeSlideIdx, { headline: e.target.value })}
                    placeholder="Tiêu đề Slide..."
                    className="w-full h-9 px-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-950 text-xs font-bold"
                  />
                  <textarea
                    rows={3}
                    value={slides[activeSlideIdx].body}
                    onChange={(e) => updateSlide(activeSlideIdx, { body: e.target.value })}
                    placeholder="Nội dung Slide..."
                    className="w-full p-2.5 rounded-xl border border-zinc-200 dark:border-white/10 bg-white dark:bg-zinc-950 text-xs"
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2.5">
              <input
                type="text"
                value={headline}
                onChange={(e) => setPostFields({ headline: e.target.value })}
                placeholder="Headline lớn trên ảnh..."
                className="w-full h-10 px-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-zinc-950 text-xs font-bold"
              />
              <input
                type="text"
                value={subheadline}
                onChange={(e) => setPostFields({ subheadline: e.target.value })}
                placeholder="Dòng phụ..."
                className="w-full h-9 px-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-zinc-950 text-xs"
              />
              <textarea
                rows={4}
                value={postText}
                onChange={(e) => setPostFields({ postText: e.target.value })}
                placeholder="Nội dung bài viết / caption..."
                className="w-full p-3 rounded-xl border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-zinc-950 text-xs"
              />
            </div>
          )}
        </section>

        {/* Card 3: Visual Theme, Voice & BGM */}
        <section className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-4 sm:p-5 shadow-sm space-y-3.5">
          <h2 className="text-sm sm:text-base font-extrabold tracking-tight flex items-center gap-2">
            <Wand2 className="w-4 h-4 text-indigo-500" />
            <span>3. Giao Diện Video, Giọng Đọc & Nhạc Nền</span>
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                Phong cách Đồ họa
              </label>
              <Select
                disabled={isBusy}
                value={visualStyle}
                onValueChange={(v) => setVisualStyle(v as VisualStyle)}
                options={[
                  { value: 'kinetic-editorial', label: '✨ Indigo Editorial' },
                  { value: 'neon-cyber', label: '⚡ Cyber Neon' },
                  { value: 'warm-story', label: '🔥 Ấm Áp (Gold/Amber)' },
                  { value: 'minimal-swiss', label: '⬜ Minimalist Trắng' },
                  { value: 'ai-image', label: '🎨 Tập trung Ảnh/Clip' }
                ]}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                Kiểu Phụ đề
              </label>
              <Select
                disabled={isBusy}
                value={subtitleStyle}
                onValueChange={(v) => setSubtitleStyle(v as SubtitleStyle)}
                options={[
                  { value: 'brand-pop', label: '💥 Pop Highlight' },
                  { value: 'modern-pill', label: '🌑 Pill Tối Giản' },
                  { value: 'minimal', label: 'Aa Viền Chữ' },
                  { value: 'off', label: '🚫 Tắt Phụ Đề' }
                ]}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                Engine Giọng Nói (Đồng bộ 100%)
              </label>
              <Select
                disabled={isBusy}
                value={ttsEngine}
                onValueChange={(v) => setTtsEngine(v as TtsEngine, true)}
                options={[
                  { value: 'gemini-tts', label: '✨ Gemini 3.8 TTS (Nhấn nhá tự nhiên)' },
                  { value: 'vi-neural', label: '🇻🇳 Edge Neural ($0 - Giữ 1 giọng)' },
                  { value: 'openai-tts', label: '💬 OpenAI TTS' }
                ]}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                Giọng chính & Tốc độ ({speechRate.toFixed(2)}x)
              </label>
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  {ttsEngine === 'gemini-tts' ? (
                    <Select
                      disabled={isBusy}
                      value={geminiVoice}
                      onValueChange={setGeminiVoice}
                      options={[
                        { value: 'Aoede', label: 'Aoede (Nữ Truyền cảm)' },
                        { value: 'Kore', label: 'Kore (Nữ Sắc nét)' },
                        { value: 'Zephyr', label: 'Zephyr (Nữ Nhẹ nhàng)' },
                        { value: 'Charon', label: 'Charon (Nam Trầm ấm)' },
                        { value: 'Fenrir', label: 'Fenrir (Nam Mạnh mẽ)' },
                        { value: 'Puck', label: 'Puck (Nam Năng động)' }
                      ]}
                    />
                  ) : (
                    <Select
                      disabled={isBusy}
                      value={viVoice}
                      onValueChange={(v) => setViVoice(v as typeof viVoice)}
                      options={[
                        { value: 'vi-VN-HoaiMyNeural', label: 'Hoài My (Nữ VN)' },
                        { value: 'vi-VN-NamMinhNeural', label: 'Nam Minh (Nam VN)' },
                        { value: 'en-US-AriaNeural', label: 'Aria (Nữ EN)' },
                        { value: 'en-US-GuyNeural', label: 'Guy (Nam EN)' }
                      ]}
                    />
                  )}
                </div>
                <div className="w-24 shrink-0">
                  <Slider
                    ariaLabel="Tốc độ đọc"
                    disabled={isBusy}
                    value={speechRate}
                    min={0.85}
                    max={1.35}
                    step={0.05}
                    onValueChange={setSpeechRate}
                  />
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2 rounded-2xl bg-indigo-500/6 dark:bg-indigo-500/10 border border-indigo-500/20">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-700 dark:text-zinc-200 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoVisuals}
                disabled={isBusy}
                onChange={(e) => setAutoVisuals(e.target.checked)}
                className="w-4 h-4 rounded accent-indigo-600 cursor-pointer"
              />
              <span>✨ Tự vẽ ảnh minh họa AI cho cảnh trống khi bấm Dựng Giọng & Video</span>
            </label>

            {ttsEngine === 'gemini-tts' && (
              <div className="w-44 shrink-0">
                <Select
                  ariaLabel="Ngữ điệu nhấn nhá"
                  disabled={isBusy}
                  value={voiceEmotion}
                  onValueChange={(v) => setVoiceEmotion(v as typeof voiceEmotion)}
                  options={[
                    { value: 'cheerful', label: '🎭 Năng động & Nhấn nhá' },
                    { value: 'natural', label: '🎙️ Tự nhiên & Đời thường' },
                    { value: 'warm', label: '🧡 Kể chuyện Ấm áp' },
                    { value: 'dramatic', label: '⚡ Kịch tính Cao trào' },
                    { value: 'funny', label: '😄 Hài hước Bắt trend' }
                  ]}
                />
              </div>
            )}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/80 dark:border-white/8">
            <div className="sm:w-48">
              <Select
                ariaLabel="Nhạc nền"
                disabled={isBusy}
                value={bgmStyle}
                onValueChange={(v) => setBgmStyle(v as BgmStyle)}
                options={[
                  { value: 'upbeat', label: '🎵 Nhạc Vui Nhộn ($0)' },
                  { value: 'chill', label: '☕ Lo-fi Chill ($0)' },
                  { value: 'story', label: '🎧 Kể Chuyện ($0)' },
                  { value: 'tension', label: '⚡ Kịch Tính ($0)' },
                  { value: 'custom', label: '🎼 Nhạc MP3 Đã Tải' },
                  { value: 'none', label: '🔇 Không Nhạc Nền' }
                ]}
              />
            </div>

            <div className="flex-1 min-w-0 flex items-center gap-3">
              <span className="text-[11px] font-semibold text-zinc-500 shrink-0">
                Âm lượng ({Math.round(bgmVolume * 100)}%)
              </span>
              <Slider
                ariaLabel="Âm lượng nhạc nền"
                disabled={isBusy}
                value={bgmVolume}
                min={0}
                max={1}
                step={0.05}
                onValueChange={setBgmVolume}
              />
            </div>

            <label
              className={cn(
                'h-8 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 hover:bg-zinc-100 dark:hover:bg-zinc-800',
                isBusy && 'opacity-50 pointer-events-none'
              )}
            >
              <Upload className="w-3.5 h-3.5 text-indigo-500" />
              <span>Tải MP3</span>
              <input
                type="file"
                accept="audio/*"
                disabled={isBusy}
                className="hidden"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    const ctx = new AudioContext();
                    const decoded = await ctx.decodeAudioData(await f.arrayBuffer());
                    mediaRegistry.customBgmBuffer = decoded;
                    mediaRegistry.customBgmName = f.name;
                    setBgmStyle('custom');
                    showToast(`Đã nạp nhạc nền "${f.name}"`, 'success');
                  } catch {
                    showToast('Không đọc được file âm thanh.', 'error');
                  } finally {
                    e.target.value = '';
                  }
                }}
              />
            </label>
          </div>
        </section>
      </fieldset>

      <div className="lg:col-span-5 min-w-0">
        <LiveStagePanel />
      </div>

      <Modal
        open={pasteOpen}
        onOpenChange={setPasteOpen}
        title="Dán Kịch Bản Hàng Loạt"
        description="Mỗi dòng sẽ tự động tách thành một cảnh kèm thời lượng ước tính."
      >
        <div className="space-y-3">
          <textarea
            rows={7}
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={`Ví dụ:\n1. Câu mở đầu gây tò mò...\n2. Diễn biến chính...\n3. Điểm nhấn bất ngờ...\n4. Kết thúc & Follow nhé!`}
            className="w-full p-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-900 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={() => setPasteOpen(false)}>
              Hủy
            </Button>
            <Button variant="primary" size="sm" onClick={handleApplyPaste}>
              Tách Thành Các Cảnh
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
