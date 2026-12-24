/**
 * Studio PCM 48 kHz Mono 16-bit WAV Audio Engine
 * Captures raw mic audio (echoCancellation/noiseSuppression/autoGainControl OFF),
 * computes live dBFS peak/RMS, renders oscilloscope/waveform data, and encodes
 * strict 48000 Hz Mono 16-bit PCM WAV blobs.
 */
(function (global) {
  const TARGET_SR = 48000;

  const WORKLET_CODE = `
    class PcmCaptureProcessor extends AudioWorkletProcessor {
      process(inputs) {
        const input = inputs[0];
        if (input && input[0] && input[0].length) {
          this.port.postMessage(new Float32Array(input[0]));
        }
        return true;
      }
    }
    registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
  `;

  function resampleLinear(samples, fromRate, toRate) {
    if (fromRate === toRate || !samples.length) return samples;
    const ratio = fromRate / toRate;
    const outLen = Math.max(1, Math.round(samples.length / ratio));
    const out = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const s0 = samples[idx] || 0;
      const s1 = samples[Math.min(idx + 1, samples.length - 1)] || 0;
      out[i] = s0 + (s1 - s0) * frac;
    }
    return out;
  }

  function encodeWav16Mono(samples, sampleRate) {
    const numSamples = samples.length;
    const buffer = new ArrayBuffer(44 + numSamples * 2);
    const view = new DataView(buffer);

    function writeStr(offset, str) {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    }

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + numSamples * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true);  // AudioFormat = 1 (PCM)
    view.setUint16(22, 1, true);  // NumChannels = 1 (Mono)
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // ByteRate = SR * 1 * 2
    view.setUint16(32, 2, true);  // BlockAlign = 2
    view.setUint16(34, 16, true); // BitsPerSample = 16
    writeStr(36, "data");
    view.setUint32(40, numSamples * 2, true);

    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  function computeMetrics(samples, sampleRate) {
    let peak = 0;
    let sumSq = 0;
    let clippedSamples = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = Math.abs(samples[i]);
      if (a > peak) peak = a;
      if (a >= 0.99) clippedSamples++;
      sumSq += samples[i] * samples[i];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, samples.length));
    const peakDb = peak > 1e-6 ? Math.min(0.0, 20 * Math.log10(peak)) : -96;
    const rmsDb = rms > 1e-6 ? Math.min(0.0, 20 * Math.log10(rms)) : -96;

    // 140 bars for waveform rendering
    const bars = 140;
    const blockSize = Math.max(1, Math.floor(samples.length / bars));
    const waveform = [];
    for (let b = 0; b < bars; b++) {
      const start = b * blockSize;
      const end = Math.min(samples.length, start + blockSize);
      let maxB = 0;
      for (let j = start; j < end; j++) {
        const a = Math.abs(samples[j]);
        if (a > maxB) maxB = a;
      }
      waveform.push(Number(maxB.toFixed(4)));
    }

    return {
      duration: Number((samples.length / sampleRate).toFixed(2)),
      peakDb: Number(peakDb.toFixed(1)),
      rmsDb: Number(rmsDb.toFixed(1)),
      clipped: clippedSamples >= 3 || peakDb >= -0.4,
      clippedSamples,
      waveform,
    };
  }

  function trimLeadTrail(samples, sampleRate) {
    // Lightly trims excess dead silence > 0.25s while keeping 0.15s lead & 0.25s tail
    const thresh = 0.008; // ~ -42 dBFS
    let first = 0;
    let last = samples.length - 1;
    while (first < samples.length && Math.abs(samples[first]) < thresh) first++;
    while (last > first && Math.abs(samples[last]) < thresh) last--;
    if (first >= last) return samples;
    const lead = Math.round(0.15 * sampleRate);
    const tail = Math.round(0.25 * sampleRate);
    const start = Math.max(0, first - lead);
    const end = Math.min(samples.length, last + tail);
    return samples.slice(start, end);
  }

  const FFT_SIZE = 2048;
  const HANN_WIN = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) {
    HANN_WIN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
  }

  function fftRadix2(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
        tmp = im[i]; im[i] = im[j]; im[j] = tmp;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wlenRe = Math.cos(ang);
      const wlenIm = Math.sin(ang);
      const half = len >> 1;
      for (let i = 0; i < n; i += len) {
        let wRe = 1;
        let wIm = 0;
        for (let j = 0; j < half; j++) {
          const uRe = re[i + j];
          const uIm = im[i + j];
          const vRe = re[i + j + half] * wRe - im[i + j + half] * wIm;
          const vIm = re[i + j + half] * wIm + im[i + j + half] * wRe;
          re[i + j] = uRe + vRe;
          im[i + j] = uIm + vIm;
          re[i + j + half] = uRe - vRe;
          im[i + j + half] = uIm - vIm;
          const nextWRe = wRe * wlenRe - wIm * wlenIm;
          wIm = wRe * wlenIm + wIm * wlenRe;
          wRe = nextWRe;
        }
      }
    }
  }

  function classifySpectral(lowPct, midPct, hiPct, air8kPct, activeFrames) {
    if (activeFrames < 2) {
      return {
        lowPct: 0,
        midPct: 0,
        hiPct: 0,
        air8kPct: 0,
        activeFrames,
        telephonySuspect: false,
        grade: "silent",
        label: "Aguardando fala",
        hint: "",
      };
    }
    const isMuffled = (air8kPct < 0.08 && hiPct < 2.2) || air8kPct < 0.05;
    const isBoomy = lowPct > 72;
    const telephonySuspect = lowPct > 78 || isMuffled;
    const isStudio = !isMuffled && !isBoomy && (air8kPct >= 0.22 || (hiPct >= 3.0 && air8kPct >= 0.12));

    let grade = "ok";
    let label = "Clareza OK";
    let hint = "Agudos aceitáveis";
    if (isMuffled) {
      grade = "muffled";
      label = "Abafado / Telefonia (<8kHz)";
      hint = "Filtro de ligação/Bluetooth detectado. Use PC/Mac ou grave no App Nativo do celular (Sem Perdas/Estúdio) e clique em Importar Áudio.";
    } else if (isBoomy) {
      grade = "boomy";
      label = "Grave estourado (<300Hz)";
      hint = "Afaste 1 palmo (~15–20 cm) do mic e fale levemente na diagonal (~30°).";
    } else if (isStudio) {
      grade = "studio";
      label = "Estúdio Aberto";
      hint = "Agudos >8 kHz e graves <300 Hz saudáveis";
    }

    return {
      lowPct: Number(lowPct.toFixed(1)),
      midPct: Number(midPct.toFixed(1)),
      hiPct: Number(hiPct.toFixed(2)),
      air8kPct: Number(air8kPct.toFixed(3)),
      activeFrames,
      telephonySuspect,
      grade,
      label,
      hint,
    };
  }

  function computeSpectralAudit(samples, sampleRate) {
    if (!samples || samples.length < FFT_SIZE) {
      return classifySpectral(0, 0, 0, 0, 0);
    }
    const hop = FFT_SIZE >> 1;
    const nyquist = sampleRate / 2;
    const maxFreq = Math.min(16000, nyquist);
    const binHz = sampleRate / FFT_SIZE;
    const b60 = Math.max(1, Math.floor(60 / binHz));
    const b300 = Math.floor(300 / binHz);
    const b3500 = Math.floor(3500 / binHz);
    const b8000 = Math.floor(8000 / binHz);
    const bMax = Math.min((FFT_SIZE >> 1), Math.floor(maxFreq / binHz));

    const re = new Float32Array(FFT_SIZE);
    const im = new Float32Array(FFT_SIZE);
    let lowE = 0;
    let midE = 0;
    let presE = 0;
    let airE = 0;
    let totE = 0;
    let activeFrames = 0;

    // Sample up to ~600 frames evenly for very long takes so audit stays < 20ms
    const totalFrames = Math.floor((samples.length - FFT_SIZE) / hop) + 1;
    const stride = Math.max(1, Math.floor(totalFrames / 600));

    for (let f = 0; f < totalFrames; f += stride) {
      const start = f * hop;
      let sumSq = 0;
      for (let i = 0; i < FFT_SIZE; i++) {
        const s = samples[start + i];
        sumSq += s * s;
      }
      const rms = Math.sqrt(sumSq / FFT_SIZE);
      if (rms < 0.015) continue; // skip silence (< -36.5 dBFS)
      activeFrames++;

      for (let i = 0; i < FFT_SIZE; i++) {
        re[i] = samples[start + i] * HANN_WIN[i];
        im[i] = 0;
      }
      fftRadix2(re, im);

      for (let k = b60; k <= bMax; k++) {
        const p = re[k] * re[k] + im[k] * im[k];
        totE += p;
        if (k < b300) lowE += p;
        else if (k < b3500) midE += p;
        else if (k < b8000) presE += p;
        else airE += p;
      }
    }

    if (totE <= 0 || activeFrames < 2) {
      return classifySpectral(0, 0, 0, 0, activeFrames);
    }
    return classifySpectral(
      (100 * lowE) / totE,
      (100 * midE) / totE,
      (100 * (presE + airE)) / totE,
      (100 * airE) / totE,
      activeFrames
    );
  }

  class StudioAudioEngine {
    constructor() {
      this.ctx = null;
      this.stream = null;
      this.source = null;
      this.analyser = null;
      this.captureNode = null;
      this.muteGain = null;
      this.chunks = [];
      this.isRecording = false;
      this.isMeasuringNoise = false;
      this.noiseChunks = [];
      this.deviceId = "";
      this.deviceLabel = "";
      this.nativeSampleRate = TARGET_SR;
      this.rawMode = true;
      this.autoTrim = true;
      this.timeDomainBuf = null;
      this.freqBuf = null;
      this.trackSettings = {};
      this.dspFlagsActive = [];
      this.bluetoothSuspected = false;
      this.liveSpectral = classifySpectral(0, 0, 0, 0, 0);
    }

    resetLiveSpectral() {
      this.liveSpectral = classifySpectral(0, 0, 0, 0, 0);
    }

    async listMicrophones() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
      const devices = await navigator.mediaDevices.enumerateDevices();
      return devices.filter((d) => d.kind === "audioinput");
    }

    async initMic(deviceId) {
      this.closeMic();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error(
          "Acesso ao microfone indisponível neste contexto. Abra a página via HTTPS (GitHub Pages) ou localhost."
        );
      }

      const supported = navigator.mediaDevices.getSupportedConstraints
        ? navigator.mediaDevices.getSupportedConstraints()
        : {};

      const audioConstraints = {
        channelCount: { ideal: 1 },
        sampleRate: { ideal: TARGET_SR },
        echoCancellation: !this.rawMode,
        noiseSuppression: !this.rawMode,
        autoGainControl: !this.rawMode,
      };
      if (this.rawMode && supported.voiceIsolation) {
        audioConstraints.voiceIsolation = false;
      }
      if (deviceId) {
        audioConstraints.deviceId = { exact: deviceId };
      }

      this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints, video: false });
      const track = this.stream.getAudioTracks()[0];
      this.deviceLabel = track ? track.label : "Microfone padrão";
      const settings = track && track.getSettings ? track.getSettings() : {};
      this.trackSettings = settings;
      this.deviceId = settings.deviceId || deviceId || "";

      this.dspFlagsActive = [];
      if (this.rawMode) {
        ["echoCancellation", "noiseSuppression", "autoGainControl", "voiceIsolation"].forEach((k) => {
          if (settings[k] === true) this.dspFlagsActive.push(k);
        });
      }
      this.bluetoothSuspected =
        /bluetooth|hands-free|hfp|ag audio|airpods|buds|headset/i.test(this.deviceLabel) ||
        (typeof settings.sampleRate === "number" && settings.sampleRate > 0 && settings.sampleRate <= 16000);

      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: TARGET_SR });
      if (this.ctx.state === "suspended") await this.ctx.resume();
      this.nativeSampleRate = this.ctx.sampleRate;

      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = FFT_SIZE;
      this.analyser.smoothingTimeConstant = 0.25;
      this.timeDomainBuf = new Float32Array(this.analyser.fftSize);
      this.freqBuf = new Float32Array(this.analyser.frequencyBinCount);
      this.resetLiveSpectral();
      this.source.connect(this.analyser);

      this.muteGain = this.ctx.createGain();
      this.muteGain.gain.value = 0;

      // Prefer AudioWorklet; fallback cleanly to ScriptProcessorNode
      let workletLoaded = false;
      if (this.ctx.audioWorklet) {
        try {
          const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
          const url = URL.createObjectURL(blob);
          await this.ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          const node = new AudioWorkletNode(this.ctx, "pcm-capture-processor");
          node.port.onmessage = (ev) => this._onPcmChunk(ev.data);
          this.source.connect(node);
          node.connect(this.muteGain);
          this.muteGain.connect(this.ctx.destination);
          this.captureNode = node;
          workletLoaded = true;
        } catch (_) {
          workletLoaded = false;
        }
      }

      if (!workletLoaded) {
        const sp = this.ctx.createScriptProcessor(4096, 1, 1);
        sp.onaudioprocess = (ev) => {
          const data = ev.inputBuffer.getChannelData(0);
          this._onPcmChunk(new Float32Array(data));
        };
        this.source.connect(sp);
        sp.connect(this.muteGain);
        this.muteGain.connect(this.ctx.destination);
        this.captureNode = sp;
      }

      return {
        deviceId: this.deviceId,
        deviceLabel: this.deviceLabel,
        nativeSampleRate: this.nativeSampleRate,
        trackSampleRate: settings.sampleRate || this.nativeSampleRate,
        dspFlagsActive: this.dspFlagsActive,
        bluetoothSuspected: this.bluetoothSuspected,
      };
    }

    _onPcmChunk(chunk) {
      if (this.isRecording) {
        this.chunks.push(chunk);
      }
      if (this.isMeasuringNoise) {
        this.noiseChunks.push(chunk);
      }
    }

    getLiveLevel() {
      if (!this.analyser || !this.timeDomainBuf) {
        return { peakDb: -96, rmsDb: -96, samples: null, spectral: this.liveSpectral };
      }
      this.analyser.getFloatTimeDomainData(this.timeDomainBuf);
      let peak = 0;
      let sumSq = 0;
      for (let i = 0; i < this.timeDomainBuf.length; i++) {
        const v = this.timeDomainBuf[i];
        const a = Math.abs(v);
        if (a > peak) peak = a;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / this.timeDomainBuf.length);
      const peakDb = peak > 1e-6 ? 20 * Math.log10(peak) : -96;
      const rmsDb = rms > 1e-6 ? 20 * Math.log10(rms) : -96;

      // Update live spectral EMA only during active speech frames
      if (rmsDb > -38 && this.freqBuf) {
        this.analyser.getFloatFrequencyData(this.freqBuf);
        const sr = this.nativeSampleRate || TARGET_SR;
        const binHz = sr / this.analyser.fftSize;
        const maxFreq = Math.min(16000, sr / 2);
        const b60 = Math.max(1, Math.floor(60 / binHz));
        const b300 = Math.floor(300 / binHz);
        const b3500 = Math.floor(3500 / binHz);
        const b8000 = Math.floor(8000 / binHz);
        const bMax = Math.min(this.freqBuf.length - 1, Math.floor(maxFreq / binHz));

        let lowE = 0;
        let midE = 0;
        let presE = 0;
        let airE = 0;
        let totE = 0;
        for (let k = b60; k <= bMax; k++) {
          const db = this.freqBuf[k];
          if (!Number.isFinite(db) || db < -140) continue;
          const p = Math.pow(10, db / 10);
          totE += p;
          if (k < b300) lowE += p;
          else if (k < b3500) midE += p;
          else if (k < b8000) presE += p;
          else airE += p;
        }
        if (totE > 0) {
          const curLow = (100 * lowE) / totE;
          const curMid = (100 * midE) / totE;
          const curHi = (100 * (presE + airE)) / totE;
          const curAir = (100 * airE) / totE;
          const frames = (this.liveSpectral.activeFrames || 0) + 1;
          const alpha = frames <= 6 ? 0.45 : 0.14;
          const lowPct = frames === 1 ? curLow : this.liveSpectral.lowPct * (1 - alpha) + curLow * alpha;
          const midPct = frames === 1 ? curMid : this.liveSpectral.midPct * (1 - alpha) + curMid * alpha;
          const hiPct = frames === 1 ? curHi : this.liveSpectral.hiPct * (1 - alpha) + curHi * alpha;
          const air8kPct = frames === 1 ? curAir : this.liveSpectral.air8kPct * (1 - alpha) + curAir * alpha;
          this.liveSpectral = classifySpectral(lowPct, midPct, hiPct, air8kPct, frames);
        }
      }

      return {
        peakDb,
        rmsDb,
        samples: this.timeDomainBuf,
        spectral: this.liveSpectral,
      };
    }

    startRecording() {
      if (!this.ctx || !this.stream) {
        throw new Error("Microfone ainda não inicializado.");
      }
      if (this.ctx.state === "suspended") this.ctx.resume();
      this.chunks = [];
      this.resetLiveSpectral();
      this.isRecording = true;
    }

    stopRecording() {
      this.isRecording = false;
      const total = this.chunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Float32Array(total);
      let offset = 0;
      for (const c of this.chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      this.chunks = [];

      const resampled = resampleLinear(merged, this.nativeSampleRate, TARGET_SR);
      const finalSamples = this.autoTrim ? trimLeadTrail(resampled, TARGET_SR) : resampled;
      const metrics = computeMetrics(finalSamples, TARGET_SR);
      const spectral = computeSpectralAudit(finalSamples, TARGET_SR);
      const wavBlob = encodeWav16Mono(finalSamples, TARGET_SR);

      return {
        wavBlob,
        sampleRate: TARGET_SR,
        ...metrics,
        spectral,
      };
    }

    async measureRoomNoise(durationMs = 2800) {
      if (!this.ctx || !this.stream) throw new Error("Microfone não conectado.");
      if (this.ctx.state === "suspended") await this.ctx.resume();
      this.noiseChunks = [];
      this.isMeasuringNoise = true;
      await new Promise((r) => setTimeout(r, durationMs));
      this.isMeasuringNoise = false;

      const total = this.noiseChunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Float32Array(total);
      let off = 0;
      for (const c of this.noiseChunks) {
        merged.set(c, off);
        off += c.length;
      }
      this.noiseChunks = [];
      const m = computeMetrics(merged, this.nativeSampleRate);
      let grade = "good";
      let verdict = "Ambiente bom para clonagem";
      if (m.rmsDb <= -54) {
        grade = "excellent";
        verdict = "Excelente · Estúdio limpo";
      } else if (m.rmsDb > -44) {
        grade = "noisy";
        verdict = "Ruído alto · Desligue ventilador/AC ou aproxime o mic";
      }
      return { rmsDb: m.rmsDb, peakDb: m.peakDb, grade, verdict };
    }

    closeMic() {
      this.isRecording = false;
      this.isMeasuringNoise = false;
      if (this.captureNode) {
        try { this.captureNode.disconnect(); } catch (_) {}
        this.captureNode = null;
      }
      if (this.muteGain) {
        try { this.muteGain.disconnect(); } catch (_) {}
        this.muteGain = null;
      }
      if (this.source) {
        try { this.source.disconnect(); } catch (_) {}
        this.source = null;
      }
      if (this.stream) {
        this.stream.getTracks().forEach((t) => t.stop());
        this.stream = null;
      }
      if (this.ctx) {
        try { this.ctx.close(); } catch (_) {}
        this.ctx = null;
      }
      this.analyser = null;
      this.freqBuf = null;
      this.resetLiveSpectral();
    }

    async decodeAudioFile(file, autoTrim = true) {
      const arrayBuffer = await file.arrayBuffer();
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      const decodeCtx = new AudioCtx();
      try {
        const audioBuf = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
        const len = audioBuf.length;
        const nCh = audioBuf.numberOfChannels;
        const mono = new Float32Array(len);
        if (nCh === 1) {
          mono.set(audioBuf.getChannelData(0));
        } else {
          for (let ch = 0; ch < nCh; ch++) {
            const data = audioBuf.getChannelData(ch);
            for (let i = 0; i < len; i++) mono[i] += data[i] / nCh;
          }
        }
        const resampled = resampleLinear(mono, audioBuf.sampleRate, TARGET_SR);
        const finalSamples = autoTrim ? trimLeadTrail(resampled, TARGET_SR) : resampled;
        const metrics = computeMetrics(finalSamples, TARGET_SR);
        const spectral = computeSpectralAudit(finalSamples, TARGET_SR);
        const wavBlob = encodeWav16Mono(finalSamples, TARGET_SR);
        return {
          wavBlob,
          sampleRate: TARGET_SR,
          sourceSampleRate: audioBuf.sampleRate,
          sourceName: file.name,
          ...metrics,
          spectral,
        };
      } finally {
        try { await decodeCtx.close(); } catch (_) {}
      }
    }
  }

  StudioAudioEngine.isMobileBrowser = function isMobileBrowser() {
    const ua = (navigator.userAgent || "").toLowerCase();
    return /android|iphone|ipad|ipod|mobile/.test(ua);
  };
  StudioAudioEngine.computeSpectralAudit = computeSpectralAudit;
  StudioAudioEngine.encodeWav16Mono = encodeWav16Mono;
  global.StudioAudioEngine = StudioAudioEngine;
})(window);
