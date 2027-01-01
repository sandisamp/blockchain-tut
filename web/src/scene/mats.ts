// Every material in the scene, built from baked procedural maps.
import * as THREE from 'three';
import { Baker, FELT_H, LEATHER_H, SMUDGE, WALNUT } from './bake';
import { L, R_FELT, R_WOOD, CARD_W, CARD_H, BOARD_GAP, BOARD_Z } from './layout';
import { serif, suitPath } from './cardart';

export const FELT_HALF = { x: L + R_FELT + 0.01, z: R_FELT + 0.01 };

function printMask(w: number): THREE.CanvasTexture {
  const h = Math.round(w * FELT_HALF.z / FELT_HALF.x), cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const c = cv.getContext('2d')!; c.fillStyle = '#000'; c.fillRect(0, 0, w, h);
  const k = w / (2 * FELT_HALF.x); c.translate(w / 2, h / 2); c.scale(k, k);
  const oval = (r: number, lw: number, s: string) => { c.beginPath(); c.moveTo(-L, -r); c.lineTo(L, -r); c.arc(L, 0, r, -Math.PI / 2, Math.PI / 2); c.lineTo(-L, r); c.arc(-L, 0, r, Math.PI / 2, Math.PI * 1.5); c.closePath(); c.lineWidth = lw; c.strokeStyle = s; c.stroke(); };
  oval(0.318, 0.0026, '#b0b0b0'); oval(0.311, 0.0009, '#8a8a8a');
  for (let i = 0; i < 5; i++) { // ghost outlines where the board goes
    const x = (i - 2) * (CARD_W + BOARD_GAP); c.beginPath(); c.roundRect(x - CARD_W / 2 + .001, BOARD_Z - CARD_H / 2 + .001, CARD_W - .002, CARD_H - .002, .006); c.lineWidth = .0008; c.strokeStyle = '#4a4a4a'; c.stroke();
  }
  const emblem = (s: number) => {
    c.save(); c.scale(s, s); c.translate(0, .126); c.fillStyle = '#c4c4c4'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.save(); c.scale(.001, .001); c.font = serif(47, 600); const t = 'p2pCHIP', tw = c.measureText(t).width + 6 * 5; let x = -tw / 2; c.textAlign = 'left'; for (const ch of t) { c.fillText(ch, x, 0); x += c.measureText(ch).width + 5; } c.restore();
    c.strokeStyle = '#9a9a9a'; c.lineWidth = .0011;
    for (const q of [-1, 1]) { c.beginPath(); c.moveTo(q * .125, 0); c.lineTo(q * .235, 0); c.stroke(); c.beginPath(); c.moveTo(q * .125, -.004); c.lineTo(q * .20, -.004); c.moveTo(q * .125, .004); c.lineTo(q * .20, .004); c.stroke(); c.fillStyle = '#b8b8b8'; suitPath(c, 1, q * .2435, 0, .014); }
    c.restore();
  };
  emblem(1);
  const t = new THREE.CanvasTexture(cv); t.anisotropy = 4; return t;
}

export type Mats = Awaited<ReturnType<typeof buildMats>>;

export async function buildMats(baker: Baker, hi: boolean, tick: (label: string) => Promise<void>) {
  const S = hi ? 2048 : 1024, D = hi ? 1024 : 512;
  const mask = printMask(hi ? 4096 : 2048);
  await tick('print');
  const feltMap = baker.bake({
    w: hi ? 4096 : 2048, h: Math.round((hi ? 4096 : 2048) * FELT_HALF.z / FELT_HALF.x), srgb: true, clamp: true, uniforms: { m: { value: mask } },
    glsl: `uniform sampler2D m; vec4 color(vec2 uv){ vec2 p=uv*vec2(${(FELT_HALF.x / FELT_HALF.z).toFixed(4)},1.);
      float nap=fbm(p*5.+2.,vec2(64.),5); float brush=fbm(p*vec2(3.,26.)+fbm(p*3.,vec2(64.),3)*1.2,vec2(256.),4); float fuzz=gn(p*620.,vec2(4096.)); float lint=smoothstep(.62,.8,gn(p*210.,vec2(4096.)));
      vec3 base=vec3(.0068,.041,.0225); base*=1.+nap*.55+brush*.35+fuzz*.22; base+=lint*vec3(.010,.016,.012);
      float k=texture2D(m,uv).r*(.80+.35*fuzz+.35*nap); vec3 gold=vec3(.40,.27,.095);
      return vec4(mix(max(base,0.),gold,clamp(k,0.,1.)*.62),1.); }`,
  });
  mask.dispose();
  const feltN = baker.bake({ w: D, normal: .0028, glsl: FELT_H + 'float height(vec2 uv){ return yarn(uv)*.55+fibre(uv)*2.4; }' });
  await tick('felt');
  const walnut = baker.bake({ w: S, srgb: true, glsl: WALNUT + 'vec4 color(vec2 uv){ float p,r; return vec4(walnut(uv,p,r),1.); }' });
  const walnutR = baker.bake({ w: D, glsl: WALNUT + SMUDGE + 'vec4 color(vec2 uv){ float p,r; walnut(uv,p,r); float s=smudge(uv); return vec4(0.,clamp(.40+p*.3+s*.12-r*.05,0.,1.),0.,1.); }' });
  const walnutN = baker.bake({ w: D, normal: .0016, glsl: WALNUT + 'float height(vec2 uv){ float p,r; walnut(uv,p,r); return -p*1.0+r*.12; }' });
  const smudgeR = baker.bake({ w: D, glsl: SMUDGE + 'vec4 color(vec2 uv){ float s=smudge(uv); return vec4(s,clamp(.45+s*.55,0.,1.),1.,1.); }' });
  await tick('walnut');
  const leatherN = baker.bake({ w: S, normal: .0050, glsl: LEATHER_H + 'float height(vec2 uv){ return leather(uv); }' });
  const leatherR = baker.bake({ w: D, glsl: LEATHER_H + SMUDGE + 'vec4 color(vec2 uv){ float l=leather(uv); float s=smudge(uv); return vec4(l,clamp(.56-l*.12+s*.20,0.,1.),0.,1.); }' });
  const leatherC = baker.bake({ w: D, srgb: true, glsl: LEATHER_H + 'vec4 color(vec2 uv){ float l=leather(uv); float v=fbm(uv*3.,vec2(3.),4); return vec4(vec3(clamp(.62+l*.36+v*.35,0.,1.)),1.); }' });
  await tick('leather');
  const brushedR = baker.bake({ w: D, glsl: SMUDGE + 'vec4 color(vec2 uv){ float s=smudge(uv); float b=fbm(uv*vec2(6.,300.),vec2(6.,300.),3); return vec4(0.,clamp(.72+b*.5+s*.4,0.,1.),1.,1.); }' });
  const linenN = baker.bake({ w: 512, normal: .0045, repeat: [3.2, 4.5], glsl: 'float height(vec2 uv){ vec2 p=uv*40.; float a=pow(abs(sin(PI*p.x)),.6), b=pow(abs(sin(PI*p.y)),.6); float c=mod(floor(p.x)+floor(p.y),2.); return mix(a,b,c)*.6+gn(uv*180.,vec2(180.))*.25; }' });
  const clayN = baker.bake({ w: 512, normal: .003, repeat: [2, 2], glsl: 'float height(vec2 uv){ return fbm(uv*50.,vec2(50.),4)*1.4; }' });
  await tick('small');
  const floorC = baker.bake({
    w: S, srgb: true, glsl: WALNUT + `vec4 color(vec2 uv){ // herringbone, 4 blocks per tile
      vec2 p=uv*8.; vec2 c=floor(p); float k=mod(c.x-c.y,4.); vec2 q; vec2 id; bool hz=k<2.;
      if(hz){ q=vec2(p.x-(c.x-k),fract(p.y)); id=vec2(c.x-k,c.y);} else { q=vec2(p.y-(c.y-(3.-k)),fract(p.x)); id=vec2(c.x,c.y-(3.-k))+40.; }
      float r=h1(mod(id,8.)+3.); float pr,rg; vec3 w=walnut(vec2(q.x*.22+r*7.,q.y*.13+r*3.),pr,rg)*(.65+.6*r);
      float e=min(min(q.x,2.-q.x),min(q.y,1.-q.y)); w*=.25+.75*smoothstep(.0,.03,e); return vec4(w*.9,1.); }`,
  });
  const rugC = baker.bake({
    w: hi ? 2048 : 1024, h: hi ? 1536 : 768, srgb: true, clamp: true, glsl: `
      float dia(vec2 p,float s){ vec2 q=abs(fract(p*s)-.5); return q.x+q.y; }
      vec4 color(vec2 uv){ vec2 a=vec2(4.,3.); vec2 p=uv*a; float e=min(min(p.x,a.x-p.x),min(p.y,a.y-p.y));
      vec3 r=vec3(.075,.012,.014), n=vec3(.010,.014,.032), g=vec3(.19,.12,.045); float d=dia(p,3.), d2=dia(p+.166,6.);
      vec3 c=mix(r,n,smoothstep(.02,.0,abs(d-.38)-.02)); c=mix(c,g,smoothstep(.02,.0,abs(d-.27)-.012)); c=mix(c,g*.7,smoothstep(.02,.0,abs(d2-.2)-.02)*step(d,.2));
      if(e<.42){ c=n; float t=dia(p,7.); c=mix(c,g,smoothstep(.03,.0,abs(t-.3)-.05)); c=mix(c,r*1.6,step(t,.16)); }
      c=mix(c,g,smoothstep(.012,0.,abs(e-.42)-.012)+smoothstep(.012,0.,abs(e-.36)-.006)); if(e<.05)c=r*.6;
      float w=gn(uv*vec2(900.,700.),vec2(900.,700.)); float v=fbm(uv*vec2(8.,6.),vec2(8.,6.),4); return vec4(max(c*(1.+w*.5+v*.8),0.),1.); }`,
  });
  await tick('floor');

  const tex = (t: THREE.Texture, x: number, y = x) => baker.alias(t, x, y);
  const P = (o: THREE.MeshPhysicalMaterialParameters) => new THREE.MeshPhysicalMaterial(o);
  const felt = P({ map: feltMap, normalMap: tex(feltN, 2 * FELT_HALF.x / .11, 2 * FELT_HALF.z / .11), normalScale: new THREE.Vector2(.9, .9), roughness: .94, sheen: .55, sheenRoughness: .42, sheenColor: new THREE.Color(.10, .30, .19), envMapIntensity: .55 });
  const wood = P({ map: walnut, roughnessMap: walnutR, normalMap: walnutN, normalScale: new THREE.Vector2(.5, .5), roughness: 1, clearcoat: 1, clearcoatRoughnessMap: smudgeR, clearcoatRoughness: .11 });
  const woodSatin = P({ map: walnut, roughnessMap: walnutR, normalMap: walnutN, roughness: 1.05, clearcoat: .25, clearcoatRoughness: .4 });
  const under = P({ map: walnut, roughnessMap: walnutR, normalMap: walnutN, roughness: 1.05, clearcoat: .25, clearcoatRoughness: .4, envMapIntensity: .12 });
  const leather = P({ color: 0x1b1210, map: leatherC, normalMap: leatherN, normalScale: new THREE.Vector2(.85, .85), roughnessMap: leatherR, roughness: .82, clearcoat: .35, clearcoatRoughness: .36, clearcoatNormalMap: leatherN, clearcoatNormalScale: new THREE.Vector2(.5, .5), sheen: .25, sheenRoughness: .5, sheenColor: new THREE.Color(.35, .24, .18) });
  const chairLeather = P({ color: 0x4a2619, map: tex(leatherC, 2), normalMap: tex(leatherN, 2), roughnessMap: tex(leatherR, 2), roughness: .9, clearcoat: .2, clearcoatRoughness: .4, envMapIntensity: .6 });
  const brass = P({ color: 0xc79a4b, metalness: 1, roughness: .27, roughnessMap: smudgeR });
  const brassBrushed = P({ color: 0xbf9148, metalness: 1, roughness: .36, roughnessMap: brushedR, anisotropy: .6 });
  const brassUnder = brassBrushed.clone(); brassUnder.envMapIntensity = .15;
  const thread = P({ color: 0xb08a55, roughness: .75, sheen: .6, sheenColor: new THREE.Color(.5, .4, .25) });
  const cork = P({ color: 0x0d0b0a, roughness: .9 });
  const floor = P({ map: tex(floorC, 6, 6), roughness: .42, clearcoat: .3, clearcoatRoughness: .25, envMapIntensity: .35 });
  const rug = P({ map: rugC, roughness: 1, sheen: .4, sheenRoughness: .6, sheenColor: new THREE.Color(.2, .1, .08), envMapIntensity: .3 });
  const edge = P({ color: 0xded8c8, roughness: .8 });
  const cardBase = { roughness: .46, normalMap: linenN, normalScale: new THREE.Vector2(.07, .07), clearcoat: .22, clearcoatRoughness: .38, clearcoatNormalMap: linenN, clearcoatNormalScale: new THREE.Vector2(.12, .12), envMapIntensity: .8 } satisfies THREE.MeshPhysicalMaterialParameters;
  return { felt, wood, woodSatin, under, leather, chairLeather, brass, brassBrushed, brassUnder, thread, cork, floor, rug, edge, cardBase, clayN, smudgeR, walnut, leatherN, woodSpan: R_WOOD - R_FELT };
}
