package com.anywheremobile

import android.content.Context
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.ScaleGestureDetector
import android.widget.FrameLayout
import kotlin.math.min

/** RN still owns the decoded image. Only its display transform belongs to this view. */
class PhotoGestureView(context: Context) : FrameLayout(context) {
  var onDismiss: (() -> Unit)? = null
  var aspectRatio = 0f
    set(value) {
      field = if (value.isFinite() && value > 0f) value else 0f
      applyTransform()
    }

  private var zoom = 1f
  private var offsetX = 0f
  private var offsetY = 0f
  private var lastX = 0f
  private var lastY = 0f
  private var multiplePointers = false
  private var dragging = false
  private val slop = android.view.ViewConfiguration.get(context).scaledTouchSlop

  private val scaling = ScaleGestureDetector(context, object : ScaleGestureDetector.SimpleOnScaleGestureListener() {
    override fun onScaleBegin(detector: ScaleGestureDetector): Boolean {
      lastX = detector.focusX
      lastY = detector.focusY
      return true
    }
    override fun onScale(detector: ScaleGestureDetector): Boolean {
      val next = (zoom * detector.scaleFactor).coerceIn(1f, 4f)
      val ratio = next / zoom
      offsetX = detector.focusX - width / 2f - (lastX - width / 2f - offsetX) * ratio
      offsetY = detector.focusY - height / 2f - (lastY - height / 2f - offsetY) * ratio
      zoom = next
      lastX = detector.focusX
      lastY = detector.focusY
      applyTransform()
      return true
    }
  }).apply { isQuickScaleEnabled = false; isStylusScaleEnabled = false }

  private val taps = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
    override fun onDown(e: MotionEvent) = true
    override fun onSingleTapConfirmed(e: MotionEvent): Boolean {
      if (isAttachedToWindow && !multiplePointers) performClick()
      return true
    }
    override fun onDoubleTap(e: MotionEvent): Boolean {
      resetTransform()
      return true
    }
  }).apply { setIsLongpressEnabled(false) }

  init { isClickable = true }

  override fun performClick(): Boolean {
    super.performClick()
    onDismiss?.invoke()
    return true
  }

  // The child is purely visual. Handle the entire pointer stream in the Modal's window.
  override fun onInterceptTouchEvent(event: MotionEvent) = true

  override fun onTouchEvent(event: MotionEvent): Boolean {
    val action = event.actionMasked
    if (action == MotionEvent.ACTION_DOWN) {
      parent?.requestDisallowInterceptTouchEvent(true)
      multiplePointers = false
      dragging = false
      lastX = event.x
      lastY = event.y
    } else if (action == MotionEvent.ACTION_POINTER_DOWN) {
      multiplePointers = true
    }
    scaling.onTouchEvent(event)
    taps.onTouchEvent(event)
    when (action) {
      MotionEvent.ACTION_MOVE -> if (event.pointerCount == 1 && zoom > 1f) {
        val dx = event.x - lastX
        val dy = event.y - lastY
        if (dragging || dx * dx + dy * dy > slop * slop) {
          dragging = true
          offsetX += dx
          offsetY += dy
          lastX = event.x
          lastY = event.y
          applyTransform()
        }
      }
      MotionEvent.ACTION_POINTER_UP -> if (event.pointerCount == 2) {
        val remaining = 1 - event.actionIndex
        lastX = event.getX(remaining)
        lastY = event.getY(remaining)
        dragging = true
      }
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> parent?.requestDisallowInterceptTouchEvent(false)
    }
    return true
  }

  private fun resetTransform() {
    zoom = 1f
    offsetX = 0f
    offsetY = 0f
    applyTransform()
  }

  private fun applyTransform() {
    val image = getChildAt(0) ?: return
    val fitWidth = if (aspectRatio > 0f) min(width.toFloat(), height * aspectRatio) else width.toFloat()
    val fitHeight = if (aspectRatio > 0f) min(height.toFloat(), width / aspectRatio) else height.toFloat()
    val maxX = ((fitWidth * zoom - width) / 2f).coerceAtLeast(0f)
    val maxY = ((fitHeight * zoom - height) / 2f).coerceAtLeast(0f)
    offsetX = offsetX.coerceIn(-maxX, maxX)
    offsetY = offsetY.coerceIn(-maxY, maxY)
    image.scaleX = zoom
    image.scaleY = zoom
    image.translationX = offsetX
    image.translationY = offsetY
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    resetTransform()
  }
}
