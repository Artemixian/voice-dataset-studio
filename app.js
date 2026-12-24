(function () {
  const storage = new window.VoiceStudioStorage();
  const engine = new window.StudioAudioEngine();

  let projects = [];
  let currentProject = null;
  let flatLines = [];
  let currentIndex = 0;
  let takesByLineId = new Map();
  let micReady = false;
  let rafId = null;
  let recStartTime = 0;
  let recPeakClip = false;
  let playbackAudio = null;
  let playbackUrl = null;
  let toastTimer = null;

  const els = {
    projectSelect: document.getElementById("projectSelect"),
    newProjectBtn: document.getElementById("newProjectBtn"),
    deleteProjectBtn: document.getElementById("deleteProjectBtn"),
    themeToggleBtn: document.getElementById("themeToggleBtn"),
    connectMicBtn: document.getElementById("connectMicBtn"),
    micSelect: document.getElementById("micSelect"),
    noiseCheckBtn: document.getElementById("noiseCheckBtn"),
    rawModeToggle: document.getElementById("rawModeToggle"),
    autoTrimToggle: document.getElementById("autoTrimToggle"),
    noiseStatus: document.getElementById("noiseStatus"),
    mobileGuardBanner: document.getElementById("mobileGuardBanner"),
    progressSummary: document.getElementById("progressSummary"),
    etaSummary: document.getElementById("etaSummary"),
    progressFill: document.getElementById("progressFill"),
    moduleTabs: document.getElementById("moduleTabs"),
    lineNum: document.getElementById("lineNum"),
    lineMod: document.getElementById("lineMod"),
    anchorTag: document.getElementById("anchorTag"),
    lineEstimate: document.getElementById("lineEstimate"),
    fontRange: document.getElementById("fontRange"),
    toneText: document.getElementById("toneText"),
    scriptText: document.getElementById("scriptText"),
    nextLineText: document.getElementById("nextLineText"),
    meterLabel: document.getElementById("meterLabel"),
    meterFill: document.getElementById("meterFill"),
    meterDb: document.getElementById("meterDb"),
    clipBadge: document.getElementById("clipBadge"),
    clarityBadge: document.getElementById("clarityBadge"),
    bassBadge: document.getElementById("bassBadge"),
    durationBadge: document.getElementById("durationBadge"),
    waveCanvas: document.getElementById("waveCanvas"),
    takeStatus: document.getElementById("takeStatus"),
    importTakeInput: document.getElementById("importTakeInput"),
    importTakeBtn: document.getElementById("importTakeBtn"),
    downloadWavBtn: document.getElementById("downloadWavBtn"),
    recordBtn: document.getElementById("recordBtn"),
    recordBtnLabel: document.getElementById("recordBtnLabel"),
    playBtn: document.getElementById("playBtn"),
    deleteTakeBtn: document.getElementById("deleteTakeBtn"),
    prevBtn: document.getElementById("prevBtn"),
    nextBtn: document.getElementById("nextBtn"),
    gridHeading: document.getElementById("gridHeading"),
    exportModuleBtn: document.getElementById("exportModuleBtn"),
    exportAllBtn: document.getElementById("exportAllBtn"),
    lineGrid: document.getElementById("lineGrid"),
    projectModal: document.getElementById("projectModal"),
    closeModalBtn: document.getElementById("closeModalBtn"),
    cancelModalBtn: document.getElementById("cancelModalBtn"),
    saveProjectBtn: document.getElementById("saveProjectBtn"),
    newProjName: document.getElementById("newProjName"),
    newProjFile: document.getElementById("newProjFile"),
    newProjText: document.getElementById("newProjText"),
    toast: document.getElementById("toast"),
  };

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 3400);
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function sanitizeFilename(str) {
    return String(str || "dataset")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "dataset";
  }

  function flattenProject(project) {
    const out = [];
    (project.modules || []).forEach((mod, modIdx) => {
      (mod.lines || []).forEach((line) => {
        out.push({
          id: String(line.id),
          text: String(line.text),
          anchor: line.anchor_label || line.anchor || "",
          minSec: typeof line.min_sec === "number" ? line.min_sec : 2.2,
          targetMinSec: typeof line.target_min_sec === "number" ? line.target_min_sec : null,
          targetMaxSec: typeof line.target_max_sec === "number" ? line.target_max_sec : null,
          maxSec: typeof line.max_sec === "number" ? line.max_sec : null,
          modIdx,
          modId: mod.id || `M${modIdx + 1}`,
          modName: mod.name || `Módulo ${modIdx + 1}`,
          tone: mod.tone || "Tom natural e limpo, mantendo distância fixa do microfone.",
        });
      });
    });
    return out;
  }

  function stopPlayback() {
    if (playbackAudio) {
      playbackAudio.pause();
      playbackAudio = null;
    }
    if (playbackUrl) {
      URL.revokeObjectURL(playbackUrl);
      playbackUrl = null;
    }
    els.playBtn.textContent = "▶ Ouvir (P)";
  }

  function getCssVar(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  function renderSpectralBadges(spectral) {
    if (!els.clarityBadge || !els.bassBadge) return;
    if (!spectral || spectral.grade === "silent" || spectral.grade === "idle" || !spectral.activeFrames) {
      els.clarityBadge.className = "spec-pill mono";
      els.clarityBadge.textContent = "Agudos >8k: fale para medir";
      els.bassBadge.className = "spec-pill mono";
      els.bassBadge.textContent = "Graves <300Hz: —";
      return;
    }
    const airTxt = `${spectral.air8kPct.toFixed(2)}%`;
    const hiTxt = `${spectral.hiPct.toFixed(1)}%`;
    if (spectral.grade === "muffled") {
      els.clarityBadge.className = "spec-pill mono warn";
      els.clarityBadge.textContent = `Agudos >8k: ${airTxt} (hi ${hiTxt}) · ⚠ Abafado/Telefonia — use PC ou Gravador nativo + Importar`;
    } else if (spectral.grade === "studio") {
      els.clarityBadge.className = "spec-pill mono ok";
      els.clarityBadge.textContent = `Agudos >8k: ${airTxt} (hi ${hiTxt}) · ✓ Estúdio Aberto`;
    } else {
      els.clarityBadge.className = "spec-pill mono ok";
      els.clarityBadge.textContent = `Agudos >8k: ${airTxt} (hi ${hiTxt}) · OK`;
    }

    if (spectral.lowPct > 78) {
      els.bassBadge.className = "spec-pill mono err";
      els.bassBadge.textContent = `Graves <300Hz: ${spectral.lowPct.toFixed(0)}% · ⚠ Suspeita filtro telefonia / muito perto`;
    } else if (spectral.lowPct > 72) {
      els.bassBadge.className = "spec-pill mono warn";
      els.bassBadge.textContent = `Graves <300Hz: ${spectral.lowPct.toFixed(0)}% · ⚠ Afaste 1 palmo`;
    } else {
      els.bassBadge.className = "spec-pill mono ok";
      els.bassBadge.textContent = `Graves <300Hz: ${spectral.lowPct.toFixed(0)}% · Equilibrado`;
    }
  }

  function renderDurationBadge(item, sec, isRec) {
    if (!els.durationBadge) return;
    if (!item || (!item.maxSec && !item.targetMaxSec)) {
      els.durationBadge.className = "spec-pill mono hidden";
      return;
    }
    const maxTxt = item.maxSec ? `máx ${item.maxSec}s` : "";
    const targetTxt = item.targetMinSec && item.targetMaxSec
      ? `Alvo ${item.targetMinSec}–${item.targetMaxSec}s`
      : maxTxt;

    if (sec === null || sec === undefined) {
      els.durationBadge.className = "spec-pill mono";
      els.durationBadge.textContent = item.maxSec ? `${targetTxt} · Teto ${item.maxSec}s` : targetTxt;
      return;
    }

    const prefix = isRec ? "REC " : "";
    if (item.maxSec && sec > item.maxSec) {
      els.durationBadge.className = "spec-pill mono err";
      els.durationBadge.textContent = `${prefix}${sec.toFixed(1)}s / ${item.maxSec}s · ⚠ PASSOU DO LIMITE`;
    } else if (item.maxSec && sec >= item.maxSec - 1.5) {
      els.durationBadge.className = "spec-pill mono warn";
      els.durationBadge.textContent = `${prefix}${sec.toFixed(1)}s / ${item.maxSec}s · Finalize agora!`;
    } else if (item.targetMinSec && sec >= item.targetMinSec && (!item.targetMaxSec || sec <= item.targetMaxSec)) {
      els.durationBadge.className = "spec-pill mono ok";
      els.durationBadge.textContent = `${prefix}${sec.toFixed(1)}s · ✓ Zona ideal (${item.targetMinSec}–${item.targetMaxSec}s)`;
    } else if (!isRec && item.minSec && sec < item.minSec) {
      els.durationBadge.className = "spec-pill mono warn";
      els.durationBadge.textContent = `${sec.toFixed(1)}s · Curto (mín ${item.minSec}s)`;
    } else {
      els.durationBadge.className = "spec-pill mono";
      els.durationBadge.textContent = item.maxSec
        ? `${prefix}${sec.toFixed(1)}s / ${item.maxSec}s (${targetTxt})`
        : `${prefix}${sec.toFixed(1)}s`;
    }
  }

  function drawStoredWaveform(waveform, progressRatio) {
    const canvas = els.waveCanvas;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Center line
    ctx.strokeStyle = getCssVar("--border") || "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (!waveform || !waveform.length) return;

    const barW = w / waveform.length;
    const activeColor = getCssVar("--ok") || "#10b981";
    const idleColor = getCssVar("--ink-muted") || "#9398a3";
    const playX = typeof progressRatio === "number" ? progressRatio * w : -1;

    for (let i = 0; i < waveform.length; i++) {
      const amp = Math.min(1, waveform[i] * 1.15);
      const bh = Math.max(3, amp * (h - 14));
      const x = i * barW + 1;
      const y = (h - bh) / 2;
      ctx.fillStyle = playX >= 0 ? (x <= playX ? activeColor : idleColor) : activeColor;
      ctx.fillRect(x, y, Math.max(2, barW - 2), bh);
    }
  }

  function drawLiveScope(samples, isRec) {
    const canvas = els.waveCanvas;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = getCssVar("--border") || "rgba(255,255,255,0.1)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (!samples) return;
    ctx.strokeStyle = isRec ? (getCssVar("--rec") || "#dc2626") : (getCssVar("--ok") || "#10b981");
    ctx.lineWidth = 2;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(samples.length / w));
    for (let x = 0; x < w; x++) {
      const s = samples[Math.min(samples.length - 1, x * step)] || 0;
      const y = h / 2 - s * (h * 0.44);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  function updateMeterLoop() {
    if (!micReady) return;
    const { peakDb, samples, spectral } = engine.getLiveLevel();
    const clamped = Math.max(-60, Math.min(0, peakDb));
    const pct = ((clamped + 60) / 60) * 100;
    els.meterFill.style.width = `${pct.toFixed(1)}%`;

    if (peakDb >= -1.0) {
      els.meterFill.style.background = "var(--rec)";
      if (engine.isRecording) recPeakClip = true;
      els.clipBadge.classList.add("hot");
    } else if (peakDb >= -6.0) {
      els.meterFill.style.background = "var(--warn)";
    } else {
      els.meterFill.style.background = "var(--ok)";
    }

    els.meterDb.textContent = peakDb <= -60 ? "-∞ dB" : `${peakDb.toFixed(1)} dB`;

    const cur = flatLines[currentIndex];
    if (engine.isRecording) {
      const elapsed = (performance.now() - recStartTime) / 1000;
      els.meterLabel.textContent = `REC ${elapsed.toFixed(1)}s`;
      renderSpectralBadges(spectral);
      renderDurationBadge(cur, elapsed, true);
      drawLiveScope(samples, true);
    } else {
      els.meterLabel.textContent = "ENTRADA";
      const existing = cur ? takesByLineId.get(cur.id) : null;
      if (!existing && !playbackAudio) {
        renderSpectralBadges(spectral);
        drawLiveScope(samples, false);
      }
    }

    rafId = requestAnimationFrame(updateMeterLoop);
  }

  async function refreshMicDevices() {
    const devices = await engine.listMicrophones();
    els.micSelect.innerHTML = "";
    if (!devices.length) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "Nenhum microfone encontrado";
      els.micSelect.appendChild(opt);
      els.micSelect.disabled = true;
      return;
    }
    devices.forEach((d, i) => {
      const opt = document.createElement("option");
      opt.value = d.deviceId;
      opt.textContent = d.label || `Microfone ${i + 1}`;
      if (d.deviceId === engine.deviceId) opt.selected = true;
      els.micSelect.appendChild(opt);
    });
    els.micSelect.disabled = false;
  }

  async function connectMicrophone(deviceId) {
    try {
      els.connectMicBtn.disabled = true;
      els.connectMicBtn.textContent = "Conectando...";
      engine.rawMode = els.rawModeToggle.checked;
      engine.autoTrim = els.autoTrimToggle.checked;
      const info = await engine.initMic(deviceId);
      micReady = true;
      await refreshMicDevices();
      els.connectMicBtn.textContent = "Microfone Ativo";
      els.connectMicBtn.classList.remove("btn-primary");
      els.connectMicBtn.disabled = false;
      els.noiseCheckBtn.disabled = false;

      const srLabel = `${(info.trackSampleRate / 1000).toFixed(1)}kHz → WAV 48kHz Mono`;
      if (info.bluetoothSuspected) {
        els.noiseStatus.className = "status-pill mono warn";
        els.noiseStatus.textContent = `⚠ Bluetooth/HFP (${srLabel}) · Pode cortar agudos >8kHz`;
      } else if (info.dspFlagsActive && info.dspFlagsActive.length) {
        els.noiseStatus.className = "status-pill mono warn";
        els.noiseStatus.textContent = `⚠ Filtro ativo no navegador (${info.dspFlagsActive.join(", ")}) · ${srLabel}`;
      } else {
        els.noiseStatus.className = "status-pill mono ok";
        els.noiseStatus.textContent = `Pronto · Cru OFF-DSP · ${srLabel}`;
      }

      if (rafId) cancelAnimationFrame(rafId);
      updateMeterLoop();
      showToast("Microfone pronto — fale 2 segundos para checar Agudos >8k!");
    } catch (err) {
      micReady = false;
      els.connectMicBtn.disabled = false;
      els.connectMicBtn.textContent = "Ativar Microfone";
      els.noiseStatus.className = "status-pill mono err";
      els.noiseStatus.textContent = err.message || "Permissão de microfone negada";
      showToast("Erro ao ativar microfone");
    }
  }

  function renderProjectSelector() {
    els.projectSelect.innerHTML = "";
    projects.forEach((p) => {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = p.name;
      if (currentProject && p.id === currentProject.id) opt.selected = true;
      els.projectSelect.appendChild(opt);
    });
    els.deleteProjectBtn.style.display = currentProject && !currentProject.builtin ? "inline-flex" : "none";
  }

  function getTakeIssues(item, take) {
    const issues = [];
    if (take.clipped) issues.push("CLIPADO — regrave mais baixo");
    else if (take.peakDb < -24) issues.push("volume baixo");
    if (item.maxSec && take.duration > item.maxSec) {
      issues.push(`PASSOU DE ${item.maxSec}s (limite Gemini = 60s)`);
    } else if (take.duration < (item.minSec || 2.2)) {
      issues.push(`curto (<${item.minSec || 2.2}s)`);
    }
    if (take.spectral && take.spectral.grade === "muffled") {
      issues.push("agudos >8k abafados (filtro telefonia/Bluetooth)");
    } else if (take.spectral && take.spectral.lowPct > 78) {
      issues.push("suspeita filtro telefonia (<300Hz >78%) — tente Gravador nativo + Importar");
    } else if (take.spectral && take.spectral.lowPct > 72) {
      issues.push("grave alto — afaste 1 palmo");
    }
    return issues;
  }

  function renderUI() {
    if (!currentProject || !flatLines.length) return;
    currentIndex = Math.max(0, Math.min(flatLines.length - 1, currentIndex));
    const item = flatLines[currentIndex];
    const mod = currentProject.modules[item.modIdx];
    const take = takesByLineId.get(item.id);

    // Overall progress
    let totalTakes = 0;
    let totalDur = 0;
    flatLines.forEach((l) => {
      const t = takesByLineId.get(l.id);
      if (t) {
        totalTakes++;
        totalDur += Number(t.duration || 0);
      }
    });
    const pct = Math.round((totalTakes / flatLines.length) * 100);
    els.progressFill.style.width = `${pct}%`;
    els.progressSummary.textContent = `${totalTakes} de ${flatLines.length} gravadas (${pct}%) · ${formatDuration(totalDur)} líquidos`;
    els.etaSummary.textContent = `Fala ${currentIndex + 1} / ${flatLines.length}`;

    // Module tabs
    els.moduleTabs.innerHTML = "";
    currentProject.modules.forEach((m, mi) => {
      const mCount = m.lines.filter((l) => takesByLineId.has(String(l.id))).length;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mod-tab ${mi === item.modIdx ? "active" : ""}`;
      btn.textContent = `${m.id || `M${mi + 1}`} (${mCount}/${m.lines.length})`;
      btn.addEventListener("click", () => {
        if (engine.isRecording) return;
        stopPlayback();
        const idx = flatLines.findIndex((x) => x.modIdx === mi);
        if (idx >= 0) {
          currentIndex = idx;
          saveCursor();
          renderUI();
        }
      });
      els.moduleTabs.appendChild(btn);
    });

    // Line info
    els.lineNum.textContent = `#${item.id}`;
    els.lineMod.textContent = `${item.modId} · ${item.modName}`;
    if (item.anchor) {
      els.anchorTag.textContent = item.anchor;
      els.anchorTag.classList.remove("hidden");
    } else {
      els.anchorTag.classList.add("hidden");
    }

    const words = item.text.trim().split(/\s+/).length;
    const estSec = Math.max(2, Math.round((words / 162) * 60));
    els.lineEstimate.textContent = item.targetMinSec && item.targetMaxSec
      ? `${words} palavras · alvo ${item.targetMinSec}–${item.targetMaxSec}s`
      : `${words} palavras · ~${estSec}s`;
    els.toneText.textContent = item.tone;
    els.scriptText.textContent = item.text;
    els.scriptText.classList.toggle("long-script", words > 85);

    const nextItem = flatLines[currentIndex + 1];
    els.nextLineText.textContent = nextItem
      ? `#${nextItem.id} — ${nextItem.text}`
      : "Última fala do roteiro! Quando terminar, clique em Baixar ZIP Completo.";

    // Take status & waveform
    els.clipBadge.classList.toggle("hot", Boolean(take && take.clipped));
    if (take) {
      const issues = getTakeIssues(item, take);
      const verdict = issues.length ? `⚠ ${issues.join(" · ")}` : "✓ Qualidade Estúdio OK";
      els.takeStatus.textContent = `Take salvo · ${take.duration.toFixed(1)}s · 48 kHz Mono · Pico ${take.peakDb.toFixed(1)} dB · ${verdict}`;
      els.playBtn.disabled = false;
      els.deleteTakeBtn.disabled = false;
      els.downloadWavBtn.disabled = false;
      renderSpectralBadges(take.spectral);
      renderDurationBadge(item, take.duration, false);
      if (!engine.isRecording) {
        drawStoredWaveform(take.waveform, null);
      }
    } else {
      els.takeStatus.textContent = "Nenhum take gravado para esta fala ainda.";
      els.playBtn.disabled = true;
      els.deleteTakeBtn.disabled = true;
      els.downloadWavBtn.disabled = true;
      renderDurationBadge(item, null, false);
      if (!engine.isRecording && !micReady) {
        renderSpectralBadges(null);
        drawStoredWaveform([], null);
      }
    }

    els.prevBtn.disabled = currentIndex === 0 || engine.isRecording;
    els.nextBtn.disabled = currentIndex >= flatLines.length - 1 || engine.isRecording;

    // Grid of current module
    const modTakesCount = mod.lines.filter((l) => takesByLineId.has(String(l.id))).length;
    els.gridHeading.textContent = `${item.modId} · ${mod.name} (${modTakesCount}/${mod.lines.length} gravadas)`;
    els.exportModuleBtn.disabled = modTakesCount === 0;
    els.exportModuleBtn.textContent = `Baixar ZIP ${item.modId} (${modTakesCount})`;
    els.exportAllBtn.disabled = totalTakes === 0;
    els.exportAllBtn.textContent = `Baixar ZIP Completo (${totalTakes})`;

    els.lineGrid.innerHTML = "";
    mod.lines.forEach((l) => {
      const lid = String(l.id);
      const t = takesByLineId.get(lid);
      const gIdx = flatLines.findIndex((x) => x.id === lid);
      const flatItem = flatLines[gIdx];
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "grid-tile mono";
      if (gIdx === currentIndex) tile.classList.add("active");
      else if (t && getTakeIssues(flatItem, t).length > 0) tile.classList.add("warn");
      else if (t) tile.classList.add("done");
      tile.textContent = lid;
      tile.addEventListener("click", () => {
        if (engine.isRecording) return;
        stopPlayback();
        currentIndex = gIdx;
        saveCursor();
        renderUI();
      });
      els.lineGrid.appendChild(tile);
    });
  }

  function saveCursor() {
    if (!currentProject) return;
    try {
      localStorage.setItem(`vds_cursor_${currentProject.id}`, String(currentIndex));
      localStorage.setItem("vds_last_project", currentProject.id);
    } catch (_) {}
  }

  async function loadProject(projectId) {
    stopPlayback();
    currentProject = projects.find((p) => p.id === projectId) || projects[0];
    if (!currentProject) return;
    flatLines = flattenProject(currentProject);
    const takes = await storage.listTakes(currentProject.id);
    takesByLineId = new Map(takes.map((t) => [String(t.lineId), t]));

    let savedIdx = 0;
    try {
      savedIdx = Number(localStorage.getItem(`vds_cursor_${currentProject.id}`) || 0);
    } catch (_) {}
    currentIndex = Math.max(0, Math.min(flatLines.length - 1, savedIdx));
    renderProjectSelector();
    renderUI();
  }

  async function toggleRecord() {
    if (!micReady) {
      await connectMicrophone(els.micSelect.value || undefined);
      if (!micReady) return;
    }

    if (!engine.isRecording) {
      stopPlayback();
      recPeakClip = false;
      els.clipBadge.classList.remove("hot");
      engine.autoTrim = els.autoTrimToggle.checked;
      engine.startRecording();
      recStartTime = performance.now();
      els.recordBtn.classList.add("recording");
      els.recordBtnLabel.textContent = "Parar & Salvar (Espaço)";
      els.prevBtn.disabled = true;
      els.nextBtn.disabled = true;
      els.playBtn.disabled = true;
      els.deleteTakeBtn.disabled = true;
    } else {
      const result = engine.stopRecording();
      els.recordBtn.classList.remove("recording");
      els.recordBtnLabel.textContent = "Gravar (Espaço)";
      const item = flatLines[currentIndex];
      const record = {
        wavBlob: result.wavBlob,
        sampleRate: result.sampleRate,
        duration: result.duration,
        peakDb: result.peakDb,
        rmsDb: result.rmsDb,
        clipped: result.clipped || recPeakClip,
        waveform: result.waveform,
        spectral: result.spectral,
        text: item.text,
        moduleId: item.modId,
        anchor: item.anchor || "",
      };
      await storage.saveTake(currentProject.id, item.id, record);
      takesByLineId.set(item.id, { ...record, lineId: item.id, projectId: currentProject.id });
      renderUI();
      const issues = getTakeIssues(item, record);
      showToast(
        issues.length
          ? `Fala #${item.id} salva com alerta: ${issues[0]}`
          : `Fala #${item.id} salva (${record.duration.toFixed(1)}s · 48 kHz · Estúdio OK)`
      );
    }
  }

  function playCurrentTake() {
    const item = flatLines[currentIndex];
    const take = takesByLineId.get(item.id);
    if (!take || !take.wavBlob) return;

    if (playbackAudio) {
      stopPlayback();
      drawStoredWaveform(take.waveform, null);
      return;
    }

    playbackUrl = URL.createObjectURL(take.wavBlob);
    playbackAudio = new Audio(playbackUrl);
    els.playBtn.textContent = "■ Parar (P)";

    const tick = () => {
      if (!playbackAudio) return;
      const ratio = playbackAudio.duration ? playbackAudio.currentTime / playbackAudio.duration : 0;
      drawStoredWaveform(take.waveform, ratio);
      if (!playbackAudio.paused && !playbackAudio.ended) {
        requestAnimationFrame(tick);
      }
    };

    playbackAudio.onended = () => {
      stopPlayback();
      drawStoredWaveform(take.waveform, null);
    };
    playbackAudio.play();
    requestAnimationFrame(tick);
  }

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function exportZip(moduleOnly) {
    const item = flatLines[currentIndex];
    const mod = currentProject.modules[item.modIdx];
    const allowedIds = moduleOnly ? new Set(mod.lines.map((l) => String(l.id))) : null;
    const selected = [];
    flatLines.forEach((l) => {
      const t = takesByLineId.get(l.id);
      if (t && (!allowedIds || allowedIds.has(l.id))) {
        selected.push(t);
      }
    });
    if (!selected.length) return;

    showToast(`Empacotando ${selected.length} WAVs em ZIP...`);
    const scopeLabel = moduleOnly ? item.modId : "completo";
    const zipBlob = await window.VoiceZipExporter.buildDatasetZip({
      project: currentProject,
      takes: selected,
      scopeLabel,
      deviceLabel: engine.deviceLabel,
    });
    const fname = `${sanitizeFilename(currentProject.id)}_${scopeLabel}_${selected.length}clips.zip`;
    triggerDownload(zipBlob, fname);
    showToast(`ZIP exportado: ${fname}`);
  }

  function parseImportedScript(name, rawText) {
    const trimmed = rawText.trim();
    if (!trimmed) throw new Error("Cole pelo menos uma fala ou importe um arquivo.");

    // Try JSON format first
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed.modules) && parsed.modules.length) {
        return {
          id: `proj-${Date.now()}`,
          name: name || parsed.name || "Projeto Importado",
          language: parsed.language || "pt-BR",
          builtin: false,
          modules: parsed.modules,
        };
      }
      if (Array.isArray(parsed)) {
        const lines = parsed.map((row, idx) => ({
          id: String(row.id || idx + 1).padStart(3, "0"),
          text: typeof row === "string" ? row : String(row.text || ""),
          anchor_label: row.anchor_label || row.anchor || "",
        })).filter((r) => r.text.trim());
        return {
          id: `proj-${Date.now()}`,
          name: name || "Projeto Importado",
          language: "pt-BR",
          builtin: false,
          modules: [{ id: "M1", name: "Roteiro Importado", tone: "Tom natural e limpo.", lines }],
        };
      }
    }

    // Plain text / Markdown lines
    const modules = [];
    let currentMod = { id: "M1", name: "Módulo 1", tone: "Tom natural e limpo.", lines: [] };
    let globalCounter = 1;
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith("#")) {
        if (currentMod.lines.length) modules.push(currentMod);
        const modNum = modules.length + 1;
        currentMod = {
          id: `M${modNum}`,
          name: line.replace(/^#+\s*/, "").trim() || `Módulo ${modNum}`,
          tone: "Tom natural e consistente para este módulo.",
          lines: [],
        };
      } else {
        const clean = line.replace(/^[-*]\s*/, "").replace(/^\d+[.)]\s*/, "").trim();
        if (!clean) continue;
        currentMod.lines.push({
          id: String(globalCounter++).padStart(3, "0"),
          text: clean,
        });
      }
    }
    if (currentMod.lines.length) modules.push(currentMod);
    if (!modules.length) throw new Error("Nenhuma fala válida encontrada no texto.");

    return {
      id: `proj-${Date.now()}`,
      name: name || "Novo Roteiro",
      language: "pt-BR",
      builtin: false,
      modules,
    };
  }

  // Event wiring
  els.connectMicBtn.addEventListener("click", () => connectMicrophone(els.micSelect.value || undefined));
  els.micSelect.addEventListener("change", () => {
    if (micReady) connectMicrophone(els.micSelect.value);
  });
  els.rawModeToggle.addEventListener("change", () => {
    engine.rawMode = els.rawModeToggle.checked;
    if (micReady) connectMicrophone(els.micSelect.value || undefined);
  });
  els.autoTrimToggle.addEventListener("change", () => {
    engine.autoTrim = els.autoTrimToggle.checked;
  });

  els.noiseCheckBtn.addEventListener("click", async () => {
    if (!micReady || engine.isRecording) return;
    els.noiseCheckBtn.disabled = true;
    els.noiseStatus.className = "status-pill mono";
    els.noiseStatus.textContent = "Fique em silêncio por 3 segundos...";
    try {
      const res = await engine.measureRoomNoise(2800);
      els.noiseStatus.className = `status-pill mono ${res.grade === "noisy" ? "warn" : "ok"}`;
      els.noiseStatus.textContent = `Ruído ${res.rmsDb.toFixed(1)} dB · ${res.verdict}`;
    } catch (e) {
      els.noiseStatus.className = "status-pill mono err";
      els.noiseStatus.textContent = "Falha ao medir ruído";
    } finally {
      els.noiseCheckBtn.disabled = false;
    }
  });

  els.recordBtn.addEventListener("click", toggleRecord);
  els.playBtn.addEventListener("click", playCurrentTake);
  els.deleteTakeBtn.addEventListener("click", async () => {
    if (engine.isRecording) return;
    stopPlayback();
    const item = flatLines[currentIndex];
    await storage.deleteTake(currentProject.id, item.id);
    takesByLineId.delete(item.id);
    renderUI();
    showToast(`Take #${item.id} removido — pronto para regravar`);
  });

  els.downloadWavBtn.addEventListener("click", () => {
    const item = flatLines[currentIndex];
    const take = takesByLineId.get(item.id);
    if (!take) return;
    triggerDownload(take.wavBlob, `${item.id}.wav`);
  });

  if (els.importTakeBtn && els.importTakeInput) {
    els.importTakeBtn.addEventListener("click", () => {
      if (engine.isRecording) return;
      els.importTakeInput.value = "";
      els.importTakeInput.click();
    });

    els.importTakeInput.addEventListener("change", async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file || engine.isRecording) return;
      stopPlayback();
      els.importTakeBtn.disabled = true;
      els.importTakeBtn.textContent = "Auditando...";
      try {
        const result = await engine.decodeAudioFile(file, els.autoTrimToggle.checked);
        const item = flatLines[currentIndex];
        const record = {
          wavBlob: result.wavBlob,
          sampleRate: result.sampleRate,
          duration: result.duration,
          peakDb: result.peakDb,
          rmsDb: result.rmsDb,
          clipped: result.clipped,
          waveform: result.waveform,
          spectral: result.spectral,
          sourceName: result.sourceName,
          text: item.text,
          moduleId: item.modId,
          anchor: item.anchor || "",
        };
        await storage.saveTake(currentProject.id, item.id, record);
        takesByLineId.set(item.id, { ...record, lineId: item.id, projectId: currentProject.id });
        renderUI();
        const issues = getTakeIssues(item, record);
        showToast(
          issues.length
            ? `Importado #${item.id} com alerta: ${issues[0]}`
            : `Importado #${item.id} (${record.duration.toFixed(1)}s · 48 kHz · ✓ Estúdio OK)`
        );
      } catch (err) {
        showToast(`Falha ao decodificar áudio: ${err.message || "formato não suportado"}`);
      } finally {
        els.importTakeBtn.disabled = false;
        els.importTakeBtn.textContent = "Importar Áudio";
      }
    });
  }

  els.prevBtn.addEventListener("click", () => {
    if (engine.isRecording || currentIndex <= 0) return;
    stopPlayback();
    currentIndex--;
    saveCursor();
    renderUI();
  });

  els.nextBtn.addEventListener("click", () => {
    if (engine.isRecording || currentIndex >= flatLines.length - 1) return;
    stopPlayback();
    currentIndex++;
    saveCursor();
    renderUI();
  });

  els.fontRange.addEventListener("input", () => {
    document.documentElement.style.setProperty("--script-font", `${els.fontRange.value}px`);
    try { localStorage.setItem("vds_font", els.fontRange.value); } catch (_) {}
  });

  els.exportModuleBtn.addEventListener("click", () => exportZip(true));
  els.exportAllBtn.addEventListener("click", () => exportZip(false));

  els.projectSelect.addEventListener("change", () => loadProject(els.projectSelect.value));

  els.deleteProjectBtn.addEventListener("click", async () => {
    if (!currentProject || currentProject.builtin) return;
    if (!confirm(`Excluir o projeto "${currentProject.name}" e todos os seus áudios locais?`)) return;
    await storage.deleteProject(currentProject.id);
    projects = await storage.listProjects();
    await loadProject(projects[0].id);
    showToast("Projeto removido");
  });

  // Theme toggle
  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    els.themeToggleBtn.textContent = theme === "light" ? "Tema Escuro" : "Tema Claro";
    try { localStorage.setItem("vds_theme", theme); } catch (_) {}
    const cur = flatLines[currentIndex];
    const take = cur ? takesByLineId.get(cur.id) : null;
    if (take && !engine.isRecording) drawStoredWaveform(take.waveform, null);
  }

  els.themeToggleBtn.addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") === "light" ? "dark" : "light";
    applyTheme(cur);
  });

  // Modal
  function closeModal() {
    els.projectModal.classList.add("hidden");
  }
  els.newProjectBtn.addEventListener("click", () => {
    els.newProjName.value = "";
    els.newProjText.value = "";
    els.newProjFile.value = "";
    els.projectModal.classList.remove("hidden");
    els.newProjName.focus();
  });
  els.closeModalBtn.addEventListener("click", closeModal);
  els.cancelModalBtn.addEventListener("click", closeModal);
  els.newProjFile.addEventListener("change", async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const text = await file.text();
    els.newProjText.value = text;
    if (!els.newProjName.value.trim()) {
      els.newProjName.value = file.name.replace(/\.[^.]+$/, "");
    }
  });
  els.saveProjectBtn.addEventListener("click", async () => {
    try {
      const proj = parseImportedScript(els.newProjName.value.trim(), els.newProjText.value);
      await storage.saveProject(proj);
      projects = await storage.listProjects();
      closeModal();
      await loadProject(proj.id);
      showToast(`Projeto "${proj.name}" criado!`);
    } catch (e) {
      showToast(e.message || "Erro ao importar roteiro");
    }
  });

  // Keyboard shortcuts
  window.addEventListener("keydown", (ev) => {
    if (!els.projectModal.classList.contains("hidden")) {
      if (ev.key === "Escape") closeModal();
      return;
    }
    if (ev.target && ["INPUT", "TEXTAREA", "SELECT"].includes(ev.target.tagName)) return;

    if (ev.code === "Space") {
      ev.preventDefault();
      toggleRecord();
    } else if (ev.key === "p" || ev.key === "P") {
      ev.preventDefault();
      if (!els.playBtn.disabled) playCurrentTake();
    } else if (ev.key === "r" || ev.key === "R") {
      ev.preventDefault();
      if (!els.deleteTakeBtn.disabled) els.deleteTakeBtn.click();
    } else if (ev.code === "ArrowRight" || ev.code === "Enter") {
      ev.preventDefault();
      if (!els.nextBtn.disabled) els.nextBtn.click();
    } else if (ev.code === "ArrowLeft") {
      ev.preventDefault();
      if (!els.prevBtn.disabled) els.prevBtn.click();
    }
  });

  // Boot
  async function init() {
    if (els.mobileGuardBanner && window.StudioAudioEngine && window.StudioAudioEngine.isMobileBrowser()) {
      els.mobileGuardBanner.classList.remove("hidden");
    }

    try {
      const savedTheme = localStorage.getItem("vds_theme");
      if (savedTheme === "light") applyTheme("light");
      const savedFont = localStorage.getItem("vds_font");
      if (savedFont) {
        els.fontRange.value = savedFont;
        document.documentElement.style.setProperty("--script-font", `${savedFont}px`);
      }
    } catch (_) {}

    const builtins = Array.isArray(window.BUILTIN_VOICE_PROJECTS)
      ? window.BUILTIN_VOICE_PROJECTS
      : [window.CHAMI_NARRADOR_V2_PROJECT, window.GEMINI_60S_PROJECT, window.GEMINI_CONSENT_PROJECT, window.DEFAULT_VOICE_PROJECT].filter(Boolean);
    for (const bp of builtins) {
      await storage.ensureBuiltinProject(bp);
    }

    projects = await storage.listProjects();
    let initialId = (window.CHAMI_NARRADOR_V2_PROJECT && projects.some((p) => p.id === window.CHAMI_NARRADOR_V2_PROJECT.id))
      ? window.CHAMI_NARRADOR_V2_PROJECT.id
      : projects[0].id;
    try {
      const urlPreset = new URLSearchParams(window.location.search).get("preset");
      const last = localStorage.getItem("vds_last_project");
      if (urlPreset && projects.some((p) => p.id === urlPreset)) initialId = urlPreset;
      else if (last && projects.some((p) => p.id === last)) initialId = last;
    } catch (_) {}
    await loadProject(initialId);
  }

  init();
})();
