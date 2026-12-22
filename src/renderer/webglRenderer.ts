import type { BlendMode } from 'ag-psd';
import { buildGradientLut } from '../core/color/gradient.ts';
import { blendModeToShaderInt } from '../core/psd/blendModes.ts';
import type { GradientMapConfig, PsdDocumentModel, PsdLayerNode } from '../core/types.ts';
import { compositeLayersCpu, type CompositorLayerInput } from './compositorCpu.ts';

const VERT_SRC = `#version 300 es
precision highp float;
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const BLIT_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  // Flip Y when presenting FBO (origin bottom-left) to standard screen coords
  outColor = texture(uTex, vec2(vUv.x, 1.0 - vUv.y));
}
`;

const COMPOSITE_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;

uniform sampler2D uDestTex;
uniform sampler2D uLayerTex;
uniform sampler2D uClipTex;
uniform sampler2D uLutTex;

uniform vec4 uLayerRect;     // left, top, width, height in normalized canvas space [0..1] (top-down)
uniform float uOpacity;
uniform int uBlendMode;
uniform int uUseClip;
uniform float uClipOpacity;
uniform int uHasGradient;
uniform float uGradStrength;
uniform int uGrayMode;       // 0=luma709, 1=oklabL, 2=desaturate
uniform int uPreserveLum;

out vec4 outColor;

float srgbToLinear(float c) {
  return c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4);
}
float linearToSrgb(float c) {
  c = clamp(c, 0.0, 1.0);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1.0 / 2.4) - 0.055;
}

vec3 rgbToOkLab(vec3 c) {
  vec3 lin = vec3(srgbToLinear(c.r), srgbToLinear(c.g), srgbToLinear(c.b));
  float l = 0.4122214708 * lin.r + 0.5363325363 * lin.g + 0.0514459929 * lin.b;
  float m = 0.2119034982 * lin.r + 0.6806995451 * lin.g + 0.1073969566 * lin.b;
  float s = 0.0883024619 * lin.r + 0.2817188376 * lin.g + 0.6299787005 * lin.b;
  float l_ = pow(max(l, 0.0), 1.0 / 3.0);
  float m_ = pow(max(m, 0.0), 1.0 / 3.0);
  float s_ = pow(max(s, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  );
}

vec3 okLabToRgb(vec3 lab) {
  float l_ = lab.x + 0.3963377774 * lab.y + 0.2158037573 * lab.z;
  float m_ = lab.x - 0.1055613458 * lab.y - 0.0638541728 * lab.z;
  float s_ = lab.x - 0.0894841775 * lab.y - 1.2914855480 * lab.z;
  float l = l_ * l_ * l_;
  float m = m_ * m_ * m_;
  float s = s_ * s_ * s_;
  float lr =  4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  float lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  float lb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return vec3(linearToSrgb(lr), linearToSrgb(lg), linearToSrgb(lb));
}

float colorBurnCh(float cb, float cs) {
  if (cb >= 1.0) return 1.0;
  if (cs <= 0.00001) return 0.0;
  return 1.0 - min(1.0, (1.0 - cb) / cs);
}

float colorDodgeCh(float cb, float cs) {
  if (cb <= 0.0) return 0.0;
  if (cs >= 0.99999) return 1.0;
  return min(1.0, cb / (1.0 - cs));
}

float blendSeparable(int mode, float cb, float cs) {
  if (mode == 1) return cb * cs; // multiply
  if (mode == 2) return min(cb, cs); // darken
  if (mode == 3) return colorBurnCh(cb, cs); // color burn
  if (mode == 4) return max(0.0, cb + cs - 1.0); // linear burn
  if (mode == 6) return max(cb, cs); // lighten
  if (mode == 7) return 1.0 - (1.0 - cb) * (1.0 - cs); // screen
  if (mode == 8) return colorDodgeCh(cb, cs); // color dodge
  if (mode == 9) return min(1.0, cb + cs); // linear dodge (Add)
  if (mode == 11) return cb < 0.5 ? 2.0 * cb * cs : 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs); // overlay
  if (mode == 12) {
    if (cs <= 0.5) return cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb);
    float d = cb <= 0.25 ? ((16.0 * cb - 12.0) * cb + 4.0) * cb : sqrt(cb);
    return cb + (2.0 * cs - 1.0) * (d - cb);
  } // soft light
  if (mode == 13) return cs < 0.5 ? 2.0 * cb * cs : 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs); // hard light
  if (mode == 14) return cs <= 0.5 ? colorBurnCh(cb, 2.0 * cs) : colorDodgeCh(cb, 2.0 * cs - 1.0); // vivid light
  if (mode == 15) return clamp(cb + 2.0 * cs - 1.0, 0.0, 1.0); // linear light
  if (mode == 16) return cs <= 0.5 ? min(cb, 2.0 * cs) : max(cb, 2.0 * cs - 1.0); // pin light
  if (mode == 17) return (cb + cs) >= 1.0 ? 1.0 : 0.0; // hard mix
  if (mode == 18) return abs(cb - cs); // difference
  if (mode == 19) return cb + cs - 2.0 * cb * cs; // exclusion
  if (mode == 20) return max(0.0, cb - cs); // subtract
  if (mode == 21) return cb <= 0.0 ? 0.0 : (cs <= 0.00001 ? 1.0 : min(1.0, cb / cs)); // divide
  return cs;
}

float pdfLum(vec3 c) {
  return dot(c, vec3(0.30, 0.59, 0.11));
}

float pdfSat(vec3 c) {
  return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
}

vec3 clipPdfColor(vec3 c) {
  float l = pdfLum(c);
  float n = min(c.r, min(c.g, c.b));
  float x = max(c.r, max(c.g, c.b));
  if (n < 0.0) {
    c = l + (c - l) * l / max(0.00001, l - n);
  }
  if (x > 1.0) {
    c = l + (c - l) * (1.0 - l) / max(0.00001, x - l);
  }
  return clamp(c, 0.0, 1.0);
}

vec3 setPdfLum(vec3 c, float targetLum) {
  float d = targetLum - pdfLum(c);
  return clipPdfColor(c + vec3(d));
}

vec3 setPdfSat(vec3 c, float s) {
  float cmin = min(c.r, min(c.g, c.b));
  float cmax = max(c.r, max(c.g, c.b));
  if (cmax <= cmin) return vec3(0.0);
  return (c - vec3(cmin)) * (s / (cmax - cmin));
}

vec3 blendRgb(int mode, vec3 cb, vec3 cs) {
  if (mode == 0) return cs;
  if (mode == 5) return pdfLum(cs) < pdfLum(cb) ? cs : cb; // darker color
  if (mode == 10) return pdfLum(cs) > pdfLum(cb) ? cs : cb; // lighter color
  if (mode == 22) return setPdfLum(setPdfSat(cs, pdfSat(cb)), pdfLum(cb)); // hue
  if (mode == 23) return setPdfLum(setPdfSat(cb, pdfSat(cs)), pdfLum(cb)); // saturation
  if (mode == 24) return setPdfLum(cs, pdfLum(cb)); // color
  if (mode == 25) return setPdfLum(cb, pdfLum(cs)); // luminosity
  return vec3(
    blendSeparable(mode, cb.r, cs.r),
    blendSeparable(mode, cb.g, cs.g),
    blendSeparable(mode, cb.b, cs.b)
  );
}

void main() {
  vec4 dest = texture(uDestTex, vUv);

  // vUv is in top-down FBO space (we render top-down inside FBOs, flip once on final blit)
  vec2 localUv = (vUv - uLayerRect.xy) / uLayerRect.zw;
  if (localUv.x < 0.0 || localUv.x > 1.0 || localUv.y < 0.0 || localUv.y > 1.0) {
    outColor = dest;
    return;
  }

  vec4 src = texture(uLayerTex, localUv);
  float sa = src.a * uOpacity;

  if (uUseClip == 1) {
    vec4 clipSample = texture(uClipTex, vUv);
    sa *= clipSample.a * uClipOpacity;
  }

  if (sa <= 0.0001) {
    outColor = dest;
    return;
  }

  vec3 sRgb = src.rgb;
  if (uHasGradient == 1 && uGradStrength > 0.0) {
    float lum = 0.0;
    if (uGrayMode == 0) {
      lum = clamp(0.2126 * sRgb.r + 0.7152 * sRgb.g + 0.0722 * sRgb.b, 0.0, 1.0);
    } else if (uGrayMode == 2) {
      lum = clamp((max(sRgb.r, max(sRgb.g, sRgb.b)) + min(sRgb.r, min(sRgb.g, sRgb.b))) * 0.5, 0.0, 1.0);
    } else {
      lum = clamp(rgbToOkLab(sRgb).x, 0.0, 1.0);
    }
    vec3 mapped = texture(uLutTex, vec2(lum, 0.5)).rgb;
    if (uPreserveLum == 1) {
      vec3 srcLab = rgbToOkLab(sRgb);
      vec3 mapLab = rgbToOkLab(mapped);
      mapped = okLabToRgb(vec3(srcLab.x, mapLab.y, mapLab.z));
    }
    sRgb = mix(sRgb, mapped, clamp(uGradStrength, 0.0, 1.0));
  }

  float da = dest.a;
  if (da <= 0.0001) {
    outColor = vec4(sRgb, sa);
    return;
  }

  vec3 blended = blendRgb(uBlendMode, dest.rgb, sRgb);

  float outA = sa + da * (1.0 - sa);
  vec3 cMix = (1.0 - da) * sRgb + da * blended;
  vec3 outRgb = (sa * cMix + da * (1.0 - sa) * dest.rgb) / max(outA, 0.00001);
  outColor = vec4(clamp(outRgb, 0.0, 1.0), clamp(outA, 0.0, 1.0));
}
`;

const CLIP_COPY_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uLayerTex;
uniform vec4 uLayerRect;
out vec4 outColor;
void main() {
  vec2 localUv = (vUv - uLayerRect.xy) / uLayerRect.zw;
  if (localUv.x < 0.0 || localUv.x > 1.0 || localUv.y < 0.0 || localUv.y > 1.0) {
    outColor = vec4(0.0);
    return;
  }
  outColor = texture(uLayerTex, localUv);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('WebGL2 createShader failed');
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${log}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vert: string, frag: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vert);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, frag);
  const prog = gl.createProgram();
  if (!prog) throw new Error('WebGL2 createProgram failed');
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(prog) ?? 'unknown link error';
    gl.deleteProgram(prog);
    throw new Error(`Program link error: ${log}`);
  }
  return prog;
}

function createEmptyTexture(gl: WebGL2RenderingContext, width: number, height: number): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error('WebGL2 createTexture failed');
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  return tex;
}

interface FrameTarget {
  readonly fbo: WebGLFramebuffer;
  readonly tex: WebGLTexture;
}

export interface LayerPixelOverride {
  readonly pixels: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
  readonly left: number;
  readonly top: number;
}

export interface RenderLayerSpec {
  readonly id: string;
  readonly visible: boolean;
  readonly opacity: number;
  readonly blendMode: BlendMode;
  readonly clipping: boolean;
}

/**
 * Hardware-accelerated WebGL2 real-time PSD + Gradient Map + Paint Layer compositor.
 * Supports all 26 Procreate blend modes, live per-layer pixel updates, and CPU fallback.
 */
export class PsdPreviewRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private readonly usingWebGL: boolean;

  private compositeProg: WebGLProgram | null = null;
  private blitProg: WebGLProgram | null = null;
  private clipCopyProg: WebGLProgram | null = null;
  private quadVao: WebGLVertexArrayObject | null = null;
  private quadVbo: WebGLBuffer | null = null;

  private pingA: FrameTarget | null = null;
  private pingB: FrameTarget | null = null;
  private clipTarget: FrameTarget | null = null;
  private lutTex: WebGLTexture | null = null;
  private lastCompositeTarget: FrameTarget | null = null;

  private fboWidth = 0;
  private fboHeight = 0;
  private currentDoc: PsdDocumentModel | null = null;
  private layerTextures = new Map<string, WebGLTexture>();
  private overrideTextures = new Map<string, { tex: WebGLTexture; meta: LayerPixelOverride }>();
  private layerMap = new Map<string, PsdLayerNode>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true,
        premultipliedAlpha: false,
        antialias: false,
        preserveDrawingBuffer: true,
      });
    } catch {
      gl = null;
    }

    if (gl) {
      try {
        this.gl = gl;
        this.initGlResources(gl);
        this.usingWebGL = true;
        return;
      } catch {
        this.gl = null;
      }
    }

    this.usingWebGL = false;
    this.ctx2d = canvas.getContext('2d');
  }

  public isWebGL2Active(): boolean {
    return this.usingWebGL;
  }

  private initGlResources(gl: WebGL2RenderingContext): void {
    this.compositeProg = createProgram(gl, VERT_SRC, COMPOSITE_FRAG_SRC);
    this.blitProg = createProgram(gl, VERT_SRC, BLIT_FRAG_SRC);
    this.clipCopyProg = createProgram(gl, VERT_SRC, CLIP_COPY_FRAG_SRC);

    this.quadVao = gl.createVertexArray();
    this.quadVbo = gl.createBuffer();
    gl.bindVertexArray(this.quadVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.lutTex = createEmptyTexture(gl, 256, 1);
  }

  private ensureFrameTargets(width: number, height: number): void {
    const gl = this.gl;
    if (!gl) return;
    if (this.fboWidth === width && this.fboHeight === height && this.pingA && this.pingB && this.clipTarget) {
      return;
    }
    this.releaseFrameTargets();

    const makeTarget = (): FrameTarget => {
      const tex = createEmptyTexture(gl, width, height);
      const fbo = gl.createFramebuffer();
      if (!fbo) throw new Error('WebGL2 createFramebuffer failed');
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { fbo, tex };
    };

    this.pingA = makeTarget();
    this.pingB = makeTarget();
    this.clipTarget = makeTarget();
    this.lastCompositeTarget = this.pingA;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.fboWidth = width;
    this.fboHeight = height;
  }

  private releaseFrameTargets(): void {
    const gl = this.gl;
    if (!gl) return;
    for (const target of [this.pingA, this.pingB, this.clipTarget]) {
      if (!target) continue;
      gl.deleteFramebuffer(target.fbo);
      gl.deleteTexture(target.tex);
    }
    this.pingA = null;
    this.pingB = null;
    this.clipTarget = null;
    this.lastCompositeTarget = null;
    this.fboWidth = 0;
    this.fboHeight = 0;
  }

  private clearLayerTextures(): void {
    const gl = this.gl;
    if (gl) {
      for (const tex of this.layerTextures.values()) {
        gl.deleteTexture(tex);
      }
      for (const entry of this.overrideTextures.values()) {
        gl.deleteTexture(entry.tex);
      }
    }
    this.layerTextures.clear();
    this.overrideTextures.clear();
  }

  /**
   * Uploads all preview-resolution PSD layers once to GPU textures.
   */
  public loadDocument(doc: PsdDocumentModel | null): void {
    this.clearLayerTextures();
    this.layerMap.clear();
    this.currentDoc = doc;

    if (!doc) return;
    this.canvas.width = doc.previewWidth;
    this.canvas.height = doc.previewHeight;

    for (const layer of doc.layers) {
      this.layerMap.set(layer.id, layer);
    }

    const gl = this.gl;
    if (!gl) return;

    this.ensureFrameTargets(doc.previewWidth, doc.previewHeight);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);

    for (const id of doc.renderOrderIds) {
      const layer = this.layerMap.get(id);
      if (!layer || !layer.previewPixels || layer.previewWidth <= 0 || layer.previewHeight <= 0) {
        continue;
      }
      const tex = gl.createTexture();
      if (!tex) continue;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        layer.previewWidth,
        layer.previewHeight,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        layer.previewPixels,
      );
      this.layerTextures.set(id, tex);
    }
  }

  /**
   * Uploads or updates a single layer's live painted/custom pixel buffer without reloading the PSD.
   */
  public setLayerPixelOverride(layerId: string, override: LayerPixelOverride | null): void {
    const gl = this.gl;
    const existing = this.overrideTextures.get(layerId);

    if (!override) {
      if (existing) {
        gl?.deleteTexture(existing.tex);
        this.overrideTextures.delete(layerId);
      }
      return;
    }

    if (!gl) {
      this.overrideTextures.set(layerId, {
        tex: null as unknown as WebGLTexture,
        meta: override,
      });
      return;
    }

    const tex = existing?.tex ?? gl.createTexture();
    if (!tex) return;

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      override.width,
      override.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      override.pixels,
    );
    this.overrideTextures.set(layerId, { tex, meta: override });
  }

  public syncLayerPixelOverrides(overrides: ReadonlyMap<string, LayerPixelOverride>): void {
    for (const id of [...this.overrideTextures.keys()]) {
      if (!overrides.has(id)) {
        this.setLayerPixelOverride(id, null);
      }
    }
    for (const [id, meta] of overrides.entries()) {
      const prev = this.overrideTextures.get(id)?.meta;
      if (prev !== meta) {
        this.setLayerPixelOverride(id, meta);
      }
    }
  }

  /**
   * Reads back the latest rendered composite canvas as top-down RGBA bytes
   * (used by Reference-All-Layers Paint Bucket and Canvas Eyedropper).
   */
  public readCompositePixels(): Uint8ClampedArray | null {
    const doc = this.currentDoc;
    if (!doc) return null;
    const w = doc.previewWidth;
    const h = doc.previewHeight;

    if (this.gl && this.lastCompositeTarget) {
      const gl = this.gl;
      const out = new Uint8Array(w * h * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.lastCompositeTarget.fbo);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, out);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return new Uint8ClampedArray(out.buffer);
    }

    if (this.ctx2d) {
      return this.ctx2d.getImageData(0, 0, w, h).data;
    }
    return null;
  }

  public render(params: {
    readonly gradientMaps: Record<string, GradientMapConfig>;
    readonly visibilityOverrides: Record<string, boolean>;
    readonly renderLayers?: readonly RenderLayerSpec[];
    readonly bypassGradientMaps?: boolean;
  }): void {
    const doc = this.currentDoc;
    if (!doc) return;

    const effectiveVis = this.computeEffectiveVisibility(doc, params.visibilityOverrides);
    const layerSpecs: readonly RenderLayerSpec[] =
      params.renderLayers ??
      doc.renderOrderIds
        .map((id) => {
          const layer = this.layerMap.get(id);
          if (!layer) return null;
          return {
            id,
            visible: effectiveVis.get(id) ?? layer.effectiveVisible,
            opacity: layer.opacity,
            blendMode: layer.blendMode,
            clipping: layer.clipping,
          };
        })
        .filter((item): item is RenderLayerSpec => item !== null);

    if (
      !this.gl ||
      !this.compositeProg ||
      !this.blitProg ||
      !this.clipCopyProg ||
      !this.pingA ||
      !this.pingB ||
      !this.clipTarget ||
      !this.lutTex
    ) {
      this.renderCpuFallback(doc, layerSpecs, params.gradientMaps, Boolean(params.bypassGradientMaps));
      return;
    }

    const gl = this.gl;
    const w = doc.previewWidth;
    const h = doc.previewHeight;
    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.quadVao);

    // Clear pingA (current composite destination)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pingA.fbo);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    let readTarget = this.pingA;
    let writeTarget = this.pingB;
    let clipBaseVisible = false;
    let clipBaseOpacity = 1;

    for (const spec of layerSpecs) {
      const ovEntry = this.overrideTextures.get(spec.id);
      const baseLayer = this.layerMap.get(spec.id);
      const tex = ovEntry ? ovEntry.tex : this.layerTextures.get(spec.id);
      const left = ovEntry ? ovEntry.meta.left : baseLayer?.previewLeft ?? 0;
      const top = ovEntry ? ovEntry.meta.top : baseLayer?.previewTop ?? 0;
      const lw = ovEntry ? ovEntry.meta.width : baseLayer?.previewWidth ?? 0;
      const lh = ovEntry ? ovEntry.meta.height : baseLayer?.previewHeight ?? 0;

      if (!spec.clipping) {
        clipBaseVisible = Boolean(tex && lw > 0 && lh > 0) && spec.visible && spec.opacity > 0;
        clipBaseOpacity = spec.opacity;
        if (clipBaseVisible && tex) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.clipTarget.fbo);
          gl.useProgram(this.clipCopyProg);
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.uniform1i(gl.getUniformLocation(this.clipCopyProg, 'uLayerTex'), 0);
          gl.uniform4f(
            gl.getUniformLocation(this.clipCopyProg, 'uLayerRect'),
            left / w,
            top / h,
            Math.max(1e-5, lw / w),
            Math.max(1e-5, lh / h),
          );
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }
      }

      if (!tex || lw <= 0 || lh <= 0) continue;
      if (!spec.visible || spec.opacity <= 0) continue;
      if (spec.clipping && !clipBaseVisible) continue;

      const rectX = left / w;
      const rectY = top / h;
      const rectW = Math.max(1e-5, lw / w);
      const rectH = Math.max(1e-5, lh / h);

      const gm = params.bypassGradientMaps ? undefined : params.gradientMaps[spec.id];
      const hasGrad = Boolean(gm && gm.enabled && gm.strength > 0 && gm.stops.length > 0);
      if (hasGrad && gm) {
        const lut = buildGradientLut(gm.stops, gm.interpolation);
        gl.activeTexture(gl.TEXTURE3);
        gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 1, gl.RGBA, gl.UNSIGNED_BYTE, lut);
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, writeTarget.fbo);
      gl.useProgram(this.compositeProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, readTarget.tex);
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uDestTex'), 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uLayerTex'), 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, this.clipTarget.tex);
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uClipTex'), 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uLutTex'), 3);

      gl.uniform4f(gl.getUniformLocation(this.compositeProg, 'uLayerRect'), rectX, rectY, rectW, rectH);
      gl.uniform1f(gl.getUniformLocation(this.compositeProg, 'uOpacity'), spec.opacity);
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uBlendMode'), blendModeToShaderInt(spec.blendMode));
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uUseClip'), spec.clipping ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.compositeProg, 'uClipOpacity'), clipBaseOpacity);
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uHasGradient'), hasGrad ? 1 : 0);
      gl.uniform1f(gl.getUniformLocation(this.compositeProg, 'uGradStrength'), gm?.strength ?? 0);
      gl.uniform1i(
        gl.getUniformLocation(this.compositeProg, 'uGrayMode'),
        gm?.grayscaleMode === 'oklabL' ? 1 : gm?.grayscaleMode === 'desaturate' ? 2 : 0,
      );
      gl.uniform1i(gl.getUniformLocation(this.compositeProg, 'uPreserveLum'), gm?.preserveLuminance ? 1 : 0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      const tmp = readTarget;
      readTarget = writeTarget;
      writeTarget = tmp;
    }

    this.lastCompositeTarget = readTarget;

    // Final blit to canvas screen
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.blitProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, readTarget.tex);
    gl.uniform1i(gl.getUniformLocation(this.blitProg, 'uTex'), 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  private computeEffectiveVisibility(
    doc: PsdDocumentModel,
    overrides: Record<string, boolean>,
  ): Map<string, boolean> {
    const ownVis = new Map<string, boolean>();
    for (const l of doc.layers) {
      const hasOverride = Object.prototype.hasOwnProperty.call(overrides, l.id);
      ownVis.set(l.id, hasOverride ? overrides[l.id] : !l.hidden);
    }

    const result = new Map<string, boolean>();
    for (const l of doc.layers) {
      let visible = ownVis.get(l.id) ?? true;
      let parentId = l.parentId;
      while (visible && parentId) {
        if (!(ownVis.get(parentId) ?? true)) {
          visible = false;
          break;
        }
        parentId = this.layerMap.get(parentId)?.parentId ?? null;
      }
      result.set(l.id, visible);
    }
    return result;
  }

  private renderCpuFallback(
    doc: PsdDocumentModel,
    layerSpecs: readonly RenderLayerSpec[],
    gradientMaps: Record<string, GradientMapConfig>,
    bypass: boolean,
  ): void {
    const ctx = this.ctx2d;
    if (!ctx) return;

    const inputs: CompositorLayerInput[] = [];
    for (const spec of layerSpecs) {
      const ov = this.overrideTextures.get(spec.id)?.meta;
      const layer = this.layerMap.get(spec.id);
      const pixels = ov ? ov.pixels : layer?.previewPixels;
      const width = ov ? ov.width : layer?.previewWidth ?? 0;
      const height = ov ? ov.height : layer?.previewHeight ?? 0;
      const left = ov ? ov.left : layer?.previewLeft ?? 0;
      const top = ov ? ov.top : layer?.previewTop ?? 0;
      if (!pixels || width <= 0 || height <= 0) continue;
      inputs.push({
        id: spec.id,
        visible: spec.visible,
        opacity: spec.opacity,
        blendMode: spec.blendMode,
        clipping: spec.clipping,
        left,
        top,
        width,
        height,
        pixels,
        gradientMap: bypass ? undefined : gradientMaps[spec.id],
      });
    }

    const rgba = compositeLayersCpu(doc.previewWidth, doc.previewHeight, inputs, null);
    const imgData = new ImageData(new Uint8ClampedArray(rgba), doc.previewWidth, doc.previewHeight);
    ctx.clearRect(0, 0, doc.previewWidth, doc.previewHeight);
    ctx.putImageData(imgData, 0, 0);
  }

  public dispose(): void {
    this.clearLayerTextures();
    this.releaseFrameTargets();
    const gl = this.gl;
    if (gl) {
      if (this.lutTex) gl.deleteTexture(this.lutTex);
      if (this.quadVbo) gl.deleteBuffer(this.quadVbo);
      if (this.quadVao) gl.deleteVertexArray(this.quadVao);
      if (this.compositeProg) gl.deleteProgram(this.compositeProg);
      if (this.blitProg) gl.deleteProgram(this.blitProg);
      if (this.clipCopyProg) gl.deleteProgram(this.clipCopyProg);
    }
    this.gl = null;
  }
}
