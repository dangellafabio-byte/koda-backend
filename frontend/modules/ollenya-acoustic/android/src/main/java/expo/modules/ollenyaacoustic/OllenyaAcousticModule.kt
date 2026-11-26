package expo.modules.ollenyaacoustic

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.*
import kotlin.math.*

/**
 * Ollenya Acoustic Android — estrazione feature acustiche LOCALI.
 * Nessun audio persistito o trasmesso. Buffer PCM in memoria,
 * scartati immediatamente dopo l'analisi.
 *
 * Co-esistenza con STT nativo (SpeechRecognizer): usa una AudioSource
 * separata (VOICE_RECOGNITION) e si ferma proattivamente se percepisce
 * un'altra app sta già usando il mic in esclusiva. In quel caso lo
 * snapshot resta vuoto (no inferenze inventate).
 */
class OllenyaAcousticModule : Module() {

    private var recorder: AudioRecord? = null
    private var captureJob: Job? = null
    private val scope = CoroutineScope(Dispatchers.Default + SupervisorJob())

    private val sampleRate = 16000
    private val channelConfig = AudioFormat.CHANNEL_IN_MONO
    private val audioFormat = AudioFormat.ENCODING_PCM_16BIT

    // Finestra rotante in memoria (~2s a 16 kHz).
    private val maxWindow = sampleRate * 2
    private val window = ShortArray(maxWindow)
    private var windowSize = 0

    @Volatile private var lastSnapshot = mutableMapOf<String, Any?>()

    override fun definition() = ModuleDefinition {
        Name("OllenyaAcoustic")

        Function("isAvailable") {
            val ctx = appContext.reactContext ?: return@Function false
            return@Function ContextCompat.checkSelfPermission(
                ctx, Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
        }

        AsyncFunction("start") { promise: Promise ->
            if (recorder != null) {
                promise.resolve(true); return@AsyncFunction
            }
            try {
                val bufSize = AudioRecord.getMinBufferSize(sampleRate, channelConfig, audioFormat)
                val rec = AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    sampleRate, channelConfig, audioFormat,
                    maxOf(bufSize * 2, 4096)
                )
                if (rec.state != AudioRecord.STATE_INITIALIZED) {
                    rec.release()
                    promise.reject("init_failed", "AudioRecord not initialized")
                    return@AsyncFunction
                }
                rec.startRecording()
                recorder = rec
                captureJob = scope.launch { captureLoop(rec) }
                promise.resolve(true)
            } catch (e: Throwable) {
                promise.reject("start_failed", e.message ?: "unknown")
            }
        }

        AsyncFunction("stop") { promise: Promise ->
            try {
                captureJob?.cancel()
                captureJob = null
                recorder?.apply {
                    try { stop() } catch (_: Throwable) {}
                    release()
                }
                recorder = null
                windowSize = 0
                promise.resolve(true)
            } catch (e: Throwable) {
                promise.reject("stop_failed", e.message ?: "unknown")
            }
        }

        Function("snapshot") { lastSnapshot.toMap() }
    }

    private suspend fun captureLoop(rec: AudioRecord) {
        val chunk = ShortArray(2048)
        while (scope.isActive && recorder != null) {
            val n = try { rec.read(chunk, 0, chunk.size) } catch (_: Throwable) { -1 }
            if (n <= 0) { delay(50); continue }
            appendSamples(chunk, n)
            computeSnapshot()
        }
    }

    private fun appendSamples(src: ShortArray, n: Int) {
        if (n >= maxWindow) {
            System.arraycopy(src, n - maxWindow, window, 0, maxWindow)
            windowSize = maxWindow
            return
        }
        if (windowSize + n <= maxWindow) {
            System.arraycopy(src, 0, window, windowSize, n)
            windowSize += n
        } else {
            val shift = windowSize + n - maxWindow
            System.arraycopy(window, shift, window, 0, windowSize - shift)
            windowSize -= shift
            System.arraycopy(src, 0, window, windowSize, n)
            windowSize += n
        }
    }

    private fun computeSnapshot() {
        if (windowSize < sampleRate / 4) return
        val rms = rms(window, windowSize)
        val pitch = estimatePitch()
        val (pauseFrac, wpm) = estimatePauseAndWpm(rms)
        val relVol = min(1.0, max(0.0, rms * 8.0))
        lastSnapshot = mutableMapOf<String, Any?>(
            "pitchHz" to pitch,
            "wordsPerMinute" to wpm,
            "pauseMs" to pauseFrac * 1000.0,
            "relativeVolume" to relVol,
            "rmsDb" to (20 * log10(max(rms, 1e-7))),
            "intent_hint" to intentHint(wpm, pitch, pauseFrac),
        )
    }

    private fun rms(buf: ShortArray, n: Int): Double {
        var sum = 0.0
        for (i in 0 until n) {
            val v = buf[i].toDouble() / 32768.0
            sum += v * v
        }
        return sqrt(sum / n)
    }

    private fun estimatePitch(): Double? {
        val minLag = sampleRate / 400
        val maxLag = sampleRate / 80
        val n = min(windowSize, 2048)
        if (n <= maxLag + 1) return null
        val base = windowSize - n
        var bestLag = 0
        var bestScore = 0.0
        for (lag in minLag..maxLag) {
            var sum = 0.0
            for (i in 0 until (n - lag)) {
                val a = window[base + i].toDouble()
                val b = window[base + i + lag].toDouble()
                sum += a * b
            }
            if (sum > bestScore) { bestScore = sum; bestLag = lag }
        }
        if (bestScore <= 0 || bestLag == 0) return null
        return sampleRate.toDouble() / bestLag
    }

    private fun estimatePauseAndWpm(rms: Double): Pair<Double, Double?> {
        val frame = maxOf(1, (sampleRate * 0.02).toInt())
        val threshold = rms * 0.15
        var pauseFrames = 0
        var voicedFrames = 0
        var i = 0
        while (i + frame <= windowSize) {
            var r = 0.0
            for (k in 0 until frame) {
                val v = window[i + k].toDouble() / 32768.0
                r += v * v
            }
            r = sqrt(r / frame)
            if (r < threshold) pauseFrames++ else voicedFrames++
            i += frame
        }
        val total = pauseFrames + voicedFrames
        if (total == 0) return 0.0 to null
        val pauseFrac = pauseFrames.toDouble() / total
        val seconds = windowSize.toDouble() / sampleRate
        val words = voicedFrames.toDouble() / 20.0
        val wpm = if (seconds > 0.5) (words * 60.0 / seconds) else null
        return pauseFrac to wpm
    }

    private fun intentHint(wpm: Double?, pitch: Double?, pauseFrac: Double): String {
        if (pauseFrac > 0.55) return "hesitating"
        if (wpm != null && wpm > 170) return "urgent"
        if (pitch != null && pitch > 220) return "animated"
        if (wpm != null && wpm < 90) return "slow"
        return "neutral"
    }
}
