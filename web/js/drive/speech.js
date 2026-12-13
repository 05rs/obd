// Spoken alerts via the Web Speech API. Chrome refuses to speak until the page has had a user gesture, so the app
// primes speech on the first tap; until then speak() reports "blocked" and the footer asks for a tap.
export class Speech {
  static supported() { return typeof speechSynthesis !== "undefined" && typeof SpeechSynthesisUtterance !== "undefined"; }
  constructor({ enabled = true } = {}) { this.enabled = enabled; this.lastText = null; this.lastAt = 0; this.primed = false; }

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
    if (announce) this.utter("Voice alerts on");
  }

  /** "spoken" | "blocked" | "off" | "unsupported". */
  speak(text) {
    if (!this.enabled) return "off";
    if (!Speech.supported() || !text) return "unsupported";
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
