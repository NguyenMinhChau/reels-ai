import React, { useEffect, useRef, useState } from 'react';
import { Camera, Download, EyeOff, Monitor, Send, Square, Video } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { Slider } from '@/components/ui/Slider';
import { useStudioStore } from '@/store/useStudioStore';
import { downloadBlob } from '@/lib/utils';
import { mediaRegistry } from '@/services/mediaRegistry';

const BACKGROUNDS = [
  { id: 'indigo', label: 'Indigo Glow', css: ['#1e1b4b', '#312e81', '#f97316'] },
  { id: 'ocean', label: 'Ocean Slate', css: ['#0f172a', '#0284c7', '#22d3ee'] },
  { id: 'warm', label: 'Warm Studio', css: ['#181412', '#ea580c', '#facc15'] }
];

type CameraLayout = 'pip-br' | 'pip-bl' | 'split' | 'screen-only' | 'cam-only';
type ZoomFocus = 'center' | 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

const FOCUS_COORDS: Record<ZoomFocus, { x: number; y: number }> = {
  center: { x: 0.5, y: 0.5 },
  'top-left': { x: 0.25, y: 0.25 },
  'top-right': { x: 0.75, y: 0.25 },
  'bottom-left': { x: 0.25, y: 0.75 },
  'bottom-right': { x: 0.75, y: 0.75 }
};

export const CapRecorderWorkspace: React.FC = () => {
  const scenes = useStudioStore((s) => s.scenes);
  const updateScene = useStudioStore((s) => s.updateScene);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const bumpBuildVersion = useStudioStore((s) => s.bumpBuildVersion);
  const showToast = useStudioStore((s) => s.showToast);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const camVidRef = useRef<HTMLVideoElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const rafRef = useRef<number>(0);

  // Live refs so changing zoom/blur/layout mid-recording updates the canvas immediately!
  const layoutRef = useRef<CameraLayout>('pip-br');
  const zoomTargetRef = useRef(false);
  const zoomScaleRef = useRef(1);
  const zoomFocusRef = useRef<ZoomFocus>('center');
  const blurMaskRef = useRef(false);
  const bgThemeRef = useRef('indigo');
  const padRef = useRef(44);

  const [recording, setRecording] = useState(false);
  const [layout, setLayout] = useState<CameraLayout>('pip-br');
  const [zoomFocusOn, setZoomFocusOn] = useState(false);
  const [zoomTarget, setZoomTarget] = useState<ZoomFocus>('center');
  const [privacyBlur, setPrivacyBlur] = useState(false);
  const [bgTheme, setBgTheme] = useState('indigo');
  const [paddingPx, setPaddingPx] = useState(44);
  const [recordedUrl, setRecordedUrl] = useState('');
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);

  layoutRef.current = layout;
  zoomTargetRef.current = zoomFocusOn;
  zoomFocusRef.current = zoomTarget;
  blurMaskRef.current = privacyBlur;
  bgThemeRef.current = bgTheme;
  padRef.current = paddingPx;

  const stopAll = () => {
    cancelAnimationFrame(rafRef.current);
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    streamsRef.current.forEach((st) => st.getTracks().forEach((t) => t.stop()));
    streamsRef.current = [];
    setRecording(false);
  };

  useEffect(() => () => stopAll(), []);

  const handleStartCap = async () => {
    const needScreen = layout !== 'cam-only';
    const needCam = layout !== 'screen-only';

    if (needScreen && !navigator.mediaDevices?.getDisplayMedia) {
      showToast('Trình duyệt này chưa hỗ trợ quay màn hình (dùng Chrome/Edge/Safari Desktop).', 'warning');
      return;
    }

    try {
      let screenStream: MediaStream | null = null;
      let screenVid: HTMLVideoElement | null = null;
      if (needScreen) {
        screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: 30 },
          audio: true
        });
        streamsRef.current.push(screenStream);
        screenVid = document.createElement('video');
        screenVid.srcObject = screenStream;
        screenVid.muted = true;
        await screenVid.play();
      }

      let camStream: MediaStream | null = null;
      if (needCam) {
        try {
          camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
          streamsRef.current.push(camStream);
          const camVid = document.createElement('video');
          camVid.srcObject = camStream;
          camVid.muted = true;
          await camVid.play();
          camVidRef.current = camVid;
        } catch {
          camVidRef.current = null;
          showToast('Không truy cập được Webcam/Mic.', 'info');
        }
      } else {
        camVidRef.current = null;
      }

      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = 1280;
      canvas.height = 720;
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) return;

      const drawLoop = () => {
        const bg = BACKGROUNDS.find((b) => b.id === bgThemeRef.current) || BACKGROUNDS[0];
        const grad = ctx.createLinearGradient(0, 0, 1280, 720);
        grad.addColorStop(0, bg.css[0]);
        grad.addColorStop(0.6, bg.css[1]);
        grad.addColorStop(1, bg.css[2]);
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, 1280, 720);

        // Smooth spring-like interpolation for Smart Zoom
        const targetZ = zoomTargetRef.current ? 1.7 : 1.0;
        zoomScaleRef.current += (targetZ - zoomScaleRef.current) * 0.14;
        const z = zoomScaleRef.current;
        const fc = FOCUS_COORDS[zoomFocusRef.current];

        const curLayout = layoutRef.current;
        const pad = padRef.current;
        const winW = 1280 - pad * 2;
        const winH = 720 - pad * 2;

        if (curLayout === 'cam-only' && camVidRef.current && camVidRef.current.readyState >= 2) {
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(pad, pad, winW, winH, 24);
          ctx.clip();
          ctx.drawImage(camVidRef.current, pad, pad, winW, winH);
          ctx.restore();
        } else if (curLayout === 'split' && screenVid && screenVid.readyState >= 2) {
          const leftW = Math.round(winW * 0.7);
          const rightW = winW - leftW - 18;
          ctx.save();
          ctx.beginPath();
          ctx.roundRect(pad, pad, leftW, winH, 20);
          ctx.clip();
          ctx.drawImage(screenVid, pad, pad, leftW, winH);
          ctx.restore();
          if (camVidRef.current && camVidRef.current.readyState >= 2) {
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(pad + leftW + 18, pad, rightW, winH, 20);
            ctx.clip();
            ctx.drawImage(camVidRef.current, pad + leftW + 18, pad, rightW, winH);
            ctx.restore();
          }
        } else if (screenVid && screenVid.readyState >= 2) {
          ctx.save();
          ctx.shadowColor = 'rgba(0,0,0,0.45)';
          ctx.shadowBlur = 32;
          ctx.beginPath();
          ctx.roundRect(pad, pad, winW, winH, 20);
          ctx.clip();

          // Zoom anchored to focus quadrant
          const zw = winW * z;
          const zh = winH * z;
          const zx = pad - (zw - winW) * fc.x;
          const zy = pad - (zh - winH) * fc.y;
          ctx.drawImage(screenVid, zx, zy, zw, zh);

          // Privacy Blur Mask bar (e.g. bottom taskbar / sensitive area)
          if (blurMaskRef.current) {
            ctx.fillStyle = 'rgba(9,9,11,0.72)';
            ctx.fillRect(pad, pad + winH - 58, winW, 58);
            ctx.fillStyle = 'rgba(255,255,255,0.65)';
            ctx.font = '600 13px sans-serif';
            ctx.fillText('🔒 Vùng riêng tư đã được che mờ', pad + 18, pad + winH - 25);
          }
          ctx.restore();

          if ((curLayout === 'pip-br' || curLayout === 'pip-bl') && camVidRef.current && camVidRef.current.readyState >= 2) {
            const r = 74;
            const cx = curLayout === 'pip-bl' ? pad + r + 20 : 1280 - pad - r - 20;
            const cy = 720 - pad - r - 20;
            ctx.save();
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.clip();
            ctx.drawImage(camVidRef.current, cx - r, cy - r, r * 2, r * 2);
            ctx.restore();

            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.stroke();
          }
        }

        rafRef.current = requestAnimationFrame(drawLoop);
      };
      rafRef.current = requestAnimationFrame(drawLoop);

      const canvasStream = canvas.captureStream(30);
      const audioTracks = [
        ...(screenStream ? screenStream.getAudioTracks() : []),
        ...(camStream ? camStream.getAudioTracks() : [])
      ];
      const combined = new MediaStream([...canvasStream.getVideoTracks(), ...audioTracks]);

      const mime = MediaRecorder.isTypeSupported('video/mp4') ? 'video/mp4' : 'video/webm';
      const rec = new MediaRecorder(combined, { mimeType: mime, videoBitsPerSecond: 5_000_000 });
      const chunks: BlobPart[] = [];
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      rec.onstop = () => {
        const blob = new Blob(chunks, { type: mime });
        setRecordedBlob(blob);
        setRecordedUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return URL.createObjectURL(blob);
        });
      };

      if (screenStream) {
        screenStream.getVideoTracks()[0].onended = () => stopAll();
      }

      rec.start(300);
      recorderRef.current = rec;
      setRecording(true);
      showToast('Đang quay Cap Studio — bạn có thể bật/tắt Zoom Focus ngay khi quay!', 'info');
    } catch (err) {
      stopAll();
      showToast(err instanceof Error ? err.message : 'Đã hủy quay màn hình.', 'warning');
    }
  };

  const handleSendToStudio = async () => {
    if (!recordedBlob || scenes.length === 0) return;
    const studioUrl = URL.createObjectURL(recordedBlob);
    try {
      await mediaRegistry.loadVideoForKey(scenes[0].id, studioUrl);
      updateScene(scenes[0].id, { mediaUrl: studioUrl, mediaKind: 'video' });
      bumpBuildVersion();
      setActiveTab('studio');
      showToast('Đã gắn clip Cap vào Cảnh 1 của Studio AI!', 'success');
    } catch {
      URL.revokeObjectURL(studioUrl);
      showToast('Không nạp được clip vừa quay.', 'error');
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 text-[11px] font-bold mb-1">
            <Video className="w-3.5 h-3.5" />
            <span>Cap Studio Mode</span>
          </div>
          <h1 className="text-lg sm:text-xl font-extrabold tracking-tight">
            Quay Màn Hình + Webcam, Spring Zoom & Privacy Mask
          </h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Hỗ trợ bố cục Split-Screen / PiP, hiệu ứng Zoom mượt theo vùng và che mờ thông tin nhạy cảm theo thời gian thực.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!recording ? (
            <Button variant="primary" onClick={handleStartCap}>
              <Monitor className="w-4 h-4" />
              <span>Bắt Đầu Quay</span>
            </Button>
          ) : (
            <Button variant="danger" onClick={stopAll}>
              <Square className="w-4 h-4" />
              <span>Dừng Quay</span>
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 min-w-0 rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-4 space-y-3">
          <h3 className="text-sm font-extrabold">Điều Khiển Cap Studio</h3>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-zinc-500 flex items-center gap-1.5">
              <Camera className="w-3.5 h-3.5 text-indigo-500" />
              Bố cục Camera & Màn hình
            </label>
            <Select
              value={layout}
              onValueChange={(v) => setLayout(v as CameraLayout)}
              options={[
                { value: 'pip-br', label: '🔵 PiP Bong Bóng (Góc phải)' },
                { value: 'pip-bl', label: '🔵 PiP Bong Bóng (Góc trái)' },
                { value: 'split', label: '◫ Chia Đôi (Split-Screen)' },
                { value: 'screen-only', label: '🖥️ Chỉ Màn Hình' },
                { value: 'cam-only', label: '📷 Chỉ Webcam' }
              ]}
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-zinc-500">Nền Canvas Studio</label>
            <Select
              value={bgTheme}
              onValueChange={setBgTheme}
              options={BACKGROUNDS.map((b) => ({ value: b.id, label: b.label }))}
            />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-semibold text-zinc-500">
              Viền Padding ({paddingPx}px)
            </label>
            <Slider value={paddingPx} min={0} max={72} step={4} onValueChange={setPaddingPx} />
          </div>

          <div className="p-3 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/80 dark:border-white/10 space-y-2">
            <label className="flex items-center justify-between cursor-pointer text-xs font-semibold">
              <span>🔍 Spring Zoom (1.7×)</span>
              <input
                type="checkbox"
                checked={zoomFocusOn}
                onChange={(e) => setZoomFocusOn(e.target.checked)}
                className="accent-orange-500"
              />
            </label>
            <Select
              value={zoomTarget}
              onValueChange={(v) => setZoomTarget(v as ZoomFocus)}
              options={[
                { value: 'center', label: 'Tâm Zoom: Chính giữa' },
                { value: 'top-left', label: 'Tâm Zoom: Góc trên trái' },
                { value: 'top-right', label: 'Tâm Zoom: Góc trên phải' },
                { value: 'bottom-left', label: 'Tâm Zoom: Góc dưới trái' },
                { value: 'bottom-right', label: 'Tâm Zoom: Góc dưới phải' }
              ]}
            />
          </div>

          <label className="flex items-center justify-between p-3 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/80 dark:border-white/10 cursor-pointer text-xs font-semibold">
            <span className="flex items-center gap-2">
              <EyeOff className="w-4 h-4 text-rose-500" />
              Privacy Mask (Che thanh dưới)
            </span>
            <input
              type="checkbox"
              checked={privacyBlur}
              onChange={(e) => setPrivacyBlur(e.target.checked)}
              className="accent-indigo-600"
            />
          </label>

          {recordedBlob && !recording && (
            <div className="pt-2 border-t border-zinc-200 dark:border-white/10 space-y-2">
              <Button variant="accent" className="w-full" onClick={handleSendToStudio}>
                <Send className="w-4 h-4" />
                <span>Đưa Clip sang Studio AI</span>
              </Button>
              <Button
                variant="outline"
                className="w-full"
                onClick={() => downloadBlob(recordedBlob, `cap-recording-${Date.now()}.webm`)}
              >
                <Download className="w-4 h-4" />
                <span>Tải Video Quay (.WebM)</span>
              </Button>
            </div>
          )}
        </div>

        <div className="lg:col-span-8 min-w-0 rounded-3xl border border-zinc-200 dark:border-white/10 bg-zinc-950 p-3 shadow-xl overflow-hidden">
          {recordedUrl && !recording ? (
            <video src={recordedUrl} controls className="w-full aspect-video rounded-2xl bg-black" />
          ) : (
            <canvas
              ref={canvasRef}
              className="w-full aspect-video rounded-2xl bg-zinc-900 border border-white/10 block"
            />
          )}
        </div>
      </div>
    </div>
  );
};
