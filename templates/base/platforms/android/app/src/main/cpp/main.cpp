#include <uno/runtime.h>

#include <jni.h>

// #include <uno/module.h>
//
// #include <android/log.h>
// #include <android/looper.h>
// #include <sys/eventfd.h>
// #include <sys/timerfd.h>
// #include <unistd.h>
//
// #include <cstdint>
// #include <functional>
// #include <mutex>
// #include <string>
// #include <vector>
//
// namespace jsi = facebook::jsi;
//
// // What the main thread shares with the example module: the texts of the app, and how to send text to its listeners,
// // which the module sets as it installs.
// static struct {
//     std::mutex mutex;
//     std::function<void(std::string)> emit;
//     std::vector<std::string> texts;
//     int texts_fd = -1;
//     int tick = 0;
// } my_module;
//
// static void AppEmit(std::string text) {
//     std::function<void(std::string)> emit;
//     {
//         std::lock_guard lock(my_module.mutex);
//         emit = my_module.emit;
//     }
//     emit(std::move(text));
// }
//
// // The looper of the main thread calls it when the app sends texts.
// static int AppReplyTexts(int fd, int, void*) {
//     uint64_t count;
//     read(fd, &count, sizeof(count));
//     std::vector<std::string> texts;
//     {
//         std::lock_guard lock(my_module.mutex);
//         texts.swap(my_module.texts);
//     }
//     for (const auto& text : texts) {
//         __android_log_print(ANDROID_LOG_DEBUG, "uno", "[android][debug] mymodule got '%s' from the app",
//                             text.c_str());
//         AppEmit("echo " + text);
//     }
//     return 1;
// }
//
// // The looper of the main thread calls it every second.
// static int AppSendTick(int fd, int, void*) {
//     uint64_t expirations;
//     read(fd, &expirations, sizeof(expirations));
//     AppEmit("tick " + std::to_string(++my_module.tick));
//     return 1;
// }
//
// // An example module of the host, which passes text both ways: the app sends it with
// // NativeModules.get('mymodule').send(text) and gets what the host sends with on(listener). From the main thread, the
// // host replies to each text and sends a tick every second, which post drops once the runtime is gone. It is the
// // module of MyModule.java in C++, written with JSI, so the app installs one of the two.
// class AppMyModule final : public UnoModule {
// public:
//     // On the main thread, whose looper wakes up with the texts of the app and every second, for the life of the
//     // process. Work that must not block the UI goes to a thread of its own, like a std::thread: AppEmit reaches the
//     // JS thread from any of them.
//     AppMyModule() {
//         if (my_module.texts_fd != -1) {
//             return;
//         }
//         ALooper* looper = ALooper_forThread();
//         my_module.texts_fd = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
//         ALooper_addFd(looper, my_module.texts_fd, ALOOPER_POLL_CALLBACK, ALOOPER_EVENT_INPUT, AppReplyTexts,
//                       nullptr);
//         const int tick_fd = timerfd_create(CLOCK_MONOTONIC, TFD_NONBLOCK | TFD_CLOEXEC);
//         const itimerspec second = {{1, 0}, {1, 0}};
//         timerfd_settime(tick_fd, 0, &second, nullptr);
//         ALooper_addFd(looper, tick_fd, ALOOPER_POLL_CALLBACK, ALOOPER_EVENT_INPUT, AppSendTick, nullptr);
//     }
//
//     bool install(jsi::Runtime& runtime, jsi::Object& module, UnoPost post) override {
//         // From any thread: calls the listeners on the JS thread, which alone touches them.
//         auto emit = [this, post](std::string text) {
//             post([this, text = std::move(text)](jsi::Runtime& runtime) {
//                 for (size_t i = 0; i < listeners_.size(); ++i) {
//                     listeners_[i].call(runtime, text);
//                 }
//             });
//         };
//         {
//             std::lock_guard lock(my_module.mutex);
//             my_module.emit = emit;
//         }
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
//             [](jsi::Runtime& runtime, const jsi::Value&, const jsi::Value* args, size_t count) {
//                 if (count < 1) {
//                     throw jsi::JSError(runtime, "mymodule.send(text) expects a string");
//                 }
//                 {
//                     std::lock_guard lock(my_module.mutex);
//                     my_module.texts.push_back(args[0].asString(runtime).utf8(runtime));
//                 }
//                 const uint64_t one = 1;
//                 write(my_module.texts_fd, &one, sizeof(one));
//                 return jsi::Value::undefined();
//             }));
//         return true;
//     }
//
// private:
//     std::vector<jsi::Function> listeners_;
// };

// MainActivity calls it on the main thread with the runtime, after its callbacks and before start(), to install the
// modules of the host in C++, which the app gets with NativeModules.get(name).
extern "C" JNIEXPORT void JNICALL Java_build_uno_app_MainActivity_installModules(JNIEnv*, jclass, jlong runtime) {
    // Uncomment it, with the example module above, to install it for the app as NativeModules.get('mymodule').
    // uno_runtime_install_module(reinterpret_cast<uno_runtime*>(runtime), "mymodule", new AppMyModule());
}
