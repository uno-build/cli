package build.uno.app;

import android.app.Activity;
import android.content.Context;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Rect;
import android.graphics.RectF;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextWatcher;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.FrameLayout;

import build.uno.runtime.UnoRuntime;

// The input of the keyboard sessions of the app, as on iOS: a bar with a text field that rests on the on-screen
// keyboard. It passes the value, the selection, the frames and the end of each session to the runtime. The keyboard
// covers the surface, which keeps its size.
final class KeyboardBar {
    // The text field, which passes its selection, and ends the session as a blur when the back button hides the
    // keyboard, as iOS has no such button.
    private final class Field extends EditText {
        Field(Context context) {
            super(context);
        }

        @Override
        protected void onSelectionChanged(int start, int end) {
            super.onSelectionChanged(start, end);
            passSelection(start, end);
        }

        @Override
        public boolean onKeyPreIme(int keyCode, KeyEvent event) {
            if (keyCode == KeyEvent.KEYCODE_BACK && event.getAction() == KeyEvent.ACTION_UP && editing) {
                end(false);
                return true;
            }
            return super.onKeyPreIme(keyCode, event);
        }
    }

    private final UnoRuntime runtime;
    private final FrameLayout root;
    private final FrameLayout bar;
    private final Field input;
    private final InputMethodManager inputMethods;
    private final float density;
    private long session;
    private boolean editing;
    private int selectionStart;
    private int selectionEnd;
    // The height of the window that the keyboard covers, in pixels from its bottom.
    private int keyboardHeight;

    KeyboardBar(Activity activity, FrameLayout root, UnoRuntime runtime) {
        this.runtime = runtime;
        this.root = root;
        // The root takes the focus when the bar closes: a field that only clears it stays the editor of the keyboard,
        // which then takes the keys of a hardware keyboard and shows itself.
        root.setFocusableInTouchMode(true);
        inputMethods = activity.getSystemService(InputMethodManager.class);
        density = activity.getResources().getDisplayMetrics().density;
        input = new Field(activity);
        input.setTextSize(TypedValue.COMPLEX_UNIT_DIP, 17);
        input.setPadding(points(8), 0, points(8), 0);
        input.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence text, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence text, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable text) {
                if (editing) {
                    runtime.setKeyboardValue(session, text.toString());
                }
            }
        });
        // The enter key and the action of the keyboard submit the input.
        input.setOnEditorActionListener((view, action, event) -> {
            end(true);
            return true;
        });
        input.setOnFocusChangeListener((view, focused) -> {
            if (!focused) {
                end(false);
            }
        });
        bar = new FrameLayout(activity);
        bar.setPadding(points(8), points(8), points(8), points(8));
        bar.addView(input, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, points(36)));
        bar.setVisibility(View.GONE);
        bar.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) -> passFrames());
        root.addView(bar, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM));

        // From Android 11 the window leaves the keyboard to the app, which reads its insets. Before, the theme without
        // the status bar keeps the window from resizing, and the visible frame of the window ends at the keyboard. The
        // navigation bar, which a swipe shows for a moment, covers less than the keyboard.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            activity.getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                setKeyboardHeight(insets.getInsets(WindowInsets.Type.ime()).bottom);
                return insets;
            });
        } else {
            Rect visible = new Rect();
            root.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
                root.getWindowVisibleDisplayFrame(visible);
                int covered = root.getHeight() - visible.bottom;
                setKeyboardHeight(covered > root.getHeight() * 0.15 ? covered : 0);
            });
        }
    }

    void open(UnoRuntime.KeyboardSession session) {
        editing = false;
        this.session = session.id;
        selectionStart = -1;
        selectionEnd = -1;
        boolean dark = session.appearance.equals("dark") || (session.appearance.equals("default")
                && (root.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                        == Configuration.UI_MODE_NIGHT_YES);
        bar.setBackgroundColor(dark ? 0xff1c1c1e : 0xfff2f2f7);
        GradientDrawable field = new GradientDrawable();
        field.setCornerRadius(points(8));
        field.setColor(dark ? 0xff2c2c2e : Color.WHITE);
        input.setBackground(field);
        input.setTextColor(dark ? Color.WHITE : Color.BLACK);
        input.setHintTextColor(0xff8e8e93);
        input.setInputType(inputType(session.mode, session.secure));
        // In landscape the keyboard would cover the screen with a field of its own.
        input.setImeOptions(imeAction(session.enterKeyHint) | EditorInfo.IME_FLAG_NO_FULLSCREEN
                | EditorInfo.IME_FLAG_NO_EXTRACT_UI);
        // The maximum length does not cut the value that the app passes.
        input.setFilters(new InputFilter[0]);
        input.setText(session.value);
        input.setSelection(session.value.length());
        input.setFilters(session.maxLength >= 0 ? new InputFilter[] {new InputFilter.LengthFilter(session.maxLength)}
                : new InputFilter[0]);
        input.setHint(session.placeholder);
        bar.setAlpha(session.inputVisible ? 1 : 0);
        bar.setVisibility(View.VISIBLE);
        editing = true;
        input.requestFocus();
        inputMethods.restartInput(input);
        inputMethods.showSoftInput(input, 0);
        passSelection(input.getSelectionStart(), input.getSelectionEnd());
        passFrames();
    }

    boolean isEditing() {
        return editing;
    }

    void close() {
        editing = false;
        inputMethods.hideSoftInputFromWindow(input.getWindowToken(), 0);
        root.requestFocus();
        bar.setVisibility(View.GONE);
        passFrames();
    }

    private void end(boolean submitted) {
        if (!editing) {
            return;
        }
        close();
        runtime.endKeyboardSession(session, input.getText().toString(), submitted);
    }

    private void passSelection(int start, int end) {
        if (!editing || (start == selectionStart && end == selectionEnd)) {
            return;
        }
        selectionStart = start;
        selectionEnd = end;
        runtime.setKeyboardSelection(session, start, end);
    }

    // The bar moves with a layout, not a translation: the window gives SurfaceFlinger the region over the surface that
    // its views cover at each layout, and SurfaceFlinger composites nothing of the window outside it.
    private void setKeyboardHeight(int height) {
        if (height == keyboardHeight) {
            return;
        }
        keyboardHeight = height;
        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) bar.getLayoutParams();
        params.bottomMargin = height;
        bar.setLayoutParams(params);
        passFrames();
    }

    // In points of the window, which the surface fills.
    private void passFrames() {
        float width = root.getWidth() / density;
        float top = (root.getHeight() - keyboardHeight) / density;
        RectF keyboard = keyboardHeight > 0 ? new RectF(0, top, width, top + keyboardHeight / density) : null;
        float barHeight = bar.getHeight() / density;
        RectF field = bar.getVisibility() == View.VISIBLE && bar.getAlpha() > 0
                ? new RectF(0, top - barHeight, width, top) : null;
        runtime.setKeyboardFrames(session, keyboard, field);
    }

    private int points(float value) {
        return Math.round(value * density);
    }

    private static int inputType(String mode, boolean secure) {
        switch (mode) {
            case "numeric":
                return InputType.TYPE_CLASS_NUMBER | (secure ? InputType.TYPE_NUMBER_VARIATION_PASSWORD : 0);
            case "decimal":
                return InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL
                        | (secure ? InputType.TYPE_NUMBER_VARIATION_PASSWORD : 0);
            case "email":
                return InputType.TYPE_CLASS_TEXT
                        | (secure ? InputType.TYPE_TEXT_VARIATION_PASSWORD
                                : InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
            default:
                return InputType.TYPE_CLASS_TEXT | (secure ? InputType.TYPE_TEXT_VARIATION_PASSWORD : 0);
        }
    }

    // As iOS, "enter" is the plain enter key.
    private static int imeAction(String enterKeyHint) {
        switch (enterKeyHint) {
            case "enter":
                return EditorInfo.IME_ACTION_NONE;
            case "go":
                return EditorInfo.IME_ACTION_GO;
            case "next":
                return EditorInfo.IME_ACTION_NEXT;
            case "search":
                return EditorInfo.IME_ACTION_SEARCH;
            case "send":
                return EditorInfo.IME_ACTION_SEND;
            default:
                return EditorInfo.IME_ACTION_DONE;
        }
    }
}
