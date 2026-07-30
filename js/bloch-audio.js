// SPDX-License-Identifier: MPL-2.0
(function (global, factory) {
  "use strict";
  const core = global.BlochCore || (
    typeof require !== "undefined" ? require("./bloch-core.js") : null
  );
  const hash = global.BlochHash || (
    typeof require !== "undefined" ? require("./hash.js") : null
  );
  const api = factory(core, hash);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.BlochAudio = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, Hash) {
  "use strict";
  if (!Core || !Hash) throw new Error("BlochCore and BlochHash must load before BlochAudio.");

  const VERSION = "1.0.0";
  const TAU = Math.PI * 2;

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function hashNoise(hex, index) {
    const offset = (index * 2) % (hex.length - 8);
    const value = parseInt(hex.slice(offset, offset + 8), 16) >>> 0;
    let state = (value ^ Math.imul(index + 1, 0x9e3779b9)) >>> 0;
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 0xffffffff) * 2 - 1;
  }

  function sequenceGroups(frames) {
    const grouped = new Map();
    frames.forEach(function (frame) {
      if (!grouped.has(frame.sequence)) grouped.set(frame.sequence, []);
      grouped.get(frame.sequence).push(frame);
    });
    return Array.from(grouped.keys()).sort(function (a, b) {
      return a - b;
    }).map(function (sequence) {
      return grouped.get(sequence).slice().sort(function (left, right) {
        return left.point - right.point;
      });
    });
  }

  function synthesize(frames, input) {
    const options = input || {};
    const sampleRate = [22050, 44100, 48000].indexOf(Number(options.sampleRate)) >= 0
      ? Number(options.sampleRate)
      : 44100;
    const groups = sequenceGroups(frames);
    const nominalStepSeconds = 0.075;
    const maximumSequenceSpanSeconds = 38.4;
    const stepSeconds = Math.min(
      nominalStepSeconds,
      maximumSequenceSpanSeconds / Math.max(1, groups.length)
    );
    const tailSeconds = 0.45;
    const sampleCount = Math.max(
      1,
      Math.ceil((groups.length * stepSeconds + tailSeconds) * sampleRate)
    );
    const left = new Float64Array(sampleCount);
    const right = new Float64Array(sampleCount);
    const gridResolution = frames.length ? frames[0].gridResolution : 32;

    groups.forEach(function (group, groupIndex) {
      group.forEach(function (frame) {
        const column = frame.lutIndex % gridResolution;
        const row = Math.floor(frame.lutIndex / gridResolution);
        const u = (column + 0.5) / gridResolution;
        const v = (row + 0.5) / gridResolution;
        const baseFrequency = 96 * Math.pow(2, u * 3.25);
        const frequency = baseFrequency * Math.pow(2, (frame.point % 4) / 12);
        const error = clamp(
          frame.errorMicroradians / Core.PROFILE.maximumErrorMicroradians,
          0,
          1
        );
        const pan = v * 2 - 1;
        const panAngle = (pan + 1) * Math.PI / 4;
        const gainLeft = Math.cos(panAngle);
        const gainRight = Math.sin(panAngle);
        const start = Math.round(groupIndex * stepSeconds * sampleRate);
        const nominalDuration = frame.flags & (
          Core.FLAGS.MANUAL_IMPULSE | Core.FLAGS.AUTO_IMPULSE
        )
          ? 0.18
          : 0.105;
        const duration = Math.min(
          nominalDuration,
          Math.max(0.004, stepSeconds * 1.5)
        );
        const count = Math.min(sampleCount - start, Math.round(duration * sampleRate));
        let phase = 0;
        for (let index = 0; index < count; index += 1) {
          const time = index / sampleRate;
          const position = index / Math.max(1, count - 1);
          const attack = Math.min(1, position / 0.08);
          const release = Math.pow(1 - position, 2.4);
          const envelope = attack * release;
          const glide = frequency * (1 + error * 0.18 * Math.exp(-time * 12));
          phase += TAU * glide / sampleRate;
          let sample = Math.sin(phase) * 0.52;
          sample += Math.sin(phase * 2.003) * (0.18 + error * 0.16);
          sample += Math.sin(phase * 3.997) * 0.09;
          if (frame.flags & (Core.FLAGS.MANUAL_IMPULSE | Core.FLAGS.AUTO_IMPULSE)) {
            sample += hashNoise(frame.frameSha256, index) * Math.exp(-time * 22) * 0.42;
          }
          if (frame.flags & Core.FLAGS.CONTRACTING) {
            sample += Math.sin(phase * 0.5) * 0.12 * (1 - error);
          }
          const amplitude = envelope * (0.035 + error * 0.085);
          left[start + index] += Math.tanh(sample * 1.6) * amplitude * gainLeft;
          right[start + index] += Math.tanh(sample * 1.6) * amplitude * gainRight;
        }
      });
    });

    let peak = 0;
    let energy = 0;
    for (let index = 0; index < sampleCount; index += 1) {
      left[index] = Math.tanh(left[index] * 1.35);
      right[index] = Math.tanh(right[index] * 1.35);
      peak = Math.max(peak, Math.abs(left[index]), Math.abs(right[index]));
      energy += left[index] * left[index] + right[index] * right[index];
    }
    const normalization = peak > 0 ? 0.9 / peak : 1;
    const pcm = new Int16Array(sampleCount * 2);
    for (let index = 0; index < sampleCount; index += 1) {
      pcm[index * 2] = Math.round(
        clamp(left[index] * normalization, -1, 1) * 32767
      );
      pcm[index * 2 + 1] = Math.round(
        clamp(right[index] * normalization, -1, 1) * 32767
      );
    }
    return {
      pcm: pcm,
      sampleRate: sampleRate,
      channels: 2,
      peakPermille: Math.round(peak * normalization * 1000),
      rmsPermille: Math.round(
        Math.sqrt(energy / Math.max(1, sampleCount * 2)) * normalization * 1000
      ),
      renderedSequences: groups.length,
      renderedSequenceStart: groups.length ? groups[0][0].sequence : 0,
      renderedSequenceEnd: groups.length
        ? groups[groups.length - 1][0].sequence
        : 0,
      sequenceStepMicroseconds: Math.round(stepSeconds * 1000000)
    };
  }

  function encodeWav(render) {
    const pcm = render.pcm;
    const output = new Uint8Array(44 + pcm.length * 2);
    const view = new DataView(output.buffer);
    function writeText(offset, value) {
      for (let index = 0; index < value.length; index += 1) {
        output[offset + index] = value.charCodeAt(index);
      }
    }
    writeText(0, "RIFF");
    view.setUint32(4, output.length - 8, true);
    writeText(8, "WAVE");
    writeText(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, render.channels, true);
    view.setUint32(24, render.sampleRate, true);
    view.setUint32(28, render.sampleRate * render.channels * 2, true);
    view.setUint16(32, render.channels * 2, true);
    view.setUint16(34, 16, true);
    writeText(36, "data");
    view.setUint32(40, pcm.length * 2, true);
    for (let index = 0; index < pcm.length; index += 1) {
      view.setInt16(44 + index * 2, pcm[index], true);
    }
    return output;
  }

  function renderRecording(frames, options) {
    const synthesis = synthesize(frames, options);
    const wav = encodeWav(synthesis);
    const receiptCore = {
      schema: "bloch.trajectory-sonification/v1",
      engineVersion: VERSION,
      sourceFrameHead: frames.length
        ? frames[frames.length - 1].frameSha256
        : "0".repeat(64),
      sourceFrameCount: frames.length,
      mapping: {
        lutU: "log-frequency",
        lutV: "equal-power stereo position",
        errorMicroradians: "amplitude and upper-partial energy",
        impulseFlag: "deterministic metallic transient",
        contractionFlag: "subharmonic resolution",
        timeline: "all source sequences; deterministic fit within 38.4 seconds"
      },
      sampleRate: synthesis.sampleRate,
      channels: synthesis.channels,
      bitDepth: 16,
      renderedSequences: synthesis.renderedSequences,
      renderedSequenceStart: synthesis.renderedSequenceStart,
      renderedSequenceEnd: synthesis.renderedSequenceEnd,
      sequenceStepMicroseconds: synthesis.sequenceStepMicroseconds,
      peakPermille: synthesis.peakPermille,
      rmsPermille: synthesis.rmsPermille,
      wavBytes: wav.length,
      wavSha256: Hash.sha256Hex(wav),
      boundary: "Authored audio receiver; sound is not evidence and is not intrinsic to the Bloch sphere."
    };
    return {
      wav: wav,
      synthesis: synthesis,
      receipt: Object.assign({}, receiptCore, {
        receiptSha256: Hash.domainHash("BLOCH/AUDIO-RECEIPT/v1", receiptCore)
      })
    };
  }

  return Object.freeze({
    VERSION: VERSION,
    encodeWav: encodeWav,
    renderRecording: renderRecording,
    sequenceGroups: sequenceGroups,
    synthesize: synthesize
  });
});
