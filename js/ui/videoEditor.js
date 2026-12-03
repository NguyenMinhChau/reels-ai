/* ==========================================================================
   Multi-Track Timeline Video Editor (Xood /video-editor style)
   - Clip Bin + Reorder/Duplicate/Duration Inspector + Multi-Track Timeline
   - Live 9:16 Stage Playback, Playhead Scrubbing & MP4/WAV Export
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { escapeHtml } = App.utils;
    const { MOTION_TYPES } = App.CONFIG;

    let projectTitle = '';
    let clips = [];
    let selectedClipIdx = 0;
    let visualStyle = 'ai-layered-2d';
    let voiceName = 'Aoede';
    let bgmStyle = 'upbeat';
    let showSubtitles = false;
    let isSeeking = false;
    let isBuilding = false;
    let lastExportUrl = null;
    let lastWavUrl = null;

    function revokeExports() {
        if (lastExportUrl) {
            URL.revokeObjectURL(lastExportUrl);
            lastExportUrl = null;
        }
        if (lastWavUrl) {
            URL.revokeObjectURL(lastWavUrl);
            lastWavUrl = null;
        }
        document.getElementById('ve-download-bar')?.classList.add('hidden');
    }

    function drawEmptyStageCanvas() {
        const canvas = document.getElementById('ve-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillStyle = '#0e1419';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.font = '700 24px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Timeline đang trống', canvas.width / 2, canvas.height / 2 - 18);
        ctx.fillStyle = 'rgba(255,255,255,0.56)';
        ctx.font = '500 17px Inter, sans-serif';
        ctx.fillText('Nhập chủ đề bên trái để AI Free dựng clip', canvas.width / 2, canvas.height / 2 + 18);
    }

    function computeTimelineOffsets() {
        let cursor = 0;
        return clips.map((c) => {
            const dur = Math.max(1.2, Number(c.duration) || 3.5);
            const start = cursor;
            cursor += dur;
            return { ...c, startTime: start, endTime: cursor, duration: dur };
        });
    }

    function syncMediaEngineScenes() {
        const offsets = computeTimelineOffsets();
        const topicPalettes = App.motionGraphics?.pickTopicPalette
            ? App.motionGraphics.pickTopicPalette(projectTitle, offsets.length)
            : [];
        const built = offsets.map((c, idx) => ({
            title: projectTitle,
            text: c.text,
            duration: c.duration,
            audioBuffer: c.audioBuffer || null,
            playbackRate: 1.0,
            visualStyle,
            showSubtitles,
            palette: topicPalettes[idx],
            motionType: MOTION_TYPES[idx % MOTION_TYPES.length],
            beatIndex: idx,
            totalBeats: offsets.length
        }));
        App.mediaEngine.setScenes(built, projectTitle);
        return built;
    }

    function syncPlaybackButtons(isPlaying) {
        const icon = document.getElementById('ve-play-icon');
        if (icon) {
            icon.className = isPlaying ? 'fa-solid fa-pause text-xs' : 'fa-solid fa-play ml-0.5 text-xs';
        }
    }

    function updatePlayheadUI(elapsed, total) {
        const head = document.getElementById('ve-playhead');
        const badge = document.getElementById('ve-timecode');
        const safeTotal = Math.max(0.1, total || 0.1);
        const pct = Math.min(100, Math.max(0, (elapsed / safeTotal) * 100));
        if (head) head.style.left = `${pct}%`;
        if (badge) {
            const fmt = (sec) => {
                const s = Math.max(0, Math.floor(sec));
                const mm = String(Math.floor(s / 60)).padStart(2, '0');
                const ss = String(s % 60).padStart(2, '0');
                return `${mm}:${ss}`;
            };
            badge.textContent = `${fmt(elapsed)} / ${fmt(total)}`;
        }
    }

    function renderClipBin() {
        const bin = document.getElementById('ve-clip-bin');
        if (!bin) return;
        const offsets = computeTimelineOffsets();
        if (offsets.length === 0) {
            bin.innerHTML = `
                <div class="p-4 rounded-xl border border-dashed border-[#d0d5db] dark:border-white/15 bg-[#f7f9fc] dark:bg-[#0e1419] text-center space-y-1.5">
                    <p class="text-xs font-extrabold text-[#0c1b21] dark:text-white">Chưa có clip nào</p>
                    <p class="text-[11px] text-[#5a666c] dark:text-white/60 leading-relaxed">Chọn kịch bản có sẵn ở thanh trên hoặc gõ chủ đề vào ô <strong>AI Tạo</strong> ngay phía trên để dựng timeline thực 100%.</p>
                </div>`;
            return;
        }

        bin.innerHTML = offsets
            .map((c, idx) => {
                const active = idx === selectedClipIdx;
                const cls = active
                    ? 'border-[#105aff] bg-[#eef4ff]/70 dark:bg-[#18233d] ring-1 ring-[#105aff]/30'
                    : 'border-[#e6e9ed] dark:border-white/10 bg-white dark:bg-[#161d24] hover:border-[#c0d4ff]';
                const tagColor = idx === 0
                    ? 'text-[#ff5900]'
                    : idx === offsets.length - 1
                        ? 'text-[#16a34a]'
                        : 'text-[#105aff] dark:text-[#709bff]';
                return `
                    <div data-clip-select="${idx}" class="p-2.5 rounded-xl border ${cls} cursor-pointer transition space-y-1">
                        <div class="flex items-center justify-between gap-2 text-[10px] font-mono font-bold">
                            <span class="${tagColor}">${idx === 0 ? 'HOOK' : idx === offsets.length - 1 ? 'CTA' : 'CLIP ' + (idx + 1)}</span>
                            <span class="text-[#8a949a]">${c.duration.toFixed(1)}s ${c.audioBuffer ? '🎙️' : ''}</span>
                        </div>
                        <p class="text-xs font-semibold text-[#0c1b21] dark:text-white line-clamp-2 leading-snug">${escapeHtml(c.text || '(Trống)')}</p>
                    </div>`;
            })
            .join('');
    }

    function renderTimelineTracks() {
        const trackV1 = document.getElementById('ve-track-v1');
        const trackA1 = document.getElementById('ve-track-a1');
        const ruler = document.getElementById('ve-timeline-ruler');
        if (!trackV1 || !trackA1) return;

        const offsets = computeTimelineOffsets();
        const totalDur = Math.max(1, offsets.length ? offsets[offsets.length - 1].endTime : 1);

        if (ruler) {
            const ticks = [];
            const step = totalDur > 30 ? 5 : 2;
            for (let t = 0; t <= Math.ceil(totalDur); t += step) {
                const left = Math.min(98, (t / totalDur) * 100);
                ticks.push(`<span style="left:${left}%" class="absolute top-0 text-[9px] font-mono text-[#8a949a] -translate-x-1/2">${t}s</span>`);
            }
            ruler.innerHTML = ticks.join('');
        }

        if (offsets.length === 0) {
            trackV1.innerHTML = '<div class="w-full h-10 rounded-lg border border-dashed border-[#d0d5db] dark:border-white/15 flex items-center justify-center text-[11px] text-[#8a949a]">Track V1 trống — dùng AI Tạo hoặc + Thêm Clip</div>';
            trackA1.innerHTML = '<div class="w-full h-7 rounded-md border border-dashed border-[#d0d5db] dark:border-white/15 flex items-center justify-center text-[10px] text-[#8a949a]">Track A1 trống</div>';
            return;
        }

        trackV1.innerHTML = offsets
            .map((c, idx) => {
                const widthPct = (c.duration / totalDur) * 100;
                const active = idx === selectedClipIdx;
                const bg = idx === 0
                    ? 'bg-[#ff5900]/90 text-white'
                    : idx === offsets.length - 1
                        ? 'bg-[#16a34a]/90 text-white'
                        : 'bg-[#105aff]/90 text-white';
                const ring = active ? 'ring-2 ring-white shadow-md z-10' : 'opacity-85 hover:opacity-100';
                return `
                    <button
                        type="button"
                        data-timeline-clip="${idx}"
                        style="width: ${widthPct}%;"
                        class="h-10 px-2 rounded-lg ${bg} ${ring} border border-white/20 text-left overflow-hidden flex flex-col justify-center transition cursor-pointer shrink-0"
                        title="Cảnh ${idx + 1}: ${escapeHtml(c.text)}"
                    >
                        <span class="text-[9px] font-mono font-bold uppercase opacity-90 truncate">#${idx + 1} · ${c.duration.toFixed(1)}s</span>
                        <span class="text-[10px] font-semibold truncate">${escapeHtml(c.text)}</span>
                    </button>`;
            })
            .join('');

        trackA1.innerHTML = offsets
            .map((c, idx) => {
                const widthPct = (c.duration / totalDur) * 100;
                const hasVoice = Boolean(c.audioBuffer);
                return `
                    <div
                        data-timeline-clip="${idx}"
                        style="width: ${widthPct}%;"
                        class="h-7 px-1.5 rounded-md ${hasVoice ? 'bg-emerald-500/25 border-emerald-500/50 text-emerald-700 dark:text-emerald-300' : 'bg-[#eef4ff] dark:bg-[#18233d] border-[#c0d4ff] dark:border-[#2c3a66] text-[#105aff] dark:text-[#709bff]'} border text-[9px] font-mono flex items-center justify-between overflow-hidden cursor-pointer shrink-0"
                    >
                        <span class="truncate">${hasVoice ? '🔊 TTS Voice' : '🎵 BGM Track'}</span>
                    </div>`;
            })
            .join('');
    }

    function renderInspector() {
        const clip = clips[selectedClipIdx];
        const offsets = computeTimelineOffsets();
        const curOffset = offsets[selectedClipIdx];

        const badge = document.getElementById('ve-inspector-badge');
        const rangeEl = document.getElementById('ve-inspector-range');
        const textEl = document.getElementById('ve-clip-text');
        const durEl = document.getElementById('ve-clip-duration');
        const durLabel = document.getElementById('ve-clip-duration-val');

        if (!clip || !curOffset) {
            if (badge) badge.textContent = 'TRỐNG';
            if (rangeEl) rangeEl.textContent = '0.0s → 0.0s';
            if (textEl) textEl.value = '';
            if (durEl) durEl.value = '3.5';
            if (durLabel) durLabel.textContent = '3.5s';
            return;
        }
        if (badge) badge.textContent = `CLIP #${selectedClipIdx + 1} / ${clips.length}`;
        if (rangeEl) rangeEl.textContent = `${curOffset.startTime.toFixed(1)}s → ${curOffset.endTime.toFixed(1)}s`;
        if (textEl) textEl.value = clip.text || '';
        if (durEl) durEl.value = String(curOffset.duration);
        if (durLabel) durLabel.textContent = `${curOffset.duration.toFixed(1)}s`;
    }

    function refreshAll({ seekToSelected = false } = {}) {
        if (selectedClipIdx >= clips.length) selectedClipIdx = Math.max(0, clips.length - 1);
        const offsets = computeTimelineOffsets();
        renderClipBin();
        renderTimelineTracks();
        renderInspector();

        if (clips.length === 0) {
            App.mediaEngine.setScenes([], projectTitle || 'Timeline');
            drawEmptyStageCanvas();
            const scrubber = document.getElementById('ve-scrubber');
            if (scrubber) {
                scrubber.max = '1';
                scrubber.value = '0';
            }
            updatePlayheadUI(0, 0);
            return;
        }

        syncMediaEngineScenes();
        const targetTime = seekToSelected && offsets[selectedClipIdx] ? offsets[selectedClipIdx].startTime + 0.05 : (App.mediaEngine.getPlaybackState().currentTime || 0);
        const total = App.mediaEngine.getTotalDuration();
        const clamped = Math.min(Math.max(0, targetTime), Math.max(0.05, total - 0.05));
        const scrubber = document.getElementById('ve-scrubber');
        if (scrubber) {
            scrubber.max = String(total || 1);
            scrubber.value = String(clamped);
        }
        App.mediaEngine.renderFrameAtTime(clamped);
        updatePlayheadUI(clamped, total);
    }

    function populateProjectPicker() {
        const sel = document.getElementById('ve-project-picker');
        if (!sel) return;
        const st = App.store.getState();
        const opts = ['<option value="">-- Nạp dự án hoặc kịch bản có sẵn --</option>'];
        (st.recentProjects || []).forEach((p, idx) => {
            opts.push(`<option value="proj:${idx}">🎬 [Studio] ${escapeHtml(p.title)} (${(p.scenes || []).length} cảnh)</option>`);
        });
        (st.userScripts || []).slice(0, 12).forEach((s) => {
            opts.push(`<option value="script:${escapeHtml(s.id)}">📅 [Lịch] ${escapeHtml(s.title)}</option>`);
        });
        (st.templates || []).slice(0, 15).forEach((t) => {
            opts.push(`<option value="tpl:${escapeHtml(t.id)}">📄 [Kho] ${escapeHtml(t.title)}</option>`);
        });
        sel.innerHTML = opts.join('');
    }

    function loadPayload(payload) {
        if (!payload) return;
        App.mediaEngine.stopPlayback();
        revokeExports();
        projectTitle = payload.title || 'Dự án Timeline';
        visualStyle = payload.visualStyle || 'ai-layered-2d';
        voiceName = payload.voice || 'Aoede';
        bgmStyle = payload.bgm || 'upbeat';

        const titleInput = document.getElementById('ve-project-title');
        if (titleInput) titleInput.value = projectTitle;
        const styleSel = document.getElementById('ve-visual-style');
        if (styleSel) styleSel.value = visualStyle;
        const voiceSel = document.getElementById('ve-voice');
        if (voiceSel) voiceSel.value = voiceName;
        const bgmSel = document.getElementById('ve-bgm');
        if (bgmSel) bgmSel.value = bgmStyle;

        const rawScenes = Array.isArray(payload.scenes) && payload.scenes.length > 0 ? payload.scenes : [];
        clips = rawScenes.map((s) => {
            if (typeof s === 'string') return { text: s, duration: Math.max(2.2, Math.min(5.5, s.split(/\s+/).length * 0.36)), audioBuffer: null };
            return { text: s.text || '', duration: s.duration || 3.5, audioBuffer: s.audioBuffer || null };
        });
        selectedClipIdx = 0;
        refreshAll({ seekToSelected: true });
    }

    async function handleAiQuickDump() {
        const inp = document.getElementById('ve-ai-topic');
        const btn = document.getElementById('btn-ve-ai-dump');
        const keyword = inp?.value.trim() || '';
        if (!keyword) {
            App.toast.show('Hãy nhập chủ đề để AI Free tự viết các clip nhé!', 'warning');
            inp?.focus();
            return;
        }
        if (btn && btn.disabled) return;
        const origHtml = btn ? btn.innerHTML : '';
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin text-[10px]"></i><span>Đang viết...</span>';
        }
        const targetCount = parseInt(document.getElementById('ve-ai-scenes')?.value || '15', 10) || 15;
        try {
            const res = await App.geminiApi.dumpTopicToStudioContent({
                keyword,
                tone: 'viral',
                targetCount,
                onProgress: (part, total) => {
                    if (btn) btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin text-[10px]"></i><span>P.${part}/${total}</span>`;
                }
            });
            const sc = Array.isArray(res?.scenes) ? res.scenes.filter(Boolean) : [];
            if (sc.length === 0) throw new Error('AI chưa trả về cảnh nào, thử lại với chủ đề rõ hơn nhé!');
            loadPayload({
                title: res.title || keyword,
                scenes: sc,
                visualStyle,
                voice: voiceName,
                bgm: bgmStyle,
                hashtags: res.hashtags || ''
            });
            App.store.saveRecentProject?.({
                title: res.title || keyword,
                scenes: sc,
                visualStyle,
                voice: voiceName,
                bgm: bgmStyle,
                hashtags: res.hashtags || ''
            });
            populateProjectPicker();
            App.toast.show(`AI đã tạo ${sc.length} clip cho chủ đề "${res.title || keyword}"!`);
        } catch (err) {
            if (err?.code === 'INVALID_API_KEY') {
                App.toast.show(err.message, 'warning', { actionLabel: 'Cài Key Free', onAction: () => App.modals.openSettingsModal() });
            } else {
                App.toast.show(err?.message || 'Lỗi khi AI tạo clip.', 'error');
            }
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    }

    async function handleSynthesizeAll() {
        if (clips.length === 0) {
            App.toast.show('Timeline đang trống. Hãy dùng AI Tạo hoặc chọn kịch bản có sẵn!', 'warning');
            return;
        }
        if (isBuilding) return;
        const btn = document.getElementById('btn-ve-synth');
        const origHtml = btn ? btn.innerHTML : '';
        isBuilding = true;
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Đang tạo giọng &amp; cảnh AI...</span>';
        }
        App.mediaEngine.stopPlayback();
        revokeExports();

        try {
            const hasKey = Boolean(App.store.getState().apiKey?.trim());
            const texts = clips.map((c) => c.text.trim() || projectTitle);
            let layeredSpecs = null;
            if (visualStyle === 'ai-layered-2d' && App.geminiApi?.generateLayeredAiScenes) {
                try {
                    layeredSpecs = await App.geminiApi.generateLayeredAiScenes({
                        title: projectTitle,
                        beats: texts,
                        tone: 'viral',
                        onProgress: (done, total) => {
                            if (btn) btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Vẽ 2D ${done}/${total}...</span>`;
                        }
                    });
                } catch (e) {}
            }

            if (hasKey && typeof App.geminiApi?.fetchCombinedTtsChunks === 'function') {
                try {
                    const ctxAudio = App.mediaEngine.unlockAudioSync({ skipHtmlAudio: true });
                    const chunked = await App.geminiApi.fetchCombinedTtsChunks({
                        texts,
                        voiceName,
                        ttsModel: App.CONFIG.MODELS.TTS,
                        onProgress: (chunkNo, totalChunks) => {
                            if (btn) btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Giọng AI ${chunkNo}/${totalChunks}...</span>`;
                        }
                    });
                    for (const ch of chunked.chunks || []) {
                        if (!ch.buffer) continue;
                        const rateMatch = String(ch.mimeType || '').match(/rate=(\d+)/i);
                        const parsedRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
                        const decoded = await App.mediaEngine.decodeTtsToAudioBuffer(ch.buffer, ctxAudio, parsedRate || 24000);
                        if (decoded) {
                            const segs = App.mediaEngine.splitAudioBufferIntoBeats(decoded, ch.texts, ctxAudio);
                            segs.forEach((buf, k) => {
                                const clipIdx = ch.startIdx + k;
                                if (clips[clipIdx] && buf) {
                                    clips[clipIdx].audioBuffer = buf;
                                    clips[clipIdx].duration = Math.max(1.2, buf.duration + 0.14);
                                }
                            });
                        }
                    }
                } catch (err) {
                    App.toast.show(err?.message || 'Chưa tạo được giọng đọc AI, giữ timeline hiện tại.', 'warning');
                }
            } else if (!hasKey) {
                App.toast.show('Đã cập nhật cảnh 2D (Chưa nhập Gemini API Key nên dùng nhạc nền).', 'info');
            }

            const built = syncMediaEngineScenes();
            if (Array.isArray(layeredSpecs)) {
                built.forEach((sc, idx) => {
                    if (layeredSpecs[idx]) sc.layeredAiSpec = layeredSpecs[idx];
                });
                App.mediaEngine.setScenes(built, projectTitle);
            }

            App.store.saveRecentProject?.({
                title: projectTitle,
                scenes: texts,
                visualStyle,
                voice: voiceName,
                bgm: bgmStyle,
                duration: Math.round(App.mediaEngine.getTotalDuration())
            });

            refreshAll({ seekToSelected: false });
            App.toast.show('Đã đồng bộ giọng đọc & hoạt hình 2D lên Timeline!');
        } finally {
            isBuilding = false;
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = origHtml;
            }
        }
    }

    async function handleExportTimeline() {
        if (clips.length === 0) {
            App.toast.show('Chưa có clip nào để xuất video!', 'warning');
            return;
        }
        const btn = document.getElementById('btn-ve-export');
        if (!btn || btn.disabled) return;
        btn.disabled = true;
        const origHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Đang xuất Video...</span>';
        revokeExports();

        try {
            await App.mediaEngine.prepareForExportSync();
            const built = syncMediaEngineScenes();
            await App.mediaEngine.prebuildExportAssets?.(bgmStyle);
            const result = await App.mediaEngine.fastExportVideo({
                bgmStyle,
                onProgress: (pct, msg) => {
                    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>${Math.round(pct)}% · ${escapeHtml(msg || 'Đang nén...')}</span>`;
                }
            });
            if (result?.blob) {
                lastExportUrl = URL.createObjectURL(result.blob);
                const dl = document.getElementById('btn-ve-download');
                const bar = document.getElementById('ve-download-bar');
                if (dl) {
                    dl.href = lastExportUrl;
                    dl.download = `reels-editor-${Date.now()}.${result.ext || 'mp4'}`;
                }
                if (result.wavBlob) {
                    lastWavUrl = URL.createObjectURL(result.wavBlob);
                    const wavBtn = document.getElementById('btn-ve-download-wav');
                    if (wavBtn) {
                        wavBtn.href = lastWavUrl;
                        wavBtn.classList.remove('hidden');
                    }
                }
                bar?.classList.remove('hidden');
                App.toast.show('Xuất video từ Timeline thành công!');
            }
        } catch (err) {
            App.toast.show(err?.message || 'Lỗi khi xuất video.', 'error');
        } finally {
            btn.disabled = false;
            btn.innerHTML = origHtml;
        }
    }

    function init() {
        const canvas = document.getElementById('ve-canvas');
        const badge = document.getElementById('ve-timecode');
        const scrubber = document.getElementById('ve-scrubber');
        if (!canvas) return;

        App.mediaEngine.bindCanvasElements(canvas, badge, {
            onStateChange: syncPlaybackButtons,
            onProgressUpdate: (elapsed, total) => {
                updatePlayheadUI(elapsed, total);
                if (scrubber && !isSeeking && total > 0) {
                    scrubber.max = String(total);
                    scrubber.value = String(elapsed);
                }
            }
        });

        populateProjectPicker();

        const pending = App.router?.consumeEditorHandoff?.();
        if (pending && pending.payload) {
            loadPayload(pending.payload);
        } else if (clips.length === 0) {
            const st = App.store.getState();
            if (st.recentProjects && st.recentProjects[0]) {
                loadPayload(st.recentProjects[0]);
            } else if (st.templates && st.templates[0]) {
                const t = st.templates[0];
                const sc = [t.hook, ...(t.body || '').split('\n').filter(Boolean), t.cta].filter(Boolean);
                if (sc.length > 0) loadPayload({ title: t.title, scenes: sc, hashtags: t.hashtags });
                else refreshAll({ seekToSelected: false });
            } else {
                refreshAll({ seekToSelected: false });
            }
        } else {
            refreshAll({ seekToSelected: false });
        }

        document.getElementById('btn-ve-ai-dump')?.addEventListener('click', handleAiQuickDump);
        document.getElementById('ve-ai-topic')?.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                handleAiQuickDump();
            }
        });

        document.getElementById('ve-project-picker')?.addEventListener('change', (e) => {
            const val = e.target.value;
            if (!val) return;
            const st = App.store.getState();
            if (val.startsWith('proj:')) {
                const p = st.recentProjects[parseInt(val.slice(5), 10)];
                if (p) loadPayload(p);
            } else if (val.startsWith('script:')) {
                const s = st.userScripts.find((x) => x.id === val.slice(7));
                if (s) {
                    const sc = Array.isArray(s.scenes) && s.scenes.length > 0 ? s.scenes : [s.hook, ...(s.body || '').split('\n').filter(Boolean), s.cta].filter(Boolean);
                    loadPayload({ title: s.title, scenes: sc, hashtags: s.hashtags });
                }
            } else if (val.startsWith('tpl:')) {
                const t = st.templates.find((x) => x.id === val.slice(4));
                if (t) {
                    const sc = [t.hook, ...(t.body || '').split('\n').filter(Boolean), t.cta].filter(Boolean);
                    loadPayload({ title: t.title, scenes: sc, hashtags: t.hashtags });
                }
            }
        });

        document.getElementById('ve-project-title')?.addEventListener('input', (e) => {
            projectTitle = e.target.value.trim() || 'Dự án Timeline';
            syncMediaEngineScenes();
        });
        document.getElementById('ve-visual-style')?.addEventListener('change', (e) => {
            visualStyle = e.target.value;
            refreshAll();
        });
        document.getElementById('ve-voice')?.addEventListener('change', (e) => {
            voiceName = e.target.value;
        });
        document.getElementById('ve-bgm')?.addEventListener('change', (e) => {
            bgmStyle = e.target.value;
        });
        document.getElementById('ve-subtitles')?.addEventListener('change', (e) => {
            showSubtitles = e.target.value === 'on';
            refreshAll();
        });

        const selectClip = (idx) => {
            if (!clips[idx]) return;
            selectedClipIdx = idx;
            refreshAll({ seekToSelected: true });
        };

        document.getElementById('ve-clip-bin')?.addEventListener('click', (e) => {
            const card = e.target.closest('[data-clip-select]');
            if (card) selectClip(parseInt(card.dataset.clipSelect, 10));
        });

        document.getElementById('ve-timeline-clips')?.addEventListener('click', (e) => {
            const btn = e.target.closest('[data-timeline-clip]');
            if (btn) selectClip(parseInt(btn.dataset.timelineClip, 10));
        });

        document.getElementById('ve-clip-text')?.addEventListener('input', (e) => {
            if (!clips[selectedClipIdx]) return;
            clips[selectedClipIdx].text = e.target.value;
            syncMediaEngineScenes();
            renderClipBin();
            renderTimelineTracks();
            App.mediaEngine.renderFrameAtTime(App.mediaEngine.getPlaybackState().currentTime || 0);
        });

        document.getElementById('ve-clip-duration')?.addEventListener('input', (e) => {
            if (!clips[selectedClipIdx]) return;
            clips[selectedClipIdx].duration = parseFloat(e.target.value) || 3.0;
            refreshAll({ seekToSelected: false });
        });

        document.getElementById('btn-ve-add-clip')?.addEventListener('click', () => {
            if (clips.length >= 65) return App.toast.show('Tối đa 65 clip trên timeline!', 'warning');
            const insertAt = clips.length === 0 ? 0 : selectedClipIdx + 1;
            clips.splice(insertAt, 0, { text: '', duration: 3.0, audioBuffer: null });
            selectedClipIdx = insertAt;
            refreshAll({ seekToSelected: true });
            document.getElementById('ve-clip-text')?.focus();
        });

        document.getElementById('btn-ve-dup-clip')?.addEventListener('click', () => {
            if (clips.length >= 65 || !clips[selectedClipIdx]) return;
            const c = clips[selectedClipIdx];
            clips.splice(selectedClipIdx + 1, 0, { text: c.text, duration: c.duration, audioBuffer: null });
            selectedClipIdx++;
            refreshAll({ seekToSelected: true });
        });

        document.getElementById('btn-ve-move-up')?.addEventListener('click', () => {
            if (selectedClipIdx <= 0) return;
            const [item] = clips.splice(selectedClipIdx, 1);
            selectedClipIdx--;
            clips.splice(selectedClipIdx, 0, item);
            refreshAll({ seekToSelected: true });
        });

        document.getElementById('btn-ve-move-down')?.addEventListener('click', () => {
            if (selectedClipIdx >= clips.length - 1) return;
            const [item] = clips.splice(selectedClipIdx, 1);
            selectedClipIdx++;
            clips.splice(selectedClipIdx, 0, item);
            refreshAll({ seekToSelected: true });
        });

        document.getElementById('btn-ve-del-clip')?.addEventListener('click', () => {
            if (clips.length <= 1) return App.toast.show('Cần tối thiểu 1 cảnh!', 'warning');
            clips.splice(selectedClipIdx, 1);
            selectedClipIdx = Math.max(0, selectedClipIdx - 1);
            refreshAll({ seekToSelected: true });
        });

        document.getElementById('btn-ve-play')?.addEventListener('click', () => {
            if (clips.length === 0) return App.toast.show('Timeline đang trống. Hãy dùng AI Tạo hoặc chọn kịch bản có sẵn!', 'warning');
            App.mediaEngine.unlockAudioSync();
            const st = App.mediaEngine.getPlaybackState();
            if (st.isPlaying) App.mediaEngine.pausePlayback();
            else App.mediaEngine.startPlayback({ startAt: st.currentTime || 0, bgmStyle });
        });

        document.getElementById('btn-ve-replay')?.addEventListener('click', () => {
            if (clips.length === 0) return App.toast.show('Timeline đang trống. Hãy dùng AI Tạo hoặc chọn kịch bản có sẵn!', 'warning');
            App.mediaEngine.unlockAudioSync();
            App.mediaEngine.startPlayback({ startAt: 0, bgmStyle });
        });

        if (scrubber) {
            scrubber.addEventListener('input', (e) => {
                isSeeking = true;
                const val = parseFloat(e.target.value) || 0;
                App.mediaEngine.renderFrameAtTime(val);
                updatePlayheadUI(val, App.mediaEngine.getTotalDuration());
            });
            scrubber.addEventListener('change', (e) => {
                isSeeking = false;
                App.mediaEngine.seekTo(parseFloat(e.target.value) || 0);
            });
        }

        document.getElementById('btn-ve-synth')?.addEventListener('click', handleSynthesizeAll);
        document.getElementById('btn-ve-export')?.addEventListener('click', handleExportTimeline);
    }

    App.videoEditor = { init };
})(window);
