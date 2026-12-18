import { request } from "node:http";

const service = "urn:schemas-upnp-org:service:AVTransport:1";
const escapeXml = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");

// Keep Yamaha and UPnP requests on the configured LAN address. No redirects,
// discovery, proxy, retries or speaker-supplied URLs.
function send(host, port, path, signal, { body, headers } = {}) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(3500)]);
  return new Promise((resolve, reject) => {
    const req = request({
      host, port, path, method: body ? "POST" : "GET", headers, signal: deadline, agent: false,
    }, async res => {
      try {
        if (res.statusCode !== 200) {
          res.destroy();
          throw new Error("Speaker request failed");
        }
        let size = 0;
        const chunks = [];
        for await (const chunk of res) {
          size += chunk.length;
          if (size > 64 * 1024) throw new Error("Speaker response too large");
          chunks.push(chunk);
        }
        resolve(Buffer.concat(chunks).toString("utf8"));
      } catch (error) { reject(error); }
    });
    req.on("error", reject);
    req.end(body);
  });
}

function metadata(url, size) {
  // The provider always publishes a 44-byte WAV header and 48 kHz stereo PCM16.
  const seconds = ((size - 44) / (48_000 * 4)).toFixed(3).padStart(6, "0");
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">' +
    '<item id="0" parentID="-1" restricted="1"><dc:title>ClawSat</dc:title>' +
    '<upnp:class>object.item.audioItem.musicTrack</upnp:class>' +
    '<res protocolInfo="http-get:*:audio/wav:*" size="' + size + '" duration="0:00:' + seconds + '">' +
    escapeXml(url) + '</res></item></DIDL-Lite>';
}

export function musicCastTransport({ host, avTransportPort = 49154 }, controlPort = 80) {
  async function control(path, signal) {
    const result = JSON.parse(await send(host, controlPort, "/YamahaExtendedControl/v1/" + path, signal));
    if (result?.response_code !== 0) throw new Error("Speaker rejected command");
    return result;
  }

  async function soap(action, signal, fields = {}) {
    const args = Object.entries({ InstanceID: "0", ...fields })
      .map(([key, value]) => "<" + key + ">" + escapeXml(value) + "</" + key + ">").join("");
    const body = '<?xml version="1.0" encoding="utf-8"?>' +
      '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" ' +
      's:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:' + action +
      ' xmlns:u="' + service + '">' + args + '</u:' + action + '></s:Body></s:Envelope>';
    const xml = await send(host, avTransportPort, "/AVTransport/ctrl", signal, {
      body, headers: { "Content-Type": 'text/xml; charset="utf-8"', SOAPACTION: '"' + service + "#" + action + '"' },
    });
    if (!xml.includes(action + "Response") || /<(?:[\w-]+:)?Fault\b/.test(xml)) {
      throw new Error("Transport request failed");
    }
    return xml;
  }

  return {
    status: signal => control("main/getStatus", signal),
    role: async signal => (await control("dist/getDistributionInfo", signal)).role,
    playback: async signal => (await control("netusb/getPlayInfo", signal)).playback,
    power: (value, signal) => control("main/setPower?power=" + value, signal),
    input: (value, signal) => control("main/setInput?input=" + encodeURIComponent(value) + "&mode=autoplay_disabled", signal),
    volume: (value, signal) => control("main/setVolume?volume=" + value, signal),
    setClip: (url, size, signal) => soap("SetAVTransportURI", signal, {
      CurrentURI: url, CurrentURIMetaData: metadata(url, size),
    }),
    play: signal => soap("Play", signal, { Speed: "1" }),
    stop: signal => soap("Stop", signal),
    async state(signal) {
      const xml = await soap("GetTransportInfo", signal);
      const state = xml.match(/<(?:[\w-]+:)?CurrentTransportState\b[^>]*>([A-Z_]+)</)?.[1];
      if (!state) throw new Error("Unknown transport state");
      return state;
    },
  };
}
