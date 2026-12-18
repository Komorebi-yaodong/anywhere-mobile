#import <React/RCTBridgeModule.h>
#import <UIKit/UIKit.h>
#import <math.h>

@interface MessageImage : NSObject <RCTBridgeModule>
@end

@implementation MessageImage
RCT_EXPORT_MODULE(MessageImage)
@synthesize viewRegistry_DEPRECATED = _viewRegistry_DEPRECATED;

+ (BOOL)requiresMainQueueSetup { return NO; }

RCT_EXPORT_METHOD(copy:(nonnull NSNumber *)tag resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    UIView *view = [self.viewRegistry_DEPRECATED viewForReactTag:tag];
    CGSize size = view.bounds.size;
    if (!view.window || size.width <= 0 || size.height <= 0) {
      reject(@"message_image_unmounted", @"这条消息已离开屏幕，请重新选择。", nil);
      return;
    }
    CGFloat deviceScale = view.window.screen.scale;
    CGFloat scale = MIN(deviceScale, MIN(sqrt(8000000.0 / (size.width * size.height)), 16000.0 / MAX(size.width, size.height)));
    if (!isfinite(scale) || scale < deviceScale * 0.2) {
      reject(@"message_image_too_large", @"这条消息过长，无法复制为单张清晰图片。", nil);
      return;
    }
    UIGraphicsImageRendererFormat *format = [UIGraphicsImageRendererFormat defaultFormat];
    format.scale = scale;
    format.opaque = YES;
    UIGraphicsImageRenderer *renderer = [[UIGraphicsImageRenderer alloc] initWithSize:size format:format];
    __block BOOL drew = NO;
    UIImage *image = [renderer imageWithActions:^(UIGraphicsImageRendererContext *context) {
      [[UIColor systemBackgroundColor] setFill];
      UIRectFill((CGRect){CGPointZero, size});
      drew = [view drawViewHierarchyInRect:(CGRect){CGPointZero, size} afterScreenUpdates:YES];
    }];
    NSData *png = drew && image ? UIImagePNGRepresentation(image) : nil;
    if (!png) {
      reject(@"message_image_failed", @"未能复制消息图片，请重试。", nil);
      return;
    }
    [[UIPasteboard generalPasteboard] setItems:@[@{@"public.png": png}]
                                        options:@{UIPasteboardOptionLocalOnly: @YES}];
    resolve(nil);
  });
}
@end
