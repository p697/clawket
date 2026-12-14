/**
 * The welcome illustration as a living painting: wind moves the grass, clouds and sea, and a
 * pointer brushes the paint, which heals back within a couple of seconds. A gust sweeps across
 * when the painting appears and again every so often while it is on screen, and scrolling the page
 * drags the paint behind the card for a moment, like wet paint with some weight.
 *
 * Plain DOM and WebGL 1 without imports: Mobile runs this same file inside a WebView through
 * `breeze-motion-script.mjs`, which writes `apps/mobile/src/brand/breezeMotionScript.generated.ts`.
 * The static image stays underneath; reduced motion, a missing WebGL context or a lost context
 * leave only that image.
 */

export type BreezeMotionOptions = {
  /** CSS `touch-action` for the canvas. Pages keep vertical scrolling; a WebView owns its touches. */
  touchAction?: string;
  /** Called once the first frame is on screen. */
  onReady?: () => void;
};

/** Teardown, plus inputs the host page can feed in. Both do nothing on a static picture. */
export type BreezeMotion = (() => void) & {
  /** Sends a gust across the painting; `strength` 1 is the entrance gust. */
  gust: (strength?: number) => void;
  /** Scroll velocity of the painting's box in CSS pixels per second, positive when it moves up. */
  drift: (pixelsPerSecond: number) => void;
};

/** Visible part of the painting in texture coordinates (y up): offset and size. */
export type Crop = { x: number; y: number; width: number; height: number };

/** The `object-fit: cover` window of an image inside a box, as texture coordinates with y up. */
export function coverCrop(boxWidth: number, boxHeight: number, imageWidth: number, imageHeight: number,
  positionX = 0.5, positionY = 0.5): Crop {
  if (!(boxWidth > 0 && boxHeight > 0 && imageWidth > 0 && imageHeight > 0)) return { x: 0, y: 0, width: 1, height: 1 };
  const scale = Math.max(boxWidth / imageWidth, boxHeight / imageHeight);
  const shownWidth = imageWidth * scale;
  const shownHeight = imageHeight * scale;
  const width = boxWidth / shownWidth;
  const height = boxHeight / shownHeight;
  const left = ((shownWidth - boxWidth) * positionX) / shownWidth;
  const top = ((shownHeight - boxHeight) * positionY) / shownHeight;
  return { x: left, y: 1 - top - height, width, height };
}

/** Percentages of a computed `object-position`; anything else centres, as the default does. */
export function parseObjectPosition(value: string | null | undefined): [number, number] {
  const parts = (value ?? '').trim().split(/\s+/);
  const read = (part: string | undefined) => {
    const match = /^(-?\d+(?:\.\d+)?)%$/.exec(part ?? '');
    return match ? Math.min(1, Math.max(0, Number(match[1]) / 100)) : 0.5;
  };
  return [read(parts[0]), read(parts[1])];
}

const VERTEX = `attribute vec2 a;varying vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}`;

const HEADER = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 v;
float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
return mix(mix(h(i),h(i+vec2(1.,0.)),f.x),mix(h(i+vec2(0.,1.)),h(i+1.),f.x),f.y);}
vec2 dec(vec4 c){return (c.xy*255.-128.)/127.;}
`;

// Flow map: brush velocity per texel, carried along itself and fading. Values are truncated toward
// zero before storage so that 8-bit rounding can never hold a faint stroke forever.
const FLOW = `${HEADER}
uniform sampler2D uFlow;
uniform vec2 uA,uB,uForce;
uniform float uRadius,uAspect,uDecay;
uniform vec3 uBurst;
uniform vec2 uGust;
float seg(vec2 p,vec2 a,vec2 b){vec2 ab=b-a;float t=clamp(dot(p-a,ab)/max(dot(ab,ab),1e-6),0.,1.);return length(p-a-ab*t);}
void main(){
vec2 s=vec2(uAspect,1.);
vec2 f=dec(texture2D(uFlow,v));
f=dec(texture2D(uFlow,v-f*.006))*uDecay;
float d=seg(v*s,uA*s,uB*s);
f+=uForce*exp(-d*d/(uRadius*uRadius));
vec2 q=(v-uBurst.xy)*s;float r=length(q);
f+=uBurst.z*(q/max(r,1e-4))*exp(-r*r/.012)*smoothstep(0.,.04,r);
vec2 p=v*s;
float band=exp(-pow((v.x-uGust.x)/.12,2.));
f+=uGust.y*band*vec2(.8+.5*n(p*vec2(3.,11.)),.35*(n(p*6.+9.)-.5));
f=clamp(f,-1.,1.);
vec2 k=f*127.;k=sign(k)*floor(abs(k));
gl_FragColor=vec4((k+128.)/255.,0.,1.);
}`;

const PAINT = `${HEADER}
uniform sampler2D uImage,uFlow;
uniform vec4 uCrop;
uniform float uTime,uAspect;
uniform vec2 uBlow;
uniform float uLag;
float oval(vec2 p,vec2 c,vec2 r){return 1.-smoothstep(.55,1.,length((p-c)/r));}
void main(){
vec2 uv=uCrop.xy+v*uCrop.zw;
float x=uv.x,y=1.-uv.y,t=uTime;
vec2 p=uv*vec2(uAspect,1.);
float shore=.67+.17*x;
float grass=clamp(smoothstep(shore-.05,shore+.05,y)+(1.-smoothstep(.02,.24,x))*smoothstep(.55,.72,y)*.8,0.,1.);
float sky=(1.-smoothstep(.6,.69,y))*(1.-grass);
float sea=(1.-grass)*(1.-sky);
float calm=max(oval(vec2(x,y),vec2(.27,.55),vec2(.2,.15)),oval(vec2(x,y),vec2(.61,.41),vec2(.08,.06)));
float gust=.5+.5*sin(x*5.5-t*1.25+n(p*1.5+t*.1)*3.);
float sway=n(p*vec2(9.,4.)+vec2(-t*1.1,t*.2))-.5;
vec2 wind=grass*vec2(.006*(.3+gust)*(sway+.3),.0025*sway);
wind+=sky*vec2(.004*(n(p*2.+vec2(t*.06,0.))-.5),.0015*(n(p*2.3-vec2(0.,t*.05))-.5));
wind+=sea*vec2(0.,.0007*sin(y*240.+t*2.1+n(p*18.)*6.));
wind*=(1.-calm)*(1.+1.8*uBlow.y*exp(-pow((x-uBlow.x)/.16,2.)));
// Scroll inertia: loose strokes (grass, then sky) trail further than the calm cat and plane.
wind.y+=uLag*(.45+.55*grass+.2*sky)*(.55+.9*n(p*vec2(2.5,7.)+3.))*(1.-.75*calm);
vec2 f=dec(texture2D(uFlow,uv));
float m=length(f);
vec2 dir=m>1e-4?f/m:vec2(1.,0.);
vec2 side=vec2(-dir.y,dir.x);
float bristle=h(vec2(floor(dot(p,side)*230.),floor(dot(p,dir)*28.)));
vec2 smear=f*.032*(.35+1.2*bristle);
gl_FragColor=vec4(texture2D(uImage,clamp(uv-wind-smear,.001,.999)).rgb,1.);
}`;

const FLOW_WIDTH = 128;
const GUST_MS = 1900;
const IDLE_FRAME_MS = 30;
const BUSY_MS = 2600;
/** Quiet time between passing breezes, so a painting left alone still moves now and then. */
const BREEZE_MIN_MS = 6500;
const BREEZE_MAX_MS = 11000;
const ENTRANCE_GUST = 0.035;
/** Paint lag, in painting heights, for one card height per second of scrolling, and its cap. */
const LAG_GAIN = 0.006;
const LAG_MAX = 0.035;
/** The lag springs back with a little overshoot once the page stops (stiffness, damping per s). */
const LAG_STIFFNESS = 160;
const LAG_DAMPING = 11;
/** Scroll samples further apart than this mean the page has stopped. */
const SCROLL_STILL_MS = 90;

function easeInOut(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
}

/** Brings `image` to life inside `host` and returns its teardown. */
export function mountBreezeMotion(host: HTMLElement, image: HTMLImageElement, options: BreezeMotionOptions = {}): BreezeMotion {
  const still = () => {};
  if (typeof window === 'undefined' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return Object.assign(() => {}, { gust: still, drift: still });
  }
  let live: Live | undefined;
  let cancelled = false;
  const begin = () => {
    if (!cancelled && !live && image.naturalWidth > 0) live = start(host, image, options);
  };
  if (image.complete && image.naturalWidth > 0) begin();
  else image.addEventListener('load', begin, { once: true });
  return Object.assign(() => {
    cancelled = true;
    image.removeEventListener('load', begin);
    live?.stop();
  }, {
    gust: (strength?: number) => live?.gust(strength),
    drift: (pixelsPerSecond: number) => live?.drift(pixelsPerSecond),
  });
}

type Live = { stop: () => void; gust: (strength?: number) => void; drift: (pixelsPerSecond: number) => void };

function start(host: HTMLElement, image: HTMLImageElement, options: BreezeMotionOptions): Live | undefined {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false });
  if (!gl) return undefined;

  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const program = (fragment: string) => {
    const made = gl.createProgram()!;
    gl.attachShader(made, compile(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(made, compile(gl.FRAGMENT_SHADER, fragment));
    gl.bindAttribLocation(made, 0, 'a');
    gl.linkProgram(made);
    return gl.getProgramParameter(made, gl.LINK_STATUS) ? made : null;
  };
  const flowProgram = program(FLOW);
  const paintProgram = program(PAINT);
  if (!flowProgram || !paintProgram) return undefined;

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  const texture = (width: number, height: number, data: ArrayBufferView | null) => {
    const made = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, made);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (width) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    return made;
  };
  const aspect = image.naturalWidth / image.naturalHeight;
  const flowWidth = FLOW_WIDTH;
  const flowHeight = Math.max(1, Math.round(FLOW_WIDTH / aspect));
  const still = new Uint8Array(flowWidth * flowHeight * 4);
  for (let index = 0; index < still.length; index += 4) {
    still[index] = 128;
    still[index + 1] = 128;
    still[index + 3] = 255;
  }
  const flows = [0, 1].map(() => {
    const made = texture(flowWidth, flowHeight, still);
    const buffer = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made, 0);
    return { texture: made, buffer };
  });
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  const painting = texture(0, 0, null);
  const upload = () => {
    try {
      gl.bindTexture(gl.TEXTURE_2D, painting);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      return true;
    } catch {
      return false;
    }
  };
  if (!upload()) return undefined;

  const uniforms = (made: WebGLProgram, names: string[]) =>
    Object.fromEntries(names.map((name) => [name, gl.getUniformLocation(made, name)]));
  const flowAt = uniforms(flowProgram, ['uFlow', 'uA', 'uB', 'uForce', 'uRadius', 'uAspect', 'uDecay', 'uBurst', 'uGust']);
  const paintAt = uniforms(paintProgram, ['uImage', 'uFlow', 'uCrop', 'uTime', 'uAspect', 'uBlow', 'uLag']);

  if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
  Object.assign(canvas.style, {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    display: 'block',
    borderRadius: getComputedStyle(image).borderRadius,
    opacity: '0',
    transition: 'opacity 320ms ease-out',
    touchAction: options.touchAction ?? 'pan-y',
  });
  host.appendChild(canvas);

  let crop = coverCrop(1, 1, 1, 1);
  let boxHeight = 1;
  const measure = () => {
    const box = canvas.getBoundingClientRect();
    boxHeight = Math.max(box.height, 1);
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const scale = Math.min(ratio, 1600 / Math.max(box.width, box.height, 1));
    canvas.width = Math.max(1, Math.round(box.width * scale));
    canvas.height = Math.max(1, Math.round(box.height * scale));
    const [positionX, positionY] = parseObjectPosition(getComputedStyle(image).objectPosition);
    crop = coverCrop(box.width, box.height, image.naturalWidth, image.naturalHeight, positionX, positionY);
  };
  measure();

  // Pointer strokes collected between frames, in texture coordinates.
  let pointer: [number, number] | undefined;
  let stroke: [number, number] | undefined;
  let burst: [number, number] | undefined;
  let lastInput = -Infinity;
  const toPainting = (event: PointerEvent): [number, number] => {
    const box = canvas.getBoundingClientRect();
    const across = (event.clientX - box.left) / Math.max(box.width, 1);
    const down = (event.clientY - box.top) / Math.max(box.height, 1);
    return [crop.x + across * crop.width, crop.y + (1 - down) * crop.height];
  };
  const move = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' && event.buttons === 0) return;
    const at = toPainting(event);
    if (!pointer) pointer = at;
    stroke = at;
    lastInput = performance.now();
  };
  const press = (event: PointerEvent) => {
    burst = toPainting(event);
    pointer = burst;
    stroke = burst;
    lastInput = performance.now();
  };
  const leave = () => {
    pointer = undefined;
    stroke = undefined;
  };
  canvas.addEventListener('pointermove', move);
  canvas.addEventListener('pointerdown', press);
  canvas.addEventListener('pointerleave', leave);
  canvas.addEventListener('pointercancel', leave);
  canvas.addEventListener('pointerup', (event) => {
    if (event.pointerType !== 'mouse') leave();
  });

  const began = performance.now();
  // The gust in flight: when it set off, how long it takes to cross and how hard it blows.
  let gustAt = began;
  let gustMs = GUST_MS;
  let gustStrength = 1;
  const breezeDelay = () => BREEZE_MIN_MS + Math.random() * (BREEZE_MAX_MS - BREEZE_MIN_MS);
  let nextBreeze = began + GUST_MS + breezeDelay();
  // Scroll inertia: where the paint is pulled to, where it is and how fast it moves.
  let lagTarget = 0;
  let lag = 0;
  let lagSpeed = 0;
  let lastDrift = -Infinity;
  const gust = (strength = 1, at = performance.now()) => {
    gustAt = at;
    gustStrength = Math.min(1.5, Math.max(0, strength));
    gustMs = GUST_MS * (1.25 - 0.25 * Math.min(1, gustStrength));
    nextBreeze = at + gustMs + breezeDelay();
    lastInput = Math.max(lastInput, at);
    run();
  };
  const push = (pixelsPerSecond: number) => {
    if (!Number.isFinite(pixelsPerSecond)) return;
    // Moving up leaves the paint trailing down; texture y points up.
    lagTarget = Math.min(LAG_MAX, Math.max(-LAG_MAX, (-pixelsPerSecond / boxHeight) * LAG_GAIN));
    lastDrift = performance.now();
    lastInput = lastDrift;
  };
  let current = 0;
  let frame = 0;
  let previous = 0;
  let ready = false;
  let visible = true;
  let paused = document.hidden;

  const step = (now: number) => {
    frame = requestAnimationFrame(step);
    if (now >= nextBreeze) gust(0.55 + Math.random() * 0.35, now);
    const gusting = now - gustAt < gustMs;
    if (!gusting && now - lastInput > BUSY_MS && now - previous < IDLE_FRAME_MS) return;
    const elapsed = Math.min(0.05, Math.max(0, (now - previous) / 1000));
    previous = now;
    if (now - lastDrift > SCROLL_STILL_MS) lagTarget = 0;
    lagSpeed += (LAG_STIFFNESS * (lagTarget - lag) - LAG_DAMPING * lagSpeed) * elapsed;
    lag += lagSpeed * elapsed;
    if (Math.abs(lag) + Math.abs(lagSpeed) > 1e-4) lastInput = Math.max(lastInput, now - BUSY_MS + 200);
    else lag = lagSpeed = 0;

    const [ax, ay] = pointer ?? [-1, -1];
    const [bx, by] = stroke ?? pointer ?? [-1, -1];
    const length = Math.hypot((bx - ax) * aspect, by - ay);
    const gain = length > 0 ? Math.min(1, length * 26) / length : 0;
    const progress = easeInOut(Math.min(1, (now - gustAt) / gustMs));
    const band = -0.3 + 1.6 * progress;
    // The gust swells in and dies away instead of switching on and off at the edges.
    const blow = gusting ? gustStrength * Math.sin(Math.PI * Math.min(1, (now - gustAt) / gustMs)) : 0;

    gl.viewport(0, 0, flowWidth, flowHeight);
    gl.useProgram(flowProgram);
    gl.bindFramebuffer(gl.FRAMEBUFFER, flows[1 - current].buffer);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, flows[current].texture);
    gl.uniform1i(flowAt.uFlow, 0);
    gl.uniform2f(flowAt.uA, ax, ay);
    gl.uniform2f(flowAt.uB, bx, by);
    gl.uniform2f(flowAt.uForce, (bx - ax) * gain, (by - ay) * gain);
    gl.uniform1f(flowAt.uRadius, 0.07);
    gl.uniform1f(flowAt.uAspect, aspect);
    gl.uniform1f(flowAt.uDecay, 0.955);
    gl.uniform3f(flowAt.uBurst, burst?.[0] ?? -1, burst?.[1] ?? -1, burst ? 0.55 : 0);
    gl.uniform2f(flowAt.uGust, band, gusting ? ENTRANCE_GUST * gustStrength : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    current = 1 - current;
    pointer = stroke;
    burst = undefined;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(paintProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, painting);
    gl.uniform1i(paintAt.uImage, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, flows[current].texture);
    gl.uniform1i(paintAt.uFlow, 1);
    gl.uniform4f(paintAt.uCrop, crop.x, crop.y, crop.width, crop.height);
    gl.uniform1f(paintAt.uTime, (now - began) / 1000);
    gl.uniform1f(paintAt.uAspect, aspect);
    gl.uniform2f(paintAt.uBlow, band, blow);
    gl.uniform1f(paintAt.uLag, lag);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    if (!ready) {
      ready = true;
      canvas.style.opacity = '1';
      options.onReady?.();
    }
  };
  const run = () => {
    cancelAnimationFrame(frame);
    frame = visible && !paused ? requestAnimationFrame(step) : 0;
  };

  const resize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
  resize?.observe(canvas);
  const sight = typeof IntersectionObserver === 'undefined' ? undefined : new IntersectionObserver((entries) => {
    visible = entries.some((entry) => entry.isIntersecting);
    run();
  });
  sight?.observe(canvas);
  const hidden = () => {
    paused = document.hidden;
    run();
  };
  document.addEventListener('visibilitychange', hidden);
  // Any scroll container that carries the painting: follow the box on screen, not one element.
  let lastTop = canvas.getBoundingClientRect().top;
  let lastScroll = performance.now();
  const scrolled = () => {
    const now = performance.now();
    const top = canvas.getBoundingClientRect().top;
    const elapsed = Math.max(now - lastScroll, 8);
    if (now - lastScroll < 120) push(((lastTop - top) / elapsed) * 1000);
    lastTop = top;
    lastScroll = now;
  };
  window.addEventListener('scroll', scrolled, { capture: true, passive: true });
  const reload = () => {
    if (!upload()) teardown();
  };
  image.addEventListener('load', reload);
  let done = false;
  const teardown = () => {
    if (done) return;
    done = true;
    cancelAnimationFrame(frame);
    resize?.disconnect();
    sight?.disconnect();
    document.removeEventListener('visibilitychange', hidden);
    window.removeEventListener('scroll', scrolled, { capture: true });
    image.removeEventListener('load', reload);
    canvas.remove();
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  };
  canvas.addEventListener('webglcontextlost', teardown);
  run();
  return { stop: teardown, gust: (strength?: number) => { if (!done) gust(strength); }, drift: push };
}
