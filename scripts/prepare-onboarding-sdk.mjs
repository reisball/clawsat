import { cp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// Build a private, version-pinned SDK copy for onboarding only. Do not patch the
// installed dependency, intercept a live transport, or require install scripts.
const source = dirname(fileURLToPath(import.meta.resolve("esphome-client")));
const pkg = JSON.parse(await readFile(join(source, "../package.json"), "utf8"));
if (pkg.version !== "2.1.0") throw new Error("Recheck the ClawSat onboarding SDK corrections");
const target = fileURLToPath(new URL("../dist/onboarding-sdk/", import.meta.url));
const file = join(target, "esphome-client.js");
let implementation = await readFile(join(source, "esphome-client.js"), "utf8");

function change(before, after) {
  if (implementation.split(before).length !== 2) throw new Error("ClawSat SDK patch no longer matches");
  implementation = implementation.replace(before, after);
}

// API 124 field 1 is bytes containing Base64 text, not the decoded Noise PSK.
change("value: keyBuffer, wireType:", 'value: Buffer.from(keyBuffer.toString("base64"), "ascii"), wireType:');
// DeviceInfoResponse field 26 is the firmware's explicit provisioning signal.
change("const apiEncryptionValue = extractNumberField(fields, 19);",
  "const apiEncryptionValue = extractNumberField(fields, 19);\n        const provisionable = extractNumberField(fields, 26) === 1;");
change("const info = {", "const info = {\n            apiEncryptionProvisionable: provisionable,");
// An explicitly chosen plaintext session is the only permitted plaintext path.
change("import { ConnectionClosedByPeerError, ConnectionError, ConnectionLostError, EncryptionKeyInvalidError, EspHomeError, PeerClosedDuringNoiseError, PermanentError }",
  "import { ConnectionClosedByPeerError, ConnectionError, ConnectionLostError, EncryptionKeyInvalidError, EspHomeError, PermanentError }");
const start = implementation.indexOf("                    try {\n                        step = \"the Noise handshake\";");
const end = implementation.indexOf("\n                }\n                // Plaintext handshake:", start);
if (start < 0 || end < 0) throw new Error("ClawSat SDK Noise flow no longer matches");
const block = implementation.slice(start, end);
const catchStart = block.indexOf("                    catch (err) {");
if (catchStart < 0 || !block.includes("err instanceof PeerClosedDuringNoiseError")) {
  throw new Error("ClawSat SDK fallback no longer matches");
}
change(block, block.slice("                    try {\n".length, catchStart).split("\n").slice(0, -2)
  .map((line) => line.slice(4)).join("\n"));

await rm(target, { recursive: true, force: true });
await cp(source, target, { recursive: true, filter: (path) => !/\.(?:map|ts)$/.test(path) });
await cp(join(source, "../LICENSE.md"), join(target, "LICENSE.md"));
await writeFile(file, implementation);
