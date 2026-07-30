// SPDX-License-Identifier: MPL-2.0
(function (global, factory) {
  "use strict";
  const hash = global.BlochHash || (
    typeof require !== "undefined" ? require("./hash.js") : null
  );
  const api = factory(hash);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.BlochCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Hash) {
  "use strict";
  if (!Hash) throw new Error("BlochHash must load before BlochCore.");

  const VERSION = "1.0.0";
  const TAU = Math.PI * 2;
  const ZERO_HASH = "0".repeat(64);
  const DOMAINS = Object.freeze({
    frame: "BLOCH/FRAME/v1",
    window: "BLOCH/GEOMETRY-WINDOW/v1",
    bundle: "BLOCH/GEOMETRY-BUNDLE/v1",
    recording: "BLOCH/RECORDING/v1"
  });
  const FLAGS = Object.freeze({
    MANUAL_IMPULSE: 1,
    AUTO_IMPULSE: 2,
    CONTRACTING: 4,
    FORECAST: 8,
    IMPORTED: 16
  });
  const PROFILE = Object.freeze({
    schema: "bloch.manifold-profile/v1",
    name: "RONIN-ZERO",
    engineVersion: VERSION,
    positionScale: 1000000,
    uvScale: 65535,
    angleScale: 1000000,
    restitutionNumerator: 3,
    restitutionDenominator: 8,
    residualNumerator: 5,
    residualDenominator: 8,
    impulseMicroradians: 480000,
    maximumErrorMicroradians: 1400000,
    shortWindow: 16,
    longWindow: 64,
    windowStride: 1,
    formanMode: "unweighted",
    weightMap: { drift: 1, recovery: 2, impulse: 3 },
    maxFormanAbs: 64,
    maxFormanWindowL1: 32768,
    holonomyEpsilonMicroradians: 5000,
    closureEpsilonMicroradians: 125000,
    learning: "forbidden"
  });
  const SCENARIOS = Object.freeze({
    return: {
      id: "return",
      label: "Natural return",
      period: 96,
      automaticImpulsePeriod: 0,
      initialImpulse: true
    },
    braid: {
      id: "braid",
      label: "Braided manifold",
      period: 192,
      automaticImpulsePeriod: 64,
      initialImpulse: true
    },
    loop: {
      id: "loop",
      label: "Closed holonomy loop",
      period: 64,
      automaticImpulsePeriod: 0,
      initialImpulse: false
    },
    stress: {
      id: "stress",
      label: "Impulse stress",
      period: 128,
      automaticImpulsePeriod: 20,
      initialImpulse: true
    },
    imported: {
      id: "imported",
      label: "Imported trajectory",
      period: 0,
      automaticImpulsePeriod: 0,
      initialImpulse: false
    }
  });

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function add(left, right) {
    return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
  }

  function subtract(left, right) {
    return [left[0] - right[0], left[1] - right[1], left[2] - right[2]];
  }

  function scale(vector, amount) {
    return [vector[0] * amount, vector[1] * amount, vector[2] * amount];
  }

  function dot(left, right) {
    return left[0] * right[0] + left[1] * right[1] + left[2] * right[2];
  }

  function cross(left, right) {
    return [
      left[1] * right[2] - left[2] * right[1],
      left[2] * right[0] - left[0] * right[2],
      left[0] * right[1] - left[1] * right[0]
    ];
  }

  function norm(vector) {
    return Math.hypot(vector[0], vector[1], vector[2]);
  }

  function normalize(vector, fallback) {
    const length = norm(vector);
    if (length < 1e-15) return (fallback || [0, 0, 1]).slice();
    return scale(vector, 1 / length);
  }

  function orthogonalUnit(vector) {
    const unit = normalize(vector);
    const absolute = unit.map(Math.abs);
    const axis = absolute[0] <= absolute[1] && absolute[0] <= absolute[2]
      ? [1, 0, 0]
      : absolute[1] <= absolute[2]
        ? [0, 1, 0]
        : [0, 0, 1];
    return normalize(cross(unit, axis));
  }

  function angleBetween(left, right) {
    return Math.acos(clamp(dot(normalize(left), normalize(right)), -1, 1));
  }

  function rotateAround(vector, axis, angle) {
    const direction = normalize(axis, [0, 0, 1]);
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    return add(
      add(scale(vector, cosine), scale(cross(direction, vector), sine)),
      scale(direction, dot(direction, vector) * (1 - cosine))
    );
  }

  function transportTangent(from, to, tangent) {
    const magnitude = norm(tangent);
    if (magnitude < 1e-15) return [0, 0, 0];
    const axis = cross(from, to);
    const sine = norm(axis);
    const cosine = clamp(dot(from, to), -1, 1);
    let transported;
    if (sine < 1e-12) {
      transported = tangent.slice();
    } else {
      transported = rotateAround(tangent, scale(axis, 1 / sine), Math.atan2(sine, cosine));
    }
    const projected = subtract(transported, scale(to, dot(transported, to)));
    return scale(normalize(projected, tangent), magnitude);
  }

  function expMap(base, tangent) {
    const magnitude = norm(tangent);
    if (magnitude < 1e-15) return base.slice();
    return normalize(add(
      scale(base, Math.cos(magnitude)),
      scale(tangent, Math.sin(magnitude) / magnitude)
    ));
  }

  function logMap(base, point) {
    const from = normalize(base);
    const to = normalize(point);
    const cosine = clamp(dot(from, to), -1, 1);
    const direction = subtract(to, scale(from, dot(from, to)));
    const sine = norm(direction);
    if (sine < 1e-12) {
      return cosine < 0
        ? scale(orthogonalUnit(from), Math.PI)
        : [0, 0, 0];
    }
    return scale(direction, Math.atan2(sine, cosine) / sine);
  }

  function signNotZero(value) {
    return value < 0 ? -1 : 1;
  }

  function octEncode(vector) {
    const point = normalize(vector);
    const inverseL1 = 1 / (Math.abs(point[0]) + Math.abs(point[1]) + Math.abs(point[2]));
    let x = point[0] * inverseL1;
    let y = point[1] * inverseL1;
    const z = point[2] * inverseL1;
    if (z < 0) {
      const oldX = x;
      x = (1 - Math.abs(y)) * signNotZero(oldX);
      y = (1 - Math.abs(oldX)) * signNotZero(y);
    }
    return [clamp(x * 0.5 + 0.5, 0, 1), clamp(y * 0.5 + 0.5, 0, 1)];
  }

  function octDecode(u, v) {
    let x = clamp(u, 0, 1) * 2 - 1;
    let y = clamp(v, 0, 1) * 2 - 1;
    const z = 1 - Math.abs(x) - Math.abs(y);
    if (z < 0) {
      const oldX = x;
      x = (1 - Math.abs(y)) * signNotZero(oldX);
      y = (1 - Math.abs(oldX)) * signNotZero(y);
    }
    return normalize([x, y, z]);
  }

  function gridCell(vector, resolution) {
    const uv = octEncode(vector);
    const column = clamp(Math.floor(uv[0] * resolution), 0, resolution - 1);
    const row = clamp(Math.floor(uv[1] * resolution), 0, resolution - 1);
    return {
      u: uv[0],
      v: uv[1],
      column: column,
      row: row,
      index: row * resolution + column
    };
  }

  function buildLut(resolution) {
    const size = normalizeResolution(resolution);
    const coordinates = new Int32Array(size * size * 3);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        const point = octDecode((column + 0.5) / size, (row + 0.5) / size);
        const offset = (row * size + column) * 3;
        coordinates[offset] = Math.round(point[0] * PROFILE.positionScale);
        coordinates[offset + 1] = Math.round(point[1] * PROFILE.positionScale);
        coordinates[offset + 2] = Math.round(point[2] * PROFILE.positionScale);
      }
    }
    return {
      schema: "bloch.octahedral-lut/v1",
      resolution: size,
      positionScale: PROFILE.positionScale,
      coordinates: coordinates
    };
  }

  function lutDocument(lut) {
    const entries = [];
    for (let index = 0; index < lut.resolution * lut.resolution; index += 1) {
      const offset = index * 3;
      entries.push({
        index: index,
        x: lut.coordinates[offset],
        y: lut.coordinates[offset + 1],
        z: lut.coordinates[offset + 2]
      });
    }
    const core = {
      schema: lut.schema,
      resolution: lut.resolution,
      positionScale: lut.positionScale,
      entries: entries
    };
    return Object.assign({}, core, {
      lutSha256: Hash.domainHash("BLOCH/OCTAHEDRAL-LUT/v1", core)
    });
  }

  function normalizeResolution(value) {
    const allowed = [8, 16, 32, 64, 128];
    const number = Math.trunc(Number(value));
    return allowed.indexOf(number) >= 0 ? number : 32;
  }

  function normalizeImportedSamples(value) {
    if (!Array.isArray(value) || value.length > 65536) return [];
    const output = [];
    for (let index = 0; index < value.length; index += 1) {
      const row = value[index];
      if (!row || typeof row !== "object") return [];
      const sequence = Number(row.sequence);
      const point = Number(row.point);
      if (
        !Number.isSafeInteger(sequence)
        || sequence < 0
        || sequence > 1000000
        || !Number.isSafeInteger(point)
        || point < 0
        || point > 15
      ) return [];
      const blochQ = Array.isArray(row.blochQ) ? row.blochQ : [];
      const targetQ = Array.isArray(row.targetQ) ? row.targetQ : blochQ;
      if (
        blochQ.length !== 3
        || targetQ.length !== 3
        || blochQ.concat(targetQ).some(function (coordinate) {
          return !Number.isSafeInteger(coordinate)
            || Math.abs(coordinate) > PROFILE.positionScale;
        })
      ) return [];
      output.push({
        sequence: sequence,
        point: point,
        blochQ: blochQ.slice(),
        targetQ: targetQ.slice()
      });
    }
    output.sort(function (left, right) {
      return left.sequence - right.sequence || left.point - right.point;
    });
    const unique = new Set();
    for (let index = 0; index < output.length; index += 1) {
      const key = output[index].sequence + ":" + output[index].point;
      if (unique.has(key)) return [];
      unique.add(key);
    }
    return output;
  }

  function normalizeConfig(input) {
    const value = input || {};
    const importedSamples = normalizeImportedSamples(value.importedSamples);
    const importedRequested = value.scenario === "imported";
    if (importedRequested && !importedSamples.length) {
      throw new Error("Imported scenario requires valid trajectory samples.");
    }
    const importedPoints = importedSamples.reduce(function (maximum, row) {
      return Math.max(maximum, row.point + 1);
    }, 0);
    if (importedRequested) {
      const initialPoints = new Set(importedSamples.filter(function (row) {
        return row.sequence === 0;
      }).map(function (row) {
        return row.point;
      }));
      for (let point = 0; point < importedPoints; point += 1) {
        if (!initialPoints.has(point)) {
          throw new Error(
            "Imported point " + point + " requires a sequence-zero sample."
          );
        }
      }
    }
    const scenario = importedRequested
      ? "imported"
      : SCENARIOS[value.scenario] && value.scenario !== "imported"
        ? value.scenario
        : "braid";
    const pointOptions = [1, 2, 4, 8, 16];
    const requestedPoints = Math.trunc(Number(value.points));
    const points = scenario === "imported"
      ? importedPoints
      : pointOptions.indexOf(requestedPoints) >= 0 ? requestedPoints : 4;
    const sourceSha256 = scenario === "imported"
      && typeof value.sourceSha256 === "string"
      && /^[0-9a-f]{64}$/.test(value.sourceSha256)
      ? value.sourceSha256
      : null;
    return {
      schema: "bloch.recording-config/v1",
      scenario: scenario,
      gridResolution: normalizeResolution(value.gridResolution),
      points: points,
      seed: String(value.seed || "RONIN-42").slice(0, 128),
      forecastHorizon: clamp(Math.trunc(Number(value.forecastHorizon)) || 8, 1, 32),
      tickMilliseconds: clamp(Math.trunc(Number(value.tickMilliseconds)) || 80, 20, 1000),
      sourceSha256: sourceSha256,
      importedSamples: scenario === "imported" ? importedSamples : []
    };
  }

  function fnv1a(text) {
    const bytes = Hash.textBytes(text);
    let value = 0x811c9dc5;
    for (let index = 0; index < bytes.length; index += 1) {
      value ^= bytes[index];
      value = Math.imul(value, 0x01000193);
    }
    return value >>> 0;
  }

  function randomVector(key) {
    let state = fnv1a(key) || 0x9e3779b9;
    function next() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state / 0x100000000;
    }
    return normalize([next() * 2 - 1, next() * 2 - 1, next() * 2 - 1]);
  }

  function targetAt(scenarioId, sequence, pointIndex, pointCount) {
    const scenario = SCENARIOS[scenarioId] || SCENARIOS.braid;
    const offset = TAU * pointIndex / Math.max(1, pointCount);
    if (scenario.id === "return") {
      const latitude = 0.58 * Math.sin(offset * 1.5);
      return normalize([
        Math.cos(latitude) * Math.cos(offset),
        Math.cos(latitude) * Math.sin(offset),
        Math.sin(latitude)
      ]);
    }
    const phase = TAU * (sequence % scenario.period) / scenario.period + offset;
    if (scenario.id === "loop") {
      const latitude = 0.38 * Math.sin(offset);
      return normalize([
        Math.cos(latitude) * Math.cos(phase),
        Math.cos(latitude) * Math.sin(phase),
        Math.sin(latitude)
      ]);
    }
    if (scenario.id === "stress") {
      const latitude = 0.72 * Math.sin(phase * 3 + offset * 0.5);
      return normalize([
        Math.cos(latitude) * Math.cos(phase * 1.25),
        Math.cos(latitude) * Math.sin(phase * 1.25),
        Math.sin(latitude)
      ]);
    }
    const latitude = 0.54 * Math.sin(phase * 2 + offset * 0.75);
    return normalize([
      Math.cos(latitude) * Math.cos(phase),
      Math.cos(latitude) * Math.sin(phase),
      Math.sin(latitude)
    ]);
  }

  function tangentImpulse(base, key, microradians) {
    const random = randomVector(key);
    const tangent = subtract(random, scale(base, dot(random, base)));
    return scale(
      normalize(tangent, orthogonalUnit(base)),
      microradians / PROFILE.angleScale
    );
  }

  function clampTangent(tangent) {
    const maximum = PROFILE.maximumErrorMicroradians / PROFILE.angleScale;
    const magnitude = norm(tangent);
    return magnitude > maximum ? scale(tangent, maximum / magnitude) : tangent;
  }

  function forecastPoint(history, horizon) {
    if (!history || history.length < 2) return history && history.length
      ? history[history.length - 1].slice()
      : [0, 0, 1];
    const previous = history[history.length - 2];
    const current = history[history.length - 1];
    const axis = cross(previous, current);
    const sine = norm(axis);
    const cosine = clamp(dot(previous, current), -1, 1);
    if (sine < 1e-12) return current.slice();
    return normalize(rotateAround(
      current,
      scale(axis, 1 / sine),
      Math.atan2(sine, cosine) * horizon
    ));
  }

  function quantizedPoint(vector) {
    return vector.map(function (value) {
      return Math.round(value * PROFILE.positionScale);
    });
  }

  function frameCore(recorder, pointState, pointIndex, flags, previousError) {
    const actualCell = gridCell(pointState.actual, recorder.config.gridResolution);
    const targetCell = gridCell(pointState.target, recorder.config.gridResolution);
    const predicted = forecastPoint(pointState.history, recorder.config.forecastHorizon);
    const forecastCell = gridCell(predicted, recorder.config.gridResolution);
    const errorMicroradians = Math.round(
      angleBetween(pointState.actual, pointState.target) * PROFILE.angleScale
    );
    const recoveryMicroradians = previousError === null
      ? 0
      : previousError - errorMicroradians;
    return {
      schema: "bloch.encoded-frame/v1",
      engineVersion: VERSION,
      sequence: recorder.sequence,
      point: pointIndex,
      flags: flags,
      gridResolution: recorder.config.gridResolution,
      lutIndex: actualCell.index,
      targetLutIndex: targetCell.index,
      forecastLutIndex: forecastCell.index,
      uvQ: [
        Math.round(actualCell.u * PROFILE.uvScale),
        Math.round(actualCell.v * PROFILE.uvScale)
      ],
      blochQ: quantizedPoint(pointState.actual),
      targetQ: quantizedPoint(pointState.target),
      errorMicroradians: errorMicroradians,
      recoveryMicroradians: recoveryMicroradians,
      forecastHorizon: recorder.config.forecastHorizon,
      previousFrameSha256: recorder.headHash
    };
  }

  function makeFrame(recorder, pointState, pointIndex, flags, previousError) {
    const core = frameCore(recorder, pointState, pointIndex, flags, previousError);
    return Object.assign({}, core, {
      frameSha256: Hash.domainHash(DOMAINS.frame, core)
    });
  }

  function unquantized(frame, key) {
    return frame[key].map(function (value) {
      return value / PROFILE.positionScale;
    });
  }

  function edgeClass(frame) {
    if (frame.flags & (FLAGS.MANUAL_IMPULSE | FLAGS.AUTO_IMPULSE)) return "impulse";
    if (frame.flags & FLAGS.CONTRACTING) return "recovery";
    return "drift";
  }

  function transitionGraph(frames, options) {
    const mode = options && options.formanMode === "weighted"
      ? "weighted"
      : "unweighted";
    const grouped = new Map();
    frames.forEach(function (frame) {
      if (!grouped.has(frame.point)) grouped.set(frame.point, []);
      grouped.get(frame.point).push(frame);
    });
    const edges = [];
    const vertices = new Set();
    Array.from(grouped.keys()).sort(function (a, b) { return a - b; }).forEach(function (point) {
      const path = grouped.get(point).slice().sort(function (a, b) {
        return a.sequence - b.sequence;
      });
      for (let index = 1; index < path.length; index += 1) {
        const left = path[index - 1];
        const right = path[index];
        const kind = edgeClass(right);
        const weight = mode === "weighted" ? PROFILE.weightMap[kind] : 1;
        vertices.add(left.lutIndex);
        vertices.add(right.lutIndex);
        edges.push({
          source: left.lutIndex,
          target: right.lutIndex,
          point: point,
          sequence: right.sequence,
          kind: kind,
          weight: weight
        });
      }
    });
    return {
      mode: mode,
      vertices: Array.from(vertices).sort(function (a, b) { return a - b; }),
      edges: edges
    };
  }

  function formanWitness(graph) {
    const degree = new Map(graph.vertices.map(function (vertex) {
      return [vertex, 0];
    }));
    graph.edges.forEach(function (edge) {
      const amount = edge.weight;
      if (edge.source === edge.target) {
        degree.set(edge.source, (degree.get(edge.source) || 0) + 2 * amount);
      } else {
        degree.set(edge.source, (degree.get(edge.source) || 0) + amount);
        degree.set(edge.target, (degree.get(edge.target) || 0) + amount);
      }
    });
    let maximum = 0;
    let l1 = 0;
    const entries = graph.edges.map(function (edge) {
      const value = 4 - (degree.get(edge.source) || 0) - (degree.get(edge.target) || 0);
      maximum = Math.max(maximum, Math.abs(value));
      l1 += Math.abs(value) * edge.weight;
      return {
        source: edge.source,
        target: edge.target,
        sequence: edge.sequence,
        point: edge.point,
        weight: edge.weight,
        forman: value
      };
    });
    return {
      schema: "bloch.forman-witness/v1",
      mode: graph.mode,
      formula: "4-degree(source)-degree(target)",
      weightSemantics: graph.mode === "weighted"
        ? "pinned integer parallel-edge multiplicity"
        : "unit edge",
      maxAbs: maximum,
      windowL1: l1,
      maxFormanAbs: PROFILE.maxFormanAbs,
      maxFormanWindowL1: PROFILE.maxFormanWindowL1,
      ok: maximum <= PROFILE.maxFormanAbs && l1 <= PROFILE.maxFormanWindowL1,
      entries: entries
    };
  }

  function spectralWitness(graph) {
    const adjacency = new Map();
    const degree = new Map(graph.vertices.map(function (vertex) {
      return [vertex, 0];
    }));
    graph.vertices.forEach(function (vertex) {
      adjacency.set(vertex, new Map());
    });
    graph.edges.forEach(function (edge) {
      if (edge.source === edge.target) return;
      const amount = edge.weight;
      degree.set(edge.source, (degree.get(edge.source) || 0) + amount);
      degree.set(edge.target, (degree.get(edge.target) || 0) + amount);
      adjacency.get(edge.source).set(
        edge.target,
        (adjacency.get(edge.source).get(edge.target) || 0) + amount
      );
      adjacency.get(edge.target).set(
        edge.source,
        (adjacency.get(edge.target).get(edge.source) || 0) + amount
      );
    });
    let traceL = 0;
    let traceL2 = 0;
    graph.vertices.forEach(function (vertex) {
      const d = degree.get(vertex) || 0;
      traceL += d;
      traceL2 += d * d;
      adjacency.get(vertex).forEach(function (amount) {
        traceL2 += amount * amount;
      });
    });
    let components = 0;
    const visited = new Set();
    graph.vertices.forEach(function (start) {
      if (visited.has(start)) return;
      components += 1;
      const pending = [start];
      visited.add(start);
      while (pending.length) {
        const vertex = pending.pop();
        adjacency.get(vertex).forEach(function (_, neighbour) {
          if (!visited.has(neighbour)) {
            visited.add(neighbour);
            pending.push(neighbour);
          }
        });
      }
    });
    const core = {
      schema: "bloch.spectral-moment-witness/v1",
      projection: "undirected-transition-multigraph-laplacian",
      vertexCount: graph.vertices.length,
      edgeMultiplicity: graph.edges.reduce(function (sum, edge) {
        return sum + edge.weight;
      }, 0),
      connectedComponents: components,
      traceL: traceL,
      traceL2: traceL2
    };
    return Object.assign({}, core, {
      spectralSha256: Hash.domainHash("BLOCH/SPECTRAL-MOMENTS/v1", core),
      ok: true
    });
  }

  function determinant(left, middle, right) {
    return dot(left, cross(middle, right));
  }

  function triangleSolidAngle(left, middle, right) {
    const numerator = determinant(left, middle, right);
    const denominator = 1
      + dot(left, middle)
      + dot(middle, right)
      + dot(right, left);
    return 2 * Math.atan2(numerator, denominator);
  }

  function polygonBerryPhase(points) {
    if (points.length < 3) return 0;
    const anchor = points[0];
    let solidAngle = 0;
    for (let index = 1; index < points.length - 1; index += 1) {
      solidAngle += triangleSolidAngle(anchor, points[index], points[index + 1]);
    }
    return -solidAngle / 2;
  }

  function wrapPhase(value) {
    let output = value;
    while (output > Math.PI) output -= TAU;
    while (output < -Math.PI) output += TAU;
    return output;
  }

  function holonomyWitness(frames) {
    const grouped = new Map();
    frames.forEach(function (frame) {
      if (!grouped.has(frame.point)) grouped.set(frame.point, []);
      grouped.get(frame.point).push(frame);
    });
    const residuals = [];
    Array.from(grouped.keys()).sort(function (a, b) { return a - b; }).forEach(function (point) {
      const path = grouped.get(point).slice().sort(function (a, b) {
        return a.sequence - b.sequence;
      });
      if (path.length < 3) return;
      const actual = path.map(function (frame) {
        return normalize(unquantized(frame, "blochQ"));
      });
      const target = path.map(function (frame) {
        return normalize(unquantized(frame, "targetQ"));
      });
      const targetClosure = Math.round(
        angleBetween(target[0], target[target.length - 1]) * PROFILE.angleScale
      );
      const actualClosure = Math.round(
        angleBetween(actual[0], actual[actual.length - 1]) * PROFILE.angleScale
      );
      const closed = targetClosure <= PROFILE.closureEpsilonMicroradians;
      const targetBerry = closed ? polygonBerryPhase(target) : 0;
      const actualBerry = closed ? polygonBerryPhase(actual) : 0;
      const residual = closed ? wrapPhase(actualBerry - targetBerry) : 0;
      residuals.push({
        point: point,
        closed: closed,
        targetClosureMicroradians: targetClosure,
        actualClosureMicroradians: actualClosure,
        targetBerryMicroradians: Math.round(targetBerry * PROFILE.angleScale),
        actualBerryMicroradians: Math.round(actualBerry * PROFILE.angleScale),
        residualMicroradians: Math.round(residual * PROFILE.angleScale)
      });
    });
    const maximum = residuals.reduce(function (value, row) {
      return Math.max(value, Math.abs(row.residualMicroradians));
    }, 0);
    const closedLoops = residuals.filter(function (row) { return row.closed; }).length;
    return {
      schema: "bloch.holonomy-witness/v1",
      method: "discrete-Berry-phase-relative-to-reference",
      closureEpsilonMicroradians: PROFILE.closureEpsilonMicroradians,
      residualEpsilonMicroradians: PROFILE.holonomyEpsilonMicroradians,
      closedLoops: closedLoops,
      residuals: residuals,
      maxResidualMicroradians: maximum,
      deltaP: closedLoops && maximum > PROFILE.holonomyEpsilonMicroradians ? 1 : 0
    };
  }

  function framesForWindow(frames, lastSequence, windowSize) {
    const first = Math.max(0, lastSequence - windowSize);
    return frames.filter(function (frame) {
      return frame.sequence >= first && frame.sequence <= lastSequence;
    });
  }

  function geometryWindow(frames, lastSequence, windowSize, formanMode) {
    const selected = framesForWindow(frames, lastSequence, windowSize);
    const graph = transitionGraph(selected, { formanMode: formanMode });
    const forman = formanWitness(graph);
    const spectral = spectralWitness(graph);
    const holonomy = holonomyWitness(selected);
    const core = {
      schema: "bloch.geometry-window/v1",
      size: windowSize,
      startSequence: selected.length
        ? Math.min.apply(null, selected.map(function (frame) { return frame.sequence; }))
        : 0,
      endSequence: lastSequence,
      graph: {
        mode: graph.mode,
        vertices: graph.vertices.length,
        edges: graph.edges.length,
        edgeMultiplicity: graph.edges.reduce(function (sum, edge) {
          return sum + edge.weight;
        }, 0)
      },
      forman: forman,
      spectral: spectral,
      holonomy: holonomy,
      learning: PROFILE.learning,
      ok: forman.ok && spectral.ok && holonomy.deltaP === 0
    };
    return Object.assign({}, core, {
      windowSha256: Hash.domainHash(DOMAINS.window, core)
    });
  }

  function geometryBundle(frames, lastSequence, formanMode) {
    const core = {
      schema: "bloch.geometry-bundle/v1",
      profile: PROFILE.schema,
      engineVersion: VERSION,
      formanMode: formanMode === "weighted" ? "weighted" : "unweighted",
      short: geometryWindow(
        frames,
        lastSequence,
        PROFILE.shortWindow,
        formanMode
      ),
      long: geometryWindow(
        frames,
        lastSequence,
        PROFILE.longWindow,
        formanMode
      )
    };
    core.geomOk = core.short.ok && core.long.ok;
    return Object.assign({}, core, {
      bundleSha256: Hash.domainHash(DOMAINS.bundle, core)
    });
  }

  function encodeBinary(frames, gridResolution) {
    const headerBytes = 32;
    const recordBytes = 64;
    const output = new Uint8Array(headerBytes + frames.length * recordBytes);
    const view = new DataView(output.buffer);
    output.set([0x42, 0x4c, 0x53, 0x46], 0);
    view.setUint16(4, 1, true);
    view.setUint16(6, recordBytes, true);
    view.setUint32(8, frames.length, true);
    view.setUint16(12, gridResolution, true);
    view.setUint32(16, PROFILE.positionScale, true);
    view.setUint32(20, PROFILE.angleScale, true);
    frames.forEach(function (frame, index) {
      const offset = headerBytes + index * recordBytes;
      view.setUint32(offset, frame.sequence, true);
      view.setUint16(offset + 4, frame.point, true);
      view.setUint16(offset + 6, frame.flags, true);
      view.setUint32(offset + 8, frame.lutIndex, true);
      view.setUint32(offset + 12, frame.targetLutIndex, true);
      view.setUint32(offset + 16, frame.forecastLutIndex, true);
      frame.blochQ.forEach(function (value, coordinate) {
        view.setInt32(offset + 20 + coordinate * 4, value, true);
      });
      frame.targetQ.forEach(function (value, coordinate) {
        view.setInt32(offset + 32 + coordinate * 4, value, true);
      });
      view.setUint32(offset + 44, frame.errorMicroradians, true);
      view.setInt32(offset + 48, frame.recoveryMicroradians, true);
      const hashPrefix = frame.frameSha256.slice(0, 24);
      for (let byte = 0; byte < 12; byte += 1) {
        output[offset + 52 + byte] = parseInt(hashPrefix.slice(byte * 2, byte * 2 + 2), 16);
      }
    });
    return output;
  }

  function verifyFrames(frames) {
    if (!Array.isArray(frames)) {
      return { ok: false, index: 0, reason: "frames" };
    }
    let previous = ZERO_HASH;
    for (let index = 0; index < frames.length; index += 1) {
      try {
        const frame = frames[index];
        if (!frame || typeof frame !== "object") {
          return { ok: false, index: index, reason: "frame" };
        }
        if (frame.previousFrameSha256 !== previous) {
          return { ok: false, index: index, reason: "lineage" };
        }
        const core = Object.assign({}, frame);
        const supplied = core.frameSha256;
        delete core.frameSha256;
        const expected = Hash.domainHash(DOMAINS.frame, core);
        if (supplied !== expected) {
          return { ok: false, index: index, reason: "hash" };
        }
        previous = supplied;
      } catch (_error) {
        return { ok: false, index: index, reason: "frame-canonical" };
      }
    }
    return { ok: true, headHash: previous };
  }

  class Recorder {
    constructor(input) {
      this.config = normalizeConfig(input);
      this.lut = buildLut(this.config.gridResolution);
      this.reset();
    }

    reset() {
      this.sequence = 0;
      this.frames = [];
      this.headHash = ZERO_HASH;
      this.manualEvents = [];
      this.pendingPoints = new Set();
      this.importedIndex = new Map();
      this.lastImportedSequence = 0;
      if (this.config.scenario === "imported") {
        this.config.importedSamples.forEach((sample) => {
          this.importedIndex.set(sample.sequence + ":" + sample.point, sample);
          this.lastImportedSequence = Math.max(
            this.lastImportedSequence,
            sample.sequence
          );
        });
      }
      this.points = Array.from({ length: this.config.points }, (_, point) => {
        const imported = this.config.scenario === "imported"
          ? this.initialImportedSample(point)
          : null;
        const target = imported
          ? normalize(imported.targetQ)
          : targetAt(
            this.config.scenario,
            0,
            point,
            this.config.points
          );
        const actual = imported ? normalize(imported.blochQ) : target.slice();
        return {
          target: target,
          actual: actual,
          error: logMap(target, actual),
          history: [actual.slice()],
          previousError: null
        };
      });
      this.recordCurrent(this.config.scenario === "imported" ? FLAGS.IMPORTED : 0);
      return this;
    }

    initialImportedSample(point) {
      return this.importedIndex.get("0:" + point) || null;
    }

    hasNext() {
      return this.config.scenario !== "imported"
        || this.sequence < this.lastImportedSequence;
    }

    recordCurrent(flagsByPoint) {
      this.points.forEach((pointState, point) => {
        const flags = typeof flagsByPoint === "number"
          ? flagsByPoint
          : (flagsByPoint.get(point) || 0);
        const frame = makeFrame(
          this,
          pointState,
          point,
          flags,
          pointState.previousError
        );
        pointState.previousError = frame.errorMicroradians;
        this.frames.push(frame);
        this.headHash = frame.frameSha256;
      });
    }

    queueImpulse(point) {
      if (this.config.scenario === "imported") return false;
      if (point === undefined || point === null) {
        for (let index = 0; index < this.config.points; index += 1) {
          this.pendingPoints.add(index);
        }
      } else {
        const selected = Math.trunc(Number(point));
        if (selected >= 0 && selected < this.config.points) {
          this.pendingPoints.add(selected);
        }
      }
      return true;
    }

    autoImpulse(sequence, point) {
      const scenario = SCENARIOS[this.config.scenario];
      if (sequence === 1 && scenario.initialImpulse) return true;
      return Boolean(
        scenario.automaticImpulsePeriod
        && sequence > 1
        && sequence % scenario.automaticImpulsePeriod === 0
        && point === (sequence / scenario.automaticImpulsePeriod) % this.config.points
      );
    }

    step() {
      if (this.config.scenario === "imported") return this.stepImported();
      this.sequence += 1;
      const flagsByPoint = new Map();
      this.points.forEach((pointState, point) => {
        const previousTarget = pointState.target;
        const nextTarget = targetAt(
          this.config.scenario,
          this.sequence,
          point,
          this.config.points
        );
        let error = transportTangent(previousTarget, nextTarget, pointState.error);
        const beforeContraction = norm(error);
        error = scale(
          error,
          PROFILE.residualNumerator / PROFILE.residualDenominator
        );
        let flags = beforeContraction > 1e-12 ? FLAGS.CONTRACTING : 0;
        const manual = this.pendingPoints.has(point);
        const automatic = this.autoImpulse(this.sequence, point);
        if (manual || automatic) {
          const kind = manual ? "manual" : "auto";
          error = add(error, tangentImpulse(
            nextTarget,
            [
              this.config.seed,
              kind,
              this.sequence,
              point
            ].join(":"),
            PROFILE.impulseMicroradians
          ));
          flags |= manual ? FLAGS.MANUAL_IMPULSE : FLAGS.AUTO_IMPULSE;
          if (manual) {
            this.manualEvents.push({
              sequence: this.sequence,
              point: point,
              impulseMicroradians: PROFILE.impulseMicroradians
            });
          }
        }
        error = clampTangent(error);
        pointState.target = nextTarget;
        pointState.error = error;
        pointState.actual = expMap(nextTarget, error);
        pointState.history.push(pointState.actual.slice());
        if (pointState.history.length > 160) pointState.history.shift();
        if (pointState.history.length >= 2) flags |= FLAGS.FORECAST;
        flagsByPoint.set(point, flags);
      });
      this.pendingPoints.clear();
      this.recordCurrent(flagsByPoint);
      return this.latestFrames();
    }

    stepImported() {
      if (!this.hasNext()) return this.latestFrames();
      this.sequence += 1;
      const flagsByPoint = new Map();
      this.points.forEach((pointState, point) => {
        const sample = this.importedIndex.get(this.sequence + ":" + point);
        if (sample) {
          pointState.target = normalize(sample.targetQ);
          pointState.actual = normalize(sample.blochQ);
          pointState.error = logMap(pointState.target, pointState.actual);
        }
        pointState.history.push(pointState.actual.slice());
        if (pointState.history.length > 160) pointState.history.shift();
        flagsByPoint.set(
          point,
          FLAGS.IMPORTED | (pointState.history.length >= 2 ? FLAGS.FORECAST : 0)
        );
      });
      this.recordCurrent(flagsByPoint);
      return this.latestFrames();
    }

    latestFrames() {
      return this.frames.slice(-this.config.points);
    }

    geometry(formanMode) {
      return geometryBundle(this.frames, this.sequence, formanMode);
    }

    exportDocument(formanMode) {
      const geometry = this.geometry(formanMode);
      const core = {
        schema: "bloch.recording/v1",
        application: "BLOCH Deterministic Manifold State-Space Lab",
        engineVersion: VERSION,
        determinism: "replay-safe-quantized-identity",
        claimBoundary: "Classical Bloch-vector trajectory model; not quantum hardware telemetry or proof of fault-tolerant quantum error correction.",
        config: this.config,
        profile: PROFILE,
        manualEvents: this.manualEvents.slice(),
        frameCount: this.frames.length,
        lastSequence: this.sequence,
        headFrameSha256: this.headHash,
        frames: this.frames.slice(),
        geometry: geometry
      };
      return Object.assign({}, core, {
        recordingSha256: Hash.domainHash(DOMAINS.recording, core)
      });
    }
  }

  function verifyDocument(document) {
    try {
      if (!document || document.schema !== "bloch.recording/v1") {
        return { ok: false, reason: "schema" };
      }
      const core = Object.assign({}, document);
      const supplied = core.recordingSha256;
      delete core.recordingSha256;
      const expected = Hash.domainHash(DOMAINS.recording, core);
      if (supplied !== expected) return { ok: false, reason: "recording-hash" };
      const frames = verifyFrames(document.frames);
      if (!frames.ok) return frames;
      if (
        frames.headHash !== document.headFrameSha256
        || document.frameCount !== document.frames.length
      ) {
        return { ok: false, reason: "summary" };
      }
      return { ok: true, headHash: frames.headHash };
    } catch (_error) {
      return { ok: false, reason: "document-canonical" };
    }
  }

  function replayDocument(document, formanMode) {
    const verified = verifyDocument(document);
    if (!verified.ok) return verified;
    try {
      const recorder = new Recorder(document.config);
      const events = new Map();
      document.manualEvents.forEach(function (event) {
        if (!events.has(event.sequence)) events.set(event.sequence, []);
        events.get(event.sequence).push(event.point);
      });
      for (let sequence = 1; sequence <= document.lastSequence; sequence += 1) {
        (events.get(sequence) || []).forEach(function (point) {
          recorder.queueImpulse(point);
        });
        recorder.step();
      }
      const mode = formanMode || document.geometry.formanMode;
      const replayed = recorder.exportDocument(mode);
      if (
        replayed.headFrameSha256 !== document.headFrameSha256
        || replayed.recordingSha256 !== document.recordingSha256
      ) {
        return { ok: false, reason: "replay-mismatch", recorder: recorder };
      }
      return { ok: true, recorder: recorder, document: replayed };
    } catch (_error) {
      return { ok: false, reason: "replay-invalid" };
    }
  }

  return Object.freeze({
    VERSION: VERSION,
    TAU: TAU,
    FLAGS: FLAGS,
    PROFILE: PROFILE,
    SCENARIOS: SCENARIOS,
    Recorder: Recorder,
    add: add,
    angleBetween: angleBetween,
    buildLut: buildLut,
    clamp: clamp,
    cross: cross,
    dot: dot,
    encodeBinary: encodeBinary,
    expMap: expMap,
    forecastPoint: forecastPoint,
    formanWitness: formanWitness,
    geometryBundle: geometryBundle,
    gridCell: gridCell,
    holonomyWitness: holonomyWitness,
    logMap: logMap,
    lutDocument: lutDocument,
    norm: norm,
    normalize: normalize,
    normalizeConfig: normalizeConfig,
    octDecode: octDecode,
    octEncode: octEncode,
    replayDocument: replayDocument,
    scale: scale,
    spectralWitness: spectralWitness,
    targetAt: targetAt,
    transitionGraph: transitionGraph,
    transportTangent: transportTangent,
    verifyDocument: verifyDocument,
    verifyFrames: verifyFrames
  });
});
