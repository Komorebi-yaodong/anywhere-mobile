package com.anywheremobile;

import android.app.Activity;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, manifest = Config.NONE, application = android.app.Application.class)
public class PhotoGestureViewTest {
  private static final int WIDTH = 600;
  private static final int CENTER = WIDTH / 2;

  @Test public void scalesRealMultiPointerEventsAndContinuesDragging() {
    Activity activity = Robolectric.buildActivity(Activity.class).setup().get();
    PhotoGestureView viewport = new PhotoGestureView(activity);
    View image = new View(activity);
    viewport.addView(image, WIDTH, WIDTH);
    activity.setContentView(viewport);
    viewport.measure(View.MeasureSpec.makeMeasureSpec(WIDTH, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(WIDTH, View.MeasureSpec.EXACTLY));
    viewport.layout(0, 0, WIDTH, WIDTH);
    viewport.setAspectRatio(1f);

    send(viewport, 0, MotionEvent.ACTION_DOWN, 245);
    send(viewport, 10, MotionEvent.ACTION_POINTER_DOWN | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 245, 355);
    for (int i = 1; i <= 12; i++) {
      int span = 55 + i * 15;
      send(viewport, 10 + i * 20, MotionEvent.ACTION_MOVE, CENTER - span, CENTER + span);
    }
    float scale = image.getScaleX();
    assertTrue("spread must visibly scale the image", scale > 1.4f);
    assertTrue(scale <= 4f);
    assertEquals(scale, image.getScaleY(), 0.001f);
    send(viewport, 270, MotionEvent.ACTION_POINTER_UP | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT), 65, 535);
    float before = image.getTranslationX();
    send(viewport, 300, MotionEvent.ACTION_MOVE, 99);
    assertEquals(before + 34f, image.getTranslationX(), 0.01f);
    assertEquals(scale, image.getScaleX(), 0.001f);
    send(viewport, 320, MotionEvent.ACTION_UP, 99);
  }

  private static void send(PhotoGestureView view, long time, int action, int... x) {
    MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[x.length];
    MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[x.length];
    for (int i = 0; i < x.length; i++) {
      properties[i] = new MotionEvent.PointerProperties();
      properties[i].id = i;
      properties[i].toolType = MotionEvent.TOOL_TYPE_FINGER;
      coords[i] = new MotionEvent.PointerCoords();
      coords[i].x = x[i];
      coords[i].y = CENTER;
      coords[i].pressure = 1f;
      coords[i].size = 0.1f;
    }
    MotionEvent event = MotionEvent.obtain(100, 100 + time, action, x.length, properties, coords,
        0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0);
    try {
      assertTrue(view.dispatchTouchEvent(event));
    } finally {
      event.recycle();
    }
  }
}
