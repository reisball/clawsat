import assert from "node:assert/strict";
import { test } from "node:test";
import { startPlaybackServer } from "../src/playback.mjs";
import { pcmToWav } from "../src/pcm.mjs";

test("single byte ranges, unsupported forms and HEAD follow the documented policy", async t => {
  const playback = await startPlaybackServer({ host: "127.0.0.1", port: 0 });
  t.after(() => playback.close());
  const wav = pcmToWav(Buffer.alloc(100));
  const { url } = playback.publish(wav, "127.0.0.1");
  const huge = "9".repeat(300);
  for (const [range, status, from, to] of [
    ["bytes=1-3", 206, 1, 3], ["bytes=140-", 206, 140, 143],
    ["bytes=-5", 206, 139, 143], ["bytes=-999", 206, 0, 143],
    ["bytes=0-" + huge, 206, 0, 143], ["bytes=-" + huge, 206, 0, 143],
    ["bytes=999-", 416], ["bytes=" + huge + "-", 416], ["bytes=-0", 416],
    ["bytes=9-3", 200, 0, 143], ["bytes=", 200, 0, 143],
    ["bytes=-", 200, 0, 143], ["bytes=a-b", 200, 0, 143],
    ["widgets=1-3", 200, 0, 143], ["bytes=0-1,4-5", 200, 0, 143],
  ]) {
    await t.test(range, async () => {
      const response = await fetch(url, { headers: { Range: range } });
      assert.equal(response.status, status);
      const content = Buffer.from(await response.arrayBuffer());
      if (status === 416) {
        assert.equal(response.headers.get("content-range"), "bytes */144");
      } else {
        assert.deepEqual(content, wav.subarray(from, to + 1));
        assert.equal(response.headers.get("content-length"), String(to - from + 1));
        assert.equal(response.headers.get("content-range"),
          status === 206 ? "bytes " + from + "-" + to + "/144" : null);
      }
    });
  }
  for (const range of ["bytes=1-3", "bytes=-5", "bytes=999-", "widgets=1-3"]) {
    const response = await fetch(url, { method: "HEAD", headers: { Range: range } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-length"), "144");
    assert.equal(response.headers.get("content-range"), null);
    assert.equal((await response.arrayBuffer()).byteLength, 0);
  }
});
