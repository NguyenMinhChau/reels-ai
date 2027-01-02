import React, { useState } from 'react';
import { CalendarDays, Check, Crown, Download, Flag, Layers, PlayCircle, Sparkles, Trash2, Upload } from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import { Button } from '@/components/ui/Button';
import { buildWeeklyScheduleSlots, downloadBlob, formatDateTimeVN } from '@/lib/utils';
import { generateSeriesBlueprint } from '@/services/aiClient';
import type { PlannerItem, SeriesCadence, SeriesEpisode, SeriesPlan, ToneStyle } from '@/types/studio';

export const PlannerWorkspace: React.FC = () => {
  const plannerItems = useStudioStore((s) => s.plannerItems);
  const seriesPlans = useStudioStore((s) => s.seriesPlans);
  const presets = useStudioStore((s) => s.presets);
  const activePresetId = useStudioStore((s) => s.activePresetId);
  const format = useStudioStore((s) => s.format);
  const aspectRatio = useStudioStore((s) => s.aspectRatio);

  const batchUpsertPlannerItems = useStudioStore((s) => s.batchUpsertPlannerItems);
  const movePlannerStatus = useStudioStore((s) => s.movePlannerStatus);
  const deletePlannerItem = useStudioStore((s) => s.deletePlannerItem);
  const addSeriesPlan = useStudioStore((s) => s.addSeriesPlan);
  const deleteSeriesPlan = useStudioStore((s) => s.deleteSeriesPlan);
  const batchUpsertSeriesPlans = useStudioStore((s) => s.batchUpsertSeriesPlans);
  const setActiveSeriesContext = useStudioStore((s) => s.setActiveSeriesContext);
  const setActivePresetId = useStudioStore((s) => s.setActivePresetId);
  const updateActivePreset = useStudioStore((s) => s.updateActivePreset);
  const setTopic = useStudioStore((s) => s.setTopic);
  const setTitle = useStudioStore((s) => s.setTitle);
  const setTone = useStudioStore((s) => s.setTone);
  const setTargetDurationSec = useStudioStore((s) => s.setTargetDurationSec);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const showToast = useStudioStore((s) => s.showToast);

  const [seriesTopic, setSeriesTopic] = useState('');
  const [episodeCount, setEpisodeCount] = useState(5);
  const [cadence, setCadence] = useState<SeriesCadence>('daily');
  const [publishTime, setPublishTime] = useState('20:00');
  const [seriesTone, setSeriesTone] = useState<ToneStyle>('story');
  const [seriesDurationSec, setSeriesDurationSec] = useState(45);
  const [creatingSeries, setCreatingSeries] = useState(false);

  const activePreset = presets.find((p) => p.id === activePresetId) || presets[0];

  const handleCreateSeries = async () => {
    const cleanTopic = seriesTopic.trim();
    if (!cleanTopic) {
      showToast('Hãy nhập chủ đề lớn cho chuỗi Series trước nhé!', 'warning');
      return;
    }
    setCreatingSeries(true);
    try {
      const plan = await generateSeriesBlueprint({
        topic: cleanTopic,
        episodeCount,
        cadence,
        publishTime,
        tone: seriesTone,
        targetDurationSec: seriesDurationSec
      });
      const plannerEntries: PlannerItem[] = plan.episodes.map((ep) => ({
        id: `pl-${plan.id}-ep${ep.episodeNumber}`,
        title: `[Tập ${ep.episodeNumber}/${plan.episodes.length}] ${ep.title}`,
        format,
        aspectRatio,
        status: 'scheduled',
        scheduleIso: ep.scheduleIso,
        hook: ep.hook || ep.coreSummary,
        body: ep.coreSummary,
        cta: ep.nextTeaserPrompt,
        hashtags: '#series #reelflow #ai',
        scenes: [],
        seriesId: plan.id,
        episodeNumber: ep.episodeNumber,
        totalEpisodes: plan.episodes.length,
        updatedAt: new Date().toISOString()
      }));
      const enrichedPlan: SeriesPlan = {
        ...plan,
        episodes: plan.episodes.map((ep, idx) => ({ ...ep, plannerItemId: plannerEntries[idx]?.id }))
      };
      addSeriesPlan(enrichedPlan);
      batchUpsertPlannerItems(plannerEntries);
      setSeriesTopic('');
      showToast(`Đã lập chuỗi "${plan.name}" (${plan.episodes.length} tập) liên kết mạch truyện & xếp lịch tự động!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Không lập được chuỗi Series AI.', 'warning');
    } finally {
      setCreatingSeries(false);
    }
  };

  const handleOpenEpisodeInStudio = (series: SeriesPlan, ep: SeriesEpisode) => {
    setActiveSeriesContext({
      seriesId: series.id,
      seriesName: series.name,
      episodeNumber: ep.episodeNumber,
      totalEpisodes: series.episodes.length,
      prevRecapPrompt: ep.prevRecapPrompt,
      nextTeaserPrompt: ep.nextTeaserPrompt,
      isFinale: ep.isFinale
    });
    setTitle(ep.title);
    setTopic(`${ep.title} — ${ep.coreSummary}`);
    setTone(series.tone);
    setTargetDurationSec(series.targetDurationSec);
    setActiveTab('studio');
    showToast(`Đã nạp Tập ${ep.episodeNumber}/${series.episodes.length} vào Studio! Bấm "AI Tạo Trọn Gói" để viết kịch bản nối tiếp.`, 'info');
  };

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

      {/* Multi-Episode Series Continuity Studio */}
      <section className="rounded-3xl border border-indigo-500/25 bg-gradient-to-br from-indigo-500/[0.06] via-white/95 to-orange-500/[0.05] dark:from-indigo-500/10 dark:via-[#111115]/95 dark:to-orange-500/10 p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="space-y-0.5">
            <h2 className="text-sm sm:text-base font-extrabold flex items-center gap-2">
              <Layers className="w-4 h-4 text-indigo-500" />
              <span>Chuỗi Series Đa Tập (Liên Kết Tập Trước → Tập Sau)</span>
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              AI tự chia hết mạch kiến thức thành N tập: mỗi tập mở đầu tóm tắt tập trước, kết thúc hé lộ tập sau, tập cuối tổng kết khép lại chuỗi.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
          <input
            type="text"
            value={seriesTopic}
            onChange={(e) => setSeriesTopic(e.target.value)}
            placeholder="Ví dụ: Hành trình 7 ngày xây kênh TikTok từ 0 đến 10K follow..."
            className="lg:col-span-5 h-10 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-950 text-xs font-semibold min-w-0"
          />
          <div className="lg:col-span-3 grid grid-cols-4 gap-1.5 min-w-0">
            {[5, 7, 10, 14].map((n) => (
              <button
                key={n}
                type="button"
                onClick={() => setEpisodeCount(n)}
                className={`h-10 px-1.5 rounded-xl text-[11px] sm:text-xs font-bold border transition cursor-pointer whitespace-nowrap ${
                  episodeCount === n
                    ? 'border-indigo-500 bg-indigo-500 text-white'
                    : 'border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-950'
                }`}
              >
                {n} Tập
              </button>
            ))}
          </div>
          <select
            aria-label="Tần suất đăng Series"
            value={cadence}
            onChange={(e) => setCadence(e.target.value as SeriesCadence)}
            className="lg:col-span-2 h-10 px-2.5 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-950 text-xs font-bold min-w-0"
          >
            <option value="daily">Mỗi ngày 1 tập</option>
            <option value="weekly">Mỗi tuần 1 tập</option>
          </select>
          <input
            type="time"
            aria-label="Giờ đăng Series"
            value={publishTime}
            onChange={(e) => setPublishTime(e.target.value)}
            className="lg:col-span-2 h-10 px-2.5 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-950 text-xs font-mono font-bold min-w-0"
          />
        </div>

        <div className="flex items-center justify-between gap-2.5 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <select
              aria-label="Phong cách Series"
              value={seriesTone}
              onChange={(e) => setSeriesTone(e.target.value as ToneStyle)}
              className="h-9 px-2.5 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-950 text-xs font-semibold"
            >
              <option value="story">Kể chuyện nối tiếp</option>
              <option value="educational">Chia sẻ từng bước</option>
              <option value="viral">Nhịp nhanh Viral</option>
              <option value="drama">Kịch tính lật mở</option>
            </select>
            <select
              aria-label="Thời lượng mỗi tập"
              value={seriesDurationSec}
              onChange={(e) => setSeriesDurationSec(Number(e.target.value))}
              className="h-9 px-2.5 rounded-xl border border-zinc-200 dark:border-white/12 bg-white dark:bg-zinc-950 text-xs font-semibold"
            >
              <option value={30}>~30s / tập</option>
              <option value={45}>~45s / tập</option>
              <option value={60}>~60s / tập</option>
              <option value={90}>~90s / tập</option>
            </select>
          </div>
          <Button variant="primary" loading={creatingSeries} onClick={handleCreateSeries}>
            <Sparkles className="w-4 h-4" />
            <span>Tạo Chuỗi {episodeCount} Tập Tự Động</span>
          </Button>
        </div>

        {seriesPlans.length > 0 && (
          <div className="space-y-3 pt-2 border-t border-zinc-200/70 dark:border-white/10">
            {seriesPlans.map((sr) => (
              <div
                key={sr.id}
                className="rounded-2xl border border-zinc-200 dark:border-white/10 bg-white/85 dark:bg-zinc-950/75 p-3.5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs sm:text-sm font-extrabold">{sr.name}</span>
                      <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 text-[10px] font-bold">
                        {sr.episodes.length} tập • {sr.cadence === 'daily' ? 'Hàng ngày' : 'Hàng tuần'} ({sr.publishTime})
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => deleteSeriesPlan(sr.id)}
                    className="text-xs text-zinc-400 hover:text-rose-500 inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Xóa Series</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {sr.episodes.map((ep) => (
                    <div
                      key={ep.episodeNumber}
                      className="p-3 rounded-xl border border-zinc-200/80 dark:border-white/10 bg-zinc-50/70 dark:bg-white/[0.03] space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-extrabold text-indigo-600 dark:text-indigo-300 inline-flex items-center gap-1">
                          {ep.isFinale ? <Flag className="w-3 h-3 text-amber-500" /> : null}
                          Tập {ep.episodeNumber}/{sr.episodes.length}
                          {ep.episodeNumber === 1 ? ' • Mở màn' : ep.isFinale ? ' • KẾT THÚC CHUỖI' : ''}
                        </span>
                        <span className="font-mono text-[10px] text-zinc-500">{formatDateTimeVN(ep.scheduleIso)}</span>
                      </div>

                      <h4 className="text-xs font-bold line-clamp-2">{ep.title}</h4>

                      <div className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        {ep.prevRecapPrompt && (
                          <p className="line-clamp-2">
                            <span className="font-bold text-amber-600 dark:text-amber-300">⏪ Nhắc tập trước:</span> {ep.prevRecapPrompt}
                          </p>
                        )}
                        <p className="line-clamp-2">
                          <span className="font-bold text-emerald-600 dark:text-emerald-300">
                            {ep.isFinale ? '🏁 Kết thúc chuỗi:' : '👉 Hé lộ tập sau:'}
                          </span>{' '}
                          {ep.nextTeaserPrompt}
                        </p>
                      </div>

                      <div className="pt-1 flex items-center justify-between gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            ep.status === 'drafted'
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                              : 'bg-zinc-200/70 dark:bg-white/10 text-zinc-600 dark:text-zinc-300'
                          }`}
                        >
                          {ep.status === 'drafted' ? 'Đã soạn kịch bản' : 'Chờ dựng'}
                        </span>
                        <Button size="xs" variant="primary" onClick={() => handleOpenEpisodeInStudio(sr, ep)}>
                          <PlayCircle className="w-3 h-3" />
                          <span>Dựng Tập {ep.episodeNumber}</span>
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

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
                      <div className="flex items-center justify-between flex-wrap gap-2 pt-2 border-t border-zinc-200/60 dark:border-white/8 text-[11px]">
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
                  new Blob([JSON.stringify({ plannerItems, presets, seriesPlans }, null, 2)], { type: 'application/json' }),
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
                      if (Array.isArray(data.seriesPlans)) batchUpsertSeriesPlans(data.seriesPlans);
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
