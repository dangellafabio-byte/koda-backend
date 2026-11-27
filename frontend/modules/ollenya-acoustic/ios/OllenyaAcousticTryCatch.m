//
//  OllenyaAcousticTryCatch.m
//
#import "OllenyaAcousticTryCatch.h"

BOOL OllenyaAcousticRunCatching(void (NS_NOESCAPE ^block)(void),
                                NSString * _Nullable * _Nullable errorOut) {
  @try {
    block();
    return YES;
  } @catch (NSException *e) {
    NSString *reason = e.reason ?: @"<no reason>";
    NSString *name   = e.name   ?: @"<no name>";
    NSLog(@"[OllenyaAcoustic] NSException caught: %@: %@", name, reason);
    if (errorOut) {
      *errorOut = [NSString stringWithFormat:@"%@: %@", name, reason];
    }
    return NO;
  }
}
