import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// AAC in fragmented M4A is pipe-readable; its two-second timestamp gap must
// not hide decoded samples from either reply limit.
export function timestampGapM4a(duration = 92, gapAt = 40) {
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-f", "lavfi",
    "-i", `sine=frequency=440:sample_rate=16000:duration=${duration}`,
    "-af", `asetpts=PTS+if(gte(T\\,${gapAt})\\,2/TB\\,0)`,
    "-c:a", "aac", "-movflags", "frag_keyframe+empty_moov",
    "-f", "mp4", "pipe:1",
  ], { maxBuffer: 8 * 1024 * 1024, timeout: 15_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}
