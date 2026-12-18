/* ==========================================================================
   Brand Kit, Library & Settings Workspace — Chuyện Gì Cũng Kể
   - Manages Gemini API Key, OpenAI Key, Proxy URL, Voicebox URL, Model Check, Character Bible & JSON Backup
   - Hosts Saved Projects & Quick Idea Library without auto-spamming APIs on boot
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const { escapeHtml } = App.utils;

    let initialized = false;

    function syncForm() {
        const state = App.store.getState();
        const keyInput = document.getElementById('br-gemini-key');
        if (keyInput) keyInput.value = state.apiKey || '';
        const proxyInput = document.getElementById('br-proxy-url');
        if (proxyInput) proxyInput.value = state.proxyUrl || '';
        const openaiInput = document.getElementById('br-openai-key');
        if (openaiInput) openaiInput.value = state.openaiKey || '';
        const vbInput = document.getElementById('br-voicebox-url');
        if (vbInput) vbInput.value = state.voiceboxUrl || 'http://127.0.0.1:17493';
        const bridgeUrlInput = document.getElementById('br-studio-bridge-url');
        if (bridgeUrlInput) bridgeUrlInput.value = state.studioBridgeUrl || '';
        const bridgeTokenInput = document.getElementById('br-studio-bridge-token');
        if (bridgeTokenInput) bridgeTokenInput.value = state.studioBridgeToken || '';
        const modelSel = document.getElementById('br-text-model');
        if (modelSel) modelSel.value = state.textModel || 'auto';

        const profSel = document.getElementById('br-profile-select');
        const allProfs = App.brandKit?.getAllProfiles?.() || [];
        const active = App.brandKit?.getActiveProfile?.();
        if (profSel && allProfs.length > 0) {
            profSel.innerHTML = allProfs
                .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === active?.id ? 'selected' : ''}>${escapeHtml(p.channelName)}</option>`)
                .join('');
        }
        if (active) {
            const nameEl = document.getElementById('br-channel-name');
            const tagEl = document.getElementById('br-tagline');
            const bibleEl = document.getElementById('br-character-bible');
            const wmEl = document.getElementById('br-watermark');
            if (nameEl) nameEl.value = active.channelName || '';
            if (tagEl) tagEl.value = active.tagline || '';
            if (bibleEl) bibleEl.value = active.characterBible || '';
            if (wmEl) wmEl.checked = Boolean(active.showWatermark);
        }
    }

    function renderSavedProjects() {
        const grid = document.getElementById('br-projects-grid');
        if (!grid) return;
        const projects = App.store.getState().recentProjects || [];
        if (projects.length === 0) {
            grid.innerHTML = `<div class="col-span-full p-6 text-center rounded-2xl border border-dashed border-[#d6c9b2] text-xs text-[#78716c]">Chưa có dự án nào. Hãy bấm Dựng Video ở Xưởng 6 Bước để lưu tự động tại đây.</div>`;
            return;
        }
        grid.innerHTML = projects
            .slice(0, 12)
            .map(
                (p) => `
            <article class="min-w-0 p-3.5 rounded-2xl bg-[#fffdf8] dark:bg-[#241f1a] border border-[#e7dbc6] dark:border-[#facc15]/20 space-y-2 flex flex-col justify-between">
                <div class="min-w-0 space-y-1.5">
                    <div class="flex items-center justify-between text-[10px] font-mono text-[#57534e] dark:text-[#f5e6d3]/75">
                        <span class="px-2 py-0.5 rounded bg-[#fff8dc] dark:bg-[#3a2f14] text-[#1c1917] dark:text-[#fde047] font-bold border border-[#facc15]">${escapeHtml(p.visualStyle || '2D')}</span>
                        <button type="button" data-br-del-proj="${escapeHtml(p.id)}" class="hover:text-rose-600 cursor-pointer p-1"><i class="fa-solid fa-trash"></i></button>
                    </div>
                    <h4 class="font-extrabold text-xs sm:text-sm text-[#1c1917] dark:text-[#fffdf8] line-clamp-2 break-words">${escapeHtml(p.title)}</h4>
                    <p class="text-[11px] text-[#57534e] dark:text-[#f5e6d3]/75 line-clamp-2 break-words">${escapeHtml((p.scenes || [])[0] || '')}</p>
                </div>
                <button type="button" data-br-open-proj="${escapeHtml(p.id)}" class="w-full h-8 rounded-xl bg-[#facc15] text-[#1c1917] border border-[#1c1917] text-xs font-extrabold cursor-pointer">Mở lại trong Xưởng</button>
            </article>`
            )
            .join('');
    }

    function init() {
        if (initialized) return;
        initialized = true;

        syncForm();
        renderSavedProjects();

        document.getElementById('br-api-form')?.addEventListener('submit', (e) => {
            e.preventDefault();
            const key = document.getElementById('br-gemini-key')?.value || '';
            const proxyUrl = document.getElementById('br-proxy-url')?.value || '';
            const openaiKey = document.getElementById('br-openai-key')?.value || '';
            const vbUrl = document.getElementById('br-voicebox-url')?.value || 'http://127.0.0.1:17493';
            const bridgeUrl = document.getElementById('br-studio-bridge-url')?.value || '';
            const bridgeToken = document.getElementById('br-studio-bridge-token')?.value || '';
            const model = document.getElementById('br-text-model')?.value || 'auto';
            App.store.setTextModel(model);
            App.store.setApiKey(key);
            App.store.setProxyUrl(proxyUrl);
            App.store.setOpenaiKey(openaiKey);
            App.store.setVoiceboxUrl(vbUrl);
            App.store.setStudioBridgeUrl?.(bridgeUrl);
            App.store.setStudioBridgeToken?.(bridgeToken);
            App.geminiApi.clearMediaCaches();
            App.toast.show('Đã lưu API Key, Remote Bridge & cấu hình thành công!');
        });

        document.getElementById('br-profile-select')?.addEventListener('change', (e) => {
            if (App.brandKit?.setActiveProfile?.(e.target.value)) {
                syncForm();
                const prof = App.brandKit.getActiveProfile();
                App.toast.show(`Đã chuyển Brand Kit sang "${prof?.channelName}"!`);
            }
        });

        document.getElementById('btn-br-test-key')?.addEventListener('click', async () => {
            const btn = document.getElementById('btn-br-test-key');
            const key = document.getElementById('br-gemini-key')?.value || '';
            const status = document.getElementById('br-key-status');
            if (!btn || btn.disabled) return;
            btn.disabled = true;
            const prev = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang kiểm tra...</span>';
            try {
                const res = await App.geminiApi.testApiKey(key);
                App.store.setApiKey(key);
                if (status) status.textContent = `✓ Hoạt động tốt (${res.activeModel})`;
                App.toast.show(`Kết nối thành công! Model: ${res.activeModel}`);
            } catch (err) {
                if (status) status.textContent = `✕ ${err.message}`;
                App.toast.show(err.message || 'Key không hợp lệ.', 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        });

        document.getElementById('btn-br-test-openai')?.addEventListener('click', async () => {
            const btn = document.getElementById('btn-br-test-openai');
            const key = document.getElementById('br-openai-key')?.value || '';
            const model = document.getElementById('br-text-model')?.value || '';
            const status = document.getElementById('br-key-status');
            if (!btn || btn.disabled) return;
            btn.disabled = true;
            const prev = btn.innerHTML;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span>Đang kiểm tra...</span>';
            try {
                const res = await App.geminiApi.testOpenAiKey(key, model);
                App.store.setOpenaiKey(key);
                if (status) status.textContent = `✓ OpenAI GPT OK (${res.activeModel})`;
                App.toast.show(`Kết nối OpenAI GPT thành công! Model: ${res.activeModel}`);
            } catch (err) {
                if (status) status.textContent = `✕ ${err.message}`;
                App.toast.show(err.message || 'OpenAI API Key không hợp lệ.', 'error');
            } finally {
                btn.disabled = false;
                btn.innerHTML = prev;
            }
        });

        document.getElementById('btn-br-save-brand')?.addEventListener('click', () => {
            const active = App.brandKit?.getActiveProfile?.();
            const channelName = document.getElementById('br-channel-name')?.value.trim() || active?.channelName || 'Creator Studio';
            const tagline = document.getElementById('br-tagline')?.value.trim() || '';
            const characterBible = document.getElementById('br-character-bible')?.value.trim() || '';
            const showWatermark = Boolean(document.getElementById('br-watermark')?.checked);
            App.brandKit?.updateActiveProfile({ channelName, tagline, characterBible, showWatermark, enabled: active?.id !== 'generic-creator' || Boolean(characterBible) });
            const stBible = document.getElementById('st-brand-bible');
            if (stBible) stBible.value = characterBible;
            App.toast.show(`Đã cập nhật Brand Kit "${channelName}"!`);
        });

        document.getElementById('btn-br-clear-cache')?.addEventListener('click', () => {
            App.geminiApi.clearMediaCaches();
            App.toast.show('Đã dọn bộ nhớ đệm Ảnh/Giọng nói IndexedDB!');
        });

        document.getElementById('btn-br-export-json')?.addEventListener('click', () => {
            const data = App.store.exportBackup();
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `chuyen-gi-cung-ke-backup-${new Date().toISOString().slice(0, 10)}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 3000);
            App.toast.show('Đã xuất file sao lưu JSON!');
        });

        document.getElementById('br-import-json')?.addEventListener('change', (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = (ev) => {
                try {
                    App.store.importBackup(JSON.parse(ev.target.result));
                    renderSavedProjects();
                    App.toast.show('Đã khôi phục dữ liệu!');
                } catch (err) {
                    App.toast.show('File sao lưu không hợp lệ.', 'error');
                } finally {
                    e.target.value = '';
                }
            };
            reader.readAsText(f);
        });

        document.getElementById('br-projects-grid')?.addEventListener('click', (e) => {
            const del = e.target.closest('button[data-br-del-proj]');
            if (del) {
                App.store.removeRecentProject(del.dataset.brDelProj);
                return;
            }
            const op = e.target.closest('button[data-br-open-proj]');
            if (op) {
                const p = (App.store.getState().recentProjects || []).find((x) => x.id === op.dataset.brOpenProj);
                if (p) App.studioWorkspace?.openPayloadFromStore?.(p);
            }
        });

        App.store.subscribe('projects', renderSavedProjects);
    }

    App.brandWorkspace = { init, syncForm };
})(window);
