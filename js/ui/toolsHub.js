/* ==========================================================================
   AI Tools Hub Controller (Xood /tools experience)
   - Interactive workbench for Hook Lab, 2D Beat Splitter, Policy Audit, Caption SEO
   - Direct 1-click handoff into Studio 2D or Multi-Track Video Editor
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { escapeHtml, copyToClipboard } = App.utils;

    const TOOLS = [
        {
            id: 'hook-lab',
            cat: 'script',
            icon: 'fa-bolt',
            badge: 'AI TEXT',
            color: 'orange',
            title: 'AI Hook & Tiêu Đề Triệu View',
            desc: 'Nhập 1 chủ đề bất kỳ để AI tạo 5 kịch bản mở đầu 3s đầu cực cuốn theo nhiều góc nhìn.',
            actionLabel: 'Mở công cụ'
        },
        {
            id: 'beat-splitter',
            cat: 'video',
            icon: 'fa-scissors',
            badge: '2D SYNC',
            color: 'blue',
            title: 'Tách Content Sẵn → Nhịp Hoạt Hình 2D',
            desc: 'Dán bài viết hoặc kịch bản dài, AI tự chia thành các nhịp 1.8–3s khớp từng khung hình.',
            actionLabel: 'Mở công cụ'
        },
        {
            id: 'policy-audit',
            cat: 'audit',
            icon: 'fa-shield-halved',
            badge: 'POLICY SAFE',
            color: 'green',
            title: 'Kiểm Duyệt Chính Sách & Chống Tin Giả',
            desc: 'Quét từ ngữ nhạy cảm Facebook Reels/TikTok/Shorts, chấm điểm an toàn & tự viết lại.',
            actionLabel: 'Mở công cụ'
        },
        {
            id: 'caption-seo',
            cat: 'script',
            icon: 'fa-hashtag',
            badge: 'SOCIAL SEO',
            color: 'blue',
            title: 'Tạo Caption, CTA & Hashtag Viral',
            desc: 'Tạo mô tả bài đăng tối ưu giữ chân, kêu gọi tương tác tự nhiên và bộ hashtag đúng ngách.',
            actionLabel: 'Mở công cụ'
        },
        {
            id: 'node-builder',
            cat: 'video',
            icon: 'fa-diagram-project',
            badge: 'WORKFLOW',
            color: 'ink',
            title: 'Workflow Node Studio Builder',
            desc: 'Kéo-thả và chạy chuỗi Node tự động: Chủ đề → Kịch bản → Duyệt → Giọng đọc → 2D.',
            href: 'builder.html',
            actionLabel: 'Mở Builder'
        },
        {
            id: 'timeline-editor',
            cat: 'video',
            icon: 'fa-sliders',
            badge: 'TIMELINE',
            color: 'orange',
            title: 'Multi-Track Video Timeline Editor',
            desc: 'Sắp xếp thứ tự cảnh, điều chỉnh clip trên timeline nhiều track & xuất video 9:16.',
            href: 'video-editor.html',
            actionLabel: 'Mở Editor'
        }
    ];

    let activeCat = 'all';
    let activeToolId = 'hook-lab';
    let lastGeneratedPayload = null;

    function getToneStyle(color) {
        if (color === 'orange') return 'bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900] dark:text-[#ff7a33] border-[#ffe2cc] dark:border-[#ff5900]/30';
        if (color === 'green') return 'bg-[#dcfce7] dark:bg-emerald-500/20 text-[#16a34a] dark:text-emerald-300 border-emerald-200 dark:border-emerald-500/30';
        if (color === 'ink') return 'bg-[#0c1b21] text-white border-white/15';
        return 'bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] dark:text-[#709bff] border-[#c0d4ff] dark:border-[#2c3a66]';
    }

    function renderGrid() {
        const grid = document.getElementById('tools-hub-grid');
        if (!grid) return;

        const filtered = activeCat === 'all' ? TOOLS : TOOLS.filter((t) => t.cat === activeCat);
        grid.innerHTML = filtered
            .map((t) => {
                const isSelected = t.id === activeToolId;
                const badgeCls = getToneStyle(t.color);
                const borderHighlight = isSelected
                    ? 'border-[#105aff] ring-2 ring-[#105aff]/15 dark:border-[#4079ff]'
                    : '';
                const actionHtml = t.href
                    ? `<a href="${t.href}" data-page-link="${t.href.replace('.html', '')}" class="h-9 px-3.5 rounded-xl bg-[#0c1b21] dark:bg-[#1d2630] hover:bg-[#105aff] text-white text-xs font-bold inline-flex items-center gap-1.5 transition"><span>${t.actionLabel}</span><i class="fa-solid fa-arrow-right text-[10px]"></i></a>`
                    : `<button type="button" data-select-tool="${t.id}" class="h-9 px-3.5 rounded-xl ${isSelected ? 'xood-btn-primary' : 'bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-[#0c1b21] dark:text-white hover:border-[#105aff]'} text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"><span>${isSelected ? 'Đang mở' : t.actionLabel}</span></button>`;

                return `
                    <article class="xood-surface rounded-2xl p-4 sm:p-5 flex flex-col justify-between gap-4 card-hover ${borderHighlight}">
                        <div class="space-y-3">
                            <div class="flex items-center justify-between gap-2">
                                <div class="w-10 h-10 rounded-xl border flex items-center justify-center text-base ${badgeCls}">
                                    <i class="fa-solid ${t.icon}"></i>
                                </div>
                                <span class="px-2 py-0.5 rounded-md border text-[10px] font-mono font-bold ${badgeCls}">${t.badge}</span>
                            </div>
                            <div>
                                <h3 class="font-extrabold text-sm sm:text-base text-[#0c1b21] dark:text-white">${escapeHtml(t.title)}</h3>
                                <p class="text-xs text-[#5a666c] dark:text-white/65 mt-1 leading-relaxed">${escapeHtml(t.desc)}</p>
                            </div>
                        </div>
                        <div class="pt-3 border-t border-[#e6e9ed] dark:border-white/10 flex items-center justify-between gap-2">
                            <span class="text-[11px] font-mono text-[#8a949a]">${t.href ? 'Dedicated Page' : 'Quick Workbench'}</span>
                            ${actionHtml}
                        </div>
                    </article>
                `;
            })
            .join('');
    }

    function renderWorkbench() {
        const titleEl = document.getElementById('tool-wb-title');
        const descEl = document.getElementById('tool-wb-desc');
        const labelEl = document.getElementById('tool-wb-input-label');
        const inputEl = document.getElementById('tool-wb-input');
        const extraRow = document.getElementById('tool-wb-extra');
        const resultEl = document.getElementById('tool-wb-output');

        const meta = TOOLS.find((t) => t.id === activeToolId) || TOOLS[0];
        if (titleEl) titleEl.textContent = meta.title;
        if (descEl) descEl.textContent = meta.desc;
        if (resultEl) {
            resultEl.innerHTML = '<p class="text-xs text-[#8a949a] text-center py-6">Nhập nội dung bên trái và bấm <strong>Chạy công cụ AI</strong> để xem kết quả.</p>';
        }
        lastGeneratedPayload = null;
        document.getElementById('btn-tool-to-studio')?.classList.add('hidden');
        document.getElementById('btn-tool-to-editor')?.classList.add('hidden');

        if (!inputEl || !labelEl) return;
        if (activeToolId === 'hook-lab') {
            labelEl.textContent = 'Chủ đề / Ngách video muốn tạo Hook';
            inputEl.placeholder = 'VD: Mẹo tiết kiệm tiền cho nhân viên văn phòng, Review AI tạo video 2026...';
            extraRow?.classList.remove('hidden');
        } else if (activeToolId === 'beat-splitter') {
            labelEl.textContent = 'Dán bài viết hoặc đoạn thoại dài cần tách nhịp 2D';
            inputEl.placeholder = 'Dán 3-10 câu nội dung vào đây. Hệ thống sẽ chia nhịp 1.8-3s khớp hoạt hình 2D...';
            extraRow?.classList.add('hidden');
        } else if (activeToolId === 'policy-audit') {
            labelEl.textContent = 'Dán kịch bản cần kiểm duyệt chính sách & sự thật';
            inputEl.placeholder = 'Mỗi câu 1 dòng để AI kiểm tra từ ngữ nhạy cảm Facebook/TikTok & đề xuất câu sửa...';
            extraRow?.classList.add('hidden');
        } else if (activeToolId === 'caption-seo') {
            labelEl.textContent = 'Nội dung video / ý chính để tạo Caption + Hashtag';
            inputEl.placeholder = 'Nhập tiêu đề hoặc tóm tắt nội dung video của bạn...';
            extraRow?.classList.add('hidden');
        }
    }

    async function runActiveTool() {
        const btn = document.getElementById('btn-tool-run');
        const inputEl = document.getElementById('tool-wb-input');
        const toneEl = document.getElementById('tool-wb-tone');
        const outputEl = document.getElementById('tool-wb-output');
        const raw = inputEl?.value.trim() || '';
        if (!raw) {
            App.toast.show('Hãy nhập nội dung trước khi chạy công cụ!', 'warning');
            inputEl?.focus();
            return;
        }
        if (!btn || btn.disabled) return;

        btn.disabled = true;
        const origHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Đang xử lý AI...</span>';
        if (outputEl) {
            outputEl.innerHTML = '<div class="py-8 text-center text-xs font-bold text-[#105aff]"><i class="fa-solid fa-spinner fa-spin mr-1.5"></i>Đang phân tích &amp; tạo kết quả...</div>';
        }

        try {
            if (activeToolId === 'hook-lab') {
                const targetCount = parseInt(document.getElementById('tool-wb-scenes')?.value || '5', 10) || 5;
                if (targetCount >= 14) {
                    const longRes = await App.geminiApi.dumpTopicToStudioContent({
                        keyword: raw,
                        tone: toneEl?.value || 'viral',
                        targetCount,
                        onProgress: (part, total) => {
                            btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Viết phần ${part}/${total}...</span>`;
                        }
                    });
                    const scenes = Array.isArray(longRes?.scenes) ? longRes.scenes : [];
                    lastGeneratedPayload = { title: longRes.title || raw, scenes, hashtags: longRes.hashtags || '' };
                    outputEl.innerHTML = `
                        <div class="p-3 rounded-xl bg-[#eef4ff]/80 dark:bg-[#18233d] border border-[#c0d4ff] dark:border-[#2c3a66] flex items-center justify-between gap-2">
                            <span class="text-xs font-extrabold text-[#0c1b21] dark:text-white">${escapeHtml(longRes.title || raw)}</span>
                            <span class="text-[11px] font-mono font-bold text-[#105aff] shrink-0">${scenes.length} cảnh</span>
                        </div>` +
                        scenes
                            .map(
                                (s, idx) => `
                                <div class="flex items-start gap-2 p-2.5 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-xs">
                                    <span class="px-2 py-0.5 rounded-md font-mono font-bold text-[10px] bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] shrink-0">Cảnh ${idx + 1}</span>
                                    <span class="text-[#0c1b21] dark:text-white/90 leading-relaxed">${escapeHtml(s)}</span>
                                </div>`
                            )
                            .join('');
                } else {
                    const list = await App.geminiApi.dumpFreshScripts({
                        existingTitles: [],
                        customTopic: raw,
                        tone: toneEl?.value || 'viral',
                        count: 5
                    });
                    App.store.prependTemplates(list);
                    const first = list[0];
                    if (first) {
                        const scenes = [first.hook, ...(first.body || '').split('\n').map((s) => s.replace(/^[•\-]\s*/, '').trim()), first.cta].filter(Boolean);
                        lastGeneratedPayload = { title: first.title, scenes, hashtags: first.hashtags || '' };
                    }
                    outputEl.innerHTML = list
                        .map(
                            (item, idx) => `
                            <div class="p-3 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 space-y-1.5">
                                <div class="flex items-center justify-between gap-2">
                                    <span class="text-[10px] font-mono font-bold text-[#ff5900]">HOOK #${idx + 1} • ${escapeHtml(item.viralScore || '95%')}</span>
                                    <button type="button" data-copy-text="${escapeHtml(item.hook)}" class="text-[11px] font-bold text-[#105aff] hover:underline cursor-pointer">Copy Hook</button>
                                </div>
                                <h4 class="font-bold text-xs text-[#0c1b21] dark:text-white">${escapeHtml(item.title)}</h4>
                                <p class="text-xs text-[#1f2c33] dark:text-white/80 italic">"${escapeHtml(item.hook)}"</p>
                            </div>`
                        )
                        .join('');
                }
            } else if (activeToolId === 'beat-splitter') {
                const res = await App.geminiApi.dumpContentTo2DScenes({ rawContent: raw, mode: 'polish' });
                const scenes = Array.isArray(res?.scenes) ? res.scenes : raw.split(/[.!?\n]+/).map((s) => s.trim()).filter(Boolean);
                lastGeneratedPayload = { title: res?.title || raw.slice(0, 60), scenes, hashtags: '' };
                outputEl.innerHTML = scenes
                    .map(
                        (s, idx) => `
                        <div class="flex items-start gap-2 p-2.5 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-xs">
                            <span class="px-2 py-0.5 rounded-md font-mono font-bold text-[10px] bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] shrink-0">Cảnh ${idx + 1}</span>
                            <span class="text-[#0c1b21] dark:text-white/90 leading-relaxed">${escapeHtml(s)}</span>
                        </div>`
                    )
                    .join('');
            } else if (activeToolId === 'policy-audit') {
                const scenes = raw.split(/\n+/).map((s) => s.trim()).filter(Boolean);
                const report = await App.geminiApi.auditScriptPolicyAndFacts({ title: scenes[0] || 'Kịch bản kiểm duyệt', scenes });
                const safeScenes = Array.isArray(report?.improvedScenes) && report.improvedScenes.length > 0 ? report.improvedScenes : scenes;
                lastGeneratedPayload = { title: safeScenes[0] || 'Kịch bản an toàn', scenes: safeScenes, hashtags: '' };
                const statusBadge =
                    report.status === 'safe'
                        ? '<span class="px-2.5 py-1 rounded-full bg-[#16a34a] text-white text-[11px] font-bold">🟢 An toàn ' + report.score + '/100</span>'
                        : report.status === 'caution'
                            ? '<span class="px-2.5 py-1 rounded-full bg-[#ff5900] text-white text-[11px] font-bold">🟡 Cần lưu ý ' + report.score + '/100</span>'
                            : '<span class="px-2.5 py-1 rounded-full bg-[#dc2626] text-white text-[11px] font-bold">🔴 Rủi ro ' + report.score + '/100</span>';
                outputEl.innerHTML = `
                    <div class="p-3.5 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 space-y-2.5">
                        <div class="flex items-center justify-between gap-2 flex-wrap">
                            ${statusBadge}
                            <span class="text-xs font-bold text-[#0c1b21] dark:text-white">${escapeHtml(report.summary || '')}</span>
                        </div>
                        <ul class="space-y-1 text-xs text-[#5a666c] dark:text-white/75">
                            ${(report.flags || []).map((f) => `<li class="text-[#dc2626] dark:text-rose-300 font-semibold">⚠️ ${escapeHtml(f)}</li>`).join('')}
                            ${(report.factCheckNotes || []).map((n) => `<li>🔍 ${escapeHtml(n)}</li>`).join('')}
                        </ul>
                    </div>`;
            } else if (activeToolId === 'caption-seo') {
                const scenes = raw.split(/[.!?\n]+/).map((s) => s.trim()).filter(Boolean);
                const hasKey = Boolean(App.store.getState().apiKey?.trim());
                const cap = hasKey
                    ? await App.geminiApi.generateSocialCaption({ title: scenes[0] || raw, scenes, existingHashtags: '' })
                    : App.geminiApi.buildLocalSocialCaption({ title: scenes[0] || raw, scenes, existingHashtags: '' });
                lastGeneratedPayload = { title: scenes[0] || raw.slice(0, 60), scenes, hashtags: cap.hashtags || '' };
                outputEl.innerHTML = `
                    <div class="p-3.5 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 space-y-2.5">
                        <div class="flex justify-between items-center gap-2 flex-wrap">
                            <span class="text-[11px] font-mono font-bold text-[#105aff]">${hasKey ? 'CAPTION + HASHTAGS DO AI TẠO' : 'TRÍCH XUẤT HASHTAGS TỪ VĂN BẢN (CHƯA DÙNG AI KEY)'}</span>
                            <button type="button" data-copy-text="${escapeHtml(cap.fullPost)}" class="h-7 px-2.5 rounded-lg bg-[#105aff] text-white text-[11px] font-bold cursor-pointer">Copy Ngay</button>
                        </div>
                        <pre class="whitespace-pre-wrap font-sans text-xs text-[#0c1b21] dark:text-white/90 leading-relaxed">${escapeHtml(cap.fullPost)}</pre>
                    </div>`;
            }

            if (lastGeneratedPayload) {
                document.getElementById('btn-tool-to-studio')?.classList.remove('hidden');
                document.getElementById('btn-tool-to-editor')?.classList.remove('hidden');
            }
        } catch (err) {
            if (err.code === 'INVALID_API_KEY') {
                App.toast.show(err.message, 'warning', { actionLabel: 'Cài Key', onAction: () => App.modals.openSettingsModal() });
            } else {
                App.toast.show(err.message || 'Không thể chạy công cụ lúc này.', 'error');
            }
            outputEl.innerHTML = `<p class="text-xs text-[#dc2626] p-4 text-center">${escapeHtml(err.message || 'Đã xảy ra lỗi.')}</p>`;
        } finally {
            btn.disabled = false;
            btn.innerHTML = origHtml;
        }
    }

    function init() {
        renderGrid();
        renderWorkbench();

        document.getElementById('tools-cat-bar')?.addEventListener('click', (e) => {
            const chip = e.target.closest('button[data-tool-cat]');
            if (!chip) return;
            activeCat = chip.dataset.toolCat || 'all';
            document.querySelectorAll('#tools-cat-bar button[data-tool-cat]').forEach((b) => {
                const active = b.dataset.toolCat === activeCat;
                b.className = active
                    ? 'shrink-0 h-8 px-3.5 rounded-full text-xs font-bold bg-[#0c1b21] dark:bg-[#105aff] text-white cursor-pointer'
                    : 'shrink-0 h-8 px-3.5 rounded-full text-xs font-bold bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-[#5a666c] dark:text-white/75 hover:border-[#105aff] cursor-pointer';
            });
            renderGrid();
        });

        document.getElementById('tools-hub-grid')?.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-select-tool]');
            if (!btn) return;
            activeToolId = btn.dataset.selectTool;
            renderGrid();
            renderWorkbench();
            document.getElementById('tool-workbench')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        });

        document.getElementById('btn-tool-run')?.addEventListener('click', runActiveTool);
        document.getElementById('btn-tool-to-studio')?.addEventListener('click', () => {
            if (lastGeneratedPayload) App.videoStudio.open(lastGeneratedPayload);
        });
        document.getElementById('btn-tool-to-editor')?.addEventListener('click', () => {
            if (lastGeneratedPayload) App.router.handoffToEditor({ type: 'custom', payload: lastGeneratedPayload });
        });
        document.getElementById('tool-wb-output')?.addEventListener('click', (e) => {
            const cp = e.target.closest('button[data-copy-text]');
            if (!cp) return;
            copyToClipboard(cp.dataset.copyText || '').then((ok) => {
                if (ok) App.toast.show('Đã copy vào clipboard!');
            });
        });
    }

    App.toolsHub = { init };
})(window);
