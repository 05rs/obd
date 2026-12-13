// Spoken alerts via the Web Speech API. Chrome refuses to speak until the page has had a user gesture, so the app
// primes speech on the first tap; until then speak() reports "blocked" and the footer asks for a tap.
export const BRIDGE_TTS_URL = "ws://127.0.0.1:8765/tts";

/** Speaks via the OBD Bridge app's /tts endpoint, which ducks other apps' audio (music) while the alert plays. */
export class BridgeVoice {
  constructor({ url = BRIDGE_TTS_URL, wsFactory = (u) => new WebSocket(u) } = {}) { this.url = url; this.wsFactory = wsFactory; this.ws = null; this.open = false; }
  connect() {
    if (this.ws) return;
    try { this.ws = this.wsFactory(this.url); } catch { this.ws = null; return; }
    this.ws.onopen = () => { this.open = true; };
    this.ws.onclose = this.ws.onerror = () => { this.open = false; this.ws = null; };
  }
  /** True when the text was handed to the bridge. */
  speak(text) {
    if (!this.open) { this.connect(); return false; }
    try { this.ws.send(JSON.stringify({ speak: text })); return true; } catch { return false; }
  }
  close() { try { this.ws?.close(); } catch { /* ignore */ } this.ws = null; this.open = false; }
}

export class Speech {
  static supported() { return typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined"; }
  constructor({ enabled = true, bridge = null } = {}) { this.enabled = enabled; this.bridge = bridge; this.useBridge = false; this.lastText = null; this.lastAt = 0; this.primed = false; }

  /** Call when the OBD connection goes through the bridge app: alerts are then spoken by the phone with music ducking. */
  setBridgeMode(on) { this.useBridge = on && Boolean(this.bridge); if (this.useBridge) this.bridge.connect(); else this.bridge?.close(); }

  /** True once the browser has registered a user gesture (or the API cannot tell). */
  activated() { return this.primed || navigator.userActivation?.hasBeenActive !== false; }

  pickVoice() {
    const vs = speechSynthesis.getVoices();
    return vs.find((v) => v.lang === "en-IN") ?? vs.find((v) => /^en-(GB|AU)/.test(v.lang)) ?? vs.find((v) => v.lang.startsWith("en")) ?? null;
  }

  /** Call from a user gesture. Speaks a short confirmation when `announce` is set. */
  prime(announce = false) {
    if (!Speech.supported()) return;
    this.primed = true;
    speechSynthesis.getVoices();
    if (announce && !(this.useBridge && this.bridge.speak("Voice alerts on"))) this.utter("Voice alerts on");
  }

  /** "spoken" | "ducked" | "blocked" | "off" | "unsupported". */
  speak(text) {
    if (!this.enabled) return "off";
    if (!text) return "unsupported";
    if (this.useBridge && this.bridge.speak(text)) { this.lastText = text; this.lastAt = Date.now(); return "ducked"; }
    if (!Speech.supported()) return "unsupported";
    if (!this.activated()) return "blocked";
    this.utter(text);
    return "spoken";
  }

  utter(text) {
    const u = new SpeechSynthesisUtterance(text);
    const v = this.pickVoice();
    if (v) u.voice = v;
    u.rate = 1.05; u.lang = v?.lang ?? "en-IN";
    const go = () => speechSynthesis.speak(u);
    if (speechSynthesis.speaking || speechSynthesis.pending) { speechSynthesis.cancel(); setTimeout(go, 60); } else go();
    this.lastText = text; this.lastAt = Date.now();
  }
}
