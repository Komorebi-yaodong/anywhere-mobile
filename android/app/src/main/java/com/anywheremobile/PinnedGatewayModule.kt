package com.anywheremobile

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.net.URI
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager

/**
 * Opaque HTTPS/WSS transport for Remote v2. The native layer never receives a
 * root secret or interprets pairing/RPC plaintext. LAN connections pin the
 * exact Desktop leaf certificate while retaining OkHttp hostname verification;
 * tunnel connections use the unmodified platform trust store and hostname
 * verifier. There is deliberately no Trust-All fallback.
 */
class PinnedGatewayModule(private val context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {

  private data class SocketRecord(val socket: WebSocket, val client: OkHttpClient, val writer: GatewaySocketWriter, val session: GatewaySession, val uploads: GatewayUploads, @Volatile var connected: Boolean = false)

  private val sockets = ConcurrentHashMap<String, SocketRecord>()
  private val socketLock = Any()
  @Volatile private var invalidated = false
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private var networkSeen = false

  override fun getName(): String = "PinnedGateway"

  override fun initialize() {
    super.initialize()
    val manager = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val callback = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        if (!networkSeen) { networkSeen = true; return }
        emitNetworkChanged()
      }
      override fun onLost(network: Network) { emitNetworkChanged() }
    }
    networkCallback = callback
    runCatching { manager.registerDefaultNetworkCallback(callback) }
  }

  private fun emitNetworkChanged() {
    if (invalidated) return
    val event = Arguments.createMap().apply {
      putString("connectionId", "__network__")
      putString("type", "networkChanged")
    }
    context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java).emit(EVENT_NAME, event)
  }

  private val tunnels = ConnectTunnel(context)
  private fun diag(event: String, detail: String = "") {
    try { Log.i("AnywhereConnect", if (detail.isEmpty()) event else "$event $detail") } catch (_: Throwable) {}
  }

  @ReactMethod
  fun localPrefixes(promise: Promise) {
    val prefixes = Arguments.createArray()
    runCatching {
      val networks = context.getSystemService(android.content.Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
      val link = networks.getLinkProperties(networks.activeNetwork)
      for (address in link?.linkAddresses.orEmpty()) {
        if (address.address is java.net.Inet4Address) {
          address.address.hostAddress?.let { prefixes.pushString(it.substringBeforeLast('.') + ".") }
        }
      }
    }
    promise.resolve(prefixes)
  }

  @ReactMethod
  fun openTunnel(handle: String, desktop: String, capability: String, promise: Promise) {
    tunnels.open(handle, desktop, capability, promise)
  }

  @ReactMethod
  fun closeTunnel(handle: String) { tunnels.close(handle) }

  @ReactMethod
  fun postJson(options: ReadableMap, promise: Promise) {
    try {
      val endpoint = requireEndpoint(options)
      val path = requirePath(options)
      val bodyText = requireRawString(options, "body")
      val loopback = runCatching { URI(endpoint).host == "127.0.0.1" }.getOrDefault(false)
      if (loopback) diag("http_start")
      val client = transportClient(options, endpoint)
      val request = Request.Builder()
        .url(buildHttpsUrl(endpoint, path))
        .post(bodyText.toRequestBody(JSON_MEDIA_TYPE))
        .build()

      Thread {
        try {
          client.newCall(request).execute().use { response ->
            val responseText = readLimitedBody(response)
            if (loopback) diag("http_ok", "status=${response.code}")
            val result = Arguments.createMap().apply {
              putInt("status", response.code)
              putString("body", responseText)
            }
            promise.resolve(result)
          }
        } catch (error: Exception) {
          if (loopback) diag("http_failed", "kind=${error.javaClass.simpleName.ifEmpty { "error" }.take(48)}")
          promise.reject("HTTPS_REQUEST_FAILED", safeError(error), error)
        }
      }.start()
    } catch (error: Exception) {
      promise.reject("INVALID_TRANSPORT_OPTIONS", safeError(error), error)
    }
  }

  @ReactMethod
  fun connectSocket(options: ReadableMap, promise: Promise) {
    try {
      val connectionId = requireString(options, "connectionId")
      val endpoint = requireEndpoint(options)
      val path = requirePath(options)
      val client = transportClient(options, endpoint, webSocket = true)
      val request = Request.Builder().url(buildWebSocketUrl(endpoint, path)).build()

      synchronized(socketLock) {
        check(!invalidated) { "Transport module closed" }
        sockets.remove(connectionId)?.let { it.uploads.close(); it.session.close(); it.writer.close(); it.socket.cancel() }
        val socket = client.newWebSocket(request, gatewayListener(connectionId))
        val writer = GatewaySocketWriter(socket) { sockets[connectionId]?.socket === socket && !invalidated }
        val session = GatewaySession(writer,
          { text -> if (sockets[connectionId]?.socket === socket) emit(connectionId, "message", text) },
          { code -> if (removeSocketIfCurrent(connectionId, socket)) { socket.cancel(); emit(connectionId, "error", failureKind = "protocol", failureCode = code) } })
        val uploads = GatewayUploads(session, java.io.File(context.cacheDir, "gateway-images/$connectionId"),
          arrayOf(context.cacheDir, context.externalCacheDir),
          { task, stage, bytes, total -> if (sockets[connectionId]?.socket === socket) {
            val progress = org.json.JSONObject().put("taskId", task).put("stage", stage).put("bytes", bytes).put("total", total)
            emit(connectionId, "uploadProgress", progress.toString())
          } }, GatewayImageOptimizer::optimize)
        sockets[connectionId] = SocketRecord(socket, client, writer, session, uploads)
      }
      promise.resolve(null)
    } catch (error: Exception) {
      promise.reject("SOCKET_CONNECT_FAILED", safeError(error), error)
    }
  }

  @ReactMethod
  fun sendText(connectionId: String, text: String, promise: Promise) {
    val record = sockets[connectionId]
    if (record == null) {
      promise.reject("SOCKET_UNAVAILABLE", "桌面连接不可用。")
      return
    }
    record.writer.send(text, { promise.resolve(null) }, { code ->
      promise.reject(code, "桌面连接发送失败。")
    })
  }

  @ReactMethod
  fun installSession(connectionId: String, sessionId: String, sendKey: String, receiveKey: String, promise: Promise) {
    val record = sockets[connectionId]
    if (record == null) { promise.reject("remote_client_closed", "连接已关闭。"); return }
    record.session.install(sessionId, sendKey, receiveKey, { promise.resolve(null) }, { code -> promise.reject(code, code) })
  }

  @ReactMethod
  fun enableSessionTransfers(connectionId: String, promise: Promise) {
    try { val record = sockets[connectionId] ?: throw IllegalStateException("remote_client_closed"); record.session.adaptive(); promise.resolve(null) }
    catch (error: Exception) { promise.reject("remote_session_state_invalid", "连接初始化失败。") }
  }

  @ReactMethod
  fun sendPayload(connectionId: String, payload: String, promise: Promise) {
    val record = sockets[connectionId]
    if (record == null) {promise.reject("remote_client_closed", "连接已关闭。");return}
    if (payload.length > 12 * 1024 * 1024) {promise.reject("remote_payload_size_invalid", "请求过大。");return}
    record.session.send(payload, {promise.resolve(null)}, {code -> promise.reject(code, code)})
  }


  @ReactMethod
  fun registerImage(connectionId: String, path: String, name: String, type: String, promise: Promise) {
    val record = sockets[connectionId]
    if (record == null || !record.session.active()) {promise.reject("remote_client_closed", "连接已关闭。");return}
    record.uploads.register(path, name, type, {handle -> promise.resolve(handle)}, {code -> promise.reject(code, code)})
  }

  @ReactMethod
  fun uploadImage(connectionId: String, handle: String, task: String, wrapped: Boolean, promise: Promise) {
    val record = sockets[connectionId]
    if (record == null) {promise.reject("remote_client_closed", "连接已关闭。");return}
    record.uploads.upload(handle, task, wrapped, {value -> promise.resolve(value.toString())}, {code -> promise.reject(code, code)})
  }

  @ReactMethod
  fun cancelImage(connectionId: String, task: String, promise: Promise) {
    sockets[connectionId]?.uploads?.cancel(task)
    promise.resolve(null)
  }

  @ReactMethod
  fun releaseImage(connectionId: String, handle: String, promise: Promise) {
    sockets[connectionId]?.uploads?.release(handle)
    promise.resolve(null)
  }


  @ReactMethod
  fun socketState(connectionId: String, promise: Promise) {
    synchronized(socketLock) {
      val record = sockets[connectionId]
      val state = Arguments.createMap()
      state.putBoolean("connected", !invalidated && record?.connected == true)
      tunnels.path(connectionId)?.let { state.putString("path", it) }
      state.putDouble("queuedBytes", record?.socket?.queueSize()?.toDouble() ?: 0.0)
      promise.resolve(state)
    }
  }


  @ReactMethod
  fun disconnect(connectionId: String, promise: Promise) {
    synchronized(socketLock) {
      sockets.remove(connectionId)?.let { it.uploads.close(); it.session.close(); it.writer.close(); it.socket.cancel() }
    }
    promise.resolve(null)
  }

  // Required by React Native's NativeEventEmitter contract.
  @ReactMethod
  fun addListener(eventName: String) = Unit

  @ReactMethod
  fun removeListeners(count: Int) = Unit



  private fun transportClient(options: ReadableMap, endpoint: String, webSocket: Boolean = false): OkHttpClient {
    val builder = OkHttpClient.Builder()
      .followRedirects(false)
      .followSslRedirects(false)
      .connectTimeout(12, TimeUnit.SECONDS)
      .readTimeout(if (webSocket) 0 else 20, TimeUnit.SECONDS)

    if (URI(endpoint).host == "127.0.0.1") builder.proxy(java.net.Proxy.NO_PROXY)
    if (webSocket) {
      // A WebSocket may be legitimately silent between E2EE RPCs. Do not turn
      // normal idle time into a disconnect; transport ping owns liveness.
      builder.pingInterval(15, TimeUnit.SECONDS)
      // Large encrypted uploads need a bounded write window, not the HTTP 10s default.
      builder.writeTimeout(60, TimeUnit.SECONDS)
    }

    return when (requireString(options, "tlsMode")) {
      "system" -> builder.build()
      "pinned" -> {
        val fingerprint = requireFingerprint(requireString(options, "certificateFingerprint"))
        val trustManager = pinnedTrustManager(fingerprint)
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(null, arrayOf<TrustManager>(trustManager), null)
        // OkHttp's default hostname verifier remains enabled.
        builder.sslSocketFactory(sslContext.socketFactory, trustManager).build()
      }
      else -> throw IllegalArgumentException("tlsMode 必须是 pinned 或 system。")
    }.also {
      // Parse once before any network operation so malformed endpoints fail locally.
      URI(endpoint).host ?: throw IllegalArgumentException("桌面端地址缺少主机名。")
    }
  }

  private fun pinnedTrustManager(expectedFingerprint: String): X509TrustManager =
    object : X509TrustManager {
      override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

      override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
        throw CertificateException("客户端证书不受支持。")
      }

      override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
        val leaf = chain.firstOrNull() ?: throw CertificateException("服务端未提供证书。")
        leaf.checkValidity()
        val actual = MessageDigest.getInstance("SHA-256")
          .digest(leaf.encoded)
          .joinToString("") { "%02X".format(it.toInt() and 0xFF) }
        if (!actual.equals(expectedFingerprint, ignoreCase = true)) {
          throw CertificateException("桌面证书指纹不匹配，已拒绝连接。")
        }
      }
    }

  private fun gatewayListener(connectionId: String) = object : WebSocketListener() {
    override fun onOpen(webSocket: WebSocket, response: Response) {
      synchronized(socketLock) {
        if (sockets[connectionId]?.socket === webSocket) {
          sockets[connectionId]?.connected = true
          emit(connectionId, "connected")
        }
      }
    }

    override fun onMessage(webSocket: WebSocket, text: String) {
      synchronized(socketLock) {
        if (sockets[connectionId]?.socket !== webSocket) return
        if (text.toByteArray(Charsets.UTF_8).size > MAX_SOCKET_BYTES) {
          webSocket.cancel()
          emit(connectionId, "error", failureKind = "frame_too_large")
        } else {
          sockets[connectionId]?.session?.receive(text)
        }
      }
    }

    override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
      webSocket.close(1003, "Text frames required")
      emit(connectionId, "error", failureKind = "binary_frame")
    }

    override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {

      if (removeSocketIfCurrent(connectionId, webSocket)) {
        emit(connectionId, "disconnected", closeCode = code, closeReason = reason)
      }
      webSocket.close(code, null)
    }


    override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
      if (removeSocketIfCurrent(connectionId, webSocket)) {
        emit(connectionId, "disconnected", closeCode = code, closeReason = reason)
      }
    }

    override fun onFailure(webSocket: WebSocket, throwable: Throwable, response: Response?) {
      val chain = generateSequence(throwable) { it.cause }.take(8).toList()
      val timeout = chain.filterIsInstance<java.net.SocketTimeoutException>().firstOrNull()
      val kind = when {
        throwable is javax.net.ssl.SSLException -> "tls"
        timeout != null -> if (timeout.message?.startsWith("sent ping") == true) "pong_timeout" else "write_timeout"
        throwable is java.net.ProtocolException -> "protocol"
        throwable is java.io.IOException -> "network_io"
        else -> "transport"
      }
      val code = when (kind) {
        "write_timeout" -> "SOCKET_WRITE_TIMEOUT"
        "pong_timeout" -> "SOCKET_PONG_TIMEOUT"
        else -> "SOCKET_UNAVAILABLE"
      }
      if (removeSocketIfCurrent(connectionId, webSocket, code)) {
        emit(connectionId, "error", failureKind = kind)
      }
    }
  }

  private fun removeSocketIfCurrent(connectionId: String, webSocket: WebSocket, failureCode: String = "SOCKET_UNAVAILABLE"): Boolean =
    synchronized(socketLock) {
      val record = sockets[connectionId]
      if (record != null && record.socket === webSocket && sockets.remove(connectionId, record)) {
        record.uploads.close(if (failureCode == "SOCKET_PONG_TIMEOUT") "remote_pong_timeout" else if (failureCode == "SOCKET_WRITE_TIMEOUT") "remote_write_timeout" else "remote_client_closed")

        record.session.close()

        record.writer.close(failureCode)
        true
      } else false
    }

  override fun invalidate() {
    networkCallback?.let { callback ->
      runCatching {
        (context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).unregisterNetworkCallback(callback)
      }
    }
    networkCallback = null
    synchronized(socketLock) {
      invalidated = true
      sockets.values.forEach { it.uploads.close(); it.session.close(); it.writer.close(); it.socket.cancel() }
      sockets.clear()
    }
    tunnels.invalidate()
    super.invalidate()
  }


  private val safeCloseReasons = setOf(
    "response_send_failed", "error_response_send_failed", "encrypted_event_send_failed",
    "device_session_replaced", "device_repaired", "device_revoked", "gateway_stopped",
    "session_handshake_timeout", "too_many_pending_connections", "too_many_connections",
    "binary_frames_not_supported", "remote_frame_invalid", "remote_frame_replayed",
    "remote_frame_out_of_order", "remote_frame_auth_failed", "remote_frame_payload_invalid",
    "remote_session_mismatch", "remote_session_state_invalid", "remote_session_proof_invalid",
    "remote_session_accept_invalid", "remote_device_mismatch", "remote_desktop_mismatch",
    "remote_device_not_found", "remote_session_hello_replayed", "remote_socket_message_invalid",
    "remote_socket_error", "remote_request_invalid", "remote_identifier_invalid",
    "remote_sequence_invalid", "remote_payload_size_invalid", "remote_invalid_base64url"
  )


  private fun emit(
    connectionId: String, type: String, message: String? = null,
    closeCode: Int? = null, closeReason: String? = null, failureKind: String? = null, failureCode: String? = null
  ) {
    if (invalidated) return
    val event = Arguments.createMap().apply {
      putString("connectionId", connectionId)
      putString("type", type)
      message?.let { putString("message", it) }

      closeCode?.takeIf { it in 1000..4999 }?.let { putInt("closeCode", it) }
      closeReason?.let { putString("closeReason", if (it in safeCloseReasons) it else "other") }
      failureKind?.let { putString("failureKind", it) }

      failureCode?.takeIf { it.matches(Regex("remote_[a-z0-9_]+")) }?.let { putString("failureCode", it) }
    }
    context.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit(EVENT_NAME, event)
  }

  private fun requireEndpoint(map: ReadableMap): String {
    val endpoint = requireString(map, "endpoint").trimEnd('/')
    val uri = URI(endpoint)
    if (
      !uri.scheme.equals("https", ignoreCase = true) ||
      uri.host.isNullOrBlank() ||
      uri.userInfo != null ||
      uri.query != null ||
      uri.fragment != null
    ) {
      throw IllegalArgumentException("桌面端地址必须是无凭据、查询或片段的 HTTPS 地址。")
    }
    return endpoint
  }

  private fun requirePath(map: ReadableMap): String {
    val path = requireString(map, "path")
    if (!path.startsWith('/') || path.startsWith("//") || path.contains("?") || path.contains("#") || path.split('/').any { it == ".." }) {
      throw IllegalArgumentException("请求路径无效。")
    }
    return path
  }

  private fun buildHttpsUrl(endpoint: String, path: String): String = "$endpoint$path"

  private fun buildWebSocketUrl(endpoint: String, path: String): String {
    val uri = URI(buildHttpsUrl(endpoint, path))
    return URI("wss", null, uri.host, uri.port, uri.rawPath, null, null).toString()
  }

  private fun readLimitedBody(response: Response): String {
    val body = response.body ?: return ""
    body.source().use { source ->
      source.request(MAX_RESPONSE_BYTES + 1L)
      if (source.buffer.size > MAX_RESPONSE_BYTES) {
        throw IllegalStateException("桌面响应超过大小限制。")
      }
      return source.readUtf8()
    }
  }

  private fun requireString(map: ReadableMap, key: String): String =
    map.getString(key)?.trim()?.takeIf { it.isNotEmpty() }
      ?: throw IllegalArgumentException("缺少字段：$key")

  private fun requireRawString(map: ReadableMap, key: String): String =
    map.getString(key) ?: throw IllegalArgumentException("缺少字段：$key")

  private fun requireFingerprint(input: String): String {
    val hexadecimal = input.replace(Regex("[^A-Fa-f0-9]"), "")
    if (!hexadecimal.matches(Regex("[A-Fa-f0-9]{64}"))) {
      throw IllegalArgumentException("证书指纹必须是 SHA-256 十六进制值。")
    }
    return hexadecimal.uppercase(Locale.ROOT)
  }

  private fun safeError(error: Throwable): String =
    error.message?.take(300) ?: "安全连接失败。"

  companion object {
    private const val EVENT_NAME = "AnywhereGatewayEvent"
    private const val MAX_RESPONSE_BYTES = 512L * 1024L
    private const val MAX_SOCKET_BYTES = 16 * 1024 * 1024
    private val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
  }
}
