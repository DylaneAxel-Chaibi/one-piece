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
import { PORTFOLIO_OWNER, PROJECT_ISLANDS } from './projects.js';

export async function startGame({ shipUrls = ['./public/ship.glb', '../public/ship.glb', '../../public/ship.glb'] } = {}) {
  const $ = (id) => document.getElementById(id);

  const appEl = $('app');
  const statusEl = $('status');
  const statusTextEl = $('status-text');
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
  const islandDockBar = $('island-dock-bar');

  // Populate Owner Portfolio Info
  $('owner-brand').textContent = PORTFOLIO_OWNER.brand;
  $('owner-name').textContent = PORTFOLIO_OWNER.name;
  $('owner-epithet').textContent = PORTFOLIO_OWNER.epithet;
  $('owner-role').textContent = PORTFOLIO_OWNER.role;
  $('owner-headline').textContent = PORTFOLIO_OWNER.headline;
  $('about-name').textContent = PORTFOLIO_OWNER.name;
  $('about-epithet').textContent = PORTFOLIO_OWNER.epithet;
  $('about-role').textContent = PORTFOLIO_OWNER.role;
  $('about-bio').textContent = PORTFOLIO_OWNER.bio;

  const skillsWrap = $('about-skills');
  if (skillsWrap) {
    skillsWrap.innerHTML = PORTFOLIO_OWNER.skills.map((s) => `<span class="tag">${s}</span>`).join('');
  }
  const linksWrap = $('about-links');
  if (linksWrap) {
    linksWrap.innerHTML = PORTFOLIO_OWNER.links
      .map((l) => `<a class="btn btn-ghost" href="${l.url}" target="_blank" rel="noopener">${l.label} ↗</a>`)
      .join('');
  }

  // Renderer
  const renderer = new WebGPURenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.25));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  appEl.appendChild(renderer.domElement);

  try {
    await renderer.init();
  } catch (err) {
    statusTextEl.textContent = 'WebGPU/WebGL2 init failed: ' + err.message;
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

  const urlPreset = new URLSearchParams(location.search).get('preset');
  const startPreset = urlPreset && PRESETS[urlPreset] ? urlPreset : 'tropical';
  const startQuality = isWebGPU ? 'medium' : 'low';

  const water = new Water({ preset: startPreset, quality: startQuality, extent: 8000 });
  scene.add(water.object);

  const world = new GameWorld(scene, water);
  const ship = new ShipController(scene);
  const gameCam = new GameCamera(camera, renderer.domElement);
  const audio = new GameAudio();

  statusTextEl.textContent = 'Rigging Going Merry & charting the Grand Line…';
  await ship.load(shipUrls, (evt) => {
    if (evt.total > 0) {
      const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
      statusTextEl.textContent = `Rigging vessel (${pct}%)…`;
    }
  });
  statusTextEl.textContent = 'Loading Grand Line islands…';
  await world.ready();

  // Spawn at center bay facing Island 1
  const firstIsland = world.islands[0];
  const spawnX = 0;
  const spawnZ = 20;
  const spawnHeading = Math.atan2(firstIsland.dockX - spawnX, firstIsland.dockZ - spawnZ);
  ship.reset(spawnX, spawnZ, spawnHeading);

  let state = 'title'; // 'title' | 'playing' | 'paused' | 'inspecting'
  let currentPreset = startPreset;
  let autoQuality = true;
  let slowStreak = 0;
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

  const _baseFogColor = new Color();
  const _baseSunColor = new Color();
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
      scene.background = new Color(cfg.sky.horizonColor);
      scene.fog = new FogExp2(cfg.sky.horizonColor, 0.00018);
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
    for (const isl of world.islands) {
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
      _targetFogColor.copy(_baseFogColor).lerp(new Color(atmo.fogColor), blend * 0.72);
      _targetSunColor.copy(_baseSunColor).lerp(new Color(atmo.sunColor), blend * 0.75);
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
      b.classList.toggle('active', b.dataset.preset === name);
    });
  }

  function setQualityLevel(name, manual = true) {
    if (manual) autoQuality = false;
    water.setQuality(name);
    world.rebuildBuoyancy();
    document.querySelectorAll('[data-quality]').forEach((b) => {
      b.classList.toggle('active', b.dataset.quality === name);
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
      btn.title = `Sail & Dock at ${isl.title}`;
      btn.addEventListener('click', () => sailAndInspectIsland(isl.id));
      islandDockBar.appendChild(btn);
    });

    const visitedCount = world.islands.filter((i) => i.visited).length;
    if (visitedCountEl) visitedCountEl.textContent = `${visitedCount} / ${world.islands.length}`;
  }

  function buildOptionBars() {
    [presetBar, titlePresetBar].forEach((bar) => {
      if (!bar) return;
      bar.innerHTML = '';
      for (const name of PRESET_NAMES) {
        const btn = document.createElement('button');
        btn.textContent = PRESETS[name].name;
        btn.dataset.preset = name;
        if (name === currentPreset) btn.classList.add('active');
        btn.addEventListener('click', () => setSeaPreset(name));
        bar.appendChild(btn);
      }
    });

    if (qualityBar) {
      qualityBar.innerHTML = '<span class="lbl">Quality</span>';
      for (const name of QUALITY_NAMES) {
        const btn = document.createElement('button');
        btn.textContent = name[0].toUpperCase() + name.slice(1);
        btn.dataset.quality = name;
        if (name === water.quality) btn.classList.add('active');
        btn.addEventListener('click', () => setQualityLevel(name, true));
        qualityBar.appendChild(btn);
      }
    }

    syncIslandBar();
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
    if (visitedTotal === world.islands.length && !allDiscoveredCelebrated) {
      allDiscoveredCelebrated = true;
      audio.playVictory();
      showToast('Grand Line Conquered! All 5 Islands Logged!', 'gold');
    }

    syncIslandBar();

    // Populate drawer
    $('proj-badge').textContent = `ISLAND ${island.number} / 05 · ${island.category}`;
    $('proj-badge').style.color = island.accentCss;
    $('proj-badge').style.borderColor = island.accentCss;
    $('proj-island-name').textContent = `${island.islandName} · ${island.role} (${island.year})`;
    $('proj-title').textContent = island.title;
    $('proj-tagline').textContent = island.tagline;
    $('proj-desc').textContent = island.description;

    $('proj-highlights').innerHTML = island.highlights.map((h) => `<li>${h}</li>`).join('');
    $('proj-tech').innerHTML = island.tech.map((t) => `<span class="tag">${t}</span>`).join('');

    const liveLink = $('proj-live');
    if (island.liveUrl && island.liveUrl !== '#') {
      liveLink.href = island.liveUrl;
      liveLink.style.display = '';
    } else {
      liveLink.style.display = 'none';
    }
    const repoLink = $('proj-repo');
    repoLink.href = island.repoUrl || '#';

    const matchBtn = $('proj-match-mood');
    if (matchBtn) {
      const presetTitle = PRESETS[island.suggestedPreset]?.name || 'Tropical';
      matchBtn.textContent = `🌊 Set ${presetTitle} Sea`;
      matchBtn.onclick = () => setSeaPreset(island.suggestedPreset);
    }

    dockPromptEl?.classList.add('hidden');
    projectDrawer.classList.remove('hidden');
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
    showToast(`Set sail for Island ${targetIsland.number}: ${targetIsland.shortName}`, 'gold');
  }

  function togglePause() {
    if (state === 'playing') {
      state = 'paused';
      pauseOverlay.classList.remove('hidden');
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

  // Buttons
  $('btn-start-sail')?.addEventListener('click', startSailing);
  $('btn-browse-projects')?.addEventListener('click', () => sailAndInspectIsland(PROJECT_ISLANDS[0].id));
  $('btn-about')?.addEventListener('click', () => aboutModal?.classList.remove('hidden'));
  $('btn-about-hud')?.addEventListener('click', () => aboutModal?.classList.remove('hidden'));
  $('btn-about-close')?.addEventListener('click', () => aboutModal?.classList.add('hidden'));

  $('btn-resume')?.addEventListener('click', togglePause);
  $('btn-reset-ship')?.addEventListener('click', () => {
    ship.reset(spawnX, spawnZ, spawnHeading);
    togglePause();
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

  camBtn?.addEventListener('click', () => {
    gameCam.cycleMode();
    camBtn.textContent = `📷 ${gameCam.label}`;
  });

  muteBtn?.addEventListener('click', () => {
    audio.init();
    const muted = audio.toggleMute();
    muteBtn.textContent = muted ? '🔇 Muted' : '🔊 Sound';
  });

  // Radar click -> set target waypoint
  radarCanvas?.addEventListener('click', (e) => {
    const rect = radarCanvas.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const scale = 520 / (rect.width * 0.44);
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
  window.addEventListener('keydown', (e) => {
    if (keyMap[e.code]) {
      if (state === 'playing') e.preventDefault();
      input[keyMap[e.code]] = true;
    } else if (e.code === 'KeyE' && state === 'playing' && nearbyDockIsland) {
      openProjectDrawer(nearbyDockIsland);
    } else if (e.code === 'KeyC' && state === 'playing') {
      gameCam.cycleMode();
      if (camBtn) camBtn.textContent = `📷 ${gameCam.label}`;
    } else if (e.code === 'KeyM') {
      audio.init();
      const muted = audio.toggleMute();
      if (muteBtn) muteBtn.textContent = muted ? '🔇 Muted' : '🔊 Sound';
    } else if (e.code === 'Escape') {
      if (state === 'inspecting') closeProjectDrawer();
      else if (!aboutModal.classList.contains('hidden')) aboutModal.classList.add('hidden');
      else if (state === 'playing' || state === 'paused') togglePause();
    } else if (e.code >= 'Digit1' && e.code <= 'Digit5' && state !== 'title') {
      const idx = Number(e.code.replace('Digit', '')) - 1;
      if (world.islands[idx]) {
        targetIsland = world.islands[idx];
        syncIslandBar();
        showToast(`Waypoint: ${targetIsland.number} · ${targetIsland.shortName}`, 'info');
      }
    }
  });

  window.addEventListener('keyup', (e) => {
    if (keyMap[e.code]) input[keyMap[e.code]] = false;
  });

  // Touch controls
  document.querySelectorAll('[data-ctrl]').forEach((btn) => {
    const ctrl = btn.dataset.ctrl;
    const setDown = (val) => (e) => {
      e.preventDefault();
      input[ctrl] = val;
      btn.classList.toggle('pressed', val);
    };
    btn.addEventListener('pointerdown', setDown(true));
    btn.addEventListener('pointerup', setDown(false));
    btn.addEventListener('pointerleave', setDown(false));
    btn.addEventListener('pointercancel', setDown(false));
  });

  applyPresetLook();
  buildOptionBars();

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  function drawRadar() {
    if (!radarCtx || !radarCanvas) return;
    const w = radarCanvas.width;
    const h = radarCanvas.height;
    const cx = w / 2;
    const cy = h / 2;
    const maxRange = 520;
    const pxScale = (w * 0.43) / maxRange;

    radarCtx.clearRect(0, 0, w, h);

    // Grid rings
    radarCtx.strokeStyle = 'rgba(69, 208, 221, 0.16)';
    radarCtx.lineWidth = 1;
    [0.35, 0.7, 1].forEach((r) => {
      radarCtx.beginPath();
      radarCtx.arc(cx, cy, w * 0.43 * r, 0, Math.PI * 2);
      radarCtx.stroke();
    });

    // Islands
    for (const isl of world.islands) {
      const ix = cx + isl.position.x * pxScale;
      const iz = cy + isl.position.z * pxScale;
      const isTarget = targetIsland?.id === isl.id;

      if (isTarget) {
        radarCtx.beginPath();
        radarCtx.arc(ix, iz, 10, 0, Math.PI * 2);
        radarCtx.strokeStyle = '#ffd166';
        radarCtx.lineWidth = 1.6;
        radarCtx.stroke();
      }

      radarCtx.beginPath();
      radarCtx.arc(ix, iz, 5.5, 0, Math.PI * 2);
      radarCtx.fillStyle = isl.accentCss;
      radarCtx.fill();

      radarCtx.fillStyle = '#eaf5fc';
      radarCtx.font = 'bold 9px sans-serif';
      radarCtx.textAlign = 'center';
      radarCtx.fillText(isl.number.replace('0', ''), ix, iz - 8);
    }

    // Ship triangle
    const sx = cx + ship.position.x * pxScale;
    const sz = cy + ship.position.z * pxScale;
    radarCtx.save();
    radarCtx.translate(sx, sz);
    // In canvas (+X right, +Y down), ship forward (sin(h), cos(h)) rotates from -Y (up)
    radarCtx.rotate(Math.atan2(Math.sin(ship.heading), -Math.cos(ship.heading)));
    radarCtx.beginPath();
    radarCtx.moveTo(0, -6);
    radarCtx.lineTo(4.5, 5);
    radarCtx.lineTo(-4.5, 5);
    radarCtx.closePath();
    radarCtx.fillStyle = '#ffffff';
    radarCtx.fill();
    radarCtx.restore();
  }

  function updateHud(dt) {
    if (toastTimer > 0) {
      toastTimer -= dt;
      if (toastTimer <= 0 && toastEl) toastEl.classList.remove('show');
    }

    const kts = ship.knots;
    knotsEl.textContent = kts.toFixed(1);
    sailEl.textContent = ship.sailLabel;
    windEffEl.textContent = `${Math.round(ship.windEfficiency * 100)}%`;
    boostFillEl.style.width = `${Math.round(ship.boostEnergy * 100)}%`;
    if (starsCountEl) starsCountEl.textContent = `${starsCollected} / ${world.stars.length}`;

    // Compass heading (0° = North / -Z)
    const headingDeg = Math.round(((180 - (ship.heading * 180) / Math.PI) % 360 + 360) % 360) % 360;
    const cardinals = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const card = cardinals[Math.round(headingDeg / 45) % 8];
    headingTextEl.textContent = `${card} ${String(headingDeg).padStart(3, '0')}°`;

    if (targetIsland) {
      const dx = targetIsland.dockX - ship.position.x;
      const dz = targetIsland.dockZ - ship.position.z;
      const dist = Math.hypot(dx, dz);
      targetDistEl.textContent = `${targetIsland.shortName} · ${Math.round(dist)} m`;
      const targetAngle = Math.atan2(dx, dz);
      const relAngle = ship.heading - targetAngle;
      compassArrowEl.style.transform = `rotate(${(relAngle * 180) / Math.PI}deg)`;
    }

    const windDir = water.config?.ocean?.cascades?.[0]?.windDir ?? 0.35;
    const windAngle = Math.atan2(Math.cos(windDir), Math.sin(windDir));
    const relWind = ship.heading - windAngle;
    windArrowEl.style.transform = `rotate(${(relWind * 180) / Math.PI}deg)`;

    // Harbor docking prompt
    if (nearbyDockIsland && state === 'playing') {
      dockPromptEl.classList.remove('hidden');
      dockPromptNameEl.textContent = `${nearbyDockIsland.number} · ${nearbyDockIsland.title}`;
    } else {
      dockPromptEl.classList.add('hidden');
    }

    drawRadar();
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

      const res = world.update(dt, t, ship);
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
      world.update(dt, t, ship);
      audio.updateSailing(0, 0.15);
      gameCam.update(dt, ship, water, false, inspectingIsland);
    } else {
      ship.update(dt, water, input, false);
      world.update(dt, t, ship);
      audio.updateSailing(0, 0.15);
      gameCam.update(dt, ship, water, state === 'title', null);
    }

    if (water.submerged !== lastSubmerged) {
      lastSubmerged = water.submerged;
      const cfg = water.config;
      if (water.submerged) {
        scene.fog = new FogExp2(cfg.fog.color, cfg.fog.density);
        scene.background = new Color(cfg.fog.color);
        water.sky.visible = false;
      } else {
        scene.fog = new FogExp2(cfg.sky.horizonColor, 0.00018);
        scene.background = new Color(cfg.sky.horizonColor);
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

      if (autoQuality) {
        slowStreak = fps < 36 ? slowStreak + 1 : 0;
        const idx = QUALITY_NAMES.indexOf(water.quality);
        if (slowStreak >= 2 && idx > 0) {
          setQualityLevel(QUALITY_NAMES[idx - 1], false);
          slowStreak = 0;
        }
      }
    }
  }

  statusEl.style.display = 'none';
  renderer.setAnimationLoop(animate);
  window.__portfolio = { renderer, scene, camera, water, world, ship, gameCam, sailAndInspectIsland };
}
