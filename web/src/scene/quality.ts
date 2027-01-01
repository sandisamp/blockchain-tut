import type { Quality } from '../types';
export interface Tier {
  dpr: number; shadow: number; taps: number; ao: 'Performance' | 'Low' | 'Medium' | 'High' | null; aoHalf: boolean;
  dof: boolean; haze: boolean; temporal: boolean; still: number; chipSeg: number; hiTex: boolean; aniso: number; cardW: number;
}
export const TIERS: Record<Quality, Tier> = {
  low: { dpr: 1, shadow: 1024, taps: 14, ao: null, aoHalf: true, dof: false, haze: false, temporal: false, still: 0, chipSeg: 28, hiTex: false, aniso: 4, cardW: 384 },
  medium: { dpr: 1, shadow: 1024, taps: 18, ao: 'Performance', aoHalf: true, dof: true, haze: false, temporal: true, still: 32, chipSeg: 36, hiTex: false, aniso: 8, cardW: 512 },
  high: { dpr: 1.5, shadow: 2048, taps: 24, ao: 'Medium', aoHalf: true, dof: true, haze: true, temporal: true, still: 64, chipSeg: 48, hiTex: true, aniso: 16, cardW: 640 },
  ultra: { dpr: 2, shadow: 4096, taps: 32, ao: 'High', aoHalf: false, dof: true, haze: true, temporal: true, still: 160, chipSeg: 64, hiTex: true, aniso: 16, cardW: 768 },
};

/** A guess from the GPU's own name; the frame-time governor corrects it later. */
export function guessQuality(gpu: string, mobile: boolean, cores: number): Quality {
  const g = gpu.toLowerCase();
  if (/swiftshader|llvmpipe|software|basic render|softpipe/.test(g)) return 'low';
  if (mobile || /mali|adreno|powervr|apple gpu/.test(g) && !/mac/.test(g)) return cores >= 8 ? 'medium' : 'low';
  if (/rtx\s*[345]0[789]0|rtx\s*a[56]000|rx\s*(69|78|79|90)\d0|m\d\s*(max|ultra)/.test(g)) return 'ultra';
  if (/rtx|gtx\s*1[06][678]0|radeon rx|radeon pro|arc\(?.*\ba\d|geforce|quadro|m\d\s*pro|apple m[2-9]/.test(g)) return 'high';
  if (/intel|uhd|iris|hd graphics|vega|radeon\(tm\) graphics|apple m1/.test(g)) return 'medium';
  return cores >= 8 ? 'high' : 'medium';
}
export const GPU_SCALES = [1, .87, .75];
/** Next index in GPU_SCALES from a smoothed frame time; hysteresis keeps it from oscillating. */
export function governScale(i: number, ms: number): number {
  if (ms > 21 && i < GPU_SCALES.length - 1) return i + 1;
  if (ms < 11.5 && i > 0) return i - 1;
  return i;
}
