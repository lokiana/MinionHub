#include <node_api.h>
#import <ApplicationServices/ApplicationServices.h>
#import <AppKit/AppKit.h>
#include <math.h>
#include <string.h>
#include <unistd.h>

// This module runs in Electron's main process so macOS attributes both
// permission prompts and input events to the same application.
static napi_value error(napi_env env, const char *message) {
    napi_throw_error(env, NULL, message);
    return NULL;
}

static napi_value request_screen(napi_env env, napi_callback_info info) {
    napi_value result;
    napi_get_boolean(env, CGRequestScreenCaptureAccess(), &result);
    return result;
}

// Keep the office's own agent settings and approval buttons under human control.
static bool office_window_at(CGPoint point) {
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly, kCGNullWindowID));
    for (NSDictionary *window in windows) {
        CGRect bounds;
        if (![window[(__bridge NSString *)kCGWindowAlpha] doubleValue]) continue;
        if (CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(__bridge NSString *)kCGWindowBounds], &bounds) &&
            CGRectContainsPoint(bounds, point))
            return [window[(__bridge NSString *)kCGWindowOwnerPID] intValue] == getpid();
    }
    return false;
}

static napi_value focus_app(napi_env env, napi_callback_info info) {
    napi_value arg;
    size_t count = 1, length = 0;
    char name[512];
    napi_get_cb_info(env, info, &count, &arg, NULL, NULL);
    if (count != 1 || napi_get_value_string_utf8(env, arg, name, sizeof name, &length) != napi_ok || !length)
        return error(env, "Укажите название открытого приложения.");
    NSString *target = [NSString stringWithUTF8String:name];
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        if (app.processIdentifier == getpid() || app.activationPolicy != NSApplicationActivationPolicyRegular) continue;
        if ([app.bundleIdentifier isEqualToString:target] || (app.localizedName && [app.localizedName caseInsensitiveCompare:target] == NSOrderedSame)) {
            if (![app activateWithOptions:0]) return error(env, "Не удалось активировать приложение.");
            return NULL;
        }
    }
    return error(env, "Приложение с таким названием не открыто.");
}

static bool post(CGEventRef event) {
    if (!event) return false;
    CGEventPost(kCGHIDEventTap, event);
    CFRelease(event);
    return true;
}

static bool mouse_at(CGEventType type, CGMouseButton button, CGPoint point, int clicks) {
    CGEventRef event = CGEventCreateMouseEvent(NULL, type, point, button);
    if (!event) return false;
    CGEventSetIntegerValueField(event, kCGMouseEventClickState, clicks);
    return post(event);
}

static napi_value mouse(napi_env env, napi_callback_info info) {
    napi_value args[5];
    size_t count = 5;
    char action[20];
    double x, y, dx, dy;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    if (count != 5 || napi_get_value_string_utf8(env, args[0], action, sizeof action, NULL) != napi_ok ||
        napi_get_value_double(env, args[1], &x) != napi_ok || napi_get_value_double(env, args[2], &y) != napi_ok ||
        napi_get_value_double(env, args[3], &dx) != napi_ok || napi_get_value_double(env, args[4], &dy) != napi_ok ||
        !isfinite(x) || !isfinite(y) || !isfinite(dx) || !isfinite(dy))
        return error(env, "Invalid mouse arguments");
    CGPoint point = CGPointMake(x, y);
    if (strcmp(action, "move") != 0 && (office_window_at(point) ||
        (strcmp(action, "drag") == 0 && office_window_at(CGPointMake(dx,dy)))))
        return error(env, "Выберите рабочее приложение с помощью focus_app. Окно MinionHub управляется пользователем.");
    bool ok = mouse_at(kCGEventMouseMoved, kCGMouseButtonLeft, point, 0);
    if (strcmp(action, "scroll") == 0) {
        CGEventRef event = CGEventCreateScrollWheelEvent(NULL, kCGScrollEventUnitPixel, 2, (int32_t)-dy, (int32_t)-dx);
        if (event) CGEventSetLocation(event, point);
        ok = post(event) && ok;
    } else if (strcmp(action, "drag") == 0) {
        ok = mouse_at(kCGEventLeftMouseDown, kCGMouseButtonLeft, point, 1) && ok;
        for (int step = 1; step <= 10; step++) {
            CGPoint next = CGPointMake(x + (dx-x)*step/10, y + (dy-y)*step/10);
            ok = mouse_at(kCGEventLeftMouseDragged, kCGMouseButtonLeft, next, 1) && ok;
            usleep(6000);
        }
        ok = mouse_at(kCGEventLeftMouseUp, kCGMouseButtonLeft, CGPointMake(dx,dy), 1) && ok;
    } else if (strcmp(action, "move") != 0) {
        bool right = strcmp(action, "right_click") == 0;
        int clicks = strcmp(action, "double_click") == 0 ? 2 : 1;
        for (int n = 1; n <= clicks; n++) {
            CGMouseButton button = right ? kCGMouseButtonRight : kCGMouseButtonLeft;
            ok = mouse_at(right ? kCGEventRightMouseDown : kCGEventLeftMouseDown, button, point, n) && ok;
            ok = mouse_at(right ? kCGEventRightMouseUp : kCGEventLeftMouseUp, button, point, n) && ok;
        }
    }
    if (!ok) return error(env, "Could not create mouse event");
    return NULL;
}

static bool key_pair(CGKeyCode key, CGEventFlags flags, const UniChar *text, size_t length) {
    CGEventRef down = CGEventCreateKeyboardEvent(NULL, key, true);
    CGEventRef up = CGEventCreateKeyboardEvent(NULL, key, false);
    if (!down || !up) {
        if (down) CFRelease(down);
        if (up) CFRelease(up);
        return false;
    }
    CGEventSetFlags(down, flags);
    CGEventSetFlags(up, flags);
    if (text) {
        CGEventKeyboardSetUnicodeString(down, length, text);
        CGEventKeyboardSetUnicodeString(up, length, text);
    }
    post(down);
    post(up);
    return true;
}

static napi_value key(napi_env env, napi_callback_info info) {
    napi_value args[2];
    size_t count = 2;
    uint32_t code, flags;
    napi_get_cb_info(env, info, &count, args, NULL, NULL);
    if (count != 2 || napi_get_value_uint32(env, args[0], &code) != napi_ok ||
        napi_get_value_uint32(env, args[1], &flags) != napi_ok || code > 127)
        return error(env, "Invalid key");
    if (NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == getpid())
        return error(env, "Сначала переключитесь на рабочее приложение с помощью focus_app.");
    if (!key_pair(code, flags, NULL, 0)) return error(env, "Could not create keyboard event");
    return NULL;
}

static napi_value type_text(napi_env env, napi_callback_info info) {
    napi_value arg;
    size_t count = 1, length = 0;
    char16_t text[2049];
    napi_get_cb_info(env, info, &count, &arg, NULL, NULL);
    if (count != 1 || napi_get_value_string_utf16(env, arg, NULL, 0, &length) != napi_ok || length > 2048 ||
        napi_get_value_string_utf16(env, arg, text, 2049, &length) != napi_ok)
        return error(env, "Invalid text");
    if (NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == getpid())
        return error(env, "Сначала переключитесь на рабочее приложение с помощью focus_app.");
    for (size_t i = 0; i < length;) {
        size_t chunk = length-i < 20 ? length-i : 20;
        if (i+chunk < length && CFStringIsSurrogateHighCharacter(text[i+chunk-1])) chunk--;
        if (!key_pair(0, 0, (const UniChar *)text+i, chunk)) return error(env, "Could not type text");
        i += chunk;
    }
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor methods[] = {
        { .utf8name="requestScreen", .method=request_screen },
        { .utf8name="focusApp", .method=focus_app },
        { .utf8name="mouse", .method=mouse },
        { .utf8name="key", .method=key },
        { .utf8name="typeText", .method=type_text }
    };
    napi_define_properties(env, exports, sizeof methods/sizeof methods[0], methods);
    return exports;
}
