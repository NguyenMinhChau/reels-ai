/* ==========================================================================
   3D Stage & Avatar Engine (Powered by Three.js + @pixiv/three-vrm • MIT)
   - Real WebGL 9:16 renderer captured cleanly onto Studio Canvas / MP4 Export
   - 8 topic-adaptive 3D lighting & environment worlds (cosmos, neon, finance,
     nature, cozy studio, ocean, drama arena, sunset lounge)
   - Real 5-viseme 3D lip-sync (both built-in PBR stylized 3D host AND any
     user-uploaded .VRM anime/3D avatar via @pixiv/three-vrm)
   - Dynamic 3D orbital camera cuts + 3D floating hologram billboard for AI art
   ========================================================================== */
(function (global) {
    'use strict';

    const App = (global.ReelsStudio = global.ReelsStudio || {});
    const W = 540;
    const H = 960;

    let THREE = null;
    let GLTFLoaderCls = null;
    let VRMLoaderPluginCls = null;
    let VRMUtilsObj = null;

    let initPromise = null;
    let renderer = null;
    let glCanvas = null;
    let threeScene = null;
    let camera = null;
    let worldGroup = null;
    let propsGroup = null;
    let holoMesh = null;
    let holoTexture = null;
    let holoCanvas = null;
    let holoCtx = null;

    // Built-in PBR Stylized 3D Host rig references
    let stylizedHost = null;
    // Loaded @pixiv/three-vrm user avatar (optional)
    let loadedVrm = null;
    let loadedVrmName = '';
    let lastVrmUpdateSec = 0;

    // Lights & Particle references
    let keyLight = null;
    let rimLight = null;
    let fillLight = null;
    let ambientLight = null;
    let particlePoints = null;
    let particlePositions = null;
    let activeWorldKey = '';
    let activePropSignature = '';
    let worldMeshes = [];
    let propMeshes = [];
    let currentHoloImg = null;
    let holoDisabledOnTaint = false;
    let loadErrorMsg = '';

    const WORLD_THEMES = {
        'cyber-neon': { bg: 0x050816, fog: 0x080f28, floor: 0x0b122b, gridA: 0x38bdf8, gridB: 0x1e293b, key: 0xffffff, rim: 0x38bdf8, fill: 0xc084fc, accent: 0x22d3ee },
        'cosmos-orbit': { bg: 0x040312, fog: 0x0b0829, floor: 0x0f0b33, gridA: 0xa855f7, gridB: 0x312e81, key: 0xfef08a, rim: 0x818cf8, fill: 0xf472b6, accent: 0xfbbf24 },
        'nature-sunrise': { bg: 0xdbeafe, fog: 0xe0f2fe, floor: 0x86efac, gridA: 0x10b981, gridB: 0x34d399, key: 0xfffbeb, rim: 0x38bdf8, fill: 0xfde68a, accent: 0x059669 },
        'finance-vault': { bg: 0x042f2e, fog: 0x064e3b, floor: 0x065f46, gridA: 0xfacc15, gridB: 0x10b981, key: 0xffffff, rim: 0xfbbf24, fill: 0x34d399, accent: 0xf59e0b },
        'cozy-studio': { bg: 0xfef3c7, fog: 0xfde68a, floor: 0xd97706, gridA: 0xb45309, gridB: 0xf59e0b, key: 0xfffbeb, rim: 0xf97316, fill: 0xfef08a, accent: 0xea580c },
        'ocean-breeze': { bg: 0x082f49, fog: 0x0c4a6e, floor: 0x0369a1, gridA: 0x67e8f9, gridB: 0x0284c7, key: 0xe0f2fe, rim: 0x22d3ee, fill: 0x38bdf8, accent: 0x2dd4bf },
        'arena-drama': { bg: 0x1f0710, fog: 0x3b0714, floor: 0x2b0910, gridA: 0xf43f5e, gridB: 0x881337, key: 0xffffff, rim: 0xfb7185, fill: 0xf59e0b, accent: 0xef4444 },
        'sunset-lounge': { bg: 0x431407, fog: 0x7c2d12, floor: 0x9a3412, gridA: 0xfb923c, gridB: 0xc2410c, key: 0xffedd5, rim: 0xf472b6, fill: 0xfdba74, accent: 0xf97316 }
    };

    function inferWorldTheme(text = '', title = '', sceneIdx = 0) {
        const lower = `${text} ${title}`.toLowerCase();
        if (/tiền|lương|tài chính|ngân hàng|tiết kiệm|chi tiêu|đầu tư|giá|sale|lãi/.test(lower)) return 'finance-vault';
        if (/code|lập trình|ai|công nghệ|mạng|server|app|game|chip|robot|tương lai/.test(lower)) return 'cyber-neon';
        if (/vũ trụ|sao|trăng|hành tinh|khoa học|bí ẩn|không gian/.test(lower)) return 'cosmos-orbit';
        if (/cảnh báo|lừa đảo|cháy|nguy hiểm|sai lầm|cấm|sốc|nóng/.test(lower)) return 'arena-drama';
        if (/biển|nước|uống|đại dương|bơi|mưa|lạnh/.test(lower)) return 'ocean-breeze';
        if (/thiên nhiên|cây|rừng|du lịch|chạy|sức khỏe|thể thao|công viên/.test(lower)) return 'nature-sunrise';
        if (/chiều|nhạc|tâm sự|chill|cà phê|hoàng hôn|tình cảm/.test(lower)) return sceneIdx % 2 === 0 ? 'sunset-lounge' : 'cozy-studio';
        const allKeys = Object.keys(WORLD_THEMES);
        return allKeys[sceneIdx % allKeys.length];
    }

    async function ensureReady() {
        if (renderer && THREE) return true;
        if (initPromise) return initPromise;

        initPromise = (async () => {
            try {
                const threeMod = await import('three');
                THREE = threeMod;
                try {
                    const gltfMod = await import('three/addons/loaders/GLTFLoader.js');
                    GLTFLoaderCls = gltfMod.GLTFLoader;
                } catch (_) {}
                try {
                    const vrmMod = await import('@pixiv/three-vrm');
                    VRMLoaderPluginCls = vrmMod.VRMLoaderPlugin;
                    VRMUtilsObj = vrmMod.VRMUtils;
                } catch (_) {}

                glCanvas = global.document.createElement('canvas');
                glCanvas.width = W;
                glCanvas.height = H;

                renderer = new THREE.WebGLRenderer({
                    canvas: glCanvas,
                    antialias: true,
                    alpha: false,
                    preserveDrawingBuffer: true
                });
                renderer.setSize(W, H, false);
                renderer.setPixelRatio(1);
                renderer.shadowMap.enabled = true;
                renderer.shadowMap.type = THREE.PCFSoftShadowMap;
                renderer.toneMapping = THREE.ACESFilmicToneMapping;
                renderer.toneMappingExposure = 1.15;

                threeScene = new THREE.Scene();
                camera = new THREE.PerspectiveCamera(42, W / H, 0.1, 60);
                camera.position.set(0, 1.55, 4.3);

                ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
                threeScene.add(ambientLight);

                keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
                keyLight.position.set(2.5, 4.8, 3.5);
                keyLight.castShadow = true;
                keyLight.shadow.mapSize.set(1024, 1024);
                threeScene.add(keyLight);

                rimLight = new THREE.PointLight(0x38bdf8, 4.5, 14);
                rimLight.position.set(-2.2, 2.6, -2.0);
                threeScene.add(rimLight);

                fillLight = new THREE.PointLight(0xf472b6, 2.5, 12);
                fillLight.position.set(2.4, 1.4, -1.2);
                threeScene.add(fillLight);

                worldGroup = new THREE.Group();
                propsGroup = new THREE.Group();
                threeScene.add(worldGroup);
                threeScene.add(propsGroup);

                buildStylizedHost();
                buildHoloBillboard();
                buildParticles();
                buildWorld('cyber-neon');
                return true;
            } catch (err) {
                loadErrorMsg = err?.message || 'Không thể khởi tạo WebGL / Three.js.';
                console.warn('3D Engine init skipped:', loadErrorMsg);
                renderer = null;
                return false;
            }
        })();
        return initPromise;
    }

    function buildStylizedHost() {
        if (!THREE || stylizedHost) return;
        const root = new THREE.Group();
        const skinMat = new THREE.MeshStandardMaterial({ color: 0xfad3b4, roughness: 0.45, metalness: 0.05 });
        const jacketMat = new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.35, metalness: 0.15 });
        const innerMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 });
        const hairMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.38, metalness: 0.1 });
        const accentMat = new THREE.MeshStandardMaterial({ color: 0x38bdf8, roughness: 0.25, metalness: 0.4, emissive: 0x0ea5e9, emissiveIntensity: 0.25 });
        const eyeWhiteMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2 });
        const eyeDarkMat = new THREE.MeshStandardMaterial({ color: 0x090d16, roughness: 0.15 });
        const lipMat = new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.4 });

        // Pedestal stage glow
        const ped = new THREE.Mesh(
            new THREE.CylinderGeometry(0.62, 0.72, 0.12, 32),
            new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.65, roughness: 0.25 })
        );
        ped.position.y = 0.06;
        ped.receiveShadow = true;
        root.add(ped);

        const bodyPivot = new THREE.Group();
        bodyPivot.position.y = 0.78;
        root.add(bodyPivot);

        // Torso
        const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.38, 12, 24), jacketMat);
        torso.castShadow = true;
        bodyPivot.add(torso);

        const shirt = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.32, 0.47), innerMat);
        shirt.position.set(0, 0.04, 0.02);
        bodyPivot.add(shirt);

        const tie = new THREE.Mesh(new THREE.ConeGeometry(0.042, 0.22, 6), accentMat);
        tie.position.set(0, 0.02, 0.26);
        tie.rotation.x = Math.PI;
        bodyPivot.add(tie);

        // Arms
        const makeArm = (side) => {
            const pivot = new THREE.Group();
            pivot.position.set(side * 0.30, 0.16, 0);
            const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.26, 8, 16), jacketMat);
            upper.position.y = -0.14;
            upper.castShadow = true;
            const hand = new THREE.Mesh(new THREE.SphereGeometry(0.075, 16, 16), skinMat);
            hand.position.y = -0.32;
            hand.castShadow = true;
            pivot.add(upper, hand);
            bodyPivot.add(pivot);
            return pivot;
        };
        const leftArm = makeArm(-1);
        const rightArm = makeArm(1);

        // Neck & Articulated Head
        const headPivot = new THREE.Group();
        headPivot.position.set(0, 0.42, 0);
        bodyPivot.add(headPivot);

        const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.24, 28, 28), skinMat);
        headMesh.scale.set(1.0, 1.06, 0.96);
        headMesh.castShadow = true;
        headPivot.add(headMesh);

        // Stylized Hair Helmet + Top Swoop
        const hairBack = new THREE.Mesh(new THREE.SphereGeometry(0.252, 24, 24, 0, Math.PI * 2, 0, Math.PI * 0.62), hairMat);
        hairBack.rotation.x = -0.25;
        hairBack.position.set(0, 0.03, -0.02);
        headPivot.add(hairBack);

        const hairTuft = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.22, 12), hairMat);
        hairTuft.position.set(0.05, 0.24, 0.09);
        hairTuft.rotation.set(0.55, 0, -0.4);
        headPivot.add(hairTuft);

        // Eyes & Brows
        const makeEye = (ex) => {
            const eg = new THREE.Group();
            eg.position.set(ex, 0.03, 0.215);
            const sclera = new THREE.Mesh(new THREE.SphereGeometry(0.044, 16, 16), eyeWhiteMat);
            sclera.scale.set(1, 1.15, 0.5);
            const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.025, 12, 12), eyeDarkMat);
            pupil.position.z = 0.018;
            const shine = new THREE.Mesh(new THREE.SphereGeometry(0.008, 8, 8), eyeWhiteMat);
            shine.position.set(0.01, 0.012, 0.036);
            eg.add(sclera, pupil, shine);
            headPivot.add(eg);
            return eg;
        };
        const leftEye = makeEye(-0.088);
        const rightEye = makeEye(0.088);

        const makeBrow = (ex) => {
            const brow = new THREE.Mesh(new THREE.CapsuleGeometry(0.014, 0.06, 6, 12), hairMat);
            brow.position.set(ex, 0.11, 0.218);
            brow.rotation.z = Math.PI / 2;
            headPivot.add(brow);
            return brow;
        };
        const leftBrow = makeBrow(-0.088);
        const rightBrow = makeBrow(0.088);

        // Nose & Animated 3D Mouth Cavity (5-shape phonetic viseme scaling)
        const nose = new THREE.Mesh(new THREE.SphereGeometry(0.022, 10, 10), skinMat);
        nose.position.set(0, -0.01, 0.245);
        headPivot.add(nose);

        const mouthGroup = new THREE.Group();
        mouthGroup.position.set(0, -0.092, 0.216);
        const mouthInner = new THREE.Mesh(new THREE.SphereGeometry(0.052, 16, 16), lipMat);
        mouthInner.scale.set(1.0, 0.2, 0.45);
        const tongue = new THREE.Mesh(
            new THREE.SphereGeometry(0.028, 10, 10),
            new THREE.MeshStandardMaterial({ color: 0xf43f5e, roughness: 0.5 })
        );
        tongue.position.set(0, -0.018, 0.012);
        mouthGroup.add(mouthInner, tongue);
        headPivot.add(mouthGroup);

        root.position.set(0, 0, 0.4);
        threeScene.add(root);
        stylizedHost = {
            root,
            bodyPivot,
            headPivot,
            leftArm,
            rightArm,
            leftEye,
            rightEye,
            leftBrow,
            rightBrow,
            mouthInner,
            tongue,
            jacketMat,
            accentMat
        };
    }

    function buildHoloBillboard() {
        if (!THREE || holoMesh) return;
        holoCanvas = global.document.createElement('canvas');
        holoCanvas.width = 420;
        holoCanvas.height = 420;
        holoCtx = holoCanvas.getContext('2d');
        holoTexture = new THREE.CanvasTexture(holoCanvas);
        holoTexture.colorSpace = THREE.SRGBColorSpace;

        const mat = new THREE.MeshBasicMaterial({
            map: holoTexture,
            transparent: true,
            opacity: 0.96,
            side: THREE.DoubleSide
        });
        const frameGroup = new THREE.Group();
        const plane = new THREE.Mesh(new THREE.PlaneGeometry(1.42, 1.42), mat);
        const bezel = new THREE.Mesh(
            new THREE.RingGeometry(0.86, 0.91, 36),
            new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.48 })
        );
        bezel.position.z = -0.02;
        frameGroup.add(plane, bezel);
        frameGroup.position.set(0.42, 2.02, -0.35);
        frameGroup.visible = false;
        threeScene.add(frameGroup);
        holoMesh = frameGroup;
    }

    function updateHoloBillboardImage(img) {
        if (!holoCtx || !holoTexture || !holoMesh) return;
        if (holoDisabledOnTaint || !img || img.complete === false || ((img.naturalWidth || img.width || 0) <= 0)) {
            holoMesh.visible = false;
            currentHoloImg = null;
            return;
        }
        if (currentHoloImg === img) {
            holoMesh.visible = true;
            return;
        }
        currentHoloImg = img;
        holoCtx.clearRect(0, 0, 420, 420);
        holoCtx.fillStyle = 'rgba(15, 23, 42, 0.56)';
        holoCtx.beginPath();
        holoCtx.roundRect(14, 14, 392, 392, 34);
        holoCtx.fill();
        holoCtx.strokeStyle = 'rgba(56, 189, 248, 0.85)';
        holoCtx.lineWidth = 4;
        holoCtx.stroke();
        try {
            holoCtx.drawImage(img, 30, 30, 360, 360);
            holoTexture.needsUpdate = true;
            holoMesh.visible = true;
        } catch (drawErr) {
            if (/tainted|security/i.test(String(drawErr?.message || drawErr))) {
                holoDisabledOnTaint = true;
            }
            holoMesh.visible = false;
            currentHoloImg = null;
        }
    }

    function buildParticles() {
        if (!THREE || particlePoints) return;
        const count = 90;
        particlePositions = new Float32Array(count * 3);
        for (let i = 0; i < count; i++) {
            particlePositions[i * 3] = (Math.random() - 0.5) * 9;
            particlePositions[i * 3 + 1] = Math.random() * 6;
            particlePositions[i * 3 + 2] = (Math.random() - 0.5) * 8 - 1.5;
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(particlePositions, 3));
        const mat = new THREE.PointsMaterial({ color: 0xfef08a, size: 0.075, transparent: true, opacity: 0.72 });
        particlePoints = new THREE.Points(geo, mat);
        threeScene.add(particlePoints);
    }

    function disposeGroupChildren(grp) {
        while (grp.children.length > 0) {
            const child = grp.children.pop();
            child.geometry?.dispose?.();
            if (Array.isArray(child.material)) child.material.forEach((m) => m?.dispose?.());
            else child.material?.dispose?.();
        }
    }

    function buildWorld(worldKey) {
        if (!THREE || !worldGroup || activeWorldKey === worldKey) return;
        activeWorldKey = worldKey;
        const cfg = WORLD_THEMES[worldKey] || WORLD_THEMES['cyber-neon'];

        threeScene.background = new THREE.Color(cfg.bg);
        threeScene.fog = new THREE.FogExp2(cfg.fog, 0.085);
        keyLight.color.setHex(cfg.key);
        rimLight.color.setHex(cfg.rim);
        fillLight.color.setHex(cfg.fill);
        if (particlePoints) particlePoints.material.color.setHex(cfg.accent);

        disposeGroupChildren(worldGroup);
        worldMeshes = [];

        const geoMat = new THREE.MeshStandardMaterial({
            color: cfg.accent,
            roughness: 0.25,
            metalness: 0.55,
            emissive: cfg.rim,
            emissiveIntensity: 0.18
        });

        // Distinct Ground + World Architecture per Theme (zero copy-paste GridHelper!)
        if (worldKey === 'cosmos-orbit') {
            // Deep space void without flat grid: ringed gas planet + orbiting crystal shards
            const planet = new THREE.Mesh(
                new THREE.SphereGeometry(0.95, 28, 28),
                new THREE.MeshStandardMaterial({ color: 0x6366f1, roughness: 0.45, emissive: 0x312e81, emissiveIntensity: 0.35 })
            );
            planet.position.set(-1.35, 2.7, -3.5);
            const ring = new THREE.Mesh(
                new THREE.TorusGeometry(1.48, 0.09, 12, 48),
                new THREE.MeshStandardMaterial({ color: 0xfde047, emissive: 0xf59e0b, emissiveIntensity: 0.32 })
            );
            ring.rotation.set(1.25, 0.4, 0.2);
            ring.position.copy(planet.position);
            worldGroup.add(planet, ring);
            worldMeshes.push(planet, ring);
            for (let i = 0; i < 6; i++) {
                const moon = new THREE.Mesh(new THREE.OctahedronGeometry(0.16, 0), geoMat);
                moon.position.set(-2.0 + i * 0.85, 0.7 + (i % 3) * 0.85, -1.8 - (i % 2) * 1.4);
                worldGroup.add(moon);
                worldMeshes.push(moon);
            }
        } else if (worldKey === 'cyber-neon') {
            const floor = new THREE.Mesh(
                new THREE.CylinderGeometry(8.5, 8.5, 0.1, 48),
                new THREE.MeshStandardMaterial({ color: cfg.floor, roughness: 0.35, metalness: 0.6 })
            );
            floor.position.y = -0.05;
            floor.receiveShadow = true;
            const grid = new THREE.GridHelper(16, 22, cfg.gridA, cfg.gridB);
            grid.position.y = 0.01;
            worldGroup.add(floor, grid);
            for (let i = 0; i < 3; i++) {
                const arch = new THREE.Mesh(new THREE.TorusGeometry(1.65 + i * 0.58, 0.036, 12, 48), geoMat);
                arch.position.set(0, 1.35, -1.3 - i * 0.95);
                worldGroup.add(arch);
                worldMeshes.push(arch);
            }
        } else if (worldKey === 'finance-vault') {
            const floor = new THREE.Mesh(
                new THREE.CylinderGeometry(6.5, 6.5, 0.12, 48),
                new THREE.MeshStandardMaterial({ color: 0x064e3b, roughness: 0.25, metalness: 0.55 })
            );
            floor.position.y = -0.06;
            floor.receiveShadow = true;
            worldGroup.add(floor);
            const goldMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.82, roughness: 0.18, emissive: 0xb45309, emissiveIntensity: 0.15 });
            for (let i = 0; i < 6; i++) {
                const h = 0.65 + (i % 3) * 0.58;
                const col = new THREE.Mesh(new THREE.BoxGeometry(0.32, h, 0.32), geoMat);
                col.position.set(-1.55 + i * 0.62, h / 2, -2.1 - (i % 2) * 0.5);
                col.castShadow = true;
                const coin = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.05, 20), goldMat);
                coin.rotation.x = Math.PI / 2;
                coin.position.set(-1.55 + i * 0.62, h + 0.38, -2.1 - (i % 2) * 0.5);
                worldGroup.add(col, coin);
                worldMeshes.push(col, coin);
            }
        } else if (worldKey === 'nature-sunrise') {
            // Emerald meadow mounds, low-poly stylized trees, golden sun & drifting fluffy clouds
            const meadow = new THREE.Mesh(
                new THREE.SphereGeometry(9, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.25),
                new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.85 })
            );
            meadow.position.y = -8.1;
            meadow.receiveShadow = true;
            worldGroup.add(meadow);
            const sun = new THREE.Mesh(
                new THREE.SphereGeometry(0.65, 24, 24),
                new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfbbf24, emissiveIntensity: 0.65 })
            );
            sun.position.set(1.4, 3.0, -4.5);
            worldGroup.add(sun);
            worldMeshes.push(sun);
            const trunkMat = new THREE.MeshStandardMaterial({ color: 0x78350f, roughness: 0.8 });
            const leafMat = new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.7 });
            [[-1.6, -2.0], [1.7, -2.2], [-0.9, -3.1], [1.2, -3.4]].forEach(([tx, tz]) => {
                const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.11, 0.5, 8), trunkMat);
                trunk.position.set(tx, 0.25, tz);
                const crown = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.95, 7), leafMat);
                crown.position.set(tx, 0.85, tz);
                worldGroup.add(trunk, crown);
            });
            const cloudMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9 });
            for (let ci = 0; ci < 3; ci++) {
                const cloud = new THREE.Mesh(new THREE.SphereGeometry(0.38, 14, 14), cloudMat);
                cloud.scale.set(1.7, 0.75, 0.9);
                cloud.position.set(-1.5 + ci * 1.45, 2.95 + (ci % 2) * 0.3, -3.2);
                worldGroup.add(cloud);
                worldMeshes.push(cloud);
            }
        } else if (worldKey === 'cozy-studio') {
            // Warm timber floor + ambient glowing pendant shade + stylized floating decor shapes
            const floor = new THREE.Mesh(
                new THREE.CylinderGeometry(7, 7, 0.1, 48),
                new THREE.MeshStandardMaterial({ color: 0xb45309, roughness: 0.65 })
            );
            floor.position.y = -0.05;
            floor.receiveShadow = true;
            worldGroup.add(floor);
            const lamp = new THREE.Mesh(
                new THREE.ConeGeometry(0.45, 0.35, 24),
                new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.4, roughness: 0.4 })
            );
            lamp.position.set(-1.1, 2.8, -0.6);
            const bulb = new THREE.Mesh(
                new THREE.SphereGeometry(0.14, 16, 16),
                new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfbbf24, emissiveIntensity: 0.9 })
            );
            bulb.position.set(-1.1, 2.62, -0.6);
            worldGroup.add(lamp, bulb);
            worldMeshes.push(lamp);
        } else if (worldKey === 'ocean-breeze') {
            const sand = new THREE.Mesh(
                new THREE.CylinderGeometry(8, 8, 0.12, 48),
                new THREE.MeshStandardMaterial({ color: 0x0e7490, roughness: 0.75 })
            );
            sand.position.y = -0.06;
            worldGroup.add(sand);
            const coralCols = [0xf472b6, 0x2dd4bf, 0x38bdf8, 0xa78bfa];
            for (let i = 0; i < 8; i++) {
                const bubble = new THREE.Mesh(
                    new THREE.SphereGeometry(0.16 + (i % 3) * 0.08, 16, 16),
                    new THREE.MeshStandardMaterial({ color: coralCols[i % coralCols.length], transparent: true, opacity: 0.58, roughness: 0.1 })
                );
                bubble.position.set((i - 3.5) * 0.65, 0.9 + (i % 4) * 0.55, -1.7 - (i % 2) * 0.9);
                worldGroup.add(bubble);
                worldMeshes.push(bubble);
            }
        } else if (worldKey === 'arena-drama') {
            const floor = new THREE.Mesh(
                new THREE.CylinderGeometry(7, 7, 0.1, 48),
                new THREE.MeshStandardMaterial({ color: 0x2b0910, roughness: 0.3, metalness: 0.5 })
            );
            floor.position.y = -0.05;
            worldGroup.add(floor);
            for (let i = 0; i < 5; i++) {
                const shard = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.85, 4), geoMat);
                shard.position.set(-1.6 + i * 0.8, 1.3 + (i % 2) * 0.65, -2.0 - (i % 2) * 0.8);
                shard.rotation.z = (i % 2 === 0 ? 1 : -1) * 0.35;
                worldGroup.add(shard);
                worldMeshes.push(shard);
            }
        } else {
            // sunset-lounge warm arches & floating bokeh orbs
            const floor = new THREE.Mesh(
                new THREE.CylinderGeometry(8, 8, 0.1, 48),
                new THREE.MeshStandardMaterial({ color: 0x9a3412, roughness: 0.7 })
            );
            floor.position.y = -0.05;
            worldGroup.add(floor);
            const sun = new THREE.Mesh(
                new THREE.CircleGeometry(1.4, 36),
                new THREE.MeshStandardMaterial({ color: 0xfb923c, emissive: 0xf97316, emissiveIntensity: 0.55, side: THREE.DoubleSide })
            );
            sun.position.set(0, 1.85, -4.4);
            worldGroup.add(sun);
            for (let i = 0; i < 6; i++) {
                const orb = new THREE.Mesh(
                    new THREE.SphereGeometry(0.15 + (i % 2) * 0.08, 16, 16),
                    new THREE.MeshStandardMaterial({ color: 0xfdba74, emissive: 0xfb923c, emissiveIntensity: 0.45, transparent: true, opacity: 0.78 })
                );
                orb.position.set((i - 2.5) * 0.82, 1.0 + (i % 3) * 0.65, -1.9 - (i % 2) * 0.9);
                worldGroup.add(orb);
                worldMeshes.push(orb);
            }
        }
    }

    function updateContextual3dProp(propName, afterPivot, globalTime, audioLevel) {
        if (!THREE || !propsGroup) return;
        const targetKind = /coin|cash|jar|price|bank/.test(propName || '')
            ? 'coin'
            : /heart|love|gift|cake/.test(propName || '')
              ? 'heart'
              : /warning|fire|scam|plug|clock/.test(propName || '')
                ? 'prism'
                : /bus|scooter|map|rocket/.test(propName || '')
                  ? 'rocket'
                  : 'crystal';
        const sig = `${targetKind}`;
        if (activePropSignature !== sig) {
            activePropSignature = sig;
            disposeGroupChildren(propsGroup);
            propMeshes = [];
            let mesh = null;
            if (targetKind === 'coin') {
                mesh = new THREE.Mesh(
                    new THREE.CylinderGeometry(0.28, 0.28, 0.07, 28),
                    new THREE.MeshStandardMaterial({ color: 0xfacc15, metalness: 0.85, roughness: 0.2, emissive: 0xb45309, emissiveIntensity: 0.2 })
                );
                mesh.rotation.x = Math.PI / 2;
            } else if (targetKind === 'heart') {
                mesh = new THREE.Mesh(
                    new THREE.SphereGeometry(0.24, 20, 20),
                    new THREE.MeshStandardMaterial({ color: 0xf43f5e, roughness: 0.25, emissive: 0xe11d48, emissiveIntensity: 0.32 })
                );
                mesh.scale.set(1.15, 0.95, 0.85);
            } else if (targetKind === 'prism') {
                mesh = new THREE.Mesh(
                    new THREE.OctahedronGeometry(0.26, 0),
                    new THREE.MeshStandardMaterial({ color: 0xef4444, metalness: 0.35, roughness: 0.25, emissive: 0xdc2626, emissiveIntensity: 0.35 })
                );
            } else if (targetKind === 'rocket') {
                mesh = new THREE.Mesh(
                    new THREE.ConeGeometry(0.22, 0.56, 16),
                    new THREE.MeshStandardMaterial({ color: 0x38bdf8, metalness: 0.5, roughness: 0.25, emissive: 0x0284c7, emissiveIntensity: 0.3 })
                );
            } else {
                mesh = new THREE.Mesh(
                    new THREE.TorusKnotGeometry(0.18, 0.06, 48, 8),
                    new THREE.MeshStandardMaterial({ color: 0xa855f7, metalness: 0.6, roughness: 0.2, emissive: 0x7e22ce, emissiveIntensity: 0.28 })
                );
            }
            propsGroup.add(mesh);
            propMeshes.push(mesh);
        }
        const phaseBoost = afterPivot ? 1.24 : 0.92;
        const s = phaseBoost * (1 + audioLevel * 0.14);
        propsGroup.position.set(0.68, 1.72 + Math.sin(globalTime * 3.1) * 0.08, 0.22);
        propsGroup.scale.set(s, s, s);
        propMeshes.forEach((m) => {
            m.rotation.y = globalTime * (afterPivot ? 2.4 : 1.2);
            m.rotation.z = Math.sin(globalTime * 2) * 0.2;
        });
    }

    function applyVisemeAndPose(audioLevel, audioViseme, t, mood = 'happy', cast = 'narrator', progress = 0) {
        const openAmt = Math.min(1, audioLevel * 1.65);
        const blink = Math.sin(t * 2.1) > 0.965 ? 0.12 : 1.0;

        if (loadedVrm && loadedVrm.scene) {
            loadedVrm.scene.visible = true;
            if (stylizedHost) stylizedHost.root.visible = false;

            const em = loadedVrm.expressionManager;
            if (em) {
                const mapV = { 0: null, 1: 'ih', 2: 'aa', 3: 'oh', 4: 'ee' };
                ['aa', 'ih', 'ou', 'ee', 'oh'].forEach((vName) => em.setValue(vName, 0));
                const activeExp = audioLevel >= 0.10 && audioViseme >= 0 ? mapV[audioViseme] : (openAmt > 0.45 ? 'aa' : (openAmt > 0.2 ? 'ih' : null));
                if (activeExp) em.setValue(activeExp, Math.max(0.28, openAmt));
                em.setValue('blink', blink < 0.5 ? 1 : 0);
                em.setValue('happy', mood === 'happy' ? 0.55 : 0);
                em.setValue('surprised', mood === 'shocked' ? 0.65 : 0);
            }

            const hum = loadedVrm.humanoid;
            if (hum) {
                const headNode = hum.getNormalizedBoneNode('head');
                const spineNode = hum.getNormalizedBoneNode('spine');
                const rArm = hum.getNormalizedBoneNode('rightUpperArm');
                const lArm = hum.getNormalizedBoneNode('leftUpperArm');
                if (headNode) {
                    headNode.rotation.y = Math.sin(t * 1.8) * 0.14;
                    headNode.rotation.x = Math.sin(t * 3.2) * (0.04 + audioLevel * 0.08);
                }
                if (spineNode) spineNode.rotation.z = Math.sin(t * 1.4) * 0.035;
                if (rArm) rArm.rotation.z = -1.1 + Math.sin(t * 3.4) * (0.12 + audioLevel * 0.25);
                if (lArm) lArm.rotation.z = 1.15 - Math.cos(t * 2.6) * 0.08;
            }
            const dt = Math.max(0.008, Math.min(0.05, Math.abs(t - lastVrmUpdateSec) || 0.033));
            lastVrmUpdateSec = t;
            loadedVrm.update(dt);
            return;
        }

        if (!stylizedHost) return;
        stylizedHost.root.visible = true;

        const castColors = {
            narrator: [0x1e3a8a, 0x38bdf8],
            'girl-purple': [0xbe185d, 0xc084fc],
            'boy-spiky': [0x334155, 0x22c55e],
            'girl-bun': [0xea580c, 0xfacc15],
            'manager-red': [0xb91c1c, 0xf59e0b]
        };
        const [shirtCol, tieCol] = castColors[cast] || castColors.narrator;
        stylizedHost.jacketMat.color.setHex(shirtCol);
        stylizedHost.accentMat.color.setHex(tieCol);

        // Breathing & talking head gesture
        stylizedHost.bodyPivot.position.y = 0.78 + Math.sin(t * 2.6) * 0.025 + audioLevel * 0.035;
        stylizedHost.headPivot.rotation.y = Math.sin(t * 1.9 + progress) * 0.18;
        stylizedHost.headPivot.rotation.x = Math.sin(t * 3.6) * (0.04 + audioLevel * 0.09);
        stylizedHost.leftArm.rotation.z = 0.18 + Math.sin(t * 2.3) * 0.08;
        stylizedHost.rightArm.rotation.z = -0.24 - Math.sin(t * 3.5) * (0.14 + audioLevel * 0.42);
        stylizedHost.rightArm.rotation.x = -0.25 - audioLevel * 0.35;

        // Blinking eyes + expressive eyebrows
        stylizedHost.leftEye.scale.y = blink;
        stylizedHost.rightEye.scale.y = blink;
        const browRaise = mood === 'shocked' ? 0.035 : (mood === 'thinking' ? 0.015 : 0);
        stylizedHost.leftBrow.position.y = 0.11 + browRaise;
        stylizedHost.rightBrow.position.y = 0.11 + browRaise;
        stylizedHost.leftBrow.rotation.z = Math.PI / 2 + (mood === 'thinking' ? 0.22 : 0);

        // True 5-shape phonetic mouth morph on 3D lips/jaw!
        const vis = audioLevel >= 0.09 && audioViseme >= 0 ? audioViseme : (openAmt > 0.5 ? 2 : openAmt > 0.25 ? 4 : 0);
        let mx = 0.95;
        let my = 0.18;
        if (vis === 1) { mx = 0.85; my = 0.36; }
        else if (vis === 2) { mx = 1.25; my = 0.82 + openAmt * 0.35; }
        else if (vis === 3) { mx = 0.65; my = 0.88 + openAmt * 0.25; }
        else if (vis === 4) { mx = 1.32; my = 0.48 + openAmt * 0.2; }
        stylizedHost.mouthInner.scale.set(mx, my, 0.48);
        stylizedHost.tongue.visible = my > 0.42;
    }

    function renderSceneFrame(targetCtx, scene, sceneProgress, sceneIdx, globalTime, audioLevel = 0, audioViseme = -1) {
        if (!renderer || !threeScene || !camera) {
            ensureReady();
            return false;
        }

        const cue = scene?.motionCue || {};
        const worldKey = scene?.world3dKey || inferWorldTheme(scene?.text || '', cue?.videoTitle || '', sceneIdx);
        buildWorld(worldKey);

        // Smooth camera flythrough per scene index
        const camPreset = sceneIdx % 4;
        const pEase = 1 - Math.pow(1 - Math.max(0, Math.min(1, sceneProgress)), 2.5);
        if (camPreset === 0) {
            camera.position.set(-0.45 + pEase * 0.9, 1.48, 3.6 - pEase * 0.55);
        } else if (camPreset === 1) {
            camera.position.set(0.5 - pEase * 0.75, 1.15 + pEase * 0.38, 3.25);
        } else if (camPreset === 2) {
            camera.position.set(Math.sin(pEase * Math.PI) * 0.65, 1.75 - pEase * 0.28, 3.9 - pEase * 0.4);
        } else {
            camera.position.set(0, 1.38 + Math.sin(globalTime * 1.4) * 0.05, 3.05 + pEase * 0.45);
        }
        const lookX = scene?.customHeroImg || scene?.customPhase2Img ? 0.22 : 0;
        camera.lookAt(lookX, 1.28, 0);

        // Animate world geometry & floating particles reacting to voice
        worldMeshes.forEach((m, i) => {
            m.rotation.y = globalTime * (0.45 + (i % 3) * 0.15);
            m.rotation.x = Math.sin(globalTime * 0.9 + i) * 0.25;
            if (worldKey === 'finance-vault') {
                m.scale.y = 1 + audioLevel * (i % 2 === 0 ? 0.35 : 0.15);
            }
        });
        if (rimLight) rimLight.intensity = 4.2 + audioLevel * 5.0;
        if (particlePoints && particlePositions) {
            for (let i = 0; i < particlePositions.length; i += 3) {
                particlePositions[i + 1] += 0.012 + audioLevel * 0.03;
                if (particlePositions[i + 1] > 5.8) particlePositions[i + 1] = 0.2;
            }
            particlePoints.geometry.attributes.position.needsUpdate = true;
        }

        const pivot = scene?.speechPivot || 0.52;
        const afterPivot = sceneProgress >= pivot;
        const activeArt = afterPivot && scene?.customPhase2Img ? scene.customPhase2Img : scene?.customHeroImg;
        updateHoloBillboardImage(activeArt);
        const primaryProp = Array.isArray(cue?.props) ? cue.props[afterPivot && cue.props.length > 1 ? 1 : 0] : '';
        updateContextual3dProp(primaryProp, afterPivot, globalTime, audioLevel);

        // Rotate 4 distinct 3D framing compositions so every beat feels dynamically directed!
        const stagingPreset = sceneIdx % 4;
        if (holoMesh && holoMesh.visible) {
            if (stagingPreset === 1) {
                // Holo Centerpiece showcase: art front & center while host steps beside
                holoMesh.position.set(0, 1.72 + Math.sin(globalTime * 2.4) * 0.05, 0.2);
                holoMesh.rotation.y = Math.sin(globalTime * 1.1) * 0.08;
                const s = (1.02 + Math.min(0.2, sceneProgress * 0.4)) * (1 + audioLevel * 0.05);
                holoMesh.scale.set(s, s, 1);
                if (stylizedHost) stylizedHost.root.position.set(0.76, -0.1, -0.2);
                if (loadedVrm) loadedVrm.scene.position.set(0.76, 0, -0.2);
            } else {
                holoMesh.position.set(stagingPreset === 2 ? -0.58 : -0.52, 1.88 + Math.sin(globalTime * 2.4) * 0.06, -0.28);
                holoMesh.rotation.y = 0.22 + Math.sin(globalTime * 1.4) * 0.08;
                const s = (0.88 + Math.min(0.24, sceneProgress * 0.45)) * (1 + audioLevel * 0.05);
                holoMesh.scale.set(s, s, 1);
                if (stylizedHost) stylizedHost.root.position.set(0.38, 0, 0.32);
                if (loadedVrm) loadedVrm.scene.position.set(0.38, 0, 0.32);
            }
        } else {
            const sideShift = stagingPreset === 3 ? -0.22 : 0;
            if (stylizedHost) stylizedHost.root.position.set(sideShift, 0, 0.35);
            if (loadedVrm) loadedVrm.scene.position.set(sideShift, 0, 0.35);
        }

        const mood = afterPivot && cue.stage2Mood ? cue.stage2Mood : (cue.characterMood || 'happy');
        applyVisemeAndPose(audioLevel, audioViseme, globalTime, mood, cue.cast || 'narrator', sceneProgress);

        try {
            renderer.render(threeScene, camera);
            targetCtx.drawImage(glCanvas, 0, 0, W, H);
            return true;
        } catch (renderErr) {
            if (/tainted|security/i.test(String(renderErr?.message || renderErr))) {
                holoDisabledOnTaint = true;
                if (holoMesh) holoMesh.visible = false;
                try {
                    renderer.render(threeScene, camera);
                    targetCtx.drawImage(glCanvas, 0, 0, W, H);
                    return true;
                } catch (_) {
                    return false;
                }
            }
            return false;
        }
    }

    async function loadVrmFromFile(file) {
        if (!file) return { ok: false, message: 'Chưa chọn file .vrm' };
        const ok = await ensureReady();
        if (!ok || !GLTFLoaderCls || !VRMLoaderPluginCls) {
            throw new Error(loadErrorMsg || 'Trình duyệt chưa nạp được Three-VRM module.');
        }

        const objectUrl = URL.createObjectURL(file);
        try {
            const loader = new GLTFLoaderCls();
            loader.register((parser) => new VRMLoaderPluginCls(parser));
            const gltf = await loader.loadAsync(objectUrl);
            const vrm = gltf?.userData?.vrm;
            if (!vrm) throw new Error('File không chứa dữ liệu VRM 3D hợp lệ.');
            if (VRMUtilsObj?.rotateVRM0) VRMUtilsObj.rotateVRM0(vrm);

            if (loadedVrm && loadedVrm.scene) {
                threeScene.remove(loadedVrm.scene);
            }
            vrm.scene.traverse((obj) => {
                if (obj.isMesh) {
                    obj.castShadow = true;
                    obj.receiveShadow = true;
                }
            });
            threeScene.add(vrm.scene);
            loadedVrm = vrm;
            loadedVrmName = file.name || 'Avatar.vrm';
            return { ok: true, name: loadedVrmName };
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }

    function clearVrmAvatar() {
        if (loadedVrm && loadedVrm.scene && threeScene) {
            threeScene.remove(loadedVrm.scene);
        }
        loadedVrm = null;
        loadedVrmName = '';
    }

    function getStatus() {
        return {
            ready: Boolean(renderer),
            hasVrm: Boolean(loadedVrm),
            vrmName: loadedVrmName,
            error: loadErrorMsg
        };
    }

    App.stage3d = {
        ensureReady,
        inferWorldTheme,
        renderSceneFrame,
        loadVrmFromFile,
        clearVrmAvatar,
        getStatus
    };
})(window);
