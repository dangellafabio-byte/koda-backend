import AVFoundation
import ExpoModulesCore
import Accelerate

/**
 Ollenya Acoustic iOS — estrazione feature acustiche LOCALI dal microfono.
 ============================================================================
 - Nessun audio (PCM o compresso) viene persistito o trasmesso.
 - Analisi su buffer in-memory, scartati immediatamente dopo l'estrazione.
 - Pitch tracker: autocorrelation lag-based (YIN semplificato) 80–400 Hz.
 - Energia: RMS sul frame; relativeVolume normalizzato alla finestra scorrevole.
 - Ritmo: wordsPerMinute stimato da conteggio picchi energetici sopra soglia.
 - Pause: durata degli intervalli sotto 15% del livello medio.
 - Co-esistenza: NON apre una seconda AVAudioSession attiva. Attacca un tap
   di sola lettura (`installTap`) sull'input già attivato dalla pipeline STT
   esistente. Se nessuna sessione è attiva, l'adapter ritorna null.
 */
public class OllenyaAcousticModule: Module {
  private var engine: AVAudioEngine?
  private var sampleRate: Double = 16000
  // Finestra di analisi rotante, in memoria, bounded (max ~2s a 16 kHz).
  private var window: [Float] = []
  private let maxWindowSamples = 32000
  private var lastSnapshot: [String: Any] = [:]
  private let analysisQueue = DispatchQueue(label: "ollenya.acoustic.analysis",
                                            qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("OllenyaAcoustic")

    // Indica se l'estrazione acustica è disponibile (hw microfono + permesso).
    Function("isAvailable") { () -> Bool in
      return AVAudioSession.sharedInstance().recordPermission == .granted
    }

    // Avvia il tap in sola lettura. Idempotente.
    AsyncFunction("start") { (promise: Promise) in
      if self.engine != nil { promise.resolve(true); return }
      let session = AVAudioSession.sharedInstance()
      // NON riconfigurare la session: ci agganciamo a quella già attiva (STT).
      let eng = AVAudioEngine()
      let node = eng.inputNode
      let format = node.inputFormat(forBus: 0)
      self.sampleRate = format.sampleRate > 0 ? format.sampleRate : 16000
      node.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buf, _ in
        self?.append(buffer: buf)
      }
      do {
        eng.prepare()
        try eng.start()
        self.engine = eng
        promise.resolve(true)
      } catch {
        promise.reject("start_failed", String(describing: error))
      }
    }

    AsyncFunction("stop") { (promise: Promise) in
      self.engine?.inputNode.removeTap(onBus: 0)
      self.engine?.stop()
      self.engine = nil
      self.window.removeAll(keepingCapacity: false)
      promise.resolve(true)
    }

    // Ritorna i parametri attuali (snapshot cumulativo dell'ultima finestra).
    // Nessun campione audio è esposto: solo 4 numeri + stima intention.
    Function("snapshot") { () -> [String: Any] in
      return self.lastSnapshot
    }
  }

  private func append(buffer: AVAudioPCMBuffer) {
    guard let ch = buffer.floatChannelData?[0] else { return }
    let n = Int(buffer.frameLength)
    var samples = [Float](repeating: 0, count: n)
    for i in 0..<n { samples[i] = ch[i] }
    analysisQueue.async { [weak self] in
      guard let self = self else { return }
      self.window.append(contentsOf: samples)
      if self.window.count > self.maxWindowSamples {
        self.window.removeFirst(self.window.count - self.maxWindowSamples)
      }
      self.updateSnapshot()
      // L'intero buffer è scartato uscendo di scope. Nessuna persistenza.
    }
  }

  private func updateSnapshot() {
    guard window.count >= Int(sampleRate / 4) else { return }
    // RMS
    var rms: Float = 0
    vDSP_rmsqv(window, 1, &rms, vDSP_Length(window.count))
    let rmsDb = 20 * log10f(max(rms, 1e-7))
    // Pitch (autocorrelation lag 80–400 Hz)
    let pitch = estimatePitchHz()
    // Pauses: conta frazione di frame sotto soglia dinamica
    let (pauseFrac, wpm) = estimatePauseAndWpm(rms: rms)
    // Normalizza volume relativo in 0..1 (conservativo: rms*8 clampato)
    let relVol = min(1.0, max(0.0, Double(rms * 8)))
    lastSnapshot = [
      "pitchHz": pitch ?? NSNull(),
      "wordsPerMinute": wpm ?? NSNull(),
      "pauseMs": pauseFrac * 1000.0,
      "relativeVolume": relVol,
      "rmsDb": rmsDb,
      "intent_hint": intentHint(wpm: wpm, pitch: pitch, pauseFrac: pauseFrac),
    ]
  }

  private func estimatePitchHz() -> Double? {
    let minLag = Int(sampleRate / 400.0)
    let maxLag = Int(sampleRate / 80.0)
    let n = min(window.count, 2048)
    guard n > maxLag + 1 else { return nil }
    let frame = Array(window.suffix(n))
    var best: (lag: Int, score: Float) = (0, 0)
    for lag in minLag...maxLag {
      var sum: Float = 0
      for i in 0..<(n - lag) {
        sum += frame[i] * frame[i + lag]
      }
      if sum > best.score {
        best = (lag, sum)
      }
    }
    if best.score <= 0 { return nil }
    return sampleRate / Double(best.lag)
  }

  private func estimatePauseAndWpm(rms: Float) -> (Double, Double?) {
    // Approx: finestre di 20ms. Pause = frames sotto 15% RMS.
    let frameSize = max(1, Int(sampleRate * 0.02))
    let threshold = rms * 0.15
    var pauseFrames = 0
    var voicedFrames = 0
    var i = 0
    while i + frameSize <= window.count {
      var r: Float = 0
      vDSP_rmsqv(Array(window[i..<i + frameSize]), 1, &r, vDSP_Length(frameSize))
      if r < threshold {
        pauseFrames += 1
      } else {
        voicedFrames += 1
      }
      i += frameSize
    }
    let total = pauseFrames + voicedFrames
    guard total > 0 else { return (0, nil) }
    let pauseFrac = Double(pauseFrames) / Double(total)
    // WPM grossolano: assume 1 "parola" ogni 2 segmenti voicati consecutivi (~0.4s).
    let seconds = Double(window.count) / sampleRate
    let words = Double(voicedFrames) / 20.0
    let wpm = seconds > 0.5 ? (words * 60.0 / seconds) : nil
    return (pauseFrac, wpm)
  }

  private func intentHint(wpm: Double?, pitch: Double?, pauseFrac: Double) -> String {
    // Suggerimento probabilistico (mai certezza). Il consumer deve trattare
    // come indicazione soft, non come classificazione emotiva.
    if pauseFrac > 0.55 { return "hesitating" }
    if let w = wpm, w > 170 { return "urgent" }
    if let p = pitch, p > 220 { return "animated" }
    if let w = wpm, w < 90 { return "slow" }
    return "neutral"
  }
}
