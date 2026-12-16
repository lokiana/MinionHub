// This plugin is embedded only in the disposable macOS profiling Player.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

int MinionHubBeginCapture(const char *deviceName) {
    @autoreleasepool {
        MTLCaptureManager *manager = [MTLCaptureManager sharedCaptureManager];
        if (manager.isCapturing || ![manager supportsDestination:MTLCaptureDestinationGPUTraceDocument]) return 1;
        NSString *directory = NSProcessInfo.processInfo.environment[@"MINIONHUB_OUTPUT"];
        if (!directory.length) return 2;
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        if (![device.name isEqualToString:@(deviceName)]) return 3;
        MTLCaptureDescriptor *descriptor = [MTLCaptureDescriptor new];
        descriptor.captureObject = device;
        descriptor.destination = MTLCaptureDestinationGPUTraceDocument;
        descriptor.outputURL = [NSURL fileURLWithPath:[directory stringByAppendingPathComponent:@"Frame.gputrace"]];
        NSError *error = nil;
        if (![manager startCaptureWithDescriptor:descriptor error:&error]) return 4;
        return 0;
    }
}

void MinionHubEndCapture(void) {
    [[MTLCaptureManager sharedCaptureManager] stopCapture];
}
