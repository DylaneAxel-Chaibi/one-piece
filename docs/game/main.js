import {
  WebGPURenderer,
  Scene,
  PerspectiveCamera,
  Clock,
  Color,
  FogExp2,
  DirectionalLight,
  AmbientLight,
  HemisphereLight,
  ACESFilmicToneMapping,
} from 'three/webgpu';
import { Water, PRESET_NAMES, PRESETS, QUALITY_NAMES } from '../lib/index.js';
import { ShipController } from './ship.js';
import { GameWorld } from './world.js';
import { GameCamera } from './camera.js';
import { GameAudio } from './audio.js';
import { PORTFOLIO_OWNER, PROJECT_ISLANDS, WORLD_CONFIG } from './config.js';

export async function startGame({ shipUrls = ['./public/ship.glb', '../public/ship.glb', '../../public/ship.glb'] } = {}) {
  const $ = (id) => document.getElementById(id);

  const appEl = $('app');
  const statusEl = $('status');
  const statusTextEl = $('status-text');
  const statusProgressEl = $('status-progress-fill');
  const backendEl = $('backend');
  const fpsEl = $('fps');

  // Overlays & Drawers
  const titleOverlay = $('title-overlay');
  const pauseOverlay = $('pause-overlay');
  const aboutModal = $('about-modal');
  const projectDrawer = $('project-drawer');

  // HUD
  const hudRoot = $('game-hud');
  const visitedCountEl = $('hud-visited');
  const starsCountEl = $('hud-stars');
  const knotsEl = $('hud-knots');
  const sailEl = $('hud-sail');
  const windEffEl = $('hud-wind-eff');
  const boostFillEl = $('hud-boost-fill');
  const compassArrowEl = $('compass-target-arrow');
  const windArrowEl = $('compass-wind-arrow');
  const headingTextEl = $('compass-heading');
  const targetDistEl = $('compass-dist');
  const toastEl = $('hud-toast');
  const dockPromptEl = $('dock-prompt');
  const dockPromptNameEl = $('dock-prompt-name');
  const dockPromptBtn = $('dock-prompt-btn');

  const radarCanvas = $('archipelago-radar');
  const radarCtx = radarCanvas?.getContext('2d');

  const camBtn = $('btn-cam');
  const muteBtn = $('btn-mute');
  const presetBar = $('presets');
  const qualityBar = $('quality');
  const titlePresetBar = $('title-presets');
  const pausePresetBar = $('pause-presets');
  const pauseQualityBar = $('pause-quality');
  const islandDockBar = $('island-dock-bar');

  const setProgress = (pct, msg) => {
    if (statusTextEl && msg) statusTextEl.textContent = msg;
    if (statusProgressEl) statusProgressEl.style.width = `${Math.max(5, Math.min(100, pct))}%`;
  };

  // Populate Owner & Dynamic Island Count Metadata
  const totalIslands = PROJECT_ISLANDS.length;
  const totalIslandsStr = String(totalIslands).padStart(2, '0');
  if (PORTFOLIO_OWNER.pageTitle) document.title = PORTFOLIO_OWNER.pageTitle;
  $('owner-brand').textContent = PORTFOLIO_OWNER.brand;
  $('owner-name').textContent = PORTFOLIO_OWNER.name;
  $('owner-epithet').textContent = PORTFOLIO_OWNER.epithet;
  $('owner-role').textContent = PORTFOLIO_OWNER.role;
  $('owner-headline').textContent = PORTFOLIO_OWNER.headline;
  $('about-name').textContent = PORTFOLIO_OWNER.name;
  $('about-epithet').textContent = PORTFOLIO_OWNER.epithet;
  $('about-role').textContent = PORTFOLIO_OWNER.role;
  $('about-bio').textContent = PORTFOLIO_OWNER.bio;

  const startBtn = $('btn-start-sail');
  if (startBtn) startBtn.textContent = `🏴‍☠️ Set Sail (${totalIslands} Islands)`;
  const ctrlWaypoints = $('ctrl-waypoints');
  if (ctrlWaypoints) ctrlWaypoints.textContent = `1–${totalIslands}`;
  if (visitedCountEl) visitedCountEl.textContent = `0 / ${totalIslands}`;
  if (starsCountEl) starsCountEl.textContent = `0 / ${WORLD_CONFIG.chestSpots.length}`;

  const skillsWrap = $('about-skills');
  if (skillsWrap) {
    skillsWrap.innerHTML = PORTFOLIO_OWNER.skills.map((s) => `<span class="tag">${s}</span>`).join('');
  }
  const linksWrap = $('about-links');
  if (linksWrap) {
    linksWrap.innerHTML = PORTFOLIO_OWNER.links
      .map((l) => `<a class="btn btn-ghost" href="${l.url}" target="_blank" rel="noopener noreferrer">${l.label} ↗</a>`)
      .join('');
  }

  // Adaptive device/GPU defaults
  const isCoarsePointer = window.matchMedia?.('(hover: none) and (pointer: coarse)')?.matches || false;
  const isSmallScreen = window.innerWidth <= 900;
  const isMobileProfile = isCoarsePointer || isSmallScreen;

  // Renderer
  const renderer = new WebGPURenderer({ antialias: !isMobileProfile });
  let maxPixelRatio = isMobileProfile ? 1.0 : 1.25;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  appEl.appendChild(renderer.domElement);

  setProgress(18, 'Initialising WebGPU / WebGL2 ocean renderer…');
  try {
    await renderer.init();
  } catch (err) {
    setProgress(100, 'WebGPU/WebGL2 init failed: ' + err.message);
    throw err;
  }

  const isWebGPU = !!renderer.backend?.isWebGPUBackend;
  backendEl.textContent = isWebGPU ? 'WebGPU' : 'WebGL2';

  const scene = new Scene();
  const camera = new PerspectiveCamera(54, window.innerWidth / window.innerHeight, 0.25, 14000);

  const sun = new DirectionalLight(0xfff4e0, 2.5);
  scene.add(sun);
  scene.add(new HemisphereLight(0xcfe8f7, 0x7a6f54, 1.2));
  scene.add(new AmbientLight(0x6b8088, 0.55));

  const urlParams = new URLSearchParams(location.search);
  const urlPreset = urlParams.get('preset');
  const startPreset = urlPreset && PRESETS[urlPreset] ? urlPreset : WORLD_CONFIG.defaultPreset;
  const startQuality = isWebGPU && !isMobileProfile ? 'medium' : 'low';

  setProgress(38, 'Synthesising JONSWAP FFT ocean spectrum…');
  const water = new Water({
    preset: startPreset,
    quality: startQuality,
    extent: WORLD_CONFIG.waterExtent,
  });
  scene.add(water.object);

  const world = new GameWorld(scene, water);
  const ship = new ShipController(scene);
  const gameCam = new GameCamera(camera, renderer.domElement);
  const audio = new GameAudio();

  setProgress(55, 'Rigging Going Merry & charting the Grand Line…');
  await ship.load(shipUrls, (evt) => {
    if (evt.total > 0) {
      const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
      setProgress(55 + pct * 0.25, `Rigging Going Merry (${pct}%)…`);
    }
  });
  setProgress(85, 'Raising Grand Line islands & harbors…');
  await world.ready();
  setProgress(98, 'Ready to set sail!');

  // Spawn at center bay facing Island 1
  const firstIsland = world.islands[0];
  const spawnX = WORLD_CONFIG.spawn.x;
  const spawnZ = WORLD_CONFIG.spawn.z;
  const spawnHeading = Math.atan2(firstIsland.dockX - spawnX, firstIsland.dockZ - spawnZ);
  ship.reset(spawnX, spawnZ, spawnHeading);

  let state = 'title'; // 'title' | 'playing' | 'paused' | 'inspecting'
  let currentPreset = startPreset;
  let autoQuality = true;
  let slowStreak = 0;
  let qualityCooldown = 0;
  let lastSubmerged = false;

  let targetIsland = world.islands[0];
  let nearbyDockIsland = null;
  let inspectingIsland = null;
  let starsCollected = 0;
  let toastTimer = 0;
  let allDiscoveredCelebrated = false;

  const input = { forward: false, backward: false, left: false, right: false, boost: false };

  function showToast(msg, tone = 'info') {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.dataset.tone = tone;
    toastEl.classList.add('show');
    toastTimer = 2.6;
  }

  // Reusable color scratch objects (zero per-frame allocations in updateIslandAtmosphere)
  const _baseFogColor = new Color();
  const _baseSunColor = new Color();
  const _atmoFogColor = new Color();
  const _atmoSunColor = new Color();
  const _targetFogColor = new Color();
  const _targetSunColor = new Color();

  function applyPresetLook() {
    const cfg = water.config;
    const d = water.skyUniforms.sunDirection.value;
    sun.position.copy(d).multiplyScalar(320);
    sun.color.set(cfg.sun.color);
    sun.intensity = 1.65 + cfg.sun.intensity;
    _baseFogColor.set(cfg.sky.horizonColor);
    _baseSunColor.set(cfg.sun.color);
    if (!water.submerged) {
      if (scene.background instanceof Color) scene.background.set(cfg.sky.horizonColor);
      else scene.background = new Color(cfg.sky.horizonColor);
      if (scene.fog instanceof FogExp2) {
        scene.fog.color.set(cfg.sky.horizonColor);
        scene.fog.density = 0.00018;
      } else {
        scene.fog = new FogExp2(cfg.sky.horizonColor, 0.00018);
      }
    }
    world.sharedUniforms.sunDir.value.copy(d).normalize();
    world.sharedUniforms.sunColor.value.set(cfg.sun.color);
    world.sharedUniforms.fogColor.value.set(cfg.sky.horizonColor);
    world.sharedUniforms.fogDensity.value = 0.00018;
  }

  function updateIslandAtmosphere() {
    if (water.submerged || !scene.fog) return;
    const cfg = water.config;
    const px = ship.position.x;
    const pz = ship.position.z;

    let nearest = null;
    let minDist = Infinity;
    for (let i = 0; i < world.islands.length; i++) {
      const isl = world.islands[i];
      const d = Math.hypot(px - isl.position.x, pz - isl.position.z) - isl.radius;
      if (d < minDist) {
        minDist = d;
        nearest = isl;
      }
    }

    const baseIntensity = 1.65 + cfg.sun.intensity;
    let blend = 0;
    if (nearest?.atmosphere && minDist < 180) {
      const raw = Math.max(0, Math.min(1, (180 - minDist) / 130));
      blend = raw * raw * (3 - 2 * raw);
    }

    if (blend > 0.001 && nearest?.atmosphere) {
      const atmo = nearest.atmosphere;
      _atmoFogColor.set(atmo.fogColor);
      _atmoSunColor.set(atmo.sunColor);
      _targetFogColor.copy(_baseFogColor).lerp(_atmoFogColor, blend * 0.72);
      _targetSunColor.copy(_baseSunColor).lerp(_atmoSunColor, blend * 0.75);
      scene.fog.color.copy(_targetFogColor);
      scene.fog.density = 0.00018 + (atmo.fogDensity - 0.00018) * blend;
      if (scene.background instanceof Color) {
        scene.background.copy(_targetFogColor);
      }
      sun.color.copy(_targetSunColor);
      sun.intensity = baseIntensity + (atmo.sunIntensity - baseIntensity) * blend;
    } else {
      scene.fog.color.copy(_baseFogColor);
      scene.fog.density = 0.00018;
      if (scene.background instanceof Color) scene.background.copy(_baseFogColor);
      sun.color.copy(_baseSunColor);
      sun.intensity = baseIntensity;
    }
    world.sharedUniforms.fogColor.value.copy(scene.fog.color);
    world.sharedUniforms.fogDensity.value = scene.fog.density;
    world.sharedUniforms.sunColor.value.copy(sun.color);
  }

  function setSeaPreset(name) {
    if (!PRESETS[name]) return;
    currentPreset = name;
    water.setPreset(name);
    world.rebuildFloor();
    world.rebuildBuoyancy();
    applyPresetLook();
    document.querySelectorAll('[data-preset]').forEach((b) => {
      const active = b.dataset.preset === name;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  }

  function setQualityLevel(name, manual = true) {
    if (manual) autoQuality = false;
    water.setQuality(name);
    world.rebuildFloor();
    world.rebuildBuoyancy();
    document.querySelectorAll('[data-quality]').forEach((b) => {
      const active = b.dataset.quality === name;
      b.classList.toggle('active', active);
      b.setAttribute('aria-pressed', String(active));
    });
  }

  function syncIslandBar() {
    if (!islandDockBar) return;
    islandDockBar.innerHTML = '';
    world.islands.forEach((isl) => {
      const btn = document.createElement('button');
      btn.className = 'island-pill';
      if (targetIsland?.id === isl.id) btn.classList.add('target');
      if (isl.visited) btn.classList.add('visited');
      btn.innerHTML = `<span class="dot" style="background:${isl.accentCss}"></span><span class="num">${isl.number}</span> ${isl.shortName}${isl.visited ? ' ✓' : ''}`;
      btn.title = `Sail & Inspect ${isl.shortName}: ${isl.title}`;
      btn.setAttribute('aria-label', `Inspect Island ${isl.number}: ${isl.shortName}`);
      btn.addEventListener('click', () => sailAndInspectIsland(isl.id));
      islandDockBar.appendChild(btn);
    });

    const visitedCount = world.islands.filter((i) => i.visited).length;
    if (visitedCountEl) visitedCountEl.textContent = `${visitedCount} / ${totalIslands}`;
  }

  function buildOptionBars() {
    [presetBar, titlePresetBar, pausePresetBar].forEach((bar) => {
      if (!bar) return;
      bar.innerHTML = '';
      for (const name of PRESET_NAMES) {
        const btn = document.createElement('button');
        btn.textContent = PRESETS[name].name;
        btn.dataset.preset = name;
        const active = name === currentPreset;
        if (active) btn.classList.add('active');
        btn.setAttribute('aria-pressed', String(active));
        btn.addEventListener('click', () => setSeaPreset(name));
        bar.appendChild(btn);
      }
    });

    [qualityBar, pauseQualityBar].forEach((bar) => {
      if (!bar) return;
      bar.innerHTML = bar === qualityBar ? '<span class="lbl">Quality</span>' : '';
      for (const name of QUALITY_NAMES) {
        const btn = document.createElement('button');
        btn.textContent = name[0].toUpperCase() + name.slice(1);
        btn.dataset.quality = name;
        const active = name === water.quality;
        if (active) btn.classList.add('active');
        btn.setAttribute('aria-pressed', String(active));
        btn.addEventListener('click', () => setQualityLevel(name, true));
        bar.appendChild(btn);
      }
    });

    syncIslandBar();
  }

  // Static offscreen radar background cache (grid rings + island markers)
  const RADAR_RANGE = WORLD_CONFIG.radarRange;
  const RADAR_RADIUS_RATIO = 0.43;
  let radarBgCanvas = null;
  let radarDpr = 1;

  function renderRadarBackground() {
    if (!radarCanvas) return;
    radarDpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssSize = 120;
    const pxSize = Math.round(cssSize * radarDpr);
    if (radarCanvas.width !== pxSize || radarCanvas.height !== pxSize) {
      radarCanvas.width = pxSize;
      radarCanvas.height = pxSize;
    }

    if (!radarBgCanvas) radarBgCanvas = document.createElement('canvas');
    radarBgCanvas.width = pxSize;
    radarBgCanvas.height = pxSize;
    const bgCtx = radarBgCanvas.getContext('2d');
    bgCtx.setTransform(radarDpr, 0, 0, radarDpr, 0, 0);

    const cx = cssSize / 2;
    const cy = cssSize / 2;
    const pxScale = (cssSize * RADAR_RADIUS_RATIO) / RADAR_RANGE;

    bgCtx.clearRect(0, 0, cssSize, cssSize);
    bgCtx.strokeStyle = 'rgba(56, 189, 248, 0.18)';
    bgCtx.lineWidth = 1;
    [0.35, 0.7, 1].forEach((r) => {
      bgCtx.beginPath();
      bgCtx.arc(cx, cy, cssSize * RADAR_RADIUS_RATIO * r, 0, Math.PI * 2);
      bgCtx.stroke();
    });

    for (const isl of world.islands) {
      const ix = cx + isl.position.x * pxScale;
      const iz = cy + isl.position.z * pxScale;

      bgCtx.beginPath();
      bgCtx.arc(ix, iz, 5, 0, Math.PI * 2);
      bgCtx.fillStyle = isl.accentCss;
      bgCtx.fill();

      bgCtx.fillStyle = '#eaf5fc';
      bgCtx.font = 'bold 9px sans-serif';
      bgCtx.textAlign = 'center';
      bgCtx.fillText(String(Number(isl.number)), ix, iz - 7.5);
    }
  }

  function drawRadar() {
    if (!radarCtx || !radarCanvas || !radarBgCanvas) return;
    const cssSize = 120;
    const cx = cssSize / 2;
    const cy = cssSize / 2;
    const pxScale = (cssSize * RADAR_RADIUS_RATIO) / RADAR_RANGE;

    radarCtx.setTransform(1, 0, 0, 1, 0, 0);
    radarCtx.clearRect(0, 0, radarCanvas.width, radarCanvas.height);
    radarCtx.drawImage(radarBgCanvas, 0, 0);
    radarCtx.setTransform(radarDpr, 0, 0, radarDpr, 0, 0);

    const sx = cx + ship.position.x * pxScale;
    const sz = cy + ship.position.z * pxScale;

    if (targetIsland) {
      const ix = cx + targetIsland.position.x * pxScale;
      const iz = cy + targetIsland.position.z * pxScale;

      // Dashed Log Pose bearing line
      radarCtx.save();
      radarCtx.setLineDash([3, 3]);
      radarCtx.strokeStyle = 'rgba(245, 196, 81, 0.55)';
      radarCtx.lineWidth = 1;
      radarCtx.beginPath();
      radarCtx.moveTo(sx, sz);
      radarCtx.lineTo(ix, iz);
      radarCtx.stroke();
      radarCtx.restore();

      radarCtx.beginPath();
      radarCtx.arc(ix, iz, 9, 0, Math.PI * 2);
      radarCtx.strokeStyle = '#ffd166';
      radarCtx.lineWidth = 1.6;
      radarCtx.stroke();
    }

    // Ship marker
    radarCtx.save();
    radarCtx.translate(sx, sz);
    radarCtx.rotate(Math.atan2(Math.sin(ship.heading), -Math.cos(ship.heading)));
    radarCtx.beginPath();
    radarCtx.moveTo(0, -5.5);
    radarCtx.lineTo(4, 4.5);
    radarCtx.lineTo(-4, 4.5);
    radarCtx.closePath();
    radarCtx.fillStyle = '#ffffff';
    radarCtx.fill();
    radarCtx.restore();
  }

  function openProjectDrawer(island) {
    if (!island) return;
    audio.init();
    inspectingIsland = island;
    targetIsland = island;
    state = 'inspecting';
    ship.sailThrottle = 0;
    ship.speed = 0;

    if (!island.visited) {
      island.visited = true;
      audio.playGate(world.islands.filter((i) => i.visited).length);
    } else {
      audio.playPickup(false);
    }

    const visitedTotal = world.islands.filter((i) => i.visited).length;
    if (visitedTotal === totalIslands && !allDiscoveredCelebrated) {
      allDiscoveredCelebrated = true;
      audio.playVictory();
      showToast(`Grand Line Conquered! All ${totalIslands} Islands Logged!`, 'gold');
    }

    syncIslandBar();
    updateHud(0, true);

    // Populate drawer
    $('proj-badge').textContent = `ISLAND ${island.number} / ${totalIslandsStr} · ${island.category}`;
    $('proj-badge').style.color = island.accentCss;
    $('proj-badge').style.borderColor = island.accentCss;
    $('proj-island-name').textContent = `${island.islandName} · ${island.role} (${island.year})`;
    $('proj-title').textContent = island.title;
    $('proj-tagline').textContent = island.tagline;
    $('proj-desc').textContent = island.description;

    $('proj-highlights').innerHTML = island.highlights.map((h) => `<li>${h}</li>`).join('');
    $('proj-tech').innerHTML = island.tech.map((t) => `<span class="tag">${t}</span>`).join('');

    const liveLink = $('proj-live');
    if (liveLink) {
      if (island.liveUrl && /^https?:\/\//i.test(island.liveUrl)) {
        liveLink.href = island.liveUrl;
        liveLink.style.display = '';
      } else {
        liveLink.style.display = 'none';
      }
    }
    const repoLink = $('proj-repo');
    if (repoLink) {
      if (island.repoUrl && /^https?:\/\//i.test(island.repoUrl)) {
        repoLink.href = island.repoUrl;
        repoLink.style.display = '';
      } else {
        repoLink.style.display = 'none';
      }
    }

    const matchBtn = $('proj-match-mood');
    if (matchBtn) {
      const presetTitle = PRESETS[island.suggestedPreset]?.name || 'Tropical';
      matchBtn.textContent = `🌊 ${presetTitle}`;
      matchBtn.onclick = () => setSeaPreset(island.suggestedPreset);
    }

    dockPromptEl?.classList.add('hidden');
    projectDrawer.classList.remove('hidden');
    projectDrawer.scrollTop = 0;
    $('proj-close')?.focus();
  }

  function closeProjectDrawer() {
    inspectingIsland = null;
    projectDrawer.classList.add('hidden');
    if (state === 'inspecting') state = 'playing';
  }

  function sailAndInspectIsland(id) {
    const isl = world.getIslandById(id);
    if (!isl) return;
    audio.init();
    if (state === 'title') {
      titleOverlay.classList.add('hidden');
      hudRoot.classList.remove('hidden');
    }
    pauseOverlay.classList.add('hidden');
    aboutModal.classList.add('hidden');

    // Anchor ship cleanly in the island's harbor ring facing the pier
    ship.reset(isl.dockX, isl.dockZ, isl.dockHeading);
    ship.sailThrottle = 0;
    ship.speed = 0;
    openProjectDrawer(isl);
  }

  function startSailing() {
    audio.init();
    titleOverlay.classList.add('hidden');
    pauseOverlay.classList.add('hidden');
    projectDrawer.classList.add('hidden');
    aboutModal.classList.add('hidden');
    hudRoot.classList.remove('hidden');
    state = 'playing';
    updateHud(0, true);
    showToast(`Set sail for Island ${targetIsland.number}: ${targetIsland.shortName}`, 'gold');
  }

  function togglePause() {
    if (state === 'inspecting') {
      closeProjectDrawer();
    }
    if (state === 'playing') {
      state = 'paused';
      pauseOverlay.classList.remove('hidden');
      $('btn-resume')?.focus();
    } else if (state === 'paused') {
      state = 'playing';
      pauseOverlay.classList.add('hidden');
    }
  }

  function returnToTitle() {
    inspectingIsland = null;
    projectDrawer.classList.add('hidden');
    pauseOverlay.classList.add('hidden');
    hudRoot.classList.add('hidden');
    titleOverlay.classList.remove('hidden');
    state = 'title';
  }

  // Button listeners
  $('btn-start-sail')?.addEventListener('click', startSailing);
  $('btn-browse-projects')?.addEventListener('click', () => sailAndInspectIsland(PROJECT_ISLANDS[0].id));
  $('btn-about')?.addEventListener('click', () => {
    aboutModal?.classList.remove('hidden');
    $('btn-about-close')?.focus();
  });
  $('btn-about-hud')?.addEventListener('click', () => {
    aboutModal?.classList.remove('hidden');
    $('btn-about-close')?.focus();
  });
  $('btn-about-close')?.addEventListener('click', () => aboutModal?.classList.add('hidden'));

  // Backdrop click to close/resume modals
  aboutModal?.addEventListener('click', (e) => {
    if (e.target === aboutModal) aboutModal.classList.add('hidden');
  });
  pauseOverlay?.addEventListener('click', (e) => {
    if (e.target === pauseOverlay && state === 'paused') togglePause();
  });

  $('btn-resume')?.addEventListener('click', togglePause);
  $('btn-reset-ship')?.addEventListener('click', () => {
    ship.reset(spawnX, spawnZ, spawnHeading);
    togglePause();
    updateHud(0, true);
    showToast('Returned to Central Bay', 'info');
  });
  $('btn-quit-pause')?.addEventListener('click', returnToTitle);
  $('btn-pause')?.addEventListener('click', togglePause);

  $('proj-close')?.addEventListener('click', closeProjectDrawer);
  $('proj-next')?.addEventListener('click', () => {
    const idx = world.islands.findIndex((i) => i.id === inspectingIsland?.id);
    const next = world.islands[(idx + 1) % world.islands.length];
    sailAndInspectIsland(next.id);
  });
  $('proj-prev')?.addEventListener('click', () => {
    const idx = world.islands.findIndex((i) => i.id === inspectingIsland?.id);
    const prev = world.islands[(idx - 1 + world.islands.length) % world.islands.length];
    sailAndInspectIsland(prev.id);
  });

  dockPromptBtn?.addEventListener('click', () => {
    if (nearbyDockIsland) openProjectDrawer(nearbyDockIsland);
  });

  const updateCamBtnLabel = () => {
    if (!camBtn) return;
    const lblSpan = camBtn.querySelector('.btn-lbl');
    if (lblSpan) lblSpan.textContent = gameCam.label;
    else camBtn.textContent = `📷 ${gameCam.label}`;
  };

  const updateMuteBtnLabel = (muted) => {
    if (!muteBtn) return;
    const lblSpan = muteBtn.querySelector('.btn-lbl');
    if (lblSpan) {
      muteBtn.firstChild.textContent = muted ? '🔇 ' : '🔊 ';
      lblSpan.textContent = muted ? 'Muted' : 'Sound';
    } else {
      muteBtn.textContent = muted ? '🔇 Muted' : '🔊 Sound';
    }
  };

  camBtn?.addEventListener('click', () => {
    gameCam.cycleMode();
    updateCamBtnLabel();
  });

  muteBtn?.addEventListener('click', () => {
    audio.init();
    const muted = audio.toggleMute();
    updateMuteBtnLabel(muted);
  });

  // Radar click -> set target waypoint
  radarCanvas?.addEventListener('click', (e) => {
    const rect = radarCanvas.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const scale = RADAR_RANGE / (rect.width * RADAR_RADIUS_RATIO);
    const wx = cx * scale;
    const wz = cy * scale;
    let closest = null;
    let bestD = Infinity;
    for (const isl of world.islands) {
      const d = Math.hypot(wx - isl.position.x, wz - isl.position.z);
      if (d < bestD) {
        bestD = d;
        closest = isl;
      }
    }
    if (closest) {
      targetIsland = closest;
      syncIslandBar();
      updateHud(0, true);
      showToast(`Log Pose locked on ${closest.shortName}`, 'info');
    }
  });

  // Keyboard
  const keyMap = {
    KeyW: 'forward',
    ArrowUp: 'forward',
    KeyS: 'backward',
    ArrowDown: 'backward',
    KeyA: 'left',
    ArrowLeft: 'left',
    KeyD: 'right',
    ArrowRight: 'right',
    Space: 'boost',
  };

  let wasBoosting = false;
  const onKeyDown = (e) => {
    if (state === 'inspecting' && (e.code === 'ArrowRight' || e.code === 'ArrowLeft')) {
      e.preventDefault();
      const idx = world.islands.findIndex((i) => i.id === inspectingIsland?.id);
      const delta = e.code === 'ArrowRight' ? 1 : -1;
      const target = world.islands[(idx + delta + world.islands.length) % world.islands.length];
      sailAndInspectIsland(target.id);
      return;
    }

    if (keyMap[e.code]) {
      if (state === 'playing') e.preventDefault();
      input[keyMap[e.code]] = true;
    } else if (e.code === 'KeyE' && state === 'playing' && nearbyDockIsland) {
      openProjectDrawer(nearbyDockIsland);
    } else if (e.code === 'KeyC' && state === 'playing') {
      gameCam.cycleMode();
      updateCamBtnLabel();
    } else if (e.code === 'KeyM') {
      audio.init();
      const muted = audio.toggleMute();
      updateMuteBtnLabel(muted);
    } else if (e.code === 'Escape') {
      if (!aboutModal.classList.contains('hidden')) aboutModal.classList.add('hidden');
      else if (state === 'inspecting') closeProjectDrawer();
      else if (state === 'playing' || state === 'paused') togglePause();
    } else if (e.code.startsWith('Digit') && state !== 'title') {
      const idx = Number(e.code.slice(5)) - 1;
      if (idx >= 0 && idx < world.islands.length) {
        targetIsland = world.islands[idx];
        syncIslandBar();
        updateHud(0, true);
        showToast(`Waypoint: ${targetIsland.number} · ${targetIsland.shortName}`, 'info');
      }
    }
  };

  const onKeyUp = (e) => {
    if (keyMap[e.code]) input[keyMap[e.code]] = false;
  };

  const onBlur = () => {
    input.forward = input.backward = input.left = input.right = input.boost = false;
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  // Touch controls
  const touchCleanups = [];
  document.querySelectorAll('[data-ctrl]').forEach((btn) => {
    const ctrl = btn.dataset.ctrl;
    const setDown = (val) => (e) => {
      e.preventDefault();
      input[ctrl] = val;
      btn.classList.toggle('pressed', val);
    };
    const downFn = setDown(true);
    const upFn = setDown(false);
    btn.addEventListener('pointerdown', downFn);
    btn.addEventListener('pointerup', upFn);
    btn.addEventListener('pointerleave', upFn);
    btn.addEventListener('pointercancel', upFn);
    touchCleanups.push(() => {
      btn.removeEventListener('pointerdown', downFn);
      btn.removeEventListener('pointerup', upFn);
      btn.removeEventListener('pointerleave', upFn);
      btn.removeEventListener('pointercancel', upFn);
    });
  });

  applyPresetLook();
  buildOptionBars();
  renderRadarBackground();

  const onResize = () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderRadarBackground();
  };
  window.addEventListener('resize', onResize);

  // Cached HUD state so we avoid redundant DOM mutations every frame
  const _hudCache = {
    knots: '',
    sail: '',
    windEff: '',
    boostW: '',
    stars: '',
    heading: '',
    targetDist: '',
    compDeg: -999,
    windDeg: -999,
    dockId: null,
  };
  let hudAccum = 0;
  let radarAccum = 0;

  function updateHud(dt, force = false) {
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0 && toastEl) toastEl.classList.remove('show');
    }

    hudAccum += dt;
    radarAccum += dt;
    if (!force && hudAccum < 0.05) return; // ~20 Hz HUD DOM update
    hudAccum = 0;

    const knotsStr = ship.knots.toFixed(1);
    if (knotsStr !== _hudCache.knots) {
      _hudCache.knots = knotsStr;
      knotsEl.textContent = knotsStr;
    }

    const sailStr = ship.sailLabel;
    if (sailStr !== _hudCache.sail) {
      _hudCache.sail = sailStr;
      sailEl.textContent = sailStr;
    }

    const windEffStr = `${Math.round(ship.windEfficiency * 100)}%`;
    if (windEffStr !== _hudCache.windEff) {
      _hudCache.windEff = windEffStr;
      windEffEl.textContent = windEffStr;
    }

    const boostW = `${Math.round(ship.boostEnergy * 100)}%`;
    if (boostW !== _hudCache.boostW) {
      _hudCache.boostW = boostW;
      boostFillEl.style.width = boostW;
    }

    const starsStr = `${starsCollected} / ${world.stars.length}`;
    if (starsCountEl && starsStr !== _hudCache.stars) {
      _hudCache.stars = starsStr;
      starsCountEl.textContent = starsStr;
    }

    const headingDeg = Math.round(((180 - (ship.heading * 180) / Math.PI) % 360 + 360) % 360) % 360;
    const cardinals = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const card = cardinals[Math.round(headingDeg / 45) % 8];
    const headingStr = `${card} ${String(headingDeg).padStart(3, '0')}°`;
    if (headingStr !== _hudCache.heading) {
      _hudCache.heading = headingStr;
      headingTextEl.textContent = headingStr;
    }

    if (targetIsland) {
      const dx = targetIsland.dockX - ship.position.x;
      const dz = targetIsland.dockZ - ship.position.z;
      const dist = Math.hypot(dx, dz);
      const distStr = `${targetIsland.shortName} · ${Math.round(dist)} m`;
      if (distStr !== _hudCache.targetDist) {
        _hudCache.targetDist = distStr;
        targetDistEl.textContent = distStr;
      }
      const targetAngle = Math.atan2(dx, dz);
      const relDeg = Math.round(((ship.heading - targetAngle) * 180) / Math.PI);
      if (relDeg !== _hudCache.compDeg) {
        _hudCache.compDeg = relDeg;
        compassArrowEl.style.transform = `rotate(${relDeg}deg)`;
      }
    }

    const windDir = water.config?.ocean?.cascades?.[0]?.windDir ?? 0.35;
    const windAngle = Math.atan2(Math.cos(windDir), Math.sin(windDir));
    const windDeg = Math.round(((ship.heading - windAngle) * 180) / Math.PI);
    if (windDeg !== _hudCache.windDeg) {
      _hudCache.windDeg = windDeg;
      windArrowEl.style.transform = `rotate(${windDeg}deg)`;
    }

    const dockId = nearbyDockIsland && state === 'playing' ? nearbyDockIsland.id : null;
    if (dockId !== _hudCache.dockId) {
      _hudCache.dockId = dockId;
      if (dockId) {
        dockPromptEl.classList.remove('hidden');
        dockPromptNameEl.textContent = `${nearbyDockIsland.number} · ${nearbyDockIsland.title}`;
      } else {
        dockPromptEl.classList.add('hidden');
      }
    }

    if (force || radarAccum >= 0.08) {
      radarAccum = 0;
      drawRadar();
    }
  }

  const clock = new Clock();
  let frames = 0;
  let fpsTime = 0;

  function animate() {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.getElapsedTime();

    water.update(t, camera);

    if (state === 'playing') {
      ship.update(dt, water, input, true);
      if (ship.isBoosting && !wasBoosting) audio.playBoost();
      wasBoosting = ship.isBoosting;

      const res = world.update(dt, t, ship, true);
      nearbyDockIsland = res.nearestDockIsland;

      if (res.starCollected) {
        starsCollected++;
        ship.boostEnergy = Math.min(1, ship.boostEnergy + 0.35);
        audio.playPickup(false);
        showToast(`Beli Chest Salvaged (${starsCollected}/${world.stars.length})`, 'gold');
      }

      if (res.bumped) {
        gameCam.addShake(0.9);
        audio.playImpact();
        showToast('Shallow Reef — Helm Pushed Clear', 'info');
      }

      audio.updateSailing(Math.abs(ship.speed) / ship.maxSpeed, Math.abs(ship.pitch) * 2.0);
      gameCam.update(dt, ship, water, false, null);
      updateHud(dt);
    } else if (state === 'inspecting') {
      ship.update(dt, water, input, false);
      world.update(dt, t, ship, false);
      audio.updateSailing(0, 0.15);
      gameCam.update(dt, ship, water, false, inspectingIsland);
    } else {
      ship.update(dt, water, input, false);
      world.update(dt, t, ship, false);
      audio.updateSailing(0, 0.15);
      gameCam.update(dt, ship, water, state === 'title', null);
    }

    if (water.submerged !== lastSubmerged) {
      lastSubmerged = water.submerged;
      const cfg = water.config;
      if (water.submerged) {
        scene.fog = new FogExp2(cfg.fog.color, cfg.fog.density);
        if (scene.background instanceof Color) scene.background.set(cfg.fog.color);
        else scene.background = new Color(cfg.fog.color);
        water.sky.visible = false;
      } else {
        scene.fog = new FogExp2(cfg.sky.horizonColor, 0.00018);
        if (scene.background instanceof Color) scene.background.set(cfg.sky.horizonColor);
        else scene.background = new Color(cfg.sky.horizonColor);
        water.sky.visible = true;
      }
    }

    updateIslandAtmosphere();
    renderer.render(scene, camera);

    frames++;
    fpsTime += dt;
    if (fpsTime >= 0.5) {
      const fps = frames / fpsTime;
      fpsEl.textContent = `${Math.round(fps)} fps`;
      frames = 0;
      fpsTime = 0;

      if (qualityCooldown > 0) qualityCooldown -= 0.5;
      if (autoQuality && state === 'playing' && qualityCooldown <= 0) {
        slowStreak = fps < 42 ? slowStreak + 1 : 0;
        const idx = QUALITY_NAMES.indexOf(water.quality);
        if (slowStreak >= 2) {
          if (idx > 0) {
            const nextQ = QUALITY_NAMES[idx - 1];
            setQualityLevel(nextQ, false);
            showToast(`Auto-tuned quality to ${nextQ.toUpperCase()} for smoother FPS`, 'info');
            slowStreak = 0;
            qualityCooldown = 3.0;
          } else if (maxPixelRatio > 0.85) {
            maxPixelRatio = 0.85;
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxPixelRatio));
            slowStreak = 0;
            qualityCooldown = 4.0;
          }
        }
      }
    }
  }

  // Deep-link support (?island=arlong-park or #arlong-park)
  const requestedIsland = urlParams.get('island') || location.hash.replace(/^#/, '');
  if (requestedIsland && world.getIslandById(requestedIsland)) {
    sailAndInspectIsland(requestedIsland);
  }

  if (statusEl) {
    statusEl.classList.add('fade-out');
    setTimeout(() => {
      statusEl.style.display = 'none';
    }, 320);
  }
  renderer.setAnimationLoop(animate);

  function dispose() {
    renderer.setAnimationLoop(null);
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onBlur);
    window.removeEventListener('resize', onResize);
    for (const fn of touchCleanups) fn();
    gameCam.dispose();
    audio.dispose();
    ship.dispose();
    world.dispose();
    water.dispose();
    renderer.dispose();
    if (renderer.domElement?.parentNode) {
      renderer.domElement.parentNode.removeChild(renderer.domElement);
    }
  }

  const handle = { renderer, scene, camera, water, world, ship, gameCam, audio, sailAndInspectIsland, dispose };
  window.__portfolio = handle;
  return handle;
}
