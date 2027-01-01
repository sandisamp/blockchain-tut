// Procedural textures rendered on the GPU: thousands of times faster than JS loops and never blocks the page.
import * as THREE from 'three';

const NOISE = /* glsl */`
precision highp float;
varying vec2 vUv;
#define PI 3.14159265
float h1(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
vec2 h2(vec2 p){ vec3 q=fract(vec3(p.xyx)*vec3(.1031,.1030,.0973)); q+=dot(q,q.yzx+33.33); return fract((q.xx+q.yz)*q.zy); }
// periodic gradient noise, p in lattice units, per = integer period
float gn(vec2 p, vec2 per){
  vec2 i=floor(p), f=p-i, u=f*f*f*(f*(f*6.-15.)+10.);
  #define G(o) dot(h2(mod(i+o,per)+17.)*2.-1., f-o)
  return mix(mix(G(vec2(0,0)),G(vec2(1,0)),u.x),mix(G(vec2(0,1)),G(vec2(1,1)),u.x),u.y)*1.1;
}
float fbm(vec2 p, vec2 per, int oct){ float a=.5,s=0.; for(int i=0;i<8;i++){ if(i>=oct)break; s+=a*gn(p,per); p*=2.; per*=2.; a*=.5; } return s; }
// distance to nearest and second nearest feature, and the cell id
vec3 worley(vec2 p, vec2 per, float jit){
  vec2 i=floor(p), f=p-i; float a=9.,b=9.,id=0.;
  for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++){ vec2 o=vec2(x,y); vec2 c=mod(i+o,per); vec2 r=o+.5+(h2(c+3.)-.5)*jit-f; float d=dot(r,r);
    if(d<a){b=a;a=d;id=h1(c+9.);}else if(d<b)b=d; }
  return vec3(sqrt(a),sqrt(b),id);
}
`;

export interface BakeOpts {
  /** GLSL body defining `vec4 color(vec2 uv)`, or `float height(vec2 uv)` when `normal` is set. */
  glsl: string; w: number; h?: number; srgb?: boolean; normal?: number; repeat?: [number, number]; clamp?: boolean;
  uniforms?: Record<string, THREE.IUniform>;
}

export class Baker {
  private scene = new THREE.Scene();
  private cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  private jobs: { rt: THREE.WebGLRenderTarget; o: BakeOpts }[] = [];
  constructor(private r: THREE.WebGLRenderer, private aniso: number) { this.scene.add(this.quad); this.quad.frustumCulled = false; }

  bake(o: BakeOpts): THREE.Texture {
    const rt = new THREE.WebGLRenderTarget(o.w, o.h ?? o.w, {
      depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
      wrapS: o.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping, wrapT: o.clamp ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping,
      anisotropy: this.aniso, colorSpace: o.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace,
    });
    if (o.repeat) rt.texture.repeat.set(...o.repeat);
    this.jobs.push({ rt, o });
    this.run(rt, o);
    return rt.texture;
  }
  private run(rt: THREE.WebGLRenderTarget, o: BakeOpts) {
    const main = o.normal
      ? `void main(){ vec2 e=1./vec2(${o.w}.,${o.h ?? o.w}.); float c=height(vUv);
          vec2 d=vec2(height(vUv+vec2(e.x,0.))-height(vUv-vec2(e.x,0.)),height(vUv+vec2(0.,e.y))-height(vUv-vec2(0.,e.y)))*.5/e;
          vec3 n=normalize(vec3(-d*float(${o.normal}),1.)); gl_FragColor=vec4(n*.5+.5,1.); }`
      : 'void main(){ gl_FragColor=color(vUv); }';
    const m = new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=vec4(position.xy,0.,1.); }',
      fragmentShader: NOISE + o.glsl + main, uniforms: o.uniforms ?? {}, depthTest: false, depthWrite: false, toneMapped: false,
    });
    this.quad.material = m;
    const prev = this.r.getRenderTarget();
    this.r.setRenderTarget(rt); this.r.render(this.scene, this.cam); this.r.setRenderTarget(prev);
    m.dispose();
  }
  /** The same GL texture with another repeat. Render target textures cannot be cloned the usual way. */
  alias(t: THREE.Texture, x: number, y = x): THREE.Texture {
    const k = t.clone(); k.isRenderTargetTexture = true; k.repeat.set(x, y); this.aliases.push([k, t]); this.link(k, t); return k;
  }
  private aliases: [THREE.Texture, THREE.Texture][] = [];
  private link(k: THREE.Texture, t: THREE.Texture) {
    const p = this.r.properties as unknown as { get(o: object): { __webglTexture?: WebGLTexture } };
    p.get(k).__webglTexture = p.get(t).__webglTexture;
  }
  /** Render target contents are lost with the GL context. */
  rebake() { for (const j of this.jobs) this.run(j.rt, j.o); for (const [k, t] of this.aliases) this.link(k, t); }
  dispose() { for (const j of this.jobs) j.rt.dispose(); this.quad.geometry.dispose(); }
}

// ---- surfaces. Normal strength = real height scale: height() returns units of the tile width. ----
export const FELT_H = /* glsl */`
float yarn(vec2 uv){ // 2/1 twill under a felted nap, 96 x 96 threads per tile
  vec2 p=uv*96.; vec2 w=vec2(gn(uv*24.,vec2(24.)),gn(uv*24.+7.,vec2(24.)))*.55; p+=w;
  float warp=abs(sin(PI*p.x)), weft=abs(sin(PI*p.y));
  float t=step(1.,mod(floor(p.x)+floor(p.y),3.));
  return mix(weft*.8,warp,t);
}
float fibre(vec2 uv){
  float s=0.;
  for(int k=0;k<3;k++){ float a=float(k)*1.0472+.4; mat2 m=mat2(1.,float(k)-1.,-(float(k)-1.),1.);
    vec2 q=m*uv; vec2 w=vec2(fbm(q*16.,vec2(16.),3),fbm(q*16.+3.,vec2(16.),3))*.09; q+=w;
    s+=pow(abs(gn(q*vec2(220.,44.),vec2(220.,44.))),.7); }
  return s/3.;
}
`;
export const LEATHER_H = /* glsl */`
float leather(vec2 uv){
  vec2 w=vec2(fbm(uv*10.,vec2(10.),4),fbm(uv*10.+5.,vec2(10.),4));
  vec3 a=worley(uv*46.+w*1.6,vec2(46.),.95), b=worley(uv*92.+w*2.2,vec2(92.),1.);
  float g=smoothstep(.0,.34,a.y-a.x)*.75+smoothstep(0.,.4,b.y-b.x)*.3;
  float cr=1.-smoothstep(.0,.06,abs(fbm(uv*vec2(5.,9.)+w*.5,vec2(5.,9.),5)));
  return g-cr*.35+fbm(uv*60.,vec2(60.),2)*.25;
}
`;
/** Walnut: u runs along the grain. */
export const WALNUT = /* glsl */`
float ringF(vec2 uv){ vec2 p=uv*vec2(2.,5.); float w=fbm(p,vec2(2.,5.),4)*.42+gn(uv*vec2(2.,2.),vec2(2.,2.))*.55; return uv.y*13.+w; }
vec3 walnut(vec2 uv, out float pore, out float ring){
  float r=ringF(uv); ring=.5+.5*sin(r*6.2831*2.); ring=smoothstep(.15,1.,ring); ring*=ring;
  float fine=fbm(uv*vec2(14.,260.),vec2(14.,260.),3);
  float streak=fbm(uv*vec2(4.,60.),vec2(4.,60.),4);
  float pn=gn(uv*vec2(46.,420.),vec2(46.,420.)); pore=smoothstep(.34,.62,pn)*(.45+.55*ring);
  float fig=fbm(uv*vec2(22.,3.)+vec2(streak*.8,0.),vec2(22.,3.),2); // chatoyant cross figure
  vec3 a=vec3(.040,.0165,.0075), b=vec3(.128,.056,.025), c=vec3(.21,.100,.046);
  vec3 k=mix(b,a,ring*.42); k=mix(k,c,smoothstep(.05,.45,streak)*.35); k*=1.+fine*.85+fig*.30; k*=1.-pore*.70;
  return max(k,vec3(.002));
}
`;
export const SMUDGE = /* glsl */`
float smudge(vec2 uv){ float a=fbm(uv*4.,vec2(4.),5); float b=fbm(uv*vec2(9.,5.)+a,vec2(9.,5.),4);
  float s=smoothstep(.0,.5,a+.25)*.5+smoothstep(.05,.4,b)*.35;
  float sc=1.-smoothstep(0.,.012,abs(fbm(uv*vec2(3.,5.)+9.,vec2(3.,5.),3)-.06)); return clamp(s+sc*.06,0.,1.); }
`;
