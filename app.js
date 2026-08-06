/* =========================================================================
   QNET — Quantum Internet Visualizer
   app.js — Three.js globe, network simulation, HUD, attack/defense logic
   No build step. No backend. Pure ES6 + Three.js r128 (CDN).
   ========================================================================= */

'use strict';

/* ======================================================================
   0. CONSTANTS & GLOBAL STATE
   ====================================================================== */

const COLORS = {
  cyan:    0x00f3ff,
  magenta: 0xff007f,
  green:   0x00ff66,
  yellow:  0xffbe0d,
  red:     0xff2b4c,
  white:   0xeafcff,
};

const GLOBE_RADIUS = 100;

const STATE = {
  simSpeed: 1.0,
  showEntanglement: true,
  showPackets: true,
  autoRotate: true,
  selectedNode: null,
  focusTarget: null,       // Vector3 the camera is easing toward
  isFocusing: false,
  tick: 0,
  clock: null,
  lastFrameTime: performance.now(),
  fps: 60,
  threatLevel: 'NOMINAL',  // NOMINAL | ELEVATED | CRITICAL
  aiActive: false,
  attackInProgress: false,
  bandwidthHistory: [],
};

/* ======================================================================
   1. NODE / NETWORK DATA
   ====================================================================== */

// status: 'online' | 'congested' | 'attacked' | 'entangled'
const NODES_RAW = [
  { id: 'tyo', name: 'Tokyo',      lat: 35.68,  lon: 139.69, status: 'entangled' },
  { id: 'lon', name: 'London',     lat: 51.50,  lon: -0.12,  status: 'entangled' },
  { id: 'nyc', name: 'New York',   lat: 40.71,  lon: -74.00, status: 'online'    },
  { id: 'syd', name: 'Sydney',     lat: -33.87, lon: 151.21, status: 'online'    },
  { id: 'fra', name: 'Frankfurt',  lat: 50.11,  lon: 8.68,   status: 'congested' },
  { id: 'sao', name: 'São Paulo',  lat: -23.55, lon: -46.63, status: 'entangled' },
  { id: 'sin', name: 'Singapore',  lat: 1.35,   lon: 103.82, status: 'online'    },
  { id: 'mum', name: 'Mumbai',     lat: 19.08,  lon: 72.88,  status: 'congested' },
];

// Standard packet-routing edges (mesh topology, not exhaustive)
const EDGES = [
  ['tyo', 'sin'], ['sin', 'mum'], ['mum', 'fra'], ['fra', 'lon'],
  ['lon', 'nyc'], ['nyc', 'sao'], ['sao', 'syd'], ['syd', 'tyo'],
  ['fra', 'nyc'], ['sin', 'syd'], ['lon', 'fra'],
];

// Quantum entanglement pairs — synchronized instant-state links
const ENTANGLED_PAIRS = [
  ['tyo', 'lon'],
  ['nyc', 'syd'],
  ['fra', 'sao'],
];

function randRange(min, max) { return Math.random() * (max - min) + min; }
function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

/* Generate synthetic telemetry per node */
function makeTelemetry(status) {
  const base = {
    online:     { latency: [8, 40],   traffic: [15, 45], fidelity: [0, 0],     health: [88, 100] },
    congested:  { latency: [60, 140], traffic: [70, 95], fidelity: [0, 0],     health: [55, 80]  },
    attacked:   { latency: [180, 400],traffic: [90, 100],fidelity: [0, 0],     health: [10, 35]  },
    entangled:  { latency: [4, 18],   traffic: [20, 50], fidelity: [96, 99.9], health: [90, 100] },
  }[status];
  return {
    latency: randRange(...base.latency),
    traffic: randRange(...base.traffic),
    fidelity: status === 'entangled' ? randRange(...base.fidelity) : null,
    health: randRange(...base.health),
    encryption: 'QKD-AES-256',
  };
}

const NODES = NODES_RAW.map(n => ({
  ...n,
  originalStatus: n.status,
  telemetry: makeTelemetry(n.status),
  mesh: null,
  ring: null,
  glow: null,
}));

function nodeById(id) { return NODES.find(n => n.id === id); }

/* ======================================================================
   2. THREE.JS SCENE SETUP
   ====================================================================== */

const canvas = document.getElementById('globe-canvas');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 3000);
camera.position.set(0, 90, 340);

const controls = new THREE.OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 160;
controls.maxDistance = 700;
controls.rotateSpeed = 0.45;
controls.zoomSpeed = 0.7;
controls.autoRotate = true;
controls.autoRotateSpeed = 0.55;

// Lighting
scene.add(new THREE.AmbientLight(0x224466, 1.4));
const keyLight = new THREE.DirectionalLight(0x66ddff, 1.1);
keyLight.position.set(200, 150, 250);
scene.add(keyLight);
const rimLight = new THREE.PointLight(0xff007f, 0.6, 900);
rimLight.position.set(-300, -100, -200);
scene.add(rimLight);

/* ----------------------------------------------------------------------
   2.1 Starfield backdrop
---------------------------------------------------------------------- */
(function buildStarfield() {
  const starCount = 2200;
  const positions = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const r = randRange(600, 1400);
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(randRange(-1, 1));
    positions[i * 3]     = r * Math.sin(phi) * Math.cos(theta);
    positions[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
    positions[i * 3 + 2] = r * Math.cos(phi);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({ color: 0x88ccff, size: 1.1, transparent: true, opacity: 0.7 });
  scene.add(new THREE.Points(geo, mat));
})();

/* ----------------------------------------------------------------------
   2.2 Lat/Lon helper
---------------------------------------------------------------------- */
function latLonToVector3(lat, lon, radius) {
  const phi = (90 - lat) * (Math.PI / 180);
  const theta = (lon + 180) * (Math.PI / 180);
  return new THREE.Vector3(
    -radius * Math.sin(phi) * Math.cos(theta),
    radius * Math.cos(phi),
    radius * Math.sin(phi) * Math.sin(theta)
  );
}

/* ----------------------------------------------------------------------
   2.3 Globe group
---------------------------------------------------------------------- */
const globeGroup = new THREE.Group();
scene.add(globeGroup);

// Core translucent sphere
const coreGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 0.985, 64, 48);
const coreMat = new THREE.MeshPhongMaterial({
  color: 0x021018,
  transparent: true,
  opacity: 0.82,
  shininess: 40,
  specular: 0x0077aa,
});
globeGroup.add(new THREE.Mesh(coreGeo, coreMat));

// Lat/Lon wireframe grid
const gridGeo = new THREE.SphereGeometry(GLOBE_RADIUS, 36, 24);
const gridMat = new THREE.MeshBasicMaterial({
  color: COLORS.cyan, wireframe: true, transparent: true, opacity: 0.12,
});
globeGroup.add(new THREE.Mesh(gridGeo, gridMat));

// Outer atmosphere glow (backside-rendered fresnel-ish shell)
const atmoGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.05, 48, 32);
const atmoMat = new THREE.ShaderMaterial({
  transparent: true,
  side: THREE.BackSide,
  uniforms: { glowColor: { value: new THREE.Color(COLORS.cyan) } },
  vertexShader: `
    varying vec3 vNormal;
    void main() {
      vNormal = normalize(normalMatrix * normal);
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    varying vec3 vNormal;
    uniform vec3 glowColor;
    void main() {
      float intensity = pow(0.55 - dot(vNormal, vec3(0.0, 0.0, 1.0)), 2.5);
      gl_FragColor = vec4(glowColor, intensity * 0.55);
    }
  `,
});
globeGroup.add(new THREE.Mesh(atmoGeo, atmoMat));

/* ----------------------------------------------------------------------
   2.4 Procedural landmass dot-matrix
   Rough polygon approximations of continents (lon, lat) used with a
   ray-casting point-in-polygon test to scatter dust across landmasses.
---------------------------------------------------------------------- */
const CONTINENTS = {
  NAmerica: [[-168,68],[-140,70],[-95,72],[-75,62],[-65,48],[-52,47],[-60,42],
             [-75,35],[-80,25],[-97,18],[-105,20],[-117,32],[-124,42],[-125,49],
             [-135,58],[-155,60],[-168,68]],
  SAmerica: [[-79,10],[-70,12],[-60,8],[-50,0],[-35,-8],[-38,-18],[-48,-25],
             [-58,-34],[-68,-45],[-73,-53],[-70,-40],[-71,-18],[-78,-4],[-79,10]],
  Europe:   [[-9,43],[-5,48],[2,51],[10,54],[20,55],[30,60],[40,66],[30,68],
             [20,60],[14,54],[15,45],[13,42],[3,43],[-4,44],[-9,43]],
  Africa:   [[-17,15],[-10,22],[0,32],[10,37],[20,33],[32,31],[38,15],[43,12],
             [51,12],[42,-1],[40,-15],[35,-25],[27,-33],[18,-34],[13,-18],
             [12,-5],[9,5],[-6,5],[-17,15]],
  Asia:     [[27,68],[45,66],[60,68],[80,72],[100,75],[130,72],[145,60],
             [140,45],[130,35],[123,32],[110,20],[100,10],[95,5],[80,8],
             [70,20],[60,25],[50,30],[45,38],[35,40],[27,45],[27,68]],
  Australia:[[113,-22],[122,-18],[133,-12],[142,-11],[148,-20],[153,-28],
             [150,-38],[140,-38],[131,-32],[122,-34],[114,-22],[113,-22]],
};

function pointInPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > y) !== (yj > y)) &&
      (x < (xj - xi) * (y - yi) / (yj - yi + 0.0000001) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

(function buildLandmassDots() {
  const positions = [];
  const step = 1.6; // degrees — finer = denser dot-matrix
  for (let lat = -85; lat <= 85; lat += step) {
    for (let lon = -180; lon <= 180; lon += step) {
      let onLand = false;
      for (const key in CONTINENTS) {
        if (pointInPolygon(lon, lat, CONTINENTS[key])) { onLand = true; break; }
      }
      if (!onLand) continue;
      if (Math.random() > 0.55) continue; // thin out for a dot-matrix look
      const jLat = lat + randRange(-0.5, 0.5);
      const jLon = lon + randRange(-0.5, 0.5);
      const v = latLonToVector3(jLat, jLon, GLOBE_RADIUS * 1.001);
      positions.push(v.x, v.y, v.z);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
  const mat = new THREE.PointsMaterial({
    color: COLORS.cyan, size: 1.6, transparent: true, opacity: 0.55,
    sizeAttenuation: true,
  });
  globeGroup.add(new THREE.Points(geo, mat));
})();

/* ======================================================================
   3. NETWORK NODES (3D markers)
   ====================================================================== */

const STATUS_COLOR = {
  online: COLORS.cyan,
  congested: COLORS.yellow,
  attacked: COLORS.magenta,
  entangled: COLORS.green,
};

const nodesGroup = new THREE.Group();
globeGroup.add(nodesGroup);
const raycastTargets = [];

function buildNodeMeshes() {
  NODES.forEach(node => {
    const pos = latLonToVector3(node.lat, node.lon, GLOBE_RADIUS);
    const color = STATUS_COLOR[node.status];

    const group = new THREE.Group();
    group.position.copy(pos);
    group.userData.nodeId = node.id;

    // Core marker
    const coreMesh = new THREE.Mesh(
      new THREE.SphereGeometry(2.4, 16, 16),
      new THREE.MeshBasicMaterial({ color })
    );
    group.add(coreMesh);
    raycastTargets.push(coreMesh);
    coreMesh.userData.nodeId = node.id;

    // Outer glow sprite
    const spriteMat = new THREE.SpriteMaterial({
      map: makeGlowTexture(),
      color, transparent: true, opacity: 0.85,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const sprite = new THREE.Sprite(spriteMat);
    sprite.scale.set(16, 16, 1);
    group.add(sprite);

    // Pulse ring (billboard-ish flat ring, oriented outward from globe center)
    const ringGeo = new THREE.RingGeometry(3.2, 3.6, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity: 0.7, side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.lookAt(pos.clone().multiplyScalar(2));
    group.add(ring);

    nodesGroup.add(group);
    node.mesh = coreMesh;
    node.group = group;
    node.sprite = sprite;
    node.ring = ring;
    node.basePos = pos;
  });
}

function makeGlowTexture() {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const grad = ctx.createRadialGradient(size/2, size/2, 0, size/2, size/2, size/2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  return tex;
}

buildNodeMeshes();

function updateNodeVisual(node) {
  const color = STATUS_COLOR[node.status];
  node.mesh.material.color.setHex(color);
  node.sprite.material.color.setHex(color);
  node.ring.material.color.setHex(color);
}

/* ======================================================================
   4. PACKET ROUTING STREAMS (bezier curves + traveling particles)
   ====================================================================== */

const packetsGroup = new THREE.Group();
globeGroup.add(packetsGroup);

function buildEdgeCurve(aId, bId, liftFactor = 1.25) {
  const a = nodeById(aId).basePos;
  const b = nodeById(bId).basePos;
  const mid = a.clone().add(b).multiplyScalar(0.5);
  mid.normalize().multiplyScalar(GLOBE_RADIUS * liftFactor);
  return new THREE.QuadraticBezierCurve3(a, mid, b);
}

const routeLines = [];
const packetStreams = [];

function buildPacketRoutes() {
  EDGES.forEach(([aId, bId]) => {
    const curve = buildEdgeCurve(aId, bId, 1.18);
    const points = curve.getPoints(48);
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({ color: COLORS.cyan, transparent: true, opacity: 0.18 });
    const line = new THREE.Line(geo, mat);
    packetsGroup.add(line);
    routeLines.push({ line, aId, bId });

    // 2-3 traveling particles per route
    const particleCount = 2;
    for (let i = 0; i < particleCount; i++) {
      const pGeo = new THREE.SphereGeometry(0.9, 8, 8);
      const pMat = new THREE.MeshBasicMaterial({
        color: COLORS.cyan, transparent: true, opacity: 0.95,
      });
      const mesh = new THREE.Mesh(pGeo, pMat);
      packetsGroup.add(mesh);
      packetStreams.push({
        mesh, curve, aId, bId,
        t: Math.random(),
        speed: randRange(0.09, 0.16),
      });
    }
  });
}
buildPacketRoutes();

function setPacketColorForEdge(aId, bId, hex) {
  routeLines
    .filter(r => (r.aId === aId && r.bId === bId) || (r.aId === bId && r.bId === aId))
    .forEach(r => r.line.material.color.setHex(hex));
  packetStreams
    .filter(p => (p.aId === aId && p.bId === bId) || (p.aId === bId && p.bId === aId))
    .forEach(p => p.mesh.material.color.setHex(hex));
}

/* ======================================================================
   5. QUANTUM ENTANGLEMENT ARCS
   ====================================================================== */

const entanglementGroup = new THREE.Group();
globeGroup.add(entanglementGroup);
const entanglementArcs = [];

function buildEntanglementArcs() {
  ENTANGLED_PAIRS.forEach(([aId, bId]) => {
    const curve = buildEdgeCurve(aId, bId, 1.55);
    const points = curve.getPoints(64);
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineDashedMaterial({
      color: COLORS.green, transparent: true, opacity: 0.85,
      dashSize: 4, gapSize: 2.5, linewidth: 1,
    });
    const line = new THREE.Line(geo, mat);
    line.computeLineDistances();
    entanglementGroup.add(line);
    entanglementArcs.push({ line, aId, bId, phase: Math.random() * 10 });
  });
}
buildEntanglementArcs();

/* ======================================================================
   6. CAMERA FOCUS / SELECTION
   ====================================================================== */

const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

function focusOnNode(node) {
  STATE.selectedNode = node;
  const dir = node.basePos.clone().normalize();
  STATE.focusTarget = dir.clone().multiplyScalar(controls.getDistance());
  STATE.isFocusing = true;
  controls.autoRotate = false;
  showNodeHud(node);
  highlightNodeListItem(node.id);
}

function clearFocus() {
  STATE.selectedNode = null;
  hideNodeHud();
  controls.autoRotate = STATE.autoRotate;
  highlightNodeListItem(null);
}

canvas.addEventListener('click', (e) => {
  const rect = canvas.getBoundingClientRect();
  mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouse, camera);
  const hits = raycaster.intersectObjects(raycastTargets);
  if (hits.length > 0) {
    const id = hits[0].object.userData.nodeId;
    focusOnNode(nodeById(id));
  }
});

/* ======================================================================
   7. HUD — NODE DETAIL POPUP
   ====================================================================== */

const nodeHud = document.getElementById('node-hud');
const hudName = document.getElementById('hud-node-name');
const hudStatusDot = document.getElementById('hud-status-dot');
const hudStatusText = document.getElementById('hud-status-text');
const hudLatency = document.getElementById('hud-latency');
const hudTraffic = document.getElementById('hud-traffic');
const hudFidelity = document.getElementById('hud-fidelity');
const hudHealth = document.getElementById('hud-health');
const hudEncryption = document.getElementById('hud-encryption');
const hudCoords = document.getElementById('hud-coords');
const hudSignalBar = document.getElementById('hud-signal-bar');

const STATUS_LABEL = {
  online: 'ONLINE', congested: 'CONGESTED', attacked: 'UNDER ATTACK', entangled: 'ENTANGLED',
};
const STATUS_HEX = {
  online: '#00f3ff', congested: '#ffbe0d', attacked: '#ff007f', entangled: '#00ff66',
};

function showNodeHud(node) {
  hudName.textContent = node.name.toUpperCase();
  hudStatusDot.style.background = STATUS_HEX[node.status];
  hudStatusDot.style.color = STATUS_HEX[node.status];
  hudStatusText.textContent = STATUS_LABEL[node.status];
  hudStatusText.style.color = STATUS_HEX[node.status];

  const t = node.telemetry;
  hudLatency.textContent = `${t.latency.toFixed(1)} ms`;
  hudTraffic.textContent = `${t.traffic.toFixed(0)} %`;
  hudFidelity.textContent = t.fidelity ? `${t.fidelity.toFixed(1)} %` : 'N/A';
  hudHealth.textContent = `${t.health.toFixed(0)} %`;
  hudEncryption.textContent = t.encryption;
  hudCoords.textContent = `${node.lat.toFixed(2)}°, ${node.lon.toFixed(2)}°`;
  hudSignalBar.style.width = `${t.health}%`;
  hudSignalBar.style.background = STATUS_HEX[node.status];

  nodeHud.classList.add('visible');
}
function hideNodeHud() { nodeHud.classList.remove('visible'); }
document.getElementById('hud-close').addEventListener('click', clearFocus);

/* ======================================================================
   8. NODE REGISTRY LIST (left sidebar)
   ====================================================================== */

const nodeListEl = document.getElementById('node-list');
function renderNodeList() {
  nodeListEl.innerHTML = '';
  NODES.forEach(node => {
    const item = document.createElement('div');
    item.className = 'node-item';
    item.dataset.id = node.id;
    item.innerHTML = `
      <span class="n-name"><span class="n-dot" style="background:${STATUS_HEX[node.status]};box-shadow:0 0 6px ${STATUS_HEX[node.status]}"></span>${node.name}</span>
      <span class="n-status" style="color:${STATUS_HEX[node.status]}">${STATUS_LABEL[node.status]}</span>
    `;
    item.addEventListener('click', () => focusOnNode(node));
    nodeListEl.appendChild(item);
  });
}
function highlightNodeListItem(id) {
  [...nodeListEl.children].forEach(el => {
    el.style.borderColor = el.dataset.id === id ? 'var(--border-mid)' : 'transparent';
  });
}
renderNodeList();
document.getElementById('footer-nodecount').textContent = NODES.length;

/* ======================================================================
   9. EVENT LOG / AI LOG HELPERS
   ====================================================================== */

const eventLogEl = document.getElementById('event-log');
const aiLogEl = document.getElementById('ai-log');

function logEvent(msg, cls = 'ev-info') {
  const el = document.createElement('div');
  el.className = cls;
  const t = new Date();
  el.textContent = `[${t.toLocaleTimeString('en-GB')}] ${msg}`;
  eventLogEl.prepend(el);
  while (eventLogEl.children.length > 40) eventLogEl.removeChild(eventLogEl.lastChild);
}
function logAi(msg) {
  const el = document.createElement('div');
  const t = new Date();
  el.textContent = `[${t.toLocaleTimeString('en-GB')}] ${msg}`;
  aiLogEl.prepend(el);
  while (aiLogEl.children.length > 20) aiLogEl.removeChild(aiLogEl.lastChild);
}

/* ======================================================================
   10. ATTACK & AI DEFENSE SIMULATION
   ====================================================================== */

const alertBanner = document.getElementById('alert-banner');
const alertText = document.getElementById('alert-text');
const glitchFlash = document.getElementById('glitch-flash');
const aiStatusBox = document.getElementById('ai-status-box');
const aiStatusText = document.getElementById('ai-status-text');

function setThreatLevel(level) {
  STATE.threatLevel = level;
  const chip = document.getElementById('tele-threat-chip');
  const val = document.getElementById('tele-threat');
  chip.classList.remove('elevated', 'critical');
  if (level === 'ELEVATED') chip.classList.add('elevated');
  if (level === 'CRITICAL') chip.classList.add('critical');
  val.textContent = level;
}

function setAiActive(active) {
  STATE.aiActive = active;
  aiStatusBox.classList.toggle('active', active);
  aiStatusText.textContent = active ? 'MITIGATING' : 'STANDBY';
}

function flashGlitch() {
  glitchFlash.classList.remove('active');
  void glitchFlash.offsetWidth; // restart animation
  glitchFlash.classList.add('active');
}

function showAlert(text) {
  alertText.textContent = text;
  alertBanner.classList.add('visible');
}
function hideAlert() { alertBanner.classList.remove('visible'); }

function pickTargetNode(preferId) {
  if (preferId) return nodeById(preferId);
  const candidates = NODES.filter(n => n.status !== 'attacked');
  return candidates[Math.floor(Math.random() * candidates.length)];
}

function adjacentNodeIds(id) {
  return EDGES.filter(([a, b]) => a === id || b === id)
    .map(([a, b]) => (a === id ? b : a));
}

function runAttack(kind) {
  if (STATE.attackInProgress) {
    logEvent('Attack already in progress — request queued/ignored.', 'ev-info');
    return;
  }
  STATE.attackInProgress = true;

  const target = pickTargetNode();
  const originalStatus = target.status;
  target.status = 'attacked';
  updateNodeVisual(target);

  const labels = {
    ddos: 'DDoS BLAST',
    decrypt: 'QUANTUM DECRYPTION INTERCEPT',
    compromise: 'NODE COMPROMISE',
  };
  const label = labels[kind] || 'CYBER ATTACK';

  flashGlitch();
  showAlert(`${label} — TARGET: ${target.name.toUpperCase()}`);
  setThreatLevel('CRITICAL');
  logEvent(`${label} detected at ${target.name}.`, 'ev-attack');

  // spike traffic + degrade telemetry
  target.telemetry.traffic = randRange(95, 100);
  target.telemetry.latency = randRange(250, 480);
  target.telemetry.health = randRange(5, 25);
  if (STATE.selectedNode === target) showNodeHud(target);

  // color affected packet routes red/magenta
  adjacentNodeIds(target.id).forEach(adjId => setPacketColorForEdge(target.id, adjId, COLORS.magenta));

  // pulse ring burst
  target.ring.scale.set(1, 1, 1);
  target.attackPulseT = 0;

  renderNodeList();

  // ---- AI autonomous defense kicks in after 2s ----
  setTimeout(() => {
    setAiActive(true);
    logAi(`Anomaly confirmed at ${target.name}. Deploying quantum firewall…`);

    setTimeout(() => {
      // Deploy firewall visual: expanding ring in green
      spawnFirewallRing(target);
      logAi(`Quantum firewall online at ${target.name}. Rerouting traffic…`);

      // Reroute packets through healthy adjacent nodes
      const adj = adjacentNodeIds(target.id);
      adj.forEach(adjId => setPacketColorForEdge(target.id, adjId, COLORS.green));

      setTimeout(() => {
        // Resolve: restore node
        target.status = kind === 'compromise' ? 'congested' : originalStatus;
        target.telemetry = makeTelemetry(target.status);
        updateNodeVisual(target);
        adjacentNodeIds(target.id).forEach(adjId => setPacketColorForEdge(target.id, adjId, COLORS.cyan));
        if (STATE.selectedNode === target) showNodeHud(target);
        renderNodeList();

        hideAlert();
        setThreatLevel('NOMINAL');
        setAiActive(false);
        logAi(`Threat neutralized. ${target.name} restored to ${STATUS_LABEL[target.status]}.`);
        logEvent(`Network stabilized. AI defense stood down.`, 'ev-defense');
        STATE.attackInProgress = false;
      }, 2600 / STATE.simSpeed);

    }, 1400 / STATE.simSpeed);
  }, 2000 / STATE.simSpeed);
}

/* Expanding firewall ring visual */
const firewallRings = [];
function spawnFirewallRing(node) {
  const geo = new THREE.RingGeometry(3, 3.4, 40);
  const mat = new THREE.MeshBasicMaterial({
    color: COLORS.green, transparent: true, opacity: 0.9, side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(geo, mat);
  ring.position.copy(node.basePos);
  ring.lookAt(node.basePos.clone().multiplyScalar(2));
  globeGroup.add(ring);
  firewallRings.push({ ring, scale: 1, opacity: 0.9 });
}

document.getElementById('btn-ddos').addEventListener('click', () => runAttack('ddos'));
document.getElementById('btn-decrypt').addEventListener('click', () => runAttack('decrypt'));
document.getElementById('btn-compromise').addEventListener('click', () => runAttack('compromise'));

document.getElementById('btn-reset').addEventListener('click', () => {
  NODES.forEach(n => {
    n.status = n.originalStatus;
    n.telemetry = makeTelemetry(n.status);
    updateNodeVisual(n);
  });
  routeLines.forEach(r => r.line.material.color.setHex(COLORS.cyan));
  packetStreams.forEach(p => p.mesh.material.color.setHex(COLORS.cyan));
  firewallRings.forEach(f => globeGroup.remove(f.ring));
  firewallRings.length = 0;
  hideAlert();
  setThreatLevel('NOMINAL');
  setAiActive(false);
  STATE.attackInProgress = false;
  clearFocus();
  renderNodeList();
  logEvent('Network reset — all nodes restored to baseline.', 'ev-info');
});

/* ======================================================================
   11. UI CONTROLS: sliders / toggles
   ====================================================================== */

const speedSlider = document.getElementById('speed-slider');
const speedReadout = document.getElementById('speed-readout');
speedSlider.addEventListener('input', () => {
  // 0..300 -> 0.1x .. 3.0x
  STATE.simSpeed = clamp(speedSlider.value / 100, 0.1, 3.0);
  speedReadout.textContent = `${STATE.simSpeed.toFixed(1)}×`;
});

document.getElementById('toggle-entanglement').addEventListener('change', (e) => {
  STATE.showEntanglement = e.target.checked;
  entanglementGroup.visible = STATE.showEntanglement;
});
document.getElementById('toggle-packets').addEventListener('change', (e) => {
  STATE.showPackets = e.target.checked;
  packetsGroup.visible = STATE.showPackets;
});
document.getElementById('toggle-rotate').addEventListener('change', (e) => {
  STATE.autoRotate = e.target.checked;
  if (!STATE.isFocusing) controls.autoRotate = STATE.autoRotate;
});

/* ======================================================================
   12. GLOBAL TELEMETRY: bandwidth chart, bars, clock
   ====================================================================== */

const teleBandwidth = document.getElementById('tele-bandwidth');
const teleQlinks = document.getElementById('tele-qlinks');
const teleLoss = document.getElementById('tele-loss');
const barCpu = document.getElementById('bar-cpu');
const barMem = document.getElementById('bar-mem');
const barQpu = document.getElementById('bar-qpu');
const clockEl = document.getElementById('clock');
const chartCanvas = document.getElementById('chart-bandwidth');
const chartCtx = chartCanvas.getContext('2d');

let bwValue = 420;
function updateTelemetry(dt) {
  bwValue += randRange(-18, 18) * dt * (STATE.attackInProgress ? 2.4 : 1);
  bwValue = clamp(bwValue, 120, 980);
  teleBandwidth.textContent = bwValue.toFixed(1);

  teleQlinks.textContent = ENTANGLED_PAIRS.length + (STATE.showEntanglement ? 0 : 0);
  teleLoss.textContent = (STATE.attackInProgress ? randRange(2, 8) : randRange(0, 0.4)).toFixed(2);

  const cpu = clamp(30 + Math.sin(STATE.tick * 0.02) * 15 + (STATE.attackInProgress ? 30 : 0), 5, 100);
  const mem = clamp(45 + Math.cos(STATE.tick * 0.015) * 12, 5, 100);
  const qpu = clamp(20 + Math.sin(STATE.tick * 0.03) * 18 + (STATE.aiActive ? 25 : 0), 5, 100);
  barCpu.style.width = cpu + '%';
  barMem.style.width = mem + '%';
  barQpu.style.width = qpu + '%';

  STATE.bandwidthHistory.push(bwValue);
  if (STATE.bandwidthHistory.length > 60) STATE.bandwidthHistory.shift();
  drawBandwidthChart();
}

function drawBandwidthChart() {
  const w = chartCanvas.width = chartCanvas.clientWidth * 2;
  const h = chartCanvas.height = 70 * 2;
  chartCtx.clearRect(0, 0, w, h);
  const hist = STATE.bandwidthHistory;
  if (hist.length < 2) return;
  const max = 1000, min = 0;
  chartCtx.beginPath();
  hist.forEach((v, i) => {
    const x = (i / (hist.length - 1)) * w;
    const y = h - ((v - min) / (max - min)) * h;
    if (i === 0) chartCtx.moveTo(x, y); else chartCtx.lineTo(x, y);
  });
  chartCtx.strokeStyle = '#00f3ff';
  chartCtx.lineWidth = 3;
  chartCtx.shadowColor = '#00f3ff';
  chartCtx.shadowBlur = 8;
  chartCtx.stroke();

  chartCtx.lineTo(w, h); chartCtx.lineTo(0, h); chartCtx.closePath();
  const grad = chartCtx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(0,243,255,0.35)');
  grad.addColorStop(1, 'rgba(0,243,255,0)');
  chartCtx.fillStyle = grad;
  chartCtx.shadowBlur = 0;
  chartCtx.fill();
}

function updateClock() {
  const now = new Date();
  clockEl.textContent = now.toUTCString().split(' ')[4] + ' UTC';
}
setInterval(updateClock, 1000);
updateClock();

/* ======================================================================
   13. BOOT SEQUENCE
   ====================================================================== */

const bootLines = [
  'INITIALIZING QNET CORE…',
  'CALIBRATING QUANTUM KEY DISTRIBUTION MODULE…',
  'ESTABLISHING SATELLITE UPLINK…',
  'LOADING GLOBAL NODE REGISTRY (8 NODES)…',
  'SYNCING ENTANGLEMENT PAIRS…',
  'ARMING AI AUTONOMOUS DEFENSE AGENT…',
  'RENDER PIPELINE READY.',
  'ACCESS GRANTED.',
];
function runBootSequence() {
  const logEl = document.getElementById('boot-log');
  const fill = document.getElementById('boot-bar-fill');
  let i = 0;
  const interval = setInterval(() => {
    if (i < bootLines.length) {
      const line = document.createElement('div');
      line.textContent = '> ' + bootLines[i];
      logEl.appendChild(line);
      logEl.scrollTop = logEl.scrollHeight;
      fill.style.width = `${((i + 1) / bootLines.length) * 100}%`;
      i++;
    } else {
      clearInterval(interval);
      setTimeout(() => {
        document.getElementById('boot-screen').classList.add('hidden');
        logEvent('QNET session initialized.', 'ev-info');
      }, 350);
    }
  }, 220);
}
runBootSequence();

/* ======================================================================
   14. RESIZE
   ====================================================================== */

function onResize() {
  const rect = canvas.parentElement.getBoundingClientRect();
  camera.aspect = rect.width / rect.height;
  camera.updateProjectionMatrix();
  renderer.setSize(rect.width, rect.height, false);
}
window.addEventListener('resize', onResize);
onResize();

/* ======================================================================
   15. ANIMATION LOOP
   ====================================================================== */

const camReadout = document.getElementById('cam-readout');
const fpsCounter = document.getElementById('fps-counter');
const footerTick = document.getElementById('footer-tick');

function animatePacketStreams(dt) {
  packetStreams.forEach(p => {
    p.t += p.speed * dt * STATE.simSpeed;
    if (p.t > 1) p.t -= 1;
    const pos = p.curve.getPoint(p.t);
    p.mesh.position.copy(pos);
    p.mesh.visible = STATE.showPackets;
  });
}

function animateEntanglementArcs(dt) {
  entanglementArcs.forEach(a => {
    a.phase += dt * STATE.simSpeed;
    const pulse = 0.55 + Math.sin(a.phase * 2.4) * 0.35;
    a.line.material.opacity = clamp(pulse, 0.15, 1);
  });
}

function animateNodePulses(dt) {
  NODES.forEach(node => {
    if (!node.ring) return;
    const speed = node.status === 'attacked' ? 5.5 : node.status === 'entangled' ? 2.6 : 1.6;
    node.pulsePhase = (node.pulsePhase || Math.random() * 10) + dt * STATE.simSpeed * speed;
    const s = 1 + Math.sin(node.pulsePhase) * 0.35 + (node.status === 'attacked' ? 0.4 : 0);
    node.ring.scale.set(s, s, 1);
    node.ring.material.opacity = 0.35 + Math.abs(Math.sin(node.pulsePhase)) * 0.5;

    const sc = 1 + Math.sin(node.pulsePhase * 1.3) * 0.18;
    node.sprite.scale.set(16 * sc, 16 * sc, 1);
  });
}

function animateFirewallRings(dt) {
  for (let i = firewallRings.length - 1; i >= 0; i--) {
    const f = firewallRings[i];
    f.scale += dt * STATE.simSpeed * 4;
    f.opacity -= dt * STATE.simSpeed * 0.5;
    f.ring.scale.set(f.scale, f.scale, 1);
    f.ring.material.opacity = Math.max(0, f.opacity);
    if (f.opacity <= 0) {
      globeGroup.remove(f.ring);
      firewallRings.splice(i, 1);
    }
  }
}

function animateFocus(dt) {
  if (!STATE.isFocusing || !STATE.selectedNode) return;
  const node = STATE.selectedNode;
  const dir = globeGroup.localToWorld(node.basePos.clone()).normalize();
  const desired = dir.multiplyScalar(controls.getDistance());
  camera.position.lerp(desired, clamp(dt * 2.4, 0, 1));
  controls.target.lerp(new THREE.Vector3(0, 0, 0), clamp(dt * 2.4, 0, 1));
  if (camera.position.distanceTo(desired) < 0.6) STATE.isFocusing = false;
}

let frameCount = 0;
let fpsAccum = 0;

function tick() {
  const now = performance.now();
  let dt = (now - STATE.lastFrameTime) / 1000;
  dt = clamp(dt, 0, 0.1);
  STATE.lastFrameTime = now;
  STATE.tick++;

  // FPS
  frameCount++; fpsAccum += dt;
  if (fpsAccum >= 0.5) {
    STATE.fps = Math.round(frameCount / fpsAccum);
    fpsCounter.textContent = `RENDER: ${STATE.fps} FPS`;
    frameCount = 0; fpsAccum = 0;
  }

  animatePacketStreams(dt);
  animateEntanglementArcs(dt);
  animateNodePulses(dt);
  animateFirewallRings(dt);
  animateFocus(dt);
  updateTelemetry(dt);

  controls.autoRotate = STATE.autoRotate && !STATE.isFocusing && !STATE.selectedNode;
  controls.update();

  camReadout.textContent = `CAM Δ ${camera.position.x.toFixed(1)} / ${camera.position.z.toFixed(1)}`;
  footerTick.textContent = STATE.tick;

  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

requestAnimationFrame(tick);

/* ======================================================================
   16. KEYBOARD SHORTCUTS (nice-to-have, non-blocking)
   ====================================================================== */

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') clearFocus();
  if (e.key.toLowerCase() === 'd') runAttack('ddos');
  if (e.key.toLowerCase() === 'r') document.getElementById('btn-reset').click();
});

logEvent('Autonomous defense agent armed and monitoring.', 'ev-info');
