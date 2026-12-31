import React from 'react';
import { CalendarDays, Check, Crown, Download, Trash2, Upload } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import { Button } from '@/components/ui/Button';
import { buildWeeklyScheduleSlots, downloadBlob, formatDateTimeVN } from '@/lib/utils';
import type { PlannerItem } from '@/types/studio';

export const PlannerWorkspace: React.FC = () => {
  const plannerItems = useStudioStore((s) => s.plannerItems);
  const presets = useStudioStore((s) => s.presets);
  const activePresetId = useStudioStore((s) => s.activePresetId);

  const batchUpsertPlannerItems = useStudioStore((s) => s.batchUpsertPlannerItems);
  const movePlannerStatus = useStudioStore((s) => s.movePlannerStatus);
  const deletePlannerItem = useStudioStore((s) => s.deletePlannerItem);
  const setActivePresetId = useStudioStore((s) => s.setActivePresetId);
  const updateActivePreset = useStudioStore((s) => s.updateActivePreset);
  const setTitle = useStudioStore((s) => s.setTitle);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const showToast = useStudioStore((s) => s.showToast);

  const activePreset = presets.find((p) => p.id === activePresetId) || presets[0];

  const handleAutoSchedule2x6 = () => {
    const pending = plannerItems.filter((p) => p.status !== 'published');
    if (pending.length === 0) {
      showToast('Chưa có bài chờ đăng nào trong Lịch.', 'info');
      return;
    }
    const slots = buildWeeklyScheduleSlots(pending.length, activePreset?.scheduleSlots || ['11:30', '20:00']);
    const updated = pending.map((p, idx) => ({
      ...p,
      status: 'scheduled' as const,
      scheduleIso: slots[idx] || p.scheduleIso,
      updatedAt: new Date().toISOString()
    }));
    batchUpsertPlannerItems(updated);
    showToast(`Đã xếp lịch tự động ${updated.length} bài (2 bài/ngày × 6 ngày)!`, 'success');
  };

  const columns: Array<{ key: PlannerItem['status']; title: string }> = [
    { key: 'idea', title: '💡 Ý Tưởng' },
    { key: 'scheduled', title: '⏰ Đã Lên Lịch' },
    { key: 'published', title: '✅ Đã Đăng' }
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-5 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <img
            src="/assets/brand/logo-round.jpg"
            alt="Brand Logo"
            className="w-12 h-12 rounded-2xl object-cover border border-zinc-200 dark:border-white/15 shrink-0"
          />
          <div>
            <h1 className="text-lg font-extrabold tracking-tight">Lịch Đăng 2×6 & Brand Kit</h1>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Quản lý lịch đăng khung giờ vàng 11:30 & 20:00 và cá nhân hóa phong cách kênh của bạn.
            </p>
          </div>
        </div>

        <Button variant="primary" onClick={handleAutoSchedule2x6}>
          <CalendarDays className="w-4 h-4" />
          <span>Xếp Lịch 2×6 Tự Động</span>
        </Button>
      </div>

      {/* Kanban 3 Columns */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {columns.map((col) => {
          const items = plannerItems.filter((p) => p.status === col.key);
          return (
            <div
              key={col.key}
              className="min-w-0 rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/85 dark:bg-[#111115]/85 p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-extrabold">{col.title}</span>
                <span className="px-2 py-0.5 rounded-full bg-zinc-100 dark:bg-white/10 font-mono text-[11px] font-bold">
                  {items.length}
                </span>
              </div>

              {items.length === 0 ? (
                <div className="p-6 text-center rounded-2xl border border-dashed border-zinc-200 dark:border-white/12 text-xs text-zinc-500">
                  Trống
                </div>
              ) : (
                <div className="space-y-2.5">
                  {items.map((item) => (
                    <article
                      key={item.id}
                      className="p-3 rounded-2xl border border-zinc-200/80 dark:border-white/10 bg-zinc-50/70 dark:bg-white/[0.03] space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h4 className="text-xs sm:text-sm font-bold line-clamp-2">{item.title}</h4>
                        <button
                          type="button"
                          onClick={() => deletePlannerItem(item.id)}
                          className="text-zinc-400 hover:text-rose-500 p-1 cursor-pointer"
                          aria-label="Xóa"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">{item.hook}</p>
                      <div className="flex items-center justify-between pt-2 border-t border-zinc-200/60 dark:border-white/8 text-[11px]">
                        <span className="font-mono text-zinc-500">{formatDateTimeVN(item.scheduleIso)}</span>
                        <div className="flex items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => {
                              setTitle(item.title);
                              setActiveTab('studio');
                            }}
                          >
                            Mở Studio
                          </Button>
                          {col.key !== 'published' && (
                            <Button
                              size="xs"
                              variant="primary"
                              onClick={() =>
                                movePlannerStatus(item.id, col.key === 'idea' ? 'scheduled' : 'published')
                              }
                            >
                              <Check className="w-3 h-3" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Brand Kit & Backup */}
      <div className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <h2 className="text-base font-extrabold flex items-center gap-2">
            <Crown className="w-4 h-4 text-amber-500" />
            <span>Brand Kit & Nhân Vật Nhất Quán</span>
          </h2>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                downloadBlob(
                  new Blob([JSON.stringify({ plannerItems, presets }, null, 2)], { type: 'application/json' }),
                  `reelflow-backup-${new Date().toISOString().slice(0, 10)}.json`
                );
                showToast('Đã xuất file sao lưu JSON!', 'success');
              }}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Sao lưu JSON</span>
            </Button>
            <label className="h-8 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-900 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" />
              <span>Khôi phục</span>
              <input
                type="file"
                accept="application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  const reader = new FileReader();
                  reader.onload = (ev) => {
                    try {
                      const data = JSON.parse(String(ev.target?.result || '{}'));
                      if (Array.isArray(data.plannerItems)) batchUpsertPlannerItems(data.plannerItems);
                      showToast('Đã khôi phục dữ liệu thành công!', 'success');
                    } catch {
                      showToast('File sao lưu không hợp lệ.', 'error');
                    }
                  };
                  reader.readAsText(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setActivePresetId(p.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition cursor-pointer ${
                p.id === activePreset?.id
                  ? 'border-indigo-500 bg-indigo-500/12 text-indigo-600 dark:text-indigo-300'
                  : 'border-zinc-200 dark:border-white/10'
              }`}
            >
              {p.name}
            </button>
          ))}
        </div>

        {activePreset && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={activePreset.name}
              onChange={(e) => updateActivePreset({ name: e.target.value })}
              placeholder="Tên kênh / Watermark"
              className="h-10 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950 text-xs font-bold"
            />
            <label className="h-10 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950 text-xs font-semibold flex items-center justify-between cursor-pointer">
              <span>Hiện Watermark tên kênh trên video</span>
              <input
                type="checkbox"
                checked={activePreset.showWatermark}
                onChange={(e) => updateActivePreset({ showWatermark: e.target.checked })}
                className="accent-indigo-600"
              />
            </label>
            <textarea
              rows={2}
              value={activePreset.characterBible}
              onChange={(e) => updateActivePreset({ characterBible: e.target.value })}
              placeholder="Visual / Character Bible (nhất quán phong cách khi AI vẽ ảnh)..."
              className="sm:col-span-2 p-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950 text-xs font-mono"
            />
          </div>
        )}
      </div>
    </div>
  );
};
