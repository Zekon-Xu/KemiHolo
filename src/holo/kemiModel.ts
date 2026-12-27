import * as THREE from 'three';

export type FaceExpression =
  | 'normal'
  | 'happy'
  | 'wide'
  | 'dizzy'
  | 'thinking';

export interface KemiRig {
  root: THREE.Group;
  bodyPivot: THREE.Group;
  headGroup: THREE.Group;
  leftEar: THREE.Group;
  rightEar: THREE.Group;
  leftTwinTail: THREE.Group;
  rightTwinTail: THREE.Group;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  tailSegments: THREE.Group[];
  haloStar: THREE.Group;
  hairStar: THREE.Mesh;
  leftEyelid: THREE.Mesh;
  rightEyelid: THREE.Mesh;
  setExpression: (expr: FaceExpression) => void;
  setBlink: (amount: number) => void;
  setRimIntensity: (intensity: number) => void;
  dispose: () => void;
}

/**
 * Create a 4-point Gemini star (✦) extruded 3D geometry.
 */
export function createFourPointStarGeometry(
  outerRadius = 0.22,
  innerRadius = 0.055,
  depth = 0.05
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const points = 8;
  for (let i = 0; i < points; i++) {
    const angle = (i * Math.PI) / 4;
    const r = i % 2 === 0 ? outerRadius : innerRadius;
    const x = Math.cos(angle) * r;
    const y = Math.sin(angle) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: depth * 0.35,
    bevelSize: outerRadius * 0.06,
    bevelSegments: 2,
    curveSegments: 8,
  });
  geo.center();
  return geo;
}

/**
 * Apply vertical vertex-color gradient to any BufferGeometry.
 */
function applyVerticalGradient(
  geo: THREE.BufferGeometry,
  topColorHex: number,
  midColorHex: number,
  bottomColorHex: number
): void {
  geo.computeBoundingBox();
  const bbox = geo.boundingBox;
  if (!bbox) return;
  const minY = bbox.min.y;
  const maxY = bbox.max.y;
  const span = Math.max(0.0001, maxY - minY);

  const pos = geo.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const cTop = new THREE.Color(topColorHex);
  const cMid = new THREE.Color(midColorHex);
  const cBot = new THREE.Color(bottomColorHex);
  const tmp = new THREE.Color();

  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    const t = THREE.MathUtils.clamp((y - minY) / span, 0, 1);
    if (t < 0.5) {
      tmp.lerpColors(cBot, cMid, t * 2);
    } else {
      tmp.lerpColors(cMid, cTop, (t - 0.5) * 2);
    }
    colors[i * 3] = tmp.r;
    colors[i * 3 + 1] = tmp.g;
    colors[i * 3 + 2] = tmp.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Enhance MeshStandardMaterial with a crisp Fresnel rim highlight
 * so the chibi figurine pops cleanly against pure black at ~540P 3D resolution.
 */
function makeRimMaterial(
  params: THREE.MeshStandardMaterialParameters,
  rimColorHex: number,
  rimPower = 2.4,
  rimStrength = 0.65,
  rimUniformsList: Array<{ value: number }> = []
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial(params);
  const rimColor = new THREE.Color(rimColorHex);
  const strengthUniform = { value: rimStrength };
  rimUniformsList.push(strengthUniform);

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRimColor = { value: rimColor };
    shader.uniforms.uRimPower = { value: rimPower };
    shader.uniforms.uRimStrength = strengthUniform;

    shader.fragmentShader =
      `uniform vec3 uRimColor;\nuniform float uRimPower;\nuniform float uRimStrength;\n` +
      shader.fragmentShader;

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      `
      vec3 rimNormal = normalize(vNormal);
      vec3 rimViewDir = normalize(vViewPosition);
      float rimFactor = pow(1.0 - max(dot(rimNormal, rimViewDir), 0.0), uRimPower);
      gl_FragColor.rgb += uRimColor * rimFactor * uRimStrength;
      #include <dithering_fragment>
      `
    );
  };
  mat.customProgramCacheKey = () => `kemi-rim-${rimColorHex}-${rimPower}`;
  return mat;
}

/**
 * Build an expressive anime eye (layered 3D geometry for crispness + real 3D parallax).
 */
function buildAnimeEye(
  irisTopHex: number,
  irisBottomHex: number,
  side: -1 | 1
): { group: THREE.Group; eyelid: THREE.Mesh } {
  const group = new THREE.Group();

  // Sclera (white eye base)
  const scleraGeo = new THREE.CircleGeometry(0.112, 24);
  scleraGeo.scale(0.92, 1.08, 1);
  const scleraMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const sclera = new THREE.Mesh(scleraGeo, scleraMat);
  group.add(sclera);

  // Iris with vertical gradient
  const irisGeo = new THREE.CircleGeometry(0.088, 24);
  irisGeo.scale(0.9, 1.08, 1);
  applyVerticalGradient(irisGeo, irisTopHex, irisTopHex, irisBottomHex);
  const irisMat = new THREE.MeshBasicMaterial({ vertexColors: true });
  const iris = new THREE.Mesh(irisGeo, irisMat);
  iris.position.set(side * -0.006, -0.004, 0.004);
  group.add(iris);

  // Deep pupil
  const pupilGeo = new THREE.CircleGeometry(0.044, 20);
  pupilGeo.scale(0.88, 1.06, 1);
  const pupilMat = new THREE.MeshBasicMaterial({ color: 0x130b2b });
  const pupil = new THREE.Mesh(pupilGeo, pupilMat);
  pupil.position.set(side * -0.006, -0.004, 0.008);
  group.add(pupil);

  // Lower luminous crescent highlight
  const lowerGlowGeo = new THREE.RingGeometry(0.052, 0.072, 20, 1, Math.PI * 1.15, Math.PI * 0.7);
  const lowerGlowMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.72,
    side: THREE.DoubleSide,
  });
  const lowerGlow = new THREE.Mesh(lowerGlowGeo, lowerGlowMat);
  lowerGlow.position.set(side * -0.006, -0.006, 0.01);
  group.add(lowerGlow);

  // Big primary catchlight
  const hl1 = new THREE.Mesh(
    new THREE.CircleGeometry(0.028, 14),
    new THREE.MeshBasicMaterial({ color: 0xffffff })
  );
  hl1.position.set(-0.026, 0.036, 0.013);
  group.add(hl1);

  // Secondary 4-point star catchlight inside eye
  const starHlGeo = createFourPointStarGeometry(0.022, 0.007, 0.002);
  const starHl = new THREE.Mesh(
    starHlGeo,
    new THREE.MeshBasicMaterial({ color: 0xfff7cc })
  );
  starHl.position.set(0.028, -0.028, 0.014);
  group.add(starHl);

  // Crisp upper eyelash arch
  const lashCurve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(-0.105, 0.055, 0.015),
    new THREE.Vector3(0, 0.135, 0.018),
    new THREE.Vector3(0.105, 0.055, 0.015)
  );
  const lashGeo = new THREE.TubeGeometry(lashCurve, 14, 0.016, 8, false);
  const lashMat = new THREE.MeshBasicMaterial({ color: 0x1d1338 });
  const lash = new THREE.Mesh(lashGeo, lashMat);
  group.add(lash);

  // Eyelid shutter for blinking (skin-colored cap that slides down)
  const lidGeo = new THREE.CircleGeometry(0.125, 20);
  lidGeo.scale(1.0, 1.15, 1);
  const lidMat = new THREE.MeshStandardMaterial({
    color: 0xffe4d6,
    roughness: 0.65,
    metalness: 0.0,
  });
  const eyelid = new THREE.Mesh(lidGeo, lidMat);
  eyelid.position.set(0, 0.14, 0.02);
  eyelid.scale.y = 0.01;
  eyelid.visible = false;
  group.add(eyelid);

  return { group, eyelid };
}

/**
 * Build happy (^ ^) curved arc eye mesh.
 */
function buildHappyArcEye(): THREE.Mesh {
  const curve = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(-0.09, -0.02, 0),
    new THREE.Vector3(0, 0.08, 0),
    new THREE.Vector3(0.09, -0.02, 0)
  );
  const geo = new THREE.TubeGeometry(curve, 14, 0.018, 8, false);
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x20123d }));
}

/**
 * Build dizzy (> <) chevron eye mesh.
 */
function buildDizzyEye(side: -1 | 1): THREE.Group {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({ color: 0x20123d });
  const dir = side === -1 ? 1 : -1; // left eye '>' points right, right eye '<' points left
  const topCurve = new THREE.LineCurve3(
    new THREE.Vector3(-0.07 * dir, 0.06, 0),
    new THREE.Vector3(0.06 * dir, 0, 0)
  );
  const botCurve = new THREE.LineCurve3(
    new THREE.Vector3(0.06 * dir, 0, 0),
    new THREE.Vector3(-0.07 * dir, -0.06, 0)
  );
  g.add(new THREE.Mesh(new THREE.TubeGeometry(topCurve, 4, 0.018, 8, false), mat));
  g.add(new THREE.Mesh(new THREE.TubeGeometry(botCurve, 4, 0.018, 8, false), mat));
  return g;
}

/**
 * Build cute cat mouth ('w' smile, 'o' surprised, '~' dizzy).
 */
function buildMouthSet(): {
  normal: THREE.Group;
  happy: THREE.Group;
  wide: THREE.Mesh;
  dizzy: THREE.Mesh;
} {
  const mat = new THREE.MeshBasicMaterial({ color: 0xc95a7a });

  // Normal cute cat 'w' smile
  const normal = new THREE.Group();
  const leftW = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(-0.055, 0.012, 0),
    new THREE.Vector3(-0.028, -0.024, 0),
    new THREE.Vector3(0, 0.008, 0)
  );
  const rightW = new THREE.QuadraticBezierCurve3(
    new THREE.Vector3(0, 0.008, 0),
    new THREE.Vector3(0.028, -0.024, 0),
    new THREE.Vector3(0.055, 0.012, 0)
  );
  normal.add(new THREE.Mesh(new THREE.TubeGeometry(leftW, 10, 0.009, 6, false), mat));
  normal.add(new THREE.Mesh(new THREE.TubeGeometry(rightW, 10, 0.009, 6, false), mat));

  // Happy open cat smile
  const happy = new THREE.Group();
  const openGeo = new THREE.CircleGeometry(0.052, 16, Math.PI, Math.PI);
  const openMat = new THREE.MeshBasicMaterial({ color: 0xff6b94, side: THREE.DoubleSide });
  const openMesh = new THREE.Mesh(openGeo, openMat);
  openMesh.position.y = 0.01;
  happy.add(openMesh);
  happy.add(normal.clone());

  // Surprised 'o' mouth
  const wide = new THREE.Mesh(
    new THREE.CircleGeometry(0.036, 16),
    new THREE.MeshBasicMaterial({ color: 0xff6b94 })
  );
  wide.scale.set(0.85, 1.15, 1);

  // Dizzy wavy mouth
  const dizzyCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.06, -0.005, 0),
    new THREE.Vector3(-0.025, 0.015, 0),
    new THREE.Vector3(0.025, -0.015, 0),
    new THREE.Vector3(0.06, 0.005, 0),
  ]);
  const dizzy = new THREE.Mesh(
    new THREE.TubeGeometry(dizzyCurve, 14, 0.01, 6, false),
    mat
  );

  return { normal, happy, wide, dizzy };
}

/**
 * Create the complete procedural Q-version Kemi (哈基米 / Gemini 二创猫娘) 3D character.
 */
export function createKemiModel(): KemiRig {
  const root = new THREE.Group();
  root.name = 'KemiRoot';

  const bodyPivot = new THREE.Group();
  bodyPivot.position.set(0, -0.1, 0);
  root.add(bodyPivot);

  const rimUniforms: Array<{ value: number }> = [];

  // Shared high-contrast figurine materials
  const skinMat = makeRimMaterial(
    { color: 0xffe6d8, roughness: 0.55, metalness: 0.02 },
    0x78c8ff,
    2.6,
    0.4,
    rimUniforms
  );
  const dressWhiteMat = makeRimMaterial(
    { color: 0xf4f7ff, roughness: 0.35, metalness: 0.12 },
    0x66d9ff,
    2.2,
    0.7,
    rimUniforms
  );
  const dressIndigoMat = makeRimMaterial(
    { color: 0x2d2466, roughness: 0.38, metalness: 0.25 },
    0x9b6dff,
    2.0,
    0.85,
    rimUniforms
  );
  const trimGlowMat = new THREE.MeshStandardMaterial({
    color: 0x6ce5ff,
    emissive: 0x38b6ff,
    emissiveIntensity: 1.4,
    roughness: 0.2,
    metalness: 0.3,
  });
  const starGoldMat = new THREE.MeshStandardMaterial({
    color: 0xaef0ff,
    emissive: 0x5c8aff,
    emissiveIntensity: 1.8,
    roughness: 0.15,
    metalness: 0.4,
  });
  const hairMat = makeRimMaterial(
    { vertexColors: true, roughness: 0.32, metalness: 0.18 },
    0x56d8ff,
    2.1,
    0.9,
    rimUniforms
  );
  const innerEarMat = new THREE.MeshStandardMaterial({
    color: 0xff9ec7,
    emissive: 0xff5ca8,
    emissiveIntensity: 0.2,
    roughness: 0.6,
  });

  // -------------------------------------------------------------------------
  // 1. TORSO & CUTE TECH-WHITE / DEEP BLUE-VIOLET DRESS
  // -------------------------------------------------------------------------
  const torsoGroup = new THREE.Group();
  bodyPivot.add(torsoGroup);

  // Upper white tech bodice
  const bodiceGeo = new THREE.CylinderGeometry(0.18, 0.22, 0.38, 20);
  const bodice = new THREE.Mesh(bodiceGeo, dressWhiteMat);
  bodice.position.set(0, -0.14, 0);
  torsoGroup.add(bodice);

  // Sailor-style tech collar
  const collarGeo = new THREE.CylinderGeometry(0.21, 0.25, 0.1, 20);
  const collar = new THREE.Mesh(collarGeo, dressIndigoMat);
  collar.position.set(0, 0.01, 0);
  torsoGroup.add(collar);

  // Collar glowing cyan rim
  const collarTrim = new THREE.Mesh(
    new THREE.TorusGeometry(0.24, 0.014, 8, 28),
    trimGlowMat
  );
  collarTrim.rotation.x = Math.PI / 2;
  collarTrim.position.set(0, -0.035, 0);
  torsoGroup.add(collarTrim);

  // Chest bow + mini Gemini star brooch
  const bowLeft = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.12, 8), dressIndigoMat);
  bowLeft.rotation.z = -Math.PI / 2.2;
  bowLeft.position.set(-0.055, -0.07, 0.21);
  torsoGroup.add(bowLeft);

  const bowRight = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.12, 8), dressIndigoMat);
  bowRight.rotation.z = Math.PI / 2.2;
  bowRight.position.set(0.055, -0.07, 0.21);
  torsoGroup.add(bowRight);

  const brooch = new THREE.Mesh(createFourPointStarGeometry(0.065, 0.02, 0.02), starGoldMat);
  brooch.position.set(0, -0.07, 0.23);
  torsoGroup.add(brooch);

  // Flared deep blue-violet skirt
  const skirtGeo = new THREE.CylinderGeometry(0.21, 0.44, 0.36, 24, 1, false);
  const skirt = new THREE.Mesh(skirtGeo, dressIndigoMat);
  skirt.position.set(0, -0.45, 0);
  torsoGroup.add(skirt);

  // White tech overskirt peplum
  const peplumGeo = new THREE.CylinderGeometry(0.215, 0.34, 0.16, 24);
  const peplum = new THREE.Mesh(peplumGeo, dressWhiteMat);
  peplum.position.set(0, -0.35, 0);
  torsoGroup.add(peplum);

  // Glowing skirt hem ring
  const skirtHem = new THREE.Mesh(
    new THREE.TorusGeometry(0.435, 0.018, 10, 36),
    trimGlowMat
  );
  skirtHem.rotation.x = Math.PI / 2;
  skirtHem.position.set(0, -0.62, 0);
  torsoGroup.add(skirtHem);

  // Subtle Google-4-color star accents around the front skirt hem
  const googleColors = [0x4285f4, 0xea4335, 0xfbbc05, 0x34a853];
  const accentStarGeo = createFourPointStarGeometry(0.042, 0.013, 0.012);
  googleColors.forEach((hex, idx) => {
    const angle = (-0.52 + idx * 0.35);
    const mat = new THREE.MeshStandardMaterial({
      color: hex,
      emissive: hex,
      emissiveIntensity: 1.4,
      roughness: 0.2,
    });
    const gem = new THREE.Mesh(accentStarGeo, mat);
    const r = 0.41;
    gem.position.set(Math.sin(angle) * r, -0.56, Math.cos(angle) * r);
    gem.rotation.y = angle;
    torsoGroup.add(gem);
  });

  // -------------------------------------------------------------------------
  // 2. ARMS (CHIBI PUFFY SLEEVES + CUTE HANDS)
  // -------------------------------------------------------------------------
  function buildArm(side: -1 | 1): THREE.Group {
    const armPivot = new THREE.Group();
    armPivot.position.set(side * 0.24, -0.04, 0);

    // Puffy white shoulder sleeve
    const sleeve = new THREE.Mesh(new THREE.SphereGeometry(0.115, 16, 14), dressWhiteMat);
    sleeve.scale.set(0.95, 1.05, 0.95);
    sleeve.position.set(side * 0.04, -0.04, 0);
    armPivot.add(sleeve);

    // Forearm
    const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, 0.18, 8, 12), skinMat);
    forearm.position.set(side * 0.08, -0.2, 0.02);
    forearm.rotation.z = side * 0.18;
    armPivot.add(forearm);

    // Cyber cuff ring
    const cuff = new THREE.Mesh(new THREE.TorusGeometry(0.056, 0.012, 8, 16), trimGlowMat);
    cuff.rotation.x = Math.PI / 2;
    cuff.position.set(side * 0.09, -0.26, 0.02);
    armPivot.add(cuff);

    // Cute chibi hand
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.062, 14, 12), skinMat);
    hand.position.set(side * 0.10, -0.33, 0.03);
    armPivot.add(hand);

    return armPivot;
  }

  const leftArm = buildArm(-1);
  const rightArm = buildArm(1);
  bodyPivot.add(leftArm, rightArm);

  // -------------------------------------------------------------------------
  // 3. LEGS & CYBER BOOTS
  // -------------------------------------------------------------------------
  function buildLeg(side: -1 | 1): THREE.Group {
    const legPivot = new THREE.Group();
    legPivot.position.set(side * 0.13, -0.60, 0);

    // Upper thigh (skin)
    const thigh = new THREE.Mesh(new THREE.CapsuleGeometry(0.065, 0.14, 8, 12), skinMat);
    thigh.position.set(0, -0.09, 0);
    legPivot.add(thigh);

    // Knee-high white sock
    const sock = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.055, 0.14, 14), dressWhiteMat);
    sock.position.set(0, -0.22, 0);
    legPivot.add(sock);

    // Cyber boot
    const bootShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.06, 0.14, 14), dressIndigoMat);
    bootShaft.position.set(0, -0.34, 0);
    legPivot.add(bootShaft);

    const bootRing = new THREE.Mesh(new THREE.TorusGeometry(0.066, 0.012, 8, 16), trimGlowMat);
    bootRing.rotation.x = Math.PI / 2;
    bootRing.position.set(0, -0.28, 0);
    legPivot.add(bootRing);

    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.072, 14, 12), dressIndigoMat);
    foot.scale.set(0.95, 0.72, 1.35);
    foot.position.set(0, -0.41, 0.04);
    legPivot.add(foot);

    return legPivot;
  }

  const leftLeg = buildLeg(-1);
  const rightLeg = buildLeg(1);
  bodyPivot.add(leftLeg, rightLeg);

  // -------------------------------------------------------------------------
  // 4. ARTICULATED SWISHING CAT TAIL
  // -------------------------------------------------------------------------
  const tailSegments: THREE.Group[] = [];
  let parentTail: THREE.Object3D = bodyPivot;
  const tailCount = 6;

  for (let i = 0; i < tailCount; i++) {
    const seg = new THREE.Group();
    if (i === 0) {
      seg.position.set(0, -0.52, -0.22);
      seg.rotation.x = -0.35;
    } else {
      seg.position.set(0, 0.04, -0.14);
    }

    const t = i / (tailCount - 1);
    const radius = THREE.MathUtils.lerp(0.055, 0.036, t);
    const segGeo = new THREE.CapsuleGeometry(radius, 0.12, 6, 10);
    segGeo.rotateX(Math.PI / 2);

    const segColor = new THREE.Color().lerpColors(
      new THREE.Color(0x3a6bff),
      new THREE.Color(0xb85cff),
      t
    );
    const segMat = makeRimMaterial(
      { color: segColor, roughness: 0.35, metalness: 0.15 },
      0x6ce5ff,
      2.2,
      0.7,
      rimUniforms
    );
    const mesh = new THREE.Mesh(segGeo, segMat);
    mesh.position.set(0, 0.01, -0.06);
    seg.add(mesh);

    // Glowing star-tuft at the tail tip
    if (i === tailCount - 1) {
      const tipStar = new THREE.Mesh(
        createFourPointStarGeometry(0.075, 0.025, 0.025),
        starGoldMat
      );
      tipStar.position.set(0, 0.03, -0.14);
      seg.add(tipStar);
    }

    parentTail.add(seg);
    tailSegments.push(seg);
    parentTail = seg;
  }

  // -------------------------------------------------------------------------
  // 5. CHIBI HEAD, HETEROCHROMIA EYES & EXPRESSIONS
  // -------------------------------------------------------------------------
  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.08, 0);
  bodyPivot.add(headGroup);

  // Neck
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.09, 0.12, 14), skinMat);
  neck.position.set(0, 0.02, 0);
  headGroup.add(neck);

  // Chibi rounded head
  const headGeo = new THREE.SphereGeometry(0.45, 32, 26);
  headGeo.scale(1.04, 0.96, 0.98);
  const headMesh = new THREE.Mesh(headGeo, skinMat);
  headMesh.position.set(0, 0.44, 0);
  headGroup.add(headMesh);

  // Soft rosy cheek blush ovals
  const blushMat = new THREE.MeshBasicMaterial({
    color: 0xff82a9,
    transparent: true,
    opacity: 0.48,
  });
  const blushGeo = new THREE.CircleGeometry(0.065, 16);
  blushGeo.scale(1.35, 0.65, 1);

  const leftBlush = new THREE.Mesh(blushGeo, blushMat);
  leftBlush.position.set(-0.24, 0.30, 0.375);
  leftBlush.rotation.y = -0.45;
  headGroup.add(leftBlush);

  const rightBlush = new THREE.Mesh(blushGeo, blushMat);
  rightBlush.position.set(0.24, 0.30, 0.375);
  rightBlush.rotation.y = 0.45;
  headGroup.add(rightBlush);

  // Face container positioned cleanly on front of chibi head
  const faceGroup = new THREE.Group();
  faceGroup.position.set(0, 0.39, 0.445);
  headGroup.add(faceGroup);

  // Heterochromia eyes: Left = Ice-Blue, Right = Violet-Pink
  const leftEyeBuild = buildAnimeEye(0x28c8ff, 0x1a56ff, -1);
  leftEyeBuild.group.position.set(-0.165, 0.02, -0.02);
  leftEyeBuild.group.rotation.y = -0.26;
  faceGroup.add(leftEyeBuild.group);

  const rightEyeBuild = buildAnimeEye(0xe05cff, 0xff52a8, 1);
  rightEyeBuild.group.position.set(0.165, 0.02, -0.02);
  rightEyeBuild.group.rotation.y = 0.26;
  faceGroup.add(rightEyeBuild.group);

  // Alternate eye meshes for Happy (^ ^) and Dizzy (> <)
  const happyLeftEye = buildHappyArcEye();
  happyLeftEye.position.set(-0.165, 0.02, 0.0);
  happyLeftEye.rotation.y = -0.26;
  happyLeftEye.visible = false;
  faceGroup.add(happyLeftEye);

  const happyRightEye = buildHappyArcEye();
  happyRightEye.position.set(0.165, 0.02, 0.0);
  happyRightEye.rotation.y = 0.26;
  happyRightEye.visible = false;
  faceGroup.add(happyRightEye);

  const dizzyLeftEye = buildDizzyEye(-1);
  dizzyLeftEye.position.set(-0.165, 0.02, 0.0);
  dizzyLeftEye.rotation.y = -0.26;
  dizzyLeftEye.visible = false;
  faceGroup.add(dizzyLeftEye);

  const dizzyRightEye = buildDizzyEye(1);
  dizzyRightEye.position.set(0.165, 0.02, 0.0);
  dizzyRightEye.rotation.y = 0.26;
  dizzyRightEye.visible = false;
  faceGroup.add(dizzyRightEye);

  // Mouths
  const mouths = buildMouthSet();
  const mouthHolder = new THREE.Group();
  mouthHolder.position.set(0, -0.125, 0.01);
  mouthHolder.add(mouths.normal, mouths.happy, mouths.wide, mouths.dizzy);
  mouths.happy.visible = false;
  mouths.wide.visible = false;
  mouths.dizzy.visible = false;
  faceGroup.add(mouthHolder);

  // -------------------------------------------------------------------------
  // 6. BLUE-TO-PURPLE GRADIENT HAIR (DOME, BANGS, TWIN TAILS)
  // -------------------------------------------------------------------------
  const hairGroup = new THREE.Group();
  hairGroup.position.set(0, 0.44, 0);
  headGroup.add(hairGroup);

  // Main hair cap (back & crown — tilted backward so front forehead/eyes are 100% uncovered)
  const capGeo = new THREE.SphereGeometry(0.495, 28, 22, 0, Math.PI * 2, 0, Math.PI * 0.52);
  capGeo.scale(1.04, 1.0, 1.03);
  applyVerticalGradient(capGeo, 0x3ecfff, 0x5d56ff, 0x9b4dff);
  const hairCap = new THREE.Mesh(capGeo, hairMat);
  hairCap.position.set(0, 0.05, -0.03);
  hairCap.rotation.x = -0.46;
  hairGroup.add(hairCap);

  // Sculpted front bangs (framed cleanly ABOVE her heterochromia eyes)
  const bangSpecs = [
    { x: 0.0, y: 0.27, z: 0.42, rz: 0.0, sx: 0.11, sy: 0.20 },
    { x: -0.14, y: 0.27, z: 0.39, rz: 0.16, sx: 0.10, sy: 0.21 },
    { x: 0.14, y: 0.27, z: 0.39, rz: -0.16, sx: 0.10, sy: 0.21 },
    { x: -0.28, y: 0.20, z: 0.31, rz: 0.30, sx: 0.11, sy: 0.26 },
    { x: 0.28, y: 0.20, z: 0.31, rz: -0.30, sx: 0.11, sy: 0.26 },
    // Cheek-framing side locks (stay to the outside of the eyes)
    { x: -0.41, y: -0.08, z: 0.16, rz: 0.12, sx: 0.10, sy: 0.46 },
    { x: 0.41, y: -0.08, z: 0.16, rz: -0.12, sx: 0.10, sy: 0.46 },
  ];

  for (const b of bangSpecs) {
    const bangGeo = new THREE.ConeGeometry(b.sx, b.sy, 10);
    bangGeo.rotateX(Math.PI); // point downwards
    applyVerticalGradient(bangGeo, 0x45d6ff, 0x6258ff, 0xb054ff);
    const bang = new THREE.Mesh(bangGeo, hairMat);
    bang.position.set(b.x, b.y, b.z);
    bang.rotation.z = b.rz;
    bang.rotation.x = -0.22;
    hairGroup.add(bang);
  }

  // Flowing Twin Tails (bouncy articulated hair bundles)
  function buildTwinTail(side: -1 | 1): THREE.Group {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.45, 0.22, -0.12);

    // Glowing hair tie ring
    const tie = new THREE.Mesh(new THREE.TorusGeometry(0.085, 0.022, 8, 18), trimGlowMat);
    tie.rotation.y = Math.PI / 2;
    pivot.add(tie);

    // Curved twin-tail volume using TubeGeometry along CatmullRomCurve3
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(side * 0.16, -0.18, -0.05),
      new THREE.Vector3(side * 0.22, -0.52, -0.10),
      new THREE.Vector3(side * 0.14, -0.86, -0.04),
    ]);
    const tailGeo = new THREE.TubeGeometry(curve, 18, 0.115, 12, false);
    // Taper the radius along the tube for a stylized anime lock
    const pos = tailGeo.attributes.position;
    const centerPoint = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      const u = Math.floor(i / 13) / 18;
      curve.getPoint(Math.min(1, u), centerPoint);
      const vx = pos.getX(i) - centerPoint.x;
      const vy = pos.getY(i) - centerPoint.y;
      const vz = pos.getZ(i) - centerPoint.z;
      const taper = THREE.MathUtils.lerp(0.85, 0.18, Math.pow(u, 1.2)) + Math.sin(u * Math.PI) * 0.35;
      pos.setXYZ(
        i,
        centerPoint.x + vx * taper,
        centerPoint.y + vy * taper,
        centerPoint.z + vz * taper
      );
    }
    tailGeo.computeVertexNormals();
    applyVerticalGradient(tailGeo, 0x3ecfff, 0x6752ff, 0xc454ff);

    const mesh = new THREE.Mesh(tailGeo, hairMat);
    pivot.add(mesh);

    return pivot;
  }

  const leftTwinTail = buildTwinTail(-1);
  const rightTwinTail = buildTwinTail(1);
  hairGroup.add(leftTwinTail, rightTwinTail);

  // Glowing 4-point Gemini Star (✦) hair ornament on right bangs
  const hairStar = new THREE.Mesh(
    createFourPointStarGeometry(0.115, 0.032, 0.025),
    starGoldMat
  );
  hairStar.position.set(0.28, 0.24, 0.39);
  hairStar.rotation.set(-0.15, 0.45, -0.2);
  hairGroup.add(hairStar);

  // -------------------------------------------------------------------------
  // 7. ANIMATED CAT EARS
  // -------------------------------------------------------------------------
  function buildCatEar(side: -1 | 1): THREE.Group {
    const earPivot = new THREE.Group();
    earPivot.position.set(side * 0.27, 0.80, 0.03);
    earPivot.rotation.z = -side * 0.24;

    const outerGeo = new THREE.ConeGeometry(0.15, 0.32, 4);
    outerGeo.scale(1.0, 1.0, 0.65);
    applyVerticalGradient(outerGeo, 0x9b52ff, 0x5654ff, 0x3ac8ff);
    const outer = new THREE.Mesh(outerGeo, hairMat);
    outer.position.y = 0.13;
    earPivot.add(outer);

    const innerGeo = new THREE.ConeGeometry(0.088, 0.21, 4);
    innerGeo.scale(1.0, 1.0, 0.4);
    const inner = new THREE.Mesh(innerGeo, innerEarMat);
    inner.position.set(0, 0.11, 0.048);
    earPivot.add(inner);

    return earPivot;
  }

  const leftEar = buildCatEar(-1);
  const rightEar = buildCatEar(1);
  headGroup.add(leftEar, rightEar);

  // -------------------------------------------------------------------------
  // 8. FLOATING GEMINI HALO STAR ABOVE HEAD
  // -------------------------------------------------------------------------
  const haloStar = new THREE.Group();
  haloStar.position.set(0, 1.18, 0);

  const haloCore = new THREE.Mesh(
    createFourPointStarGeometry(0.16, 0.042, 0.035),
    new THREE.MeshStandardMaterial({
      color: 0xd8f8ff,
      emissive: 0x5cc8ff,
      emissiveIntensity: 2.0,
      roughness: 0.1,
      metalness: 0.3,
    })
  );
  haloStar.add(haloCore);

  const haloRing = new THREE.Mesh(
    new THREE.TorusGeometry(0.24, 0.012, 8, 32),
    new THREE.MeshBasicMaterial({
      color: 0x8a7dff,
      transparent: true,
      opacity: 0.72,
    })
  );
  haloRing.rotation.x = Math.PI / 2.3;
  haloStar.add(haloRing);
  headGroup.add(haloStar);

  // -------------------------------------------------------------------------
  // EXPRESSION & BLINK CONTROLLERS
  // -------------------------------------------------------------------------
  function setExpression(expr: FaceExpression): void {
    const showNormalEyes = expr === 'normal' || expr === 'wide' || expr === 'thinking';
    leftEyeBuild.group.visible = showNormalEyes;
    rightEyeBuild.group.visible = showNormalEyes;
    happyLeftEye.visible = expr === 'happy';
    happyRightEye.visible = expr === 'happy';
    dizzyLeftEye.visible = expr === 'dizzy';
    dizzyRightEye.visible = expr === 'dizzy';

    // Wide-eyed scale boost for waiting_input
    const eyeScale = expr === 'wide' ? 1.16 : 1.0;
    leftEyeBuild.group.scale.setScalar(eyeScale);
    rightEyeBuild.group.scale.setScalar(eyeScale);

    mouths.normal.visible = expr === 'normal' || expr === 'thinking';
    mouths.happy.visible = expr === 'happy';
    mouths.wide.visible = expr === 'wide';
    mouths.dizzy.visible = expr === 'dizzy';
  }

  function setBlink(amount: number): void {
    const clamped = THREE.MathUtils.clamp(amount, 0, 1);
    const active = clamped > 0.03;
    leftEyeBuild.eyelid.visible = active;
    rightEyeBuild.eyelid.visible = active;
    if (active) {
      const sy = THREE.MathUtils.lerp(0.01, 1.0, clamped);
      const y = THREE.MathUtils.lerp(0.13, 0.0, clamped);
      leftEyeBuild.eyelid.scale.y = sy;
      leftEyeBuild.eyelid.position.y = y;
      rightEyeBuild.eyelid.scale.y = sy;
      rightEyeBuild.eyelid.position.y = y;
    }
  }

  function setRimIntensity(intensity: number): void {
    for (const u of rimUniforms) {
      u.value = intensity;
    }
  }

  function dispose(): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
  }

  return {
    root,
    bodyPivot,
    headGroup,
    leftEar,
    rightEar,
    leftTwinTail,
    rightTwinTail,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    tailSegments,
    haloStar,
    hairStar,
    leftEyelid: leftEyeBuild.eyelid,
    rightEyelid: rightEyeBuild.eyelid,
    setExpression,
    setBlink,
    setRimIntensity,
    dispose,
  };
}
