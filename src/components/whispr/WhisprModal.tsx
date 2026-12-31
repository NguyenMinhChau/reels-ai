import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Mic, MicOff, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { useStudioStore } from '@/store/useStudioStore';
import { polishWhisprTranscript, transcribeAudioWithGemini } from '@/services/aiClient';
import type { ToneStyle } from '@/types/studio';

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const WhisprModal: React.FC = () => {
  const open = useStudioStore((s) => s.whisprOpen);
  const setWhisprOpen = useStudioStore((s) => s.setWhisprOpen);
  const format = useStudioStore((s) => s.format);
  const dictionary = useStudioStore((s) => s.whisprDictionary);
  const setWhisprDictionary = useStudioStore((s) => s.setWhisprDictionary);
  const setTitle = useStudioStore((s) => s.setTitle);
  const setScenes = useStudioStore((s) => s.setScenes);
  const setHooks = useStudioStore((s) => s.setHooks);
  const setPostFields = useStudioStore((s) => s.setPostFields);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const showToast = useStudioStore((s) => s.showToast);

  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [polishing, setPolishing] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [rewriteTone, setRewriteTone] = useState<ToneStyle>('viral');
  const [showDict, setShowDict] = useState(false);
  const [newTrig, setNewTrig] = useState('');
  const [newRep, setNewRep] = useState('');
  const recRef = useRef<SpeechRecognitionInstance | null>(null);

  useEffect(() => {
    if (!open && recRef.current) {
      try {
        recRef.current.stop();
      } catch {
        // Ignore
      }
      setListening(false);
    }
  }, [open]);

  const applyDictionary = (text: string): string => {
    let out = text;
    for (const entry of dictionary) {
      const trig = entry.trigger.trim();
      if (!trig) continue;
      const escaped = trig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), entry.replacement);
    }
    return out;
  };

  const toggleDictation = () => {
    if (listening) {
      try {
        recRef.current?.stop();
      } catch {
        // Ignore
      }
      setListening(false);
      return;
    }

    const SpeechCtor =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognitionInstance; webkitSpeechRecognition?: new () => SpeechRecognitionInstance })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionInstance })
        .webkitSpeechRecognition;

    if (!SpeechCtor) {
      showToast('Trình duyệt không hỗ trợ Web Speech API — hãy tải file ghi âm lên bên dưới.', 'warning');
      return;
    }

    const rec = new SpeechCtor();
    rec.lang = 'vi-VN';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (ev) => {
      let text = '';
      for (let i = 0; i < ev.results.length; i++) {
        text += ev.results[i][0]?.transcript || '';
      }
      setTranscript(applyDictionary(text.trim()));
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    recRef.current = rec;
    rec.start();
    setListening(true);
  };

  const handleAudioUpload = async (file: File) => {
    setTranscribing(true);
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const base64 = btoa(bin);
      const rawText = await transcribeAudioWithGemini(base64, file.type || 'audio/mp3');
      setTranscript((prev) => applyDictionary([prev, rawText].filter(Boolean).join('\n')));
      showToast(`Đã chép lời xong từ "${file.name}"!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không chép được lời từ file audio.', 'warning');
    } finally {
      setTranscribing(false);
    }
  };

  const handleAiPolish = async () => {
    const finalInput = applyDictionary(transcript.trim());
    if (!finalInput) {
      showToast('Hãy nói, tải file ghi âm hoặc nhập nội dung trước nhé!', 'warning');
      return;
    }
    setPolishing(true);
    try {
      const pack = await polishWhisprTranscript(finalInput, format, rewriteTone);
      setTitle(pack.title);
      setHooks(pack.hooks);
      setPostFields({
        headline: pack.headline,
        subheadline: pack.subheadline,
        postText: pack.postText,
        hashtags: pack.hashtags
      });
      if (pack.scenes.length > 0) setScenes(pack.scenes);
      setWhisprOpen(false);
      setActiveTab('studio');
      showToast('OpenWhispr đã biến giọng nói thành kịch bản hoàn chỉnh!', 'success');
    } catch {
      const sentences = finalInput
        .split(/(?<=[.!?])\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const next = (sentences.length > 0 ? sentences : [finalInput]).map((text, idx) => ({
        id: `whispr-${Date.now()}-${idx}`,
        text,
        voiceRole: 'narrator' as const,
        visualPrompt: '',
        durationSec: Math.max(2.5, Math.round((text.split(/\s+/).length / 2.6) * 10) / 10),
        motionType: idx % 2 === 0 ? ('zoomIn' as const) : ('panRight' as const)
      }));
      setScenes(next);
      setWhisprOpen(false);
      setActiveTab('studio');
      showToast('Đã chuyển giọng nói thành các cảnh trong Studio!', 'success');
    } finally {
      setPolishing(false);
    }
  };

  const busy = polishing || transcribing;

  return (
    <Modal
      open={open}
      onOpenChange={setWhisprOpen}
      title="OpenWhispr — Voice-to-Script & Audio STT"
      description="Phím tắt Alt + V • Đọc trực tiếp, tải file ghi âm lên AI chép lời, áp dụng Từ điển riêng & chọn văn phong."
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-3.5">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-4 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/80 dark:border-white/10">
          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={toggleDictation}
              className={`w-12 h-12 rounded-2xl flex items-center justify-center text-white shadow-lg transition-all cursor-pointer active:scale-95 disabled:opacity-50 shrink-0 ${
                listening
                  ? 'bg-rose-500 animate-pulse shadow-rose-500/40'
                  : 'bg-gradient-to-r from-orange-500 to-indigo-600 shadow-indigo-500/30 hover:scale-105'
              }`}
            >
              {listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
            </button>
            <div className="text-xs">
              <div className="font-bold">{listening ? 'Đang nghe bạn nói...' : 'Bấm Micro để đọc ý tưởng'}</div>
              <div className="text-[11px] text-zinc-500">Hoặc tải file ghi âm .MP3/.WAV/.M4A để AI chép lời</div>
            </div>
          </div>

          <label className={`h-9 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
            <Upload className="w-3.5 h-3.5 text-indigo-500" />
            <span>{transcribing ? 'Đang chép lời...' : 'Chép Audio'}</span>
            <input
              type="file"
              accept="audio/*"
              disabled={busy}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleAudioUpload(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        <textarea
          rows={5}
          disabled={busy}
          value={transcript}
          onChange={(e) => setTranscript(e.target.value)}
          placeholder="Lời nói hoặc nội dung chép từ file ghi âm sẽ hiện tại đây..."
          className="w-full p-3 rounded-2xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-900 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 disabled:opacity-60"
        />

        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setShowDict((v) => !v)}
            className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 inline-flex items-center gap-1.5 cursor-pointer hover:underline"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Từ điển viết tắt ({dictionary.length})</span>
          </button>

          <div className="w-40">
            <Select
              disabled={busy}
              value={rewriteTone}
              onValueChange={(v) => setRewriteTone(v as ToneStyle)}
              options={[
                { value: 'viral', label: '🔥 Gọt kiểu Viral' },
                { value: 'comedy', label: '😂 Gọt kiểu Hài' },
                { value: 'story', label: '☕ Gọt Kể chuyện' },
                { value: 'educational', label: '💡 Gọt Chia sẻ' }
              ]}
            />
          </div>
        </div>

        {showDict && (
          <div className="p-3 rounded-2xl border border-zinc-200 dark:border-white/10 bg-zinc-50 dark:bg-white/[0.02] space-y-2 text-xs">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={newTrig}
                onChange={(e) => setNewTrig(e.target.value)}
                placeholder="Từ tắt (vd: fl)"
                className="w-28 h-8 px-2 rounded-lg border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900"
              />
              <input
                type="text"
                value={newRep}
                onChange={(e) => setNewRep(e.target.value)}
                placeholder="Thay bằng (vd: Follow kênh nhé)"
                className="flex-1 h-8 px-2 rounded-lg border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900"
              />
              <Button
                size="xs"
                variant="outline"
                onClick={() => {
                  if (!newTrig.trim() || !newRep.trim()) return;
                  setWhisprDictionary([...dictionary, { trigger: newTrig.trim(), replacement: newRep.trim() }]);
                  setNewTrig('');
                  setNewRep('');
                }}
              >
                <Plus className="w-3.5 h-3.5" />
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {dictionary.map((d, i) => (
                <span key={i} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-white/10 text-[11px]">
                  <strong>{d.trigger}</strong> → {d.replacement}
                  <button
                    type="button"
                    onClick={() => setWhisprDictionary(dictionary.filter((_, idx) => idx !== i))}
                    className="text-zinc-400 hover:text-rose-500 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setWhisprOpen(false)}>
            Đóng
          </Button>
          <Button variant="primary" size="sm" loading={polishing} disabled={transcribing} onClick={handleAiPolish}>
            <Sparkles className="w-3.5 h-3.5" />
            <span>Biến Thành Kịch Bản</span>
          </Button>
        </div>
      </div>
    </Modal>
  );
};
