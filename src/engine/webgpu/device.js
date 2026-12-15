/* ── WebGPU device bootstrap (null-safe) ────────────────────────────────
   The app renders on WebGL2 (three WebGLRenderer). WebGPU is used for
   COMPUTE-only workloads (the water IFFT, later clouds): a separate
   device runs WGSL compute, and results are handed back to the WebGL2
   pipeline via a CPU round-trip (mapAsync → DataTexture). This keeps the
   whole rendering path unchanged and makes every compute backend a clean,
   switchable component with a perfect fallback:

     navigator.gpu missing            → initWebGPU() resolves to null
     requestAdapter / requestDevice
     fails                            → null (no exceptions leak)

   Callers treat a null device as "use the WebGL2 implementation". */
export const gpuState = {
  adapter: null,
  device: null,               // GPUDevice | null
  features: new Set(),        // enabled adapter features
  init: false,
};

export function webgpuSupported(){
  return typeof navigator !== 'undefined' && !!navigator.gpu;
}

let _pending = null;
export function initWebGPU(){
  if (gpuState.init) return Promise.resolve(gpuState.device);
  _pending = _pending || (async () => {
    if (!webgpuSupported()) return null;
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return null;
      const features = new Set([
        ...(adapter.features?.has?.('float32-filterable')
            ? ['float32-filterable'] : []),
        ...(adapter.features?.has?.('depth32float-stencil8')
            ? ['depth32float-stencil8'] : []),
      ]);
      const device = await adapter.requestDevice({ requiredFeatures: [...features] });
      device.lost.then(info => {
        console.warn('[webgpu] device lost:', info.message);
        gpuState.device = null;
      });
      gpuState.adapter = adapter;
      gpuState.device = device;
      gpuState.features = features;
      return device;
    } catch (e){
      console.warn('[webgpu] init failed:', e?.message || e);
      return null;
    } finally {
      gpuState.init = true;
    }
  })();
  return _pending;
}

export function gpu(){ return gpuState.device; }
