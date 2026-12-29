/* global ort */
// Classic Web Worker: runs ONNX Runtime Web away from the WebView UI thread.
// A single message chain serializes inference so two sessions never overlap.

let session = null;
let inputName = 'input';
let outputName = 'output';
let inputSize = 128;
let chain = Promise.resolve();

function softmaxRealProbability(logits) {
  if (!logits || typeof logits.length !== 'number' || logits.length !== 2) {
    throw new Error('pad_output_invalid');
  }
  const realLogit = Number(logits[0]);
  const fakeLogit = Number(logits[1]);
  if (!Number.isFinite(realLogit) || !Number.isFinite(fakeLogit)) {
    throw new Error('pad_output_nonfinite');
  }
  const max = Math.max(realLogit, fakeLogit);
  const eReal = Math.exp(realLogit - max);
  const eFake = Math.exp(fakeLogit - max);
  const sum = eReal + eFake;
  if (!Number.isFinite(sum) || sum <= 0) throw new Error('pad_output_invalid');
  return eReal / sum;
}

async function initSession(msg) {
  if (typeof self.ort === 'undefined') {
    self.importScripts(msg.ortScriptUrl);
  }
  if (typeof self.ort === 'undefined') throw new Error('ort_unavailable');
  inputSize = Number(msg.inputSize) || 128;
  self.ort.env.wasm.wasmPaths = msg.wasmBaseUrl;
  // Single-thread wasm is required without cross-origin isolation (Capacitor WebView).
  self.ort.env.wasm.numThreads = 1;
  self.ort.env.wasm.proxy = false;
  if (session) return;
  session = await self.ort.InferenceSession.create(msg.modelUrl, { executionProviders: ['wasm'] });
  inputName = session.inputNames?.[0] || 'input';
  outputName = session.outputNames?.[0] || 'output';
  const dummy = new self.ort.Tensor(
    'float32',
    new Float32Array(3 * inputSize * inputSize),
    [1, 3, inputSize, inputSize],
  );
  try {
    const warmup = await session.run({ [inputName]: dummy });
    if (warmup?.[outputName]?.dispose) warmup[outputName].dispose();
  } finally {
    if (dummy.dispose) dummy.dispose();
  }
}

async function infer(msg) {
  if (!session) throw new Error('pad_session_not_ready');
  if (!Array.isArray(msg.tensors) || msg.tensors.length === 0) throw new Error('pad_tensors_missing');
  const probabilities = [];
  for (const buffer of msg.tensors) {
    const floats = new Float32Array(buffer);
    if (floats.length !== 3 * inputSize * inputSize) throw new Error('pad_tensor_shape_mismatch');
    const tensor = new self.ort.Tensor('float32', floats, [1, 3, inputSize, inputSize]);
    try {
      const output = await session.run({ [inputName]: tensor });
      const result = output?.[outputName] || output?.[Object.keys(output || {})[0]];
      if (!result) throw new Error('pad_output_missing');
      const probability = softmaxRealProbability(result.data);
      probabilities.push(probability);
      if (result.dispose) result.dispose();
    } finally {
      if (tensor.dispose) tensor.dispose();
    }
  }
  // Geometric mean across crop scales (keep in sync with
  // geometricMeanProbability in antiSpoof.js): one confident fake-scale must
  // pull the combined score below the real threshold.
  if (probabilities.some((value) => !Number.isFinite(value) || value <= 0)) {
    return { type: 'result', id: msg.id, realProbability: 0, observations: probabilities.length };
  }
  const logSum = probabilities.reduce((sum, value) => sum + Math.log(value), 0);
  const combined = Math.min(1, Math.max(0, Math.exp(logSum / probabilities.length)));
  return { type: 'result', id: msg.id, realProbability: combined, observations: probabilities.length };
}

function handleMessage(msg) {
  return Promise.resolve().then(async () => {
    try {
      if (msg.type === 'init') {
        await initSession(msg);
        self.postMessage({ type: 'ready', id: msg.id });
        return;
      }
      if (msg.type === 'infer') {
        const result = await infer(msg);
        self.postMessage(result);
        return;
      }
      throw new Error('unknown_worker_message');
    } catch (err) {
      self.postMessage({
        type: 'error',
        id: msg.id,
        code: err?.code || 'PAD_INFERENCE_ERROR',
        message: err?.message || String(err),
      });
    }
  });
}

self.onmessage = (event) => {
  const msg = event.data;
  chain = chain.then(() => handleMessage(msg));
};
