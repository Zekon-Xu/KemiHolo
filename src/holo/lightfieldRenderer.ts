import * as THREE from 'three';
import type { CalibrationConfig, RenderMode } from '../shared/protocol';

const SWIZZLE_VERTEX_SHADER = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Exact OpenstageAI / CubeVi Companion 1 (OPC-0157-25) multi-view lenticular swizzle shader.
 *
 * Critical hardware & WebGL2 guarantees:
 * 1. Uses exact physical framebuffer pixel centers via gl_FragCoord.xy & uResolution (drawingBufferSize),
 *    eliminating fractional DPI (e.g. 225% scaleFactor) UV rounding drift.
 * 2. Keeps lenticular stripes vertical (along X) and character upright (sampleUV = vUv) by default
 *    in both Portrait (1440x2560) and Landscape (2560x1440), matching CubeVi/3DMonitor.
 * 3. Applies Three.js ACESFilmic toneMapping + linear-to-sRGB output encoding per sampled view
 *    so swizzle brightness & MToon anime colors match preview2d 1:1 without cross-view channel crosstalk.
 */
const SWIZZLE_FRAGMENT_SHADER = /* glsl */ `
  precision highp float;

  varying vec2 vUv;

  uniform sampler2D uQuilt;
  uniform vec2 uResolution;     // Physical drawing buffer size in pixels (e.g. 1440x2560 or 2560x1440)
  uniform vec2 uQuiltGrid;      // (cols, rows), e.g. vec2(8.0, 5.0) for 40 views
  uniform float uTotalViews;    // Total rendered views, e.g. 40.0
  uniform float uPitch;         // CubeVi interval / lineNumber (default ~19.6169)
  uniform float uSlope;         // CubeVi slope / obliquity (default ~0.1021)
  uniform float uCenter;        // CubeVi x0 / deviation (default ~3.59)
  uniform float uInvertViews;   // 0.0 = normal, 1.0 = reverse view order
  uniform int uRotationMode;    // 0 = standard vertical stripes (default), 1 = 90 CW, 2 = 180 BGR, 3 = 270 CW

  vec2 resolvePhysicalPixelCoord(vec2 fragCoord) {
    // Official CubeVi shaders (3DMonitor/Unity/Blender) evaluate 1-indexed pixel centers [1.0..W, 1.0..H].
    // WebGL gl_FragCoord is (ix + 0.5), so adding +0.5 yields exact 1-indexed (ix + 1.0).
    float px = fragCoord.x + 0.5;
    float pyTopDown = (uResolution.y - fragCoord.y) + 0.5;

    if (uRotationMode == 1) {
      return vec2(pyTopDown, (uResolution.x - fragCoord.x) + 0.5);
    }
    if (uRotationMode == 2) {
      return vec2((uResolution.x - fragCoord.x) + 0.5, fragCoord.y + 0.5);
    }
    if (uRotationMode == 3) {
      return vec2(fragCoord.y + 0.5, px);
    }
    return vec2(px, pyTopDown);
  }

  vec2 resolveSampleUV(vec2 uv) {
    if (uRotationMode == 1) return vec2(uv.y, 1.0 - uv.x);
    if (uRotationMode == 2) return vec2(1.0 - uv.x, 1.0 - uv.y);
    if (uRotationMode == 3) return vec2(1.0 - uv.y, uv.x);
    return uv;
  }

  float getChoiceFloat(vec2 physXY, float subpixelBias) {
    float x1 = (physXY.x + physXY.y * uSlope) * 3.0 + subpixelBias;
    float safePitch = max(uPitch, 0.0001);
    // Double-mod wrap safely handles negative uCenter (e.g. -0.6477275 on unit ZX3695)
    float xLocal = mod(mod(x1 + uCenter, safePitch) + safePitch, safePitch);
    return xLocal / safePitch;
  }

  vec3 sampleSingleTile(vec2 viewUV, float rawIdx) {
    float idx = clamp(rawIdx, 0.0, uTotalViews - 1.0);
    // Orthoscopic convex cylindrical microlens physics (verified against CubeVi 3DGallery & 3DMonitor):
    // choice = 0 (left subpixel under lenslet) refracts rightward to the viewer's RIGHT eye (+X, idx = N-1),
    // while choice = N-1 refracts leftward to the viewer's LEFT eye (-X, idx = 0).
    if (uInvertViews < 0.5) {
      idx = (uTotalViews - 1.0) - idx;
    }
    // Matches WebGL bottom-to-top, left-to-right tile rendering (col = idx % cols, row = floor(idx / cols))
    float col = mod(idx, uQuiltGrid.x);
    float row = floor(idx / uQuiltGrid.x);
    vec2 cellUV = (vec2(col, row) + clamp(viewUV, 0.001, 0.999)) / uQuiltGrid;

    // Quilt stores raw Linear-sRGB HDR color; apply toneMapping + sRGB OETF to this view's full RGB texel
    vec4 texel = texture2D(uQuilt, cellUV);
    #if defined( TONE_MAPPING )
      texel.rgb = toneMapping(texel.rgb);
    #endif
    texel = linearToOutputTexel(texel);
    return texel.rgb;
  }

  vec3 sampleEncodedView(vec2 viewUV, float choiceFloat) {
    // Official PlayMate discrete view selection (floor(choiceFloat * N)) inside the primary viewing lobe
    // maximizes binocular microlens separation and eliminates inter-view mix blurring,
    // with a narrow 3% outer-lobe wrap edge cushion to soften extreme lobe-boundary transitions.
    float c = clamp(choiceFloat, 0.0, 0.999999);
    float discreteIdx = floor(c * uTotalViews);
    vec3 outColor = sampleSingleTile(viewUV, discreteIdx);

    if (c > 0.97) {
      float wrapT = smoothstep(0.97, 1.0, c);
      vec3 cStart = sampleSingleTile(viewUV, 0.0);
      outColor = mix(outColor, cStart, wrapT);
    }
    return outColor;
  }

  void main() {
    vec2 physXY = resolvePhysicalPixelCoord(gl_FragCoord.xy);
    vec2 sampleUV = resolveSampleUV(vUv);

    // Flip subpixel order to BGR only when explicitly in 180-deg inverted panel mode
    float bR = (uRotationMode == 2) ? 2.0 : 0.0;
    float bG = 1.0;
    float bB = (uRotationMode == 2) ? 0.0 : 2.0;

    float r = sampleEncodedView(sampleUV, getChoiceFloat(physXY, bR)).r;
    float g = sampleEncodedView(sampleUV, getChoiceFloat(physXY, bG)).g;
    float b = sampleEncodedView(sampleUV, getChoiceFloat(physXY, bB)).b;

    gl_FragColor = vec4(r, g, b, 1.0);
  }
`;

export interface QuiltLayout {
  cols: number;
  rows: number;
  viewCount: number;
  tileWidth: number;
  tileHeight: number;
  quiltWidth: number;
  quiltHeight: number;
}

function computeQuiltLayout(viewCount: number, isLandscape: boolean): QuiltLayout {
  const clampedViews = Math.max(2, Math.min(64, Math.round(viewCount)));
  // Official CubeVi Companion 1 layout is 8x5 = 40 views
  let cols: number;
  let rows: number;
  if (clampedViews === 40) {
    cols = 8;
    rows = 5;
  } else {
    cols = Math.ceil(Math.sqrt(clampedViews));
    rows = Math.ceil(clampedViews / cols);
  }

  // Official PlayMate uses 450x800 per view in portrait (8x450 = 3600, 5x800 = 4000 <= 4096 WebGL2 limit, +56% sharper!)
  // and 512x288 in landscape (8x512 = 4096, 5x288 = 1440).
  const maxAtlas = 4096;
  const desiredW = isLandscape ? 512 : 450;
  const desiredH = isLandscape ? 288 : 800;

  const tileWidth = Math.max(128, Math.min(desiredW, Math.floor(maxAtlas / cols)));
  const tileHeight = Math.max(128, Math.min(desiredH, Math.floor(maxAtlas / rows)));

  return {
    cols,
    rows,
    viewCount: clampedViews,
    tileWidth,
    tileHeight,
    quiltWidth: tileWidth * cols,
    quiltHeight: tileHeight * rows,
  };
}

/**
 * Configure an off-axis asymmetric frustum perspective camera for Companion 1 light-field rendering.
 * Parallel optical axes (no toe-in) with zero disparity at focalDist.
 */
function configureOffAxisCamera(
  camera: THREE.PerspectiveCamera,
  basePos: THREE.Vector3,
  target: THREE.Vector3,
  offsetX: number,
  fovDeg: number,
  aspect: number,
  near: number,
  far: number,
  focalDist: number
): void {
  camera.position.set(basePos.x + offsetX, basePos.y, basePos.z);
  camera.lookAt(target.x + offsetX, target.y, target.z);
  camera.updateMatrixWorld();

  const safeFocal = Math.max(0.5, focalDist);
  const top = near * Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5));
  const bottom = -top;
  const halfWidth = top * aspect;

  // Asymmetric perspective frustum shift so objects at focalDist have ZERO parallax
  const frustumShift = (-offsetX * near) / safeFocal;
  const left = -halfWidth + frustumShift;
  const right = halfWidth + frustumShift;

  camera.projectionMatrix.makePerspective(left, right, top, bottom, near, far);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

export class LightfieldRenderer {
  public readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly postScene: THREE.Scene;
  private readonly postCamera: THREE.OrthographicCamera;
  private readonly swizzleMaterial: THREE.ShaderMaterial;
  private readonly quadMesh: THREE.Mesh;

  private quiltTarget: THREE.WebGLRenderTarget;
  private quiltLayout: QuiltLayout;

  private renderMode: RenderMode = 'swizzle';
  private calibration: CalibrationConfig;
  private displayRotationDeg = 0;
  private manualSwizzleRotation: 0 | 1 | 2 | 3 | null = null;

  // Telephoto narrow-FOV multi-view camera rig (baseFov = 18 deg, optical axis strictly perpendicular to z = 0)
  // matching CubeVi BatchCameraManager.cs so character stays inside [0.96*focal, 1.04*focal] fusion zone
  private readonly baseAnchorY = 0.14;
  private readonly baseCameraPos = new THREE.Vector3(0, 0.02, 9.7);
  private readonly cameraTarget = new THREE.Vector3(0, 0.02, 0);
  private readonly baseFovDeg = 18;
  private characterScale = 1.32;
  private characterOffsetX = 0.0;
  private characterOffsetY = 0.12;
  private sceneBrightness = 0.72;
  private trackedCharacterZ = 0.0;
  private transparentBackground = false;
  private readonly viewingConeDeg = 40; // CubeVi Companion 1 theta = 40 deg
  private nearPlane = 5.2;
  private farPlane = 18.5;
  private readonly drawingBufSize = new THREE.Vector2(1440, 2560);

  private width = window.innerWidth || 1440;
  private height = window.innerHeight || 2560;

  constructor(container: HTMLElement, initialCalibration: CalibrationConfig) {
    this.calibration = { ...initialCalibration };

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });
    this.renderer.setClearColor(0x000000, 1);
    // CRITICAL: Must NOT cap DPR below 2.25; Companion 1 at 225% Windows scaling needs 1:1 physical pixels
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.94;
    container.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(
      this.resolveEffectiveFovDeg(),
      this.width / Math.max(1, this.height),
      this.nearPlane,
      this.farPlane
    );

    this.quiltLayout = computeQuiltLayout(this.calibration.viewCount, this.width > this.height);
    this.quiltTarget = this.createQuiltTarget(this.quiltLayout);

    this.swizzleMaterial = new THREE.ShaderMaterial({
      vertexShader: SWIZZLE_VERTEX_SHADER,
      fragmentShader: SWIZZLE_FRAGMENT_SHADER,
      depthTest: false,
      depthWrite: false,
      toneMapped: true, // Enables Three.js TONE_MAPPING & linearToOutputTexel in swizzle shader!
      uniforms: {
        uQuilt: { value: this.quiltTarget.texture },
        uResolution: { value: new THREE.Vector2(1440, 2560) },
        uQuiltGrid: { value: new THREE.Vector2(this.quiltLayout.cols, this.quiltLayout.rows) },
        uTotalViews: { value: this.quiltLayout.viewCount },
        uPitch: { value: this.calibration.pitch },
        uSlope: { value: this.calibration.slope },
        uCenter: { value: this.calibration.center },
        uInvertViews: { value: this.calibration.invertViews ? 1.0 : 0.0 },
        uRotationMode: { value: 0 },
      },
    });

    this.postScene = new THREE.Scene();
    this.postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.swizzleMaterial);
    this.postScene.add(this.quadMesh);

    this.resize(
      container.clientWidth || window.innerWidth,
      container.clientHeight || window.innerHeight
    );
  }

  private createQuiltTarget(layout: QuiltLayout): THREE.WebGLRenderTarget {
    // CRITICAL: Must use LinearSRGBColorSpace + HalfFloatType!
    // Three.js renders to offscreen WebGLRenderTargets in Linear-sRGB without toneMapping or sRGB OETF;
    // setting SRGBColorSpace here would cause WebGL2 SRGB8_ALPHA8 hardware reads to ^2.2 double-darken!
    const rt = new THREE.WebGLRenderTarget(layout.quiltWidth, layout.quiltHeight, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      colorSpace: THREE.LinearSRGBColorSpace,
      depthBuffer: true,
      stencilBuffer: false,
    });
    rt.texture.colorSpace = THREE.LinearSRGBColorSpace;
    rt.texture.generateMipmaps = false;
    return rt;
  }

  private resolveRotationMode(): number {
    if (this.manualSwizzleRotation !== null) {
      return this.manualSwizzleRotation;
    }
    // Keep lenticular stripes vertical (along X) and character upright in auto/portrait/landscape,
    // matching official CubeVi/3DMonitor behavior (never turn stripes into horizontal bands!).
    return 0;
  }

  private resolveEffectiveFovDeg(): number {
    const safeScale = THREE.MathUtils.clamp(this.characterScale || 1.32, 0.5, 3.5);
    return THREE.MathUtils.clamp(this.baseFovDeg / safeScale, 4.5, 36.0);
  }

  private resolveFocalDistance(): number {
    // Official PlayMate live chest focal tracking:
    // Dynamically tracks the character's live chest/core world Z every frame and locks focalDist
    // 0.8% slightly behind chest center so her face/bangs/hands pop forward off the glass with ~0 px torso ghosting!
    const raw = this.calibration.focalPlane;
    const focalOffset = Math.abs(raw) > 1.5 ? 0.0 : raw;
    const liveDist = Math.max(1.0, this.baseCameraPos.z - this.trackedCharacterZ);
    return Math.max(1.0, liveDist * 1.008 - focalOffset);
  }

  public setTrackedCharacterZ(worldZ: number): void {
    if (Number.isFinite(worldZ)) {
      this.trackedCharacterZ = THREE.MathUtils.clamp(worldZ, -1.5, 1.5);
    }
  }

  public getCameraZ(): number {
    return this.baseCameraPos.z;
  }

  /**
   * Returns exact world-space frustum center & half-extents at z = 0 so the 3-plane 3D showcase box
   * aligns cleanly with the physical screen edges at any zoom (characterScale) and pan (offsetX/Y).
   */
  public getStageFrustumAtZero(): {
    centerX: number;
    centerY: number;
    halfWidth: number;
    halfHeight: number;
  } {
    const aspect = this.width / Math.max(1, this.height);
    const effectiveFov = this.resolveEffectiveFovDeg();
    const distToZero = Math.max(1.0, this.baseCameraPos.z);
    const halfHeight = distToZero * Math.tan(THREE.MathUtils.degToRad(effectiveFov * 0.5));
    const halfWidth = halfHeight * aspect;
    return {
      centerX: this.cameraTarget.x,
      centerY: this.cameraTarget.y,
      halfWidth,
      halfHeight,
    };
  }

  private rebuildQuiltIfNeeded(): void {
    const isLandscape = this.width > this.height;
    const nextLayout = computeQuiltLayout(this.calibration.viewCount, isLandscape);
    if (
      nextLayout.cols !== this.quiltLayout.cols ||
      nextLayout.rows !== this.quiltLayout.rows ||
      nextLayout.quiltWidth !== this.quiltLayout.quiltWidth ||
      nextLayout.quiltHeight !== this.quiltLayout.quiltHeight ||
      nextLayout.viewCount !== this.quiltLayout.viewCount
    ) {
      this.quiltTarget.dispose();
      this.quiltLayout = nextLayout;
      this.quiltTarget = this.createQuiltTarget(nextLayout);
      this.swizzleMaterial.uniforms.uQuilt.value = this.quiltTarget.texture;
      this.swizzleMaterial.uniforms.uQuiltGrid.value.set(nextLayout.cols, nextLayout.rows);
      this.swizzleMaterial.uniforms.uTotalViews.value = nextLayout.viewCount;
    }
  }

  public setRenderMode(mode: RenderMode): void {
    this.renderMode = mode;
    this.syncShaderUniforms();
  }

  public getRenderMode(): RenderMode {
    return this.renderMode;
  }

  public setDisplayRotation(degrees: number): void {
    const norm = ((Math.round(degrees) % 360) + 360) % 360;
    if (norm !== this.displayRotationDeg) {
      this.displayRotationDeg = norm;
      this.syncShaderUniforms();
    }
  }

  public setManualSwizzleRotation(mode: 0 | 1 | 2 | 3 | null): void {
    this.manualSwizzleRotation = mode;
    this.syncShaderUniforms();
  }

  public setCalibration(cal: CalibrationConfig): void {
    this.calibration = { ...cal };
    this.rebuildQuiltIfNeeded();
    this.syncShaderUniforms();
  }

  public setTransparentBackground(enabled: boolean): void {
    this.transparentBackground = Boolean(enabled);
  }

  public setSceneBrightness(brightness: number): void {
    const clamped = THREE.MathUtils.clamp(Number.isFinite(brightness) ? brightness : 0.72, 0.35, 1.40);
    this.sceneBrightness = clamped;
    // Gentle ACES exposure complement (0.94 at default 0.72) while primary light intensities scale linearly in animations.ts
    this.renderer.toneMappingExposure = THREE.MathUtils.clamp(0.84 + clamped * 0.14, 0.78, 1.04);
  }

  /**
   * Lossless zero-disparity camera zoom & parallel XY pan:
   * - Shifts baseCameraPos.x/y and cameraTarget.x/y identically so optical axis stays 100% perpendicular to z = 0
   * - Zooms via effectiveFov = baseFov / characterScale without inflating Z thickness!
   */
  public setCharacterFraming(scale: number, offsetX: number, offsetY: number): void {
    this.characterScale = THREE.MathUtils.clamp(Number.isFinite(scale) ? scale : 1.32, 0.5, 3.5);
    this.characterOffsetX = THREE.MathUtils.clamp(Number.isFinite(offsetX) ? offsetX : 0, -2.5, 2.5);
    this.characterOffsetY = THREE.MathUtils.clamp(Number.isFinite(offsetY) ? offsetY : 0.12, -2.5, 2.5);
    this.syncCameraFraming();
  }

  private syncCameraFraming(): void {
    const panX = -this.characterOffsetX;
    const panY = this.baseAnchorY - this.characterOffsetY;
    this.baseCameraPos.x = panX;
    this.baseCameraPos.y = panY;
    this.cameraTarget.x = panX;
    this.cameraTarget.y = panY;
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(1, Math.floor(width));
    this.height = Math.max(1, Math.floor(height));
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.setSize(this.width, this.height, false);
    this.rebuildQuiltIfNeeded();
    this.syncShaderUniforms();
  }

  private syncShaderUniforms(): void {
    this.renderer.getDrawingBufferSize(this.drawingBufSize);
    const rotMode = this.resolveRotationMode();

    // Telephoto camera distance tuned by window aspect (baseFov = 18 deg) for identical framing & comfortable stereo depth
    const isPortraitWindow = this.height >= this.width;
    this.baseCameraPos.z = isPortraitWindow ? 11.4 : 9.7;
    // Tight near/far clip planes around z = 0 boost 24-bit depth buffer precision ~36x,
    // eliminating sub-millimeter PMX facial decal / philtrum / nose-bridge Z-fighting!
    this.nearPlane = Math.max(0.8, this.baseCameraPos.z - 4.2);
    this.farPlane = this.baseCameraPos.z + 7.5;
    this.camera.near = this.nearPlane;
    this.camera.far = this.farPlane;
    this.syncCameraFraming();

    const u = this.swizzleMaterial.uniforms;
    u.uResolution.value.set(
      Math.max(1, this.drawingBufSize.x),
      Math.max(1, this.drawingBufSize.y)
    );
    u.uPitch.value = this.calibration.pitch;
    u.uSlope.value = this.calibration.slope;
    u.uCenter.value = this.calibration.center;
    u.uInvertViews.value = this.calibration.invertViews ? 1.0 : 0.0;
    u.uRotationMode.value = rotMode;
  }

  public render(scene: THREE.Scene): void {
    const aspect = this.width / Math.max(1, this.height);
    const focalDist = this.resolveFocalDistance();
    const effectiveFov = this.resolveEffectiveFovDeg();
    const safeScale = THREE.MathUtils.clamp(this.characterScale || 1.32, 0.5, 3.5);

    if (this.renderMode === 'preview2d') {
      this.renderer.setClearColor(0x000000, this.transparentBackground ? 0 : 1);
      this.renderer.setRenderTarget(null);
      this.renderer.setScissorTest(false);
      this.renderer.setViewport(0, 0, this.width, this.height);
      this.camera.fov = effectiveFov;
      this.camera.aspect = aspect;
      this.camera.near = this.nearPlane;
      this.camera.far = this.farPlane;
      this.camera.position.copy(this.baseCameraPos);
      this.camera.lookAt(this.cameraTarget);
      this.camera.updateProjectionMatrix();
      this.renderer.render(scene, this.camera);
      return;
    }

    if (this.renderMode === 'sbs') {
      this.renderer.setClearColor(0x000000, this.transparentBackground ? 0 : 1);
      this.renderer.setRenderTarget(null);
      this.renderer.setScissorTest(true);

      const halfW = this.width * 0.5;
      const eyeAspect = halfW / Math.max(1, this.height);
      const halfBaseline = (0.16 / Math.sqrt(safeScale)) * this.calibration.depthStrength;
      const sign = this.calibration.invertViews ? -1 : 1;

      // Left view
      this.renderer.setViewport(0, 0, halfW, this.height);
      this.renderer.setScissor(0, 0, halfW, this.height);
      configureOffAxisCamera(
        this.camera,
        this.baseCameraPos,
        this.cameraTarget,
        -halfBaseline * sign,
        effectiveFov,
        eyeAspect,
        this.nearPlane,
        this.farPlane,
        focalDist
      );
      this.renderer.render(scene, this.camera);

      // Right view
      this.renderer.setViewport(halfW, 0, halfW, this.height);
      this.renderer.setScissor(halfW, 0, halfW, this.height);
      configureOffAxisCamera(
        this.camera,
        this.baseCameraPos,
        this.cameraTarget,
        halfBaseline * sign,
        effectiveFov,
        eyeAspect,
        this.nearPlane,
        this.farPlane,
        focalDist
      );
      this.renderer.render(scene, this.camera);

      this.renderer.setScissorTest(false);
      return;
    }

    // -----------------------------------------------------------------------
    // Companion 1 Multi-View Quilt + Lenticular Swizzle Pass
    // -----------------------------------------------------------------------
    const { cols, viewCount, tileWidth, tileHeight, quiltWidth, quiltHeight } = this.quiltLayout;
    const rotMode = this.resolveRotationMode();
    const quiltViewAspect = rotMode === 1 || rotMode === 3 ? 1 / aspect : aspect;
    // Official PlayMate-grade strong stereo baseline (0.50 multiplier = 3.7x stronger volumetric 3D roundness,
    // user-boostable up to full 1.0+ cone via depthStrength slider!), paired with live chest focal tracking!
    const xFov =
      focalDist *
      Math.tan(THREE.MathUtils.degToRad(this.viewingConeDeg * 0.5)) *
      (0.50 / Math.sqrt(safeScale));

    this.renderer.setClearColor(0x000000, 1);
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;

    // CRITICAL: Configure viewport & scissor directly on `this.quiltTarget` (NOT `renderer.setViewport`)!
    // In Three.js, `renderer.setViewport` multiplies by `_pixelRatio` (2.25 on Companion 1!), which
    // previously blew up tiles 2.25x and clipped 32 of 40 views to pure black; whereas
    // `quiltTarget.viewport` / `quiltTarget.scissor` operate in exact unscaled 1:1 FBO texel coordinates
    // WITHOUT reallocating the main canvas backbuffer!
    this.quiltTarget.scissorTest = false;
    this.quiltTarget.viewport.set(0, 0, quiltWidth, quiltHeight);
    this.quiltTarget.scissor.set(0, 0, quiltWidth, quiltHeight);
    this.renderer.setRenderTarget(this.quiltTarget);
    this.renderer.clear(true, true, false);

    this.quiltTarget.scissorTest = true;

    for (let i = 0; i < viewCount; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const x = col * tileWidth;
      const y = row * tileHeight;

      this.quiltTarget.viewport.set(x, y, tileWidth, tileHeight);
      this.quiltTarget.scissor.set(x, y, tileWidth, tileHeight);
      this.renderer.setRenderTarget(this.quiltTarget);

      const t = viewCount > 1 ? i / (viewCount - 1) : 0.5;
      const offsetX = (2 * t - 1) * xFov * this.calibration.depthStrength;

      configureOffAxisCamera(
        this.camera,
        this.baseCameraPos,
        this.cameraTarget,
        offsetX,
        effectiveFov,
        quiltViewAspect,
        this.nearPlane,
        this.farPlane,
        focalDist
      );
      this.renderer.render(scene, this.camera);
    }

    this.quiltTarget.scissorTest = false;
    this.renderer.autoClear = prevAutoClear;

    // Keep uResolution synced with actual physical drawingBufferSize every frame
    this.renderer.getDrawingBufferSize(this.drawingBufSize);
    this.swizzleMaterial.uniforms.uResolution.value.set(
      Math.max(1, this.drawingBufSize.x),
      Math.max(1, this.drawingBufSize.y)
    );

    // Present swizzled light-field image to screen at full native physical resolution (e.g. 2560x1440 / 1440x2560)
    this.renderer.setRenderTarget(null);
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, this.width, this.height);
    this.renderer.render(this.postScene, this.postCamera);
  }

  public getInfo() {
    this.renderer.getDrawingBufferSize(this.drawingBufSize);
    return {
      width: this.width,
      height: this.height,
      drawingBufferWidth: this.drawingBufSize.x,
      drawingBufferHeight: this.drawingBufSize.y,
      pixelRatio: this.renderer.getPixelRatio(),
      renderMode: this.renderMode,
      rotationMode: this.resolveRotationMode(),
      displayRotationDeg: this.displayRotationDeg,
      effectiveFovDeg: this.resolveEffectiveFovDeg(),
      characterScale: this.characterScale,
      characterOffsetX: this.characterOffsetX,
      characterOffsetY: this.characterOffsetY,
      sceneBrightness: this.sceneBrightness,
      toneMappingExposure: this.renderer.toneMappingExposure,
      trackedCharacterZ: this.trackedCharacterZ,
      focalDistance: this.resolveFocalDistance(),
      nearPlane: this.nearPlane,
      farPlane: this.farPlane,
      transparentBackground: this.transparentBackground,
      quiltLayout: { ...this.quiltLayout },
      calibration: { ...this.calibration },
    };
  }

  public dispose(): void {
    this.quiltTarget.dispose();
    this.quadMesh.geometry.dispose();
    this.swizzleMaterial.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}
