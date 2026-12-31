// Microphone capture, resampling and WAV encoding.
(function () {
  "use strict";
  const RATE = 16000;
  const SECONDS = 2;
  const SAMPLES = RATE * SECONDS; // 32,000
  const WAV_BYTES = 44 + SAMPLES * 2; // 64,044
 
  // Windowed-sinc resampler. The browser's own resampling does not reliably
  // filter out sound above 8 kHz first, which would fold back as false tones.
  function resample(input, fromRate, outLength) {
    const out = new Float32Array(outLength);
    if (fromRate === RATE) {
      out.set(input.subarray(0, outLength));
      return out;
    }
    const step = fromRate / RATE;
    const cutoff = Math.min(1, RATE / fromRate) * 0.94;
    const half = Math.ceil(32 / cutoff);
    const last = input.length - 1;
    for (let i = 0; i < outLength; i++) {
      const centre = i * step;
      const first = Math.ceil(centre - half);
      const end = Math.floor(centre + half);
      let sum = 0;
      let weight = 0;
      for (let j = first; j <= end; j++) {
        const x = j - centre;
        const px = Math.PI * x * cutoff;
        const sinc = x === 0 ? 1 : Math.sin(px) / px;
        const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / half) + 0.08 * Math.cos((2 * Math.PI * x) / half);
        const c = sinc * w;
        sum += c * input[j < 0 ? 0 : j > last ? last : j];
        weight += c;
      }
      out[i] = sum / weight;
    }
    return out;
  }
 
  function encodeWav(samples) {
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const v = new DataView(buffer);
    const text = (at, s) => { for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i)); };
    text(0, "RIFF");
    v.setUint32(4, 36 + samples.length * 2, true);
    text(8, "WAVE");
    text(12, "fmt ");
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, 1, true); // mono
    v.setUint32(24, RATE, true);
    v.setUint32(28, RATE * 2, true);
    v.setUint16(32, 2, true);
    v.setUint16(34, 16, true);
    text(36, "data");
    v.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, Math.round(s * 32767), true);
    }
    return buffer;
  }
 
  // Returns an error string, or null when the file matches the dataset format.
  function checkWav(buffer) {
    if (!buffer || buffer.byteLength !== WAV_BYTES) return "The recording is not exactly 2 seconds long.";
    const v = new DataView(buffer);
    const text = (at) => String.fromCharCode(v.getUint8(at), v.getUint8(at + 1), v.getUint8(at + 2), v.getUint8(at + 3));
    const good = text(0) === "RIFF" && text(8) === "WAVE" && text(12) === "fmt " && text(36) === "data" &&
      v.getUint32(4, true) === WAV_BYTES - 8 && v.getUint32(16, true) === 16 && v.getUint16(20, true) === 1 &&
      v.getUint16(22, true) === 1 && v.getUint32(24, true) === RATE && v.getUint32(28, true) === RATE * 2 &&
      v.getUint16(32, true) === 2 && v.getUint16(34, true) === 16 && v.getUint32(40, true) === SAMPLES * 2;
    return good ? null : "The recording is not a 16 kHz, mono, 16-bit WAV file.";
  }
 
  function measure(samples) {
    let peak = 0;
    let clipped = 0;
    let loudest = 0;
    let loudestAt = 0;
    const frame = 1600; // 0.1 s
    for (let start = 0; start < samples.length; start += frame) {
      let energy = 0;
      for (let i = start; i < start + frame && i < samples.length; i++) {
        const a = Math.abs(samples[i]);
        if (a > peak) peak = a;
        if (a >= 0.99) clipped++;
        energy += a * a;
      }
      if (energy > loudest) { loudest = energy; loudestAt = start / frame; }
    }
    const frames = samples.length / frame;
    return { peak, clipped, atEdge: loudestAt === 0 || loudestAt === frames - 1 };
  }
 
  const WORKLET = `registerProcessor("tap", class extends AudioWorkletProcessor {
    process(inputs) {
      const c = inputs[0] && inputs[0][0];
      if (c) this.port.postMessage(c.slice(0));
      return true;
    }
  });`;
 
  async function attachTap(ctx, source, onBlock) {
    const mute = ctx.createGain();
    mute.gain.value = 0;
    mute.connect(ctx.destination);
    if (ctx.audioWorklet && window.AudioWorkletNode) {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
      try { await ctx.audioWorklet.addModule(url); } finally { URL.revokeObjectURL(url); }
      const node = new AudioWorkletNode(ctx, "tap", { channelCount: 1, channelCountMode: "explicit" });
      node.port.onmessage = (e) => onBlock(e.data);
      source.connect(node);
      node.connect(mute);
      return;
    }
    const node = ctx.createScriptProcessor(2048, 1, 1); // older browsers
    node.onaudioprocess = (e) => onBlock(e.inputBuffer.getChannelData(0).slice(0));
    source.connect(node);
    node.connect(mute);
  }
 
  // Must be called directly from a tap or click, or iPhones keep audio paused.
  // hooks: signal cancels everything; ready() resolves when recording should begin; start(); level(block, fraction)
  async function record(hooks) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !Ctx) {
      throw Object.assign(new Error("unsupported"), { name: "Unsupported" });
    }
    const ctx = new Ctx();
    const signal = hooks.signal;
    const cancelled = new Promise((_, rej) => {
      signal.addEventListener("abort", () => rej(Object.assign(new Error("cancelled"), { name: "Cancelled" })));
    });
    cancelled.catch(() => {});
    let stream;
    try {
      const resumed = ctx.resume().catch(() => {});
      // Phone call clean-up filters would erase noise clips and change voices.
      const asked = navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      // If the person cancels first and allows the microphone later, switch it off again.
      asked.then((s) => { if (signal.aborted) s.getTracks().forEach((t) => t.stop()); }, () => {});
      stream = await Promise.race([asked, cancelled]);
      await resumed;
      if (ctx.state !== "running") await ctx.resume();
 
      const need = Math.ceil(ctx.sampleRate * SECONDS);
      const raw = new Float32Array(need);
      let have = 0;
      let on = false;
      let finish;
      let fail;
      const done = new Promise((res, rej) => { finish = res; fail = rej; });
      done.catch(() => {}); // it may fail during the countdown, before anyone waits on it
      const interrupted = () => fail(Object.assign(new Error("interrupted"), { name: "Interrupted" }));
      stream.getAudioTracks()[0].addEventListener("ended", interrupted);
 
      await attachTap(ctx, ctx.createMediaStreamSource(stream), (block) => {
        if (!on || have >= need) return;
        const part = block.subarray(0, Math.min(block.length, need - have));
        raw.set(part, have);
        have += part.length;
        hooks.level(part, have / need);
        if (have >= need) finish();
      });
      await Promise.race([hooks.ready(), done, cancelled]);
      on = true;
      hooks.start();
      const timer = setTimeout(interrupted, SECONDS * 1000 + 4000);
      try { await Promise.race([done, cancelled]); } finally { clearTimeout(timer); }
 
      const samples = resample(raw, ctx.sampleRate, SAMPLES);
      return { wav: encodeWav(samples), samples, stats: measure(samples) };
    } finally {
      if (stream) stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
    }
  }
 
  function toBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let s = "";
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(s);
  }
 
  window.SaraAudio = { record, resample, encodeWav, checkWav, measure, toBase64, SAMPLES, WAV_BYTES };
})();
 
