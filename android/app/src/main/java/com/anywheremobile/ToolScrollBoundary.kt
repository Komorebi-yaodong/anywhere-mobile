package com.anywheremobile

import android.content.Context
import android.view.MotionEvent
import android.widget.FrameLayout
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.ViewGroupManager

/** Keep a drag that starts inside a tool panel there, even at either edge. */
class ToolScrollBoundary(context: Context) : FrameLayout(context) {
  private var touching = false

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    val action = event.actionMasked
    if (action == MotionEvent.ACTION_DOWN) {
      touching = true
      parent?.requestDisallowInterceptTouchEvent(true)
    }
    val handled = super.dispatchTouchEvent(event)
    if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL ||
        (action == MotionEvent.ACTION_DOWN && !handled)) {
      touching = false
      parent?.requestDisallowInterceptTouchEvent(false)
    }
    return handled
  }

  // A child hitting its limit may release interception before the finger lifts.
  override fun requestDisallowInterceptTouchEvent(disallowIntercept: Boolean) {
    if (disallowIntercept || !touching) super.requestDisallowInterceptTouchEvent(disallowIntercept)
  }
}

class ToolScrollBoundaryManager : ViewGroupManager<ToolScrollBoundary>() {
  override fun getName() = "AnywhereToolScrollBoundary"
  override fun createViewInstance(context: ThemedReactContext) = ToolScrollBoundary(context)
}
