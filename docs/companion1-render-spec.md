# OpenstageAI / CubeVi Companion 1 (`OPC-0157-25`) — Glasses-Free 3D Rendering Spec

> **Sources**: Open-source CubeVi repositories (`CubeVi/CubeVi-Swizzle-Unity`, `CubeVi/CubeVi-Swizzle-Blender`, `CubeVi/3DMonitor`) and Windows EDID / display enumeration on this host.

---

## 1. Hardware Profile & Electron Display Detection (`@shell`)

### 1.1 Physical Panel & Connected Device Info
| Property | Value |
|---|---|
| Product | OpenstageAI / CubeVi Companion 1 (5.7" 2K Lenticular Light-Field Display) |
| Native Physical Panel | **1440 × 2560** (9:16 portrait, 60 Hz, RGB vertical stripe subpixels) |
| Effective 3D Resolution | ~540P per view (40-view lenticular array) |
| Windows EDID (`WmiMonitorID`) | Manufacturer: `OPC`, ProductCode: `1155`, UserFriendlyName: **`OPC-0157-25`** |
| Host Connection (`\\.\DISPLAY3`) | Currently `2560×1440 @ 60Hz` (`DMDO_90` / `rotation = 90°`), DPI scale `2.25` (logical `1138×640`) |

### 1.2 Electron Display Detection Strategy (`electron/main`)
In `CubeVi/3DMonitor`, Electron matches `display.label` against known Companion 1 labels and falls back to secondary displays. On Windows, Electron's `screen.getAllDisplays()` populates `display.label` from the monitor EDID `UserFriendlyName` (`OPC-0157-25`).

Use the following **priority order** in Electron main process:
1. **EDID Label Match (Primary)**:
   - Match `display.label` case-insensitively against `/OPC-0157-25|OPC-?0?157|CubeVi|Companion/i`.
2. **Physical Native Resolution Match (Orientation-Agnostic Fallback)**:
   - Compute physical pixels:
     ```ts
     const physW = Math.round(d.size.width * d.scaleFactor);
     const physH = Math.round(d.size.height * d.scaleFactor);
     const is1440x2560 =
       (Math.abs(physW - 1440) <= 4 && Math.abs(physH - 2560) <= 4) ||
       (Math.abs(physW - 2560) <= 4 && Math.abs(physH - 1440) <= 4);
     ```
   - *(The `±4 px` tolerance is required because fractional Windows scaling such as `225%` reports `1138 × 640`, where `1138 * 2.25 = 2560.5`.)*
3. **Manual Override / Secondary Fallback**:
   - Expose all displays from `screen.getAllDisplays()` in the Control Panel so the user can target any monitor, defaulting to the detected Companion 1 display (or first non-primary display if none matched).

### 1.3 Holo BrowserWindow Configuration
- Position using `display.bounds` (`x`, `y`, `width`, `height`), with:
  ```ts
  {
    x: target.bounds.x,
    y: target.bounds.y,
    width: target.bounds.width,
    height: target.bounds.height,
    frame: false,
    fullscreen: true,
    fullscreenable: true,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    webPreferences: { backgroundThrottling: false, ... }
  }
  ```
- Subscribe to `screen.on('display-metrics-changed')`, `display-added`, and `display-removed` to re-align the window and push `{ rotation: display.rotation, scaleFactor: display.scaleFactor, physWidth, physHeight }` to the renderer.
- **Critical**: Never apply CSS zoom or non-1:1 pixel scaling to the WebGL canvas; `renderer.setPixelRatio(window.devicePixelRatio)` must map 1 fragment = 1 physical panel pixel (`1440×2560` or `2560×1440`) to prevent Moiré interference.

---

## 2. Multi-View Quilt & Lenticular Swizzle Spec (`@renderer`)

### 2.1 Quilt Layout
All three official CubeVi open-source repos use a **40-view** (`8 × 5`) quilt:
- `cols = 8` (`imgs_count_x`), `rows = 5` (`imgs_count_y`), `totalViews = 40`.
- Reference tile sizes: `540 × 960` (`4320 × 4800` quilt in Unity/Blender) or `450 × 800` (`3600 × 4000` quilt in `3DMonitor`).
- **Recommended WebGL2 Real-Time Default**: **`360 × 640` per view (`2880 × 3200` quilt)** (or `450 × 800` → `3600 × 4000` if GPU budget allows). Both stay under WebGL `4096×4096` texture limits, preserve the 9:16 aspect ratio, and run smoothly at 60 FPS in Electron.

### 2.2 Off-Axis Multi-View Camera Array
Based on `CubeVi-Swizzle-Unity/Scripts/BatchCameraManager.cs`:
- **Viewing Cone**: `theta = 40°` total horizontal viewing angle (`halfTheta = 20°`, `tan(20°) ≈ 0.36397`).
- **Parallel Off-Axis Frustum (No Toe-In)**:
  - All `N = 40` cameras share the same orientation (parallel optical axes) and shift horizontally along the camera's local `+X` axis.
  - For view index `i ∈ [0, N - 1]`:
    ```ts
    const t = i / (N - 1); // 0 (leftmost) -> 1 (rightmost)
    const xFov = focalPlane * Math.tan(THREE.MathUtils.degToRad(theta * 0.5));
    const camOffsetX = (2 * t - 1) * xFov * depthStrength;

    // Position camera horizontally shifted from rig center
    cam.position.copy(rigPos).addScaledVector(rigRight, camOffsetX);
    cam.quaternion.copy(rigQuat);

    // Asymmetric perspective frustum so objects at z = focalPlane have ZERO disparity
    const halfH = near * Math.tan(THREE.MathUtils.degToRad(fovY * 0.5));
    const halfW = halfH * viewAspect;
    const shift = -(camOffsetX * near) / focalPlane;
    cam.projectionMatrix.makePerspective(
      -halfW + shift,
       halfW + shift,
       halfH,
      -halfH,
      near,
      far
    );
    ```
  - **Depth convention**:
    - Distance `= focalPlane`: locked on the screen glass (sharpest, zero parallax).
    - Distance `< focalPlane` (`+Z` toward viewer): pops **out** of the screen (e.g., `waiting_input` lunge, floating `?`/`!` icons).
    - Distance `> focalPlane` (`-Z` into screen): recedes **behind** the glass.
    - Comfortable depth window from CubeVi Unity SDK: `[0.96 * focalPlane, 1.08 * focalPlane]` (can be widened modestly with `depthStrength` on pure-black deep-space backgrounds).
- **Quilt Rendering**:
  - Render each view `i` into a single `THREE.WebGLRenderTarget` (`quiltW × quiltH`) using `renderer.setViewport(col * tileW, row * tileH, tileW, tileH)` and `renderer.setScissor(...)`, where `col = i % cols` and `row = Math.floor(i / cols)` (bottom-left origin in WebGL).

### 2.3 Lenticular Swizzle Fragment Shader (Exact CubeVi Math)
Derived directly from `CubeVi/3DMonitor/src/view/viewer/shader.ts`, `CubeVi/CubeVi-Swizzle-Unity/Shader/MultiView.shader`, and `CubeVi/CubeVi-Swizzle-Blender`:

Each physical RGB pixel consists of 3 horizontal subpixels (`bias = 0.0` for R, `1.0` for G, `2.0` for B). The lenticular phase `x_local ∈ [0, pitch)` determines which view index `choice ∈ [0, totalViews - 1]` illuminates each subpixel:

```glsl
precision highp float;

varying vec2 vUv;

uniform sampler2D uQuilt;
uniform vec2 uPanelSize;      // Physical native panel size: vec2(1440.0, 2560.0)
uniform vec2 uQuiltGrid;      // vec2(8.0, 5.0)
uniform float uTotalViews;    // 40.0
uniform float uPitch;         // CubeVi "interval" / "lineNumber" (default ~19.6169)
uniform float uSlope;         // CubeVi "slope" / "obliquity" (default ~0.1021)
uniform float uCenter;        // CubeVi "x0" / "deviation" (default ~3.59)
uniform float uInvertViews;   // 0.0 = normal, 1.0 = reverse view order
uniform int uRotationMode;    // 0 = native portrait (0°), 1 = 90° CW, 2 = 180°, 3 = 270° CW

vec2 toNativePanelUV(vec2 uv) {
    if (uRotationMode == 1) return vec2(uv.y, 1.0 - uv.x);
    if (uRotationMode == 2) return vec2(1.0 - uv.x, 1.0 - uv.y);
    if (uRotationMode == 3) return vec2(1.0 - uv.y, uv.x);
    return uv;
}

float getChoiceFloat(vec2 nativeUV, float subpixelBias) {
    // 1:1 physical pixel center coordinates in native 1440x2560 portrait space
    float x = floor(nativeUV.x * uPanelSize.x) + 0.5;
    float y = floor((1.0 - nativeUV.y) * uPanelSize.y) + 0.5;
    float x1 = (x + y * uSlope) * 3.0 + subpixelBias;
    float xLocal = mod(x1 + uCenter, uPitch);
    return xLocal / uPitch;
}

vec4 sampleView(vec2 viewUV, float choiceFloat) {
    float idx = floor(clamp(choiceFloat, 0.0, 0.999999) * uTotalViews);
    if (uInvertViews > 0.5) {
        idx = (uTotalViews - 1.0) - idx;
    }
    // Matches WebGL bottom-to-top, left-to-right tile rendering (col = idx % cols, row = floor(idx / cols))
    float col = mod(idx, uQuiltGrid.x);
    float row = floor(idx / uQuiltGrid.x);
    vec2 cellUV = (vec2(col, row) + clamp(viewUV, 0.001, 0.999)) / uQuiltGrid;
    return texture2D(uQuilt, cellUV);
}

void main() {
    vec2 nativeUV = toNativePanelUV(vUv);
    // Flip subpixel order to BGR when panel is rotated 180°
    float bR = (uRotationMode == 2) ? 2.0 : 0.0;
    float bG = 1.0;
    float bB = (uRotationMode == 2) ? 0.0 : 2.0;

    // Sample view using nativeUV (if upright on portrait panel) or vUv (matching quilt aspect)
    vec2 sampleUV = (uRotationMode == 1 || uRotationMode == 3) ? nativeUV : vUv;

    float r = sampleView(sampleUV, getChoiceFloat(nativeUV, bR)).r;
    float g = sampleView(sampleUV, getChoiceFloat(nativeUV, bG)).g;
    float b = sampleView(sampleUV, getChoiceFloat(nativeUV, bB)).b;

    gl_FragColor = vec4(r, g, b, 1.0);
}
```

### 2.4 Host Unit Ground-Truth Calibration & Auto-Discovery (`@shell`)
From `CubeVi/3DMonitor` (`src/background.ts`, `README.md`) and CubeVi's plaintext Unity log on this host (`%USERPROFILE%\AppData\LocalLow\cubevi\DynamicMusic\Player.log`), **this exact Companion 1 unit (`deviceId: "ZX3695"`, `deviceNumber: "CP057010325010559"`)** has factory/platform calibration:

| Parameter | CubeVi Name | **This Host Unit (`ZX3695`)** | Generic SDK Sample | Control Panel Range & Step |
|---|---|---|---|---|
| `pitch` | `interval` / `lineNumber` | **`19.6145`** | `19.6169` | `18.5` – `20.8`, step `0.0005` |
| `slope` | `slope` / `obliquity` | **`0.1066`** | `0.1021` | `-0.20` – `0.20`, step `0.0005` |
| `center` | `x0` / `deviation` | **`-0.6477275`** *(or `18.9668` mod `pitch`)* | `3.59` | `-20.0` – `20.0`, step `0.05` |
| `focalPlane` | Relative Z-offset around `z = 0` | **`0.0`** *(locks `z = 0` character onto glass)* | — | `-1.0` – `1.0`, step `0.05` |
| `depthStrength` | Baseline multiplier | **`1.0`** | — | `0.0` – `2.5`, step `0.05` |
| `invertViews` | View order flip | **`false`** *(orthoscopic by default)* | — | Boolean toggle |

> **Why `0.1021` vs `0.1066` broke 3D**: Over `2560 × 3 = 7680` vertical subpixels, a `0.0045` slope error accumulates `34.56` subpixels = **`1.76` full lenticular periods** of phase wrap from top to bottom, splitting upper and lower body across opposite views.

**Automatic Calibration Discovery Order (`electron/`)**:
1. **OpenstageAI Named Pipe IPC** (`\\?\pipe\OpenstageAI_server_pipe`, documented in `CubeVi/3DMonitor/README.md`): connect with `net.connect` (600 ms timeout, fail-silent), send `{"id":"inbuilt","app_id":"1892196063633854465","app_key":"173996967169098","app_secret":"1CmV^IMWllERG1z-mSq2","app_version":"1.0.4","request_type":"getDeivice"}`, and read `{ lineNumber, obliquity, deviation }` from `response.response_data?.config || response.config`.
2. **Plaintext CubeVi Unity Log Fallback** (works even when OpenstageAI is closed): scan `%USERPROFILE%\AppData\LocalLow\cubevi\*\Player*.log` for the latest JSON `"lineNumber":...,"obliquity":...,"deviation":...`.
3. **Host-Calibrated Default + Stale Settings Migration**: default to `{ pitch: 19.6145, slope: 0.1066, center: -0.6477275, focalPlane: 0.0 }` and migrate stale `%APPDATA%\kemi-holo\kemi-settings.json` entries that still carry old `v1` defaults (`pitch === 19.6169`, `slope === 0.1021`, or `focalPlane > 1.5`).

### 2.5 Four Mandatory Optical Rules for True Glasses-Free 3D (`@renderer`)
1. **1-Indexed Pixel Coordinates (`+0.5` offset on `gl_FragCoord`)**:
   - All 3 official CubeVi shaders (`3DMonitor/shader.ts`: `floor(pos.x * W) + 1.0`, Unity `MultiView.shader`: `pos.x * W + 0.5 = (ix + 0.5) + 0.5 = ix + 1.0`, Blender) evaluate `x ∈ [1.0, 1440.0]` and `y ∈ [1.0, 2560.0]`.
   - With WebGL `gl_FragCoord` (`ix + 0.5`), compute `px = gl_FragCoord.x + 0.5` and `pyTopDown = (uResolution.y - gl_FragCoord.y) + 0.5`, and wrap modulo safely for negative `uCenter`: `mod(mod(x1 + uCenter, p) + p, p)`.
2. **Orthoscopic View Direction (`choice = 0` → Rightmost Camera `+X`, `choice = 39` → Leftmost Camera `-X`)**:
   - Verified on `3DGallery` 40-view reference MP4 (`4320×4800`) + `3DMonitor/shader.ts`: under a convex cylindrical microlens, the left subpixel (`choice = 0`) refracts to the viewer's **right eye (`+X`)** and the right subpixel (`choice = 39`) refracts to the viewer's **left eye (`-X`)**.
   - Therefore, with `invertViews = false`, `choice = 0` MUST sample `offsetX = +xMax` (rightmost camera) and `choice = 39` MUST sample `offsetX = -xMax` (leftmost camera).
3. **Zero-Parallax Focal Plane Locked to Character (`z = 0`)**:
   - Always compute `focalDist = baseCameraPos.z - focalPlaneOffset` (default `focalPlaneOffset = 0.0`) so the character's core at `z = 0` has **0 px disparity** across all 40 views (zero double-imaging across lobe boundaries), while `+Z` parts/icons pop out and `-Z` plinth/particles recede in.
4. **Telephoto Narrow-FOV Camera Rig (`fovDeg ≈ 18°`, matching CubeVi `BatchCameraManager.cs` `14.4°`)**:
   - Use `fovDeg = 18` with `baseCameraPos.z = 11.4` (Portrait) / `9.7` (Landscape) and `halfBaseline = focalDist * tan(20°) * 0.135 * depthStrength` so the character stays within CubeVi's `[0.96 * focalDist, 1.04 * focalDist]` sharp fusion zone.

### 2.6 Minimizing Left-Right Lobe-Boundary Jumps (`39 ↔ 0` Wrap Seam)
1. **Verbatim Y-Axis Verification**:
   - Both `CubeVi/3DMonitor/src/view/viewer/shader.ts` (`float y = floor((1.0 - pos.y) * gridSizeY) + 1.0;`) and `CubeVi-Swizzle-Unity/Shader/MultiView.shader` (`float y = (1.0 - pos.y) * _OutputSizeY + 0.5;` on a bottom-left-UV Unity Quad) use **top-down `y ∈ [1.0, 2560.0]`** paired with positive `slope = +0.1066`. Do **not** invert `y`.
2. **Center Phase (`deviation` `-0.6477` vs `originDeviation` `4.6482`) & Half-Pitch Seam Shift**:
   - Unit `ZX3695` reports `originDeviation = 4.6481875` (factory `0°` normal center) and `deviation = -0.6477275` (user's last saved off-axis seat angle in OpenstageAI, shifted `5.30` subpixels = `10.8°`).
   - Adding `pitch * 0.5` (`+9.80725` subpixels, wrapped into `[-20, 20]`) shifts the `View 39 ↔ View 0` lobe seam by `180°` of phase (`20°` angularly), immediately moving any front-facing jump seam to the outer `±20°` edges.
3. **Z-Depth Comfort Envelope (`|z| ≤ 0.38` world units at `focalDist = 11.4`)**:
   - Keep total 40-view cone disparity `≤ 28 px` (`~1.4 mm` on the 5.7" panel) across all props/particles (`plinthGroup.scale.z ≈ 0.46`, particles/orbs `|z| ≤ 0.38`, icons/keyboard/lunge `z ≤ 0.34`) so crossing a `39 ↔ 0` lobe boundary never produces large 80–160 px background/plinth snaps.
4. **Intra-Lobe Sub-View Interpolation + Narrow Seam Cross-Fade**:
   - Interpolate adjacent views `mix(sampleView(i0), sampleView(i1), fract)` for `v = choiceFloat * (N - 1)` within `[0, N - 1]` to eliminate discrete 40-step quantization, with an optional narrow (`choiceFloat > 0.95`) edge cross-fade toward View `N - 1` (`choice = 0`) to soften the wrap edge without creating a wide pseudoscopic zone.

---

## 3. Portrait vs. Landscape & Three.js WebGL2 Critical Pitfalls

1. **Physical Portrait Panel (`1440 × 2560`) in Official CubeVi Apps (`3DMonitor`, Unity, Blender)**:
   - Official CubeVi documentation (`3DMonitor/doc/images/3DMonitor_3.jpg` & `3DMonitor_4.jpg`, `CubeVi-Swizzle-Unity/doc/Usage_ZH.md`) confirms Companion 1 (`CP05701...` / `OPC-0157-25`) is physically a **vertical portrait display** (`1440 × 2560`, cables at bottom short edge; measured unit calibration in `3DMonitor_4.jpg`: `lineNumber = 19.61658`, `obliquity = 0.102033`, `deviation = 16.4879275`).
   - Windows 10/11 often defaults newly connected HDMI portrait panels to **Landscape (`2560 × 1440`, `DMDO_90`, `scaleFactor = 2.25`)**.
   - **Never auto-rotate/swap X & Y in `'auto'` mode**: All CubeVi shaders keep `x` along horizontal screen pixels, `y` along vertical screen pixels, and `sampleUV = vUv` (upright in the current OS desktop orientation) with `quiltViewAspect = width / height`. Swapping `x`/`y` automatically when Windows is in Landscape turns lenticular stripes into horizontal bands and rotates the character sideways in desktop/screenshots. Keep `uRotationMode = 0` by default (only rotate if the user explicitly picks `90° CW` / `270° CCW` override), and show a UI hint recommending Windows **Portrait (`纵向 1440×2560`)** when `OPC-0157-25` is detected in Landscape.

2. **Three.js `setPixelRatio(2.25)` + `WebGLRenderTarget` Viewport Multiplication Bug (CRITICAL)**:
   - In Three.js `WebGLRenderer`, `setViewport(x, y, w, h)` and `setScissor(x, y, w, h)` multiply coordinates by `_pixelRatio` **even when rendering into an offscreen `WebGLRenderTarget`**!
   - At Companion 1's `225%` DPI scaling (`dpr = 2.25`), calling `setViewport(col * 360, row * 640, 360, 640)` with `_pixelRatio = 2.25` scales tiles to `810 × 1440` inside a `2880 × 3200` `quiltTarget`, clipping 32 of the 40 views outside the texture (leaving 80% of views pure black!).
   - **Mandatory Fix**: Call `renderer.setPixelRatio(1)` **before** `renderer.setRenderTarget(quiltTarget)` (and before `setViewport`/`setScissor` on the quilt), then restore `renderer.setPixelRatio(dpr)` **before** `renderer.setRenderTarget(null)` for the final screen pass! Also use `gl_FragCoord.xy` with `renderer.getDrawingBufferSize(...)` (`x = gl_FragCoord.x`, `y = uResolution.y - gl_FragCoord.y`) for exact `0.5`-centered physical pixel coordinates without fractional `1138 * 2.25` UV rounding drift.

3. **Three.js `WebGLRenderTarget` Linear-sRGB Double-Darkening Bug (CRITICAL)**:
   - Three.js always outputs **Linear-sRGB** (`LinearSRGBColorSpace`, with no tone mapping and no sRGB OETF) when rendering to a non-XR `WebGLRenderTarget`.
   - Setting `quiltTarget.texture.colorSpace = THREE.SRGBColorSpace` allocates `SRGB8_ALPHA8`; WebGL2 FBO writes do NOT apply linear-to-sRGB encoding, **so `texture2D(uQuilt, ...)` hardware-decodes already-linear values by `^2.2`**, and omitting `#include <colorspace_fragment>` in the swizzle shader leaves output unencoded — darkening midtones by ~60× (`0.35 -> 0.099`)!
   - **Mandatory Fix**: Use `quiltTarget.texture.colorSpace = THREE.LinearSRGBColorSpace` (preferably `type: THREE.HalfFloatType` to avoid 8-bit linear banding), set `toneMapped: true` on `swizzleMaterial`, and append `#include <tonemapping_fragment>` + `#include <colorspace_fragment>` at the end of `SWIZZLE_FRAGMENT_SHADER`.
