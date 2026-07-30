// SPDX-License-Identifier: MPL-2.0
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Hash = require("../js/hash.js");
const Core = require("../js/bloch-core.js");
const Audio = require("../js/bloch-audio.js");
const Visuals = require("../js/visuals.js");

let passed = 0;
function test(name, callback) {
  callback();
  passed += 1;
  process.stdout.write("ok " + passed + " - " + name + "\n");
}

function close(actual, expected, tolerance, message) {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    (message || "values differ") + ": " + actual + " vs " + expected
  );
}

test("SHA-256 matches the standard abc vector", function () {
  assert.equal(
    Hash.sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
});

test("strict canonical identity rejects floating-point numbers", function () {
  assert.throws(function () {
    Hash.canonical({ notCanonical: 0.5 });
  }, /safe integers/);
});

test("committed RONIN-ZERO profile matches the engine profile", function () {
  const fixture = JSON.parse(fs.readFileSync(
    path.join(__dirname, "..", "fixtures", "ronin-zero-profile.json"),
    "utf8"
  ));
  assert.deepEqual(fixture, Core.PROFILE);
});

test("octahedral encoding round-trips unit Bloch vectors", function () {
  const vectors = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
    [1, 2, 3],
    [-4, 5, -6],
    [7, -8, 9]
  ];
  vectors.forEach(function (vector) {
    const normalized = Core.normalize(vector);
    const uv = Core.octEncode(normalized);
    const decoded = Core.octDecode(uv[0], uv[1]);
    assert.ok(Core.angleBetween(normalized, decoded) < 2e-8);
  });
});

test("antipodal logarithmic maps use a deterministic non-zero tangent", function () {
  [
    [0, 0, 1],
    [0, 0, -1],
    Core.normalize([2, -3, 5])
  ].forEach(function (base) {
    const antipode = Core.scale(base, -1);
    const tangent = Core.logMap(base, antipode);
    close(Core.norm(tangent), Math.PI, 1e-12, "antipodal tangent magnitude");
    close(Core.dot(base, tangent), 0, 1e-12, "antipodal tangent projection");
    assert.ok(Core.angleBetween(Core.expMap(base, tangent), antipode) < 2e-8);
  });
});

test("LUT has one quantized unit vector per grid cell", function () {
  const lut = Core.buildLut(16);
  assert.equal(lut.coordinates.length, 16 * 16 * 3);
  for (let index = 0; index < lut.coordinates.length; index += 3) {
    const magnitude = Math.hypot(
      lut.coordinates[index],
      lut.coordinates[index + 1],
      lut.coordinates[index + 2]
    );
    close(magnitude, Core.PROFILE.positionScale, 2, "quantized LUT norm");
  }
});

test("zero is the zero deviation coordinate, not forced Bloch north", function () {
  const recorder = new Core.Recorder({
    scenario: "return",
    points: 4,
    gridResolution: 32,
    seed: "ZERO-IS-DEVIATION"
  });
  recorder.latestFrames().forEach(function (frame) {
    assert.equal(frame.errorMicroradians, 0);
    assert.deepEqual(frame.blochQ, frame.targetQ);
  });
  assert.notDeepEqual(recorder.latestFrames()[1].blochQ, [0, 0, 1000000]);
});

test("fixed restitution leaves exactly five eighths after an impulse", function () {
  const recorder = new Core.Recorder({
    scenario: "return",
    points: 1,
    gridResolution: 32,
    seed: "CONTRACTION"
  });
  recorder.step();
  const impulse = recorder.latestFrames()[0].errorMicroradians;
  recorder.step();
  const contracted = recorder.latestFrames()[0].errorMicroradians;
  assert.equal(impulse, Core.PROFILE.impulseMicroradians);
  assert.equal(contracted, Math.round(impulse * 5 / 8));
});

test("same recipe produces a bit-identical frame chain", function () {
  function run() {
    const recorder = new Core.Recorder({
      scenario: "braid",
      points: 8,
      gridResolution: 64,
      seed: "REPLAY-STABLE",
      forecastHorizon: 8
    });
    for (let index = 0; index < 96; index += 1) recorder.step();
    return recorder.exportDocument("weighted");
  }
  const first = run();
  const second = run();
  assert.equal(first.headFrameSha256, second.headFrameSha256);
  assert.equal(first.recordingSha256, second.recordingSha256);
  assert.deepEqual(first.frames, second.frames);
});

test("changing the seed changes a perturbed recording identity", function () {
  function head(seed) {
    const recorder = new Core.Recorder({
      scenario: "return",
      points: 1,
      gridResolution: 32,
      seed: seed
    });
    recorder.step();
    return recorder.headHash;
  }
  assert.notEqual(head("LEFT"), head("RIGHT"));
});

test("manual impulses replay from beginning to end", function () {
  const recorder = new Core.Recorder({
    scenario: "loop",
    points: 2,
    gridResolution: 32,
    seed: "MANUAL-REPLAY"
  });
  for (let sequence = 1; sequence <= 90; sequence += 1) {
    if (sequence === 11 || sequence === 37) recorder.queueImpulse(1);
    recorder.step();
  }
  const document = recorder.exportDocument("unweighted");
  const replay = Core.replayDocument(document);
  assert.equal(replay.ok, true);
  assert.equal(replay.recorder.headHash, recorder.headHash);
});

test("tampering with one encoded coordinate fails closed", function () {
  const recorder = new Core.Recorder({
    scenario: "braid",
    points: 2,
    seed: "TAMPER"
  });
  for (let index = 0; index < 4; index += 1) recorder.step();
  const document = recorder.exportDocument("unweighted");
  document.frames[3].blochQ[0] += 1;
  assert.equal(Core.verifyDocument(document).ok, false);
});

test("non-canonical verification inputs return failure instead of throwing", function () {
  const recorder = new Core.Recorder({
    scenario: "return",
    points: 1,
    seed: "FAIL-CLOSED"
  });
  const frame = JSON.parse(JSON.stringify(recorder.frames[0]));
  frame.errorMicroradians = 0.5;
  assert.doesNotThrow(function () {
    assert.equal(Core.verifyFrames([frame]).ok, false);
  });

  const document = recorder.exportDocument("unweighted");
  document.frames[0].errorMicroradians = 0.5;
  assert.doesNotThrow(function () {
    assert.equal(Core.verifyDocument(document).ok, false);
    assert.equal(Core.replayDocument(document).ok, false);
  });
});

test("BLSF binary records have a fixed 64-byte ABI", function () {
  const recorder = new Core.Recorder({
    scenario: "return",
    points: 2,
    gridResolution: 16,
    seed: "BINARY"
  });
  recorder.step();
  const bytes = Core.encodeBinary(recorder.frames, 16);
  assert.equal(String.fromCharCode(...bytes.slice(0, 4)), "BLSF");
  const view = new DataView(bytes.buffer);
  assert.equal(view.getUint16(4, true), 1);
  assert.equal(view.getUint16(6, true), 64);
  assert.equal(view.getUint32(8, true), recorder.frames.length);
  assert.equal(bytes.length, 32 + recorder.frames.length * 64);
});

test("unweighted Forman fixtures match paths and cycles", function () {
  const path = Core.formanWitness({
    mode: "unweighted",
    vertices: [0, 1, 2],
    edges: [
      { source: 0, target: 1, sequence: 1, point: 0, weight: 1 },
      { source: 1, target: 2, sequence: 2, point: 0, weight: 1 }
    ]
  });
  assert.deepEqual(path.entries.map(function (row) { return row.forman; }), [1, 1]);
  const cycle = Core.formanWitness({
    mode: "unweighted",
    vertices: [0, 1, 2, 3],
    edges: [
      { source: 0, target: 1, sequence: 1, point: 0, weight: 1 },
      { source: 1, target: 2, sequence: 2, point: 0, weight: 1 },
      { source: 2, target: 3, sequence: 3, point: 0, weight: 1 },
      { source: 3, target: 0, sequence: 4, point: 0, weight: 1 }
    ]
  });
  assert.deepEqual(cycle.entries.map(function (row) { return row.forman; }), [0, 0, 0, 0]);
});

test("spectral moments match the path-3 Laplacian", function () {
  const spectral = Core.spectralWitness({
    mode: "unweighted",
    vertices: [0, 1, 2],
    edges: [
      { source: 0, target: 1, weight: 1 },
      { source: 1, target: 2, weight: 1 }
    ]
  });
  assert.equal(spectral.traceL, 4);
  assert.equal(spectral.traceL2, 10);
  assert.equal(spectral.connectedComponents, 1);
});

test("an unperturbed closed reference loop has zero relative holonomy", function () {
  const recorder = new Core.Recorder({
    scenario: "loop",
    points: 1,
    gridResolution: 64,
    seed: "HOLONOMY"
  });
  for (let index = 0; index < 64; index += 1) recorder.step();
  const witness = recorder.geometry("unweighted").long.holonomy;
  assert.equal(witness.closedLoops, 1);
  assert.equal(witness.maxResidualMicroradians, 0);
  assert.equal(witness.deltaP, 0);
});

test("constant-angular-velocity extrapolation remains on the sphere", function () {
  const history = [
    Core.normalize([1, 0, 0]),
    Core.normalize([Math.cos(0.1), Math.sin(0.1), 0])
  ];
  const predicted = Core.forecastPoint(history, 8);
  close(Core.norm(predicted), 1, 1e-12);
  close(Math.atan2(predicted[1], predicted[0]), 0.9, 1e-12);
});

test("wireframe depth changes create separate visible subpaths", function () {
  const segments = Visuals.splitDepthSegments([
    { x: 0, y: 0, z: 1 },
    { x: 1, y: 0, z: 1 },
    { x: 2, y: 0, z: -1 },
    { x: 3, y: 0, z: -1 },
    { x: 4, y: 0, z: 1 }
  ]);
  assert.equal(segments.front.length, 2);
  assert.equal(segments.back.length, 1);
  assert.deepEqual(segments.front[0].at(-1), [1.5, 0]);
  assert.deepEqual(segments.back[0], [[1.5, 0], [2, 0], [3, 0], [3.5, 0]]);
  assert.deepEqual(segments.front[1][0], [3.5, 0]);
});

test("imported trajectory samples retain source identity and replay", function () {
  function quantize(vector) {
    return vector.map(function (value) {
      return Math.round(value * Core.PROFILE.positionScale);
    });
  }
  const samples = [
    { sequence: 0, point: 0, blochQ: quantize([1, 0, 0]), targetQ: quantize([1, 0, 0]) },
    { sequence: 1, point: 0, blochQ: quantize([0, 1, 0]), targetQ: quantize([0, 1, 0]) },
    { sequence: 2, point: 0, blochQ: quantize([0, 0, 1]), targetQ: quantize([0, 0, 1]) }
  ];
  const sourceSha256 = "a".repeat(64);
  const recorder = new Core.Recorder({
    scenario: "imported",
    points: 1,
    sourceSha256: sourceSha256,
    importedSamples: samples
  });
  while (recorder.hasNext()) recorder.step();
  const document = recorder.exportDocument("unweighted");
  assert.equal(document.config.sourceSha256, sourceSha256);
  assert.equal(document.lastSequence, 2);
  assert.equal(document.frames.every(function (frame) {
    return Boolean(frame.flags & Core.FLAGS.IMPORTED);
  }), true);
  assert.equal(Core.replayDocument(document).ok, true);
});

test("each imported point requires a sequence-zero sample", function () {
  const vector = [Core.PROFILE.positionScale, 0, 0];
  assert.throws(function () {
    return new Core.Recorder({
      scenario: "imported",
      sourceSha256: "b".repeat(64),
      importedSamples: [
        { sequence: 0, point: 0, blochQ: vector, targetQ: vector },
        { sequence: 1, point: 1, blochQ: vector, targetQ: vector }
      ]
    });
  }, /point 1 requires a sequence-zero sample/);
});

test("trajectory WAV output is deterministic and structurally valid", function () {
  const recorder = new Core.Recorder({
    scenario: "braid",
    points: 2,
    gridResolution: 32,
    seed: "AUDIO"
  });
  for (let index = 0; index < 12; index += 1) recorder.step();
  const first = Audio.renderRecording(recorder.frames, { sampleRate: 22050 });
  const second = Audio.renderRecording(recorder.frames, { sampleRate: 22050 });
  assert.equal(first.receipt.wavSha256, second.receipt.wavSha256);
  assert.deepEqual(first.wav, second.wav);
  assert.equal(String.fromCharCode(...first.wav.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...first.wav.slice(8, 12)), "WAVE");
  assert.equal(new DataView(first.wav.buffer).getUint32(24, true), 22050);
  assert.equal(new DataView(first.wav.buffer).getUint16(22, true), 2);
});

test("trajectory WAV includes every source sequence beyond 512", function () {
  const frames = Array.from({ length: 513 }, function (_, sequence) {
    return {
      sequence: sequence,
      point: 0,
      flags: 0,
      gridResolution: 32,
      lutIndex: sequence % (32 * 32),
      errorMicroradians: 0,
      frameSha256: "0".repeat(64)
    };
  });
  const rendered = Audio.renderRecording(frames, { sampleRate: 22050 });
  assert.equal(rendered.receipt.sourceFrameCount, 513);
  assert.equal(rendered.receipt.renderedSequences, 513);
  assert.equal(rendered.receipt.renderedSequenceStart, 0);
  assert.equal(rendered.receipt.renderedSequenceEnd, 512);
  assert.ok(rendered.receipt.sequenceStepMicroseconds < 75000);
});

process.stdout.write("1.." + passed + "\n");
