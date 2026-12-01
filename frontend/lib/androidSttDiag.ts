/**
 * RC16.5 — diagnostica e auto-riparazione del riconoscimento vocale Android.
 * Solo Android: su iOS le funzioni non fanno nulla.
 *  - logga quali lingue offline sono installate (servizio Google on-device);
 *  - se il riconoscimento fallisce mostra il motivo a schermo (una volta al
 *    minuto), così si capisce anche senza leggere il registro;
 *  - se manca il pacchetto italiano offline apre il download di sistema.
 */
import { Alert, Platform } from "react-native";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";

let lastAlertAt = 0;
let downloadTried = false;

export function logAndroidLocales(): void {
  if (Platform.OS !== "android") return;
  (async () => {
    try {
      const m: any = ExpoSpeechRecognitionModule;
      const ondev = m.supportsOnDeviceRecognition?.();
      const avail = m.isRecognitionAvailable?.();
      let installed = "?";
      let supportsIt = "?";
      try {
        const r = await m.getSupportedLocales({ androidRecognitionServicePackage: "com.google.android.as" });
        installed = (r?.installedLocales || []).join(",") || "nessuna";
        supportsIt = String((r?.locales || []).some((l: string) => /^it/i.test(l)));
      } catch (e: any) {
        installed = `errore:${e?.message || e}`;
      }
      console.log(`[OLLENYA_ANDROID_LOCALES] ondevice=${ondev} available=${avail} installed_offline=${installed} it_supported=${supportsIt}`);
    } catch (e: any) {
      console.log(`[OLLENYA_ANDROID_LOCALES] probe failed: ${e?.message || e}`);
    }
  })();
}

const LANG_CODES = /language-not-supported|language-unavailable|service-not-allowed|not-allowed|network|server/i;
// RC16.10 — chiusure transitorie del servizio Google: gestite in silenzio
// (Mani libere riparte da solo). Niente popup, solo registro.
const TRANSIENT = /android_recognition_ended_early|android_transcript_stalled|^client$|no-match|speech-timeout|busy|aborted/i;

export function reportAndroidSttFailure(code: string, message = ""): void {
  if (Platform.OS !== "android") return;
  console.log(`[OLLENYA_ANDROID_STT_FAIL] code=${code} message="${message}"`);
  if (LANG_CODES.test(code) && !downloadTried) {
    downloadTried = true;
    (ExpoSpeechRecognitionModule as any)
      .androidTriggerOfflineModelDownload?.({ locale: "it-IT" })
      .then((r: any) => console.log(`[OLLENYA_ANDROID_STT_FAIL] offline_model_download status=${r?.status} ${r?.message || ""}`))
      .catch((e: any) => console.log(`[OLLENYA_ANDROID_STT_FAIL] offline_model_download error: ${e?.message || e}`));
  }
  const now = Date.now();
  if (TRANSIENT.test(code)) return;
  if (now - lastAlertAt < 60_000) return;
  lastAlertAt = now;
  try {
    Alert.alert(
      "Riconoscimento vocale non partito",
      `Codice: ${code}${message ? `\n${message}` : ""}\n\nFai uno screenshot di questo messaggio e mandalo allo sviluppatore.`,
    );
  } catch {}
}
