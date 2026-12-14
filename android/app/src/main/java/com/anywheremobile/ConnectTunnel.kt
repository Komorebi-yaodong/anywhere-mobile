package com.anywheremobile

import android.content.Context
import android.util.Base64
import com.facebook.react.bridge.Promise
import computer.iroh.EndpointAddr
import computer.iroh.EndpointBuilder
import computer.iroh.EndpointId
import computer.iroh.IrohAndroid
import computer.iroh.RelayMode
import computer.iroh.RelayMap
import computer.iroh.RelayConfig
import computer.iroh.SecretKey
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

/** One ephemeral peer per route. The TLS client still verifies the Desktop leaf and loopback SAN. */
internal class ConnectTunnel(private val context: Context) {
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val jobs = ConcurrentHashMap<String, Job>()
  private val listeners = ConcurrentHashMap<String, ServerSocket>()
  private val connections = ConcurrentHashMap<String, computer.iroh.Connection>()
  private val sockets = ConcurrentHashMap<String, Socket>()
  private val relay = "https://pp.141277.xyz/"
  private val http by lazy {
    OkHttpClient.Builder().followRedirects(false).callTimeout(7, java.util.concurrent.TimeUnit.SECONDS).build()
  }

  private fun register(key: SecretKey, id: String) {
    val now = System.currentTimeMillis()
    val message = "Anywhere Connect v1\npp.141277.xyz\n$id\n$now"
    val signature = key.sign(message.toByteArray()).toBytes().toByteString().hex()
    val body = JSONObject().put("id", id).put("timestamp", now).put("signature", signature)
    val request = Request.Builder().url(relay + "v1/register")
      .post(body.toString().toRequestBody("application/json".toMediaType())).build()
    http.newCall(request).execute().use { check(it.isSuccessful && it.body?.string() == "true") }
  }

  fun open(handle: String, desktop: String, capability: String, promise: Promise) {
    val job = scope.launch(start = CoroutineStart.LAZY) {
      var ready = false
      try {
        IrohAndroid.installAndroidContext(context.applicationContext)
        val key = SecretKey.generate()
        val peer = key.`public`().toBytes().toByteString().hex()
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(Base64.decode(capability, Base64.URL_SAFE or Base64.NO_WRAP), "HmacSHA256"))
        val proof = mac.doFinal("Anywhere Connect tunnel v1\n$desktop\n$peer".toByteArray())
        val endpoint = withTimeout(10000) {
          register(key, peer)
          EndpointBuilder().apply {
            applyMinimal()
            secretKey(key.toBytes())
            val relays = RelayMap.empty()
            relays.insert(RelayConfig(relay, 7842u))
            relayMode(RelayMode.custom(relays))
          }.bind()
        }
        try {
          val address = EndpointAddr(EndpointId.fromString(desktop), relay, emptyList())
          val connection = withTimeout(10000) { endpoint.connect(address, "anywhere/remote/2".toByteArray()) }
          connections[handle] = connection
          val listener = ServerSocket(0, 2, InetAddress.getByName("127.0.0.1"))
          listener.soTimeout = 15000
          listeners[handle] = listener
          listener.use {
            ensureActive()
            ready = true
            promise.resolve("https://127.0.0.1:${listener.localPort}")
            val socket = listener.accept()
            listener.close()
            sockets[handle] = socket
            socket.use { bridge(it, connection.openBi(), proof) }
          }
        } finally {
          connections.remove(handle)
          listeners.remove(handle)?.close()
          sockets.remove(handle)?.close()
          withContext(NonCancellable) { endpoint.shutdown() }
        }
      } catch (error: Throwable) {
        if (!ready) promise.reject("CONNECT_UNAVAILABLE", "智能连接暂不可用")
      }
    }
    jobs.put(handle, job)?.cancel()
    job.invokeOnCompletion { jobs.remove(handle, job) }
    job.start()
  }

  private suspend fun bridge(socket: Socket, stream: computer.iroh.BiStream, proof: ByteArray) = coroutineScope {
    val send = stream.send()
    val recv = stream.recv()
    send.writeAll(proof)
    val upstream = launch {
      val buffer = ByteArray(32768)
      try {
        val input = socket.getInputStream()
        while (isActive) {
          val count = input.read(buffer)
          if (count < 0) break
          send.writeAll(buffer.copyOf(count))
        }
        send.finish()
      } finally { socket.close() }
    }
    try {
      val output = socket.getOutputStream()
      while (isActive) {
        val chunk = recv.read(65536u)
        if (chunk.isEmpty()) break
        output.write(chunk)
      }
    } finally {
      socket.close()
      upstream.cancel()
    }
  }

  fun path(handle: String): String? {
    val current = connections[handle]?.paths()?.firstOrNull { it.isSelected } ?: return null
    return if (current.isRelay) "relay" else if (current.isIp) "direct" else null
  }

  fun close(handle: String) {
    jobs.remove(handle)?.cancel()
    connections.remove(handle)?.let { runCatching { it.close(0, byteArrayOf()) } }
    listeners.remove(handle)?.close()
    sockets.remove(handle)?.close()
  }
  fun invalidate() {
    jobs.keys.forEach { close(it) }
    scope.cancel()
  }
}
