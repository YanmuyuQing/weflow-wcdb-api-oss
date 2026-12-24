// Decode one Annex B HEVC still supplied by the image viewer. No paths,
// account information, media keys or network access are needed.
#import <CoreImage/CoreImage.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <VideoToolbox/VideoToolbox.h>

#include <array>
#include <cstdint>
#include <cstdio>
#include <vector>

namespace {
constexpr size_t MaxInput = 32u << 20;
constexpr int64_t MaxPixels = 48'000'000;

template <class T> struct CFRef {
    T value = nullptr;
    CFRef() = default;
    CFRef(const CFRef&) = delete;
    CFRef& operator=(const CFRef&) = delete;
    ~CFRef() { if (value) CFRelease(value); }
};

struct Frame {
    std::array<const uint8_t*, 3> sets = {};
    std::array<size_t, 3> sizes = {};
    std::vector<uint8_t> bytes;
};

// The host already splits multi-picture containers into separate streams.
// Only take the first independent picture, including all of its slices.
bool parse(const std::vector<uint8_t>& input, Frame& frame) {
    auto marker = [&](size_t i) {
        while (i + 2 < input.size()) {
            if (input[i] == 0 && input[i+1] == 0 && input[i+2] == 1) return i;
            ++i;
        }
        return input.size();
    };
    size_t at = marker(0);
    while (at < input.size()) {
        const size_t start = at + 3;
        at = marker(start);
        size_t end = at;
        while (end > start && !input[end-1]) --end;
        if (end - start < 3) continue;
        const auto* data = input.data() + start;
        if ((data[0] & 128) || !(data[1] & 7)) return false;
        const unsigned type = (data[0] >> 1) & 63;
        if (type >= 32 && type <= 34) {
            if (!frame.bytes.empty()) break;
            frame.sets[type-32] = data;
            frame.sizes[type-32] = end - start;
        } else if (type < 32) {
            const bool first = data[2] & 128;
            if (first && !frame.bytes.empty()) break;
            if (frame.bytes.empty() && (!first || type < 16 || type > 21)) continue;
            const uint32_t length = CFSwapInt32HostToBig(static_cast<uint32_t>(end - start));
            const auto* size = reinterpret_cast<const uint8_t*>(&length);
            frame.bytes.insert(frame.bytes.end(), size, size + 4);
            frame.bytes.insert(frame.bytes.end(), data, data + (end - start));
        }
    }
    return frame.sets[0] && frame.sets[1] && frame.sets[2] && !frame.bytes.empty();
}

NSData* still(Frame& frame) {
    CFRef<CMVideoFormatDescriptionRef> format;
    if (CMVideoFormatDescriptionCreateFromHEVCParameterSets(
            nullptr, 3, frame.sets.data(), frame.sizes.data(), 4, nullptr, &format.value)) return nil;
    const auto dim = CMVideoFormatDescriptionGetDimensions(format.value);
    if (dim.width < 1 || dim.height < 1 || dim.width > 16384 || dim.height > 16384 ||
        int64_t(dim.width) * dim.height > MaxPixels) return nil;

    CFRef<CMBlockBufferRef> block;
    const size_t bytes = frame.bytes.size();
    if (CMBlockBufferCreateWithMemoryBlock(nullptr, frame.bytes.data(), bytes,
            kCFAllocatorNull, nullptr, 0, bytes, 0, &block.value)) return nil;
    CFRef<CMSampleBufferRef> sample;
    const CMSampleTimingInfo timing = {CMTimeMake(1, 1), kCMTimeZero, kCMTimeInvalid};
    if (CMSampleBufferCreateReady(nullptr, block.value, format.value, 1, 1, &timing, 1,
                                  &bytes, &sample.value)) return nil;
    CFRef<VTDecompressionSessionRef> session;
    if (VTDecompressionSessionCreate(nullptr, format.value, nullptr, nullptr, nullptr, &session.value))
        return nil;
    __block NSData* jpeg = nil;
    const OSStatus status = VTDecompressionSessionDecodeFrameWithOutputHandler(
        session.value, sample.value, 0, nullptr,
        ^(OSStatus error, VTDecodeInfoFlags flags, CVImageBufferRef image, CMTime, CMTime) {
            if (error || !image || (flags & kVTDecodeInfo_FrameDropped)) return;
            @autoreleasepool {
                CIImage* still = [CIImage imageWithCVPixelBuffer:image];
                CFRef<CGColorSpaceRef> space;
                space.value = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
                if (!space.value) return;
                CIContext* context = [CIContext contextWithOptions:nil];
                jpeg = [context JPEGRepresentationOfImage:still colorSpace:space.value
                    options:@{(__bridge NSString*)kCGImageDestinationLossyCompressionQuality: @0.94}];
            }
        });
    VTDecompressionSessionFinishDelayedFrames(session.value);
    VTDecompressionSessionWaitForAsynchronousFrames(session.value);
    VTDecompressionSessionInvalidate(session.value);
    return status == noErr ? jpeg : nil;
}
} // namespace

int main() {
    @autoreleasepool {
        std::vector<uint8_t> input;
        std::array<uint8_t, 65536> chunk;
        while (size_t n = std::fread(chunk.data(), 1, chunk.size(), stdin)) {
            if (input.size() + n > MaxInput) return 2;
            input.insert(input.end(), chunk.data(), chunk.data() + n);
        }
        if (std::ferror(stdin)) return 2;
        Frame frame;
        if (!parse(input, frame)) return 3;
        NSData* jpeg = still(frame);
        if (!jpeg || jpeg.length < 4 || jpeg.length > MaxInput) return 4;
        return std::fwrite(jpeg.bytes, 1, jpeg.length, stdout) == jpeg.length ? 0 : 5;
    }
}
