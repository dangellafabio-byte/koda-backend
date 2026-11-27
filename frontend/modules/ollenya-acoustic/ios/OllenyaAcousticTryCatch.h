//
//  OllenyaAcousticTryCatch.h
//  Trampolino Objective-C per catturare NSException sollevate da
//  AVAudioEngine.installTap/prepare/start. Swift non può catturare
//  NSException direttamente (solo NSError via do/try/catch).
//  Questo header è reso pubblico dalla podspec e viene importato
//  automaticamente dalla Swift via il bridging modulemap generato
//  da CocoaPods per questo pod.
//
#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * Esegue `block` catturando qualunque NSException sollevata
 * sincronamente. Ritorna YES se nessuna eccezione, NO altrimenti.
 * Se `errorOut` non è NULL, in caso di eccezione viene popolato
 * con una stringa human-readable ("<Name>: <reason>").
 *
 * Il block è marcato NS_NOESCAPE: viene invocato prima del return
 * e non viene mai conservato.
 */
BOOL OllenyaAcousticRunCatching(void (NS_NOESCAPE ^block)(void),
                                NSString * _Nullable * _Nullable errorOut);

NS_ASSUME_NONNULL_END
