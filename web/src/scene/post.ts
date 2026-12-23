// HDR pipeline: scene -> N8AO -> haze + depth of field + bloom + AgX -> temporal resolve -> grade -> screen.
// The temporal pass is what makes the picture: every frame is jittered (pixel, shadow noise, and when the
// scene rests also the light and lens position), reprojected while the camera moves and averaged while it rests.
import * as THREE from 'three';
import { BlendFunction, BloomEffect, DepthOfFieldEffect, Effect, EffectAttribute, EffectComposer, EffectPass, Pass, RenderPass, SMAAEffect, SMAAPreset } from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { LAMP } from './layout';
import type { Tier } from './quality';

export const SHADOW = { near: .35, far: 3.2, fov: 92 };

/** Percentage-closer soft shadows in place of three's basic lookup. `intensity` carries taps (integer part) and noise phase. */
export function installSoftShadows() {
  const key = 'shadowmap_pars_fragment', src = THREE.ShaderChunk[key];
  if (src.includes('pcssLin')) return;
  const a = src.lastIndexOf('float getShadow( sampler2D shadowMap'); let b = src.indexOf('{', a), depth = 0; // the basic variant is the last one
  if (a < 0) { console.warn('soft shadows: unexpected three.js shader source'); return; }
  do { if (src[b] === '{') depth++; else if (src[b] === '}') depth--; b++; } while (depth > 0 && b < src.length);
  const fn = /* glsl */`
  float pcssLin(float d){ return ${(SHADOW.near * SHADOW.far).toFixed(4)}/(${SHADOW.far.toFixed(3)}-d*${(SHADOW.far - SHADOW.near).toFixed(4)}); }
  float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
    shadowCoord.xyz /= shadowCoord.w;
    if ( shadowCoord.x < 0. || shadowCoord.x > 1. || shadowCoord.y < 0. || shadowCoord.y > 1. || shadowCoord.z > 1. ) return 1.;
    int taps = int( shadowIntensity ); float phase = fract( shadowIntensity );
    float zr = pcssLin( shadowCoord.z ), ang = 6.2831853 * fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( .06711056, .00583715 ) ) ) + phase );
    float w = shadowRadius * ${(.5 / Math.tan(SHADOW.fov * Math.PI / 360)).toFixed(5)}; // light radius in map units at distance 1
    float eps = -shadowBias, search = w * ( zr - ${SHADOW.near.toFixed(2)} ) / ( zr * ${SHADOW.near.toFixed(2)} ); search = min( search, w * .42 );
    float sum = 0., n = 0.; int nb = taps / 3 + 3;
    for ( int i = 0; i < nb; i ++ ) { float r = sqrt( ( float( i ) + .5 ) / float( nb ) ), t = float( i ) * 2.3999632 + ang; float z = pcssLin( texture2D( shadowMap, shadowCoord.xy + vec2( cos( t ), sin( t ) ) * r * search ).r ); if ( z < zr - eps * ( 1. + 2. * r ) ) { sum += z; n += 1.; } }
    if ( n < .5 ) return 1.;
    float zb = sum / n, pen = max( w * ( zr - zb ) / ( zb * zr ), .75 / shadowMapSize.x ), lit = 0.;
    for ( int i = 0; i < taps; i ++ ) { float r = sqrt( ( float( i ) + .5 ) / float( taps ) ), t = float( i ) * 2.3999632 + ang + 1.7; float z = pcssLin( texture2D( shadowMap, shadowCoord.xy + vec2( cos( t ), sin( t ) ) * r * pen ).r ); lit += step( zr - eps * ( 1. + r * pen * 400. ), z ); }
    return lit / float( taps );
  }
`;
  (THREE.ShaderChunk as Record<string, string>)[key] = src.slice(0, a) + fn + src.slice(b);
}

/** Light scattered in the smoky air under the pendant. */
class Haze extends Effect {
  constructor(private cam: THREE.PerspectiveCamera, density: number) {
    super('Haze', /* glsl */`
      uniform mat4 invVP; uniform vec3 eye; uniform float dens; uniform float phase;
      void mainImage(const in vec4 c, const in vec2 uv, const in float depth, out vec4 o){
        vec4 q=invVP*vec4(uv*2.-1.,depth*2.-1.,1.); vec3 p=q.xyz/q.w, d=p-eye; float len=min(length(d),5.); d=normalize(d);
        float j=fract(52.9829189*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715)))+phase), s=0.;
        const int N=10; float st=len/float(N);
        for(int i=0;i<N;i++){ vec3 x=eye+d*(float(i)+j)*st; vec3 l=x-vec3(${LAMP.x.toFixed(2)},${LAMP.y.toFixed(2)},${LAMP.z.toFixed(2)}); float y=-l.y; float r=length(l.xz); float cone=smoothstep(1.05,.55,r/(max(y,.0)*1.15+.2))*step(0.,y); s+=cone*(.3+.7*exp(-max(x.y,0.)*1.2))/(dot(l,l)+.12); }
        o=vec4(c.rgb*1.+vec3(1.,.74,.48)*s*st*dens,c.a);
      }`, { blendFunction: BlendFunction.SRC, attributes: EffectAttribute.DEPTH, uniforms: new Map<string, THREE.Uniform>([['invVP', new THREE.Uniform(new THREE.Matrix4())], ['eye', new THREE.Uniform(new THREE.Vector3())], ['dens', new THREE.Uniform(density)], ['phase', new THREE.Uniform(0)]]) });
  }
  sync(phase: number) {
    (this.uniforms.get('invVP')!.value as THREE.Matrix4).multiplyMatrices(this.cam.matrixWorld, this.cam.projectionMatrixInverse);
    (this.uniforms.get('eye')!.value as THREE.Vector3).setFromMatrixPosition(this.cam.matrixWorld); this.uniforms.get('phase')!.value = phase;
  }
}

/** The one and only tone map: AgX with a little contrast and saturation put back. Output is display-linear. */
class Film extends Effect {
  constructor(exposure: number) {
    super('Film', /* glsl */`
      uniform float exposure;
      vec3 sig(vec3 x){ vec3 a=x*x,b=a*a; return 15.5*b*a-40.14*b*x+31.96*b-6.868*a*x+.4298*a+.1191*x-.00232; }
      void mainImage(const in vec4 c, const in vec2 uv, out vec4 o){
        const mat3 IN=mat3(.842479062253094,.0423282422610123,.0423756549057051,.0784335999999992,.878468636469772,.0784336,.0792237451477643,.0791661274605434,.879142973793104);
        const mat3 OUT=mat3(1.19687900512017,-.0528968517574562,-.0529716355144438,-.0980208811401368,1.15190312990417,-.0980434501171241,-.0990297440797205,-.0989611768448433,1.15107367264116);
        vec3 v=IN*max(c.rgb*exposure,0.); v=clamp((log2(max(v,1e-10))+12.47393)/16.5,0.,1.); v=sig(v);
        float l=dot(v,vec3(.2126,.7152,.0722)); v=pow(max(v,0.),vec3(1.24)); l=dot(v,vec3(.2126,.7152,.0722)); v=l+1.14*(v-l);
        o=vec4(clamp(pow(max(OUT*v,0.),vec3(2.2)),0.,1.),1.);
      }`, { blendFunction: BlendFunction.SRC, uniforms: new Map([['exposure', new THREE.Uniform(exposure)]]) });
  }
}

/** Grade in display space: warm highlights, cool shadows, vignette, grain, dither. */
class Finish extends Effect {
  constructor() {
    super('Finish', /* glsl */`
      uniform float seed; uniform float amount; uniform float dim;
      float hh(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
      void mainImage(const in vec4 c, const in vec2 uv, out vec4 o){
        vec3 v=pow(max(c.rgb,0.),vec3(1./2.2)); float l=dot(v,vec3(.2126,.7152,.0722));
        v+=mix(vec3(-.006,.0,.010),vec3(.012,.003,-.012),smoothstep(.0,.8,l))*(1.-l)*1.4;
        vec2 q=(uv-.5)*vec2(min(aspect,1.9)/1.6,1.); v*=1.-.34*smoothstep(.18,.95,dot(q,q)*1.9);
        float g=hh(gl_FragCoord.xy+seed)+hh(gl_FragCoord.xy*1.7+seed+31.)-1.; v+=g*amount*(.35+.65*sqrt(max(l,0.)))*(1.1-l);
        o=vec4(pow(max(v*dim,0.),vec3(2.2)),1.);
      }`, { blendFunction: BlendFunction.SRC, uniforms: new Map([['seed', new THREE.Uniform(0)], ['amount', new THREE.Uniform(.016)], ['dim', new THREE.Uniform(1)]]) });
  }
}

const FS_VERT = 'varying vec2 vUv; void main(){ vUv=position.xy*.5+.5; gl_Position=vec4(position.xy,1.,1.); }';
class TemporalPass extends Pass {
  private hist: THREE.WebGLRenderTarget; private copy: THREE.ShaderMaterial; private mat: THREE.ShaderMaterial;
  private prevVP = new THREE.Matrix4(); private valid = false;
  /** 0 = moving (reproject and clamp); n > 0 = weight 1/(n+1) running mean. */
  count = 0; enabledTemporal = true;
  constructor() {
    super('TemporalPass'); this.needsDepthTexture = true;
    const rt = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.hist = rt();
    this.mat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT, depthTest: false, depthWrite: false,
      uniforms: { cur: { value: null }, hist: { value: null }, depth: { value: null }, reproj: { value: new THREE.Matrix4() }, px: { value: new THREE.Vector2() }, mode: { value: 0 }, w: { value: 1 } },
      fragmentShader: /* glsl */`
        varying vec2 vUv; uniform sampler2D cur, hist; uniform highp sampler2D depth; uniform mat4 reproj; uniform vec2 px; uniform int mode; uniform float w;
        vec3 yc(vec3 c){ return vec3(dot(c,vec3(.25,.5,.25)),dot(c,vec3(.5,0.,-.5)),dot(c,vec3(-.25,.5,-.25))); }
        vec3 rg(vec3 c){ return vec3(c.x+c.y-c.z,c.x+c.z,c.x-c.y-c.z); }
        vec3 cat(vec2 uv){ vec2 s=1./px, p=uv*s, t=floor(p-.5)+.5, f=p-t; vec2 w0=f*(-.5+f*(1.-.5*f)), w1=1.+f*f*(-2.5+1.5*f), w2=f*(.5+f*(2.-1.5*f)), w3=f*f*(-.5+.5*f), w12=w1+w2, o=w2/w12;
          vec2 a=(t-1.)*px, b=(t+o)*px, d=(t+2.)*px; vec4 r=vec4(texture2D(hist,vec2(b.x,b.y)).rgb,1.)*w12.x*w12.y+vec4(texture2D(hist,vec2(b.x,a.y)).rgb,1.)*w12.x*w0.y+vec4(texture2D(hist,vec2(a.x,b.y)).rgb,1.)*w0.x*w12.y+vec4(texture2D(hist,vec2(d.x,b.y)).rgb,1.)*w3.x*w12.y+vec4(texture2D(hist,vec2(b.x,d.y)).rgb,1.)*w12.x*w3.y; return max(r.rgb/r.a,0.); }
        void main(){ ivec2 q=ivec2(gl_FragCoord.xy); vec3 c=texelFetch(cur,q,0).rgb;
          if(mode==0){ gl_FragColor=vec4(c,1.); return; }
          if(mode==2){ gl_FragColor=vec4(mix(texelFetch(hist,q,0).rgb,c,w),1.); return; }
          vec3 m=vec3(0.),v=vec3(0.); float dn=1.; for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ vec3 s=yc(texelFetch(cur,q+ivec2(x,y),0).rgb); m+=s; v+=s*s; dn=min(dn,texelFetch(depth,q+ivec2(x,y),0).r); }
          m/=9.; v=sqrt(max(v/9.-m*m,0.)); vec4 p=reproj*vec4(vUv*2.-1.,dn*2.-1.,1.); vec2 u=p.xy/p.w*.5+.5;
          if(any(lessThan(u,vec2(0.)))||any(greaterThan(u,vec2(1.)))){ gl_FragColor=vec4(c,1.); return; }
          vec3 h=yc(cat(u)), e=v*1.7+.002, d=(h-m)/e; float k=max(max(abs(d.x),abs(d.y)),abs(d.z)); if(k>1.) h=m+(h-m)/k;
          gl_FragColor=vec4(mix(rg(h),c,w),1.); }`,
    });
    this.copy = new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: 'varying vec2 vUv; uniform sampler2D t; void main(){ gl_FragColor=texture2D(t,vUv); }', uniforms: { t: { value: null } }, depthTest: false, depthWrite: false });
  }
  vp = new THREE.Matrix4(); // unjittered view projection of this frame
  override setDepthTexture(t: THREE.Texture) { this.mat.uniforms.depth.value = t; }
  override setSize(w: number, h: number) { this.hist.setSize(w, h); this.mat.uniforms.px.value.set(1 / w, 1 / h); this.valid = false; }
  reset() { this.valid = false; }
  override render(r: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, output: THREE.WebGLRenderTarget) {
    const u = this.mat.uniforms; u.cur.value = input.texture; u.hist.value = this.hist.texture;
    u.mode.value = !this.valid || !this.enabledTemporal ? 0 : this.count > 0 ? 2 : 1; u.w.value = this.count > 0 ? 1 / (this.count + 1) : .08;
    u.reproj.value.copy(this.vp).invert().premultiply(this.prevVP);
    this.fullscreenMaterial = this.mat; r.setRenderTarget(output); r.render(this.scene, this.camera);
    if (this.enabledTemporal) { this.copy.uniforms.t.value = output.texture; this.fullscreenMaterial = this.copy; r.setRenderTarget(this.hist); r.render(this.scene, this.camera); }
    this.prevVP.copy(this.vp); this.valid = this.enabledTemporal;
  }
  override dispose() { super.dispose(); this.hist.dispose(); this.mat.dispose(); this.copy.dispose(); }
}

export class Pipeline {
  readonly composer: EffectComposer; private haze?: Haze; readonly temporal = new TemporalPass(); private finish = new Finish(); private dof?: DepthOfFieldEffect;
  constructor(private r: THREE.WebGLRenderer, scene: THREE.Scene, private cam: THREE.PerspectiveCamera, tier: Tier, w: number, h: number) {
    const c = this.composer = new EffectComposer(r, { frameBufferType: THREE.HalfFloatType, multisampling: 0, stencilBuffer: false });
    c.addPass(new RenderPass(scene, cam));
    if (tier.ao) {
      const ao = new N8AOPostPass(scene, cam, w, h); ao.setQualityMode(tier.ao); const k = ao.configuration;
      k.aoRadius = .11; k.distanceFalloff = .55; k.intensity = 2.3; k.color = new THREE.Color(.035, .015, .008); k.halfRes = tier.aoHalf; k.gammaCorrection = false; k.transparencyAware = false; c.addPass(ao);
    }
    const fx: Effect[] = [];
    if (tier.dof) {
      this.dof = new DepthOfFieldEffect(cam, { focusDistance: 1.9, focusRange: 2.3, bokehScale: 4.2, resolutionScale: .5 });
      const m = this.dof.cocMaterial; // my cards must stay sharp: only the far field blurs
      m.fragmentShader = m.fragmentShader.replace(/gl_FragColor\.rg\s*=\s*magnitude\s*\*/, 'gl_FragColor.rg=vec2(0.,1.)*magnitude*');
      fx.push(this.dof);
    }
    if (tier.haze) fx.push(this.haze = new Haze(cam, .005));
    fx.push(new BloomEffect({ blendFunction: BlendFunction.ADD, mipmapBlur: true, luminanceThreshold: 1.1, luminanceSmoothing: .5, intensity: .38, radius: .72, levels: tier.dof ? 7 : 5 }), new Film(2.3));
    c.addPass(new EffectPass(cam, ...fx));
    this.temporal.enabledTemporal = tier.temporal; c.addPass(this.temporal);
    const last: Effect[] = tier.temporal ? [this.finish] : [new SMAAEffect({ preset: SMAAPreset.MEDIUM }), this.finish];
    if (tier.temporal) c.addPass(new EffectPass(cam, this.finish)); else { c.addPass(new EffectPass(cam, last[0])); c.addPass(new EffectPass(cam, last[1])); }
    this.setSize(w, h);
  }
  setSize(w: number, h: number) { this.composer.setSize(w, h, false); }
  /** cam carries its final (jittered) matrices; vp is the same view without jitter. */
  render(phase: number, vp: THREE.Matrix4, count: number, focus: number, seed: number) {
    this.temporal.vp.copy(vp); this.temporal.count = count; this.haze?.sync(phase); if (this.dof) this.dof.cocMaterial.focusDistance = focus;
    this.finish.uniforms.get('seed')!.value = seed; this.composer.render(1 / 60);
  }
  grain(a: number) { this.finish.uniforms.get('amount')!.value = a; }
  reset() { this.temporal.reset(); }
  dispose() { this.composer.dispose(); void this.r; void this.cam; }
}
