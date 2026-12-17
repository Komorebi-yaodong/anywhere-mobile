package com.anywheremobile;

import android.app.Activity;
import android.view.MotionEvent;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ScrollView;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;
import static org.junit.Assert.*;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 28, manifest = Config.NONE, application = android.app.Application.class)
public class ToolScrollBoundaryTest {
  private long time = 1000;
  private void drag(View host, int from, int to) {
    long down = time;
    for (int i = 0; i <= 5; i++) {
      int action = i == 0 ? MotionEvent.ACTION_DOWN : i == 5 ? MotionEvent.ACTION_UP : MotionEvent.ACTION_MOVE;
      MotionEvent event = MotionEvent.obtain(down, time, action, 150, from + (to - from) * i / 5f, 0);
      host.dispatchTouchEvent(event);
      event.recycle();
      time += 80;
    }
  }

  @Test public void edgesStayLocalAndOutsideDragStillMovesHistory() {
    Activity activity = Robolectric.buildActivity(Activity.class).setup().get();
    ScrollView history = new ScrollView(activity);
    FrameLayout rows = new FrameLayout(activity);
    rows.setMinimumHeight(2000);
    history.addView(rows, 400, 2000);
    ToolScrollBoundary boundary = new ToolScrollBoundary(activity);
    FrameLayout.LayoutParams panel = new FrameLayout.LayoutParams(400, 300);
    panel.topMargin = 600;
    rows.addView(boundary, panel);
    ScrollView detail = new ScrollView(activity);
    detail.setNestedScrollingEnabled(false);
    detail.setOverScrollMode(View.OVER_SCROLL_NEVER);
    View content = new View(activity);
    content.setMinimumHeight(1200);
    detail.addView(content, 400, 1200);
    boundary.addView(detail, 400, 300);
    activity.setContentView(history);
    history.measure(View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY),
        View.MeasureSpec.makeMeasureSpec(600, View.MeasureSpec.EXACTLY));
    history.layout(0, 0, 400, 600);
    history.scrollTo(0, 500);
    drag(history, 130, 360);
    assertEquals(0, detail.getScrollY());
    assertEquals(500, history.getScrollY());
    drag(history, 360, 130);
    assertTrue(detail.getScrollY() > 0);
    detail.scrollTo(0, 900);
    drag(history, 360, 130);
    assertEquals(900, detail.getScrollY());
    assertEquals(500, history.getScrollY());
    drag(history, 130, 360);
    assertTrue(detail.getScrollY() < 900);
    assertEquals(500, history.getScrollY());
    drag(history, 570, 410);
    assertTrue(history.getScrollY() > 500);
  }
}
