// The Cheshire Cat as a rigged, animated character: public/models/
// cheshire-cat.glb, made with Meshy from a picture of him standing on all
// fours, rigged as a four-legged animal, with four clips from Meshy's library
// in the one file: walk, idle, liedown and sit.
//
// He keeps to his branch, minding his own business: he walks out along it,
// sits, lies down a while, slowly gets up, and walks back. Always along it, never
// across: it's narrower than he is, and turned across it his paws would be
// standing on air. Now and then, instead of walking back, he vanishes as the book
// has it, "beginning with the end of the tail, and ending with the grin,
// which remained some time after the rest of it had gone", and comes back,
// eyes first, at the other end. He blinks: the model has no eyelids, so the
// shader draws them over his painted eyes.
//
// world.js starts with the Cat built from primitives (cheshire-figure.js) and
// swaps this one in once it has loaded. Same interface: { group, update }.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/*
 * His face, in the model's own units at rest (he's about one long, facing
 * +z, his head turned a little to his left): found from the colours of his
 * texture under each point, the yellow-green and black of his eyes and the
 * white of his teeth.
 */
const EYES = [
  { centre: new THREE.Vector3(0.067, -0.062, 0.468), r: 0.046 },
  { centre: new THREE.Vector3(0.18, -0.023, 0.398), r: 0.052 },
];
const GRIN = new THREE.Vector3(0.12, -0.14, 0.411);
/** How far round the grin is left when only the grin is left. */
const GRIN_R = 0.14;

/*
 * Turning round, he steps: his walk, slowed, while he comes round, so his
 * paws move instead of sliding. And he eases into it and out of it, up to
 * TURN_SPEED (radians a second) and no quicker off the mark than TURN_PULL
 * allows: half a turn, end to end of the branch, takes him two seconds or so.
 */
const TURN_SPEED = 1.6;
const TURN_PULL = 3.5;

const ease = (x) => x * x * (3 - 2 * x);
const clamp01 = (x) => Math.min(1, Math.max(0, x));

/**
 * His material's additions. The dissolve: fragments farther than `cut` from
 * `centre` (wobbled, so the edge isn't a clean sphere) are gone, the ones at
 * the edge glow, and with `grinOnly` up, all but his teeth fade out. The
 * eyelids: with `blink` at 1, his fur is drawn down over each eye, with a
 * dark line along the lid's edge.
 */
function shade(material) {
  const uniforms = {
    uCentre: { value: GRIN.clone() },
    uCut: { value: 1e3 },
    uGrinOnly: { value: 0 },
    uGlow: { value: new THREE.Color(0xff9be6) },
    uBlink: { value: 0 },
    uEye0: { value: EYES[0].centre },
    uEye1: { value: EYES[1].centre },
    uEyeR: { value: new THREE.Vector2(EYES[0].r, EYES[1].r) },
    uLid: { value: new THREE.Color(0xa0307e) },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vCatPos;")
      // Where he was modelled, not where his bones have taken him: so the
      // dissolve and the lids stay on him whatever he's doing.
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCatPos = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
varying vec3 vCatPos;
uniform vec3 uCentre;
uniform float uCut;
uniform float uGrinOnly;
uniform vec3 uGlow;
uniform float uBlink;
uniform vec3 uEye0;
uniform vec3 uEye1;
uniform vec2 uEyeR;
uniform vec3 uLid;
float catEdge;
float catTooth;
// 1 where the lid covers this fragment, 2 on the lid's edge, else 0.
float catLid(vec3 p, vec3 e, float r) {
  if (uBlink <= 0.0 || distance(p, e) > r * 1.25) return 0.0;
  float line = e.y + r * 1.15 - uBlink * r * 2.4;
  if (p.y < line - 0.006) return 0.0;
  return p.y < line ? 2.0 : 1.0;
}`)
      .replace("#include <map_fragment>", `#include <map_fragment>
{
  vec3 p = vCatPos * 9.0;
  float wobble = sin(p.x) * sin(p.y + 1.3) * sin(p.z + 2.1) * 0.06;
  float d = distance(vCatPos, uCentre) + wobble;
  if (d > uCut) discard;
  catEdge = smoothstep(uCut - 0.05, uCut, d);
  // his teeth: bright and colourless, where the fur around them is pink
  vec3 c = diffuseColor.rgb;
  float lo = min(c.r, min(c.g, c.b)), hi = max(c.r, max(c.g, c.b));
  bool tooth = lo > 0.55 && hi - lo < 0.14;
  catTooth = tooth ? 1.0 : 0.0;
  float grain = fract(sin(dot(floor(vCatPos * 55.0), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
  if (!tooth && grain < uGrinOnly) discard;
  float lid = max(catLid(vCatPos, uEye0, uEyeR.x), catLid(vCatPos, uEye1, uEyeR.y));
  if (lid > 1.5) diffuseColor.rgb = vec3(0.16, 0.06, 0.18);
  else if (lid > 0.5) diffuseColor.rgb = uLid;
}`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
totalEmissiveRadiance += uGlow * catEdge * 1.6;
// a grin on its own, out of the shade of his face, catches the light
totalEmissiveRadiance += vec3(0.75) * catTooth * uGrinOnly;`);
  };
  return uniforms;
}

/**
 * How far the walk carries him each second at its own speed, in his group's
 * units: while a paw is down it sweeps back under him by the distance he
 * covers, and it's down for about 60% of each step. As for Alice.
 */
function strideRate(group, mixer, clip) {
  const action = mixer.clipAction(clip).play();
  // three.js drops the dot from "frontToe.L" when it loads a model; either will do.
  let toe = null;
  group.traverse((o) => { if (!toe && /^frontToe\.?L$/.test(o.name)) toe = o; });
  if (!toe) throw new Error("the Cat's model has no front paw to measure his stride by");
  const v = new THREE.Vector3();
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < 60; i++) {
    mixer.setTime((clip.duration * i) / 60);
    group.updateMatrixWorld(true);
    toe.getWorldPosition(v);
    lo = Math.min(lo, v.z);
    hi = Math.max(hi, v.z);
  }
  action.stop();
  mixer.setTime(0);
  return (hi - lo) / 0.6 / clip.duration;
}

/*
 * Meshy's clips were recorded on other animals, and don't agree on which
 * way he lies. Sitting, he faces ahead and looks round to his left; the
 * leopard's lying down lies him sideways, along his left, looking ahead.
 * Turned a quarter round, lying faces ahead and looks to his left too, so
 * he goes from sitting to lying without swinging round, and with you off
 * his left shoulder you see his face in both. Found by looking at them from
 * above and round.
 */

/** Turn `clip` by `angle` about the vertical: the turn is in his hips, the top of the skeleton. */
function turnClip(model, clip, angle) {
  const hips = model.getObjectByName("hips");
  model.updateMatrixWorld(true);
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(hips.parent.getWorldQuaternion(new THREE.Quaternion()).invert());
  const fix = new THREE.Quaternion().setFromAxisAngle(up, angle);
  const q = new THREE.Quaternion(), p = new THREE.Vector3();
  for (const track of clip.tracks) {
    const [node, prop] = track.name.split(".");
    if (node !== hips.name) continue;
    const v = track.values;
    if (prop === "quaternion") for (let i = 0; i < v.length; i += 4) q.fromArray(v, i).premultiply(fix).toArray(v, i);
    if (prop === "position") for (let i = 0; i < v.length; i += 3) p.fromArray(v, i).applyQuaternion(fix).toArray(v, i);
  }
}

/**
 * Load him from `url`, `length` long nose to tail-end.
 *
 * `branch` is where he lives: `at(s)` the point on top of it `s` along,
 * `out` the horizontal direction along it away from the trunk, and `near`
 * and `far` how far along he walks between.
 */
export async function loadCheshire(url, { length, branch }) {
  const gltf = await new GLTFLoader().loadAsync(url);
  let mesh = null;
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    mesh ??= o;
    o.castShadow = true;
    o.frustumCulled = false; // skinned: its bounds don't follow the animation
    o.material.metalness = 0;
    o.material.roughness = 0.9;
  });
  if (!mesh) throw new Error("the Cat's model has no mesh");
  const clips = Object.fromEntries(gltf.animations.map((a) => [a.name, a]));
  for (const name of ["walk", "idle", "liedown", "sit"]) {
    if (!clips[name]) throw new Error(`the Cat's model has no ${name} clip`);
  }
  // Lying the way he sits: see above.
  turnClip(gltf.scene, clips.liedown, Math.PI / 2);

  // His length, paws on the branch.
  const model = gltf.scene;
  model.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(model, true);
  model.scale.multiplyScalar(length / (box.max.z - box.min.z));
  model.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(model, true);
  model.position.y -= box.min.y;

  // group: where he is on the branch; turn: which way he faces.
  const group = new THREE.Group();
  group.name = "cheshire";
  const turn = new THREE.Group();
  turn.add(model);
  group.add(turn);
  group.updateMatrixWorld(true);

  const mixer = new THREE.AnimationMixer(model);
  const rate = strideRate(group, mixer, clips.walk);
  const actions = Object.fromEntries(Object.entries(clips).map(([n, c]) => [n, mixer.clipAction(c)]));
  let playing = actions.idle;
  playing.play();
  function play(name, fade = 0.4) {
    const next = actions[name];
    if (next === playing) return;
    if (!next.isRunning()) next.reset();
    next.play();
    playing.crossFadeTo(next, fade, false);
    playing = next;
  }

  const u = shade(mesh.material);
  // Far enough out that a cut this wide leaves all of him, wobble and all.
  const pos = mesh.geometry.attributes.position, v = new THREE.Vector3();
  let whole = 0;
  const eyes = EYES[0].centre.clone().add(EYES[1].centre).multiplyScalar(0.5);
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    whole = Math.max(whole, v.distanceTo(GRIN), v.distanceTo(eyes));
  }
  whole += 0.12;

  // The dissolve: how far round `centre` he's still there, and how far his
  // face has thinned to just the grin. And his eyelids.
  let cut = whole, grinOnly = 0, centre = GRIN;
  let lids = 0;
  let nextBlink = 2 + Math.random() * 3;

  /* ------------------------------------------------------ where and which way */

  let s = branch.far; // how far along the branch
  let yaw = 0, wantYaw = 0, spin = 0; // which way he faces, wants to, and how fast he's turning
  // Out along the branch, towards its tip, or in towards the trunk. Out is
  // how he rests: from where the camera usually is, that has you off his
  // front-left, and sitting and lying he looks round to his left.
  const outYaw = Math.atan2(branch.out.x, branch.out.z);
  const facing = { out: outYaw, in: outYaw + Math.PI };
  yaw = wantYaw = outYaw;
  /** The shortest way round from `a` to `b`. */
  const towards = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

  /* --------------------------------------------------------------- his day */

  // What his day asks of him; update() decides what you see, which while
  // he's turning round is stepping, whatever was asked.
  let want = "idle", wantFade = 0.4;
  const ask = (clip, fade = 0.4) => { want = clip; wantFade = fade; };
  const pace = rate * 0.9;

  // Each step runs until it says it's done; `dt` is the frame's seconds.
  function* hold(clip, seconds, face = null, fade = 0.4) {
    ask(clip, fade);
    if (face) wantYaw = facing[face];
    for (let t = 0; t < seconds; t += yield);
  }
  function* walk(to) {
    wantYaw = facing[to > s ? "out" : "in"];
    // Round first, stepping on the spot; then off, already in his stride.
    while (Math.abs(towards(yaw, wantYaw)) > 0.15) yield;
    ask("walk", 0.3);
    while (Math.abs(to - s) > 0.01) {
      const dt = yield;
      s += Math.sign(to - s) * Math.min(Math.abs(to - s), pace * dt);
    }
  }
  function* vanish() {
    ask("idle");
    // in from the tail to the grin, the face around the teeth thinning away,
    // then the grin itself
    for (let t = 0; t < 11.5; t += yield) {
      cut = THREE.MathUtils.lerp(whole, GRIN_R, ease(clamp01(t / 6)));
      grinOnly = ease(clamp01((t - 4.5) / 2.5));
      cut *= 1 - ease(clamp01((t - 10) / 1.5));
      centre = GRIN;
    }
    cut = 0;
  }
  function* appear() {
    // out from the eyes
    centre = eyes;
    grinOnly = 0;
    for (let t = 0; t < 5; t += yield) cut = THREE.MathUtils.lerp(0, whole, ease(clamp01(t / 5)));
    cut = whole;
    centre = GRIN;
  }
  function* day() {
    for (let n = 0; ; n++) {
      yield* hold("idle", 2.5, "out");
      yield* hold("sit", 9);
      yield* hold("liedown", 12);
      // Up again, unhurried: lying to standing in a second and a half.
      yield* hold("idle", 2.5, null, 1.5);
      yield* walk(branch.near);
      if (n % 2) {
        // Gone from the trunk end, and back at the far one: turned first the
        // way he rests, so it's his face you watch go, down to the grin.
        yield* hold("idle", 3, "out");
        yield* vanish();
        for (let t = 0; t < 1.5; t += yield);
        s = branch.far;
        yaw = wantYaw = outYaw;
        yield* appear();
      } else {
        yield* hold("idle", 3);
        yield* walk(branch.far);
      }
    }
  }
  const routine = day();
  routine.next();

  /* -------------------------------------------------------------- the frame */

  let last = null;
  function update(clock, { still = false } = {}) {
    const dt = last === null ? 0 : Math.min(0.1, Math.max(0, clock - last));
    last = clock;
    if (still) {
      // Reduced motion: standing at the far end, grinning, eyes open.
      play("idle", 0);
      mixer.update(0);
      s = branch.far;
      yaw = outYaw;
      spin = 0;
      cut = whole;
      grinOnly = 0;
      lids = 0;
    } else {
      routine.next(dt);
      // Turning: towards the way he wants to face, easing in and out.
      const d = towards(yaw, wantYaw);
      const aim = THREE.MathUtils.clamp(d * 3, -TURN_SPEED, TURN_SPEED);
      spin += THREE.MathUtils.clamp(aim - spin, -TURN_PULL * dt, TURN_PULL * dt);
      yaw += spin * dt;
      if (Math.abs(d) < 0.01 && Math.abs(spin) < 0.05) {
        yaw = wantYaw;
        spin = 0;
      }
      // Standing and turning, he steps round; the quicker the turn, the
      // quicker the steps. Otherwise he does as asked.
      if (want === "idle" && (Math.abs(d) > 0.08 || Math.abs(spin) > 0.15)) {
        play("walk", 0.3);
        actions.walk.timeScale = 0.35 + 0.5 * Math.min(1, Math.abs(spin) / TURN_SPEED);
      } else {
        play(want, wantFade);
        if (want === "walk") actions.walk.timeScale = pace / rate;
      }
      mixer.update(dt);
      // A blink every few seconds, sometimes twice.
      nextBlink -= dt;
      const since = -nextBlink;
      if (since > 0) {
        lids = since < 0.07 ? since / 0.07 : Math.max(0, 1 - (since - 0.07) / 0.1);
        if (since > 0.17) nextBlink = Math.random() < 0.25 ? 0.12 : 2.5 + Math.random() * 4;
      } else lids = Math.max(0, lids - dt * 4);
    }
    group.position.copy(branch.at(s));
    turn.rotation.y = yaw;
    u.uCentre.value.copy(centre);
    u.uCut.value = cut;
    u.uGrinOnly.value = grinOnly;
    u.uBlink.value = lids;
    mesh.visible = cut > 0.001;
    // a cat half gone shouldn't leave a whole shadow
    mesh.castShadow = cut >= whole * 0.98;
  }

  update(0, { still: true });
  last = null;
  return { group, update };
}
