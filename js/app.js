// SPDX-License-Identifier: MPL-2.0
(function () {
  "use strict";

  const Core = globalThis.BlochCore;
  const Hash = globalThis.BlochHash;
  const Audio = globalThis.BlochAudio;
  const Visuals = globalThis.BlochVisuals;
  const byId = (id) => document.getElementById(id);

  let recorder;
  let geometry;
  let playing = false;
  let lastStepAt = 0;
  let dirty = true;
  let audioUrl = null;
  const sphere = new Visuals.SphereView(byId("sphere-canvas"), function () {
    dirty = true;
  });

  function collectConfig() {
    const config = {
      scenario: byId("scenario").value,
      gridResolution: Number(byId("grid-resolution").value),
      points: Number(byId("point-count").value),
      seed: byId("seed").value,
      forecastHorizon: Number(byId("forecast-horizon").value),
      tickMilliseconds: Number(byId("tick-rate").value)
    };
    if (
      config.scenario === "imported"
      && recorder
      && recorder.config.scenario === "imported"
    ) {
      config.sourceSha256 = recorder.config.sourceSha256;
      config.importedSamples = recorder.config.importedSamples;
    }
    return config;
  }

  function currentFormanMode() {
    return byId("forman-mode").value === "weighted" ? "weighted" : "unweighted";
  }

  function formatInteger(value) {
    return Number(value).toLocaleString("en");
  }

  function shortHash(value) {
    return value ? value.slice(0, 12) + "…" : "—";
  }

  function setStatus(message, kind) {
    const element = byId("status-message");
    element.textContent = message;
    element.dataset.kind = kind || "neutral";
  }

  function reset() {
    playing = false;
    byId("play").textContent = "PLAY";
    recorder = new Core.Recorder(collectConfig());
    geometry = recorder.geometry(currentFormanMode());
    dirty = true;
    setStatus("ZERO DEVIATION · recorder armed", "pass");
    renderAll();
  }

  function advance() {
    if (!recorder.hasNext()) {
      playing = false;
      byId("play").textContent = "PLAY";
      setStatus("DATASET END · full imported path recorded", "pass");
      return;
    }
    recorder.step();
    dirty = true;
    const maximum = recorder.latestFrames().reduce(function (value, frame) {
      return Math.max(value, frame.errorMicroradians);
    }, 0);
    setStatus(
      maximum
        ? "MANIFOLD RETURN · " + formatInteger(maximum) + " μrad max"
        : "ZERO DEVIATION · on reference manifold",
      maximum ? "active" : "pass"
    );
  }

  function updateTopMetrics() {
    const latest = recorder.latestFrames();
    const maximumError = latest.reduce(function (value, frame) {
      return Math.max(value, frame.errorMicroradians);
    }, 0);
    const occupied = new Set(recorder.frames.map(function (frame) {
      return frame.lutIndex;
    })).size;
    byId("metric-sequence").textContent = recorder.sequence;
    byId("metric-frames").textContent = formatInteger(recorder.frames.length);
    byId("metric-error").textContent = formatInteger(maximumError) + " μrad";
    byId("metric-cells").textContent = formatInteger(occupied);
    byId("metric-head").textContent = shortHash(recorder.headHash);
  }

  function updateGeometry() {
    geometry = recorder.geometry(currentFormanMode());
    const short = geometry.short;
    const long = geometry.long;
    byId("geom-status").textContent = geometry.geomOk ? "COHERENT" : "WITNESS TRIP";
    byId("geom-status").dataset.ok = geometry.geomOk ? "true" : "false";
    byId("forman-short").textContent = String(short.forman.maxAbs);
    byId("forman-long").textContent = formatInteger(long.forman.windowL1);
    byId("spectral-moment").textContent = [
      long.spectral.traceL,
      long.spectral.traceL2
    ].join(" / ");
    byId("holonomy-residual").textContent =
      formatInteger(long.holonomy.maxResidualMicroradians) + " μrad";
    byId("window-digests").textContent =
      shortHash(short.windowSha256) + " / " + shortHash(long.windowSha256);
    byId("bundle-hash").textContent = shortHash(geometry.bundleSha256);
    byId("window-range").textContent =
      short.size + " / " + long.size + " frames";
  }

  function updateInspector() {
    const frames = recorder.latestFrames();
    const frame = frames[0];
    if (!frame) return;
    const size = recorder.config.gridResolution;
    byId("inspect-point").textContent = "p" + frame.point;
    byId("inspect-cell").textContent =
      frame.lutIndex + " [" + (frame.lutIndex % size) + ","
      + Math.floor(frame.lutIndex / size) + "]";
    byId("inspect-vector").textContent = frame.blochQ.map(function (value) {
      return (value / Core.PROFILE.positionScale).toFixed(4);
    }).join(", ");
    byId("inspect-target").textContent = frame.targetQ.map(function (value) {
      return (value / Core.PROFILE.positionScale).toFixed(4);
    }).join(", ");
    byId("inspect-forecast").textContent = String(frame.forecastLutIndex);
    byId("inspect-error").textContent =
      formatInteger(frame.errorMicroradians) + " μrad";
    byId("inspect-hash").textContent = shortHash(frame.frameSha256);
  }

  function updateFrameTable() {
    const body = byId("frame-table-body");
    body.replaceChildren(...recorder.frames.slice(-14).reverse().map(function (frame) {
      const row = document.createElement("tr");
      const flag = frame.flags & Core.FLAGS.MANUAL_IMPULSE
        ? "manual impulse"
        : frame.flags & Core.FLAGS.AUTO_IMPULSE
          ? "auto impulse"
          : frame.flags & Core.FLAGS.IMPORTED
            ? "imported"
          : frame.flags & Core.FLAGS.CONTRACTING
            ? "contract"
            : "manifold";
      [
        frame.sequence,
        "p" + frame.point,
        frame.lutIndex,
        formatInteger(frame.errorMicroradians),
        flag,
        frame.frameSha256.slice(0, 10)
      ].forEach(function (value) {
        const cell = document.createElement("td");
        cell.textContent = String(value);
        row.append(cell);
      });
      return row;
    }));
  }

  function renderAll() {
    Visuals.drawLut(byId("lut-canvas"), recorder);
    Visuals.drawStateSpace(byId("state-canvas"), recorder);
    Visuals.drawSurface(byId("surface-canvas"), recorder);
    Visuals.drawContour(byId("contour-canvas"), recorder);
    sphere.render(recorder);
    updateTopMetrics();
    updateGeometry();
    updateInspector();
    updateFrameTable();
    byId("profile-readout").textContent =
      "κ = " + Core.PROFILE.restitutionNumerator + "/"
      + Core.PROFILE.restitutionDenominator
      + " · residual " + Core.PROFILE.residualNumerator + "/"
      + Core.PROFILE.residualDenominator
      + " · learning " + Core.PROFILE.learning.toUpperCase();
    dirty = false;
  }

  function animation(timestamp) {
    if (playing && timestamp - lastStepAt >= recorder.config.tickMilliseconds) {
      advance();
      lastStepAt = timestamp;
    }
    if (dirty) renderAll();
    globalThis.requestAnimationFrame(animation);
  }

  function downloadBytes(bytes, filename, type) {
    const blob = bytes instanceof Blob ? bytes : new Blob([bytes], {
      type: type || "application/octet-stream"
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    globalThis.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function stem() {
    return [
      "bloch",
      recorder.config.scenario,
      recorder.config.gridResolution,
      recorder.config.seed.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 24)
    ].join("-").toLowerCase();
  }

  function exportRecording() {
    const document = recorder.exportDocument(currentFormanMode());
    downloadBytes(
      JSON.stringify(document, null, 2),
      stem() + ".recording.json",
      "application/json"
    );
    setStatus("RECORDING EXPORTED · " + shortHash(document.recordingSha256), "pass");
  }

  function exportFramesCsv() {
    const header = [
      "sequence", "point", "flags", "lut_index", "target_lut_index",
      "forecast_lut_index", "u_q", "v_q", "x_q", "y_q", "z_q",
      "target_x_q", "target_y_q", "target_z_q", "error_microradians",
      "recovery_microradians", "previous_frame_sha256", "frame_sha256"
    ];
    const rows = recorder.frames.map(function (frame) {
      return [
        frame.sequence,
        frame.point,
        frame.flags,
        frame.lutIndex,
        frame.targetLutIndex,
        frame.forecastLutIndex,
        frame.uvQ[0],
        frame.uvQ[1],
        frame.blochQ[0],
        frame.blochQ[1],
        frame.blochQ[2],
        frame.targetQ[0],
        frame.targetQ[1],
        frame.targetQ[2],
        frame.errorMicroradians,
        frame.recoveryMicroradians,
        frame.previousFrameSha256,
        frame.frameSha256
      ].join(",");
    });
    downloadBytes(
      [header.join(",")].concat(rows).join("\n") + "\n",
      stem() + ".frames.csv",
      "text/csv"
    );
    setStatus("FRAME TABLE EXPORTED · " + formatInteger(recorder.frames.length) + " rows", "pass");
  }

  function exportBinary() {
    const bytes = Core.encodeBinary(recorder.frames, recorder.config.gridResolution);
    downloadBytes(bytes, stem() + ".blsf", "application/octet-stream");
    setStatus("BLSF BINARY EXPORTED · SHA-256 " + shortHash(Hash.sha256Hex(bytes)), "pass");
  }

  function exportLut() {
    const document = Core.lutDocument(recorder.lut);
    downloadBytes(
      JSON.stringify(document, null, 2),
      "bloch-oct-lut-" + recorder.config.gridResolution + ".json",
      "application/json"
    );
    setStatus("OCTAHEDRAL LUT EXPORTED · " + shortHash(document.lutSha256), "pass");
  }

  function verifyCurrent() {
    const document = recorder.exportDocument(currentFormanMode());
    const verified = Core.verifyDocument(document);
    const replayed = verified.ok
      ? Core.replayDocument(document, currentFormanMode())
      : verified;
    setStatus(
      replayed.ok
        ? "REPLAY PASS · bit-identical frame head and recording receipt"
        : "REPLAY FAIL · " + replayed.reason,
      replayed.ok ? "pass" : "fail"
    );
  }

  function renderAudio(download) {
    const result = Audio.renderRecording(recorder.frames, { sampleRate: 44100 });
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = URL.createObjectURL(new Blob([result.wav], { type: "audio/wav" }));
    byId("audio-player").src = audioUrl;
    byId("audio-player").load();
    byId("audio-receipt").textContent =
      shortHash(result.receipt.wavSha256) + " · "
      + result.receipt.renderedSequences + " sequences · "
      + result.receipt.rmsPermille + "‰ RMS";
    if (download) {
      downloadBytes(result.wav, stem() + ".wav", "audio/wav");
      downloadBytes(
        JSON.stringify(result.receipt, null, 2),
        stem() + ".audio-receipt.json",
        "application/json"
      );
    } else {
      byId("audio-player").play().catch(function () {
        setStatus("AUDIO READY · press play in the local player", "neutral");
      });
    }
    setStatus("TRAJECTORY SONIFIED · " + shortHash(result.receipt.wavSha256), "pass");
  }

  function importRecording(file) {
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const document = JSON.parse(String(reader.result));
        const result = Core.replayDocument(document, document.geometry && document.geometry.formanMode);
        if (!result.ok) throw new Error(result.reason || "replay failed");
        recorder = result.recorder;
        byId("scenario").value = recorder.config.scenario;
        byId("grid-resolution").value = String(recorder.config.gridResolution);
        byId("point-count").value = String(recorder.config.points);
        byId("seed").value = recorder.config.seed;
        byId("forecast-horizon").value = String(recorder.config.forecastHorizon);
        byId("tick-rate").value = String(recorder.config.tickMilliseconds);
        byId("forman-mode").value = result.document.geometry.formanMode;
        playing = false;
        byId("play").textContent = "PLAY";
        dirty = true;
        setStatus("IMPORTED REPLAY PASS · " + shortHash(recorder.headHash), "pass");
      } catch (error) {
        setStatus("IMPORT REJECTED · " + error.message, "fail");
      }
    };
    reader.readAsText(file);
  }

  function csvFields(line) {
    const fields = [];
    let value = "";
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const character = line[index];
      if (character === '"') {
        if (quoted && line[index + 1] === '"') {
          value += '"';
          index += 1;
        } else {
          quoted = !quoted;
        }
      } else if (character === "," && !quoted) {
        fields.push(value.trim());
        value = "";
      } else {
        value += character;
      }
    }
    fields.push(value.trim());
    return fields;
  }

  function normalizeColumn(value) {
    return String(value).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
  }

  function rowsFromText(text, filename) {
    if (/\.json$/i.test(filename) || String(text).trim().startsWith("[")) {
      const parsed = JSON.parse(text);
      if (!Array.isArray(parsed)) throw new Error("JSON dataset must be an array.");
      return parsed;
    }
    const lines = String(text).replace(/\r/g, "").split("\n").filter(function (line) {
      return line.trim() && !line.trim().startsWith("#");
    });
    if (lines.length < 2) throw new Error("CSV requires a header and at least one row.");
    const headers = csvFields(lines[0]).map(normalizeColumn);
    return lines.slice(1).map(function (line) {
      const fields = csvFields(line);
      return headers.reduce(function (row, header, index) {
        row[header] = fields[index] === undefined ? "" : fields[index];
        return row;
      }, {});
    });
  }

  function firstField(row, names, fallback) {
    for (let index = 0; index < names.length; index += 1) {
      if (row[names[index]] !== undefined && row[names[index]] !== "") {
        return row[names[index]];
      }
    }
    return fallback;
  }

  function vectorFromRow(row, prefix) {
    const lead = prefix ? prefix + "_" : "";
    const x = Number(firstField(row, [lead + "x"], NaN));
    const y = Number(firstField(row, [lead + "y"], NaN));
    const z = Number(firstField(row, [lead + "z"], NaN));
    let vector;
    if ([x, y, z].every(Number.isFinite)) {
      vector = [x, y, z];
    } else {
      const theta = Number(firstField(row, [lead + "theta"], NaN));
      const phi = Number(firstField(row, [lead + "phi"], NaN));
      if (!Number.isFinite(theta) || !Number.isFinite(phi)) return null;
      vector = [
        Math.sin(theta) * Math.cos(phi),
        Math.sin(theta) * Math.sin(phi),
        Math.cos(theta)
      ];
    }
    if (!vector.every(Number.isFinite) || Core.norm(vector) < 1e-12) {
      throw new Error("Every imported vector must be finite and non-zero.");
    }
    return Core.normalize(vector);
  }

  function importedSamples(rows) {
    if (!rows.length || rows.length > 65536) {
      throw new Error("Dataset must contain 1 through 65,536 rows.");
    }
    const normalizedRows = rows.map(function (input, index) {
      const row = Object.keys(input || {}).reduce(function (output, key) {
        output[normalizeColumn(key)] = input[key];
        return output;
      }, {});
      const actual = vectorFromRow(row, "");
      if (!actual) throw new Error("Row " + (index + 1) + " needs x,y,z or theta,phi.");
      const target = vectorFromRow(row, "target")
        || vectorFromRow(row, "reference")
        || actual;
      return {
        sequenceLabel: String(firstField(row, ["sequence", "frame", "t", "time"], index)),
        pointLabel: String(firstField(row, ["point", "point_id", "id"], 0)),
        actual: actual,
        target: target
      };
    });
    const sequenceLabels = [];
    const pointLabels = [];
    normalizedRows.forEach(function (row) {
      if (sequenceLabels.indexOf(row.sequenceLabel) < 0) {
        sequenceLabels.push(row.sequenceLabel);
      }
      if (pointLabels.indexOf(row.pointLabel) < 0) pointLabels.push(row.pointLabel);
    });
    if (pointLabels.length > 16) throw new Error("BLOCH supports at most 16 imported points.");
    const samples = normalizedRows.map(function (row) {
      return {
        sequence: sequenceLabels.indexOf(row.sequenceLabel),
        point: pointLabels.indexOf(row.pointLabel),
        blochQ: row.actual.map(function (value) {
          return Math.round(value * Core.PROFILE.positionScale);
        }),
        targetQ: row.target.map(function (value) {
          return Math.round(value * Core.PROFILE.positionScale);
        })
      };
    });
    const addresses = new Set();
    samples.forEach(function (sample) {
      const key = sample.sequence + ":" + sample.point;
      if (addresses.has(key)) {
        throw new Error("Duplicate sequence/point address: " + key + ".");
      }
      addresses.add(key);
    });
    return samples;
  }

  function setImportedPointOption(points) {
    const select = byId("point-count");
    Array.from(select.options).filter(function (option) {
      return option.dataset.imported === "true";
    }).forEach(function (option) { option.remove(); });
    if (!Array.from(select.options).some(function (option) {
      return Number(option.value) === points;
    })) {
      const option = document.createElement("option");
      option.value = String(points);
      option.textContent = String(points);
      option.dataset.imported = "true";
      select.append(option);
    }
    select.value = String(points);
  }

  function importDataset(file) {
    const reader = new FileReader();
    reader.onload = function () {
      try {
        const text = String(reader.result);
        const samples = importedSamples(rowsFromText(text, file.name));
        const sourceSha256 = Hash.sha256Hex(text);
        const points = samples.reduce(function (maximum, row) {
          return Math.max(maximum, row.point + 1);
        }, 0);
        recorder = new Core.Recorder({
          scenario: "imported",
          gridResolution: Number(byId("grid-resolution").value),
          points: points,
          seed: "IMPORT-" + sourceSha256.slice(0, 16),
          forecastHorizon: Number(byId("forecast-horizon").value),
          tickMilliseconds: Number(byId("tick-rate").value),
          sourceSha256: sourceSha256,
          importedSamples: samples
        });
        byId("scenario").value = "imported";
        byId("seed").value = recorder.config.seed;
        setImportedPointOption(points);
        playing = false;
        byId("play").textContent = "PLAY";
        dirty = true;
        setStatus(
          "DATASET READY · " + samples.length + " rows · SHA-256 "
          + shortHash(sourceSha256),
          "pass"
        );
      } catch (error) {
        setStatus("DATASET REJECTED · " + error.message, "fail");
      }
    };
    reader.readAsText(file);
  }

  byId("play").addEventListener("click", function () {
    playing = !playing;
    byId("play").textContent = playing ? "PAUSE" : "PLAY";
    lastStepAt = performance.now();
  });
  byId("step").addEventListener("click", advance);
  byId("reset").addEventListener("click", reset);
  byId("perturb").addEventListener("click", function () {
    if (!recorder.queueImpulse()) {
      setStatus("IMPORTED DATA IS READ-ONLY · reset to a generated scenario to perturb", "neutral");
      return;
    }
    advance();
    setStatus("MANUAL PERTURBATION RECORDED · contraction follows", "active");
  });
  [
    "scenario", "grid-resolution", "point-count", "seed",
    "forecast-horizon", "tick-rate"
  ].forEach(function (id) {
    byId(id).addEventListener("change", reset);
  });
  byId("forman-mode").addEventListener("change", function () {
    dirty = true;
    const identity = recorder.exportDocument(currentFormanMode()).recordingSha256;
    setStatus(
      "RECORDING IDENTITY CHANGED · frame head unchanged · "
      + shortHash(identity),
      "neutral"
    );
  });
  byId("export-recording").addEventListener("click", exportRecording);
  byId("export-csv").addEventListener("click", exportFramesCsv);
  byId("export-binary").addEventListener("click", exportBinary);
  byId("export-lut").addEventListener("click", exportLut);
  byId("verify").addEventListener("click", verifyCurrent);
  byId("listen").addEventListener("click", function () { renderAudio(false); });
  byId("export-wav").addEventListener("click", function () { renderAudio(true); });
  byId("import-button").addEventListener("click", function () {
    byId("import-file").click();
  });
  byId("import-file").addEventListener("change", function () {
    if (this.files && this.files[0]) importRecording(this.files[0]);
    this.value = "";
  });
  byId("import-data-button").addEventListener("click", function () {
    byId("import-data-file").click();
  });
  byId("import-data-file").addEventListener("change", function () {
    if (this.files && this.files[0]) importDataset(this.files[0]);
    this.value = "";
  });
  globalThis.addEventListener("resize", function () { dirty = true; });

  reset();
  globalThis.requestAnimationFrame(animation);
})();
