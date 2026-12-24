/**
 * Zero-dependency pure-JS PKZIP (STORE / method 0) archive builder with exact CRC-32.
 * Ideal for WAV audio datasets: instant bundling with zero compression latency or RAM spikes.
 */
(function (global) {
  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(date) {
    const d = date || new Date();
    const year = Math.max(1980, d.getFullYear()) - 1980;
    const dosDate = (year << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    return { dosDate, dosTime };
  }

  /**
   * @param {Array<{ name: string, data: Uint8Array }>} entries
   * @returns {Blob}
   */
  function buildStoreZip(entries) {
    const encoder = new TextEncoder();
    const { dosDate, dosTime } = dosDateTime(new Date());
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const dataBytes = entry.data;
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      // Local file header (30 bytes + filename)
      const localHdr = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(localHdr);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true); // version needed
      lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      lv.setUint16(8, 0, true); // compression: STORE
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      new Uint8Array(localHdr, 30).set(nameBytes);

      localParts.push(new Uint8Array(localHdr), dataBytes);

      // Central directory header (46 bytes + filename)
      const centralHdr = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(centralHdr);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true); // version made by
      cv.setUint16(6, 20, true); // version needed
      cv.setUint16(8, 0x0800, true); // UTF-8 flag
      cv.setUint16(10, 0, true); // STORE
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(centralHdr, 46).set(nameBytes);
      centralParts.push(new Uint8Array(centralHdr));

      offset += 30 + nameBytes.length + size;
    }

    const centralSize = centralParts.reduce((acc, p) => acc + p.length, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
      type: "application/zip",
    });
  }

  async function buildDatasetZip({ project, takes, scopeLabel, deviceLabel }) {
    const encoder = new TextEncoder();
    const sorted = [...takes].sort((a, b) => String(a.lineId).localeCompare(String(b.lineId), undefined, { numeric: true }));
    const entries = [];
    const jsonlRows = [];
    let totalSec = 0;

    for (const take of sorted) {
      const ab = await take.wavBlob.arrayBuffer();
      const bytes = new Uint8Array(ab);
      const relPath = `wavs/${take.lineId}.wav`;
      entries.push({ name: relPath, data: bytes });
      totalSec += Number(take.duration || 0);

      jsonlRows.push(
        JSON.stringify({
          audio: relPath,
          text: take.text,
          id: take.lineId,
          module: take.moduleId,
          anchor: take.anchor || null,
          duration: take.duration,
          sample_rate: take.sampleRate || 48000,
          peak_db: take.peakDb,
          rms_db: take.rmsDb,
          clipped: Boolean(take.clipped),
          spectral_grade: take.spectral ? take.spectral.grade : null,
          telephony_suspect: take.spectral ? Boolean(take.spectral.telephonySuspect) : null,
          air8k_pct: take.spectral ? take.spectral.air8kPct : null,
          hi_pct: take.spectral ? take.spectral.hiPct : null,
          low_pct: take.spectral ? take.spectral.lowPct : null,
          source: take.sourceName || "mic",
        })
      );

      if (take.anchor && sorted.length > 10) {
        entries.push({ name: `ref_anchors/${take.lineId}.wav`, data: bytes });
      }
    }

    const metadataText = jsonlRows.join("\n") + "\n";
    entries.push({ name: "metadata.jsonl", data: encoder.encode(metadataText) });

    const manifest = {
      studio: "Voice Dataset Studio",
      project_id: project.id,
      project_name: project.name,
      language: project.language || "pt-BR",
      scope: scopeLabel,
      exported_at: new Date().toISOString(),
      microphone: deviceLabel || "unknown",
      format: "WAV PCM 48000 Hz 16-bit Mono",
      clips_count: sorted.length,
      total_duration_sec: Number(totalSec.toFixed(2)),
      total_duration_min: Number((totalSec / 60).toFixed(2)),
      clipped_clips: sorted.filter((t) => t.clipped).map((t) => t.lineId),
      muffled_clips: sorted.filter((t) => t.spectral && t.spectral.grade === "muffled").map((t) => t.lineId),
      telephony_clips: sorted.filter((t) => t.spectral && t.spectral.telephonySuspect).map((t) => t.lineId),
    };
    entries.push({
      name: "manifest.json",
      data: encoder.encode(JSON.stringify(manifest, null, 2) + "\n"),
    });

    return buildStoreZip(entries);
  }

  global.VoiceZipExporter = { buildStoreZip, buildDatasetZip };
})(window);
