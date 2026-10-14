#include <CoreFoundation/CoreFoundation.h>
#include <CoreGraphics/CoreGraphics.h>
#include <CoreAudio/CoreAudio.h>
#include <ApplicationServices/ApplicationServices.h>
#include <Cocoa/Cocoa.h>
#include <memory>
#include <type_traits>

static_assert(sizeof(NSUInteger) == sizeof(size_t));
static_assert(sizeof(NSInteger) == sizeof(ptrdiff_t));
static_assert(std::is_same<std::unique_ptr<int>::element_type, int>::value);

NSUInteger BerrySDKProbe(NSExtensionContext *context, CFAttributedStringRef text) {
  AudioObjectPropertyAddress property = {
      kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal,
      kAudioObjectPropertyElementMain};
  return static_cast<NSUInteger>(CFAttributedStringGetLength(text)) +
         property.mElement + (context == nil) + UAZoomEnabled();
}
