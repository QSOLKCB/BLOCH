// SPDX-License-Identifier: MPL-2.0
(function (global, factory) {
  "use strict";
  const core = global.BlochCore || (
    typeof require !== "undefined" ? require("./bloch-core.js") : null
  );
  const api = factory(core);
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.BlochVisuals = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";
  if (!Core) throw new Error("BlochCore must load before BlochVisuals.");

  const COLORS = Object.freeze({
    background: "#0d1011",
    panel: "#121719",
    grid: "#344043",
    gridFaint: "#222b2d",
    text: "#d6d0c0",
    muted: "#7d8989",
    target: "#c28a43",
    actual: "#72aaa4",
    forecast: "#b7ad91",
    impulse: "#9c5742",
    recovery: "#607e79",
    zero: "#8f958b"
  });

  function clamp(value, minimum, maximum) {
    return Math.max(minimum, Math.min(maximum, value));
  }

  function resizeCanvas(canvas) {
    const bounds = canvas.getBoundingClientRect();
    const width = Math.max(240, Math.round(bounds.width || canvas.width || 640));
    const height = Math.max(180, Math.round(bounds.height || canvas.height || 400));
    const dpr = clamp(globalThis.devicePixelRatio || 1, 1, 2);
    if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    }
    const context = canvas.getContext("2d");
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { context: context, width: width, height: height, dpr: dpr };
  }

  function clear(view) {
    view.context.fillStyle = COLORS.background;
    view.context.fillRect(0, 0, view.width, view.height);
  }

  function line(context, points, style, width, alpha) {
    if (!points.length) return;
    context.save();
    context.beginPath();
    context.moveTo(points[0][0], points[0][1]);
    for (let index = 1; index < points.length; index += 1) {
      context.lineTo(points[index][0], points[index][1]);
    }
    context.strokeStyle = style;
    context.lineWidth = width || 1;
    context.globalAlpha = alpha === undefined ? 1 : alpha;
    context.stroke();
    context.restore();
  }

  function splitDepthSegments(projectedPoints) {
    const layers = { front: [], back: [] };
    let active = null;
    let previous = null;
    projectedPoints.forEach(function (projected) {
      const side = projected.z >= 0 ? "front" : "back";
      const coordinate = [projected.x, projected.y];
      if (!active) {
        active = { side: side, points: [coordinate] };
        layers[side].push(active.points);
      } else if (active.side === side) {
        active.points.push(coordinate);
      } else {
        const denominator = Math.abs(previous.z) + Math.abs(projected.z);
        const ratio = denominator > 0
          ? Math.abs(previous.z) / denominator
          : 0.5;
        const boundary = [
          previous.x + (projected.x - previous.x) * ratio,
          previous.y + (projected.y - previous.y) * ratio
        ];
        active.points.push(boundary);
        active = { side: side, points: [boundary, coordinate] };
        layers[side].push(active.points);
      }
      previous = projected;
    });
    return layers;
  }

  function label(context, text, x, y, color, align) {
    context.save();
    context.fillStyle = color || COLORS.muted;
    context.font = "11px ui-monospace, SFMono-Regular, Consolas, monospace";
    context.textAlign = align || "left";
    context.fillText(text, x, y);
    context.restore();
  }

  class SphereView {
    constructor(canvas, onViewChange) {
      this.canvas = canvas;
      this.yaw = -0.62;
      this.pitch = 0.34;
      this.zoom = 1;
      this.drag = null;
      this.onViewChange = typeof onViewChange === "function"
        ? onViewChange
        : function () {};
      this.bind();
    }

    bind() {
      this.canvas.addEventListener("pointerdown", (event) => {
        this.drag = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          yaw: this.yaw,
          pitch: this.pitch
        };
        this.canvas.setPointerCapture(event.pointerId);
      });
      this.canvas.addEventListener("pointermove", (event) => {
        if (!this.drag || this.drag.id !== event.pointerId) return;
        this.yaw = this.drag.yaw + (event.clientX - this.drag.x) * 0.009;
        this.pitch = clamp(
          this.drag.pitch + (event.clientY - this.drag.y) * 0.009,
          -1.35,
          1.35
        );
        this.onViewChange();
      });
      const release = (event) => {
        if (this.drag && this.drag.id === event.pointerId) this.drag = null;
      };
      this.canvas.addEventListener("pointerup", release);
      this.canvas.addEventListener("pointercancel", release);
      this.canvas.addEventListener("wheel", (event) => {
        event.preventDefault();
        this.zoom = clamp(this.zoom * Math.exp(-event.deltaY * 0.001), 0.7, 1.7);
        this.onViewChange();
      }, { passive: false });
    }

    rotate(point) {
      const cosineYaw = Math.cos(this.yaw);
      const sineYaw = Math.sin(this.yaw);
      const cosinePitch = Math.cos(this.pitch);
      const sinePitch = Math.sin(this.pitch);
      const x = point[0] * cosineYaw + point[2] * sineYaw;
      const zYaw = -point[0] * sineYaw + point[2] * cosineYaw;
      const y = point[1] * cosinePitch - zYaw * sinePitch;
      const z = point[1] * sinePitch + zYaw * cosinePitch;
      return [x, y, z];
    }

    project(point, view) {
      const rotated = this.rotate(point);
      const radius = Math.min(view.width, view.height) * 0.39 * this.zoom;
      const perspective = 1 / (2.8 - rotated[2] * 0.42);
      const scale = radius * 2.55 * perspective;
      return {
        x: view.width * 0.5 + rotated[0] * scale,
        y: view.height * 0.5 - rotated[1] * scale,
        z: rotated[2],
        scale: scale
      };
    }

    curve(view, builder, color, alpha) {
      const projectedPoints = [];
      for (let index = 0; index <= 96; index += 1) {
        const point = builder(Core.TAU * index / 96);
        projectedPoints.push(this.project(point, view));
      }
      const segments = splitDepthSegments(projectedPoints);
      segments.back.forEach(function (segment) {
        line(view.context, segment, color, 0.8, alpha * 0.42);
      });
      segments.front.forEach(function (segment) {
        line(view.context, segment, color, 1, alpha);
      });
    }

    drawWireSphere(view) {
      const context = view.context;
      for (let latitudeIndex = -3; latitudeIndex <= 3; latitudeIndex += 1) {
        const latitude = latitudeIndex * Math.PI / 8;
        this.curve(view, function (phase) {
          return [
            Math.cos(latitude) * Math.cos(phase),
            Math.cos(latitude) * Math.sin(phase),
            Math.sin(latitude)
          ];
        }, COLORS.grid, 0.74);
      }
      for (let longitudeIndex = 0; longitudeIndex < 8; longitudeIndex += 1) {
        const longitude = longitudeIndex * Math.PI / 4;
        this.curve(view, function (phase) {
          return [
            Math.cos(phase) * Math.cos(longitude),
            Math.cos(phase) * Math.sin(longitude),
            Math.sin(phase)
          ];
        }, COLORS.grid, 0.58);
      }
      const axes = [
        { a: [-1.18, 0, 0], b: [1.18, 0, 0], text: "x" },
        { a: [0, -1.18, 0], b: [0, 1.18, 0], text: "y" },
        { a: [0, 0, -1.18], b: [0, 0, 1.18], text: "z" }
      ];
      axes.forEach((axis) => {
        const start = this.project(axis.a, view);
        const end = this.project(axis.b, view);
        line(context, [[start.x, start.y], [end.x, end.y]], COLORS.muted, 1, 0.72);
        label(context, axis.text, end.x + 6, end.y, COLORS.text);
      });
      const north = this.project([0, 0, 1.18], view);
      const south = this.project([0, 0, -1.18], view);
      label(context, "|0⟩", north.x, north.y - 8, COLORS.target, "center");
      label(context, "|1⟩", south.x, south.y + 14, COLORS.muted, "center");
      context.save();
      context.strokeStyle = COLORS.grid;
      context.globalAlpha = 0.65;
      context.beginPath();
      context.arc(view.width / 2, view.height / 2, Math.min(view.width, view.height) * 0.39 * this.zoom, 0, Core.TAU);
      context.stroke();
      context.restore();
    }

    drawTrail(view, history, point, key, color, alpha) {
      const rows = history.filter(function (frame) {
        return frame.point === point;
      }).slice(-90);
      const points = rows.map((frame) => {
        const vector = frame[key].map(function (value) {
          return value / Core.PROFILE.positionScale;
        });
        const projected = this.project(vector, view);
        return [projected.x, projected.y];
      });
      line(view.context, points, color, 1.15, alpha);
    }

    render(recorder) {
      const view = resizeCanvas(this.canvas);
      clear(view);
      this.drawWireSphere(view);
      for (let point = 0; point < recorder.config.points; point += 1) {
        this.drawTrail(view, recorder.frames, point, "targetQ", COLORS.target, 0.26);
        this.drawTrail(view, recorder.frames, point, "blochQ", COLORS.actual, 0.76);
      }
      const current = recorder.latestFrames().map((frame) => {
        const actual = frame.blochQ.map((value) => value / Core.PROFILE.positionScale);
        const target = frame.targetQ.map((value) => value / Core.PROFILE.positionScale);
        const forecastCell = frame.forecastLutIndex;
        const offset = forecastCell * 3;
        const forecast = [
          recorder.lut.coordinates[offset],
          recorder.lut.coordinates[offset + 1],
          recorder.lut.coordinates[offset + 2]
        ].map((value) => value / Core.PROFILE.positionScale);
        return {
          frame: frame,
          actual: this.project(actual, view),
          target: this.project(target, view),
          forecast: this.project(forecast, view)
        };
      }).sort(function (left, right) {
        return left.actual.z - right.actual.z;
      });
      current.forEach((row) => {
        const context = view.context;
        line(
          context,
          [[row.target.x, row.target.y], [row.actual.x, row.actual.y]],
          row.frame.errorMicroradians ? COLORS.impulse : COLORS.zero,
          1.2,
          0.78
        );
        context.save();
        context.strokeStyle = COLORS.target;
        context.lineWidth = 1.4;
        context.beginPath();
        context.arc(row.target.x, row.target.y, 5, 0, Core.TAU);
        context.stroke();
        context.fillStyle = row.frame.flags & (
          Core.FLAGS.MANUAL_IMPULSE | Core.FLAGS.AUTO_IMPULSE
        ) ? COLORS.impulse : COLORS.actual;
        context.beginPath();
        context.arc(row.actual.x, row.actual.y, 4.5 + row.actual.z * 1.2, 0, Core.TAU);
        context.fill();
        context.strokeStyle = COLORS.forecast;
        context.globalAlpha = 0.8;
        context.beginPath();
        context.moveTo(row.forecast.x - 3, row.forecast.y);
        context.lineTo(row.forecast.x + 3, row.forecast.y);
        context.moveTo(row.forecast.x, row.forecast.y - 3);
        context.lineTo(row.forecast.x, row.forecast.y + 3);
        context.stroke();
        context.restore();
      });
      label(view.context, "drag to rotate · wheel to zoom", 14, view.height - 14, COLORS.muted);
      return view;
    }
  }

  function drawLut(canvas, recorder) {
    const view = resizeCanvas(canvas);
    clear(view);
    const context = view.context;
    const size = recorder.config.gridResolution;
    const padding = 26;
    const plot = Math.min(view.width, view.height) - padding * 2;
    const left = (view.width - plot) / 2;
    const top = (view.height - plot) / 2;
    const cell = plot / size;
    const visits = new Map();
    recorder.frames.slice(-2048).forEach(function (frame) {
      visits.set(frame.lutIndex, (visits.get(frame.lutIndex) || 0) + 1);
    });
    const maximum = Math.max(1, ...visits.values());
    visits.forEach(function (count, index) {
      const column = index % size;
      const row = Math.floor(index / size);
      const intensity = Math.sqrt(count / maximum);
      context.fillStyle = count > 2 ? COLORS.actual : COLORS.recovery;
      context.globalAlpha = 0.08 + intensity * 0.54;
      context.fillRect(left + column * cell, top + row * cell, Math.max(1, cell), Math.max(1, cell));
    });
    context.globalAlpha = 1;
    context.strokeStyle = COLORS.grid;
    context.lineWidth = 1;
    context.strokeRect(left, top, plot, plot);
    context.strokeStyle = COLORS.gridFaint;
    const gridStride = size <= 32 ? 1 : size / 16;
    for (let index = 0; index <= size; index += gridStride) {
      const position = index * cell;
      context.beginPath();
      context.moveTo(left + position, top);
      context.lineTo(left + position, top + plot);
      context.moveTo(left, top + position);
      context.lineTo(left + plot, top + position);
      context.stroke();
    }
    const seam = [
      [left + plot / 2, top],
      [left + plot, top + plot / 2],
      [left + plot / 2, top + plot],
      [left, top + plot / 2],
      [left + plot / 2, top]
    ];
    line(context, seam, COLORS.target, 1, 0.5);

    for (let point = 0; point < recorder.config.points; point += 1) {
      const path = recorder.frames.filter(function (frame) {
        return frame.point === point;
      }).slice(-90).map(function (frame) {
        const column = frame.lutIndex % size;
        const row = Math.floor(frame.lutIndex / size);
        return [
          left + (column + 0.5) * cell,
          top + (row + 0.5) * cell
        ];
      });
      line(context, path, COLORS.actual, 1.05, 0.64);
    }
    recorder.latestFrames().forEach(function (frame) {
      const column = frame.lutIndex % size;
      const row = Math.floor(frame.lutIndex / size);
      const x = left + (column + 0.5) * cell;
      const y = top + (row + 0.5) * cell;
      context.fillStyle = frame.flags & (
        Core.FLAGS.MANUAL_IMPULSE | Core.FLAGS.AUTO_IMPULSE
      ) ? COLORS.impulse : COLORS.actual;
      context.beginPath();
      context.arc(x, y, Math.max(2.5, Math.min(5, cell * 0.45)), 0, Core.TAU);
      context.fill();
    });
    label(context, "u →", left + plot, top + plot + 18, COLORS.muted, "right");
    label(context, "v ↓", left - 4, top + 10, COLORS.muted, "right");
    label(context, size + " × " + size + " OCTAHEDRAL LUT", left, top - 10, COLORS.text);
    return view;
  }

  function groupedError(frames, points, limit) {
    const sequences = Array.from(new Set(frames.map(function (frame) {
      return frame.sequence;
    }))).sort(function (a, b) { return a - b; }).slice(-(limit || 96));
    const byKey = new Map(frames.map(function (frame) {
      return [frame.sequence + ":" + frame.point, frame];
    }));
    return {
      sequences: sequences,
      rows: Array.from({ length: points }, function (_, point) {
        return sequences.map(function (sequence) {
          return byKey.get(sequence + ":" + point) || null;
        });
      })
    };
  }

  function drawStateSpace(canvas, recorder) {
    const view = resizeCanvas(canvas);
    clear(view);
    const context = view.context;
    const data = groupedError(recorder.frames, recorder.config.points, 128);
    const padding = { left: 42, right: 16, top: 24, bottom: 28 };
    const width = view.width - padding.left - padding.right;
    const height = view.height - padding.top - padding.bottom;
    const cellWidth = width / Math.max(1, data.sequences.length);
    const cellHeight = height / Math.max(1, recorder.config.points);
    data.rows.forEach(function (row, point) {
      row.forEach(function (frame, index) {
        if (!frame) return;
        const intensity = clamp(
          frame.errorMicroradians / Core.PROFILE.maximumErrorMicroradians,
          0,
          1
        );
        context.fillStyle = frame.flags & (
          Core.FLAGS.MANUAL_IMPULSE | Core.FLAGS.AUTO_IMPULSE
        ) ? COLORS.impulse : COLORS.actual;
        context.globalAlpha = 0.08 + intensity * 0.88;
        context.fillRect(
          padding.left + index * cellWidth,
          padding.top + point * cellHeight,
          Math.max(1, cellWidth),
          Math.max(1, cellHeight)
        );
      });
      label(
        context,
        "p" + point,
        padding.left - 8,
        padding.top + (point + 0.62) * cellHeight,
        COLORS.muted,
        "right"
      );
    });
    context.globalAlpha = 1;
    context.strokeStyle = COLORS.grid;
    context.strokeRect(padding.left, padding.top, width, height);
    label(context, "ENCODED ERROR-STATE FRAMES", padding.left, 15, COLORS.text);
    if (data.sequences.length) {
      label(context, String(data.sequences[0]), padding.left, view.height - 8, COLORS.muted);
      label(
        context,
        String(data.sequences[data.sequences.length - 1]),
        padding.left + width,
        view.height - 8,
        COLORS.muted,
        "right"
      );
    }
    return view;
  }

  function drawSurface(canvas, recorder) {
    const view = resizeCanvas(canvas);
    clear(view);
    const context = view.context;
    const data = groupedError(recorder.frames, recorder.config.points, 48);
    const origin = { x: view.width * 0.16, y: view.height * 0.78 };
    const xSpan = view.width * 0.65;
    const ySpan = view.height * 0.24;
    const zSpan = view.height * 0.42;
    function project(x, y, z) {
      return [
        origin.x + x * xSpan + y * ySpan,
        origin.y - y * ySpan * 0.72 - z * zSpan
      ];
    }
    const rowCount = Math.max(1, data.rows.length - 1);
    const columnCount = Math.max(1, data.sequences.length - 1);
    data.rows.forEach(function (row, rowIndex) {
      const points = row.map(function (frame, columnIndex) {
        const z = frame
          ? clamp(frame.errorMicroradians / Core.PROFILE.maximumErrorMicroradians, 0, 1)
          : 0;
        return project(columnIndex / columnCount, rowIndex / rowCount, z);
      });
      line(context, points, COLORS.actual, 1, 0.78);
    });
    for (let columnIndex = 0; columnIndex < data.sequences.length; columnIndex += 2) {
      const points = data.rows.map(function (row, rowIndex) {
        const frame = row[columnIndex];
        const z = frame
          ? clamp(frame.errorMicroradians / Core.PROFILE.maximumErrorMicroradians, 0, 1)
          : 0;
        return project(columnIndex / columnCount, rowIndex / rowCount, z);
      });
      line(context, points, COLORS.target, 0.8, 0.44);
    }
    const axes = [
      [project(0, 0, 0), project(1.06, 0, 0)],
      [project(0, 0, 0), project(0, 1.08, 0)],
      [project(0, 0, 0), project(0, 0, 1.08)]
    ];
    axes.forEach(function (axis) {
      line(context, axis, COLORS.muted, 1, 0.8);
    });
    label(context, "time", view.width * 0.79, view.height * 0.84, COLORS.muted);
    label(context, "point", view.width * 0.33, view.height * 0.69, COLORS.muted);
    label(context, "error", origin.x - 4, view.height * 0.31, COLORS.muted, "right");
    label(context, "RESTORATION SURFACE", 12, 16, COLORS.text);
    return view;
  }

  function drawContour(canvas, recorder) {
    const view = resizeCanvas(canvas);
    clear(view);
    const context = view.context;
    const data = groupedError(recorder.frames, recorder.config.points, 96);
    const padding = { left: 42, right: 14, top: 24, bottom: 26 };
    const width = view.width - padding.left - padding.right;
    const height = view.height - padding.top - padding.bottom;
    context.strokeStyle = COLORS.grid;
    context.strokeRect(padding.left, padding.top, width, height);
    [0, 0.25, 0.5, 0.75, 1].forEach(function (value) {
      const y = padding.top + height * (1 - value);
      line(context, [[padding.left, y], [padding.left + width, y]], COLORS.gridFaint, 1, 0.9);
      label(
        context,
        Math.round(value * Core.PROFILE.maximumErrorMicroradians / 1000) + "k",
        padding.left - 6,
        y + 4,
        COLORS.muted,
        "right"
      );
    });
    const palette = [COLORS.actual, COLORS.target, COLORS.forecast, COLORS.recovery];
    data.rows.forEach(function (row, point) {
      const points = row.map(function (frame, index) {
        const error = frame
          ? clamp(frame.errorMicroradians / Core.PROFILE.maximumErrorMicroradians, 0, 1)
          : 0;
        return [
          padding.left + index / Math.max(1, row.length - 1) * width,
          padding.top + (1 - error) * height
        ];
      });
      line(context, points, palette[point % palette.length], 1.25, 0.82);
    });
    line(
      context,
      [[padding.left, padding.top + height], [padding.left + width, padding.top + height]],
      COLORS.zero,
      1.4,
      1
    );
    label(context, "ERROR CONTOURS · μrad", 12, 16, COLORS.text);
    label(context, "zero-deviation manifold", padding.left + width, padding.top + height - 6, COLORS.zero, "right");
    return view;
  }

  return Object.freeze({
    COLORS: COLORS,
    SphereView: SphereView,
    drawContour: drawContour,
    drawLut: drawLut,
    drawStateSpace: drawStateSpace,
    drawSurface: drawSurface,
    resizeCanvas: resizeCanvas,
    splitDepthSegments: splitDepthSegments
  });
});
