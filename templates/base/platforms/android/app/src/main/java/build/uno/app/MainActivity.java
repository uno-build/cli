package build.uno.app;

import android.app.Activity;
import android.content.pm.ActivityInfo;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Bundle;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Log;
import android.util.SparseArray;
import android.view.Choreographer;
import android.view.Display;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.FrameLayout;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;

import build.uno.runtime.UnoRuntime;

// The app: a surface that fills the window, under the launch screen until its first frame, which passes its frames, its
// size, its touches, the orientation of the screen and the state of the activity to the runtime, and the bar of its
// keyboard sessions.
public final class MainActivity extends Activity
        implements SurfaceHolder.Callback, Choreographer.FrameCallback, DisplayManager.DisplayListener,
                   View.OnTouchListener {
    // A touch while it touches, by the pointer id that Android gives it and reuses for the next ones: as in iOS, each
    // touch has its own id. Its position is the last that the runtime has.
    private static final class Touch {
        final int id;
        float x;
        float y;

        Touch(int id) {
            this.id = id;
        }
    }

    // Each line of the console goes to logcat in pieces of at most this many characters, since logcat cuts its entries
    // at about 4 KB, like the stack of a deep call. Each piece but the last ends with CONTINUED, which uno run joins.
    private static final int PIECE = 1000;
    private static final char CONTINUED = 0x1f;

    // The C++ of the app, in src/main/cpp.
    static {
        System.loadLibrary("app");
    }

    private UnoRuntime runtime;
    // Whether the runtime has the surface of the view, which it takes again when the view creates another one.
    private boolean surfaceTaken;
    private final SparseArray<Touch> touches = new SparseArray<>();
    private int nextTouchId = 1;
    private KeyboardBar keyboard;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Log.d("uno", "[android][debug] runtime version: " + UnoRuntime.version());
        // The orientation of uno.config.json, until the app locks another one.
        setRequestedOrientation(requestedOrientation(BuildConfig.UNO_ORIENTATION));
        SurfaceView view = new SurfaceView(this);
        view.getHolder().addCallback(this);
        view.setOnTouchListener(this);
        FrameLayout root = new FrameLayout(this);
        root.addView(view);
        // The launch screen of layout/splash.xml covers the surface until the app presents its first frame.
        View splash = getLayoutInflater().inflate(R.layout.splash, root, false);
        root.addView(splash);
        setContentView(root);

        // uno run launches the app with the extra uno.cdp, to read its console as messages of the Chrome DevTools
        // Protocol, which the runtime writes with UNO_CDP=true.
        try {
            Os.setenv("UNO_CDP", String.valueOf(getIntent().getBooleanExtra("uno.cdp", false)), true);
        } catch (ErrnoException error) {
            throw new IllegalStateException(error);
        }
        // The app's files are at the root of the assets of the APK.
        runtime = new UnoRuntime(this, "", getFilesDir().getPath());
        keyboard = new KeyboardBar(this, root, runtime);
        runtime.onConsole(message -> write(Log.INFO, message));
        runtime.onError(message -> write(Log.ERROR, message));
        runtime.onReady(() -> runtime.evaluate(asset(BuildConfig.UNO_BUNDLE), BuildConfig.UNO_BUNDLE));
        runtime.onFirstFrame(() -> runOnUiThread(() -> root.removeView(splash)));
        runtime.onOrientation(lock -> runOnUiThread(() -> setRequestedOrientation(requestedOrientation(lock))));
        runtime.onKeyboard(session -> runOnUiThread(() -> {
            if (session == null) {
                keyboard.close();
            } else {
                keyboard.open(session);
            }
        }));
        installModules(runtime);
        if (!runtime.start()) {
            Log.e("uno", "[android][error] failed to start runtime");
        }
        runtime.setOrientation(orientation());
        getSystemService(DisplayManager.class).registerDisplayListener(this, null);
    }

    // The modules of the host, which the app gets with NativeModules.get(name): those of Java here, and those of C++ in
    // installModules() of src/main/cpp/main.cpp, which gets the runtime of the C API.
    private static void installModules(UnoRuntime runtime) {
        // Uncomment it, with the example module of MyModule.java, to install it for the app as
        // NativeModules.get('mymodule'). main.cpp has the same module in C++, so install one of the two.
        // runtime.installModule("mymodule", new MyModule());
        installModules(runtime.nativeHandle());
    }

    private static native void installModules(long runtime);

    @Override
    protected void onDestroy() {
        getSystemService(DisplayManager.class).unregisterDisplayListener(this);
        runtime.destroy();
        super.onDestroy();
    }

    // Writes the output of the console and the errors to logcat, a line at a time, each in pieces of PIECE characters.
    private static void write(int priority, String output) {
        for (String line : output.split("\n")) {
            int start = 0;
            while (line.codePointCount(start, line.length()) > PIECE) {
                int end = line.offsetByCodePoints(start, PIECE);
                Log.println(priority, "uno", line.substring(start, end) + CONTINUED);
                start = end;
            }
            Log.println(priority, "uno", line.substring(start));
        }
    }

    private byte[] asset(String path) {
        try (InputStream input = getAssets().open(path)) {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[65536];
            for (int read; (read = input.read(buffer)) != -1;) {
                output.write(buffer, 0, read);
            }
            return output.toByteArray();
        } catch (IOException error) {
            throw new IllegalStateException("The assets of the APK have no bundle " + path, error);
        }
    }

    // As in Chrome, the app is hidden while the activity is stopped, and its window has the focus while it has the input
    // focus, which the notification shade, dialogs and the other app of a split screen take.
    @Override
    protected void onStart() {
        super.onStart();
        runtime.setVisible(true);
    }

    @Override
    protected void onStop() {
        runtime.setVisible(false);
        super.onStop();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        runtime.setFocused(hasFocus);
        if (hasFocus) {
            hideSystemBars();
        }
    }

    // The app fills the screen: a swipe from an edge shows the status and navigation bars for a moment, over the
    // surface. The window hides them again each time it gets the focus back, as dialogs and other apps show them.
    // Before Android 11, which brings WindowInsetsController, only the flags of the system UI hide them.
    private void hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            controller.hide(WindowInsets.Type.systemBars());
            controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        } else {
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
        }
    }

    // The frames run while the activity is resumed, one at each vsync of the display.
    @Override
    protected void onResume() {
        super.onResume();
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    protected void onPause() {
        Choreographer.getInstance().removeFrameCallback(this);
        super.onPause();
    }

    @Override
    public void doFrame(long frameTimeNanos) {
        runtime.frame(frameTimeNanos / 1e9);
        Choreographer.getInstance().postFrameCallback(this);
    }

    @Override
    public void surfaceCreated(SurfaceHolder holder) {
        surfaceTaken = false;
    }

    // In points, the dp of Android.
    @Override
    public void surfaceChanged(SurfaceHolder holder, int format, int width, int height) {
        float density = getResources().getDisplayMetrics().density;
        if (surfaceTaken) {
            runtime.resizeSurface(width / density, height / density, density);
        } else {
            runtime.setSurface(holder.getSurface(), width / density, height / density, density);
            surfaceTaken = true;
        }
    }

    // The view destroys the surface once it returns, as when the app goes to the background.
    @Override
    public void surfaceDestroyed(SurfaceHolder holder) {
        runtime.detachSurface();
    }

    // The keys of a hardware keyboard, but those of the system, like back or the volume, which Android handles. While
    // the keyboard bar edits, they also reach its field, which types them; otherwise only the app handles them, so
    // that Android does not, like Tab, which would move the focus.
    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event.isSystem() || event.getAction() == KeyEvent.ACTION_MULTIPLE) {
            return super.dispatchKeyEvent(event);
        }
        runtime.dispatchKey(event);
        return !keyboard.isEditing() || super.dispatchKeyEvent(event);
    }

    // The touches of the surface. A move passes each of the samples that Android batched into it.
    @Override
    public boolean onTouch(View view, MotionEvent event) {
        int index = event.getActionIndex();
        int current = event.getHistorySize();
        switch (event.getActionMasked()) {
            case MotionEvent.ACTION_DOWN:
            case MotionEvent.ACTION_POINTER_DOWN:
                touches.put(event.getPointerId(index), new Touch(nextTouchId++));
                dispatchTouches(UnoRuntime.TOUCH_START, event, index, current);
                break;
            case MotionEvent.ACTION_MOVE:
                for (int sample = 0; sample <= current; sample++) {
                    dispatchTouches(UnoRuntime.TOUCH_MOVE, event, -1, sample);
                }
                break;
            case MotionEvent.ACTION_UP:
            case MotionEvent.ACTION_POINTER_UP:
                dispatchTouches(UnoRuntime.TOUCH_END, event, index, current);
                touches.remove(event.getPointerId(index));
                break;
            case MotionEvent.ACTION_CANCEL:
                dispatchTouches(UnoRuntime.TOUCH_CANCEL, event, -1, current);
                touches.clear();
                break;
        }
        return true;
    }

    // Passes the touch of the pointer at the index, or those of all the pointers for -1, at a sample of the event: one
    // that Android batched into it, or the event itself as the last one. A move passes only the touches that moved.
    private void dispatchTouches(int phase, MotionEvent event, int index, int sample) {
        float density = getResources().getDisplayMetrics().density;
        boolean batched = sample < event.getHistorySize();
        int first = index < 0 ? 0 : index;
        int end = index < 0 ? event.getPointerCount() : index + 1;
        int[] ids = new int[end - first];
        float[] positions = new float[2 * (end - first)];
        int count = 0;
        for (int i = first; i < end; i++) {
            Touch touch = touches.get(event.getPointerId(i));
            float x = (batched ? event.getHistoricalX(i, sample) : event.getX(i)) / density;
            float y = (batched ? event.getHistoricalY(i, sample) : event.getY(i)) / density;
            if (phase == UnoRuntime.TOUCH_MOVE && x == touch.x && y == touch.y) {
                continue;
            }
            touch.x = x;
            touch.y = y;
            ids[count] = touch.id;
            positions[2 * count] = x;
            positions[2 * count + 1] = y;
            count++;
        }
        if (count > 0) {
            long time = batched ? event.getHistoricalEventTime(sample) : event.getEventTime();
            runtime.dispatchTouches(phase, time / 1e3, ids, positions, count);
        }
    }

    // As in iOS, any orientation and both portraits or both landscapes follow the rotation lock of the user, while the
    // others fix one. The primary landscape turns the top of a portrait phone to the left.
    private static int requestedOrientation(String orientation) {
        switch (orientation) {
            case "portrait":
                return ActivityInfo.SCREEN_ORIENTATION_USER_PORTRAIT;
            case "portrait-primary":
                return ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
            case "portrait-secondary":
                return ActivityInfo.SCREEN_ORIENTATION_REVERSE_PORTRAIT;
            case "landscape":
                return ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE;
            case "landscape-primary":
                return ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE;
            case "landscape-secondary":
                return ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE;
            default:
                return ActivityInfo.SCREEN_ORIENTATION_FULL_USER;
        }
    }

    // A rotation changes the orientation of the screen, also a half turn, which keeps the configuration.
    @Override
    public void onDisplayChanged(int displayId) {
        runtime.setOrientation(orientation());
    }

    @Override
    public void onDisplayAdded(int displayId) {}

    @Override
    public void onDisplayRemoved(int displayId) {}

    // The orientation of the screen, which Chrome takes from the rotation of the display from its natural orientation,
    // the one of its physical size.
    private int orientation() {
        Display display = getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
        Display.Mode mode = display.getMode();
        int[] orientations = mode.getPhysicalHeight() >= mode.getPhysicalWidth()
                ? new int[] {UnoRuntime.ORIENTATION_PORTRAIT_PRIMARY, UnoRuntime.ORIENTATION_LANDSCAPE_PRIMARY,
                             UnoRuntime.ORIENTATION_PORTRAIT_SECONDARY, UnoRuntime.ORIENTATION_LANDSCAPE_SECONDARY}
                : new int[] {UnoRuntime.ORIENTATION_LANDSCAPE_PRIMARY, UnoRuntime.ORIENTATION_PORTRAIT_SECONDARY,
                             UnoRuntime.ORIENTATION_LANDSCAPE_SECONDARY, UnoRuntime.ORIENTATION_PORTRAIT_PRIMARY};
        return orientations[display.getRotation()];
    }
}
