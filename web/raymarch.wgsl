struct Uniforms {
  invViewProj : mat4x4f,
  camPos      : vec4f,
  volDims     : vec4f,     // xyz = dims, w = preset (0=Bone,1=Tissue,2=Lung,3=Angio)
  params      : vec4f,     // x = wc, y = ww, z = densityScale, w = stepCount
  boxExtent   : vec4f,     // xyz = normalized physical half-extents, w = 1.0 (r16float HU) | 0.0 (r8unorm)
  essRange    : vec4f,     // x = min active normHu, y = max active normHu, z = ESS enabled (1/0), w = tan(gantryTiltRad) (WGSL shear, not native Blood)
};

@group(0) @binding(0) var<uniform> u : Uniforms;
@group(0) @binding(1) var volumeTex : texture_3d<f32>;
@group(0) @binding(2) var volumeSamp : sampler;
@group(0) @binding(3) var tfLutTex : texture_2d<f32>;
@group(0) @binding(4) var minMaxTex : texture_3d<f32>;

struct VSOut {
  @builtin(position) pos : vec4f,
  @location(0) ndc       : vec2f,
};

@vertex
fn vs_main(@builtin(vertex_index) vid : u32) -> VSOut {
  var positions = array<vec2f, 3>(
    vec2f(-1.0, -1.0),
    vec2f( 3.0, -1.0),
    vec2f(-1.0,  3.0)
  );
  var out : VSOut;
  let p = positions[vid];
  out.pos = vec4f(p, 0.0, 1.0);
  out.ndc = p;
  return out;
}

fn intersectBox(ro : vec3f, rd : vec3f, bmin : vec3f, bmax : vec3f) -> vec2f {
  let invD = 1.0 / rd;
  let t0 = (bmin - ro) * invD;
  let t1 = (bmax - ro) * invD;
  let tmin = min(t0, t1);
  let tmax = max(t0, t1);
  let tNear = max(max(tmin.x, tmin.y), tmin.z);
  let tFar  = min(min(tmax.x, tmax.y), tmax.z);
  return vec2f(max(tNear, 0.0), tFar);
}

fn sampleNormHu(uvw : vec3f) -> f32 {
  let raw = textureSampleLevel(volumeTex, volumeSamp, uvw, 0.0).r;
  let norm = select(raw, (raw + 1024.0) * (1.0 / 4095.0), u.boxExtent.w > 0.5);
  return clamp(norm, 0.0, 1.0);
}

fn sampleGradient(uvw : vec3f) -> vec3f {
  let eps = 1.0 / max(u.volDims.xyz, vec3f(32.0));
  let dx = sampleNormHu(uvw + vec3f(eps.x, 0.0, 0.0))
         - sampleNormHu(uvw - vec3f(eps.x, 0.0, 0.0));
  let dy = sampleNormHu(uvw + vec3f(0.0, eps.y, 0.0))
         - sampleNormHu(uvw - vec3f(0.0, eps.y, 0.0));
  let dz = sampleNormHu(uvw + vec3f(0.0, 0.0, eps.z))
         - sampleNormHu(uvw - vec3f(0.0, 0.0, eps.z));
  let g = vec3f(dx, dy, dz);
  let len = length(g);
  return select(vec3f(0.0, 1.0, 0.0), g / len, len > 1e-4);
}

// Interleaved Gradient Noise (Jimenez) for low-discrepancy per-pixel ray jitter
// eliminating wood-grain slicing artifacts with zero texture fetch overhead.
fn ign(p : vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(p, vec2f(0.06711056, 0.00583715))));
}

@fragment
fn fs_main(in : VSOut) -> @location(0) vec4f {
  let farClip  = u.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let ro = u.camPos.xyz;
  let worldFar = farClip.xyz / farClip.w;
  let rd = normalize(worldFar - ro);

  let halfExt = max(u.boxExtent.xyz, vec3f(0.05));
  let hit = intersectBox(ro, rd, -halfExt, halfExt);
  let bg = mix(vec3f(0.03, 0.05, 0.09), vec3f(0.07, 0.11, 0.17), in.ndc.y * 0.5 + 0.5);
  if (hit.x >= hit.y) {
    return vec4f(bg, 1.0);
  }

  let steps = i32(clamp(u.params.w, 64.0, 256.0));
  let dt = (hit.y - hit.x) / f32(steps);
  let invBox = 1.0 / (2.0 * halfExt);
  let lightDir = normalize(vec3f(0.5, 0.7, 0.6));
  let essOn = u.essRange.z > 0.5;
  let essMin = u.essRange.x;
  let essMax = u.essRange.y;

  var accumRgb = vec3f(0.0);
  var accumA   = 0.0;
  var t = hit.x + dt * ign(in.pos.xy);

  for (var i : i32 = 0; i < 256; i = i + 1) {
    if (t >= hit.y || accumA > 0.98) {
      break;
    }
    let pos = ro + rd * t;
    let rawUvw = (pos + halfExt) * invBox;
    // Inverse gantry-tilt shear correction (WebGPU WGSL shader layer — not native Blood)
    let shearTan = u.essRange.w;
    let uvw = vec3f(
      rawUvw.x,
      rawUvw.y + (rawUvw.z - 0.5) * shearTan * (halfExt.z / max(halfExt.y, 1e-4)),
      rawUvw.z,
    );
    if (uvw.y < 0.0 || uvw.y > 1.0) {
      t += dt;
      continue;
    }

    // 8x8x8 Min-Max Empty Space Skipping (ESS) brick leapfrog
    if (essOn) {
      let mm = textureSampleLevel(minMaxTex, volumeSamp, uvw, 0.0).rg;
      if (mm.y < essMin || mm.x > essMax) {
        t += dt * 3.0;
        continue;
      }
    }

    let normHu = sampleNormHu(uvw);
    let tf = textureSampleLevel(tfLutTex, volumeSamp, vec2f(normHu, 0.5), 0.0);

    if (tf.a > 0.004) {
      let n = sampleGradient(uvw);
      let diff = max(abs(dot(n, lightDir)), 0.25);
      let spec = pow(max(dot(reflect(-lightDir, n), -rd), 0.0), 18.0) * 0.25;
      let shaded = tf.rgb * (0.35 + 0.75 * diff) + vec3f(spec);
      let a = clamp(1.0 - exp(-tf.a * dt * 14.0 * u.params.z), 0.0, 1.0);
      accumRgb += (1.0 - accumA) * shaded * a;
      accumA   += (1.0 - accumA) * a;
    }
    t += dt;
  }

  return vec4f(accumRgb + (1.0 - accumA) * bg, 1.0);
}
