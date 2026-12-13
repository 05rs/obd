import { test } from "node:test";
import assert from "node:assert/strict";
import { Speech, BridgeVoice } from "../js/drive/speech.js";

class FakeWs { constructor(url) { this.url = url; this.sent = []; FakeWs.last = this; setTimeout(() => this.onopen?.(), 0); } send(d) { this.sent.push(d); } close() { this.onclose?.(); } }
const tick = () => new Promise((r) => setTimeout(r, 1));

test("bridge mode speaks through the /tts socket and reports ducked", async () => {
  const voice = new BridgeVoice({ wsFactory: (u) => new FakeWs(u) });
  const s = new Speech({ enabled: true, bridge: voice });
  s.setBridgeMode(true);
  assert.match(FakeWs.last.url, /\/tts$/);
  await tick();
  assert.equal(s.speak("Speed camera in 450 metres."), "ducked");
  assert.deepEqual(JSON.parse(FakeWs.last.sent[0]), { speak: "Speed camera in 450 metres." });
  s.setBridgeMode(false);
  assert.equal(voice.open, false);
});

test("without a bridge socket the result falls back to browser speech states", () => {
  const voice = new BridgeVoice({ wsFactory: () => { throw new Error("no ws"); } });
  const s = new Speech({ enabled: true, bridge: voice });
  s.setBridgeMode(true);
  assert.equal(s.speak("hello"), "unsupported", "node has no speechSynthesis, so the browser path reports unsupported");
  s.enabled = false;
  assert.equal(s.speak("hello"), "off");
});
