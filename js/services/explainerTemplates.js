/* ==========================================================================
   Context-Aware Responsive Explainer Video Templates
   Inspired by doorlessai/explainer-video director-playbook rules:
   - Rule 1: Meta-Interrupt Intro (boring slide + jagged paper-tear reveal)
   - Rule 2: Motivated Camera (continuous subtle zoom, pan, warning impulse)
   - Rule 3: Progressive 4-Phase Visual Build (axes/grid -> prop/type -> pivot/stamp -> hold)
   - Rule 4: Monumental Numbers / Kinetic Stomp + Semantic Context Matching
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const LAYOUT_IDS = [
        'explainer-vox',
        'explainer-kinetic',
        'explainer-evidence',
        'explainer-kurzgesagt',
        'explainer-3b1b',
        'explainer-cli'
    ];

    function clamp01(v) {
        return Math.max(0, Math.min(1, Number(v) || 0));
    }

    function easeOutBack(x) {
        const c1 = 1.70158;
        const c3 = c1 + 1;
        const t = clamp01(x);
        return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
    }

    function wrapCanvasLines(ctx, text, maxWidth, maxLines = 3) {
        const words = String(text || '').trim().split(/\s+/).filter(Boolean);
        if (words.length === 0) return [];
        const lines = [];
        let cur = '';
        for (const w of words) {
            const next = cur ? `${cur} ${w}` : w;
            if (ctx.measureText(next).width <= maxWidth) {
                cur = next;
            } else {
                if (cur) lines.push(cur);
                cur = w;
                if (lines.length >= maxLines) break;
            }
        }
        if (cur && lines.length < maxLines) lines.push(cur);
        return lines.slice(0, maxLines);
    }

    function stripSpeakerTag(text) {
        return String(text || '').replace(/^\[[^\]]+\]\s*[:\-–]?\s*/, '').trim();
    }

    function extractMonumentHeadline(sceneText, focusTag = '') {
        const clean = stripSpeakerTag(sceneText);
        const numMatch = clean.match(/(\d+(?:[.,]\d+)?\s*(?:%|triệu|tỷ|nghìn|ngàn|năm|giây|phút|giờ|lần|triệu chiếc|triệu máy|0\d{2,})?)/i);
        if (numMatch && numMatch[1] && numMatch[1].trim().length >= 2) {
            return numMatch[1].trim().toUpperCase();
        }
        if (focusTag && focusTag.trim().length >= 3) {
            return focusTag.trim().toUpperCase().slice(0, 20);
        }
        const words = clean.split(/\s+/).filter(Boolean);
        return words.slice(0, 3).join(' ').toUpperCase() || 'SỰ THẬT';
    }

    function applyMotivatedCamera(ctx, W, H, progress, t, sceneIdx, isWarning = false) {
        const mode = sceneIdx % 3;
        const p = clamp01(progress);
        let zoom = 1.0;
        let panX = 0;
        let panY = 0;
        let rot = 0;

        if (mode === 0) {
            zoom = 1.0 + p * 0.055;
            panY = (0.5 - p) * (H * 0.015);
        } else if (mode === 1) {
            zoom = 1.06 - p * 0.045;
            panX = (p - 0.5) * (W * 0.028);
        } else {
            zoom = 1.01 + Math.sin(p * Math.PI) * 0.04;
            panX = Math.sin(t * 0.9 + sceneIdx) * (W * 0.008);
            rot = Math.sin(p * Math.PI) * 0.008 * (sceneIdx % 2 === 0 ? 1 : -1);
        }

        // Micro impact impulse right when warning stamp / punchline hits around 0.48
        if (isWarning && p >= 0.46 && p <= 0.64) {
            const k = 1 - (p - 0.46) / 0.18;
            panX += Math.sin(p * 140) * (W * 0.009) * k;
            panY += Math.cos(p * 170) * (H * 0.007) * k;
            zoom += 0.018 * k;
        }

        ctx.translate(W / 2 + panX, H / 2 + panY);
        ctx.rotate(rot);
        ctx.scale(zoom, zoom);
        ctx.translate(-W / 2, -H / 2);
    }

    function drawPaperTearIntro(ctx, W, H, tearProgress, titleText = '') {
        const p = clamp01(tearProgress);
        if (p >= 1) return;

        const spread = Math.pow(p, 0.85) * (W * 0.68);
        const tilt = p * 0.18;
        const seamPts = [];
        const segs = 22;
        for (let i = 0; i <= segs; i++) {
            const v = i / segs;
            const jag = Math.sin(v * 23.5 + 1.3) * (W * 0.032) + Math.cos(v * 47.0) * (W * 0.012);
            seamPts.push({ x: W * 0.5 + jag, y: v * H });
        }

        for (const side of [-1, 1]) {
            ctx.save();
            const px = side < 0 ? 0 : W;
            const py = H * 0.85;
            ctx.translate(px + side * spread, py + p * H * 0.06);
            ctx.rotate(side * tilt);
            ctx.translate(-px, -py);

            // Drop shadow under torn half onto 2D/3D stage behind
            ctx.save();
            ctx.beginPath();
            if (side < 0) {
                ctx.moveTo(-40, -40);
                seamPts.forEach((pt) => ctx.lineTo(pt.x + 12, pt.y + 14));
                ctx.lineTo(-40, H + 40);
            } else {
                ctx.moveTo(W + 40, -40);
                seamPts.forEach((pt) => ctx.lineTo(pt.x - 12, pt.y + 14));
                ctx.lineTo(W + 40, H + 40);
            }
            ctx.closePath();
            ctx.fillStyle = `rgba(15, 23, 42, ${(0.38 * (1 - p * 0.4)).toFixed(3)})`;
            ctx.fill();
            ctx.restore();

            // Fibrous white torn paper deckle edge
            ctx.beginPath();
            if (side < 0) {
                ctx.moveTo(0, 0);
                seamPts.forEach((pt, idx) => ctx.lineTo(pt.x + 8 + (idx % 2) * 3, pt.y));
                ctx.lineTo(0, H);
            } else {
                ctx.moveTo(W, 0);
                seamPts.forEach((pt, idx) => ctx.lineTo(pt.x - 8 - (idx % 2) * 3, pt.y));
                ctx.lineTo(W, H);
            }
            ctx.closePath();
            ctx.fillStyle = '#F3EFE6';
            ctx.fill();

            // Clipped "Dull Corporate Slide" face being ripped away
            ctx.save();
            ctx.beginPath();
            if (side < 0) {
                ctx.moveTo(0, 0);
                seamPts.forEach((pt) => ctx.lineTo(pt.x, pt.y));
                ctx.lineTo(0, H);
            } else {
                ctx.moveTo(W, 0);
                seamPts.forEach((pt) => ctx.lineTo(pt.x, pt.y));
                ctx.lineTo(W, H);
            }
            ctx.closePath();
            ctx.clip();

            ctx.fillStyle = '#F8FAFC';
            ctx.fillRect(0, 0, W, H);
            ctx.fillStyle = '#2B579A';
            ctx.fillRect(0, 0, W, 14);
            ctx.fillStyle = '#E2E8F0';
            ctx.fillRect(0, H - 36, W, 36);
            ctx.fillStyle = '#334155';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `700 ${Math.round(Math.min(W, H) * 0.042)}px Arial, sans-serif`;
            ctx.fillText((titleText || 'BÁO CÁO QUÝ I').slice(0, 34), W * 0.5, H * 0.34);
            ctx.fillStyle = '#94A3B8';
            ctx.font = `500 ${Math.round(Math.min(W, H) * 0.025)}px Arial, sans-serif`;
            ctx.fillText('Slide 1 • Đừng xem kiểu cũ nữa...', W * 0.5, H * 0.43);

            ctx.restore();
            ctx.restore();
        }
    }

    function pickLayoutForScene(sceneText = '', idx = 0, totalScenes = 0) {
        const txt = String(sceneText || '').toLowerCase();
        if (totalScenes > 1 && idx === totalScenes - 1) {
            return 'explainer-vox';
        }
        if (idx === 0) {
            return 'explainer-kinetic';
        }
        if (/(tạm biệt|hẹn gặp lại|follow|bình luận|chia sẻ|theo dõi)/.test(txt)) {
            return 'explainer-vox';
        }
        if (/(code|cli|terminal|npm|npx|api|git|server|app|ứng dụng|website|phần mềm|ram|chip|cpu)/.test(txt)) {
            return idx % 2 === 0 ? 'explainer-cli' : 'explainer-evidence';
        }
        if (/(%|tăng|giảm|biểu đồ|thống kê|số liệu|tỉ lệ|công thức|toán|chart|data|triệu|tỷ|năm 20\d{2})/.test(txt)) {
            return idx % 2 === 0 ? 'explainer-kinetic' : 'explainer-3b1b';
        }
        if (/(cảnh báo|rủi ro|lừa đảo|giả mạo|đầu số|bảo mật|khẩn|tái chế|nguy hiểm|bí mật)/.test(txt)) {
            return idx % 2 === 0 ? 'explainer-evidence' : 'explainer-kurzgesagt';
        }
        return LAYOUT_IDS[idx % LAYOUT_IDS.length];
    }

    function drawSocialFrameOverlays(ctx, scene, sceneIdx, progress, t, env) {
        const { width: W, height: H, audioLevel, helpers } = env;
        const mg = App.motionGraphics;
        const cue = scene?.motionCue || {};
        const isIntro = Boolean(scene?.isFirstScene || sceneIdx === 0);
        const isOutro = Boolean(scene?.isLastScene || cue.isOutro);
        const channelName = String(scene?.channelName || App.brandKit?.getActiveProfile?.()?.channelName || 'Chuyện Gì Cũng Kể').trim();

        if (isIntro && !isOutro && progress > 0.16) {
            const p = helpers.stagePop(progress, 0.16, 0.18);
            helpers.drawShortPillBadge(ctx, `🔥 ${channelName.toUpperCase()}`, W / 2, H * 0.085, '#181412', '#facc15', p);
        }

        if (isOutro) {
            const p = helpers.stagePop(progress, 0.08, 0.2);
            const ctaY = H * 0.68;
            const boxW = Math.min(W * 0.88, 460);
            ctx.save();
            ctx.translate(W / 2, ctaY);
            ctx.scale(p * (1 + audioLevel * 0.03), p * (1 + audioLevel * 0.03));
            helpers.drawOutlinedRect(ctx, -boxW / 2, -46, boxW, 92, 20, '#facc15', '#181412', 3.5, true);
            ctx.fillStyle = '#181412';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `900 ${Math.round(Math.min(W, H) * 0.036)}px "Inter", sans-serif`;
            ctx.fillText(`➕ FOLLOW ${channelName.toUpperCase()}`, 0, -14);
            ctx.font = `700 ${Math.round(Math.min(W, H) * 0.025)}px "Inter", sans-serif`;
            ctx.fillStyle = '#451a03';
            ctx.fillText('💬 Bình luận ý kiến  •  ❤️ Thả tim  •  👋 Hẹn gặp lại!', 0, 18);
            ctx.restore();
            if (mg?.drawAnimatedActor) {
                mg.drawAnimatedActor(ctx, W * 0.18, H * 0.59, (Math.min(W, H) / 680) * p, progress, t, 'celebrating', 'happy', audioLevel, cue.cast || 'narrator');
            }
        }
    }

    function drawContextualPropShowcase(ctx, scene, cx, cy, scale, progress, t, audioLevel) {
        const mg = App.motionGraphics;
        if (!mg?.drawProp) return;
        const cue = scene?.motionCue || {};
        const props = Array.isArray(cue.props) && cue.props.length > 0 ? cue.props : ['lightbulb'];
        const popP = easeOutBack(clamp01((progress - 0.06) / 0.28));
        mg.drawProp(ctx, props[0], cx, cy, scale * Math.max(0.05, popP), progress, t, audioLevel, cue.screenType || 'chat_msg');
        if (props[1]) {
            const subPop = easeOutBack(clamp01((progress - 0.18) / 0.28));
            mg.drawProp(ctx, props[1], cx + 92 * scale, cy - 52 * scale, scale * 0.48 * Math.max(0.05, subPop), progress, t, audioLevel, cue.screenType || 'chat_msg');
        }
        if (cue.crossOut && progress > 0.44 && mg.drawRedCross) {
            mg.drawRedCross(ctx, cx, cy, 88 * scale, clamp01((progress - 0.44) / 0.2));
        }
    }

    function registerAll() {
        const mg = App.motionGraphics;
        if (!mg || typeof mg.registerLayout !== 'function') return;

        // 1. Vox Editorial Monument + Torn Highlight Strip (no heavy generic box unless Outro)
        mg.registerLayout('explainer-vox', (ctx, scene, progress, sceneIdx, t, env) => {
            const { width: W, height: H, audioLevel, helpers } = env;
            const cue = scene?.motionCue || {};
            const isWide = W > H;
            const isOutro = Boolean(scene?.isLastScene || cue.isOutro);
            const isWarning = /(warning|scam|cross)/i.test(`${cue.backdrop || ''} ${cue.props?.join(',') || ''}`) || Boolean(cue.crossOut);
            const monument = extractMonumentHeadline(scene?.text || '', cue.focusTag);
            const minSide = Math.min(W, H);

            ctx.save();
            ctx.fillStyle = isWarning ? '#fff7ed' : '#FAF5E8';
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            applyMotivatedCamera(ctx, W, H, progress, t, sceneIdx, isWarning);

            // Animated Graph Grid (progressive reveal left-to-right & top-to-bottom in phase 1)
            const gridDraw = clamp01(progress / 0.24);
            ctx.strokeStyle = isWarning ? 'rgba(234, 88, 12, 0.11)' : 'rgba(24, 20, 18, 0.08)';
            ctx.lineWidth = 1.2;
            const step = 36;
            for (let gx = 0; gx < W; gx += step) {
                ctx.beginPath();
                ctx.moveTo(gx, 0);
                ctx.lineTo(gx, H * gridDraw);
                ctx.stroke();
            }
            for (let gy = 0; gy < H; gy += step) {
                ctx.beginPath();
                ctx.moveTo(0, gy);
                ctx.lineTo(W * gridDraw, gy);
                ctx.stroke();
            }

            // Diagonal editorial tape / accent slash
            const tapeW = W * 0.42 * helpers.easeOutCubic(clamp01((progress - 0.1) / 0.35));
            ctx.fillStyle = isWarning ? 'rgba(239, 68, 68, 0.14)' : 'rgba(250, 204, 21, 0.28)';
            ctx.fillRect(0, isWide ? H * 0.18 : H * 0.12, tapeW, 18);

            // Contextual Hero Subject (physical focal object + shadow ellipse on paper floor)
            const propX = isWide ? W * 0.25 : W * 0.5;
            const propY = isWide ? H * 0.5 : (isOutro ? H * 0.26 : H * 0.29);
            const propScale = minSide / 430;
            const shadowAlpha = 0.16 * clamp01(progress / 0.25);
            ctx.fillStyle = `rgba(24, 20, 18, ${shadowAlpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.ellipse(propX, propY + 86 * propScale, 76 * propScale, 14 * propScale, 0, 0, Math.PI * 2);
            ctx.fill();
            drawContextualPropShowcase(ctx, scene, propX, propY, propScale, progress, t, audioLevel);

            // Monumental Borderless Typography + Animated Marker Sweep (Rule 4 Type Budget)
            const textCenterX = isWide ? W * 0.68 : W * 0.5;
            const textY = isWide ? H * 0.42 : (isOutro ? H * 0.44 : H * 0.50);
            const monSize = Math.round(minSide * (monument.length > 10 ? 0.082 : 0.112));
            const monPop = easeOutBack(clamp01((progress - 0.14) / 0.28));

            ctx.save();
            ctx.translate(textCenterX, textY);
            ctx.scale(monPop, monPop);
            ctx.font = `900 ${monSize}px "Arial Black", "Inter", sans-serif`;
            const monW = Math.min(isWide ? W * 0.52 : W * 0.86, ctx.measureText(monument).width + 30);
            const sweepP = helpers.easeOutCubic(clamp01((progress - 0.24) / 0.36));

            // Yellow / orange highlight strip unfolding beneath monumental phrase
            ctx.fillStyle = isWarning ? '#fca5a5' : '#fde047';
            ctx.fillRect(-monW / 2, -monSize * 0.48, monW * sweepP, monSize * 0.98);

            // Hard print shadow + sculptural primary display type
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = '#181412';
            ctx.fillText(monument, 0, 2, isWide ? W * 0.50 : W * 0.84);

            // Short quiet editorial subline (max 1 line, NO heavy box)
            const cleanLine = stripSpeakerTag(scene?.text || '');
            if (cleanLine) {
                const subPop = clamp01((progress - 0.34) / 0.25);
                ctx.globalAlpha = subPop;
                ctx.font = `700 ${Math.round(minSide * 0.032)}px "Inter", sans-serif`;
                const lines = wrapCanvasLines(ctx, cleanLine, isWide ? W * 0.48 : W * 0.82, 2);
                lines.forEach((ln, li) => {
                    ctx.fillStyle = '#44403c';
                    ctx.fillText(ln, 0, monSize * 0.88 + li * (minSide * 0.044));
                });
            }
            ctx.restore();

            ctx.restore(); // end camera transform

            drawSocialFrameOverlays(ctx, scene, sceneIdx, progress, t, env);
            if (sceneIdx === 0 && progress < 0.22) {
                drawPaperTearIntro(ctx, W, H, progress / 0.22, scene?.title || scene?.text);
            }
            ctx.restore();
        }, { responsive: true, label: 'Vox Editorial Monument' });

        // 2. Kinetic Stomp & Monumental Number (high-contrast Viral Shorts visual punch)
        mg.registerLayout('explainer-kinetic', (ctx, scene, progress, sceneIdx, t, env) => {
            const { width: W, height: H, audioLevel, helpers } = env;
            const cue = scene?.motionCue || {};
            const isWarning = /(warning|scam|cross|rủi ro|khủng hoảng)/i.test(`${cue.backdrop || ''} ${scene?.text || ''}`) || Boolean(cue.crossOut);
            const monument = extractMonumentHeadline(scene?.text || '', cue.focusTag);
            const minSide = Math.min(W, H);

            ctx.save();
            const bgGrad = ctx.createRadialGradient(W * 0.5, H * 0.42, minSide * 0.05, W * 0.5, H * 0.42, Math.max(W, H) * 0.72);
            bgGrad.addColorStop(0, isWarning ? '#3b0a14' : '#1e1b4b');
            bgGrad.addColorStop(1, '#09090b');
            ctx.fillStyle = bgGrad;
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            applyMotivatedCamera(ctx, W, H, progress, t, sceneIdx, true);

            // Expanding Sonic Pulse Rings on stomp impact (progress ~0.22 & ~0.52)
            [0.2, 0.52].forEach((beatAt, bi) => {
                if (progress >= beatAt) {
                    const rp = clamp01((progress - beatAt) / 0.4);
                    ctx.strokeStyle = isWarning
                        ? `rgba(251, 146, 60, ${(0.55 * (1 - rp)).toFixed(3)})`
                        : `rgba(250, 204, 21, ${(0.52 * (1 - rp)).toFixed(3)})`;
                    ctx.lineWidth = 5 * (1 - rp) + 1;
                    ctx.beginPath();
                    ctx.arc(W / 2, H * 0.42, minSide * (0.14 + rp * 0.48), 0, Math.PI * 2);
                    ctx.stroke();
                }
            });

            // Stage 2: Giant Prop above/behind kinetic headline
            drawContextualPropShowcase(ctx, scene, W / 2, H * 0.25, minSide / 520, progress, t, audioLevel);

            // Stage 3: Kinetic Monumental Typography SLAM (with bounce easeOutBack)
            const slamP = clamp01((progress - 0.12) / 0.24);
            const scaleSlam = slamP < 1 ? (1.85 - 0.85 * easeOutBack(slamP)) : (1 + audioLevel * 0.045);
            const monSize = Math.round(minSide * (monument.length > 9 ? 0.095 : 0.135));

            ctx.save();
            ctx.translate(W / 2, H * 0.48);
            ctx.scale(scaleSlam, scaleSlam);
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `900 ${monSize}px "Arial Black", "Inter", sans-serif`;
            ctx.shadowColor = isWarning ? 'rgba(239, 68, 68, 0.7)' : 'rgba(250, 204, 21, 0.65)';
            ctx.shadowBlur = 26;
            ctx.fillStyle = isWarning ? '#fb923c' : '#fde047';
            ctx.fillText(monument, 0, 0, W * 0.86);
            ctx.restore();

            // Stage 4: Staggered word highlight ribbon below
            const words = stripSpeakerTag(scene?.text || '').split(/\s+/).filter(Boolean).slice(0, 12);
            if (words.length > 0 && progress > 0.28) {
                const subP = clamp01((progress - 0.28) / 0.2);
                ctx.save();
                ctx.globalAlpha = subP;
                ctx.font = `800 ${Math.round(minSide * 0.036)}px "Inter", sans-serif`;
                const lines = wrapCanvasLines(ctx, words.join(' '), W * 0.82, 2);
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                lines.forEach((ln, li) => {
                    ctx.fillStyle = '#f8fafc';
                    ctx.fillText(ln, W / 2, H * 0.61 + li * (minSide * 0.048));
                });
                ctx.restore();
            }

            ctx.restore();
            drawSocialFrameOverlays(ctx, scene, sceneIdx, progress, t, env);
            if (sceneIdx === 0 && progress < 0.22) {
                drawPaperTearIntro(ctx, W, H, progress / 0.22, scene?.title || scene?.text);
            }
            ctx.restore();
        }, { responsive: true, label: 'Kinetic Stomp' });

        // 3. Fern-style Investigative Evidence Board (tilted grid + red string + pinboard stamps)
        mg.registerLayout('explainer-evidence', (ctx, scene, progress, sceneIdx, t, env) => {
            const { width: W, height: H, audioLevel, helpers } = env;
            const cue = scene?.motionCue || {};
            const isWarning = /(warning|scam|cross|rủi ro|lừa đảo|tái chế)/i.test(`${cue.backdrop || ''} ${scene?.text || ''}`) || Boolean(cue.crossOut);
            const minSide = Math.min(W, H);
            const monument = extractMonumentHeadline(scene?.text || '', cue.focusTag);

            ctx.save();
            ctx.fillStyle = '#14110f';
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            applyMotivatedCamera(ctx, W, H, progress, t, sceneIdx, isWarning);

            // Subtle cork/darkroom grid + vignette spotlight
            const spot = ctx.createRadialGradient(W * 0.5, H * 0.38, minSide * 0.05, W * 0.5, H * 0.42, Math.max(W, H) * 0.68);
            spot.addColorStop(0, 'rgba(245, 158, 11, 0.14)');
            spot.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
            ctx.fillStyle = spot;
            ctx.fillRect(0, 0, W, H);

            // Pin coordinates: Node A (Prop) -> Node B (Keyword Stamp) -> Node C (Verdict)
            const ax = W * 0.30;
            const ay = H * 0.30;
            const bx = W * 0.70;
            const by = H * 0.38;
            const cx = W * 0.50;
            const cy = H * 0.58;

            // Animated Red Investigation Yarn connecting evidence points
            const wire1 = clamp01((progress - 0.12) / 0.25);
            const wire2 = clamp01((progress - 0.34) / 0.26);
            ctx.strokeStyle = '#ef4444';
            ctx.lineWidth = 3.5;
            ctx.beginPath();
            ctx.moveTo(ax, ay);
            ctx.lineTo(ax + (bx - ax) * wire1, ay + (by - ay) * wire1);
            if (wire2 > 0) {
                ctx.moveTo(bx, by);
                ctx.lineTo(bx + (cx - bx) * wire2, by + (cy - by) * wire2);
            }
            ctx.stroke();

            // Node A: Contextual Prop pinned with push-pin
            drawContextualPropShowcase(ctx, scene, ax, ay, minSide / 520, progress, t, audioLevel);
            ctx.fillStyle = '#ef4444';
            ctx.beginPath();
            ctx.arc(ax, ay - 62 * (minSide / 520), 8, 0, Math.PI * 2);
            ctx.fill();

            // Node B: Polaroid / Monument Fact Tag
            const bPop = easeOutBack(clamp01((progress - 0.22) / 0.24));
            ctx.save();
            ctx.translate(bx, by);
            ctx.rotate(0.06);
            ctx.scale(bPop, bPop);
            helpers.drawOutlinedRect(ctx, -minSide * 0.2, -minSide * 0.08, minSide * 0.4, minSide * 0.16, 8, '#fef3c7', '#181412', 3, true);
            ctx.fillStyle = '#dc2626';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.font = `900 ${Math.round(minSide * 0.045)}px "JetBrains Mono", monospace`;
            ctx.fillText(monument, 0, 0, minSide * 0.36);
            ctx.restore();

            // Node C: Clean editorial takeaway + Verdict Stamp
            const cPop = clamp01((progress - 0.45) / 0.22);
            if (cPop > 0) {
                ctx.save();
                ctx.globalAlpha = cPop;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = '#fef9c3';
                ctx.font = `800 ${Math.round(minSide * 0.036)}px "Inter", sans-serif`;
                const lines = wrapCanvasLines(ctx, stripSpeakerTag(scene?.text || ''), W * 0.82, 2);
                lines.forEach((ln, li) => {
                    ctx.fillText(ln, cx, cy + li * (minSide * 0.048));
                });
                ctx.restore();
            }

            ctx.restore();
            drawSocialFrameOverlays(ctx, scene, sceneIdx, progress, t, env);
            ctx.restore();
        }, { responsive: true, label: 'Investigative Evidence Board' });

        // 4. Kurzgesagt Cosmos Hub + Monumental Readout
        mg.registerLayout('explainer-kurzgesagt', (ctx, scene, progress, sceneIdx, t, env) => {
            const { width: W, height: H, audioLevel, helpers } = env;
            const cue = scene?.motionCue || {};
            const isWarning = /(warning|scam|cross)/i.test(`${cue.backdrop || ''} ${cue.props?.join(',') || ''}`) || Boolean(cue.crossOut);
            const cx = W / 2;
            const cy = H * 0.38;
            const baseR = Math.min(W, H) * 0.23;
            const pop = helpers.stagePop(progress, 0.04, 0.22);

            ctx.save();
            const sky = ctx.createLinearGradient(0, 0, 0, H);
            sky.addColorStop(0, isWarning ? '#22091c' : '#090d24');
            sky.addColorStop(1, isWarning ? '#450a0a' : '#1e1b4b');
            ctx.fillStyle = sky;
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            applyMotivatedCamera(ctx, W, H, progress, t, sceneIdx, isWarning);

            ctx.fillStyle = 'rgba(255,255,255,0.45)';
            for (let i = 0; i < 24; i++) {
                const sx = ((i * 197 + sceneIdx * 53) % 100) / 100 * W;
                const sy = ((i * 313 + sceneIdx * 29) % 100) / 100 * H;
                const r = 1.2 + (i % 3) * 0.9 + Math.sin(t * 2 + i) * 0.4;
                ctx.beginPath();
                ctx.arc(sx, sy, Math.max(0.5, r), 0, Math.PI * 2);
                ctx.fill();
            }

            [1.0, 1.38, 1.72].forEach((mult, ri) => {
                const ringP = clamp01((progress - ri * 0.07) / 0.25);
                ctx.strokeStyle = isWarning
                    ? (ri === 0 ? 'rgba(251, 146, 60, 0.55)' : 'rgba(248, 113, 113, 0.26)')
                    : (ri === 0 ? 'rgba(56, 189, 248, 0.52)' : 'rgba(167, 139, 250, 0.26)');
                ctx.lineWidth = ri === 0 ? 3.2 : 2;
                ctx.beginPath();
                ctx.arc(cx, cy, baseR * mult * pop, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ringP);
                ctx.stroke();

                if (ringP > 0.5) {
                    const angle = t * (0.75 - ri * 0.18) + ri * 2.1;
                    const nx = cx + Math.cos(angle) * baseR * mult * pop;
                    const ny = cy + Math.sin(angle) * baseR * mult * pop;
                    ctx.fillStyle = isWarning ? ['#fb923c', '#ef4444', '#facc15'][ri] : ['#38bdf8', '#f472b6', '#facc15'][ri];
                    ctx.beginPath();
                    ctx.arc(nx, ny, Math.max(7, baseR * 0.09 * (1 + audioLevel * 0.18)), 0, Math.PI * 2);
                    ctx.fill();
                }
            });

            const coreR = baseR * 0.72 * pop;
            const glow = ctx.createRadialGradient(cx, cy, coreR * 0.15, cx, cy, coreR * 1.18);
            glow.addColorStop(0, isWarning ? 'rgba(251, 146, 60, 0.45)' : 'rgba(56, 189, 248, 0.40)');
            glow.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = glow;
            ctx.beginPath();
            ctx.arc(cx, cy, coreR * 1.18, 0, Math.PI * 2);
            ctx.fill();

            drawContextualPropShowcase(ctx, scene, cx, cy, Math.min(W, H) / 460, progress, t, audioLevel);

            const monument = extractMonumentHeadline(scene?.text || '', cue.focusTag);
            helpers.drawShortPillBadge(ctx, monument, cx, cy + baseR * 1.48, '#0f172a', isWarning ? '#fdba74' : '#38bdf8', easeOutBack(clamp01((progress - 0.2) / 0.24)));

            ctx.restore();
            drawSocialFrameOverlays(ctx, scene, sceneIdx, progress, t, env);
            ctx.restore();
        }, { responsive: true, label: 'Kurzgesagt Context Hub' });

        // 5. 3Blue1Brown Progressive Graph + Animated Axes & Tangent Peak
        mg.registerLayout('explainer-3b1b', (ctx, scene, progress, sceneIdx, t, env) => {
            const { width: W, height: H, audioLevel, helpers } = env;
            const cue = scene?.motionCue || {};
            const padX = W * 0.12;
            const padY = H * 0.20;
            const plotW = W - padX * 2;
            const plotH = H * 0.42;
            const ox = padX;
            const oy = padY + plotH * 0.72;
            const axisP = helpers.easeOutCubic(clamp01(progress / 0.22));
            const drawP = helpers.easeInOutCubic(clamp01((progress - 0.18) / 0.56));
            const minSide = Math.min(W, H);

            ctx.save();
            ctx.fillStyle = '#090f1d';
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            applyMotivatedCamera(ctx, W, H, progress, t, sceneIdx, false);

            ctx.strokeStyle = 'rgba(56, 189, 248, 0.11)';
            ctx.lineWidth = 1;
            const step = Math.max(28, Math.round(minSide * 0.055));
            for (let gx = padX; gx <= padX + plotW; gx += step) {
                ctx.beginPath();
                ctx.moveTo(gx, padY);
                ctx.lineTo(gx, padY + plotH * axisP);
                ctx.stroke();
            }
            for (let gy = padY; gy <= padY + plotH; gy += step) {
                ctx.beginPath();
                ctx.moveTo(padX, gy);
                ctx.lineTo(padX + plotW * axisP, gy);
                ctx.stroke();
            }

            ctx.strokeStyle = '#94a3b8';
            ctx.lineWidth = 2.8;
            ctx.beginPath();
            ctx.moveTo(ox, padY + plotH * (1 - axisP));
            ctx.lineTo(ox, padY + plotH);
            ctx.moveTo(ox, oy);
            ctx.lineTo(ox + plotW * axisP, oy);
            ctx.stroke();

            // Shaded area fill under curve
            const samples = 64;
            const maxIdx = Math.max(1, Math.floor(samples * drawP));
            let tipX = ox;
            let tipY = oy;
            if (drawP > 0.01) {
                ctx.beginPath();
                for (let i = 0; i <= maxIdx; i++) {
                    const u = i / samples;
                    const px = ox + u * plotW;
                    const wave = Math.sin(u * Math.PI * 2.2 + sceneIdx) * 0.22 + Math.pow(u, 1.45) * 0.72;
                    const py = oy - wave * (plotH * 0.64) - audioLevel * 10 * Math.sin(u * 8 + t * 5);
                    if (i === 0) ctx.moveTo(px, py);
                    else ctx.lineTo(px, py);
                    tipX = px;
                    tipY = py;
                }
                ctx.strokeStyle = '#38bdf8';
                ctx.lineWidth = 4.8;
                ctx.lineCap = 'round';
                ctx.stroke();

                ctx.fillStyle = '#facc15';
                ctx.beginPath();
                ctx.arc(tipX, tipY, 8.5 + audioLevel * 4, 0, Math.PI * 2);
                ctx.fill();
            }

            drawContextualPropShowcase(ctx, scene, W * 0.78, padY + plotH * 0.26, minSide / 640, progress, t, audioLevel);

            const monument = extractMonumentHeadline(scene?.text || '', cue.focusTag);
            helpers.drawShortPillBadge(ctx, monument, W / 2, padY - 26, '#1e293b', '#fde047', easeOutBack(clamp01((progress - 0.14) / 0.2)));

            ctx.restore();
            drawSocialFrameOverlays(ctx, scene, sceneIdx, progress, t, env);
            ctx.restore();
        }, { responsive: true, label: '3Blue1Brown Plot' });

        // 6. Developer CLI / System Diagnostic (progressive keystroke + live output line)
        mg.registerLayout('explainer-cli', (ctx, scene, progress, sceneIdx, t, env) => {
            const { width: W, height: H, audioLevel, helpers } = env;
            const cue = scene?.motionCue || {};
            const pop = easeOutBack(clamp01(progress / 0.2));
            const isWide = W > H;
            const winW = isWide ? W * 0.78 : W * 0.88;
            const winH = isWide ? H * 0.52 : H * 0.39;
            const cx = W / 2;
            const cy = H * 0.41;

            ctx.save();
            const bg = ctx.createLinearGradient(0, 0, W, H);
            bg.addColorStop(0, '#09090b');
            bg.addColorStop(1, '#18181b');
            ctx.fillStyle = bg;
            ctx.fillRect(0, 0, W, H);

            ctx.save();
            applyMotivatedCamera(ctx, W, H, progress, t, sceneIdx, false);

            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(pop, pop);
            helpers.drawOutlinedRect(ctx, -winW / 2, -winH / 2, winW, winH, 16, '#0f172a', '#334155', 3, true);
            helpers.drawOutlinedRect(ctx, -winW / 2, -winH / 2, winW, 40, 14, '#1e293b', '#334155', 2, false);
            ['#ef4444', '#facc15', '#22c55e'].forEach((col, i) => {
                ctx.fillStyle = col;
                ctx.beginPath();
                ctx.arc(-winW / 2 + 24 + i * 20, -winH / 2 + 20, 6.5, 0, Math.PI * 2);
                ctx.fill();
            });

            const cleanText = stripSpeakerTag(scene?.text || '');
            const cmdLine = `$ inspect --beat ${sceneIdx + 1} "${extractMonumentHeadline(cleanText, cue.focusTag).toLowerCase()}"`;
            const typedLen = Math.max(2, Math.floor(cmdLine.length * clamp01(progress * 2.5)));
            const fontSize = Math.round(Math.min(W, H) * 0.029);
            ctx.font = `700 ${fontSize}px "JetBrains Mono", monospace`;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'top';
            ctx.fillStyle = '#4ade80';
            ctx.fillText(cmdLine.slice(0, typedLen) + (Math.floor(t * 2.5) % 2 === 0 ? '▌' : ''), -winW / 2 + 22, -winH / 2 + 56, winW - 44);

            if (progress > 0.25) {
                ctx.globalAlpha = clamp01((progress - 0.25) / 0.2);
                ctx.fillStyle = '#e2e8f0';
                ctx.font = `600 ${Math.round(fontSize * 0.96)}px "Inter", sans-serif`;
                const lines = wrapCanvasLines(ctx, cleanText, winW - 44, 3);
                lines.forEach((line, li) => {
                    ctx.fillText(line, -winW / 2 + 22, -winH / 2 + 104 + li * fontSize * 1.45);
                });
                ctx.globalAlpha = 1;
            }

            const barW = winW - 44;
            const barP = helpers.easeOutCubic(clamp01((progress - 0.2) / 0.65));
            ctx.fillStyle = '#1e293b';
            ctx.fillRect(-winW / 2 + 22, winH / 2 - 36, barW, 12);
            ctx.fillStyle = cue.crossOut ? '#ef4444' : '#38bdf8';
            ctx.fillRect(-winW / 2 + 22, winH / 2 - 36, barW * barP * (1 + audioLevel * 0.02), 12);
            ctx.restore();

            drawContextualPropShowcase(ctx, scene, W * 0.80, cy + winH * 0.34, Math.min(W, H) / 620, progress, t, audioLevel);

            ctx.restore();
            drawSocialFrameOverlays(ctx, scene, sceneIdx, progress, t, env);
            ctx.restore();
        }, { responsive: true, label: 'Developer CLI Terminal' });
    }

    registerAll();
    App.explainerTemplates = {
        LAYOUT_IDS,
        pickLayoutForScene
    };
})(window);
