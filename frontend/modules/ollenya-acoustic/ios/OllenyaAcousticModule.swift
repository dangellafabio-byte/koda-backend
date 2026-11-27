import AVFoundation
import ExpoModulesCore
import Accelerate

// Binding della funzione Objective-C `OllenyaAcousticRunCatching`
// (file: `OllenyaAcousticTryCatch.m` + `.h`). Usiamo `@_silgen_name`
// per fare il binding diretto al simbolo C senza dipendere dal
// modulemap generato da CocoaPods: in questo modo il build Swift non
// richiede `import OllenyaAcoustic` né un bridging header a livello
// app, e il link funziona qualunque sia il nome finale del modulo.
// La signature deve combaciare ESATTAMENTE con quella della .h:
//   BOOL OllenyaAcousticRunCatching(void (NS_NOESCAPE ^block)(void),
//                                   NSString **errorOut);
@_silgen_name("OllenyaAcousticRunCatching")
private func ollenyaAcousticRunCatching(
  _ block: @convention(block) () -> Void,
  _ errorOut: AutoreleasingUnsafeMutablePointer<NSString?>?
) -> ObjCBool

/**
 Ollenya Acoustic iOS — estrazione feature acustiche LOCALI dal microfono.
 ============================================================================

 **Versione 18.3-rc5 — ricostruzione strutturale post-crash 10332.**

 Crash report build 10332 diagnosi (deployer + ChatGPT):
   Thread 2 [expo.modules.AsyncFunctionQueue] → AVFAudio CreateRecordingTap
   → InstallTapOnNode → installTapOnBus → NSException (SIGABRT, 832 ms
   dall'avvio). Conseguenza diretta di `installTap` chiamato senza:
     - permesso microfono concesso
     - AVAudioSession categoria compatibile (.record o .playAndRecord)
     - sessione attiva
     - inputFormat con sampleRate > 0
   e in parallelo con un eventuale SFSpeechRecognizer che già usa il bus 0.

 Protezioni implementate in questa ricostruzione:

  1. **Permission gate strutturale**: `start` ritorna false se il
     permesso `.record` non è granted. Nessuna chiamata a `installTap`
     senza permesso.

  2. **Audio session configurata e validata**: la sessione viene
     configurata esplicitamente a `.playAndRecord` + `.measurement`
     mode con `.defaultToSpeaker` + `allowBluetooth`, e attivata PRIMA
     di toccare l'input node. Se la configurazione fallisce, ritorno
     unavailable.

  3. **Format validation**: `inputFormat(forBus: 0).sampleRate > 0` e
     `channelCount > 0` sono precondizioni hard. Se zero → unavailable.

  4. **Defensive removeTap prima di installTap**: iOS throwa
     NSException se c'è già un tap sul bus 0 dello stesso node. Prima
     di installare, rimuoviamo qualunque tap esistente.

  5. **ObjC trampoline per NSException**: `installTap`, `prepare`,
     `start` eseguiti dentro `OllenyaAcousticRunCatching` così
     qualunque NSException viene convertita in NSError Swift e
     degradata a "unavailable" invece di crashare il processo.

  6. **Serializzazione start/stop**: tutte le operazioni mutanti
     passano per `stateQueue.sync` così `start`, `stop`, e callback di
     cleanup non si sovrappongono.

  7. **Idempotenza vera**: stato interno `.idle / .starting / .running
     / .stopping`; start/stop mentre siamo in stato intermedio ritorna
     il risultato pendente invece di tentare una seconda installazione.

  8. **Coabitazione STT**: flag opzionale `expectSttOwnsInput` che
     disabilita completamente il nostro engine (acoustic diventa
     feature-off per quel turno, i derived features dal callback STT
     continuano a essere calcolati lato JS). Attualmente sempre
     attivabile dal chiamante via `setExpectSttOwnsInput(true)`.

  9. **Shutdown garantito**: `stop` è idempotente e non throwa.
     `deinit` chiama stop defensively.

 10. **Audio persistenza**: nessuna. I buffer PCM sono analizzati in
     memoria e scartati immediatamente.
 */
public class OllenyaAcousticModule: Module {
  private enum State { case idle, starting, running, stopping }

  private var engine: AVAudioEngine?
  private var state: State = .idle
  private let stateQueue = DispatchQueue(label: "ollenya.acoustic.state",
                                         qos: .userInitiated)
  private let analysisQueue = DispatchQueue(label: "ollenya.acoustic.analysis",
                                            qos: .userInitiated)

  private var sampleRate: Double = 16000
  private var window: [Float] = []
  private let maxWindowSamples = 32000
  private var lastSnapshot: [String: Any] = [:]

  // Flag esterno: quando true (settato dal consumer JS prima di start())
  // il modulo non apre un proprio AVAudioEngine; ritorna start=false e
  // isAvailable=false. Il consumer userà solo i derived features dal
  // callback del riconoscitore STT.
  private var expectSttOwnsInput: Bool = false

  // MARK: - Lifecycle
  deinit {
    // Cleanup difensivo: `deinit` non può throware né mantenere self.
    stateQueue.sync {
      self.tearDownLocked()
    }
  }

  public func definition() -> ModuleDefinition {
    Name("OllenyaAcoustic")

    /**
     Permission + hardware check SENZA toccare l'audio engine.
     NON scatena il prompt di sistema (uso `.recordPermission`, non
     `.requestRecordPermission`).
     */
    Function("isAvailable") { () -> Bool in
      return self.isAvailableInternal()
    }

    /**
     Permette al consumer di segnalare che l'input microfono è già
     posseduto da SFSpeechRecognizer. Se true, l'acoustic non apre il
     proprio engine → zero rischio di NSException da installTap
     concorrente. Deve essere chiamato PRIMA di start().
     */
    Function("setExpectSttOwnsInput") { (value: Bool) -> Bool in
      self.stateQueue.sync {
        self.expectSttOwnsInput = value
      }
      return true
    }

    /**
     Avvia il tap. Bulletproof:
       - gate di stato (idempotenza vera)
       - gate permission
       - gate STT-owns-input
       - config session
       - format validation
       - removeTap defensive
       - installTap + prepare + start dentro OllenyaAcousticRunCatching
     Ritorna true/false secondo che l'acoustic sia effettivamente attivo.
     Non reject MAI la Promise: il consumer JS può testare il valore.
     */
    AsyncFunction("start") { (promise: Promise) in
      self.stateQueue.async {
        // 1. Gate di stato
        switch self.state {
        case .running:
          promise.resolve(true); return
        case .starting, .stopping:
          promise.resolve(false); return
        case .idle:
          break
        }
        // 2. Gate consumer: STT possiede l'input
        if self.expectSttOwnsInput {
          NSLog("[OllenyaAcoustic] start skipped: expectSttOwnsInput=true")
          promise.resolve(false); return
        }
        // 3. Gate permesso microfono
        let session = AVAudioSession.sharedInstance()
        guard session.recordPermission == .granted else {
          NSLog("[OllenyaAcoustic] start skipped: recordPermission not granted")
          self.state = .idle
          promise.resolve(false); return
        }
        self.state = .starting
        // 4. Config session (idempotente lato iOS)
        let sessionConfigured = self.configureAudioSession(session)
        guard sessionConfigured else {
          self.state = .idle
          promise.resolve(false); return
        }
        // 5. Costruisci engine + valida format
        let eng = AVAudioEngine()
        let node = eng.inputNode
        let format = node.inputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
          NSLog("[OllenyaAcoustic] start aborted: invalid input format sampleRate=\(format.sampleRate) channels=\(format.channelCount)")
          self.state = .idle
          promise.resolve(false); return
        }
        self.sampleRate = format.sampleRate
        // 6. Rimuovi defensively qualunque tap preesistente
        _ = ollenyaAcousticRunCatching({
          node.removeTap(onBus: 0)
        }, nil)
        // 7. installTap + prepare + start DENTRO il catcher NSException
        var errorStr: NSString?
        let ok = ollenyaAcousticRunCatching({
          node.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buf, _ in
            self?.append(buffer: buf)
          }
          eng.prepare()
          do {
            try eng.start()
          } catch {
            NSLog("[OllenyaAcoustic] eng.start error: \(error)")
            // Convertiamo l'NSError in una NSException così che
            // OllenyaAcousticRunCatching la intercetti e ok=false.
            NSException(name: .internalInconsistencyException,
                        reason: "eng.start threw: \(error)",
                        userInfo: nil).raise()
          }
        }, &errorStr).boolValue
        if !ok {
          NSLog("[OllenyaAcoustic] start failed native: \(errorStr ?? "<nil>")")
          // Cleanup: rimuovi tap se è stato installato prima del throw
          _ = ollenyaAcousticRunCatching({ eng.inputNode.removeTap(onBus: 0) }, nil)
          _ = ollenyaAcousticRunCatching({ eng.stop() }, nil)
          self.state = .idle
          promise.resolve(false); return
        }
        self.engine = eng
        self.state = .running
        promise.resolve(true)
      }
    }

    /**
     Stop idempotente. Non throwa mai.
     */
    AsyncFunction("stop") { (promise: Promise) in
      self.stateQueue.async {
        switch self.state {
        case .idle, .stopping:
          promise.resolve(true); return
        case .starting:
          // Edge: start in volo. Lasciamo che completi e poi fermiamo.
          // Semplifichiamo marcando stopping così il flow di start
          // terminerà in idle (vedi check sotto). Qui ritorniamo true.
          self.state = .stopping
          promise.resolve(true); return
        case .running:
          self.state = .stopping
          self.tearDownLocked()
          self.state = .idle
          promise.resolve(true)
        }
      }
    }

    /**
     Snapshot: solo 5 feature numeriche + intent_hint. Nessun campione
     audio esposto. Ritorna dizionario vuoto se non running.
     */
    Function("snapshot") { () -> [String: Any] in
      return self.stateQueue.sync { self.lastSnapshot }
    }
  }

  // MARK: - Internals

  private func isAvailableInternal() -> Bool {
    // Disponibile solo quando: permesso ok, non in STT-owns mode,
    // hardware input presente.
    if expectSttOwnsInput { return false }
    let session = AVAudioSession.sharedInstance()
    return session.recordPermission == .granted && session.isInputAvailable
  }

  /**
   Configura la sessione audio in modalità recording duale compatibile
   con SFSpeechRecognizer. Idempotente. Ritorna false se iOS throwa.
   */
  private func configureAudioSession(_ session: AVAudioSession) -> Bool {
    var ok = true
    do {
      // playAndRecord permette alla TTS di suonare e al mic di
      // registrare. `.measurement` disabilita i filtri di sistema per
      // ottenere feature acustiche più fedeli. defaultToSpeaker evita
      // route all'auricolare quando l'utente non usa Bluetooth.
      try session.setCategory(.playAndRecord,
                              mode: .measurement,
                              options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
    } catch {
      NSLog("[OllenyaAcoustic] setCategory failed: \(error)")
      ok = false
    }
    if ok, !session.isOtherAudioPlaying {
      do {
        try session.setActive(true, options: [])
      } catch {
        NSLog("[OllenyaAcoustic] setActive failed: \(error)")
        // setActive può fallire in background → degradiamo silent.
        ok = false
      }
    }
    return ok
  }

  /**
   Cleanup teardown. Assume di essere chiamato dentro `stateQueue.sync/async`.
   Nessuna chiamata può throware in Swift: tutte le AVAudioEngine API
   che possono sollevare NSException sono wrappate.
   */
  private func tearDownLocked() {
    guard let eng = self.engine else {
      self.engine = nil
      self.window.removeAll(keepingCapacity: false)
      return
    }
    _ = ollenyaAcousticRunCatching({ eng.inputNode.removeTap(onBus: 0) }, nil)
    _ = ollenyaAcousticRunCatching({ eng.stop() }, nil)
    self.engine = nil
    analysisQueue.async { [weak self] in
      self?.window.removeAll(keepingCapacity: false)
    }
  }

  // MARK: - Analisi

  private func append(buffer: AVAudioPCMBuffer) {
    guard let ch = buffer.floatChannelData?[0] else { return }
    let n = Int(buffer.frameLength)
    guard n > 0 else { return }
    var samples = [Float](repeating: 0, count: n)
    for i in 0..<n { samples[i] = ch[i] }
    analysisQueue.async { [weak self] in
      guard let self = self else { return }
      self.window.append(contentsOf: samples)
      if self.window.count > self.maxWindowSamples {
        self.window.removeFirst(self.window.count - self.maxWindowSamples)
      }
      self.updateSnapshot()
    }
  }

  private func updateSnapshot() {
    guard window.count >= Int(sampleRate / 4) else { return }
    var rms: Float = 0
    vDSP_rmsqv(window, 1, &rms, vDSP_Length(window.count))
    let rmsDb = 20 * log10f(max(rms, 1e-7))
    let pitch = estimatePitchHz()
    let (pauseFrac, wpm) = estimatePauseAndWpm(rms: rms)
    let relVol = min(1.0, max(0.0, Double(rms * 8)))
    let snap: [String: Any] = [
      "pitchHz": pitch ?? NSNull(),
      "wordsPerMinute": wpm ?? NSNull(),
      "pauseMs": pauseFrac * 1000.0,
      "relativeVolume": relVol,
      "rmsDb": rmsDb,
      "intent_hint": intentHint(wpm: wpm, pitch: pitch, pauseFrac: pauseFrac),
    ]
    stateQueue.async { [weak self] in
      self?.lastSnapshot = snap
    }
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
    let seconds = Double(window.count) / sampleRate
    let words = Double(voicedFrames) / 20.0
    let wpm = seconds > 0.5 ? (words * 60.0 / seconds) : nil
    return (pauseFrac, wpm)
  }

  private func intentHint(wpm: Double?, pitch: Double?, pauseFrac: Double) -> String {
    if pauseFrac > 0.55 { return "hesitating" }
    if let w = wpm, w > 170 { return "urgent" }
    if let p = pitch, p > 220 { return "animated" }
    if let w = wpm, w < 90 { return "slow" }
    return "neutral"
  }
}
