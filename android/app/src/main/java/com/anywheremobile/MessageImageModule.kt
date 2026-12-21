package com.anywheremobile

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.uimanager.UIManagerHelper
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.floor
import kotlin.math.sqrt

// Only image exports in our own cache subdirectory are exposed, never the
// conversation store. Clipboard grants permission for the pasted URI, not its siblings.
class MessageImageProvider : FileProvider()

class MessageImageModule(private val app: ReactApplicationContext) : ReactContextBaseJavaModule(app) {
  override fun getName() = "MessageImage"
  private val busy = AtomicBoolean()
  private val writer = Executors.newSingleThreadExecutor()

  private fun fail(promise: Promise, error: Throwable) {
    busy.set(false)
    promise.reject("message_image_failed", error.message ?: "未能复制消息图片", error)
  }

  @ReactMethod
  fun copy(tag: Int, promise: Promise) {
    if (!busy.compareAndSet(false, true)) {
      promise.reject("message_image_busy", "正在复制消息图片")
      return
    }
    UiThreadUtil.runOnUiThread {
      try {
        val target = UIManagerHelper.getUIManagerForReactTag(app, tag)?.resolveView(tag)
        require(target != null && target.isAttachedToWindow && target.width > 0 && target.height > 0) {
          "这条消息已离开屏幕，请重新选择。"
        }
        val w = target.width
        val h = target.height
        val scale = minOf(1.0, sqrt(8_000_000.0 / (w.toDouble() * h)), 16_000.0 / maxOf(w, h))
        require(scale >= 0.2) { "这条消息过长，无法复制为单张清晰图片。" }
        val image = Bitmap.createBitmap(maxOf(1, floor(w * scale).toInt()), maxOf(1, floor(h * scale).toInt()), Bitmap.Config.ARGB_8888)
        try {
          val canvas = Canvas(image)
          canvas.drawColor(Color.WHITE)
          canvas.scale(scale.toFloat(), scale.toFloat())
          target.draw(canvas)
          writer.execute {
            var output: File? = null
            try {
              val dir = File(app.cacheDir, "message-images")
              check(dir.isDirectory || dir.mkdirs()) { "无法创建图片缓存" }
              val cutoff = System.currentTimeMillis() - 86_400_000L
              dir.listFiles()?.filter { it.isFile && it.lastModified() < cutoff }?.forEach { it.delete() }
              val file = File.createTempFile("message-", ".png", dir)
              output = file
              file.outputStream().buffered().use { check(image.compress(Bitmap.CompressFormat.PNG, 100, it)) { "PNG 编码失败" } }
              val uri = FileProvider.getUriForFile(app, app.packageName + ".message-images", file)
              UiThreadUtil.runOnUiThread {
                try {
                  val clipboard = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                  clipboard.setPrimaryClip(ClipData.newUri(app.contentResolver, "消息图片", uri))
                  busy.set(false)
                  promise.resolve(null)
                } catch (e: Exception) {
                  file.delete()
                  fail(promise, e)
                }
              }
            } catch (e: Exception) {
              output?.delete()
              fail(promise, e)
            } catch (e: OutOfMemoryError) {
              output?.delete()
              fail(promise, IllegalStateException("内存不足，无法复制这条消息为图片。", e))
            } finally {
              image.recycle()
            }
          }
        } catch (e: Exception) {
          image.recycle()
          throw e
        }
      } catch (e: Exception) {
        fail(promise, e)
      } catch (e: OutOfMemoryError) {
        fail(promise, IllegalStateException("内存不足，无法复制这条消息为图片。", e))
      }
    }
  }

  override fun invalidate() {
    writer.shutdown()
    super.invalidate()
  }
}
