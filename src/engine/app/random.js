/* Deterministic CPU randomness for reproducible reference frames.
   Interactive mode still delegates to Math.random(); ?repro=1 switches the
   tiny CPU-only stochastic paths (rain rings and yacht churn) to Mulberry32. */
let deterministic = false;
let state = 0x6d2b79f5;

export function setRandomSeed(seed){
  state = (Number(seed) >>> 0) || 0x6d2b79f5;
  deterministic = true;
}

export function useSystemRandom(){ deterministic = false; }
export function deterministicRandomEnabled(){ return deterministic; }

export function random(){
  if (!deterministic) return Math.random();
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
