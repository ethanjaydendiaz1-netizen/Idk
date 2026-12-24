// The Play page's 3D board, built with three.js and bundled separately (public/board3d.js), so the rest of the site never downloads
// it. It draws the position, lets you click a piece and a square, and animates moves. Pieces are turned (lathed) shapes made here,
// or the 3D set the player equipped: a .glb file added by the site owner with scripts/add-model.mjs and served from this site.
// The page around it keeps an accessible button board for keyboards and screen readers; this module is for the mouse and touch.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { BOARD_COLORS } from '../../shared/board-colors.ts';
import type { ModelSet, PieceCode } from '../../shared/models3d.ts';

export interface Board3DProps {
  fen: string; orientation: 'white' | 'black'; legal: string[]; lastMove?: string | null; visible?: string[] | null;
  selected?: string | null; /** The square of a king in check. */ check?: string | null; onSquare?: (sq: string) => void;
  board: string; pieces: string; modelSet: ModelSet | null; texture: string | null;
  /** Square colours chosen in the board designer; they replace the board's own. */
  colors?: { light: string; dark: string } | null;
  /** A character board: its materials, border and the figure drawn for each kind of square. */
  character?: { light: string; dark: string; lightMaterial: string; darkMaterial: string; lightFigure: string; darkFigure: string; frame: string } | null;
}
export interface Board3D { update(p: Board3DProps): void; dispose(): void }

const FILES = 'abcdefgh';
const PIECE_LOOKS: Record<string, [THREE.MeshStandardMaterialParameters, THREE.MeshStandardMaterialParameters]> = {
  default: [{ color: '#efe4cc', roughness: 0.38, metalness: 0.02 }, { color: '#26201c', roughness: 0.32, metalness: 0.05 }],
  'pieces-royal': [{ color: '#e9c25a', roughness: 0.22, metalness: 0.9 }, { color: '#5b2a99', roughness: 0.3, metalness: 0.35 }],
  'pieces-gold': [{ color: '#f0c75e', roughness: 0.25, metalness: 0.85 }, { color: '#b8bfc9', roughness: 0.25, metalness: 0.85 }],
  'pieces-neon': [{ color: '#d9fbff', emissive: '#2ee6ff', emissiveIntensity: 0.6, roughness: 0.4 }, { color: '#ffd9f6', emissive: '#ff3fd2', emissiveIntensity: 0.6, roughness: 0.4 }],
};
const sqPos = (sq: string) => new THREE.Vector3(FILES.indexOf(sq[0]!) - 3.5, 0, 3.5 - (Number(sq[1]) - 1));
function squaresOf(fen: string) {
  const out = new Map<string, string>();
  fen.split(' ')[0]!.split('[')[0]!.split('/').forEach((rank, r) => { let f = 0; for (const c of rank) { if (/\d/.test(c)) f += Number(c); else { out.set(`${FILES[f]}${8 - r}`, c); f++; } } });
  return out;
}
const codeOf = (p: string): PieceCode => `${p === p.toUpperCase() ? 'w' : 'b'}${p.toUpperCase()}` as PieceCode;

// ------------------------------------------------------------------ turned pieces (no model needed)

function lathe(profile: [number, number][]) { return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), 40); }
const BASE: [number, number][] = [[0, 0], [0.34, 0], [0.35, 0.05], [0.3, 0.09], [0.31, 0.12], [0.22, 0.17]];
function turnedPiece(role: string, mat: THREE.Material): THREE.Object3D {
  const g = new THREE.Group();
  const add = (geo: THREE.BufferGeometry, y = 0, x = 0, z = 0) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; g.add(m); return m; };
  if (role === 'P') { add(lathe([...BASE, [0.13, 0.32], [0.2, 0.36], [0.11, 0.4], [0.1, 0.42], [0, 0.42]])); add(new THREE.SphereGeometry(0.14, 24, 16), 0.53); }
  if (role === 'R') {
    add(lathe([...BASE, [0.2, 0.55], [0.26, 0.6], [0.26, 0.74], [0, 0.74]]));
    for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; add(new THREE.BoxGeometry(0.1, 0.09, 0.08), 0.78, Math.cos(a) * 0.2, Math.sin(a) * 0.2).rotation.y = -a; }
  }
  if (role === 'B') {
    add(lathe([...BASE, [0.13, 0.5], [0.2, 0.54], [0.12, 0.58], [0, 0.58]]));
    add(new THREE.SphereGeometry(0.16, 24, 16).scale(1, 1.45, 1), 0.78); add(new THREE.SphereGeometry(0.045, 12, 8), 1.03);
  }
  if (role === 'Q') {
    add(lathe([...BASE, [0.14, 0.62], [0.24, 0.68], [0.15, 0.72], [0.22, 0.92], [0, 0.94]]));
    for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2; add(new THREE.SphereGeometry(0.04, 10, 8), 0.95, Math.cos(a) * 0.19, Math.sin(a) * 0.19); }
    add(new THREE.SphereGeometry(0.06, 12, 8), 1.02);
  }
  if (role === 'K') {
    add(lathe([...BASE, [0.15, 0.68], [0.25, 0.74], [0.16, 0.78], [0.23, 0.98], [0, 1.0]]));
    add(new THREE.BoxGeometry(0.06, 0.24, 0.06), 1.12); add(new THREE.BoxGeometry(0.18, 0.06, 0.06), 1.14);
  }
  if (role === 'N') {
    add(lathe([...BASE, [0.2, 0.24], [0, 0.26]]));
    const s = new THREE.Shape();
    [[-0.16, 0], [0.18, 0], [0.16, 0.25], [0.1, 0.42], [0.2, 0.55], [0.17, 0.66], [0.05, 0.7], [-0.04, 0.78], [-0.08, 0.68], [-0.22, 0.5], [-0.24, 0.38], [-0.1, 0.36], [-0.17, 0.12]]
      .forEach(([x, y], i) => (i ? s.lineTo(x!, y!) : s.moveTo(x!, y!)));
    const head = add(new THREE.ExtrudeGeometry(s, { depth: 0.16, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 3 }), 0.22, 0, -0.08);
    head.rotation.y = Math.PI / 2; head.position.set(-0.08, 0.22, 0);
  }
  return g;
}

// ------------------------------------------------------------------ pieces from a .glb set

const loaded = new Map<string, Promise<Map<PieceCode, THREE.Object3D>>>();
function loadSet(set: ModelSet): Promise<Map<PieceCode, THREE.Object3D>> {
  if (!loaded.has(set.id)) loaded.set(set.id, (async () => {
    const res = await fetch(`/models/${set.file}`);
    if (!res.ok) throw new Error(`The 3D set could not be loaded (${res.status}).`);
    const gltf = await new GLTFLoader().parseAsync(await res.arrayBuffer(), '');
    gltf.scene.updateMatrixWorld(true);
    const raw = new Map<PieceCode, THREE.Object3D>();
    for (const [code, name] of Object.entries(set.pieces) as [PieceCode, string][]) {
      const node = gltf.scene.getObjectByName(name);
      if (!node) continue;
      // Keep the node's orientation and size from the file (Sketchfab exports often turn and scale a root node), drop its position.
      const copy = node.clone(true);
      const pos = new THREE.Vector3(), quat = new THREE.Quaternion(), scale = new THREE.Vector3();
      node.matrixWorld.decompose(pos, quat, scale);
      copy.position.set(0, 0, 0); copy.quaternion.copy(quat); copy.scale.copy(scale);
      const holder = new THREE.Group(); holder.add(copy); holder.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(holder), c = box.getCenter(new THREE.Vector3());
      copy.position.set(-c.x, -box.min.y, -c.z);
      holder.traverse(o => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      raw.set(code, holder);
    }
    // One scale for the whole set, from the king's height, so pieces keep their sizes relative to each other.
    const king = raw.get('wK') ?? raw.get('bK');
    if (!king) throw new Error('The 3D set has no king.');
    const kh = new THREE.Box3().setFromObject(king).getSize(new THREE.Vector3()).y || 1;
    let s = (set.kingHeight ?? 1.5) / kh;
    for (const o of raw.values()) { const size = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()); s = Math.min(s, 0.86 / Math.max(size.x, size.z, 1e-6)); }
    for (const o of raw.values()) o.scale.setScalar(s);
    // A missing black piece is the white one, darkened.
    for (const r of ['K', 'Q', 'R', 'B', 'N', 'P']) {
      const w = raw.get(`w${r}` as PieceCode), b = raw.get(`b${r}` as PieceCode);
      if (w && !b) {
        const dark = w.clone(true);
        // Keep a single material single: a material array on geometry without groups draws nothing.
        const darken = (x: THREE.Material) => { const c = x.clone() as THREE.MeshStandardMaterial; c.color?.multiplyScalar(0.05); return c; };
        dark.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.material = Array.isArray(m.material) ? m.material.map(darken) : darken(m.material); });
        raw.set(`b${r}` as PieceCode, dark);
      }
      if (b && !w) raw.set(`w${r}` as PieceCode, b.clone(true));
    }
    return raw;
  })());
  return loaded.get(set.id)!;
}

// ------------------------------------------------------------------ the scene

export function mountBoard3D(container: HTMLElement, first: Board3DProps): Board3D {
  let props = first;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.enablePan = false; controls.minDistance = 7; controls.maxDistance = 22; controls.maxPolarAngle = Math.PI * 0.46;
  const sun = new THREE.DirectionalLight('#fff3e0', 2.2); sun.position.set(5, 12, 6); sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048); Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7 }); sun.shadow.bias = -0.0004;
  scene.add(sun, new THREE.HemisphereLight('#dfe8ff', '#3a2a1a', 0.6));

  // Board: 64 tiles in a wooden frame on a table.
  const tiles = new Map<string, THREE.Mesh>();
  const tileGeo = new THREE.BoxGeometry(1, 0.12, 1);
  const boardGroup = new THREE.Group(); scene.add(boardGroup);
  for (let r = 1; r <= 8; r++) for (let f = 0; f < 8; f++) {
    const sq = `${FILES[f]}${r}`;
    const m = new THREE.Mesh(tileGeo, new THREE.MeshStandardMaterial()); m.position.copy(sqPos(sq)).setY(-0.06); m.receiveShadow = true; m.userData.sq = sq;
    tiles.set(sq, m); boardGroup.add(m);
  }
  const frame = new THREE.Mesh(new THREE.BoxGeometry(9, 0.3, 9), new THREE.MeshStandardMaterial({ color: '#4a2c17', roughness: 0.5 }));
  frame.position.y = -0.2; frame.receiveShadow = true; boardGroup.add(frame);
  const table = new THREE.Mesh(new THREE.CircleGeometry(20, 64), new THREE.MeshStandardMaterial({ color: '#2a1d14', roughness: 0.85 }));
  table.rotation.x = -Math.PI / 2; table.position.y = -0.36; table.receiveShadow = true; scene.add(table);
  // Markers: selected square, legal targets, last move, a king in check.
  const markMat = (c: string, o: number) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: o, depthWrite: false });
  const marks = new THREE.Group(); scene.add(marks);
  const dotGeo = new THREE.CircleGeometry(0.16, 24).rotateX(-Math.PI / 2), ringGeo = new THREE.RingGeometry(0.36, 0.46, 32).rotateX(-Math.PI / 2), squareGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  const pieceGroup = new THREE.Group(); scene.add(pieceGroup);
  let setPieces: Map<PieceCode, THREE.Object3D> | null = null, setId: string | null = null;
  const materials = new Map<string, [THREE.Material, THREE.Material]>();
  const matsFor = (look: string) => {
    const key = PIECE_LOOKS[look] ? look : 'default';
    if (!materials.has(key)) { const [w, b] = PIECE_LOOKS[key]!; materials.set(key, [new THREE.MeshStandardMaterial(w), new THREE.MeshStandardMaterial(b)]); }
    return materials.get(key)!;
  };
  function makePiece(p: string) {
    const code = codeOf(p);
    const fromSet = setPieces?.get(code);
    if (fromSet) { const o = fromSet.clone(true); o.rotation.y = THREE.MathUtils.degToRad((props.modelSet?.turn ?? 0) + (code[0] === 'b' ? 180 : 0)); return o; }
    const [w, b] = matsFor(props.pieces);
    const o = turnedPiece(code[1]!, code[0] === 'w' ? w : b);
    if (code[1] === 'N') o.rotation.y = code[0] === 'w' ? 0 : Math.PI;
    return o;
  }

  let shown = new Map<string, { piece: string; obj: THREE.Object3D }>();
  let tweens: { obj: THREE.Object3D; from: THREE.Vector3; to: THREE.Vector3; t0: number }[] = [];
  let lastFen = '', lastOrientation = '', lastLook = '';
  function placePieces(animate: boolean) {
    const next = squaresOf(props.fen);
    const old = shown; shown = new Map();
    const gone = new Map([...old].filter(([sq, v]) => next.get(sq) !== v.piece));
    for (const [sq, piece] of next) {
      const keep = old.get(sq);
      if (keep && keep.piece === piece) { shown.set(sq, keep); continue; }
      // A piece that arrived: reuse one of the same kind that left another square, and slide it.
      const src = animate ? [...gone].find(([, v]) => v.piece === piece) : undefined;
      if (src) { gone.delete(src[0]); tweens.push({ obj: src[1].obj, from: sqPos(src[0]), to: sqPos(sq), t0: performance.now() }); shown.set(sq, src[1]); continue; }
      const obj = makePiece(piece); obj.position.copy(sqPos(sq)); pieceGroup.add(obj); shown.set(sq, { piece, obj });
    }
    for (const [, v] of gone) pieceGroup.remove(v.obj);
  }
  function rebuildPieces() { pieceGroup.clear(); shown = new Map(); placePieces(false); }

  // A character board is painted once onto a canvas, materials and figure together, and laid over the tiles as one sheet.
  const sheet = new THREE.Mesh(new THREE.PlaneGeometry(8, 8).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ roughness: 0.5, transparent: true }));
  sheet.position.y = 0.002; sheet.receiveShadow = true; sheet.visible = false; scene.add(sheet);
  let sheetKey = '';
  function paintSheet() {
    const c = props.colors || props.visible ? null : props.character;
    (frame.material as THREE.MeshStandardMaterial).color.set(props.character?.frame ?? '#4a2c17');
    sheet.visible = !!c && sheetKey === c.lightFigure;
    sheet.rotation.y = props.orientation === 'white' ? 0 : Math.PI;
    if (!c || sheetKey === c.lightFigure) return;
    const key = sheetKey = c.lightFigure, S = 1024, sq = S / 8;
    const image = (src: string) => new Promise<HTMLImageElement>((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(src)); i.src = src; });
    Promise.all([c.lightMaterial, c.darkMaterial, c.lightFigure, c.darkFigure].map(image)).then(([lm, dm, lf, df]) => {
      if (sheetKey !== key) return;
      const layer = (material: HTMLImageElement, figure: HTMLImageElement) => {
        const cv = document.createElement('canvas'); cv.width = cv.height = S;
        const g = cv.getContext('2d')!;
        g.drawImage(material, 0, 0, S, S); g.drawImage(figure, 0, 0, S, S);
        return cv;
      };
      const light = layer(lm!, lf!), dark = layer(dm!, df!), out = document.createElement('canvas');
      out.width = out.height = S;
      const g = out.getContext('2d')!;
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) g.drawImage((x + y) % 2 ? dark : light, x * sq, y * sq, sq, sq, x * sq, y * sq, sq, sq);
      const tex = new THREE.CanvasTexture(out); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      const mat = sheet.material as THREE.MeshStandardMaterial;
      mat.map?.dispose(); mat.map = tex; mat.needsUpdate = true; sheet.visible = true;
      render();
    }).catch(() => { if (sheetKey === key) sheetKey = ''; }); // the plain square colours stay
  }

  function paint() {
    paintSheet();
    const [light, dark] = props.colors ? [props.colors.light, props.colors.dark] : props.character ? [props.character.light, props.character.dark] : BOARD_COLORS[props.board] ?? BOARD_COLORS['board-classic']!;
    const fog = props.visible ? new Set(props.visible) : null;
    let tex: THREE.Texture | null = null;
    if (props.texture) { tex = new THREE.TextureLoader().load(props.texture, () => render()); tex.colorSpace = THREE.SRGBColorSpace; }
    for (const [sq, m] of tiles) {
      const isDark = (FILES.indexOf(sq[0]!) + Number(sq[1])) % 2 === 0;
      const mat = m.material as THREE.MeshStandardMaterial;
      mat.map = tex; mat.color.set(tex ? (isDark ? '#5a4636' : '#ffffff') : isDark ? dark : light);
      mat.roughness = props.board === 'board-glass' ? 0.08 : 0.45; mat.metalness = props.board === 'board-royal' && !isDark ? 0.5 : 0.05;
      if (fog && !fog.has(sq)) mat.color.set('#1b2029');
      mat.needsUpdate = true;
    }
    marks.clear();
    const last = props.lastMove ? (props.lastMove.includes('@') ? [props.lastMove.slice(2, 4)] : [props.lastMove.slice(0, 2), props.lastMove.slice(2, 4)]) : [];
    for (const sq of last) { const m = new THREE.Mesh(squareGeo, markMat('#d3ad62', 0.35)); m.position.copy(sqPos(sq)).setY(0.005); marks.add(m); }
    if (props.check) { const m = new THREE.Mesh(squareGeo, markMat('#e1281e', 0.7)); m.position.copy(sqPos(props.check)).setY(0.007); marks.add(m); }
    const from = props.selected;
    if (from) {
      const m = new THREE.Mesh(squareGeo, markMat('#78c8ff', 0.4)); m.position.copy(sqPos(from)).setY(0.006); marks.add(m);
      const occupied = squaresOf(props.fen);
      for (const mv of props.legal.filter(x => x.startsWith(from))) {
        const to = mv.slice(2, 4);
        const k = new THREE.Mesh(occupied.has(to) ? ringGeo : dotGeo, markMat('#16202c', 0.45)); k.position.copy(sqPos(to)).setY(0.008); marks.add(k);
      }
    }
  }
  function placeCamera() {
    const z = props.orientation === 'white' ? 1 : -1;
    camera.position.set(0, 10.5, 9.5 * z); controls.target.set(0, 0, 0.4 * z); controls.update();
  }
  function resize() {
    const w = container.clientWidth || 300, h = container.clientHeight || w;
    renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); render();
  }
  function render() { renderer.render(scene, camera); }

  // Clicks (not drags) pick a square.
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let down: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
  const onUp = (e: PointerEvent) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
    down = null;
    const r = renderer.domElement.getBoundingClientRect();
    ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects([...pieceGroup.children, ...tiles.values()], true)[0];
    if (!hit) return;
    let o: THREE.Object3D | null = hit.object;
    while (o && !o.userData.sq && o.parent !== pieceGroup) o = o.parent;
    const sq = o?.userData.sq ?? [...shown].find(([, v]) => v.obj === o)?.[0];
    if (sq) props.onSquare?.(sq);
  };
  renderer.domElement.addEventListener('pointerdown', onDown);
  renderer.domElement.addEventListener('pointerup', onUp);
  const ro = new ResizeObserver(resize); ro.observe(container);

  let raf = 0;
  const loop = () => {
    raf = requestAnimationFrame(loop);
    const now = performance.now();
    tweens = tweens.filter(tw => {
      const k = Math.min(1, (now - tw.t0) / 280), e = 1 - (1 - k) ** 3;
      tw.obj.position.lerpVectors(tw.from, tw.to, e).setY(Math.sin(Math.PI * k) * 0.35);
      return k < 1;
    });
    controls.update();
    render();
  };

  function update(p: Board3DProps) {
    props = p;
    const look = `${p.pieces}|${p.modelSet?.id ?? ''}`;
    if (p.modelSet && p.modelSet.id !== setId) {
      setId = p.modelSet.id; delete container.dataset.setError;
      loadSet(p.modelSet).then(s => { if (setId === p.modelSet?.id) { setPieces = s; rebuildPieces(); } }, () => { container.dataset.setError = '1'; });
    }
    if (!p.modelSet) { setPieces = null; setId = null; }
    if (look !== lastLook) { lastLook = look; rebuildPieces(); }
    else if (p.fen !== lastFen) placePieces(true);
    lastFen = p.fen;
    if (p.orientation !== lastOrientation) { lastOrientation = p.orientation; placeCamera(); }
    paint();
  }
  update(first); resize(); loop();
  container.dataset.ready = '1';
  return {
    update,
    dispose() {
      cancelAnimationFrame(raf); ro.disconnect(); controls.dispose();
      renderer.domElement.removeEventListener('pointerdown', onDown); renderer.domElement.removeEventListener('pointerup', onUp);
      tileGeo.dispose(); dotGeo.dispose(); ringGeo.dispose(); squareGeo.dispose(); // pieces share geometry with the cached set: kept
      pmrem.dispose(); renderer.dispose(); renderer.domElement.remove();
    },
  };
}
