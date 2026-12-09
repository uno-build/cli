package build.uno.app;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;

import java.util.ArrayList;
import java.util.List;

import build.uno.runtime.UnoFunction;
import build.uno.runtime.UnoModule;

// An example module of the host, which passes text both ways: the app sends it with
// NativeModules.get('mymodule').send(text) and gets what the host sends with on(listener). From the main thread, the
// host replies to each text and sends a tick every second, which the runtime drops once it is gone.
// src/main/cpp/main.cpp has the same module in C++, written with JSI, so the app installs one of the two.
final class MyModule extends UnoModule {
    // The functions of the app, which the JS thread adds and the main thread calls.
    private final List<UnoFunction> listeners = new ArrayList<>();
    // The main thread, which the views of Android need. Work that must not block the UI goes to another thread, like an
    // Executor: emit reaches the JS thread from any of them.
    private final Handler main = new Handler(Looper.getMainLooper());
    private int tick;

    @Override
    protected void install() {
        function("on", args -> {
            synchronized (listeners) {
                listeners.add((UnoFunction) args[0]);
            }
            return null;
        });
        function("send", args -> {
            String text = (String) args[0];
            main.post(() -> {
                Log.d("uno", "[android][debug] mymodule got '" + text + "' from the app");
                emit("echo " + text);
            });
            return null;
        });
        main.postDelayed(new Runnable() {
            @Override
            public void run() {
                emit("tick " + ++tick);
                main.postDelayed(this, 1000);
            }
        }, 1000);
    }

    // From any thread: each call reaches its listener on the JS thread.
    private void emit(String text) {
        synchronized (listeners) {
            for (UnoFunction listener : listeners) {
                listener.call(text);
            }
        }
    }
}
