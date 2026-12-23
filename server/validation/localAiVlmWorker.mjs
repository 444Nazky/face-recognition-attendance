// Worker terpisah untuk SmolVLM lokal (on-demand). Menerima JSON {width,height,data base64 RGBA}
// lewat stdin, mengembalikan satu baris __VLM_RESULT__{...} ke stdout.
import { pathToFileURL } from 'node:url';

const VLM_PROMPT = 'You are verifying an attendance evidence photo. Is this a live camera photo of a real person, or a photo of a phone screen / printed photo / manipulated image? Answer strictly JSON: {"verdict":"live|screen|print|manipulated|unknown","confidence":0-100,"reason":"short reason"}.';

function parseAnswer(text) {
  const clean = String(text || '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(clean.slice(start, end + 1));
      const allowed = ['live', 'screen', 'print', 'manipulated', 'unknown'];
      const verdict = allowed.includes(String(parsed.verdict || '').toLowerCase()) ? String(parsed.verdict).toLowerCase() : 'unknown';
      const confidence = Number.isFinite(Number(parsed.confidence))
        ? Math.max(0, Math.min(100, Math.round(Number(parsed.confidence))))
        : null;
      return { verdict, confidence, reason: String(parsed.reason || '').slice(0, 300) };
    } catch { /* bukan JSON valid */ }
  }
  const lower = clean.toLowerCase();
  if (/(smartphone|phone) screen|screen displaying|photo of a screen/.test(lower)) {
    return { verdict: 'screen', confidence: null, reason: clean.slice(0, 300), heuristic: true };
  }
  if (/\bprinted\b|printout|\bpaper copy\b/.test(lower)) {
    return { verdict: 'print', confidence: null, reason: clean.slice(0, 300), heuristic: true };
  }
  return { verdict: 'unknown', confidence: null, reason: clean.slice(0, 300) };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function main() {
  try {
    const raw = await readStdin();
    const payload = JSON.parse(raw);
    const entry = process.env.LOCAL_AI_VLM_ENTRY;
    if (!entry) throw new Error('Runtime VLM belum terpasang');
    const tf = await import(pathToFileURL(entry).href);
    tf.env.cacheDir = process.env.LOCAL_AI_VLM_CACHE_DIR;
    tf.env.allowRemoteModels = false;
    tf.env.allowLocalModels = true;
    const modelId = process.env.LOCAL_AI_VLM_MODEL_ID;
    const dtype = process.env.LOCAL_AI_VLM_DTYPE || 'q4';
    const processor = await tf.AutoProcessor.from_pretrained(modelId);
    const model = await tf.SmolVLMForConditionalGeneration.from_pretrained(modelId, { dtype, device: 'cpu' });
    const rgba = Buffer.from(payload.data, 'base64');
    const rgb = new Uint8Array(payload.width * payload.height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgb[j] = rgba[i];
      rgb[j + 1] = rgba[i + 1];
      rgb[j + 2] = rgba[i + 2];
    }
    const image = new tf.RawImage(rgb, payload.width, payload.height, 3);
    const prompt = `<|im_start|>User:<image>${VLM_PROMPT}<end_of_utterance>\n<|im_start|>Assistant:`;
    const inputs = await processor(prompt, image);
    const output = await model.generate({ ...inputs, max_new_tokens: 72, do_sample: false });
    const decoded = processor.tokenizer.batch_decode(output, { skip_special_tokens: true });
    const answer = String(decoded?.[0] || '').split('Assistant:').pop().trim();
    const parsed = parseAnswer(answer);
    process.stdout.write(`__VLM_RESULT__${JSON.stringify({
      status: 'done',
      ...parsed,
      rawText: answer.slice(0, 500),
    })}\n`);
  } catch (err) {
    process.stdout.write(`__VLM_RESULT__${JSON.stringify({
      status: 'error',
      error: String(err?.message || err).slice(0, 300),
    })}\n`);
  }
}

main();
