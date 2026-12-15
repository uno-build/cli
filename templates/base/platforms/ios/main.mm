
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <QuartzCore/CAMetalLayer.h>
#import <TargetConditionals.h>
#include <cstdint>
#include <cstdarg>
#include <cstring>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <string_view>
#include <vector>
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

static bool readBundleBytes(NSString* filename,
                            std::vector<uint8_t>* outBytes,
                            std::string* outError) {
    if (!filename || !outBytes) {
        if (outError) {
            *outError = "bundle asset read requires a filename and output buffer";
        }
        return false;
    }

    @autoreleasepool {
        NSBundle* bundle = [NSBundle mainBundle];
        NSString* resourcePath = [bundle resourcePath];
        NSString* fullPath = [resourcePath stringByAppendingPathComponent:filename];

        NSFileManager* fileManager = [NSFileManager defaultManager];
        if (![fileManager fileExistsAtPath:fullPath]) {
            if (outError) {
                *outError = "could not find asset in bundle: " + std::string([filename UTF8String]);
            }
            return false;
        }

        NSError* readError = nil;
        NSData* data = [NSData dataWithContentsOfFile:fullPath options:0 error:&readError];
        if (!data) {
            if (outError) {
                NSString* message = readError.localizedDescription ?: @"unknown asset read error";
                *outError = std::string([message UTF8String]);
            }
            return false;
        }

        const size_t length = static_cast<size_t>(data.length);
        outBytes->resize(length);
        if (length > 0) {
            std::memcpy(outBytes->data(), data.bytes, length);
        }
        return true;
    }
}

// The app keeps its data in Application Support, in a folder named after its bundle.
static NSURL* appDataDirectory() {
    return [[NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory
                                                 inDomains:NSUserDomainMask].firstObject
        URLByAppendingPathComponent:NSBundle.mainBundle.bundleIdentifier
                        isDirectory:YES];
}

static bool loadAppConfig(std::string* outValue,
                          NSString* __strong* outOrientation,
                          std::string* outError) {
    if (!outValue) {
        if (outError) {
            *outError = "config load requires an output value";
        }
        return false;
    }

    @autoreleasepool {
        NSString* configPath = [[NSBundle mainBundle] pathForResource:@"uno.config" ofType:@"json"];
        if (!configPath) {
            if (outError) {
                *outError = "could not find uno.config.json in app bundle";
            }
            return false;
        }

        NSError* readError = nil;
        NSData* configData = [NSData dataWithContentsOfFile:configPath options:0 error:&readError];
        if (!configData) {
            if (outError) {
                NSString* message = readError.localizedDescription ?: @"unknown config read error";
                *outError = std::string([message UTF8String]);
            }
            return false;
        }

        NSError* parseError = nil;
        id jsonObject = [NSJSONSerialization JSONObjectWithData:configData
                                                       options:0
                                                         error:&parseError];
        if (!jsonObject || ![jsonObject isKindOfClass:[NSDictionary class]]) {
            if (outError) {
                NSString* message = parseError.localizedDescription ?: @"invalid JSON root";
                *outError = std::string([message UTF8String]);
            }
            return false;
        }

        id orientationValue = [(NSDictionary*)jsonObject objectForKey:@"orientation"] ?: @"any";
        if (![@[@"any", @"portrait", @"portrait-primary", @"portrait-secondary",
                @"landscape", @"landscape-primary", @"landscape-secondary"]
              containsObject:orientationValue]) {
            if (outError) {
                *outError = "uno.config.json orientation must be any, portrait, portrait-primary, portrait-secondary, "
                            "landscape, landscape-primary or landscape-secondary";
            }
            return false;
        }

        id distValue = [(NSDictionary*)jsonObject objectForKey:@"dist"];
        if (![distValue isKindOfClass:[NSString class]] || [(NSString*)distValue length] == 0) {
            if (outError) {
                *outError = "uno.config.json dist must be a non-empty string";
            }
            return false;
        }

        id bundlesValue = [(NSDictionary*)jsonObject objectForKey:@"bundles"];
        if (![bundlesValue isKindOfClass:[NSDictionary class]]) {
            if (outError) {
                *outError = "uno.config.json must contain a bundles object";
            }
            return false;
        }

        id nativeValue = [(NSDictionary*)bundlesValue objectForKey:@"native"];
        if (![nativeValue isKindOfClass:[NSDictionary class]]) {
            if (outError) {
                *outError = "uno.config.json must contain a bundles.native object";
            }
            return false;
        }

        id outputValue = [(NSDictionary*)nativeValue objectForKey:@"output"];
        if (![outputValue isKindOfClass:[NSString class]] || [(NSString*)outputValue length] == 0) {
            if (outError) {
                *outError = "uno.config.json bundles.native.output must be a non-empty string";
            }
            return false;
        }

        NSString* bundlePath = [(NSString*)distValue
            stringByAppendingPathComponent:(NSString*)outputValue];
        // With hermes, the build compiles the bundle to Hermes bytecode, next to it with the .hbc extension.
        if ([[(NSDictionary*)nativeValue objectForKey:@"hermes"] boolValue]) {
            bundlePath = [[bundlePath stringByDeletingPathExtension] stringByAppendingPathExtension:@"hbc"];
        }

        *outValue = [bundlePath UTF8String];
        *outOrientation = orientationValue;
        return true;
    }
}

// The view that the app draws on, which fills the window and passes its touches to the runtime.
@interface AppSurfaceView : UIView
- (void)attach;
@end

@implementation AppSurfaceView {
    NSMutableDictionary<NSValue*, NSNumber*>* touch_ids_;
    uint32_t next_touch_id_;
}

+ (Class)layerClass {
    return [CAMetalLayer class];
}

- (instancetype)initWithFrame:(CGRect)frame {
    self = [super initWithFrame:frame];
    if (self) {
        self.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
        self.multipleTouchEnabled = YES;
        self.layer.opaque = YES;
        touch_ids_ = [NSMutableDictionary dictionary];
        next_touch_id_ = 1;
    }
    return self;
}

- (void)attach {
    runtime.setSurface({
        .handle = (__bridge void*)self.layer,
        .width = self.bounds.size.width,
        .height = self.bounds.size.height,
        .pixel_ratio = UIScreen.mainScreen.scale,
    });
}

- (void)layoutSubviews {
    [super layoutSubviews];
    runtime.resizeSurface(self.bounds.size.width, self.bounds.size.height, UIScreen.mainScreen.scale);
}

- (void)touchesBegan:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
    [self dispatchTouches:touches phase:UNO_TOUCH_START event:event];
}

- (void)touchesMoved:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
    [self dispatchTouches:touches phase:UNO_TOUCH_MOVE event:event];
}

- (void)touchesEnded:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
    [self dispatchTouches:touches phase:UNO_TOUCH_END event:event];
}

- (void)touchesCancelled:(NSSet<UITouch*>*)touches withEvent:(UIEvent*)event {
    [self dispatchTouches:touches phase:UNO_TOUCH_CANCEL event:event];
}

// A move passes each of the samples that iOS coalesced into it, one touch at a time.
- (void)dispatchTouches:(NSSet<UITouch*>*)touches phase:(uno_touch_phase)phase event:(UIEvent*)event {
    if (phase == UNO_TOUCH_MOVE) {
        for (UITouch* touch in touches) {
            const uint32_t touch_id = [self idOfTouch:touch];
            NSArray<UITouch*>* samples = [event coalescedTouchesForTouch:touch];
            for (UITouch* sample in samples.count ? samples : @[touch]) {
                const CGPoint location = [sample locationInView:self];
                const uno_touch changed = {touch_id, location.x, location.y};
                runtime.dispatchTouches(phase, sample.timestamp, &changed, 1);
            }
        }
        return;
    }

    std::vector<uno_touch> changed;
    for (UITouch* touch in touches) {
        const CGPoint location = [touch locationInView:self];
        changed.push_back({[self idOfTouch:touch], location.x, location.y});
    }
    runtime.dispatchTouches(phase, touches.anyObject.timestamp, changed.data(), changed.size());
    if (phase == UNO_TOUCH_END || phase == UNO_TOUCH_CANCEL) {
        for (UITouch* touch in touches) {
            [touch_ids_ removeObjectForKey:[NSValue valueWithNonretainedObject:touch]];
        }
    }
}

// The id that a touch keeps while it touches.
- (uint32_t)idOfTouch:(UITouch*)touch {
    NSValue* key = [NSValue valueWithNonretainedObject:touch];
    NSNumber* touch_id = touch_ids_[key];
    if (!touch_id) {
        touch_id = @(next_touch_id_++);
        touch_ids_[key] = touch_id;
    }
    return touch_id.unsignedIntValue;
}

@end

// The root view controller, which passes the orientation of the screen to the runtime, locks it as the app asks and
// hides the status bar.
@interface AppViewController : UIViewController
- (instancetype)initWithOrientation:(NSString*)orientation;
- (void)setOrientation:(NSString*)orientation;
- (void)applyOrientationToWindowScene:(UIWindowScene*)windowScene;
@end

@implementation AppViewController {
    NSString* orientation_;
    BOOL orientation_applied_;
}

- (instancetype)initWithOrientation:(NSString*)orientation {
    self = [super init];
    if (self) {
        [self setOrientation:orientation];
    }
    return self;
}

- (void)setOrientation:(NSString*)orientation {
    orientation_ = [orientation copy];
    orientation_applied_ = NO;
    UIWindowScene* window_scene = self.viewIfLoaded.window.windowScene;
    if (window_scene) {
        [self setNeedsUpdateOfSupportedInterfaceOrientations];
        [self applyOrientationToWindowScene:window_scene];
    }
}

- (UIInterfaceOrientationMask)supportedInterfaceOrientations {
    if ([orientation_ isEqualToString:@"portrait"]) {
        return orientation_applied_
            ? UIInterfaceOrientationMaskPortrait | UIInterfaceOrientationMaskPortraitUpsideDown
            : UIInterfaceOrientationMaskPortrait;
    }
    if ([orientation_ isEqualToString:@"portrait-primary"]) {
        return UIInterfaceOrientationMaskPortrait;
    }
    if ([orientation_ isEqualToString:@"portrait-secondary"]) {
        return UIInterfaceOrientationMaskPortraitUpsideDown;
    }
    if ([orientation_ isEqualToString:@"landscape"]) {
        return orientation_applied_ ? UIInterfaceOrientationMaskLandscape : UIInterfaceOrientationMaskLandscapeRight;
    }
    if ([orientation_ isEqualToString:@"landscape-secondary"]) {
        return UIInterfaceOrientationMaskLandscapeLeft;
    }
    if ([orientation_ isEqualToString:@"landscape-primary"]) {
        return UIInterfaceOrientationMaskLandscapeRight;
    }
    return [super supportedInterfaceOrientations];
}

// The app fills the screen without the status bar, as on Android, so that it does not cover the top of the game.
- (BOOL)prefersStatusBarHidden {
    return YES;
}

- (void)applyOrientationToWindowScene:(UIWindowScene*)windowScene {
    switch (windowScene.effectiveGeometry.interfaceOrientation) {
        case UIInterfaceOrientationPortrait:
            runtime.setOrientation(UNO_ORIENTATION_PORTRAIT_PRIMARY);
            break;
        case UIInterfaceOrientationPortraitUpsideDown:
            runtime.setOrientation(UNO_ORIENTATION_PORTRAIT_SECONDARY);
            break;
        case UIInterfaceOrientationLandscapeRight:
            runtime.setOrientation(UNO_ORIENTATION_LANDSCAPE_PRIMARY);
            break;
        case UIInterfaceOrientationLandscapeLeft:
            runtime.setOrientation(UNO_ORIENTATION_LANDSCAPE_SECONDARY);
            break;
        default:
            break;
    }
    if (orientation_applied_ || [orientation_ isEqualToString:@"any"]) {
        return;
    }

    UIInterfaceOrientationMask orientation_mask = self.supportedInterfaceOrientations;
    if (orientation_mask & (1 << windowScene.effectiveGeometry.interfaceOrientation)) {
        orientation_applied_ = YES;
        if ([orientation_ isEqualToString:@"portrait"] || [orientation_ isEqualToString:@"landscape"]) {
            [self setNeedsUpdateOfSupportedInterfaceOrientations];
        }
        return;
    }

    UIWindowSceneGeometryPreferencesIOS* preferences =
        [[UIWindowSceneGeometryPreferencesIOS alloc] initWithInterfaceOrientations:orientation_mask];
    [windowScene requestGeometryUpdateWithPreferences:preferences errorHandler:^(NSError* error) {
        AppLog("[ios][error] failed to apply orientation: %s", error.localizedDescription.UTF8String);
    }];
}

@end

// The runtime calls it on its JS thread when the app locks the orientation of the screen.
static void AppLockOrientation(void* view_controller, const char* orientation) {
    AppViewController* controller = (__bridge AppViewController*)view_controller;
    NSString* lock = @(orientation);
    dispatch_async(dispatch_get_main_queue(), ^{
        [controller setOrientation:lock];
    });
}

// The input of the keyboard sessions of the app: a bar with a text field that rests on the on-screen keyboard. It passes
// the value, the selection, the frames and the end of each session to the runtime.
@interface AppKeyboard : NSObject <UITextFieldDelegate>
- (instancetype)initWithContainer:(UIView*)container_view;
- (void)open:(NSString*)value placeholder:(NSString*)placeholder keyboardType:(UIKeyboardType)keyboard_type
    returnKeyType:(UIReturnKeyType)return_key_type secureTextEntry:(BOOL)secure_text_entry
    maxLength:(NSInteger)max_length inputVisible:(BOOL)input_visible
    appearance:(UIUserInterfaceStyle)appearance session:(uint64_t)session;
- (void)close;
@end

@implementation AppKeyboard {
    __weak UIView* container_view_;
    UIVisualEffectView* input_bar_;
    UITextField* input_;
    UIButton* done_button_;
    CGRect keyboard_frame_;
    NSRange selection_range_;
    uint64_t session_;
    NSInteger max_length_;
    BOOL editing_;
}

- (instancetype)initWithContainer:(UIView*)container_view {
    self = [super init];
    if (self) {
        container_view_ = container_view;
        keyboard_frame_ = CGRectNull;
        for (NSNotificationName name in @[UIKeyboardDidShowNotification,
                                           UIKeyboardDidHideNotification,
                                           UIKeyboardDidChangeFrameNotification]) {
            [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(keyboardGeometryChanged:)
                name:name object:nil];
        }
    }
    return self;
}

- (void)keyboardGeometryChanged:(NSNotification*)notification {
    UIWindow* window = container_view_.window;
    if (!window || ![notification.userInfo[UIKeyboardIsLocalUserInfoKey] boolValue]) {
        return;
    }

    keyboard_frame_ = CGRectNull;
    if (![notification.name isEqualToString:UIKeyboardDidHideNotification]) {
        CGRect frame = [notification.userInfo[UIKeyboardFrameEndUserInfoKey] CGRectValue];
        frame = [window convertRect:frame fromCoordinateSpace:window.screen.coordinateSpace];
        CGRect intersection = CGRectIntersection(frame, window.bounds);
        if (!CGRectIsEmpty(intersection)) {
            keyboard_frame_ = frame;
        }
    }
    [self passFrames];
}

// In the points of the window, which the surface fills.
- (void)passFrames {
    const uno_rect keyboard = {keyboard_frame_.origin.x, keyboard_frame_.origin.y,
                               keyboard_frame_.size.width, keyboard_frame_.size.height};
    uno_rect input = {};
    const bool input_visible = !input_bar_.hidden && input_bar_.alpha > 0;
    if (input_visible) {
        [container_view_ layoutIfNeeded];
        CGRect input_frame = [input_bar_ convertRect:input_bar_.bounds toView:container_view_.window];
        input = {input_frame.origin.x, input_frame.origin.y, input_frame.size.width, input_frame.size.height};
    }
    runtime.setKeyboardFrames(session_, CGRectIsNull(keyboard_frame_) ? nullptr : &keyboard,
                              input_visible ? &input : nullptr);
}

- (void)open:(NSString*)value placeholder:(NSString*)placeholder keyboardType:(UIKeyboardType)keyboard_type
    returnKeyType:(UIReturnKeyType)return_key_type secureTextEntry:(BOOL)secure_text_entry
    maxLength:(NSInteger)max_length inputVisible:(BOOL)input_visible
    appearance:(UIUserInterfaceStyle)appearance session:(uint64_t)session {
    UIView* container_view = container_view_;
    if (!input_) {
        input_bar_ = [[UIVisualEffectView alloc] initWithEffect:
            [UIBlurEffect effectWithStyle:UIBlurEffectStyleSystemChromeMaterial]];
        input_bar_.translatesAutoresizingMaskIntoConstraints = NO;
        input_bar_.preservesSuperviewLayoutMargins = YES;

        input_ = [[UITextField alloc] init];
        input_.borderStyle = UITextBorderStyleRoundedRect;
        input_.delegate = self;
        input_.translatesAutoresizingMaskIntoConstraints = NO;
        [input_ addTarget:self action:@selector(textChanged:) forControlEvents:UIControlEventEditingChanged];

        // Number and decimal pads have no return key on iOS, so the bar offers Done beside the field.
        done_button_ = [UIButton buttonWithType:UIButtonTypeSystem];
        [done_button_ setTitle:@"Done" forState:UIControlStateNormal];
        done_button_.titleLabel.font = [UIFont systemFontOfSize:17 weight:UIFontWeightSemibold];
        [done_button_ setContentHuggingPriority:UILayoutPriorityRequired forAxis:UILayoutConstraintAxisHorizontal];
        [done_button_ setContentCompressionResistancePriority:UILayoutPriorityRequired
            forAxis:UILayoutConstraintAxisHorizontal];
        [done_button_ addTarget:self action:@selector(donePressed:) forControlEvents:UIControlEventTouchUpInside];

        UIStackView* row = [[UIStackView alloc] initWithArrangedSubviews:@[input_, done_button_]];
        row.axis = UILayoutConstraintAxisHorizontal;
        row.alignment = UIStackViewAlignmentFill;
        row.spacing = 8;
        row.translatesAutoresizingMaskIntoConstraints = NO;
        [input_bar_.contentView addSubview:row];
        [container_view addSubview:input_bar_];

        [NSLayoutConstraint activateConstraints:@[
            [input_bar_.leadingAnchor constraintEqualToAnchor:container_view.leadingAnchor],
            [input_bar_.trailingAnchor constraintEqualToAnchor:container_view.trailingAnchor],
            [input_bar_.bottomAnchor constraintEqualToAnchor:container_view.keyboardLayoutGuide.topAnchor],
            [row.leadingAnchor constraintEqualToAnchor:input_bar_.layoutMarginsGuide.leadingAnchor],
            [row.trailingAnchor constraintEqualToAnchor:input_bar_.layoutMarginsGuide.trailingAnchor],
            [row.topAnchor constraintEqualToAnchor:input_bar_.topAnchor constant:8],
            [row.bottomAnchor constraintEqualToAnchor:input_bar_.bottomAnchor constant:-8],
            [input_.heightAnchor constraintEqualToConstant:36],
        ]];
    }

    editing_ = NO;
    session_ = session;
    selection_range_ = NSMakeRange(NSNotFound, 0);
    max_length_ = max_length;
    input_bar_.hidden = NO;
    input_bar_.alpha = input_visible ? 1 : 0;
    input_bar_.accessibilityElementsHidden = !input_visible;
    done_button_.hidden = keyboard_type != UIKeyboardTypeNumberPad && keyboard_type != UIKeyboardTypeDecimalPad;
    [container_view bringSubviewToFront:input_bar_];
    [container_view layoutIfNeeded];
    input_bar_.overrideUserInterfaceStyle = appearance;
    input_.keyboardAppearance = appearance == UIUserInterfaceStyleDark ? UIKeyboardAppearanceDark
        : appearance == UIUserInterfaceStyleLight ? UIKeyboardAppearanceLight : UIKeyboardAppearanceDefault;
    input_.keyboardType = keyboard_type;
    input_.returnKeyType = return_key_type;
    input_.secureTextEntry = secure_text_entry;
    input_.text = value;
    input_.placeholder = placeholder;
    editing_ = YES;
    if (input_.isFirstResponder) {
        [input_ reloadInputViews];
    } else {
        [input_ becomeFirstResponder];
    }
    [self passSelection];
    [self passFrames];
}

- (void)textChanged:(UITextField*)input {
    if (!input.markedTextRange && max_length_ >= 0 && input.text.length > (NSUInteger)max_length_) {
        NSRange character_range = [input.text rangeOfComposedCharacterSequenceAtIndex:max_length_];
        input.text = [input.text substringToIndex:character_range.location];
    }
    runtime.setKeyboardValue(session_, input.text.UTF8String);
    [self passSelection];
}

- (void)textFieldDidChangeSelection:(UITextField*)input {
    [self passSelection];
}

- (void)passSelection {
    UITextRange* selection = input_.selectedTextRange;
    if (!editing_ || !selection) {
        return;
    }
    NSInteger start = [input_ offsetFromPosition:input_.beginningOfDocument toPosition:selection.start];
    NSInteger end = [input_ offsetFromPosition:input_.beginningOfDocument toPosition:selection.end];
    NSRange range = NSMakeRange(start, end - start);
    if (NSEqualRanges(range, selection_range_)) {
        return;
    }
    selection_range_ = range;
    runtime.setKeyboardSelection(session_, start, end);
}

- (BOOL)textField:(UITextField*)input shouldChangeCharactersInRange:(NSRange)range
    replacementString:(NSString*)replacement {
    if (max_length_ < 0 || input.markedTextRange || replacement.length == 0) {
        return YES;
    }
    NSUInteger retained_length = input.text.length - range.length;
    if (retained_length + replacement.length <= (NSUInteger)max_length_) {
        return YES;
    }
    if (retained_length >= (NSUInteger)max_length_) {
        return NO;
    }
    NSUInteger available_length = max_length_ - retained_length;
    NSRange character_range = [replacement rangeOfComposedCharacterSequenceAtIndex:available_length];
    if (character_range.location == 0) {
        return NO;
    }
    input.text = [input.text stringByReplacingCharactersInRange:range
        withString:[replacement substringToIndex:character_range.location]];
    UITextPosition* caret = [input positionFromPosition:input.beginningOfDocument
        offset:range.location + character_range.location];
    input.selectedTextRange = [input textRangeFromPosition:caret toPosition:caret];
    [self textChanged:input];
    return NO;
}

- (void)donePressed:(UIButton*)button {
    (void)button;
    [self endEditing:YES];
}

- (BOOL)textFieldShouldReturn:(UITextField*)input {
    [self endEditing:YES];
    return NO;
}

- (void)textFieldDidEndEditing:(UITextField*)input {
    [self endEditing:NO];
}

- (void)endEditing:(BOOL)submitted {
    if (!editing_) {
        return;
    }
    [self close];
    runtime.endKeyboardSession(session_, input_.text.UTF8String, submitted);
}

- (void)close {
    editing_ = NO;
    if (input_.isFirstResponder) {
        [input_ resignFirstResponder];
    }
    input_bar_.hidden = YES;
    [self passFrames];
}

@end

// The runtime calls it on its JS thread when the app opens or closes a keyboard session.
static void AppOpenKeyboardSession(void* keyboard, const uno_keyboard_session* session) {
    AppKeyboard* app_keyboard = (__bridge AppKeyboard*)keyboard;
    if (!session) {
        dispatch_async(dispatch_get_main_queue(), ^{
            [app_keyboard close];
        });
        return;
    }

    const std::string_view mode = session->mode;
    const std::string_view enter_key_hint = session->enter_key_hint;
    const std::string_view appearance = session->appearance;
    const UIKeyboardType keyboard_type = mode == "numeric" ? UIKeyboardTypeNumberPad
        : mode == "decimal" ? UIKeyboardTypeDecimalPad
        : mode == "email" ? UIKeyboardTypeEmailAddress : UIKeyboardTypeDefault;
    // The number pads take no enter key hint.
    const UIReturnKeyType return_key_type = mode == "numeric" || mode == "decimal" ? UIReturnKeyDone
        : enter_key_hint == "enter" ? UIReturnKeyDefault
        : enter_key_hint == "go" ? UIReturnKeyGo
        : enter_key_hint == "next" ? UIReturnKeyNext
        : enter_key_hint == "search" ? UIReturnKeySearch
        : enter_key_hint == "send" ? UIReturnKeySend : UIReturnKeyDone;
    const UIUserInterfaceStyle interface_style = appearance == "dark" ? UIUserInterfaceStyleDark
        : appearance == "light" ? UIUserInterfaceStyleLight : UIUserInterfaceStyleUnspecified;
    NSString* value = @(session->value);
    NSString* placeholder = @(session->placeholder);
    const BOOL secure = session->secure;
    const NSInteger max_length = session->max_length;
    const BOOL input_visible = session->input_visible;
    const uint64_t session_id = session->id;
    dispatch_async(dispatch_get_main_queue(), ^{
        [app_keyboard open:value placeholder:placeholder keyboardType:keyboard_type returnKeyType:return_key_type
            secureTextEntry:secure maxLength:max_length inputVisible:input_visible appearance:interface_style
            session:session_id];
    });
}

@interface AppDelegate : UIResponder <UIApplicationDelegate>
@property (nonatomic, strong) UIWindow* window;
@property (nonatomic, weak) AppSurfaceView* surfaceView;
@property (nonatomic, strong) CADisplayLink* displayLink;
@property (nonatomic, strong) AppKeyboard* keyboard;
- (BOOL)bootstrapRuntimeForWindow:(UIWindow*)window windowScene:(UIWindowScene*)windowScene;
- (void)evaluateAppBundlesIfNeeded;
@end

@interface SceneDelegate : UIResponder <UIWindowSceneDelegate>
@property(nonatomic, strong) UIWindow* window;
@end

// The runtime calls it on its JS thread once its modules are ready.
static void AppRuntimeReady(void* app_delegate) {
    [(__bridge AppDelegate*)app_delegate evaluateAppBundlesIfNeeded];
}

// The runtime calls it on its JS thread when the app presents its first frame, which covers the launch screen.
static void AppRemoveSplash(void* splash_view) {
    UIView* view = (__bridge UIView*)splash_view;
    dispatch_async(dispatch_get_main_queue(), ^{
        [view removeFromSuperview];
    });
}

// The app installs its own modules at the end of the file.
static void AppInstallModules();

@implementation AppDelegate {
    std::string configuredBundle_;
    bool appBundlesEvaluated_;
    bool bundleEvaluationFailed_;
}

- (instancetype)init {
    self = [super init];
    if (!self) {
        return nil;
    }

    appBundlesEvaluated_ = false;
    bundleEvaluationFailed_ = false;
    return self;
}

- (void)evaluateAppBundlesIfNeeded {
    std::string bundleToEvaluate;

    @synchronized (self) {
        if (appBundlesEvaluated_ || bundleEvaluationFailed_) {
            return;
        }

        appBundlesEvaluated_ = true;
        bundleToEvaluate = configuredBundle_;
    }

    AppLog("[ios][debug] bundle: '%s'", bundleToEvaluate.c_str());

    NSString* bundlePath = [NSString stringWithUTF8String:bundleToEvaluate.c_str()];
    if (!bundlePath) {
        AppLog("[ios][error] invalid bundle path in config");
        @synchronized (self) {
            bundleEvaluationFailed_ = true;
        }
        return;
    }

    std::vector<uint8_t> appBundleBytes;
    std::string bundleReadError;
    if (!readBundleBytes(bundlePath, &appBundleBytes, &bundleReadError)) {
        AppLog("[ios][error] failed to load app bundle: %s",
               bundleReadError.empty() ? bundleToEvaluate.c_str() : bundleReadError.c_str());
        @synchronized (self) {
            bundleEvaluationFailed_ = true;
        }
        return;
    }
    if (!runtime.evaluate(appBundleBytes.data(), appBundleBytes.size(), bundleToEvaluate.c_str())) {
        AppLog("[ios][error] failed to evaluate app bundle '%s'", bundleToEvaluate.c_str());
        @synchronized (self) {
            bundleEvaluationFailed_ = true;
        }
        return;
    }
}

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    (void)application;
    (void)launchOptions;
    AppLog("[ios][debug] runtime version: %s", uno_runtime_version());

#if TARGET_OS_SIMULATOR
    // Dawn iOS simulator path requires Metal API validation disabled.
    setenv("METAL_DEVICE_WRAPPER_TYPE", "0", 1);
#endif

    return YES;
}

- (UIInterfaceOrientationMask)application:(UIApplication*)application
    supportedInterfaceOrientationsForWindow:(UIWindow*)window {
    return window.rootViewController.supportedInterfaceOrientations ?: UIInterfaceOrientationMaskAll;
}

- (BOOL)bootstrapRuntimeForWindow:(UIWindow*)window windowScene:(UIWindowScene*)windowScene {
    if (!window || !windowScene) {
        return NO;
    }

    self.window = window;

    if (runtime) {
        AppLog("[ios][error] reusing a runtime with a new platform container is not supported");
        return NO;
    }

    std::string configuredBundle;
    NSString* orientation;
    std::string configError;
    if (!loadAppConfig(&configuredBundle, &orientation, &configError)) {
        AppLog("[ios][error] failed to load app config: %s", configError.c_str());
        return NO;
    }

    AppViewController* rootViewController = [[AppViewController alloc] initWithOrientation:orientation];
    window.rootViewController = rootViewController;
    UIView* containerView = rootViewController.view;

    // The launch screen stays under the canvas until its first frame.
    UIView* splashView = [[UIStoryboard storyboardWithName:@"LaunchScreen" bundle:nil]
        instantiateInitialViewController].view;
    splashView.frame = containerView.bounds;
    splashView.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    [containerView addSubview:splashView];

    runtime = UnoRuntime({
        .resources = NSBundle.mainBundle.resourcePath.fileSystemRepresentation,
        .data = appDataDirectory().fileSystemRepresentation,
    });
    if (!runtime) {
        AppLog("[ios][error] failed to create runtime");
        return NO;
    }
    runtime.onError(AppWrite, nullptr);
    runtime.onConsole(AppWrite, nullptr);
    // The window keeps its root view controller, and the app delegate its keyboard, as long as the app lives.
    runtime.onOrientation(AppLockOrientation, (__bridge void*)rootViewController);
    self.keyboard = [[AppKeyboard alloc] initWithContainer:containerView];
    runtime.onKeyboard(AppOpenKeyboardSession, (__bridge void*)self.keyboard);

    @synchronized (self) {
        configuredBundle_ = configuredBundle;
        appBundlesEvaluated_ = false;
        bundleEvaluationFailed_ = false;
    }

    // The app delegate lives as long as the app, so the runtime can hold it without retaining it.
    runtime.onReady(AppRuntimeReady, (__bridge void*)self);
    // Its superview keeps the launch screen until then.
    runtime.onFirstFrame(AppRemoveSplash, (__bridge void*)splashView);

    AppInstallModules();

    if (!runtime.start()) {
        AppLog("[ios][error] failed to start runtime");
        runtime = {};
        return NO;
    }

    AppSurfaceView* surfaceView = [[AppSurfaceView alloc] initWithFrame:containerView.bounds];
    [containerView addSubview:surfaceView];
    [surfaceView attach];
    self.surfaceView = surfaceView;

    // The display link passes the frames of the app at the highest refresh rate of the screen, while the app is active.
    self.displayLink = [CADisplayLink displayLinkWithTarget:self selector:@selector(onFrame:)];
    const float frame_rate = UIScreen.mainScreen.maximumFramesPerSecond;
    self.displayLink.preferredFrameRateRange = CAFrameRateRangeMake(frame_rate, frame_rate, frame_rate);
    self.displayLink.paused = YES;
    [self.displayLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];

    // Apps start visible and focused, so one that starts in the background reports it.
    if (UIApplication.sharedApplication.applicationState == UIApplicationStateBackground) {
        runtime.setVisible(false);
        runtime.setFocused(false);
    }
    return YES;
}

- (void)onFrame:(CADisplayLink*)link {
    runtime.frame(link.timestamp);
}

- (void)applicationWillTerminate:(UIApplication *)application {
    (void)application;
    @synchronized (self) {
        configuredBundle_.clear();
        appBundlesEvaluated_ = false;
        bundleEvaluationFailed_ = false;
    }
    // The runtime must shut down before exit() destroys the statics its modules use, so the app waits until it is gone.
    runtime = {};
}

@end

@implementation SceneDelegate

- (void)scene:(UIScene*)scene
willConnectToSession:(UISceneSession*)session
      options:(UISceneConnectionOptions*)connectionOptions API_AVAILABLE(ios(13.0)) {
    (void)session;
    (void)connectionOptions;

    if (![scene isKindOfClass:[UIWindowScene class]]) {
        return;
    }

    UIWindowScene* windowScene = (UIWindowScene*)scene;
    AppDelegate* appDelegate = (AppDelegate*)UIApplication.sharedApplication.delegate;
    if (!appDelegate) {
        return;
    }

    UIWindow* window = [[UIWindow alloc] initWithWindowScene:windowScene];

    if (![appDelegate bootstrapRuntimeForWindow:window windowScene:windowScene]) {
        return;
    }

    self.window = window;
    [window makeKeyAndVisible];
    [(AppViewController*)window.rootViewController
        applyOrientationToWindowScene:windowScene];
}

// As in Safari, the window has the focus while the app is active: the app switcher, Control Center or a call take it
// while the app stays visible. Passing the surface again when the app becomes active reconfigures it. The frames run
// while the app is active too: it becomes inactive before it goes to the background, where it cannot send work to the
// GPU.
- (void)sceneDidBecomeActive:(UIScene*)scene {
    AppDelegate* app_delegate = (AppDelegate*)UIApplication.sharedApplication.delegate;
    [app_delegate.surfaceView attach];
    runtime.setFocused(true);
    app_delegate.displayLink.paused = NO;
}

- (void)sceneWillResignActive:(UIScene*)scene {
    ((AppDelegate*)UIApplication.sharedApplication.delegate).displayLink.paused = YES;
    runtime.setFocused(false);
}

// As in Safari, the app is hidden in the background, not while another window covers it.
- (void)sceneDidEnterBackground:(UIScene*)scene {
    runtime.setVisible(false);
}

- (void)sceneWillEnterForeground:(UIScene*)scene {
    runtime.setVisible(true);
}

- (void)windowScene:(UIWindowScene*)windowScene
    didUpdateCoordinateSpace:(id<UICoordinateSpace>)previousCoordinateSpace
        interfaceOrientation:(UIInterfaceOrientation)previousInterfaceOrientation
             traitCollection:(UITraitCollection*)previousTraitCollection {
    [(AppViewController*)self.window.rootViewController
        applyOrientationToWindowScene:windowScene];
}

- (void)windowScene:(UIWindowScene*)windowScene
    didUpdateEffectiveGeometry:(UIWindowSceneGeometry*)previousEffectiveGeometry {
    [(AppViewController*)self.window.rootViewController
        applyOrientationToWindowScene:windowScene];
}

@end

int main(int argc, char *argv[]) {
    @autoreleasepool {
        return UIApplicationMain(argc, argv, nil, NSStringFromClass([AppDelegate class]));
    }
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
//                 // The main thread, which UIKit needs. Work that must not block the UI goes to another queue, like
//                 // dispatch_get_global_queue(QOS_CLASS_UTILITY, 0): emit reaches the JS thread from any of them.
//                 dispatch_async(dispatch_get_main_queue(), ^{
//                     AppLog("[ios][debug] mymodule got '%s' from the app", text.c_str());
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
