import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { WorkerPool } from 'three/addons/utils/WorkerPool.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

const transparentPixel = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const localData = /^data:(?:image\/(?:png|gif|jpeg|bmp|webp|avif|ktx2|tiff)|application\/(?:octet-stream|gltf-buffer));base64,/i;
const decoder = new TextDecoder();

// Offline decoders staged next to the frontend (scripts/prepare-tauri.cjs).
// They are only fetched from the app's own origin when a model needs them.
const DRACO_PATH = new URL('../../engines/three/draco/', import.meta.url).href;
const BASIS_PATH = new URL('../../engines/three/basis/', import.meta.url).href;
const decoderFile = url => typeof url === 'string' && (url.startsWith(DRACO_PATH) || url.startsWith(BASIS_PATH));

// Works on every WebView2 build (Uint8Array.fromBase64 needs Chromium 140+).
export function decodeBase64(b64) {
  const clean = String(b64).replace(/[^A-Za-z0-9+/=]/g, '');
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(clean);
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// Reuse workers during a burst, but release WASM and the worker URL when idle.
const IDLE_MS = 30000;
const DECODE_MS = 15000;
function watchDecoder(worker, fail) {
  for (const type of ['error', 'messageerror']) {
    worker.addEventListener(type, event => {
      event.preventDefault();
      fail(new Error('Decoder worker ' + type));
    });
  }
  return worker;
}

class ModelDracoLoader extends DRACOLoader {
  deadlines = new Map();
  watched = new WeakSet();

  async _getWorker(id, cost) {
    const worker = await super._getWorker(id, cost);
    // Draco multiplexes tasks on each worker. Retire just the failed worker
    // so other models sharing this loader can finish on healthy workers.
    const fail = error => {
      const index = this.workerPool.indexOf(worker);
      if (index < 0) return;
      this.workerPool.splice(index, 1);
      worker.onmessage = null;
      worker.terminate();
      for (const task of Object.values(worker._callbacks)) task.reject(error);
    };
    if (!this.watched.has(worker)) {
      this.watched.add(worker);
      watchDecoder(worker, fail);
    }
    this.deadlines.set(id, setTimeout(() => fail(new Error('Draco decode timeout')), DECODE_MS));
    return worker;
  }

  _releaseTask(worker, id) {
    clearTimeout(this.deadlines.get(id));
    this.deadlines.delete(id);
    super._releaseTask(worker, id);
  }
}

let sharedDraco, dracoTimer, dracoUsers = 0;
function dracoLoader(cleanup) {
  clearTimeout(dracoTimer);
  if (!sharedDraco) {
    sharedDraco = new ModelDracoLoader();
    sharedDraco.setWorkerLimit(2);
    sharedDraco.setDecoderPath(DRACO_PATH);
    // setDecoderConfig() is deprecated (r187+) and warns; WASM is required
    // here so the decoder never falls back to the slower asm.js build.
    sharedDraco.decoderConfig = { type: 'wasm' };
  }
  dracoUsers++;
  cleanup.push(() => {
    if (--dracoUsers) return;
    dracoTimer = setTimeout(() => {
      const loader = sharedDraco;
      sharedDraco = null;
      // Initialization can finish after an unrelated part of a GLB failed.
      const release = () => loader.dispose();
      if (loader.decoderPending) loader.decoderPending.then(release, release);
      else release();
    }, IDLE_MS);
  });
  return sharedDraco;
}

// Three's WorkerPool drops queued work on dispose without settling callers.
// KTX2 owns a pool per parse, so fail all its running and queued requests.
class ModelTranscoderPool extends WorkerPool {
  pending = new Set();
  setWorkerCreator(create) {
    super.setWorkerCreator(() => watchDecoder(create(), error => this.fail(error)));
  }
  postMessage(message, transfer) {
    if (this.failure) return Promise.reject(this.failure);
    let cancel;
    const timer = setTimeout(() => this.fail(new Error('KTX2 decode timeout')), DECODE_MS);
    return new Promise((resolve, reject) => {
      this.pending.add(cancel = reject);
      super.postMessage(message, transfer).then(resolve, reject);
    }).finally(() => {
      clearTimeout(timer);
      this.pending.delete(cancel);
    });
  }
  fail(error) {
    if (this.failure) return;
    this.failure = error;
    for (const reject of this.pending) reject(error);
    super.dispose();
  }
  dispose() {
    this.fail(new Error('Model already disposed'));
  }
}

class ModelKTX2Loader extends KTX2Loader {
  constructor(manager) {
    super(manager);
    this.workerPool = new ModelTranscoderPool();
  }
  init() {
    if (this.closed) return Promise.reject(new Error('Model already disposed'));
    return super.init();
  }
  close() {
    this.closed = true;
    // Three counts initialized loaders only. Wait for the worker URL to exist.
    const release = () => this.dispose();
    this.transcoderPending?.then(release, release);
  }
}

// The preview service drops the URI of an external image it could not find
// (and reports it in missingTextures). GLTFLoader rejects a whole model for an
// image without URI or bufferView, so give such images a transparent pixel.
function missingImagePlaceholders(parser) {
  return {
    name: 'ALL_VIEWER_missing_images',
    beforeRoot() {
      for (const image of Array.isArray(parser.json.images) ? parser.json.images : []) {
        if (image && typeof image === 'object' && image.uri === undefined && image.bufferView === undefined) {
          image.uri = transparentPixel;
        }
      }
      return null;
    },
  };
}

function usesExtension(json, name) {
  return Array.isArray(json?.extensionsUsed) && json.extensionsUsed.includes(name);
}

function gltfJson(result, bytes) {
  try {
    if (result.format === 'gltf') return JSON.parse(decoder.decode(bytes));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 20 || view.getUint32(16, true) !== 0x4e4f534a) return null;
    const length = view.getUint32(12, true);
    if (20 + length > bytes.byteLength) return null;
    return JSON.parse(decoder.decode(bytes.subarray(20, 20 + length)));
  } catch { return null; }
}

function resourcePath(name) {
  const parts = [];
  for (const part of name.normalize('NFC').replaceAll('\\', '/').split('/')) {
    if (part === '.' || !part) continue;
    if (part === '..' && parts.length && parts.at(-1) !== '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function decodeName(name) {
  try { return decodeURIComponent(name); } catch { return name; }
}

// Bundled resources are matched by exact relative path, then case-insensitively,
// then by the longest matching path suffix and finally by a unique basename.
// FBX files often store absolute authoring paths (C:\Artist\Tex\Body.PNG), so
// only their tail can match. A lookup only ever yields a bundled data URL.
function resourceIndex(resources) {
  const exact = new Map(), folded = new Map(), names = new Map();
  for (const [key, url] of Object.entries(resources || {})) {
    if (typeof url !== 'string' || !localData.test(url)) continue;
    for (const candidate of new Set([resourcePath(key), resourcePath(decodeName(key))])) {
      if (!candidate) continue;
      exact.set(candidate, url);
      const lower = candidate.toLowerCase();
      if (!folded.has(lower)) folded.set(lower, url);
      const base = lower.slice(lower.lastIndexOf('/') + 1);
      // Two different bundled files with the same basename make it ambiguous.
      names.set(base, names.has(base) && names.get(base) !== url ? null : url);
    }
  }
  return raw => {
    if (!raw || /[\u0000-\u001f\u007f]/.test(raw)) return null;
    let name = decodeName(String(raw).replace(/^file:\/\/\/?/i, ''));
    // Any URL scheme (http:, blob:, data:…) is refused; single letters are drives.
    if (/^[a-z][a-z0-9+.-]+:/i.test(name)) return null;
    name = name.replace(/^[a-z]:/i, '').replace(/[?#].*$/, '');
    const normal = resourcePath(name);
    if (!normal) return null;
    if (exact.has(normal)) return exact.get(normal);
    const parts = normal.toLowerCase().split('/').filter(part => part !== '..');
    for (let start = 0; start < parts.length - 1; start++) {
      const tail = parts.slice(start).join('/');
      if (folded.has(tail)) return folded.get(tail);
    }
    return names.get(parts.at(-1)) || null;
  };
}

function localManager(resources) {
  const manager = new THREE.LoadingManager();
  const lookup = resourceIndex(resources);
  const blobs = new Set();
  let closed = false;
  manager.objectURLs = {
    createObjectURL(blob) {
      if (closed) throw new Error('Model already disposed');
      const url = URL.createObjectURL(blob);
      blobs.add(url);
      return url;
    },
    revokeObjectURL(url) {
      if (blobs.delete(url)) URL.revokeObjectURL(url);
    },
  };
  manager.setURLModifier(url => {
    if (blobs.has(url) || localData.test(url) || decoderFile(url)) return url;
    return lookup(url) || transparentPixel;
  });
  return { manager, close() {
    closed = true;
    for (const url of blobs) manager.objectURLs.revokeObjectURL(url);
  } };
}

function defaultMaterial() {
  return new THREE.MeshStandardMaterial({ color: 0xbcc7dc, roughness: 0.7, side: THREE.DoubleSide });
}

function mmdMesh(data, manager) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(data.positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(data.normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(data.uvs, 2));
  geometry.setIndex(data.indices);
  for (const group of data.groups) geometry.addGroup(group.start, group.count, group.materialIndex);
  const loader = new THREE.TextureLoader(manager);
  const textures = new Map();
  const materials = data.materials.map(({ name, diffuse, textureDataUrl }) => {
    const [r, g, b, alpha] = diffuse;
    const material = new THREE.MeshStandardMaterial({
      name, color: new THREE.Color(r, g, b), opacity: alpha,
      transparent: alpha < 1, roughness: 0.8, side: THREE.DoubleSide,
    });
    if (textureDataUrl) {
      if (!textures.has(textureDataUrl)) {
        const texture = loader.load(textureDataUrl);
        texture.flipY = false;
        texture.colorSpace = THREE.SRGBColorSpace;
        textures.set(textureDataUrl, texture);
      }
      material.map = textures.get(textureDataUrl);
    }
    return material;
  });
  const mesh = new THREE.Mesh(geometry, materials.length ? materials : defaultMaterial());
  mesh.scale.z = -1; // MMD coordinates are left-handed.
  return mesh;
}

function objModel(bytes, resources, manager) {
  const materials = new Map();
  for (const [key, url] of Object.entries(resources || {})) {
    if (!/\.mtl$/i.test(key) || !url.startsWith('data:text/plain;base64,')) continue;
    const source = decoder.decode(decodeBase64(url.slice(url.indexOf(',') + 1)));
    const directory = key.slice(0, key.lastIndexOf('/') + 1);
    const library = new MTLLoader(manager).parse(source, directory);
    for (const name of Object.keys(library.materialsInfo)) materials.set(name, library);
  }
  const loader = new OBJLoader(manager);
  if (materials.size) loader.setMaterials({ create: name => materials.get(name)?.create(name) });
  return loader.parse(decoder.decode(bytes));
}

function forMaterials(object, visit) {
  if (Array.isArray(object.material)) object.material.forEach(visit);
  else if (object.material) visit(object.material);
}

function disposeObjects(objects) {
  const disposable = new Set();
  const images = new Set();
  for (const root of objects) {
    root.traverse(object => {
      if (object.geometry) disposable.add(object.geometry);
      if (object.skeleton) disposable.add(object.skeleton);
      if (object.isInstancedMesh) disposable.add(object);
      if (object.shadow?.dispose) disposable.add(object.shadow);
      forMaterials(object, material => {
        if (disposable.has(material)) return;
        disposable.add(material);
        for (const value of Object.values(material)) {
          if (!value?.isTexture) continue;
          disposable.add(value);
          if (value.image?.close) images.add(value.image);
        }
      });
    });
  }
  for (const resource of disposable) resource.dispose();
  for (const image of images) image.close();
}

async function parseModel(result, manager, roots, renderer, cleanup = []) {
  if (result.meshData) return mmdMesh(result.meshData, manager);
  const bytes = result.bytes;
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength) throw new Error('Missing model bytes');
  const binary = () => bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer : bytes.slice().buffer;
  switch (result.format) {
    case 'glb': case 'vrm': case 'gltf': {
      const loader = new GLTFLoader(manager).register(missingImagePlaceholders);
      const json = gltfJson(result, bytes);
      if (usesExtension(json, 'KHR_draco_mesh_compression')) loader.setDRACOLoader(dracoLoader(cleanup));
      if (usesExtension(json, 'EXT_meshopt_compression') || usesExtension(json, 'KHR_meshopt_compression')) {
        await MeshoptDecoder.ready;
        loader.setMeshoptDecoder(MeshoptDecoder);
      }
      if (renderer && usesExtension(json, 'KHR_texture_basisu')) {
        // Uses this parse's manager so external .ktx2 files resolve only to
        // bundled resources; the transcoder itself loads from DRACO/BASIS_PATH.
        const ktx2 = new ModelKTX2Loader(manager).setWorkerLimit(2).setTranscoderPath(BASIS_PATH).detectSupport(renderer);
        cleanup.push(() => ktx2.close());
        loader.setKTX2Loader(ktx2);
      }
      const asset = await loader.parseAsync(result.format === 'gltf' ? decoder.decode(bytes) : binary(), '');
      for (const scene of asset.scenes) if (scene) roots.add(scene);
      // GLTFLoader treats rejected textures as missing optional images.
      if (loader.ktx2Loader?.workerPool.failure) throw loader.ktx2Loader.workerPool.failure;
      if (!asset.scene) throw new Error('Missing model scene');
      return asset.scene;
    }
    case 'obj': return objModel(bytes, result.resources, manager);
    case 'fbx': return new FBXLoader(manager).parse(binary(), '');
    case 'stl': {
      const geometry = new STLLoader(manager).parse(binary());
      const material = defaultMaterial();
      material.vertexColors = !!geometry.getAttribute('color');
      if (material.vertexColors) material.color.set(0xffffff);
      return new THREE.Mesh(geometry, material);
    }
    default: throw new Error('Unsupported model format');
  }
}

async function buildSceneContent(result, signal, renderer) {
  signal?.throwIfAborted();
  const roots = new Set();
  const cleanup = [];
  const { manager, close } = localManager(result.resources);
  signal?.addEventListener('abort', close, { once: true });
  const loaded = new Promise(resolve => { manager.onLoad = resolve; });
  // OBJ, MMD and FBX return their scene before their images finish loading.
  manager.itemStart('model');
  try {
    const model = await parseModel(result, manager, roots, renderer, cleanup);
    roots.add(model);
    manager.itemEnd('model');
    signal?.throwIfAborted();
    await loaded;
    signal?.throwIfAborted();
    const bounds = new THREE.Box3().setFromObject(model);
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const longest = Math.max(size.x, size.y, size.z);
    if (bounds.isEmpty() || !Number.isFinite(longest)) throw new Error('Model has no visible geometry');
    const group = new THREE.Group();
    const scale = 2 / (longest || 1);
    group.add(model);
    group.scale.setScalar(scale);
    group.position.copy(center).multiplyScalar(-scale);
    let vertices = 0, faces = 0;
    model.traverse(object => {
      const position = object.geometry?.getAttribute('position');
      if (!position) return;
      const instances = object.isInstancedMesh ? object.count : 1;
      vertices += position.count * instances;
      if (object.isMesh) faces += Math.floor((object.geometry.index?.count ?? position.count) / 3) * instances;
    });
    return { group, floor: -size.y * scale / 2, radius: size.length() * scale / 2 || 1,
      stats: { vertices, faces }, dispose: () => disposeObjects(roots) };
  } catch (error) {
    disposeObjects(roots);
    throw error;
  } finally {
    signal?.removeEventListener('abort', close);
    close();
    // Textures are transcoded by now; KTX2 workers are not kept per model.
    for (const done of cleanup) { try { done(); } catch { /* already disposed */ } }
  }
}

// Studio lighting per page theme. The light theme keeps the original bright
// product-shot balance; the dark theme lowers the sky fill and lifts the rim so
// silhouettes stay readable against a dark panel without blowing out albedo.
const THEMES = {
  light: {
    grid: [0x9297ae, 0xb9bed0],
    hemisphere: [0xfffaf4, 0x8992ac, 1.6],
    lights: [[0xfff1df, 2.4], [0xc1d5ff, 1.5], [0xffffff, 1.8]],
  },
  dark: {
    grid: [0x3d445a, 0x292e3f],
    hemisphere: [0xe6ebff, 0x2a3042, 1.25],
    lights: [[0xfff1df, 2.6], [0xa9c2ff, 1.3], [0xdfe6ff, 2.3]],
  },
};
const LIGHT_POSITIONS = [[4, 6, 4], [-4, 2, 1], [1, 4, -5]];

export function pageTheme() {
  const theme = globalThis.document?.documentElement?.dataset?.theme;
  return theme === 'dark' ? 'dark' : 'light';
}

function normalTheme(theme) {
  return theme === 'dark' ? 'dark' : 'light';
}

function studio(model, theme = 'light') {
  const scene = new THREE.Scene();
  const hemisphere = new THREE.HemisphereLight();
  const lights = LIGHT_POSITIONS.map(([x, y, z]) => {
    const light = new THREE.DirectionalLight();
    light.position.set(x, y, z);
    return light;
  });
  scene.add(model, hemisphere, ...lights);
  function applyLighting(name) {
    const palette = THEMES[normalTheme(name)];
    const [sky, ground, strength] = palette.hemisphere;
    hemisphere.color.setHex(sky);
    hemisphere.groundColor.setHex(ground);
    hemisphere.intensity = strength;
    palette.lights.forEach(([color, intensity], index) => {
      lights[index].color.setHex(color);
      lights[index].intensity = intensity;
    });
  }
  applyLighting(theme);
  scene.userData.applyLighting = applyLighting;
  return scene;
}

function makeGrid(theme) {
  const [center, lines] = THEMES[normalTheme(theme)].grid;
  return new THREE.GridHelper(6, 20, center, lines);
}

function frameCamera(camera, radius) {
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  const angle = Math.min(halfFov, Math.atan(Math.tan(halfFov) * camera.aspect));
  const distance = 1.1 * radius / Math.sin(angle);
  camera.position.set(0.65, 0.4, 1).setLength(distance);
  camera.lookAt(0, 0, 0);
  camera.updateProjectionMatrix();
}

function releaseRenderer(renderer) {
  if (!renderer) return;
  try { renderer.dispose(); }
  finally {
    renderer.forceContextLoss();
    renderer.domElement.width = renderer.domElement.height = 0;
  }
}

let sharedRenderer, thumbnailTimer;
let thumbnailQueue = Promise.resolve();

function releaseThumbnailRenderer() {
  const renderer = sharedRenderer;
  sharedRenderer = null;
  releaseRenderer(renderer);
}

export function renderModelThumbnail(result) {
  const next = thumbnailQueue.then(async () => {
    clearTimeout(thumbnailTimer);
    let content;
    try {
      if (!sharedRenderer || sharedRenderer.getContext().isContextLost()) {
        releaseThumbnailRenderer();
        sharedRenderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
        sharedRenderer.setClearColor(0x000000, 0);
        sharedRenderer.setSize(360, 270, false);
      }
      content = await buildSceneContent(result, undefined, sharedRenderer);
      const camera = new THREE.PerspectiveCamera(36, 4 / 3, 0.01, 100);
      frameCamera(camera, content.radius);
      sharedRenderer.render(studio(content.group), camera);
      if (sharedRenderer.getContext().isContextLost()) return null;
      return sharedRenderer.domElement.toDataURL('image/png');
    } catch {
      return null;
    } finally {
      thumbnailTimer = setTimeout(releaseThumbnailRenderer, IDLE_MS);
      content?.dispose();
      sharedRenderer?.renderLists.dispose();
    }
  });
  thumbnailQueue = next.then(() => undefined, () => undefined);
  return next;
}

export async function mountModelViewer(canvas, result, { onStats, onInteract, signal, theme } = {}) {
  let renderer, controls, grid, frame, content, scene;
  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    signal?.removeEventListener('abort', dispose);
    cancelAnimationFrame(frame);
    try {
      controls?.dispose();
      content?.dispose();
      grid?.dispose();
      scene?.clear();
    } finally {
      releaseRenderer(renderer);
    }
  }
  try {
    signal?.throwIfAborted();
    // The renderer exists before parsing so KTX2Loader can pick GPU formats.
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true });
    signal?.addEventListener('abort', dispose, { once: true });
    renderer.setClearColor(0x000000, 0);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    content = await buildSceneContent(result, signal, renderer);
    if (disposed) content.dispose();
    signal?.throwIfAborted();
    let currentTheme = normalTheme(theme ?? pageTheme());
    scene = studio(content.group, currentTheme);
    grid = makeGrid(currentTheme);
    grid.position.y = content.floor - 0.005;
    scene.add(grid);
    const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 200);
    controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true;
    controls.minDistance = 0.1;
    controls.maxDistance = 80;
    controls.autoRotate = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    controls.autoRotateSpeed = 1;
    let interacted = false;
    // On-demand rendering: the loop runs only while auto-rotating, while the
    // user drags/zooms, during damping inertia and for a few settle frames
    // afterwards. An idle or paused viewer draws nothing and leaves the GPU idle.
    const SETTLE_FRAMES = 6;
    let paused = false, settle = 0, last = performance.now();
    function draw(now) {
      frame = 0;
      if (disposed || paused) return;
      const moved = controls.update(Math.min(Math.max(0, now - last) / 1000, 0.1));
      last = now;
      renderer.render(scene, camera);
      if (moved || controls.autoRotate) settle = SETTLE_FRAMES;
      else settle--;
      if (settle > 0 && !frame) frame = requestAnimationFrame(draw);
    }
    function requestRender() {
      if (disposed || paused) return;
      settle = SETTLE_FRAMES;
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(draw);
    }
    function setPaused(on) {
      if (disposed || paused === !!on) return;
      paused = !!on;
      if (paused) {
        cancelAnimationFrame(frame);
        frame = 0;
      } else requestRender();
    }
    const interact = () => {
      interacted = true;
      controls.removeEventListener('start', interact);
      onInteract?.();
    };
    controls.addEventListener('start', interact);
    function resetCamera() {
      // Consume the previous drag's damping before restoring the camera pose.
      controls.enableDamping = false;
      controls.update(0);
      controls.enableDamping = true;
      controls.target.set(0, 0, 0);
      frameCamera(camera, content.radius);
      controls.update(0);
      if (!disposed) renderer.render(scene, camera);
      requestRender();
    }
    function resize(width, height) {
      if (disposed || !(width > 0 && height > 0)) return;
      renderer.setSize(Math.round(width), Math.round(height), false);
      camera.aspect = width / height;
      if (!interacted) resetCamera();
      else camera.updateProjectionMatrix();
      requestRender();
    }
    resize(canvas.clientWidth || 360, canvas.clientHeight || 270);
    // Pointer and wheel handlers call controls.update(), which emits 'change'.
    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', requestRender);
    cancelAnimationFrame(frame);
    frame = 0;
    draw(performance.now());
    onStats?.(content.stats);
    return {
      setWireframe(on) {
        content.group.traverse(object => forMaterials(object, material => {
          if ('wireframe' in material) material.wireframe = !!on;
        }));
        if (!disposed) renderer.render(scene, camera);
        requestRender();
      },
      setGrid(on) {
        grid.visible = !!on;
        if (!disposed) renderer.render(scene, camera);
        requestRender();
      },
      setAutoRotate(on) { controls.autoRotate = !!on; requestRender(); },
      // Swaps the grid colors and light balance for the page theme and draws
      // one frame, so a paused or idle viewer still reflects the change.
      setTheme(next) {
        const name = normalTheme(next ?? pageTheme());
        if (disposed || name === currentTheme) return;
        currentTheme = name;
        scene.userData.applyLighting(name);
        const visible = grid.visible;
        scene.remove(grid);
        grid.dispose();
        grid = makeGrid(name);
        grid.visible = visible;
        grid.position.y = content.floor - 0.005;
        scene.add(grid);
        if (!disposed) renderer.render(scene, camera);
        if (!paused) requestRender();
      },
      get theme() { return currentTheme; },
      setPaused, resetCamera, resize, dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
