/* ==========================================================================
   Visual Node Workflow Studio Builder (Xood /builder/studio/xxx style)
   - Interactive draggable node canvas + dynamic SVG Bezier connectors
   - Node Inspector panel + Live End-to-End AI Reels Pipeline Execution
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { escapeHtml } = App.utils;

    const DEFAULT_NODES = [
        { id: 'n1', step: '01', type: 'input', title: 'Chủ đề & Tone', subtitle: 'Khởi tạo từ khóa & tệp khán giả', x: 36, y: 40, icon: 'fa-bolt', color: 'orange', status: 'ready' },
        { id: 'n2', step: '02', type: 'script', title: 'AI Viết Kịch Bản', subtitle: 'Tạo Hook 3s & 5-10 phân cảnh', x: 300, y: 40, icon: 'fa-wand-magic-sparkles', color: 'blue', status: 'idle' },
        { id: 'n3', step: '03', type: 'audit', title: 'Duyệt Chính Sách', subtitle: 'Kiểm tra từ khóa & sự thật', x: 564, y: 40, icon: 'fa-shield-halved', color: 'green', status: 'idle' },
        { id: 'n4', step: '04', type: 'audio', title: 'Giọng Đọc & BGM', subtitle: 'Gemini TTS + Nhạc nền đồng bộ', x: 36, y: 215, icon: 'fa-microphone-lines', color: 'blue', status: 'ready' },
        { id: 'n5', step: '05', type: 'visual', title: 'Đạo Diễn 2D/3D', subtitle: 'Hoạt hình 2D AI Sáng Tác 3 Lớp', x: 300, y: 215, icon: 'fa-palette', color: 'orange', status: 'ready' },
        { id: 'n6', step: '06', type: 'output', title: 'Đóng Gói & Xuất', subtitle: 'Sẵn sàng gửi sang Studio / Editor', x: 564, y: 215, icon: 'fa-rocket', color: 'ink', status: 'idle' }
    ];

    const EDGES = [
        ['n1', 'n2'],
        ['n2', 'n3'],
        ['n3', 'n4'],
        ['n4', 'n5'],
        ['n5', 'n6']
    ];

    let nodes = [];
    let selectedNodeId = 'n1';
    let isRunning = false;
    let pipelineData = {
        topic: '',
        tone: 'viral',
        targetScenes: 8,
        title: '',
        scenes: [],
        safetySummary: '',
        safetyScore: null,
        voice: 'Aoede',
        bgm: 'upbeat',
        visualStyle: 'ai-layered-2d',
        hashtags: ''
    };

    function resetState() {
        nodes = DEFAULT_NODES.map((n) => ({ ...n }));
        selectedNodeId = 'n1';
    }

    function getStatusBadge(status) {
        if (status === 'running') {
            return '<span class="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#eef4ff] text-[#105aff] border border-[#c0d4ff]"><i class="fa-solid fa-spinner fa-spin mr-0.5"></i>RUN</span>';
        }
        if (status === 'done') {
            return '<span class="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#dcfce7] text-[#16a34a]">DONE</span>';
        }
        if (status === 'error') {
            return '<span class="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#fee2e2] text-[#dc2626]">ERR</span>';
        }
        if (status === 'ready') {
            return '<span class="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#fff0e8] text-[#ff5900]">READY</span>';
        }
        return '<span class="px-1.5 py-0.5 rounded-full text-[9px] font-mono font-bold bg-[#f7f9fc] dark:bg-[#1d2630] text-[#8a949a]">IDLE</span>';
    }

    function drawEdges() {
        const svg = document.getElementById('wb-edges-svg');
        const canvas = document.getElementById('wb-canvas');
        if (!svg || !canvas) return;
        const cardW = 216;
        const cardH = 96;

        svg.innerHTML = EDGES.map(([fromId, toId]) => {
            const a = nodes.find((n) => n.id === fromId);
            const b = nodes.find((n) => n.id === toId);
            if (!a || !b) return '';

            let x1 = a.x + cardW;
            let y1 = a.y + cardH / 2;
            let x2 = b.x;
            let y2 = b.y + cardH / 2;

            // Wrap-around connection n3 -> n4
            if (b.x < a.x - 40) {
                x1 = a.x + cardW / 2;
                y1 = a.y + cardH;
                x2 = b.x + cardW / 2;
                y2 = b.y;
                const midY = (y1 + y2) / 2;
                const d = `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
                const stroke = b.status === 'running' || a.status === 'done' ? '#105aff' : '#9aa6d4';
                return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${b.status === 'running' ? 3 : 2}" stroke-dasharray="${b.status === 'running' ? '6 4' : ''}" />`;
            }

            const dx = Math.max(48, Math.abs(x2 - x1) * 0.5);
            const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
            const isActive = a.status === 'done' || b.status === 'running' || b.status === 'done';
            const stroke = isActive ? '#105aff' : '#9aa6d4';
            return `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${isActive ? 2.5 : 1.75}" />`;
        }).join('');
    }

    function renderNodes() {
        const layer = document.getElementById('wb-nodes-layer');
        if (!layer) return;

        layer.innerHTML = nodes
            .map((n) => {
                const isSelected = n.id === selectedNodeId;
                const ring = isSelected
                    ? 'border-[#105aff] ring-2 ring-[#105aff]/20 shadow-lg'
                    : n.status === 'running'
                        ? 'border-[#105aff] shadow-md'
                        : 'border-[#e6e9ed] dark:border-white/15 shadow-sm';
                const iconBg = n.color === 'orange'
                    ? 'bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900]'
                    : n.color === 'green'
                        ? 'bg-[#dcfce7] dark:bg-emerald-500/20 text-[#16a34a]'
                        : n.color === 'ink'
                            ? 'bg-[#0c1b21] text-white'
                            : 'bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] dark:text-[#709bff]';

                return `
                    <div
                        data-node-id="${n.id}"
                        style="left: ${n.x}px; top: ${n.y}px; width: 216px;"
                        class="wb-node absolute select-none rounded-2xl bg-white dark:bg-[#161d24] border ${ring} p-3 cursor-grab active:cursor-grabbing transition-shadow"
                    >
                        <div class="flex items-center justify-between gap-1.5 mb-2">
                            <span class="text-[10px] font-mono font-bold text-[#8a949a]">NODE ${n.step}</span>
                            ${getStatusBadge(n.status)}
                        </div>
                        <div class="flex items-start gap-2.5">
                            <div class="w-8 h-8 rounded-lg ${iconBg} flex items-center justify-center shrink-0 text-xs">
                                <i class="fa-solid ${n.icon}"></i>
                            </div>
                            <div class="min-w-0">
                                <h4 class="font-extrabold text-xs text-[#0c1b21] dark:text-white truncate">${escapeHtml(n.title)}</h4>
                                <p class="text-[10px] text-[#5a666c] dark:text-white/60 line-clamp-2 mt-0.5 leading-snug">${escapeHtml(n.subtitle)}</p>
                            </div>
                        </div>
                        <span class="absolute -left-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white dark:bg-[#0e1419] border-2 border-[#105aff]"></span>
                        <span class="absolute -right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-[#ff5900] border-2 border-white dark:border-[#0e1419]"></span>
                    </div>`;
            })
            .join('');

        drawEdges();
    }

    function renderInspector() {
        const panel = document.getElementById('wb-inspector-body');
        const node = nodes.find((n) => n.id === selectedNodeId) || nodes[0];
        if (!panel || !node) return;

        const headerHtml = `
            <div class="flex items-center justify-between gap-2 pb-3 border-b border-[#e6e9ed] dark:border-white/10">
                <div>
                    <span class="text-[10px] font-mono font-bold text-[#105aff] uppercase">NODE ${node.step} INSPECTOR</span>
                    <h3 class="text-sm font-extrabold text-[#0c1b21] dark:text-white">${escapeHtml(node.title)}</h3>
                </div>
                ${getStatusBadge(node.status)}
            </div>`;

        if (node.id === 'n1') {
            const st = App.store.getState();
            const tplOpts = (st.templates || []).slice(0, 12).map((t) => `<option value="${escapeHtml(t.title)}">${escapeHtml(t.title)}</option>`).join('');
            panel.innerHTML = `${headerHtml}
                <div class="space-y-3 pt-3">
                    ${tplOpts ? `<div>
                        <label class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Hoặc chọn nhanh từ Kho AI</label>
                        <select id="wb-pick-tpl" class="w-full h-9 px-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-xs font-semibold truncate">
                            <option value="">-- Chọn chủ đề từ Kho kịch bản AI --</option>
                            ${tplOpts}
                        </select>
                    </div>` : ''}
                    <div>
                        <label class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Chủ đề / Từ khóa đầu vào</label>
                        <textarea id="wb-inp-topic" rows="3" placeholder="Nhập chủ đề bất kỳ để AI Free tự viết kịch bản &amp; dựng cấu hình 2D..." class="w-full px-3 py-2 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-[#f7f9fc] dark:bg-[#0e1419] text-xs font-semibold focus:outline-none focus:border-[#105aff]">${escapeHtml(pipelineData.topic)}</textarea>
                    </div>
                    <div class="grid grid-cols-2 gap-2">
                        <div>
                            <label class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Phong cách</label>
                            <select id="wb-inp-tone" class="w-full h-9 px-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-xs font-bold">
                                <option value="viral" ${pipelineData.tone === 'viral' ? 'selected' : ''}>🔥 Gu Triệu View</option>
                                <option value="funny" ${pipelineData.tone === 'funny' ? 'selected' : ''}>😂 Hài Xéo Xắt</option>
                                <option value="drama" ${pipelineData.tone === 'drama' ? 'selected' : ''}>⚠️ Kịch Tính</option>
                                <option value="healing" ${pipelineData.tone === 'healing' ? 'selected' : ''}>🌙 Chữa Lành</option>
                            </select>
                        </div>
                        <div>
                            <label class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Thời lượng / Số cảnh</label>
                            <select id="wb-inp-scenes" class="w-full h-9 px-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-xs font-bold">
                                <option value="5" ${pipelineData.targetScenes === 5 ? 'selected' : ''}>5 cảnh (~20s)</option>
                                <option value="8" ${pipelineData.targetScenes === 8 ? 'selected' : ''}>8 cảnh (~35s)</option>
                                <option value="12" ${pipelineData.targetScenes === 12 ? 'selected' : ''}>12 cảnh (~50s)</option>
                                <option value="15" ${pipelineData.targetScenes === 15 ? 'selected' : ''}>15 cảnh (~1 phút)</option>
                                <option value="22" ${pipelineData.targetScenes === 22 ? 'selected' : ''}>22 cảnh (~1.5 phút)</option>
                                <option value="28" ${pipelineData.targetScenes === 28 ? 'selected' : ''}>28 cảnh (~2 phút)</option>
                                <option value="40" ${pipelineData.targetScenes === 40 ? 'selected' : ''}>40 cảnh (~3 phút)</option>
                                <option value="60" ${pipelineData.targetScenes === 60 ? 'selected' : ''}>60 cảnh (~4.5 phút)</option>
                            </select>
                        </div>
                    </div>
                </div>`;
        } else if (node.id === 'n2') {
            const listHtml = pipelineData.scenes.length > 0
                ? pipelineData.scenes.map((s, idx) => `<div class="p-2 rounded-lg bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-xs"><span class="font-mono font-bold text-[#105aff] mr-1">#${idx + 1}</span>${escapeHtml(s)}</div>`).join('')
                : '<p class="text-xs text-[#8a949a] py-4 text-center">Bấm <strong>Chạy Workflow AI</strong> ở thanh trên để Node này tự động sinh kịch bản.</p>';
            panel.innerHTML = `${headerHtml}<div class="space-y-2 pt-3 max-h-72 overflow-y-auto">${listHtml}</div>`;
        } else if (node.id === 'n3') {
            panel.innerHTML = `${headerHtml}
                <div class="pt-3 space-y-2">
                    <div class="p-3 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-xs">
                        ${pipelineData.safetySummary
                            ? `${typeof pipelineData.safetyScore === 'number' ? `<p class="font-bold text-[#16a34a] mb-1">Điểm an toàn: ${pipelineData.safetyScore}/100</p>` : ''}<p class="text-[#5a666c] dark:text-white/75">${escapeHtml(pipelineData.safetySummary)}</p>`
                            : '<span class="text-[#8a949a]">Chưa kiểm duyệt — chạy Workflow để tự quét từ nhạy cảm &amp; fact-check.</span>'}
                    </div>
                </div>`;
        } else if (node.id === 'n4') {
            panel.innerHTML = `${headerHtml}
                <div class="space-y-3 pt-3">
                    <div>
                        <label class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Giọng đọc AI Việt</label>
                        <select id="wb-inp-voice" class="w-full h-9 px-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-xs font-bold">
                            <option value="Aoede" ${pipelineData.voice === 'Aoede' ? 'selected' : ''}>👩 Nữ Truyền Cảm (Aoede)</option>
                            <option value="Fenrir" ${pipelineData.voice === 'Fenrir' ? 'selected' : ''}>👨 Nam Năng Lượng (Fenrir)</option>
                            <option value="Puck" ${pipelineData.voice === 'Puck' ? 'selected' : ''}>👨 Nam Vui Tươi (Puck)</option>
                            <option value="Kore" ${pipelineData.voice === 'Kore' ? 'selected' : ''}>👩 Nữ Sắc Nét (Kore)</option>
                        </select>
                    </div>
                    <div>
                        <label class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Nhạc nền Mood</label>
                        <select id="wb-inp-bgm" class="w-full h-9 px-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-xs font-bold">
                            <option value="upbeat" ${pipelineData.bgm === 'upbeat' ? 'selected' : ''}>🎶 Vui Tươi Bắt Trend</option>
                            <option value="lofi" ${pipelineData.bgm === 'lofi' ? 'selected' : ''}>🎵 Lo-Fi Chill</option>
                            <option value="morning" ${pipelineData.bgm === 'morning' ? 'selected' : ''}>☀️ Buổi Sáng Tích Cực</option>
                            <option value="alert" ${pipelineData.bgm === 'alert' ? 'selected' : ''}>⚠️ Nhịp Cảnh Báo</option>
                            <option value="healing" ${pipelineData.bgm === 'healing' ? 'selected' : ''}>🌙 Chữa Lành</option>
                        </select>
                    </div>
                </div>`;
        } else if (node.id === 'n5') {
            panel.innerHTML = `${headerHtml}
                <div class="space-y-3 pt-3">
                    <div>
                        <label class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Động cơ Render Hình Ảnh</label>
                        <select id="wb-inp-style" class="w-full h-9 px-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-xs font-bold">
                            <option value="ai-layered-2d" ${pipelineData.visualStyle === 'ai-layered-2d' ? 'selected' : ''}>🎨 Hoạt Hình 2D AI Độc Bản 3 Lớp</option>
                            <option value="motion" ${pipelineData.visualStyle === 'motion' ? 'selected' : ''}>🎬 Hoạt Hình 2D Đạo Diễn Nhanh</option>
                            <option value="rough-sketch" ${pipelineData.visualStyle === 'rough-sketch' ? 'selected' : ''}>✏️ Sketchbook Vẽ Tay 2D</option>
                            <option value="ui-motion" ${pipelineData.visualStyle === 'ui-motion' ? 'selected' : ''}>✨ Motion UI AI Hiện Đại</option>
                            <option value="3d-cinema" ${pipelineData.visualStyle === '3d-cinema' ? 'selected' : ''}>🌐 Phim 3D Three.js + VRM</option>
                        </select>
                    </div>
                </div>`;
        } else if (node.id === 'n6') {
            const hasOutput = pipelineData.scenes.length > 0;
            panel.innerHTML = `${headerHtml}
                <div class="space-y-3 pt-3">
                    <div class="p-3 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-xs space-y-1">
                        <p class="font-bold text-[#0c1b21] dark:text-white">${escapeHtml(pipelineData.title || 'Chưa có đầu ra')}</p>
                        <p class="text-[#5a666c] dark:text-white/65">${hasOutput ? `${pipelineData.scenes.length} cảnh • ${pipelineData.visualStyle} • ${pipelineData.voice}` : 'Bấm Chạy Workflow AI để tạo trọn gói.'}</p>
                    </div>
                    ${hasOutput ? `
                        <button type="button" id="wb-send-studio" class="w-full h-9 rounded-xl xood-btn-primary text-xs font-bold cursor-pointer">Mở ngay trong Studio Video 2D</button>
                        <button type="button" id="wb-send-editor" class="w-full h-9 rounded-xl bg-[#0c1b21] hover:bg-[#1f2c33] text-white text-xs font-bold cursor-pointer">Mở trong Timeline Video Editor</button>
                    ` : ''}
                </div>`;
        }
    }

    function syncInspectorInputs() {
        const topicEl = document.getElementById('wb-inp-topic');
        if (topicEl) pipelineData.topic = topicEl.value;
        const toneEl = document.getElementById('wb-inp-tone');
        if (toneEl) pipelineData.tone = toneEl.value;
        const scenesEl = document.getElementById('wb-inp-scenes');
        if (scenesEl) pipelineData.targetScenes = parseInt(scenesEl.value, 10) || 8;
        const voiceEl = document.getElementById('wb-inp-voice');
        if (voiceEl) pipelineData.voice = voiceEl.value;
        const bgmEl = document.getElementById('wb-inp-bgm');
        if (bgmEl) pipelineData.bgm = bgmEl.value;
        const styleEl = document.getElementById('wb-inp-style');
        if (styleEl) pipelineData.visualStyle = styleEl.value;
    }

    function setNodeStatus(id, status) {
        const n = nodes.find((item) => item.id === id);
        if (n) n.status = status;
        renderNodes();
    }

    async function runPipeline() {
        if (isRunning) return;
        syncInspectorInputs();
        if (!pipelineData.topic.trim()) {
            App.toast.show('Hãy chọn Node 01 và nhập chủ đề trước!', 'warning');
            selectedNodeId = 'n1';
            renderNodes();
            renderInspector();
            return;
        }

        isRunning = true;
        const runBtn = document.getElementById('btn-wb-run');
        const origHtml = runBtn ? runBtn.innerHTML : '';
        if (runBtn) {
            runBtn.disabled = true;
            runBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Đang chạy Pipeline...</span>';
        }

        try {
            setNodeStatus('n1', 'done');
            setNodeStatus('n2', 'running');
            const scriptRes = await App.geminiApi.dumpTopicToStudioContent({
                keyword: pipelineData.topic,
                tone: pipelineData.tone,
                targetCount: pipelineData.targetScenes,
                onProgress: (part, total) => {
                    if (runBtn) runBtn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>Viết phần ${part}/${total}...</span>`;
                }
            });
            pipelineData.title = scriptRes.title || pipelineData.topic;
            pipelineData.scenes = Array.isArray(scriptRes.scenes) ? scriptRes.scenes : [];
            pipelineData.hashtags = scriptRes.hashtags || '';
            setNodeStatus('n2', 'done');

            setNodeStatus('n3', 'running');
            const audit = await App.geminiApi.auditScriptPolicyAndFacts({
                title: pipelineData.title,
                scenes: pipelineData.scenes
            });
            pipelineData.safetyScore = typeof audit?.score === 'number' ? audit.score : null;
            pipelineData.safetySummary = audit?.summary || 'Đã hoàn tất kiểm duyệt AI.';
            if (Array.isArray(audit?.improvedScenes) && audit.improvedScenes.length > 0) {
                pipelineData.scenes = audit.improvedScenes;
            }
            setNodeStatus('n3', 'done');

            setNodeStatus('n4', 'done');
            setNodeStatus('n5', 'done');
            setNodeStatus('n6', 'done');

            App.store.saveRecentProject?.({
                title: pipelineData.title,
                scenes: pipelineData.scenes,
                visualStyle: pipelineData.visualStyle,
                voice: pipelineData.voice,
                bgm: pipelineData.bgm,
                hashtags: pipelineData.hashtags
            });

            selectedNodeId = 'n6';
            renderNodes();
            renderInspector();
            document.getElementById('btn-wb-open-studio')?.classList.remove('hidden');
            document.getElementById('btn-wb-open-editor')?.classList.remove('hidden');
            App.toast.show('Workflow hoàn tất! Đã tạo kịch bản sạch & đóng gói cấu hình 2D.');
        } catch (err) {
            setNodeStatus('n2', 'error');
            if (err.code === 'INVALID_API_KEY') {
                App.toast.show(err.message, 'warning', { actionLabel: 'Cài Key', onAction: () => App.modals.openSettingsModal() });
            } else {
                App.toast.show(err.message || 'Lỗi khi chạy Workflow AI.', 'error');
            }
        } finally {
            isRunning = false;
            if (runBtn) {
                runBtn.disabled = false;
                runBtn.innerHTML = origHtml;
            }
        }
    }

    function openPayloadInStudio() {
        App.videoStudio.open({
            title: pipelineData.title || pipelineData.topic,
            scenes: pipelineData.scenes,
            hashtags: pipelineData.hashtags
        });
    }

    function openPayloadInEditor() {
        App.router.handoffToEditor({
            type: 'custom',
            payload: {
                title: pipelineData.title || pipelineData.topic,
                scenes: pipelineData.scenes,
                visualStyle: pipelineData.visualStyle,
                voice: pipelineData.voice,
                bgm: pipelineData.bgm,
                hashtags: pipelineData.hashtags
            }
        });
    }

    function init() {
        resetState();
        renderNodes();
        renderInspector();

        const layer = document.getElementById('wb-nodes-layer');
        let dragging = null;

        layer?.addEventListener('pointerdown', (e) => {
            const card = e.target.closest('.wb-node');
            if (!card) return;
            const id = card.dataset.nodeId;
            syncInspectorInputs();
            selectedNodeId = id;
            renderNodes();
            renderInspector();

            const isDesktopCanvas = typeof window !== 'undefined' ? window.innerWidth >= 768 : true;
            if (!isDesktopCanvas) {
                document.getElementById('wb-inspector-body')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                return;
            }
            const node = nodes.find((n) => n.id === id);
            if (!node) return;
            dragging = { node, startX: e.clientX, startY: e.clientY, origX: node.x, origY: node.y };
            card.setPointerCapture?.(e.pointerId);
        });

        layer?.addEventListener('pointermove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - dragging.startX;
            const dy = e.clientY - dragging.startY;
            dragging.node.x = Math.max(12, Math.min(720, Math.round(dragging.origX + dx)));
            dragging.node.y = Math.max(12, Math.min(340, Math.round(dragging.origY + dy)));
            const el = layer.querySelector(`[data-node-id="${dragging.node.id}"]`);
            if (el) {
                el.style.left = `${dragging.node.x}px`;
                el.style.top = `${dragging.node.y}px`;
            }
            drawEdges();
        });

        layer?.addEventListener('pointerup', () => {
            dragging = null;
        });

        document.getElementById('wb-inspector-body')?.addEventListener('change', (e) => {
            if (e.target && e.target.id === 'wb-pick-tpl' && e.target.value) {
                pipelineData.topic = e.target.value;
                const topicEl = document.getElementById('wb-inp-topic');
                if (topicEl) topicEl.value = e.target.value;
                return;
            }
            syncInspectorInputs();
        });
        document.getElementById('wb-inspector-body')?.addEventListener('input', syncInspectorInputs);
        document.getElementById('wb-inspector-body')?.addEventListener('click', (e) => {
            if (e.target.closest('#wb-send-studio')) openPayloadInStudio();
            if (e.target.closest('#wb-send-editor')) openPayloadInEditor();
        });

        document.getElementById('btn-wb-run')?.addEventListener('click', runPipeline);
        document.getElementById('btn-wb-reset')?.addEventListener('click', () => {
            resetState();
            renderNodes();
            renderInspector();
        });
        document.getElementById('btn-wb-open-studio')?.addEventListener('click', openPayloadInStudio);
        document.getElementById('btn-wb-open-editor')?.addEventListener('click', openPayloadInEditor);
    }

    App.workflowBuilder = { init };
})(window);
