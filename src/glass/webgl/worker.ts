import { GLEngine, type Lens } from './GLEngine';
import { paintScene, type Background } from './scene';

export type Frame = {
  background?: Background;
  shapes?: Lens[];
  light: boolean;
  uniforms: Parameters<GLEngine['render']>;
};

// No animation loop here. With the main screen detached there is no work.
let engine: GLEngine;
self.onmessage = ({ data }: MessageEvent<OffscreenCanvas | Frame>) => {
  if (data instanceof OffscreenCanvas) {
    const gl = data.getContext('webgl2', {alpha:false, antialias:false, depth:false, stencil:false});
    if (!gl) throw new Error('WebGL2 unavailable');
    data.addEventListener('webglcontextlost', () => self.postMessage('lost'));
    engine = new GLEngine(gl);
    return;
  }
  if (data.background) {
    const { source, k } = paintScene(data.background);
    data.background.image?.close();
    engine.setBackground(source, k, !!data.background.image);
  }
  const inks = data.shapes && engine.uploadShapes(data.shapes, data.light);
  engine.render(...data.uniforms);
  self.postMessage(inks ?? 'done');
};
