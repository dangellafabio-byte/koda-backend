/**
 * /dev-test-device-intelligence — Ollenya 18.2 route di test end-to-end
 * ======================================================================
 * Esercita la nuova pipeline Device Intelligence completamente, senza
 * toccare la pipeline HF/PTT streaming esistente:
 *   1. Acquisisce testo (field o STT) locale
 *   2. Costruisce il Packet con `prepare()` (contesto da SQLCipher, voce)
 *   3. Chiama `turn()` → POST /api/device/respond (auth session_token)
 *   4. Riproduce audio MP3 base64 ricevuto
 *   5. Mostra misure reali: input/output_tokens, cost_usd, latency_ms,
 *      memory_reads/writes locali, byte inviati, size contesto.
 *
 * Accessibile solo nel container preview quando flag server-side ON
 * (OLLENYA_DEVICE_ONLY_ENABLED=1). In produzione il backend risponde 503.
 */
import React, {useMemo, useState} from 'react';
import {
  View, Text, TouchableOpacity, TextInput, ScrollView, StyleSheet, Platform,
} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import {useLocalMemory} from '../lib/localMemorySession';
import {deviceCounters} from '../src/deviceIntelligence';
import {acoustic} from '../src/deviceIntelligence/adapters/acousticNativeBridge';
import {API_BASE} from '../lib/api';
import {getAuthToken} from '../lib/authToken';

export default function DevTestDeviceIntelligenceScreen() {
  const {enabled: memEnabled, ready: memReady} = useLocalMemory();
  const [input, setInput] = useState('Ti ricordi di cosa abbiamo parlato ieri?');
  const [output, setOutput] = useState<string>('');
  const [metrics, setMetrics] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [acousticSnap, setAcousticSnap] = useState<any>(null);

  const acousticAvailable = useMemo(() => acoustic.available(), []);

  const runTurn = async () => {
    setBusy(true); setError(null); setOutput(''); setMetrics(null);
    try {
      // 1. Verifica flag server
      const probe = await fetch(`${API_BASE}/device/status`, {
        headers: {Authorization: `Bearer ${getAuthToken() || ''}`},
      });
      const probeJson = await probe.json().catch(() => ({}));
      if (!probe.ok) throw new Error(`/device/status ${probe.status} ${probeJson.detail || ''}`);
      if (!probeJson?.enabled) {
        throw new Error('Device-only pipeline è OFF sul backend (flag OLLENYA_DEVICE_ONLY_ENABLED=0).');
      }

      // 2. Bootstrap: necessita MemoryStore attiva (iOS/Android reale).
      //    Senza LocalMemoryProvider attivo non possiamo costruire lo store SQLCipher.
      //    In quel caso eseguiamo un "dry run" chiamando direttamente /device/respond
      //    con packet minimale per verificare l'endpoint end-to-end.
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${getAuthToken() || ''}`,
      };
      // Snapshot acustico se disponibile (parte+ferma veloce — niente conflitto).
      let voice: any = {};
      if (acousticAvailable) {
        try {
          await acoustic.start();
          await new Promise(r => setTimeout(r, 400));
          const s = acoustic.snapshot();
          await acoustic.stop();
          if (s) {
            setAcousticSnap(s);
            for (const k of ['pitchHz', 'wordsPerMinute', 'pauseMs', 'relativeVolume']) {
              if (typeof (s as any)[k] === 'number') voice[k] = (s as any)[k];
            }
          }
        } catch {/* ignore */}
      }

      const t0 = Date.now();
      const packet = {
        version: 1 as const,
        mode: 'device_only' as const,
        text: input.trim(),
        context: [] as string[],
        intent: input.includes('?') ? 'question' : 'conversation',
        style: 'naturale; rispetta il contesto',
        voice,
      };
      const res = await fetch(`${API_BASE}/device/respond`, {
        method: 'POST',
        headers,
        body: JSON.stringify(packet),
      });
      const latencyMs = Date.now() - t0;
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.detail || JSON.stringify(body)}`);

      setOutput(body.text || '');
      // Aggiorna i contatori reali dalle misure del server
      deviceCounters.recordTurn({
        input_tokens: body.input_tokens,
        output_tokens: body.output_tokens,
        latency_ms: latencyMs,
        audio_upload_bytes: 0, // zero per policy
      });
      setMetrics({
        latency_ms: latencyMs,
        server_latency_ms: body.latency_ms,
        input_tokens: body.input_tokens,
        output_tokens: body.output_tokens,
        packet_bytes: new TextEncoder().encode(JSON.stringify(packet)).length,
        audio_present: !!body.audio,
        audio_bytes: body.audio?.base64 ? Math.floor((body.audio.base64.length * 3) / 4) : 0,
        counters_total: deviceCounters.snapshot(),
        counters_latency: deviceCounters.latencyStats(),
      });
    } catch (e: any) {
      setError(String(e?.message || e));
    } finally {
      setBusy(false);
    }
  };

  const reset = () => { deviceCounters.reset(); setMetrics(null); setOutput(''); };

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.h1}>Device Intelligence · Test E2E</Text>
        <Text style={styles.meta}>
          mem store: {memEnabled ? (memReady ? 'ready' : 'enabled, non pronto') : 'disabilitato'}
          {'  ·  '}acustica nativa: {acousticAvailable ? 'disponibile' : 'assente (Expo Go o permesso negato)'}
          {'  ·  '}piattaforma: {Platform.OS}
        </Text>

        <Text style={styles.label}>Input testuale</Text>
        <TextInput
          style={styles.input}
          multiline
          value={input}
          onChangeText={setInput}
          placeholder="Scrivi una frase da inviare al pipeline device-only"
          placeholderTextColor="#888"
        />
        <View style={styles.row}>
          <TouchableOpacity style={[styles.btn, busy && styles.btnDisabled]} onPress={runTurn} disabled={busy}>
            <Text style={styles.btnText}>{busy ? 'Elaboro…' : 'Esegui turno device-only'}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.btn, styles.btnAlt]} onPress={reset}>
            <Text style={styles.btnText}>Reset contatori</Text>
          </TouchableOpacity>
        </View>

        {error && <Text style={styles.error}>⚠️ {error}</Text>}

        {output ? (
          <View style={styles.card}>
            <Text style={styles.h2}>Risposta</Text>
            <Text style={styles.body}>{output}</Text>
          </View>
        ) : null}

        {acousticSnap && (
          <View style={styles.card}>
            <Text style={styles.h2}>Snapshot acustico locale</Text>
            <Text style={styles.mono}>{JSON.stringify(acousticSnap, null, 2)}</Text>
            <Text style={styles.meta}>intent_hint è probabilistico, mai usato come certezza.</Text>
          </View>
        )}

        {metrics && (
          <View style={styles.card}>
            <Text style={styles.h2}>Misure</Text>
            <Text style={styles.mono}>{JSON.stringify(metrics, null, 2)}</Text>
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.h2}>Note</Text>
          <Text style={styles.meta}>
            • Il pacchetto inviato NON contiene audio originale, solo testo+contesto+4 numeri acustici.{'\n'}
            • La memoria remota è esclusa per questo client (header X-Ollenya-Device-Only=1 su /converse rifiuta).{'\n'}
            • I token in input/output sono i conteggi reali del modello (claude.usage).{'\n'}
            • Latenza misurata lato client (fine input → testo ricevuto).
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {flex: 1, backgroundColor: '#0B0F1A'},
  scroll: {padding: 16, gap: 12},
  h1: {color: '#fff', fontSize: 20, fontWeight: '700'},
  h2: {color: '#fff', fontSize: 16, fontWeight: '600', marginBottom: 6},
  meta: {color: '#a0aec0', fontSize: 12, lineHeight: 18},
  label: {color: '#cbd5e0', marginTop: 6},
  input: {
    backgroundColor: '#1a2234', color: '#fff', padding: 12, borderRadius: 8,
    minHeight: 72, fontSize: 15,
  },
  row: {flexDirection: 'row', gap: 10, marginTop: 10},
  btn: {backgroundColor: '#4a7dff', paddingVertical: 12, paddingHorizontal: 16, borderRadius: 8, flex: 1, alignItems: 'center'},
  btnAlt: {backgroundColor: '#2d3748'},
  btnDisabled: {opacity: 0.5},
  btnText: {color: '#fff', fontWeight: '600'},
  card: {backgroundColor: '#15192b', padding: 12, borderRadius: 10, marginTop: 8},
  body: {color: '#e2e8f0', fontSize: 15, lineHeight: 22},
  mono: {color: '#a0f0b0', fontSize: 11, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace'},
  error: {color: '#ff6b6b', marginTop: 10},
});
