interface Words {
  text(delta: string): void;
  paragraph(): void;
}

/** Longer than this is no remark. */
const REMARK_MAX = 160;
const SECOND_SENTENCE = /[.!?…。！？]["'”’)\]]*\s+\S|\n\s*\S/;

/**
 * Models like to say what they are about to do before they use a tool ("I need
 * Acme's id."). The screen shows it anyway, and the voice would read it out as
 * if it were the answer. So the first sentence of a text waits until a second
 * one begins or the answer is complete, and a tool call drops it.
 */
export class AnswerText {
  /** What waits, or null once the text goes straight out. */
  private held: string | null = null;
  private aside = false;

  constructor(private readonly to: Words) {}

  /** A new text begins; `mark` is what the engine itself says it is. An aside waits as a whole, and only counts when nothing follows it. */
  begin(mark: "answer" | "aside" | null = null): void {
    if (this.aside) this.held = null;
    this.release();
    this.aside = mark === "aside";
    this.held = mark === "answer" ? null : "";
    this.to.paragraph();
  }

  write(delta: string): void {
    if (this.held === null) {
      this.to.text(delta);
      return;
    }
    this.held += delta;
    if (!this.aside && (this.held.length > REMARK_MAX || SECOND_SENTENCE.test(this.held))) this.release();
  }

  /** A tool is used, so what waits was a remark. */
  drop(): void {
    if (this.held !== null) this.held = "";
    this.aside = false;
  }

  /** The answer is complete, so what waits belongs to it. */
  release(): void {
    const text = this.held;
    this.held = null;
    if (text) this.to.text(text);
  }
}
