#import <AppKit/AppKit.h>
#import <QuartzCore/CADisplayLink.h>
#import <QuartzCore/CAMetalLayer.h>
#include <cstdarg>
#include <cstdio>
#include <cstring>
#include <string_view>
#include <unistd.h>
#include <uno/runtime.h>

static UnoRuntime runtime;

static void AppLog(const char* format, ...) {
    va_list args;
    va_start(args, format);
    vfprintf(stderr, format, args);
    fputc('\n', stderr);
    va_end(args);
}

// Writes the output of the console and the errors to stdout as the runtime gives it, at once so that the output of other
// threads does not split it.
static void AppWrite(void*, const char* output) {
    write(STDOUT_FILENO, output, std::strlen(output));
}

// Application Support is inside the app's container in the App Sandbox, but apps outside it share it, so the
// app keeps its data in a folder named after its bundle.
static NSURL* appDataDirectory() {
    return [[NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory
                                                 inDomains:NSUserDomainMask].firstObject
        URLByAppendingPathComponent:NSBundle.mainBundle.bundleIdentifier
                        isDirectory:YES];
}

static NSDictionary* loadAppConfig() {
    NSURL* config_url = [NSBundle.mainBundle URLForResource:@"uno.config" withExtension:@"json"];
    return [NSJSONSerialization JSONObjectWithData:[NSData dataWithContentsOfURL:config_url] options:0 error:nil];
}

// The build phase that copies uno.config.json into the app has already validated the bundle settings.
static NSString* nativeBundlePath(NSDictionary* config) {
    NSDictionary* native_bundle = config[@"bundles"][@"native"];
    NSString* path = [config[@"dist"] stringByAppendingPathComponent:native_bundle[@"output"]];
    return [native_bundle[@"hermes"] boolValue]
        ? [path.stringByDeletingPathExtension stringByAppendingPathExtension:@"hbc"]
        : path;
}

// The optional window settings of uno.config.json, which only the macOS app reads.
static NSString* windowConfigError(id window_config) {
    if (![window_config isKindOfClass:NSDictionary.class]) {
        return @"window must be an object";
    }
    if (window_config[@"title"] && ![window_config[@"title"] isKindOfClass:NSString.class]) {
        return @"window.title must be a string";
    }
    for (NSString* key in @[@"width", @"height"]) {
        id value = window_config[key];
        if (value && !([value isKindOfClass:NSNumber.class] && [value doubleValue] > 0)) {
            return [NSString stringWithFormat:@"window.%@ must be a positive number", key];
        }
    }
    if (window_config[@"fullscreen"] && ![window_config[@"fullscreen"] isKindOfClass:NSNumber.class]) {
        return @"window.fullscreen must be a boolean";
    }
    return nil;
}

// AppKit numbers the secondary button 1 and the auxiliary button 2; the DOM numbers them the other way.
static int32_t domButton(NSInteger button_number) {
    switch (button_number) {
        case 1:
            return 2;
        case 2:
            return 1;
        default:
            return static_cast<int32_t>(button_number);
    }
}

// The view that the app draws on, which fills the window and passes the mouse to the runtime.
@interface AppSurfaceView : NSView
- (void)attach;
@end

@implementation AppSurfaceView {
    uint32_t pressed_buttons_;
}

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        self.wantsLayer = YES;
        self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        // Moves without a pressed button, also in an inactive window, as in desktop browsers.
        [self addTrackingArea:[[NSTrackingArea alloc]
            initWithRect:NSZeroRect
                 options:NSTrackingMouseMoved | NSTrackingActiveAlways | NSTrackingInVisibleRect
                   owner:self
                userInfo:nil]];
    }
    return self;
}

- (CALayer*)makeBackingLayer {
    CAMetalLayer* layer = [CAMetalLayer layer];
    layer.opaque = YES;
    return layer;
}

// Top-left origin, as in the DOM.
- (BOOL)isFlipped {
    return YES;
}

- (void)attach {
    runtime.setSurface({
        .handle = (__bridge void*)self.layer,
        .width = self.bounds.size.width,
        .height = self.bounds.size.height,
        .pixel_ratio = self.window.backingScaleFactor,
    });
}

- (void)setFrameSize:(NSSize)size {
    [super setFrameSize:size];
    runtime.resizeSurface(size.width, size.height, self.window.backingScaleFactor);
}

// The window's scale changes when it moves between displays.
- (void)viewDidChangeBackingProperties {
    [super viewDidChangeBackingProperties];
    runtime.resizeSurface(self.bounds.size.width, self.bounds.size.height, self.window.backingScaleFactor);
}

- (void)dispatchMouse:(NSEvent*)event action:(uno_mouse_action)action {
    const NSPoint location = [self convertPoint:event.locationInWindow fromView:nil];
    uno_mouse_event mouse_event = {
        .action = action,
        .time = event.timestamp,
        .x = location.x,
        .y = location.y,
        .ctrl_key = (event.modifierFlags & NSEventModifierFlagControl) != 0,
        .shift_key = (event.modifierFlags & NSEventModifierFlagShift) != 0,
        .alt_key = (event.modifierFlags & NSEventModifierFlagOption) != 0,
        .meta_key = (event.modifierFlags & NSEventModifierFlagCommand) != 0,
    };
    switch (action) {
        case UNO_MOUSE_DOWN:
            // AppKit's button n is bit n of the DOM's buttons.
            pressed_buttons_ |= 1u << event.buttonNumber;
            mouse_event.button = domButton(event.buttonNumber);
            break;
        case UNO_MOUSE_UP:
            pressed_buttons_ &= ~(1u << event.buttonNumber);
            mouse_event.button = domButton(event.buttonNumber);
            break;
        case UNO_MOUSE_MOVE:
            break;
        case UNO_MOUSE_WHEEL: {
            // Chromium on macOS reports 40 CSS pixels per wheel tick. Precise devices already report pixels.
            constexpr double PIXELS_PER_TICK = 40;
            const bool precise = event.hasPreciseScrollingDeltas;
            // AppKit moves the content in the opposite direction to the DOM scroll offset.
            mouse_event.delta_x = precise ? -event.scrollingDeltaX : -event.deltaX * PIXELS_PER_TICK;
            mouse_event.delta_y = precise ? -event.scrollingDeltaY : -event.deltaY * PIXELS_PER_TICK;
            mouse_event.delta_mode = 0;
            break;
        }
    }
    mouse_event.buttons = pressed_buttons_;
    runtime.dispatchMouse(mouse_event);
}

- (void)mouseDown:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_DOWN];
}

- (void)rightMouseDown:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_DOWN];
}

- (void)otherMouseDown:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_DOWN];
}

- (void)mouseUp:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_UP];
}

- (void)rightMouseUp:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_UP];
}

- (void)otherMouseUp:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_UP];
}

- (void)mouseMoved:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_MOVE];
}

- (void)mouseDragged:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_MOVE];
}

- (void)rightMouseDragged:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_MOVE];
}

- (void)otherMouseDragged:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_MOVE];
}

- (void)scrollWheel:(NSEvent*)event {
    [self dispatchMouse:event action:UNO_MOUSE_WHEEL];
}

@end

// The input of the keyboard sessions of the app. macOS has no on-screen keyboard: the keyboard stays hidden and the input
// bar sits at the bottom of the window, where the iOS input bar rests while its keyboard is hidden. It passes the value,
// the selection, the frame and the end of each session to the runtime.
@interface AppKeyboard : NSObject <NSTextFieldDelegate>
- (instancetype)initWithContainer:(NSView*)container_view;
- (void)open:(NSString*)value placeholder:(NSString*)placeholder secureTextEntry:(BOOL)secure_text_entry
    maxLength:(NSInteger)max_length inputVisible:(BOOL)input_visible
    appearance:(NSAppearance*)appearance session:(uint64_t)session;
- (void)close;
@end

@implementation AppKeyboard {
    __weak NSView* container_view_;
    NSVisualEffectView* input_bar_;
    NSTextField* input_;
    NSRange selection_range_;
    uint64_t session_;
    NSInteger max_length_;
    BOOL editing_;
}

- (instancetype)initWithContainer:(NSView*)container_view {
    self = [super init];
    if (self) {
        container_view_ = container_view;
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(selectionChanged:)
            name:NSTextViewDidChangeSelectionNotification object:nil];
    }
    return self;
}

- (void)selectionChanged:(NSNotification*)notification {
    if (notification.object != input_.currentEditor) {
        return;
    }
    // The field editor reports selections in the middle of an edit; a turn later the selection follows the
    // change, as on iOS and the web.
    __weak AppKeyboard* weak_self = self;
    dispatch_async(dispatch_get_main_queue(), ^{
        [weak_self passSelection];
    });
}

- (void)passFrames {
    uno_rect input = {};
    const bool input_visible = !input_bar_.hidden && input_bar_.alphaValue > 0;
    if (input_visible) {
        NSView* container_view = container_view_;
        NSRect input_frame = [input_bar_ convertRect:input_bar_.bounds toView:container_view];
        // Top-left origin, like the canvas coordinates; AppKit's origin is at the bottom left.
        input = {NSMinX(input_frame), NSHeight(container_view.bounds) - NSMaxY(input_frame),
                 NSWidth(input_frame), NSHeight(input_frame)};
    }
    runtime.setKeyboardFrames(session_, nullptr, input_visible ? &input : nullptr);
}

- (void)open:(NSString*)value placeholder:(NSString*)placeholder secureTextEntry:(BOOL)secure_text_entry
    maxLength:(NSInteger)max_length inputVisible:(BOOL)input_visible
    appearance:(NSAppearance*)appearance session:(uint64_t)session {
    NSView* container_view = container_view_;
    if (!input_bar_) {
        input_bar_ = [[NSVisualEffectView alloc] init];
        input_bar_.material = NSVisualEffectMaterialTitlebar;
        input_bar_.autoresizingMask = NSViewWidthSizable | NSViewMaxYMargin;
        input_bar_.postsFrameChangedNotifications = YES;
        [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(passFrames)
            name:NSViewFrameDidChangeNotification object:input_bar_];
    }

    editing_ = NO;
    // A secure input is a separate AppKit class, so switching between them replaces the input.
    if (!input_ || [input_ isKindOfClass:NSSecureTextField.class] != secure_text_entry) {
        [input_ removeFromSuperview];
        input_ = secure_text_entry ? [[NSSecureTextField alloc] init] : [[NSTextField alloc] init];
        input_.bezelStyle = NSTextFieldRoundedBezel;
        input_.delegate = self;
        input_.autoresizingMask = NSViewWidthSizable;
        [input_bar_ addSubview:input_];
    }

    session_ = session;
    selection_range_ = NSMakeRange(NSNotFound, 0);
    max_length_ = max_length;
    CGFloat input_height = input_.intrinsicContentSize.height;
    input_bar_.frame = NSMakeRect(0, 0, NSWidth(container_view.bounds), input_height + 16);
    input_.frame = NSMakeRect(16, 8, NSWidth(container_view.bounds) - 32, input_height);
    [container_view addSubview:input_bar_ positioned:NSWindowAbove relativeTo:nil];
    input_bar_.hidden = NO;
    input_bar_.alphaValue = input_visible ? 1 : 0;
    input_bar_.appearance = appearance;
    input_.stringValue = value;
    input_.placeholderString = placeholder;
    if (!input_.currentEditor) {
        [container_view.window makeFirstResponder:input_];
    }
    input_.currentEditor.selectedRange = NSMakeRange(input_.stringValue.length, 0);
    editing_ = YES;
    [self passSelection];
    [self passFrames];
}

- (void)controlTextDidChange:(NSNotification*)notification {
    NSTextView* editor = notification.userInfo[@"NSFieldEditor"];
    if (!editing_) {
        return;
    }
    if (!editor.hasMarkedText && max_length_ >= 0 && editor.string.length > (NSUInteger)max_length_) {
        NSRange character_range = [editor.string rangeOfComposedCharacterSequenceAtIndex:max_length_];
        editor.string = [editor.string substringToIndex:character_range.location];
    }
    runtime.setKeyboardValue(session_, editor.string.UTF8String);
    [self passSelection];
}

- (void)passSelection {
    NSText* editor = input_.currentEditor;
    if (!editing_ || !editor) {
        return;
    }
    NSRange range = editor.selectedRange;
    if (NSEqualRanges(range, selection_range_)) {
        return;
    }
    selection_range_ = range;
    runtime.setKeyboardSelection(session_, static_cast<int64_t>(range.location), static_cast<int64_t>(NSMaxRange(range)));
}

- (BOOL)control:(NSControl*)control textView:(NSTextView*)text_view doCommandBySelector:(SEL)selector {
    if (selector != @selector(insertNewline:)) {
        return NO;
    }
    [self endEditing:YES value:text_view.string];
    return YES;
}

- (void)controlTextDidEndEditing:(NSNotification*)notification {
    [self endEditing:NO value:((NSText*)notification.userInfo[@"NSFieldEditor"]).string];
}

// The value comes from the field editor: reading stringValue while editing writes it back to the editor.
- (void)endEditing:(BOOL)submitted value:(NSString*)value {
    if (!editing_) {
        return;
    }
    value = [value copy];
    [self close];
    runtime.endKeyboardSession(session_, value.UTF8String, submitted);
}

- (void)close {
    editing_ = NO;
    if (input_.currentEditor) {
        [input_.window makeFirstResponder:nil];
    }
    input_bar_.hidden = YES;
    [self passFrames];
}

@end

// The runtime calls it on its JS thread when the app opens or closes a keyboard session. Without an on-screen keyboard,
// the mode and the enter key hint do not apply, as in desktop browsers; Return submits the input.
static void AppOpenKeyboardSession(void* keyboard, const uno_keyboard_session* session) {
    AppKeyboard* app_keyboard = (__bridge AppKeyboard*)keyboard;
    if (!session) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [app_keyboard close];
        });
        return;
    }

    const std::string_view appearance = session->appearance;
    NSAppearance* input_appearance = appearance == "dark" ? [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua]
        : appearance == "light" ? [NSAppearance appearanceNamed:NSAppearanceNameAqua] : nil;
    NSString* value = @(session->value);
    NSString* placeholder = @(session->placeholder);
    const BOOL secure = session->secure;
    const NSInteger max_length = session->max_length;
    const BOOL input_visible = session->input_visible;
    const uint64_t session_id = session->id;
    dispatch_async(dispatch_get_main_queue(), ^{
        [app_keyboard open:value placeholder:placeholder secureTextEntry:secure maxLength:max_length
            inputVisible:input_visible appearance:input_appearance session:session_id];
    });
}

@interface AppDelegate : NSObject <NSApplicationDelegate, NSWindowDelegate>
@property(nonatomic, strong) NSWindow* window;
@property(nonatomic, copy) NSString* bundlePath;
@property(nonatomic, strong) CADisplayLink* displayLink;
@property(nonatomic, strong) AppKeyboard* keyboard;
@end

// The runtime calls it on its JS thread once its modules are ready.
static void AppRuntimeReady(void* app_delegate) {
    NSString* bundle_path = ((__bridge AppDelegate*)app_delegate).bundlePath;
    NSData* bytes = [NSData dataWithContentsOfFile:
        [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:bundle_path]];
    if (!runtime.evaluate(static_cast<const uint8_t*>(bytes.bytes), bytes.length, bundle_path.UTF8String)) {
        AppLog("[macos][error] failed to evaluate app bundle '%s'", bundle_path.UTF8String);
    }
}

// The runtime calls it on another thread once it is gone.
static void AppRuntimeDestroyed(void*) {
    dispatch_async(dispatch_get_main_queue(), ^{
        [NSApp replyToApplicationShouldTerminate:YES];
    });
}

// The app installs its own modules at the end of the file.
static void AppInstallModules();

@implementation AppDelegate

- (void)applicationDidFinishLaunching:(NSNotification*)notification {
    AppLog("[macos][debug] uno runtime %s", uno_runtime_version());
    NSMenu* app_menu = [[NSMenu alloc] init];
    [app_menu addItemWithTitle:@"Quit" action:@selector(terminate:) keyEquivalent:@"q"];
    NSApp.mainMenu = [[NSMenu alloc] init];
    [NSApp.mainMenu addItemWithTitle:@"" action:nil keyEquivalent:@""].submenu = app_menu;

    NSDictionary* config = loadAppConfig();
    NSDictionary* window_config = config[@"window"] ?: @{};
    if (NSString* error = windowConfigError(window_config)) {
        AppLog("[macos][error] uno.config.json %s", error.UTF8String);
        [NSApp terminate:nil];
        return;
    }

    NSRect content_rect = NSMakeRect(0, 0, [window_config[@"width"] ?: @1280 doubleValue],
                                     [window_config[@"height"] ?: @720 doubleValue]);
    self.window = [[NSWindow alloc] initWithContentRect:content_rect
                                              styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                                                        NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
                                                backing:NSBackingStoreBuffered
                                                  defer:NO];
    self.window.releasedWhenClosed = NO;
    // The window is created on every launch, so AppKit must not save it to restore it later.
    self.window.restorable = NO;
    self.window.title = window_config[@"title"] ?: config[@"title"] ?: NSProcessInfo.processInfo.processName;
    [self.window center];
    [self.window makeKeyAndOrderFront:nil];
    if ([window_config[@"fullscreen"] boolValue]) {
        [self.window toggleFullScreen:nil];
    }

    runtime = UnoRuntime({
        .resources = NSBundle.mainBundle.resourcePath.fileSystemRepresentation,
        .data = appDataDirectory().fileSystemRepresentation,
    });
    runtime.onError(AppWrite, nullptr);
    runtime.onConsole(AppWrite, nullptr);
    // The app delegate keeps the keyboard as long as the app, so the runtime can hold it without retaining it.
    self.keyboard = [[AppKeyboard alloc] initWithContainer:self.window.contentView];
    runtime.onKeyboard(AppOpenKeyboardSession, (__bridge void*)self.keyboard);

    self.bundlePath = nativeBundlePath(config);
    AppLog("[macos][debug] bundle '%s'", self.bundlePath.UTF8String);
    // The app delegate lives as long as the app, so the runtime can hold it without retaining it.
    runtime.onReady(AppRuntimeReady, (__bridge void*)self);

    AppInstallModules();

    if (!runtime.start()) {
        AppLog("[macos][error] failed to start runtime");
        runtime = {};
        return;
    }

    AppSurfaceView* surface_view = [[AppSurfaceView alloc] initWithFrame:self.window.contentView.bounds];
    [self.window.contentView addSubview:surface_view];
    [surface_view attach];

    // The display link of the view passes the frames of the app at the refresh rate of the display that shows the
    // window, whatever the focus.
    self.displayLink = [surface_view displayLinkWithTarget:self selector:@selector(onFrame:)];
    [self.displayLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];

    // The keys of the window reach the runtime before AppKit handles them, whatever view has the focus. They go on
    // to a text input with the focus, such as the input bar of AppKeyboard, and, with Command, to the menus and
    // the shortcuts of the system. The app takes the others, so AppKit does not beep for them.
    NSEventMask key_mask = NSEventMaskKeyDown | NSEventMaskKeyUp | NSEventMaskFlagsChanged;
    [NSEvent addLocalMonitorForEventsMatchingMask:key_mask handler:^NSEvent*(NSEvent* event) {
        if (event.window != self.window) {
            return event;
        }
        runtime.dispatchKey((__bridge void*)event);
        const bool passes = event.type == NSEventTypeFlagsChanged ||
                            [event.window.firstResponder conformsToProtocol:@protocol(NSTextInputClient)] ||
                            (event.modifierFlags & NSEventModifierFlagCommand);
        return passes ? event : nil;
    }];

    // The window passes its changes of visibility, focus and screen from now on.
    self.window.delegate = self;
    [self updateVisibility];
    [self updateOrientation];
}

- (void)onFrame:(CADisplayLink*)link {
    runtime.frame(link.timestamp);
}

// The orientation of the screen follows its shape, and desktop windows cannot lock it, as in desktop browsers, so
// the app does not apply the locks of Screen.setOrientation().
- (void)updateOrientation {
    NSSize size = (self.window.screen ?: NSScreen.mainScreen).frame.size;
    runtime.setOrientation(size.width >= size.height ? UNO_ORIENTATION_LANDSCAPE_PRIMARY
                                                     : UNO_ORIENTATION_PORTRAIT_PRIMARY);
}

- (void)applicationDidChangeScreenParameters:(NSNotification*)notification {
    [self updateOrientation];
}

- (void)windowDidChangeScreen:(NSNotification*)notification {
    [self updateOrientation];
}

// As in Safari, the app is hidden while it is hidden or its window is minimized.
- (void)updateVisibility {
    runtime.setVisible(!NSApp.hidden && !self.window.miniaturized);
}

- (void)applicationDidHide:(NSNotification*)notification {
    [self updateVisibility];
}

- (void)applicationDidUnhide:(NSNotification*)notification {
    [self updateVisibility];
}

- (void)windowDidMiniaturize:(NSNotification*)notification {
    [self updateVisibility];
}

- (void)windowDidDeminiaturize:(NSNotification*)notification {
    [self updateVisibility];
}

// The window has the focus while it is the key window, the one that receives the keys, as in browsers.
- (void)windowDidBecomeKey:(NSNotification*)notification {
    runtime.setFocused(true);
}

- (void)windowDidResignKey:(NSNotification*)notification {
    runtime.setFocused(false);
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication*)sender {
    return YES;
}

// The runtime must shut down before exit() destroys the statics its modules use, such as the WebGPU surface registry,
// so the app quits once it is gone. Meanwhile, the input and the frames that still arrive reach no runtime.
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication*)sender {
    runtime.destroy(AppRuntimeDestroyed, nullptr);
    return NSTerminateLater;
}

@end

int main() {
    @autoreleasepool {
        AppDelegate* delegate = [[AppDelegate alloc] init];
        NSApplication.sharedApplication.delegate = delegate;
        [NSApp run];
    }
    return 0;
}

// #include <memory>
// #include <uno/module.h>
//
// namespace jsi = facebook::jsi;
//
// // An example module of the host, which passes text both ways: the app sends it with
// // NativeModules.get('mymodule').send(text) and gets what the host sends with on(listener). From the main thread, the
// // host replies to each text and sends a tick every second, which post drops once the runtime is gone.
// class AppMyModule final : public UnoModule {
// public:
//     bool install(jsi::Runtime& runtime, jsi::Object& module, UnoPost post) override {
//         // From any thread: calls the listeners on the JS thread, which alone touches them.
//         auto emit = [this, post](std::string text) {
//             post([this, text = std::move(text)](jsi::Runtime& runtime) {
//                 for (size_t i = 0; i < listeners_.size(); ++i) {
//                     listeners_[i].call(runtime, text);
//                 }
//             });
//         };
//         module.setProperty(runtime, "on", jsi::Function::createFromHostFunction(
//             runtime, jsi::PropNameID::forAscii(runtime, "on"), 1,
//             [this](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) {
//                 if (count < 1) {
//                     throw jsi::JSError(runtime, "mymodule.on(listener) expects a function");
//                 }
//                 listeners_.push_back(args[0].asObject(runtime).asFunction(runtime));
//                 return jsi::Value::undefined();
//             }));
//         module.setProperty(runtime, "send", jsi::Function::createFromHostFunction(
//             runtime, jsi::PropNameID::forAscii(runtime, "send"), 1,
//             [emit](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) {
//                 if (count < 1) {
//                     throw jsi::JSError(runtime, "mymodule.send(text) expects a string");
//                 }
//                 const std::string text = args[0].asString(runtime).utf8(runtime);
//                 // The main thread, which AppKit needs. Work that must not block the UI goes to another queue, like
//                 // dispatch_get_global_queue(QOS_CLASS_UTILITY, 0): emit reaches the JS thread from any of them.
//                 dispatch_async(dispatch_get_main_queue(), ^{
//                     AppLog("[macos][debug] mymodule got '%s' from the app", text.c_str());
//                     emit("echo " + text);
//                 });
//                 return jsi::Value::undefined();
//             }));
//         dispatch_async(dispatch_get_main_queue(), ^{
//             __block int tick = 0;
//             [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(NSTimer*) {
//                 emit("tick " + std::to_string(++tick));
//             }];
//         });
//         return true;
//     }
//
// private:
//     std::vector<jsi::Function> listeners_;
// };

static void AppInstallModules() {
    // Uncomment it, with the example module above, to install it for the app as NativeModules.get('mymodule').
    // runtime.installModule("mymodule", std::make_unique<AppMyModule>());
}
