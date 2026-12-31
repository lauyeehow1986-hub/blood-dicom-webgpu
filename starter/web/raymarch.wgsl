struct Uniforms {
  invViewProj : mat4x4f,
  camPos      : vec4f,
  volDims     : vec4f,     // xyz = dims, w = preset (0=Bone,1=Tissue,2=Lung,3=Angio)
  params      : vec4f,     // x = wc, y = ww, z = densityScale, w = stepCount
};

@group(0) @binding(0) var<uniform> u : Uniforms;
@group(0) @binding(1) var volumeTex : texture_3d<f32>;
@group(0) @binding(2) var volumeSamp : sampler;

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

fn transferFunction(hu : f32, preset : f32) -> vec4f {
  if (preset < 0.5) {
    let bone = smoothstep(220.0, 950.0, hu);
    let tissue = smoothstep(-50.0, 120.0, hu) * (1.0 - bone);
    let rgb = mix(vec3f(0.55, 0.20, 0.18), vec3f(0.96, 0.93, 0.84), bone);
    return vec4f(rgb, bone * 0.82 + tissue * 0.04);
  }
  if (preset < 1.5) {
    let soft = smoothstep(-110.0, 90.0, hu);
    let vessel = smoothstep(160.0, 340.0, hu);
    let bone = smoothstep(450.0, 950.0, hu);
    var rgb = mix(vec3f(0.68, 0.30, 0.24), vec3f(0.95, 0.38, 0.25), vessel);
    rgb = mix(rgb, vec3f(0.94, 0.92, 0.86), bone);
    return vec4f(rgb, soft * 0.22 + vessel * 0.45 + bone * 0.65);
  }
  if (preset < 2.5) {
    let lung = smoothstep(-850.0, -550.0, hu) * (1.0 - smoothstep(-320.0, -100.0, hu));
    let vessels = smoothstep(-260.0, 260.0, hu);
    let rgb = mix(vec3f(0.18, 0.72, 0.92), vec3f(0.98, 0.78, 0.45), vessels);
    return vec4f(rgb, lung * 0.14 + vessels * 0.35);
  }
  let contrast = smoothstep(150.0, 330.0, hu) * (1.0 - smoothstep(480.0, 720.0, hu));
  let bone = smoothstep(550.0, 960.0, hu);
  let rgb = mix(vec3f(0.98, 0.20, 0.26), vec3f(0.65, 0.74, 0.88), bone);
  return vec4f(rgb, contrast * 0.85 + bone * 0.20);
}

fn sampleGradient(uvw : vec3f) -> vec3f {
  let eps = 1.0 / max(u.volDims.xyz, vec3f(32.0));
  let dx = textureSampleLevel(volumeTex, volumeSamp, uvw + vec3f(eps.x, 0.0, 0.0), 0.0).r
         - textureSampleLevel(volumeTex, volumeSamp, uvw - vec3f(eps.x, 0.0, 0.0), 0.0).r;
  let dy = textureSampleLevel(volumeTex, volumeSamp, uvw + vec3f(0.0, eps.y, 0.0), 0.0).r
         - textureSampleLevel(volumeTex, volumeSamp, uvw - vec3f(0.0, eps.y, 0.0), 0.0).r;
  let dz = textureSampleLevel(volumeTex, volumeSamp, uvw + vec3f(0.0, 0.0, eps.z), 0.0).r
         - textureSampleLevel(volumeTex, volumeSamp, uvw - vec3f(0.0, 0.0, eps.z), 0.0).r;
  let g = vec3f(dx, dy, dz);
  let len = length(g);
  return select(vec3f(0.0, 1.0, 0.0), g / len, len > 1e-4);
}

@fragment
fn fs_main(in : VSOut) -> @location(0) vec4f {
  let farClip  = u.invViewProj * vec4f(in.ndc, 1.0, 1.0);
  let ro = u.camPos.xyz;
  let worldFar = farClip.xyz / farClip.w;
  let rd = normalize(worldFar - ro);

  let hit = intersectBox(ro, rd, vec3f(-0.5), vec3f(0.5));
  let bg = mix(vec3f(0.03, 0.05, 0.09), vec3f(0.07, 0.11, 0.17), in.ndc.y * 0.5 + 0.5);
  if (hit.x >= hit.y) {
    return vec4f(bg, 1.0);
  }

  let steps = i32(clamp(u.params.w, 64.0, 256.0));
  let dt = (hit.y - hit.x) / f32(steps);
  let lightDir = normalize(vec3f(0.5, 0.7, 0.6));

  var accumRgb = vec3f(0.0);
  var accumA   = 0.0;
  var t = hit.x + dt * 0.5;

  for (var i : i32 = 0; i < 256; i = i + 1) {
    if (i >= steps || accumA > 0.98) {
      break;
    }
    let pos = ro + rd * t;
    let uvw = pos + vec3f(0.5);
    let normVal = textureSampleLevel(volumeTex, volumeSamp, uvw, 0.0).r;
    let hu = normVal * 4095.0 - 1024.0;
    let tf = transferFunction(hu, u.volDims.w);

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
