/* ==========================================================================
   Shared Xood Multi-Page AppShell Layout (Header, Sidebar Rail, Sticky Mobile
   Capsule Nav, Toast Container & Shared Quick-Edit Dialogs)
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});

    const NAV_GROUPS = [
        {
            title: 'Sáng tạo AI',
            items: [
                { key: 'home', href: 'index.html', icon: 'fa-house', label: 'Trang chủ (AI Pilot)' },
                { key: 'tools', href: 'tools.html', icon: 'fa-toolbox', label: 'AI Tools Hub', tag: 'NEW' },
                { key: 'builder', href: 'builder.html', icon: 'fa-diagram-project', label: 'Workflow Builder', tag: 'NODE' },
                { key: 'studio', href: 'studio.html', icon: 'fa-film', label: 'Studio Video 2D', tag: '2D' },
                { key: 'video-editor', href: 'video-editor.html', icon: 'fa-sliders-h', label: 'Video Editor Pro', tag: 'PRO' },
                { key: 'series', href: 'series.html', icon: 'fa-layer-group', label: 'Chuỗi Seri Phim' }
            ]
        },
        {
            title: 'Thư viện & Xu hướng',
            items: [
                { key: 'library', href: 'library.html', icon: 'fa-book-open', label: 'Thư viện & Assets', badgeId: 'library-badge' },
                { key: 'trends', href: 'trends.html', icon: 'fa-satellite-dish', label: 'Radar Tin Hot', liveDot: true },
                { key: 'planner', href: 'planner.html', icon: 'fa-calendar-check', label: 'Lịch Đăng Reels', badgeId: 'planner-badge' },
                { key: 'guide', href: 'guide.html', icon: 'fa-bolt', label: 'Thuật Toán 1M' }
            ]
        },
        {
            title: 'Hệ thống',
            items: [
                { key: 'settings', href: 'settings.html', icon: 'fa-sliders', label: 'Cài Đặt AI & Key' }
            ]
        }
    ];

    const MOBILE_BOTTOM_TABS = [
        { key: 'home', href: 'index.html', icon: 'fa-house', label: 'Trang chủ' },
        { key: 'studio', href: 'studio.html', icon: 'fa-film', label: 'Studio 2D' },
        { key: 'video-editor', href: 'video-editor.html', icon: 'fa-sliders-h', label: 'Editor' },
        { key: 'library', href: 'library.html', icon: 'fa-book-open', label: 'Thư viện' }
    ];

    const ALL_PAGES_FOR_DRAWER = [
        { key: 'home', href: 'index.html', icon: 'fa-house', label: 'Trang chủ AI', desc: 'Ý tưởng & Bắt đầu nhanh' },
        { key: 'studio', href: 'studio.html', icon: 'fa-film', label: 'Studio Video 2D', desc: 'Tạo video & Giọng AI' },
        { key: 'video-editor', href: 'video-editor.html', icon: 'fa-sliders-h', label: 'Video Editor', desc: 'Chỉnh Timeline từng Clip' },
        { key: 'library', href: 'library.html', icon: 'fa-book-open', label: 'Thư viện & Assets', desc: 'Kho kịch bản & Dự án' },
        { key: 'tools', href: 'tools.html', icon: 'fa-toolbox', label: 'AI Tools Hub', desc: 'Hook 3s, Cắt nhịp, SEO' },
        { key: 'builder', href: 'builder.html', icon: 'fa-diagram-project', label: 'Workflow Builder', desc: 'Quy trình Node tự động' },
        { key: 'series', href: 'series.html', icon: 'fa-layer-group', label: 'Chuỗi Seri Phim', desc: 'Kịch bản nhiều tập' },
        { key: 'trends', href: 'trends.html', icon: 'fa-satellite-dish', label: 'Radar Tin Hot', desc: 'Xu hướng mới hôm nay' },
        { key: 'planner', href: 'planner.html', icon: 'fa-calendar-check', label: 'Lịch Đăng Reels', desc: 'Quản lý lịch xuất bản' },
        { key: 'guide', href: 'guide.html', icon: 'fa-bolt', label: 'Thuật Toán 1M', desc: 'Cẩm nang tăng view' },
        { key: 'settings', href: 'settings.html', icon: 'fa-sliders', label: 'Cài Đặt AI', desc: 'API Key Free & Sao lưu' }
    ];

    let isMounted = false;
    let storeSubscribed = false;
    let keyboardGuardBound = false;

    const SIDEBAR_ACTIVE = ['bg-[#eef4ff]', 'dark:bg-[#18233d]', 'text-[#105aff]', 'dark:text-[#709bff]', 'border-[#c0d4ff]', 'dark:border-[#2c3a66]', 'font-bold'];
    const SIDEBAR_INACTIVE = ['border-transparent', 'font-semibold', 'text-[#5a666c]', 'dark:text-white/70', 'hover:bg-[#f7f9fc]', 'dark:hover:bg-[#161d24]', 'hover:text-[#0c1b21]', 'dark:hover:text-white'];

    const MOBILE_ACTIVE = ['text-[#105aff]', 'dark:text-[#709bff]', 'font-extrabold'];
    const MOBILE_INACTIVE = ['text-[#5a666c]', 'dark:text-white/65', 'font-semibold'];

    function buildSidebarNavHtml(activePage) {
        return NAV_GROUPS.map((grp) => {
            const links = grp.items
                .map((item) => {
                    const isActive = item.key === activePage;
                    const cls = (isActive ? SIDEBAR_ACTIVE : SIDEBAR_INACTIVE).join(' ');
                    const rightDecor = item.badgeId
                        ? `<span id="${item.badgeId}" class="px-1.5 py-0.5 text-[10px] font-mono font-bold bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] dark:text-[#709bff] rounded-full shrink-0">0</span>`
                        : item.tag
                            ? `<span class="px-1.5 py-0.5 rounded-md text-[9px] font-mono font-bold bg-[#fff0e8] dark:bg-[#2a1c12] text-[#ff5900] shrink-0">${item.tag}</span>`
                            : item.liveDot
                                ? '<span class="w-1.5 h-1.5 rounded-full bg-[#ff5900] shrink-0"></span>'
                                : '';
                    return `
                        <a href="${item.href}" data-page-link="${item.key}" data-nav-variant="sidebar" class="w-full h-9 px-2.5 rounded-xl border text-xs flex items-center gap-2.5 transition ${cls}">
                            <i class="fa-solid ${item.icon} w-4 text-center shrink-0"></i>
                            <span class="truncate flex-1 text-left">${item.label}</span>
                            ${rightDecor}
                        </a>
                    `;
                })
                .join('');
            return `
                <div class="space-y-1">
                    <p class="px-2.5 pb-1 text-[10px] font-mono font-bold uppercase tracking-wider text-[#8a949a]">${grp.title}</p>
                    ${links}
                </div>
            `;
        }).join('');
    }

    function buildMobileBottomBarHtml(activePage) {
        const tabs = MOBILE_BOTTOM_TABS.map((item) => {
            const isActive = item.key === activePage;
            const cls = (isActive ? MOBILE_ACTIVE : MOBILE_INACTIVE).join(' ');
            return `
                <a href="${item.href}" data-page-link="${item.key}" data-nav-variant="pill" class="flex-1 min-w-0 py-2 px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] leading-tight whitespace-nowrap transition ${cls}">
                    <i class="fa-solid ${item.icon} text-base shrink-0"></i>
                    <span class="truncate max-w-full">${item.label}</span>
                </a>
            `;
        }).join('');
        return `${tabs}
            <button type="button" id="btn-mobile-drawer-toggle" class="flex-1 min-w-0 py-2 px-1 flex flex-col items-center justify-center gap-0.5 text-[11px] leading-tight whitespace-nowrap font-semibold text-[#5a666c] dark:text-white/70 cursor-pointer">
                <i class="fa-solid fa-grip text-base shrink-0"></i>
                <span>Tất cả</span>
            </button>`;
    }

    function buildMobileDrawerHtml(activePage) {
        const cards = ALL_PAGES_FOR_DRAWER.map((item) => {
            const isActive = item.key === activePage;
            const cls = isActive
                ? 'border-[#105aff] bg-[#eef4ff] dark:bg-[#18233d] text-[#105aff] dark:text-[#709bff]'
                : 'border-[#e6e9ed] dark:border-white/10 bg-[#f7f9fc] dark:bg-[#1d2630] text-[#0c1b21] dark:text-white';
            return `
                <a href="${item.href}" data-page-link="${item.key}" data-nav-variant="drawer" class="p-3 rounded-2xl border flex items-start gap-2.5 transition ${cls}">
                    <div class="w-8 h-8 rounded-xl bg-white dark:bg-[#0e1419] border border-[#e6e9ed] dark:border-white/10 flex items-center justify-center shrink-0 text-sm text-[#105aff] dark:text-[#709bff]">
                        <i class="fa-solid ${item.icon}"></i>
                    </div>
                    <div class="min-w-0">
                        <div class="text-xs font-extrabold truncate">${item.label}</div>
                        <div class="text-[11px] text-[#5a666c] dark:text-white/60 truncate">${item.desc}</div>
                    </div>
                </a>
            `;
        }).join('');
        return `
            <div id="mobile-menu-drawer" class="lg:hidden fixed inset-0 z-50 hidden bg-[#0c1b21]/55 flex items-end justify-center">
                <div class="bg-white dark:bg-[#161d24] w-full rounded-t-3xl border-t border-[#e6e9ed] dark:border-white/15 p-4 space-y-3 max-h-[82vh] overflow-y-auto safe-pb">
                    <div class="flex items-center justify-between">
                        <span class="text-sm font-extrabold text-[#0c1b21] dark:text-white">Tất cả tính năng Studio</span>
                        <button type="button" id="btn-close-mobile-drawer" class="w-9 h-9 rounded-full bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 flex items-center justify-center text-[#5a666c] dark:text-white/75 cursor-pointer">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </div>
                    <div class="grid grid-cols-2 gap-2.5">${cards}</div>
                </div>
            </div>
        `;
    }

    function buildModalsAndToastsHtml() {
        return `
            <div id="toast-container" class="fixed bottom-20 lg:bottom-4 right-4 left-4 sm:left-auto z-[70] flex flex-col items-stretch sm:items-end gap-2 pointer-events-none"></div>

            <!-- Quick Script Create / Edit Dialog -->
            <div id="script-modal" class="fixed inset-0 z-50 hidden bg-[#0c1b21]/65 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto">
                <div class="modal-panel bg-white dark:bg-[#161d24] w-full max-w-2xl rounded-t-3xl sm:rounded-3xl shadow-2xl border border-[#e6e9ed] dark:border-white/15 overflow-hidden max-h-[92vh] flex flex-col safe-pb sm:pb-0">
                    <div class="px-5 py-4 border-b border-[#e6e9ed] dark:border-white/10 flex items-center justify-between shrink-0">
                        <h3 id="modal-title" class="font-extrabold text-base sm:text-lg text-[#0c1b21] dark:text-white">Lên Lịch Kịch Bản Reels</h3>
                        <button type="button" data-close-modal="script-modal" class="w-9 h-9 rounded-full bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] dark:hover:bg-[#25303c] flex items-center justify-center text-[#5a666c] dark:text-white/75 cursor-pointer">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </div>
                    <form id="script-form" class="p-4 sm:p-5 space-y-3.5 overflow-y-auto min-h-0 flex-1">
                        <input type="hidden" id="edit-id" />
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label for="input-title" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Tiêu đề video *</label>
                                <input type="text" id="input-title" required placeholder="VD: Mẹo giữ hành lá tươi cả tháng" class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-sm focus:outline-none focus:border-[#105aff]" />
                            </div>
                            <div>
                                <label for="input-status" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Trạng thái sản xuất</label>
                                <select id="input-status" class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 text-sm focus:outline-none focus:border-[#105aff] bg-white dark:bg-[#0e1419]">
                                    <option value="idea">🟡 Ý tưởng &amp; Cần sản xuất</option>
                                    <option value="scheduled">🔵 Sẵn sàng / Đã đặt lịch</option>
                                    <option value="published">🟢 Đã đăng lên Reels</option>
                                </select>
                            </div>
                        </div>
                        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            <div>
                                <label for="input-schedule" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Ngày &amp; Giờ dự kiến đăng</label>
                                <input type="datetime-local" id="input-schedule" class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-sm focus:outline-none focus:border-[#105aff]" />
                            </div>
                            <div>
                                <label for="input-hashtags" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Bộ Hashtag đề xuất</label>
                                <input type="text" id="input-hashtags" placeholder="#reelsvn #cuocsonghangngay #meovat" class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-sm focus:outline-none focus:border-[#105aff]" />
                            </div>
                        </div>
                        <div>
                            <label for="input-hook" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Câu Hook 3 giây đầu (Giữ chân người xem) *</label>
                            <input type="text" id="input-hook" required placeholder="VD: Đừng vứt hành lá thẳng vào tủ lạnh nữa nếu không muốn..." class="w-full px-3.5 py-2.5 rounded-xl border border-[#ffe2cc] dark:border-[#ff5900]/40 text-sm focus:outline-none focus:border-[#ff5900] bg-[#fff0e8]/50 dark:bg-[#2a1c12]/60" />
                        </div>
                        <div>
                            <label for="input-body" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Nội dung chi tiết các phân cảnh</label>
                            <textarea id="input-body" rows="4" placeholder="Mô tả chi tiết các bước hoặc câu thoại..." class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-sm focus:outline-none focus:border-[#105aff]"></textarea>
                        </div>
                        <div>
                            <label for="input-cta" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Câu kêu gọi hành động (CTA cuối video)</label>
                            <input type="text" id="input-cta" placeholder="VD: Lưu ngay video này lại và Follow mình để biết thêm mẹo hay!" class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-sm focus:outline-none focus:border-[#105aff]" />
                        </div>
                        <div class="pt-2 flex items-center justify-end gap-2.5 border-t border-[#e6e9ed] dark:border-white/10">
                            <button type="button" data-close-modal="script-modal" class="h-10 px-4 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] text-xs sm:text-sm font-bold text-[#5a666c] dark:text-white/80 inline-flex items-center justify-center whitespace-nowrap cursor-pointer">Hủy</button>
                            <button type="submit" class="h-10 px-5 rounded-xl xood-btn-primary text-xs sm:text-sm font-bold inline-flex items-center justify-center whitespace-nowrap cursor-pointer">Lưu vào Lịch</button>
                        </div>
                    </form>
                </div>
            </div>

            <!-- Quick 30-Day Goal Update Dialog -->
            <div id="goal-modal" class="fixed inset-0 z-50 hidden bg-[#0c1b21]/65 backdrop-blur-sm flex items-center justify-center p-4">
                <div class="modal-panel bg-white dark:bg-[#161d24] w-full max-w-md rounded-3xl shadow-2xl border border-[#e6e9ed] dark:border-white/15 overflow-hidden">
                    <div class="px-5 py-4 border-b border-[#e6e9ed] dark:border-white/10 flex items-center justify-between">
                        <h3 class="font-extrabold text-base sm:text-lg text-[#0c1b21] dark:text-white">Cập nhật Tiến độ Kiếm tiền</h3>
                        <button type="button" data-close-modal="goal-modal" class="w-8 h-8 rounded-full bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] flex items-center justify-center text-[#5a666c] dark:text-white/75 cursor-pointer">
                            <i class="fa-solid fa-xmark"></i>
                        </button>
                    </div>
                    <form id="goal-form" class="p-5 space-y-4">
                        <div>
                            <label for="input-current-views" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Tổng lượt xem Reels 30 ngày qua (Mục tiêu: 1,000,000)</label>
                            <input type="number" id="input-current-views" min="0" required class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-sm font-mono font-bold focus:outline-none focus:border-[#105aff]" />
                        </div>
                        <div>
                            <label for="input-current-follows" class="block text-xs font-bold text-[#1f2c33] dark:text-white/80 mb-1">Số người theo dõi hiện tại (Mục tiêu: 5,000)</label>
                            <input type="number" id="input-current-follows" min="0" required class="w-full px-3.5 py-2.5 rounded-xl border border-[#d0d5db] dark:border-white/15 bg-white dark:bg-[#0e1419] text-sm font-mono font-bold focus:outline-none focus:border-[#105aff]" />
                        </div>
                        <div class="pt-2 flex justify-end gap-2">
                            <button type="button" data-close-modal="goal-modal" class="h-10 px-4 rounded-xl bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 text-sm font-bold text-[#5a666c] dark:text-white/80 inline-flex items-center justify-center whitespace-nowrap cursor-pointer">Đóng</button>
                            <button type="submit" class="h-10 px-5 rounded-xl xood-btn-primary text-sm font-bold inline-flex items-center justify-center whitespace-nowrap cursor-pointer">Cập nhật</button>
                        </div>
                    </form>
                </div>
            </div>
        `;
    }

    function updateSidebarBadges() {
        if (!App.store) return;
        const st = App.store.getState();
        const libBadge = document.getElementById('library-badge');
        if (libBadge) libBadge.textContent = String((st.templates || []).length);
        const planBadge = document.getElementById('planner-badge');
        if (planBadge) planBadge.textContent = String((st.userScripts || []).length);
    }

    function setActivePage(activePage, pageTitle) {
        const crumb = document.getElementById('topbar-page-crumb');
        if (crumb && pageTitle) {
            crumb.textContent = pageTitle;
        }
        if (document.body) {
            document.body.dataset.page = activePage;
            document.body.classList.remove('kb-open');
        }

        document.querySelectorAll('[data-page-link]').forEach((el) => {
            const isActive = el.dataset.pageLink === activePage;
            const variant = el.dataset.navVariant;
            if (variant === 'sidebar') {
                SIDEBAR_ACTIVE.forEach((c) => el.classList.toggle(c, isActive));
                SIDEBAR_INACTIVE.forEach((c) => el.classList.toggle(c, !isActive));
            } else if (variant === 'pill') {
                MOBILE_ACTIVE.forEach((c) => el.classList.toggle(c, isActive));
                MOBILE_INACTIVE.forEach((c) => el.classList.toggle(c, !isActive));
            } else if (variant === 'drawer') {
                el.classList.toggle('border-[#105aff]', isActive);
                el.classList.toggle('bg-[#eef4ff]', isActive);
                el.classList.toggle('dark:bg-[#18233d]', isActive);
            }
        });
        document.getElementById('mobile-menu-drawer')?.classList.add('hidden');
        document.getElementById('script-modal')?.classList.add('hidden');
        document.getElementById('goal-modal')?.classList.add('hidden');
    }

    function isEditableField(el) {
        if (!el || typeof el.tagName !== 'string') return false;
        if (el.isContentEditable) return true;
        const tag = el.tagName.toUpperCase();
        if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
        if (tag === 'INPUT') {
            const type = String(el.type || 'text').toLowerCase();
            return !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'file', 'color', 'image', 'hidden'].includes(type);
        }
        return false;
    }

    function bindMobileKeyboardGuard() {
        if (keyboardGuardBound || typeof document === 'undefined') return;
        keyboardGuardBound = true;

        let kbHideTimer = null;
        let vvKeyboardOpen = false;
        let maxViewportHeight = global.visualViewport?.height || global.innerHeight || 0;
        let lastWidth = global.innerWidth || 0;

        const syncKbClass = (open) => {
            if (!document.body) return;
            document.body.classList.toggle('kb-open', Boolean(open));
        };

        document.addEventListener('focusin', (e) => {
            if ((global.innerWidth || 0) >= 1024) return;
            if (!isEditableField(e.target)) return;
            if (kbHideTimer) {
                clearTimeout(kbHideTimer);
                kbHideTimer = null;
            }
            syncKbClass(true);
        });

        document.addEventListener('focusout', () => {
            if (kbHideTimer) clearTimeout(kbHideTimer);
            kbHideTimer = setTimeout(() => {
                kbHideTimer = null;
                if ((global.innerWidth || 0) >= 1024) {
                    syncKbClass(false);
                    return;
                }
                const stillFocused = isEditableField(document.activeElement);
                syncKbClass(stillFocused || vvKeyboardOpen);
            }, 140);
        });

        if (global.visualViewport && typeof global.visualViewport.addEventListener === 'function') {
            global.visualViewport.addEventListener('resize', () => {
                const curW = global.innerWidth || 0;
                const curH = global.visualViewport.height || 0;
                if (Math.abs(curW - lastWidth) > 80) {
                    lastWidth = curW;
                    maxViewportHeight = curH;
                } else if (curH > maxViewportHeight) {
                    maxViewportHeight = curH;
                }

                if (curW >= 1024) {
                    vvKeyboardOpen = false;
                    syncKbClass(false);
                    return;
                }

                vvKeyboardOpen = maxViewportHeight > 0 && maxViewportHeight - curH > 140;
                if (vvKeyboardOpen) {
                    syncKbClass(true);
                } else if (!isEditableField(document.activeElement)) {
                    syncKbClass(false);
                }
            });
        }
    }

    function mount(activePage, pageTitle) {
        if (isMounted) {
            setActivePage(activePage, pageTitle);
            return;
        }
        const mainEl = document.getElementById('page-main');
        if (!mainEl) return;
        isMounted = true;

        // 1. Sticky Slim Topbar Chrome (Responsive mobile -> desktop)
        const header = document.createElement('header');
        header.className = 'sticky top-0 z-30 glass-header shadow-sm w-full';
        header.innerHTML = `
            <div class="max-w-[1600px] mx-auto px-3 sm:px-5 lg:px-6 h-14 flex items-center justify-between gap-2">
                <a href="index.html" data-page-link="home" class="flex items-center gap-2 sm:gap-2.5 min-w-0 group">
                    <div class="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-[#0c1b21] border border-[#e6e9ed] dark:border-white/15 flex items-center justify-center shadow-sm shrink-0">
                        <svg viewBox="0 0 120 120" class="w-5 h-5 sm:w-6 sm:h-6" fill="none" aria-hidden="true">
                            <path d="M30 32L58 60L30 88" stroke="#105AFF" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />
                            <path d="M90 32L62 60L90 88" stroke="#4079FF" stroke-width="14" stroke-linecap="round" stroke-linejoin="round" />
                            <circle cx="60" cy="60" r="10" fill="#FF5900" />
                        </svg>
                    </div>
                    <div class="flex items-center gap-2 min-w-0">
                        <span class="text-sm sm:text-base font-extrabold text-[#0c1b21] dark:text-white tracking-tight truncate shrink-0 group-hover:text-[#105aff] transition-colors">Reels Studio</span>
                        <span class="hidden sm:inline text-[#d0d5db] dark:text-white/25">/</span>
                        <span id="topbar-page-crumb" class="hidden sm:inline-block text-xs font-semibold text-[#5a666c] dark:text-white/70 truncate">${pageTitle || ''}</span>
                    </div>
                </a>

                <div class="flex items-center gap-1.5 shrink-0">
                    <button type="button" id="api-status-badge" class="h-8 sm:h-9 px-2.5 sm:px-3 rounded-full bg-[#fff0e8] dark:bg-[#2a1c12] border border-[#ffe2cc] dark:border-[#ff5900]/30 text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer" title="Cấu hình Gemini API Key">
                        <span id="api-status-dot" class="w-2 h-2 rounded-full bg-[#ff5900]"></span>
                        <span id="api-status-label" class="inline text-xs">Cài Key</span>
                    </button>
                    <button type="button" id="btn-toggle-theme" class="w-8 h-8 sm:w-9 sm:h-9 rounded-full bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] dark:hover:bg-[#25303c] inline-flex items-center justify-center transition shrink-0 cursor-pointer" title="Chuyển giao diện Sáng / Tối">
                        <i id="theme-toggle-icon" class="fa-solid fa-moon text-[#5a666c]"></i>
                    </button>
                    <a href="settings.html" data-page-link="settings" class="lg:hidden w-8 h-8 rounded-full bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] dark:hover:bg-[#25303c] inline-flex items-center justify-center text-[#5a666c] dark:text-white/75 transition shrink-0" title="Cài đặt AI &amp; Dữ liệu">
                        <i class="fa-solid fa-sliders text-xs"></i>
                    </a>
                    <button type="button" id="btn-open-goal-mobile" class="lg:hidden w-8 h-8 rounded-full bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/10 hover:bg-[#eef1f6] text-xs font-bold text-[#0c1b21] dark:text-white/90 transition inline-flex items-center justify-center shrink-0 cursor-pointer" title="Cập nhật chỉ số 30 ngày">
                        <i class="fa-solid fa-chart-line text-[#105aff] text-xs"></i>
                    </button>
                    <button type="button" id="btn-new-script" class="w-8 h-8 sm:w-auto sm:h-9 sm:px-3 rounded-full bg-[#f7f9fc] dark:bg-[#1d2630] border border-[#e6e9ed] dark:border-white/15 hover:bg-[#eef1f6] dark:hover:bg-[#25303c] text-[#0c1b21] dark:text-white text-xs font-bold transition inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer" title="Thêm Kịch Bản">
                        <i class="fa-solid fa-plus shrink-0 text-[11px] text-[#105aff]"></i>
                        <span class="hidden sm:inline truncate">Thêm Kịch Bản</span>
                    </button>
                    <a href="studio.html" data-page-link="studio" id="btn-open-studio-scratch" class="hidden sm:inline-flex h-9 px-3.5 rounded-full xood-btn-primary active:scale-[0.98] text-xs font-bold items-center justify-center gap-1.5 whitespace-nowrap shrink-0">
                        <i class="fa-solid fa-wand-magic-sparkles shrink-0 text-[11px]"></i>
                        <span class="truncate">Mở Studio 2D</span>
                    </a>
                </div>
            </div>
        `;

        // 2. Native Thumb-Friendly Sticky Mobile Bottom Tab Bar + Drawer (lg:hidden)
        const mobileWrap = document.createElement('nav');
        mobileWrap.id = 'mobile-tab-nav';
        mobileWrap.className = 'lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white dark:bg-[#0e1419] border-t border-[#e6e9ed] dark:border-white/12 flex items-stretch shadow-[0_-4px_16px_rgba(12,27,33,0.06)]';
        mobileWrap.style.paddingBottom = 'env(safe-area-inset-bottom)';
        mobileWrap.innerHTML = buildMobileBottomBarHtml(activePage);

        const drawerContainer = document.createElement('div');
        drawerContainer.innerHTML = buildMobileDrawerHtml(activePage);
        const mobileDrawerEl = drawerContainer.firstElementChild;

        // 3. Desktop Left Sidebar + Main Viewport Shell
        const shellWrap = document.createElement('div');
        shellWrap.className = 'flex-1 flex min-h-0 max-w-[1600px] w-full mx-auto';

        const sidebar = document.createElement('aside');
        sidebar.id = 'sidebar-nav';
        sidebar.className = 'hidden lg:flex lg:flex-col w-60 xl:w-64 shrink-0 border-r border-[#e6e9ed] dark:border-white/10 bg-white/85 dark:bg-[#0e1419]/90 p-3.5 justify-between sticky top-14 h-[calc(100dvh-3.5rem)] overflow-y-auto';
        sidebar.innerHTML = `
            <div class="space-y-5">${buildSidebarNavHtml(activePage)}</div>
            <div class="pt-4 mt-4 border-t border-[#e6e9ed] dark:border-white/10">
                <div class="bg-[#f7f9fc] dark:bg-[#161d24] border border-[#e6e9ed] dark:border-white/10 rounded-2xl p-3 space-y-2.5">
                    <div class="flex items-center justify-between gap-2">
                        <span class="text-[10px] font-mono font-bold uppercase tracking-wider text-[#5a666c] dark:text-white/60 flex items-center gap-1.5">
                            <span class="w-1.5 h-1.5 rounded-full bg-[#16a34a]"></span>
                            Mục tiêu 30 ngày
                        </span>
                        <button type="button" id="btn-open-goal-desktop" class="text-[11px] font-bold text-[#105aff] dark:text-[#709bff] hover:underline cursor-pointer">Cập nhật</button>
                    </div>
                    <div>
                        <div class="flex justify-between items-center text-[11px] mb-1">
                            <span class="font-semibold text-[#5a666c] dark:text-white/70"><i class="fa-solid fa-eye text-[#105aff] mr-1"></i>View</span>
                            <span id="view-progress-text" class="font-mono font-bold text-[#0c1b21] dark:text-white">0 / 1M</span>
                        </div>
                        <div class="w-full h-1.5 bg-[#e6e9ed] dark:bg-[#25303c] rounded-full overflow-hidden">
                            <div id="view-progress-bar" class="h-full bg-[#105aff] rounded-full transition-all duration-500" style="width: 0%"></div>
                        </div>
                    </div>
                    <div>
                        <div class="flex justify-between items-center text-[11px] mb-1">
                            <span class="font-semibold text-[#5a666c] dark:text-white/70"><i class="fa-solid fa-user-plus text-[#ff5900] mr-1"></i>Follow</span>
                            <span id="follow-progress-text" class="font-mono font-bold text-[#0c1b21] dark:text-white">0 / 5K</span>
                        </div>
                        <div class="w-full h-1.5 bg-[#e6e9ed] dark:bg-[#25303c] rounded-full overflow-hidden">
                            <div id="follow-progress-bar" class="h-full bg-[#ff5900] rounded-full transition-all duration-500" style="width: 0%"></div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        const parent = mainEl.parentNode;
        parent.insertBefore(header, mainEl);
        parent.insertBefore(shellWrap, mainEl);
        shellWrap.appendChild(sidebar);
        shellWrap.appendChild(mainEl);
        document.body.appendChild(mobileWrap);
        if (mobileDrawerEl) document.body.appendChild(mobileDrawerEl);

        document.getElementById('btn-mobile-drawer-toggle')?.addEventListener('click', () => {
            document.getElementById('mobile-menu-drawer')?.classList.toggle('hidden');
        });
        document.getElementById('btn-close-mobile-drawer')?.addEventListener('click', () => {
            document.getElementById('mobile-menu-drawer')?.classList.add('hidden');
        });
        mobileDrawerEl?.addEventListener('click', (e) => {
            if (e.target === mobileDrawerEl) mobileDrawerEl.classList.add('hidden');
        });

        const modalsContainer = document.createElement('div');
        modalsContainer.innerHTML = buildModalsAndToastsHtml();
        while (modalsContainer.firstElementChild) {
            document.body.appendChild(modalsContainer.firstElementChild);
        }

        if (!storeSubscribed && App.store) {
            storeSubscribed = true;
            App.store.subscribe('scripts', updateSidebarBadges);
            App.store.subscribe('templates', updateSidebarBadges);
        }
        updateSidebarBadges();
        bindMobileKeyboardGuard();
        document.body.classList.add('xood-ready');
    }

    App.shell = { mount, setActivePage, updateSidebarBadges };
})(window);
