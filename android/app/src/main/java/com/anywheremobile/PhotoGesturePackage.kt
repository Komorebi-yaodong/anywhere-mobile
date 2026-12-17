package com.anywheremobile

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import com.facebook.react.uimanager.ThemedReactContext
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.uimanager.ViewGroupManager
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.uimanager.annotations.ReactProp
import com.facebook.react.uimanager.events.Event

class PhotoGesturePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = emptyList()

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    listOf(PhotoGestureManager(), ToolScrollBoundaryManager())
}

private const val DISMISS_EVENT = "topPhotoDismiss"

private class PhotoGestureManager : ViewGroupManager<PhotoGestureView>() {
  override fun getName() = "AnywherePhotoGestureView"

  override fun createViewInstance(context: ThemedReactContext) = PhotoGestureView(context).also { view ->
    view.onDismiss = {
      UIManagerHelper.getEventDispatcher(context)?.dispatchEvent(
        PhotoDismissEvent(UIManagerHelper.getSurfaceId(view), view.id)
      )
    }
  }

  @ReactProp(name = "imageAspectRatio", defaultFloat = 0f)
  fun setImageAspectRatio(view: PhotoGestureView, value: Float) {
    view.aspectRatio = value
  }

  override fun getExportedCustomDirectEventTypeConstants(): MutableMap<String, Any> =
    mutableMapOf(DISMISS_EVENT to mapOf("registrationName" to "onPhotoDismiss"))

  override fun onDropViewInstance(view: PhotoGestureView) {
    view.onDismiss = null
    super.onDropViewInstance(view)
  }
}

private class PhotoDismissEvent(surfaceId: Int, viewId: Int) : Event<PhotoDismissEvent>(surfaceId, viewId) {
  override fun getEventName() = DISMISS_EVENT
  override fun canCoalesce() = false
  override fun getEventData(): WritableMap = Arguments.createMap()
}
