import { FLAParser } from '../../vendor/fla-viewer/fla-parser';
import { FLARenderer } from '../../vendor/fla-viewer/renderer';
import { isLayerVisibleInFla } from '../../vendor/fla-viewer/layer-utils';

async function render() {
  const job = await (window as any).flaJob.read();
  const parser = new FLAParser();
  // Still thumbnails never need audio, video playback, or online fonts.
  (parser as any).parseSounds = async () => new Map();
  (parser as any).parseVideos = async () => new Map();
  (parser as any).loadBinarySounds = async () => {};
  const doc = await parser.parse(new Uint8Array(job.bytes));
  if (!Number.isFinite(doc.width * doc.height) || doc.width < 1 || doc.height < 1 || doc.width * doc.height > 32 * 1024 * 1024) throw new Error('stage-size');
  let selected: { scene: number; frame: number } | undefined;
  for (let scene = 0; scene < doc.timelines.length && !selected; scene++) {
    const timeline = doc.timelines[scene];
    let first = Infinity;
    for (let i = 0; i < timeline.layers.length; i++) {
      const layer = timeline.layers[i];
      if (!isLayerVisibleInFla(timeline.layers, i) || ['folder', 'guide', 'camera', 'mask'].includes(layer.layerType || '') || timeline.referenceLayers?.has(i)) continue;
      for (const frame of layer.frames) if (frame.elements.length && frame.index >= 0) first = Math.min(first, frame.index);
    }
    if (Number.isFinite(first)) selected = { scene, frame: first };
  }
  if (!selected) throw new Error('empty-stage');
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1400 / doc.width, 1400 / doc.height);
  canvas.width = Math.max(1, Math.round(doc.width * scale));
  canvas.height = Math.max(1, Math.round(doc.height * scale));
  const renderer = new FLARenderer(canvas);
  (renderer as any).ensureFontLoaded = () => {};
  (renderer as any).loadGoogleFont = async () => {};
  await renderer.setDocument(doc, true);
  (renderer as any).scale = scale;
  (renderer as any).currentScene = selected.scene;
  renderer.renderFrame(selected.frame);
  return {
    kind: 'image', dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height,
    scene: selected.scene + 1, frame: selected.frame + 1,
    source: `FLA 장면 미리보기 · 장면 ${selected.scene + 1}, 프레임 ${selected.frame + 1}${job.legacy ? ' · 구형 FLA는 일부 요소가 다를 수 있음' : ''}`,
  };
}
render().then(result => (window as any).flaJob.done(result)).catch(() => (window as any).flaJob.done({ kind: 'unavailable' }));
