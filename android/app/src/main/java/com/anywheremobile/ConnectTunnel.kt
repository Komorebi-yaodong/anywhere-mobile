package com.anywheremobile

import android.content.Context
import android.util.Log
import android.util.Base64
import com.facebook.react.bridge.Promise
import computer.iroh.EndpointAddr
import computer.iroh.EndpointBuilder
import computer.iroh.EndpointId
import computer.iroh.IrohAndroid
import computer.iroh.RelayMode
import computer.iroh.SecretKey
import java.net.InetAddress
import java.security.SecureRandom
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Mac
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.coroutines.*
import okhttp3.OkHttpClient
import okhttp3.Request
import okio.ByteString.Companion.toByteString
import org.json.JSONObject

/** One ephemeral peer per route. The TLS client still verifies the Desktop leaf and loopback SAN. */
internal class ConnectTunnel(private val context: Context) {
  private fun diag(event: String, detail: String = "") {
    try { Log.i("AnywhereConnect", if (detail.isEmpty()) event else "$event $detail") } catch (_: Throwable) {}
  }
  private fun errorKind(error: Throwable): String = when (error) {
    is TimeoutCancellationException -> "timeout"
    is CancellationException -> "cancelled"
    else -> error.javaClass.simpleName.ifEmpty { "error" }.take(48)
  }
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val jobs = ConcurrentHashMap<String, Job>()
  private val listeners = ConcurrentHashMap<String, ServerSocket>()
  private val connections = ConcurrentHashMap<String, computer.iroh.Connection>()
  private val sockets = ConcurrentHashMap<String, Socket>()
  private val directory = "https://pp.141277.xyz/v2/info"
  private val http by lazy {
    OkHttpClient.Builder().followRedirects(false).callTimeout(7, java.util.concurrent.TimeUnit.SECONDS).build()
  }

  private fun meetingAddress(): EndpointAddr {
    val request = Request.Builder().url(directory).build()
    return http.newCall(request).execute().use { response ->
      check(response.isSuccessful)
      val info = JSONObject(checkNotNull(response.body).string())
      EndpointAddr(EndpointId.fromString(info.getString("id")), null, listOf(info.getString("address")))
    }
  }

  private fun putPort(plain: ByteArray, offset: Int, port: Int) {
    plain[offset] = ((port shr 8) and 255).toByte()
    plain[offset + 1] = (port and 255).toByte()
  }

  private fun sealedCandidates(endpoint: computer.iroh.Endpoint, key: ByteArray): ByteArray {
    val plain = ByteArray(52)
    var v4 = 0
    var v6 = 0
    for (value in endpoint.addr().directAddresses()) {
      try {
        if (value.startsWith("[") && v6 < 2) {
          val end = value.indexOf(']')
          if (end < 0) continue
          val host = value.substring(1, end)
          val port = value.substring(end + 2).toIntOrNull() ?: continue
          if (port !in 1..65535 || host.contains('%')) continue
          val bytes = InetAddress.getByName(host).address
          if (bytes.size != 16) continue
          val first = bytes[0].toInt() and 255
          if (first !in 0x20..0x3f) continue
          val offset = 12 + v6 * 18
          System.arraycopy(bytes, 0, plain, offset, 16)
          putPort(plain, offset + 16, port)
          v6++
        } else if (!value.startsWith("[") && v4 < 2 && value.contains('.')) {
          val at = value.lastIndexOf(':')
          if (at < 0) continue
          val host = value.substring(0, at)
          val port = value.substring(at + 1).toIntOrNull() ?: continue
          if (port !in 1..65535 || !Regex("^\\d{1,3}(\\.\\d{1,3}){3}$").matches(host)) continue
          val bytes = InetAddress.getByName(host).address
          if (bytes.size != 4) continue
          val offset = v4 * 6
          System.arraycopy(bytes, 0, plain, offset, 4)
          putPort(plain, offset + 4, port)
          v4++
        }
      } catch (_: Throwable) {}
    }
    val nonce = ByteArray(12)
    SecureRandom().nextBytes(nonce)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
    return nonce + cipher.doFinal(plain)
  }

  private suspend fun discover(endpoint: computer.iroh.Endpoint, directory: EndpointAddr, desktop: EndpointId, proof: ByteArray, addressKey: ByteArray): EndpointAddr {
    val deadline = System.nanoTime() + 5_000_000_000L
    val candidates = sealedCandidates(endpoint, addressKey)
    diag("own_candidates", "bytes=${candidates.size}")
    var waits = 0
    while (true) {
      val meeting = endpoint.connect(directory, "anywhere/meet/3".toByteArray())
      try {
        val stream = meeting.openBi()
        stream.send().writeAll(byteArrayOf(2) + desktop.toBytes() + proof + candidates)
        val status = stream.recv().readExact(1u)[0]
        if (status == 0.toByte()) {
          if (waits++ == 0) diag("meeting_wait")
          if (System.nanoTime() >= deadline) throw IllegalStateException("meeting_wait")
          delay(200)
          continue
        }
        if (status != 1.toByte()) throw IllegalStateException("meeting_invalid")
        val reply = stream.recv().readExact(98u)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(addressKey, "AES"), GCMParameterSpec(128, reply, 18, 12))
        val local = cipher.doFinal(reply, 30, 68)
        val addresses = mutableSetOf<String>()
        fun add(bytes: ByteArray, offset: Int, size: Int) {
          val port = java.nio.ByteBuffer.wrap(bytes, offset + size, 2).short.toInt() and 65535
          if (port == 0) return
          val ip = InetAddress.getByAddress(bytes.copyOfRange(offset, offset + size)).hostAddress
          addresses.add(if (size == 4) "$ip:$port" else "[$ip]:$port")
        }
        val observedIp = reply.copyOfRange(0, 16)
        val observedPort = java.nio.ByteBuffer.wrap(reply, 16, 2).short.toInt() and 65535
        val mapped = observedIp.take(10).all { it == 0.toByte() } && observedIp[10] == 0xff.toByte() && observedIp[11] == 0xff.toByte()
        val observedHost = InetAddress.getByAddress(if (mapped) observedIp.copyOfRange(12, 16) else observedIp).hostAddress
        addresses.add(if (mapped) "$observedHost:$observedPort" else "[$observedHost]:$observedPort")
        add(local, 0, 4)
        add(local, 6, 4)
        add(local, 12, 16)
        add(local, 30, 16)
        val v4 = addresses.count { !it.startsWith("[") }
        diag("meeting_ready", "v4=$v4 v6=${addresses.size - v4}")
        return EndpointAddr(desktop, null, addresses.toList())
      } finally { meeting.close(0, byteArrayOf()) }
    }
  }

  fun open(handle: String, desktop: String, capability: String, promise: Promise) {
    val job = scope.launch(start = CoroutineStart.LAZY) {
      var ready = false
      var stage = "init"
      try {
        diag("open_start")
        IrohAndroid.installAndroidContext(context.applicationContext)
        val key = SecretKey.generate()
        val peer = key.`public`().toBytes().toByteString().hex()
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(Base64.decode(capability, Base64.URL_SAFE or Base64.NO_WRAP), "HmacSHA256"))
        val proof = mac.doFinal("Anywhere Connect tunnel v1\n$desktop\n$peer".toByteArray())
        val invitation = mac.doFinal("Anywhere Connect meet v2\n$desktop\n$peer".toByteArray())
        val addressKey = mac.doFinal("Anywhere Connect addresses v2\n$desktop\n$peer".toByteArray())
        val endpoint = EndpointBuilder().apply {
          applyMinimal()
          secretKey(key.toBytes())
          alpns(listOf("anywhere/knock/2".toByteArray()))
          relayMode(RelayMode.disabled())
        }.bind()
        try {
          stage = "directory"
          val directoryAddress = withTimeout(7000) { meetingAddress() }
          diag("directory_ok")
          val knock = launch {
            while (isActive) {
              val incoming = endpoint.acceptNext() ?: break
              try {
                val accepted = incoming.accept()
                val conn = accepted.connect()
                diag("knock_accepted")
                conn.close(0, byteArrayOf())
              } catch (_: Throwable) {
                try { incoming.refuse() } catch (_: Throwable) {}
              }
            }
          }
          val connection = try {
            withTimeout(12000) {
              stage = "discover"
              val address = discover(endpoint, directoryAddress, EndpointId.fromString(desktop), invitation, addressKey)
              stage = "direct"
              diag("direct_start")
              endpoint.connect(address, "anywhere/remote/2".toByteArray())
            }
          } finally {
            knock.cancel()
          }
          diag("direct_connected")
          stage = "path_check"
          check(connection.paths().any { it.isSelected && it.isIp })
          diag("direct_path_ip")
          stage = "loopback"
          connections[handle] = connection
          val listener = ServerSocket(0, 2, InetAddress.getByName("127.0.0.1"))
          listener.soTimeout = 15000
          listeners[handle] = listener
          listener.use {
            ensureActive()
            ready = true
            diag("loopback_ready")
            promise.resolve("https://127.0.0.1:${listener.localPort}")
            val socket = listener.accept()
            listener.close()
            sockets[handle] = socket
            stage = "bridge"
            diag("bridge_start")
            socket.use { bridge(it, connection.openBi(), proof) }
            diag("bridge_closed")
          }
        } finally {
          connections.remove(handle)
          listeners.remove(handle)?.close()
          sockets.remove(handle)?.close()
          withContext(NonCancellable) { endpoint.shutdown() }
        }
      } catch (error: Throwable) {
        diag(if (ready) "bridge_failed" else "open_failed", "stage=$stage kind=${errorKind(error)}")
        if (!ready) promise.reject("CONNECT_UNAVAILABLE", "请稍后重试")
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
    return if (current.isIp) "direct" else null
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
