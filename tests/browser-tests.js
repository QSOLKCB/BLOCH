// SPDX-License-Identifier: MPL-2.0
(function () {
  "use strict";
  const output = document.getElementById("results");
  const rows = [];
  function test(name, callback) {
    try {
      callback();
      rows.push({ name: name, ok: true, detail: "PASS" });
    } catch (error) {
      rows.push({ name: name, ok: false, detail: error.message });
    }
  }
  function assert(condition, message) {
    if (!condition) throw new Error(message || "assertion failed");
  }

  test("SHA-256 abc vector", function () {
    assert(
      BlochHash.sha256Hex("abc")
        === "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });
  test("octahedral sphere round trip", function () {
    const point = BlochCore.normalize([2, -3, 5]);
    const uv = BlochCore.octEncode(point);
    assert(BlochCore.angleBetween(point, BlochCore.octDecode(uv[0], uv[1])) < 2e-8);
  });
  test("antipodal logarithmic map", function () {
    const base = [0, 0, 1];
    const tangent = BlochCore.logMap(base, [0, 0, -1]);
    assert(Math.abs(BlochCore.norm(tangent) - Math.PI) < 1e-12);
    assert(BlochCore.angleBetween(
      BlochCore.expMap(base, tangent),
      [0, 0, -1]
    ) < 2e-8);
  });
  test("natural contraction 480k → 300k μrad", function () {
    const recorder = new BlochCore.Recorder({
      scenario: "return", points: 1, seed: "BROWSER"
    });
    recorder.step();
    assert(recorder.latestFrames()[0].errorMicroradians === 480000);
    recorder.step();
    assert(recorder.latestFrames()[0].errorMicroradians === 300000);
  });
  test("recording verify and exact replay", function () {
    const recorder = new BlochCore.Recorder({
      scenario: "braid", points: 4, seed: "BROWSER-REPLAY"
    });
    for (let index = 0; index < 40; index += 1) recorder.step();
    const document = recorder.exportDocument("weighted");
    assert(BlochCore.verifyDocument(document).ok);
    assert(BlochCore.replayDocument(document).ok);
  });
  test("deterministic WAV", function () {
    const recorder = new BlochCore.Recorder({
      scenario: "return", points: 1, seed: "BROWSER-AUDIO"
    });
    for (let index = 0; index < 6; index += 1) recorder.step();
    const first = BlochAudio.renderRecording(recorder.frames, { sampleRate: 22050 });
    const second = BlochAudio.renderRecording(recorder.frames, { sampleRate: 22050 });
    assert(first.receipt.wavSha256 === second.receipt.wavSha256);
  });

  output.replaceChildren(...rows.map(function (row) {
    const item = document.createElement("li");
    item.className = row.ok ? "pass" : "fail";
    item.innerHTML = "<strong>" + row.detail + "</strong><span></span>";
    item.lastElementChild.textContent = row.name;
    return item;
  }));
  const summary = document.getElementById("summary");
  const failures = rows.filter(function (row) { return !row.ok; }).length;
  summary.textContent = failures
    ? failures + " TESTS FAILED"
    : rows.length + " TESTS PASSED";
  summary.className = failures ? "fail" : "pass";
})();
