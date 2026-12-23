declare module 'n8ao' {
  import type { Pass } from 'postprocessing';
  import type { Scene, Camera, Color } from 'three';
  export class N8AOPostPass extends Pass {
    constructor(scene: Scene, camera: Camera, width?: number, height?: number);
    configuration: {
      aoRadius: number; distanceFalloff: number; intensity: number; color: Color; aoSamples: number;
      denoiseSamples: number; denoiseRadius: number; denoiseIterations: number; halfRes: boolean;
      depthAwareUpsampling: boolean; gammaCorrection: boolean; screenSpaceRadius: boolean;
      transparencyAware: boolean; renderMode: number; accumulate: boolean; colorMultiply: boolean;
    };
    setQualityMode(m: 'Performance' | 'Low' | 'Medium' | 'High' | 'Ultra'): void;
  }
}
