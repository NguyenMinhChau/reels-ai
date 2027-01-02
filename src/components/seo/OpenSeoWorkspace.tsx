import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Flame,
  KeyRound,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  TriangleAlert
} from 'lucide-react';
import { useStudioStore } from '@/store/useStudioStore';
import { Button } from '@/components/ui/Button';
import { analyzeSeoAndRetention } from '@/services/seoAnalyzer';
import {
  auditCompetitorScript,
  generatePlatformCaptions,
  researchSeoKeywords
} from '@/services/aiClient';
import { copyToClipboard, sanitizeHttpUrl } from '@/lib/utils';
import type {
  CompetitorAuditResult,
  KeywordOpportunity,
  PlatformCaptions,
  TrendItem
} from '@/types/studio';

const NICHES = [
  { id: 'all', label: 'Tất cả' },
  { id: 'tech', label: 'Công nghệ AI' },
  { id: 'finance', label: 'Tài chính' },
  { id: 'life', label: 'Đời sống' },
  { id: 'health', label: 'Sức khỏe' },
  { id: 'comedy', label: 'Giải trí' },
  { id: 'science', label: 'Khoa học' },
  { id: 'overseas', label: 'Kiều bào' }
];

export const OpenSeoWorkspace: React.FC = () => {
  const title = useStudioStore((s) => s.title);
  const scenes = useStudioStore((s) => s.scenes);
  const setTopic = useStudioStore((s) => s.setTopic);
  const setTitle = useStudioStore((s) => s.setTitle);
  const setScenes = useStudioStore((s) => s.setScenes);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const showToast = useStudioStore((s) => s.showToast);

  const [mode, setMode] = useState<'trends' | 'keywords' | 'competitor'>('trends');
  const [niche, setNiche] = useState('all');
  const [query, setQuery] = useState('');
  const [loadingTrends, setLoadingTrends] = useState(false);
  const [trends, setTrends] = useState<TrendItem[]>([]);

  const [seedKw, setSeedKw] = useState('');
  const [loadingKw, setLoadingKw] = useState(false);
  const [keywords, setKeywords] = useState<KeywordOpportunity[]>([]);

  const [compInput, setCompInput] = useState('');
  const [loadingComp, setLoadingComp] = useState(false);
  const [auditResult, setAuditResult] = useState<CompetitorAuditResult | null>(null);

  const [captions, setCaptions] = useState<PlatformCaptions | null>(null);
  const [loadingSeo, setLoadingSeo] = useState(false);

  const analysis = useMemo(() => analyzeSeoAndRetention(title, scenes), [title, scenes]);

  const handleFetchTrends = async (targetNiche = niche) => {
    setLoadingTrends(true);
    try {
      const qs = new URLSearchParams({ niche: targetNiche });
      if (query.trim()) qs.set('q', query.trim());
      const res = await fetch(`/api/trends?${qs.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setTrends(Array.isArray(data.items) ? data.items : []);
      showToast(`Đã cập nhật ${(data.items || []).length} xu hướng mới nhất!`, 'success');
    } catch {
      showToast('Không tải được xu hướng từ /api/trends lúc này.', 'warning');
    } finally {
      setLoadingTrends(false);
    }
  };

  const handleResearchKeywords = async () => {
    const q = seedKw.trim() || title.trim();
    if (!q) {
      showToast('Nhập từ khóa gốc trước nhé!', 'warning');
      return;
    }
    setLoadingKw(true);
    try {
      const list = await researchSeoKeywords(q);
      setKeywords(list);
      showToast(`Đã tìm thấy ${list.length} từ khóa ngách chuẩn Search Grounding!`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lỗi nghiên cứu từ khóa.', 'warning');
    } finally {
      setLoadingKw(false);
    }
  };

  const handleAuditCompetitor = async () => {
    if (!compInput.trim()) {
      showToast('Hãy dán tiêu đề, kịch bản hoặc chủ đề đối thủ trước!', 'warning');
      return;
    }
    setLoadingComp(true);
    try {
      const res = await auditCompetitorScript(compInput.trim());
      setAuditResult(res);
      showToast('Đã phân tích đối thủ & tạo bản kịch bản phản công!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lỗi phân tích đối thủ.', 'warning');
    } finally {
      setLoadingComp(false);
    }
  };

  const handleGenerateCaptions = async () => {
    setLoadingSeo(true);
    try {
      const res = await generatePlatformCaptions(
        title,
        scenes.map((s) => s.text)
      );
      setCaptions(res);
      showToast('Đã tối ưu tiêu đề & SEO 3 nền tảng!', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Lỗi tạo caption SEO.', 'warning');
    } finally {
      setLoadingSeo(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      {/* LEFT: OpenSEO Suite */}
      <div className="lg:col-span-7 min-w-0 rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-orange-500/12 text-orange-600 dark:text-orange-300 text-[11px] font-bold mb-1">
              <Flame className="w-3.5 h-3.5" />
              <span>OpenSEO Intelligence</span>
            </div>
            <h2 className="text-base font-extrabold">Trend Radar, Từ Khóa & Phân Tích Đối Thủ</h2>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-white/8 text-xs font-semibold">
            {(
              [
                { id: 'trends', label: 'Trend' },
                { id: 'keywords', label: 'Từ khóa' },
                { id: 'competitor', label: 'Đối thủ' }
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`px-2.5 py-1 rounded-lg transition cursor-pointer ${
                  mode === tab.id ? 'bg-white dark:bg-zinc-800 text-indigo-600 dark:text-indigo-300 shadow-sm' : 'text-zinc-500'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {mode === 'trends' && (
          <>
            <div className="flex flex-wrap sm:flex-nowrap gap-2 min-w-0">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  disabled={loadingTrends}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleFetchTrends()}
                  placeholder="Tìm từ khóa trend (vd: AI, giá vàng, mẹo TikTok)..."
                  className="w-full h-10 pl-9 pr-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40 disabled:opacity-60"
                />
              </div>
              <Button variant="primary" size="sm" loading={loadingTrends} onClick={() => handleFetchTrends()}>
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Quét Tin</span>
              </Button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {NICHES.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  disabled={loadingTrends}
                  onClick={() => {
                    setNiche(n.id);
                    handleFetchTrends(n.id);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer disabled:opacity-50 disabled:pointer-events-none ${
                    niche === n.id
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-zinc-50 dark:bg-white/[0.03] border-zinc-200 dark:border-white/10 hover:border-indigo-400'
                  }`}
                >
                  {n.label}
                </button>
              ))}
            </div>

            <div className="space-y-2.5 lg:max-h-[460px] lg:overflow-y-auto lg:pr-1">
              {trends.length === 0 ? (
                <div className="p-8 text-center rounded-2xl border border-dashed border-zinc-200 dark:border-white/12 text-xs text-zinc-500">
                  Bấm <strong>Quét Tin</strong> hoặc chọn chủ đề ở trên để lấy tin tức trực tiếp từ server.
                </div>
              ) : (
                trends.map((item, idx) => {
                  const safeUrl = sanitizeHttpUrl(item.url);
                  return (
                    <div
                      key={idx}
                      className="p-3.5 rounded-2xl border border-zinc-200/80 dark:border-white/10 bg-zinc-50/70 dark:bg-white/[0.02] space-y-2 hover:border-indigo-400/60 transition"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="text-xs sm:text-sm font-bold leading-snug">{item.title}</h3>
                        {safeUrl && (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-indigo-500 hover:text-indigo-400 shrink-0 p-1"
                            title="Xem bài gốc"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">{item.description}</p>
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="font-mono text-[10px] text-orange-500 font-semibold">{item.publisher}</span>
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => {
                            setTopic(item.title);
                            setTitle(item.title);
                            setActiveTab('studio');
                            showToast('Đã đưa chủ đề vào Studio!', 'success');
                          }}
                        >
                          <Sparkles className="w-3 h-3 text-indigo-500" />
                          <span>Dựng Video</span>
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}

        {mode === 'keywords' && (
          <div className="space-y-3">
            <div className="flex gap-2">
              <input
                type="text"
                disabled={loadingKw}
                value={seedKw}
                onChange={(e) => setSeedKw(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleResearchKeywords()}
                placeholder="Nhập từ khóa gốc (vd: làm video AI, tiết kiệm tiền)..."
                className="flex-1 h-10 px-3 rounded-xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
              />
              <Button variant="primary" size="sm" loading={loadingKw} onClick={handleResearchKeywords}>
                <KeyRound className="w-3.5 h-3.5" />
                <span>Tìm Từ Khóa</span>
              </Button>
            </div>

            <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
              {keywords.length === 0 ? (
                <div className="p-8 text-center rounded-2xl border border-dashed border-zinc-200 dark:border-white/12 text-xs text-zinc-500">
                  Nghiên cứu từ khóa dài & độ cạnh tranh bằng Google Search Grounding.
                </div>
              ) : (
                keywords.map((kw, i) => (
                  <div
                    key={i}
                    className="p-3 rounded-2xl border border-zinc-200/80 dark:border-white/10 bg-zinc-50/70 dark:bg-white/[0.02] space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs sm:text-sm font-bold text-indigo-600 dark:text-indigo-300">
                        {kw.keyword}
                      </span>
                      <div className="flex items-center gap-1.5 font-mono text-[10px]">
                        <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-bold">
                          Viral {kw.viralScore}/100
                        </span>
                        <span className="px-2 py-0.5 rounded bg-zinc-200/70 dark:bg-white/10">{kw.difficulty}</span>
                      </div>
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      Intent: {kw.intent} • Hook: &ldquo;{kw.hookIdea}&rdquo;
                    </p>
                    <div className="flex justify-end">
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          setTopic(`${kw.keyword} — ${kw.hookIdea}`);
                          setTitle(kw.keyword);
                          setActiveTab('studio');
                          showToast('Đã nạp từ khóa SEO vào Studio!', 'success');
                        }}
                      >
                        <Sparkles className="w-3 h-3 text-indigo-500" />
                        <span>Viết Kịch Bản</span>
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {mode === 'competitor' && (
          <div className="space-y-3">
            <textarea
              rows={4}
              disabled={loadingComp}
              value={compInput}
              onChange={(e) => setCompInput(e.target.value)}
              placeholder="Dán tiêu đề, nội dung hoặc kịch bản video đối thủ muốn vượt mặt..."
              className="w-full p-3 rounded-2xl border border-zinc-200 dark:border-white/12 bg-zinc-50 dark:bg-zinc-950 text-xs sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
            />
            <div className="flex justify-end">
              <Button variant="primary" size="sm" loading={loadingComp} onClick={handleAuditCompetitor}>
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Mổ Xẻ & Tạo Bản Hay Hơn</span>
              </Button>
            </div>

            {auditResult && (
              <div className="p-4 rounded-2xl border border-indigo-500/25 bg-indigo-500/5 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-extrabold">Điểm đối thủ: {auditResult.score}/100</span>
                  <Button
                    size="xs"
                    variant="accent"
                    onClick={() => {
                      setTitle(auditResult.counterTitle);
                      setScenes(
                        auditResult.counterScenes.map((text, idx) => ({
                          id: `comp-${Date.now()}-${idx}`,
                          text,
                          voiceRole: 'narrator',
                          visualPrompt: '',
                          durationSec: Math.max(2.6, Math.round((text.split(/\s+/).length / 2.6) * 10) / 10),
                          motionType: idx % 2 === 0 ? 'zoomIn' : 'panRight'
                        }))
                      );
                      setActiveTab('studio');
                      showToast('Đã nạp kịch bản phản công vào Studio!', 'success');
                    }}
                  >
                    <Sparkles className="w-3 h-3" />
                    <span>Nạp Bản Mới Vào Studio</span>
                  </Button>
                </div>
                <div className="grid sm:grid-cols-2 gap-2">
                  <div className="p-2.5 rounded-xl bg-white/80 dark:bg-zinc-900/80">
                    <div className="font-bold text-emerald-600 dark:text-emerald-400 mb-1">Điểm mạnh</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                      {auditResult.strengths.map((s, i) => <li key={i}>{s}</li>)}
                    </ul>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white/80 dark:bg-zinc-900/80">
                    <div className="font-bold text-rose-500 mb-1">Lỗ hổng giữ chân</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                      {auditResult.weaknesses.map((w, i) => <li key={i}>{w}</li>)}
                    </ul>
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-white/80 dark:bg-zinc-900/80">
                  <div className="font-bold text-indigo-600 dark:text-indigo-300">
                    Đề xuất Hook mới: &ldquo;{auditResult.counterHook}&rdquo;
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* RIGHT: Retention Scorer & Multi-Platform SEO */}
      <div className="lg:col-span-5 min-w-0 space-y-4">
        <div className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-extrabold flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-emerald-500" />
              <span>Chấm Điểm Kịch Bản & SEO</span>
            </h2>
            <span className="px-3 py-1 rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-mono text-sm font-black">
              {analysis.overallScore}/100
            </span>
          </div>

          <div className="grid grid-cols-3 gap-1.5 sm:gap-2 text-center min-w-0">
            <div className="p-2 sm:p-2.5 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/70 dark:border-white/8 min-w-0">
              <div className="text-[10px] text-zinc-500">Hook 3s</div>
              <div className="text-sm font-extrabold font-mono text-indigo-500">{analysis.hookScore}</div>
            </div>
            <div className="p-2 sm:p-2.5 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/70 dark:border-white/8 min-w-0">
              <div className="text-[10px] text-zinc-500">Nhịp ({analysis.wordsPerSec})</div>
              <div className="text-sm font-extrabold font-mono text-orange-500">{analysis.pacingScore}</div>
            </div>
            <div className="p-2 sm:p-2.5 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/70 dark:border-white/8 min-w-0">
              <div className="text-[10px] text-zinc-500">CTA Cuối</div>
              <div className="text-sm font-extrabold font-mono text-emerald-500">{analysis.ctaScore}</div>
            </div>
          </div>

          {analysis.keywords.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {analysis.keywords.map((kw) => (
                <span
                  key={kw}
                  className="px-2 py-0.5 rounded-lg bg-zinc-100 dark:bg-white/8 font-mono text-[11px] text-zinc-700 dark:text-zinc-300"
                >
                  #{kw}
                </span>
              ))}
            </div>
          )}

          {analysis.warnings.length > 0 ? (
            <ul className="space-y-1.5 text-xs text-amber-600 dark:text-amber-300">
              {analysis.warnings.map((w, i) => (
                <li key={i} className="flex items-start gap-2">
                  <TriangleAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="flex items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 font-semibold">
              <CheckCircle2 className="w-4 h-4" />
              <span>Cấu trúc Hook, Nhịp đọc và CTA đạt chuẩn giữ chân!</span>
            </div>
          )}
        </div>

        <div className="rounded-3xl border border-zinc-200 dark:border-white/10 bg-white/90 dark:bg-[#111115]/90 p-5 shadow-sm space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-extrabold">Tối Ưu SEO 3 Nền Tảng</h3>
            <Button size="sm" variant="primary" loading={loadingSeo} onClick={handleGenerateCaptions}>
              <Sparkles className="w-3.5 h-3.5" />
              <span>Viết Caption SEO</span>
            </Button>
          </div>

          {captions ? (
            <div className="space-y-2.5">
              {(['tiktok', 'reels', 'shorts'] as const).map((plat) => {
                const block = captions[plat];
                const full = `${block.title}\n${block.caption}\n${block.hashtags}`;
                return (
                  <div key={plat} className="p-3 rounded-2xl bg-zinc-50 dark:bg-white/[0.03] border border-zinc-200/80 dark:border-white/10 space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono font-bold uppercase text-indigo-500">{plat}</span>
                      <button
                        type="button"
                        onClick={async () => {
                          await copyToClipboard(full);
                          showToast(`Đã copy SEO ${plat.toUpperCase()}!`, 'success');
                        }}
                        className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-white inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Copy className="w-3 h-3" /> Copy
                      </button>
                    </div>
                    <div className="text-xs font-bold">{block.title}</div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{block.caption}</div>
                    <div className="text-[11px] font-mono text-orange-500">{block.hashtags}</div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Tự động sinh Tiêu đề chuẩn tìm kiếm, Mô tả giữ chân và Bộ Hashtag riêng cho TikTok, Facebook Reels và YouTube Shorts.
            </p>
          )}
        </div>
      </div>
    </div>
  );
};
