import React, { useState } from 'react';
import { CheckCircle2, KeyRound, ShieldCheck } from 'lucide-react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { useStudioStore } from '@/store/useStudioStore';
import { fetchCapabilities, testGeminiConnection } from '@/services/aiClient';

export const SettingsModal: React.FC = () => {
  const open = useStudioStore((s) => s.settingsOpen);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const capabilities = useStudioStore((s) => s.capabilities);
  const geminiKey = useStudioStore((s) => s.geminiKey);
  const openaiKey = useStudioStore((s) => s.openaiKey);
  const studioPin = useStudioStore((s) => s.studioPin);
  const aiProvider = useStudioStore((s) => s.aiProvider);
  const updateCredentials = useStudioStore((s) => s.updateCredentials);
  const showToast = useStudioStore((s) => s.showToast);

  const [gKey, setGKey] = useState(geminiKey);
  const [oKey, setOKey] = useState(openaiKey);
  const [pin, setPin] = useState(studioPin);
  const [prov, setProv] = useState<'auto' | 'gemini' | 'openai'>(aiProvider);
  const [testing, setTesting] = useState(false);

  React.useEffect(() => {
    if (open) {
      fetchCapabilities();
      setGKey(geminiKey);
      setOKey(openaiKey);
      setPin(studioPin);
      setProv(aiProvider);
    }
  }, [open, geminiKey, openaiKey, studioPin, aiProvider]);

  const hasGeminiEnv = capabilities.geminiConfigured;
  const hasOpenAiEnv = capabilities.openaiConfigured;
  const hasAllEnv = hasGeminiEnv && hasOpenAiEnv;

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    updateCredentials({
      geminiKey: hasGeminiEnv ? '' : gKey.trim(),
      openaiKey: hasOpenAiEnv ? '' : oKey.trim(),
      studioPin: pin.trim(),
      aiProvider: prov
    });
    showToast('Đã lưu cấu hình AI!', 'success');
    setSettingsOpen(false);
  };

  const handleTest = async () => {
    setTesting(true);
    try {
      const activeModel = await testGeminiConnection(hasGeminiEnv ? '' : gKey, pin);
      showToast(`Kết nối Gemini thành công (${activeModel})!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Chưa kết nối được Gemini.', 'warning');
    } finally {
      setTesting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={setSettingsOpen}
      title="Trạng Thái AI & Environment"
      description={
        hasGeminiEnv
          ? 'Hệ thống đang lấy Gemini Key tự động từ .env.local / Vercel Environment.'
          : 'Chưa phát hiện Gemini Key trong Environment — bạn có thể nhập Key thủ công bên dưới.'
      }
    >
      <form onSubmit={handleSave} className="space-y-4">
        <fieldset disabled={testing} className="space-y-4 disabled:opacity-75">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-3 rounded-xl bg-zinc-50 dark:bg-white/5 border border-zinc-200/80 dark:border-white/8 text-xs">
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-4 h-4 shrink-0 ${capabilities.geminiConfigured ? 'text-emerald-500' : 'text-zinc-400'}`}
              />
              <span>
                Gemini Env: <strong>{capabilities.geminiConfigured ? 'OK' : 'Trống'}</strong>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2
                className={`w-4 h-4 shrink-0 ${capabilities.openaiConfigured ? 'text-emerald-500' : 'text-zinc-400'}`}
              />
              <span>
                OpenAI Env: <strong>{capabilities.openaiConfigured ? 'OK' : 'Trống'}</strong>
              </span>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-500" />
              <span>
                Voice TTS: <strong>Sẵn sàng</strong>
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-semibold text-zinc-700 dark:text-zinc-300 block">
              Nguồn AI ưu tiên
            </label>
            <Select
              disabled={testing}
              value={prov}
              onValueChange={(v) => setProv(v as 'auto' | 'gemini' | 'openai')}
              options={[
                { value: 'auto', label: 'Tự động (Ưu tiên Gemini -> OpenAI)' },
                { value: 'gemini', label: 'Google Gemini (3.8 Flash)' },
                { value: 'openai', label: 'OpenAI GPT' }
              ]}
            />
          </div>

          {!hasAllEnv && (
            <div className="rounded-xl border border-zinc-200/80 dark:border-white/10 p-3 space-y-3">
              {!hasGeminiEnv && (
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-indigo-500" />
                    Gemini API Key
                  </label>
                  <input
                    type="password"
                    value={gKey}
                    onChange={(e) => setGKey(e.target.value)}
                    placeholder="AIza..."
                    className="w-full h-9 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-900 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                  />
                </div>
              )}

              {!hasOpenAiEnv && (
                <div className="space-y-1">
                  <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 block">
                    OpenAI API Key (tùy chọn)
                  </label>
                  <input
                    type="password"
                    value={oKey}
                    onChange={(e) => setOKey(e.target.value)}
                    placeholder="sk-..."
                    className="w-full h-9 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-900 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                  />
                </div>
              )}
            </div>
          )}

          {capabilities.pinRequired && (
            <div className="space-y-1">
              <label className="text-[11px] font-semibold text-zinc-600 dark:text-zinc-400 flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-orange-500" />
                Studio PIN (STUDIO_ACCESS_TOKEN)
              </label>
              <input
                type="password"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                placeholder="Nhập mã PIN truy cập..."
                className="w-full h-9 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-900 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
              />
            </div>
          )}
        </fieldset>

        <div className="flex flex-wrap items-center justify-end sm:justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-white/8 min-w-0">
          <Button type="button" variant="outline" size="sm" loading={testing} onClick={handleTest}>
            Kiểm tra kết nối
          </Button>
          <div className="flex items-center gap-2 flex-wrap">
            <Button type="button" variant="ghost" size="sm" disabled={testing} onClick={() => setSettingsOpen(false)}>
              Đóng
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={testing}>
              Lưu cấu hình
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
};
