/** Android continuous results are segments, not complete conversational turns. */
export class AndroidUtterance {
  private committed: string[] = [];
  private partial = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private closed = false;
  private lastActivity = 0;
  private hadPartial = false;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private lastResultKey = "";

  constructor(
    private readonly onReady: (text: string) => void,
    private readonly quietMs = 3000,
    private readonly options: { autoEndpoint?: boolean; onStalled?: () => void } = {},
  ) { this.armProgressTimeout(10000); }

  get text(): string {
    return [...this.committed, this.partial].filter(Boolean).join(" ").trim();
  }

  speechStarted(): void {
    if (this.closed) return;
    // RC16.8 — Google on-device (Android 16) emette "speechstart" di
    // continuo anche per rumori, senza nuove parole. Se questo evento
    // rimanda il timer di silenzio, la frase non parte mai (log RC16.7:
    // "Prova numero 5" → android_transcript_stalled). Il timer lo
    // rimandano SOLO nuove parole (result); speechstart non tocca nulla.
    if (!this.text) { this.clearTimer(); this.lastActivity = Date.now(); }
  }

  result(text: string, final: boolean): string {
    if (this.closed) return this.text;
    const value = text.trim();
    if (!value) return this.text;
    const key = `${final}:${value}`;
    if (key === this.lastResultKey) return this.text;
    this.lastResultKey = key;
    this.lastActivity = Date.now();
    if (final) {
      // Repeated final without a new partial is a duplicate notification.
      if (this.hadPartial || this.committed[this.committed.length - 1] !== value) this.committed.push(value);
      this.partial = "";
      this.hadPartial = false;
    } else {
      this.partial = value;
      this.hadPartial = true;
    }
    this.clearTimer();
    this.clearProgressTimer();
    if (this.options.autoEndpoint !== false) {
      this.timer = setTimeout(() => this.finish(), this.quietMs);
      this.armProgressTimeout(8000);
    }
    return this.text;
  }

  serviceEnded(): boolean {
    // Only a completed quiet interval can turn an unexpected native end
    // into a completed utterance. Never send a freshly interrupted partial.
    // RC16.7: in HF, se l'ultimo risultato era FINALE (nessun parziale in
    // sospeso) la fine del servizio chiude una frase completa → si invia.
    const lastWasFinal = !this.partial && this.committed.length > 0;
    if (this.text && (Date.now() - this.lastActivity >= this.quietMs || (lastWasFinal && this.options.autoEndpoint !== false))) {
      this.finish();
      return true;
    }
    this.cancel();
    return false;
  }

  cancel(): void {
    this.closed = true;
    this.clearTimer();
    this.clearProgressTimer();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    this.clearTimer();
    this.clearProgressTimer();
    if (this.text) this.onReady(this.text);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private clearProgressTimer(): void {
    if (this.progressTimer !== null) clearTimeout(this.progressTimer);
    this.progressTimer = null;
  }

  private armProgressTimeout(ms: number): void {
    this.clearProgressTimer();
    this.progressTimer = setTimeout(() => {
      if (this.closed) return;
      this.cancel();
      this.options.onStalled?.();
    }, ms);
  }
}
