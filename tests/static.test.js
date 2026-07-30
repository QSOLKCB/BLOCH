// SPDX-License-Identifier: MPL-2.0
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const runtimeFiles = [
  "index.html",
  "style.css",
  "js/hash.js",
  "js/bloch-core.js",
  "js/bloch-audio.js",
  "js/visuals.js",
  "js/app.js"
];

runtimeFiles.forEach(function (relative) {
  assert.equal(fs.existsSync(path.join(root, relative)), true, relative + " is missing");
});

const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const runtime = runtimeFiles.map(function (relative) {
  return fs.readFileSync(path.join(root, relative), "utf8");
}).join("\n");
const core = fs.readFileSync(path.join(root, "js/bloch-core.js"), "utf8");
const app = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
const pagesWorkflow = fs.readFileSync(
  path.join(root, ".github", "workflows", "pages.yml"),
  "utf8"
);
const packageDocument = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

assert.doesNotMatch(runtime, /https?:\/\//i, "runtime must not load remote assets");
assert.doesNotMatch(runtime, /\bfetch\s*\(/, "runtime must not make fetch requests");
assert.doesNotMatch(runtime, /\bXMLHttpRequest\b|\bWebSocket\b|\bEventSource\b/);
assert.doesNotMatch(runtime, /\bserviceWorker\b/);
assert.doesNotMatch(html, /type=["']module["']/i);
assert.doesNotMatch(html, /<link[^>]+(?:preconnect|dns-prefetch)/i);
assert.doesNotMatch(core, /\bDate\b|Math\.random|performance\.now/);
assert.equal(packageDocument.dependencies, undefined);
assert.equal(packageDocument.devDependencies, undefined);
assert.equal(packageDocument.license, "MPL-2.0");
assert.doesNotMatch(app, /else\s+sphere\.render\(recorder\)/);
assert.doesNotMatch(app, /recording identity unchanged/i);
assert.match(
  app,
  /byId\("forman-mode"\)\.value = result\.document\.geometry\.formanMode/
);
assert.match(pagesWorkflow, /run:\s+npm run check/);

[
  "js/hash.js",
  "js/bloch-core.js",
  "js/bloch-audio.js",
  "js/visuals.js",
  "js/app.js",
  "style.css"
].forEach(function (relative) {
  const source = fs.readFileSync(path.join(root, relative), "utf8");
  assert.match(source, /SPDX-License-Identifier: MPL-2\.0/);
});

const expectedScripts = [
  "js/hash.js",
  "js/bloch-core.js",
  "js/bloch-audio.js",
  "js/visuals.js",
  "js/app.js"
];
let previous = -1;
expectedScripts.forEach(function (source) {
  const position = html.indexOf('src="' + source + '"');
  assert.ok(position > previous, source + " must load in fixed dependency order");
  previous = position;
});

process.stdout.write("offline static contract: PASS\n");
