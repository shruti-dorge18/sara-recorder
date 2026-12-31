(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const A = window.SaraAudio;
  const ui = {
    types: $("types"), prompt: $("prompt"), help: $("help"), wave: $("wave"), count: $("count"), status: $("status"),
    player: $("player"), record: $("record"), upload: $("upload"), discard: $("discard"), again: $("again"), cancel: $("cancel"), tally: $("tally"), person: $("newperson"),
  };
 
  // Each recording gets the next prompt, so one person gives varied clips.
  const GUIDE = {
    keyword: {
      prompts: ["Say “Sara” in your normal voice", "Say “Sara” softly", "Say “Sara” a little louder", "Say “Sara” from across the room",
        "Say “Sara” quickly", "Say “Saara”, with a long first a", "Say “Sara” as if calling someone"],
      help: "Say it once, right after the countdown. Nothing else should be said.",
      now: "Recording. Say “Sara” now.",
    },
    noise: {
      prompts: ["Record a fan, cooler or AC", "Record traffic or the street", "Record typing or clicking", "Record a tap or kitchen sounds",
        "Record the room you are in", "Record claps, taps or footsteps", "Record a door, a chair or a bag"],
      help: "Any everyday sound works. Nobody should be speaking, including on a TV.",
      now: "Recording. Stay silent.",
    },
    unknown: {
      prompts: ["Say “Zara”", "Say “Turn on the light”", "Say “Tara”", "Say your favourite food", "Say “Sorry”", "Say a day of the week",
        "Say “Salad”", "Say “Lara”", "Say “Kal milte hain”", "Say “Hey, listen”", "Count “one, two, three”", "Say “Samay”"],
      help: "Any words work, in any language, except “Sara”, “Saara” or “Sarah”.",
      now: "Recording. Speak now.",
    },
  };
 
  let clip = null; // { id, category, wav, samples, url }
  let busy = false;
  let stopper = null; // set while recording, so Cancel can end it
  let sent = 0;
  const turn = { keyword: 0, noise: 0, unknown: 0 };
 
  const category = () => document.querySelector("input[name=category]:checked").value;
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
 
  function uuid() {
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 15) | 64;
    b[8] = (b[8] & 63) | 128;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join("-");
  }
 
  let speakerCode = null;
  function speaker(fresh) {
    try { if (!fresh) speakerCode = speakerCode || localStorage.getItem("sara-speaker"); } catch (e) { /* storage blocked */ }
    if (fresh || !speakerCode) speakerCode = uuid().slice(0, 8);
    try { localStorage.setItem("sara-speaker", speakerCode); } catch (e) { /* storage blocked */ }
    return speakerCode;
  }
 
  function say(text, tone) {
    ui.status.textContent = text;
    ui.status.className = "status" + (tone ? " " + tone : "");
  }
 
  function showGuide() {
    const g = GUIDE[category()];
    ui.prompt.textContent = g.prompts[turn[category()] % g.prompts.length];
    ui.help.textContent = g.help;
  }
 
  // ---- waveform: 100 bars across the 2 seconds ----
  const bars = new Float32Array(100);
  function draw() {
    const c = ui.wave;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    c.width = w * dpr;
    c.height = h * dpr;
    const g = c.getContext("2d");
    g.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    g.fillStyle = css.getPropertyValue("--line");
    g.fillRect(0, h / 2 - 0.5, w, 1);
    g.fillStyle = css.getPropertyValue(clip ? "--accent" : "--rec");
    const step = w / bars.length;
    bars.forEach((v, i) => {
      if (!v) return;
      const tall = Math.max(2, Math.sqrt(v) * (h - 12)); // square root makes quiet speech visible
      g.fillRect(i * step + step * 0.15, (h - tall) / 2, step * 0.7, tall);
    });
  }
  function level(block, fraction) {
    let peak = 0;
    for (let i = 0; i < block.length; i++) peak = Math.max(peak, Math.abs(block[i]));
    const at = Math.min(bars.length - 1, Math.floor(fraction * bars.length));
    bars[at] = Math.max(bars[at], peak, 0.0001);
    requestAnimationFrame(draw);
  }
  function drawClip(samples) {
    const n = samples.length / bars.length;
    for (let b = 0; b < bars.length; b++) {
      let peak = 0.0001;
      for (let i = b * n; i < (b + 1) * n; i++) peak = Math.max(peak, Math.abs(samples[i]));
      bars[b] = peak;
    }
    draw();
  }
 
  // ---- screen states ----
  function render() {
    ui.record.hidden = !!clip;
    ui.upload.hidden = ui.discard.hidden = ui.again.hidden = ui.player.hidden = !clip;
    ui.cancel.hidden = !stopper;
    ui.record.disabled = ui.upload.disabled = ui.discard.disabled = ui.again.disabled = ui.person.disabled = busy;
    ui.types.disabled = busy || !!clip;
  }
  function clearClip() {
    if (clip) {
      ui.player.pause();
      ui.player.removeAttribute("src");
      URL.revokeObjectURL(clip.url);
    }
    clip = null;
    bars.fill(0);
    draw();
  }
 
  const MIC_ERRORS = {
    Unsupported: "This browser can’t record. Open this page in Chrome, Safari, Edge or Firefox. If you came from WhatsApp or Instagram, choose “Open in browser”.",
    NotAllowedError: "The microphone is blocked. Allow it for this site in your browser settings, then tap Record again.",
    SecurityError: "The microphone is blocked. This page must be opened from its https:// address.",
    NotFoundError: "No microphone was found. Connect one, then tap Record again.",
    NotReadableError: "Another app is using the microphone. Close it, then tap Record again.",
    Interrupted: "The recording was interrupted. Please record again.",
  };
 
  // Returns [message, tone, keep]
  function judge(stats, kind) {
    if (stats.peak < 0.0003) return ["The microphone gave no sound. Check that it isn’t muted, then record again.", "bad", false];
    if (kind !== "noise" && stats.peak < 0.0102) return ["That was too quiet to hear. Move closer and record again.", "bad", false];
    if (kind === "noise" && stats.peak < 0.01) return ["This clip is almost silent. A louder sound would help more, but you can still upload it.", "", true];
    if (kind !== "noise" && stats.clipped > 40) return ["This may be distorted. Listen to it, and if it crackles, record again from further away.", "", true];
    if (kind === "keyword" && stats.atEdge) return ["“Sara” may be cut off at the start or end. Listen before you upload.", "", true];
    return ["Recorded 2.0 seconds. Listen to it, then upload.", "", true];
  }
 
  async function record() {
    if (busy || clip) return;
    busy = true;
    const signal = (stopper = new AbortController()).signal;
    const kind = category();
    clearClip();
    render();
    say("Waiting for the microphone. Choose Allow if your browser asks.");
    try {
      const take = await A.record({
        signal,
        level,
        ready: async () => {
          ui.record.textContent = "Get ready";
          say("Get ready…");
          ui.count.hidden = false;
          for (const n of [3, 2, 1]) {
            if (signal.aborted) return;
            ui.count.textContent = n;
            await wait(600);
          }
          if (!signal.aborted) ui.count.hidden = true;
        },
        start: () => { ui.record.textContent = "Recording…"; say(GUIDE[kind].now); },
      });
      const problem = A.checkWav(take.wav);
      const [message, tone, keep] = judge(take.stats, kind);
      if (problem) say(problem + " Please record again.", "bad");
      else if (!keep) say(message, tone);
      else {
        clip = { id: uuid(), category: kind, wav: take.wav, url: URL.createObjectURL(new Blob([take.wav], { type: "audio/wav" })) };
        ui.player.src = clip.url;
        drawClip(take.samples);
        say(message, tone);
      }
    } catch (e) {
      if (e.name === "Cancelled") {
        say("Cancelled. Nothing was saved. Tap Record when you are ready.");
      } else {
        console.error(e);
        say(MIC_ERRORS[e.name] || "The recording failed. Please try again. (Reason: " + e.name + ", " + e.message + ")", "bad");
      }
    }
    ui.count.hidden = true;
    ui.record.textContent = "Record";
    if (!clip) clearClip();
    stopper = null;
    busy = false;
    render();
    (clip ? ui.upload : ui.record).focus({ preventScroll: true });
  }
 
  // ---- uploads run in the background, one at a time, while recording goes on ----
  const QUEUE_LIMIT = 20;
  const queue = []; // { payload } in the order they were recorded
  let sending = false;
  let stuck = ""; // why uploading stopped, or ""
  let latest = "";
  const uploads = document.createElement("span");
  const retry = document.createElement("button");
  retry.type = "button";
  retry.id = "retry";
  retry.className = "secondary";
  retry.style.marginTop = ".5rem";
  retry.textContent = "Try uploading again";
  ui.tally.setAttribute("role", "status");
  ui.tally.append(uploads, retry);
  const clips = (n) => n + (n === 1 ? " clip" : " clips");
 
  function showUploads(problem) {
    const waiting = queue.length;
    let text = "";
    if (stuck) text = clips(waiting) + " not uploaded yet. " + stuck + " Keep this page open and try again.";
    else if (waiting) text = "Uploading " + clips(waiting) + " in the background. Keep this page open.";
    else if (latest) text = "All uploaded. Last one saved as " + latest + ".";
    if (problem) text = problem + " " + text;
    if (sent) text += " You have sent " + clips(sent) + " on this visit.";
    uploads.textContent = text.trim();
    ui.tally.dataset.state = stuck || problem ? "bad" : waiting ? "busy" : "good";
    uploads.style.color = { bad: "var(--bad)", busy: "", good: "var(--good)" }[ui.tally.dataset.state];
    ui.tally.hidden = !text;
    retry.hidden = !stuck;
  }
 
  async function sendQueue() {
    if (sending) return;
    sending = true;
    stuck = "";
    let problem = "";
    while (queue.length && !stuck) {
      showUploads(problem);
      const payload = queue[0];
      // Retries are safe: the storage remembers the id and never saves a clip twice.
      for (let attempt = 1; ; attempt++) {
        try {
          const reply = await window.SaraApi.call(payload);
          queue.shift();
          latest = reply.name;
          if (payload.speaker === speaker()) sent++;
          break;
        } catch (e) {
          if (e.code === "invalid" || e.code === "full") { // trying again cannot help
            queue.shift();
            problem = "One clip was refused. " + e.message;
            break;
          }
          if (attempt === 3 || !["network", "busy", "server"].includes(e.code)) { stuck = e.message; break; }
          await wait(attempt * 2000);
        }
      }
    }
    sending = false;
    showUploads(problem);
  }
 
  function upload() {
    if (busy || !clip) return;
    const problem = A.checkWav(clip.wav);
    if (problem) return say(problem + " Please record again.", "bad");
    if (queue.length >= QUEUE_LIMIT) return say("Too many clips are waiting to upload. Please wait a moment, then tap Upload again.", "bad");
    queue.push({ action: "upload", id: clip.id, category: clip.category, speaker: speaker(), wav: A.toBase64(clip.wav) });
    turn[clip.category]++;
    clearClip();
    showGuide();
    render();
    say("Thank you! You can record the next one now.");
    ui.record.focus({ preventScroll: true });
    sendQueue();
  }
 
  ui.record.addEventListener("click", record);
  ui.upload.addEventListener("click", upload);
  ui.cancel.addEventListener("click", () => { if (stopper) stopper.abort(); });
  ui.again.addEventListener("click", () => {
    if (busy) return;
    clearClip();
    record();
  });
  ui.discard.addEventListener("click", () => {
    if (busy) return;
    clearClip();
    render();
    say("Discarded. Nothing was saved. Tap Record when you are ready.");
    ui.record.focus({ preventScroll: true });
  });
  ui.types.addEventListener("change", () => { showGuide(); say("Tap Record when you are ready."); });
  ui.person.addEventListener("click", () => {
    if (busy) return;
    speaker(true);
    clearClip();
    sent = 0;
    latest = "";
    showUploads();
    render();
    say("Ready for the next person. Tap Record to begin.");
  });
  window.addEventListener("beforeunload", (e) => { if (queue.length) e.preventDefault(); });
  window.addEventListener("online", () => { if (stuck) sendQueue(); });
  retry.addEventListener("click", sendQueue);
  window.addEventListener("resize", draw);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", draw);
 
  speaker();
  showGuide();
  render();
  draw();
  const missing = [["audio.js", A], ["api.js", window.SaraApi], ["config.js", window.SARA_API_URL !== undefined]].filter((f) => !f[1]).map((f) => f[0]);
  if (missing.length) {
    ui.record.disabled = true;
    say("This site is incomplete. Missing: " + missing.join(", ") + ". Add it next to index.html, then refresh.", "bad");
  } else say("Tap Record when you are ready. Your browser will ask to use the microphone.");
})();
 
