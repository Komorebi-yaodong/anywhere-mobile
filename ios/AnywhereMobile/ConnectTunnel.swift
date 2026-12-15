import Foundation
import Network
import CryptoKit
import React
#if canImport(IrohLib)
import IrohLib

/// The listener accepts one local TLS client. The destination is always the QR-bound peer.
final class ConnectTunnel {
  private let queue = DispatchQueue(label: "com.anywhere.connect.tunnel")
  private var listener: NWListener?
  private var socket: NWConnection?
  private var endpoint: IrohLib.Endpoint?
  private var connection: IrohLib.Connection?
  private var knockTask: Task<Void, Never>?
  private var closed = false
  private var ready = false
  private let directory = "https://pp.141277.xyz/v2/info"
  private let resolve: RCTPromiseResolveBlock
  private let reject: RCTPromiseRejectBlock

  init(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    self.resolve = resolve
    self.reject = reject
  }

  func open(desktop: String, capability: String) {
    queue.asyncAfter(deadline: .now() + 13) { [weak self] in
      guard let self, self.socket == nil else { return }
      self.stop()
    }
    Task {
      do {
        let key = IrohLib.SecretKey.generate()
        let peer = key.public().toBytes().hexString
        let request = URLRequest(url: URL(string: directory)!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        let (body, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let info = try JSONSerialization.jsonObject(with: body) as? [String: String],
              let id = info["id"], let host = info["address"] else { throw URLError(.badServerResponse) }
        let directoryAddress = EndpointAddr(id: try EndpointId.fromString(s: id), relayUrl: nil, addresses: [host])
        let base64 = capability.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let secret = Data(base64Encoded: base64 + "="), secret.count == 32 else { throw URLError(.badURL) }
        let proof = Data(HMAC<SHA256>.authenticationCode(for: Data("Anywhere Connect tunnel v1\n\(desktop)\n\(peer)".utf8), using: SymmetricKey(data: secret)))
        let builder = EndpointBuilder()
        builder.applyMinimal()
        try builder.secretKey(bytes: key.toBytes())
        builder.alpns(alpns: [Data("anywhere/knock/2".utf8)])
        builder.relayMode(mode: .disabled())
        let endpoint = try await builder.bind()
        let knock = Task {
          while !Task.isCancelled {
            guard let incoming = await endpoint.acceptNext() else { break }
            do {
              let accepted = try await incoming.accept()
              let conn = try await accepted.connect()
              try? conn.close(errorCode: 0, reason: Data())
            } catch {
              try? await incoming.refuse()
            }
          }
        }
        queue.async {
          if self.closed {
            knock.cancel()
            Task { try? await endpoint.close() }
          } else {
            self.endpoint = endpoint
            self.knockTask = knock
          }
        }
        let invitation = Data(HMAC<SHA256>.authenticationCode(for: Data("Anywhere Connect meet v2\n\(desktop)\n\(peer)".utf8), using: SymmetricKey(data: secret)))
        let addressKey = Data(HMAC<SHA256>.authenticationCode(for: Data("Anywhere Connect addresses v2\n\(desktop)\n\(peer)".utf8), using: SymmetricKey(data: secret)))
        let address = try await Self.discover(endpoint, directoryAddress, EndpointId.fromString(s: desktop), invitation, addressKey)
        let connection = try await endpoint.connect(addr: address, alpn: Data("anywhere/remote/2".utf8))
        knock.cancel()
        guard connection.paths().contains(where: { $0.isSelected && $0.isIp }) else { throw URLError(.cannotConnectToHost) }
        let stream = try await connection.openBi()
        let sender = stream.send()
        try await sender.writeAll(buf: proof)
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let local = try NWListener(using: parameters)
        queue.async {
          guard !self.closed else { local.cancel(); return }
          self.connection = connection
          self.listener = local
          local.stateUpdateHandler = { [weak self, weak local] state in
            guard let self, !self.closed else { return }
            if case .ready = state, let port = local?.port, !self.ready {
              self.ready = true
              self.resolve("https://127.0.0.1:\(port.rawValue)")
            } else if case .failed = state { self.stop() }
          }
          local.newConnectionHandler = { [weak self] socket in
            guard let self, self.socket == nil, !self.closed else { socket.cancel(); return }
            self.socket = socket
            self.listener?.cancel()
            socket.start(queue: self.queue)
            self.upload(socket, sender)
            self.download(socket, stream.recv())
          }
          local.start(queue: self.queue)
        }
      } catch { close() }
    }
  }

  private static func sealedCandidates(_ endpoint: IrohLib.Endpoint, _ key: Data) -> Data {
    var plain = Data(count: 52)
    var v4 = 0
    var v6 = 0
    for value in endpoint.addr().directAddresses() {
      if value.hasPrefix("["), v6 < 2, let end = value.firstIndex(of: "]") {
        let host = String(value[value.index(after: value.startIndex)..<end])
        let portText = value[value.index(end, offsetBy: 2)...]
        guard !host.contains("%"), let port = UInt16(portText), let addr = IPv6Address(host) else { continue }
        let bytes = addr.rawValue
        guard bytes.count == 16, bytes[0] & 0xe0 == 0x20 else { continue }
        let offset = 12 + v6 * 18
        plain.replaceSubrange(offset..<(offset + 16), with: bytes)
        plain[offset + 16] = UInt8(port >> 8)
        plain[offset + 17] = UInt8(port & 0xff)
        v6 += 1
      } else if !value.hasPrefix("["), v4 < 2, let colon = value.lastIndex(of: ":") {
        let host = String(value[..<colon])
        let portText = value[value.index(after: colon)...]
        guard let port = UInt16(portText), let addr = IPv4Address(host) else { continue }
        let bytes = addr.rawValue
        guard bytes.count == 4 else { continue }
        let offset = v4 * 6
        plain.replaceSubrange(offset..<(offset + 4), with: bytes)
        plain[offset + 4] = UInt8(port >> 8)
        plain[offset + 5] = UInt8(port & 0xff)
        v4 += 1
      }
    }
    let nonce = AES.GCM.Nonce()
    guard let sealed = try? AES.GCM.seal(plain, using: SymmetricKey(data: key), nonce: nonce), let combined = sealed.combined else { return Data(count: 80) }
    return combined
  }

  private static func discover(_ endpoint: IrohLib.Endpoint, _ directory: EndpointAddr,
                               _ desktop: EndpointId, _ invitation: Data, _ addressKey: Data) async throws -> EndpointAddr {
    let deadline = Date().addingTimeInterval(5)
    let candidates = Self.sealedCandidates(endpoint, addressKey)
    while true {
      let control = try await endpoint.connect(addr: directory, alpn: Data("anywhere/meet/3".utf8))
      do {
        let stream = try await control.openBi()
        try await stream.send().writeAll(buf: Data([2]) + desktop.toBytes() + invitation + candidates)
        let status = try await stream.recv().readExact(size: 1)[0]
        if status == 0 {
          try? control.close(errorCode: 0, reason: Data())
          if Date() >= deadline { throw URLError(.timedOut) }
          try await Task.sleep(nanoseconds: 200_000_000)
          continue
        }
        guard status == 1 else { throw URLError(.badServerResponse) }
        let reply = try await stream.recv().readExact(size: 98)
        let observed = Data(reply.prefix(18))
        let box = try AES.GCM.SealedBox(combined: Data(reply.dropFirst(18)))
        let local = try AES.GCM.open(box, using: SymmetricKey(data: addressKey))
        var addresses: [String] = []
        func add(_ bytes: Data, _ offset: Int, _ size: Int) {
          let end = offset + size
          let port = Int(bytes[end]) * 256 + Int(bytes[end + 1])
          guard port > 0 else { return }
          let raw = bytes.subdata(in: offset..<end)
          if size == 4, let host = IPv4Address(raw) { addresses.append("\(host):\(port)") }
          if size == 16, let host = IPv6Address(raw) { addresses.append("[\(host)]:\(port)") }
        }
        let observedPort = Int(observed[16]) * 256 + Int(observed[17])
        let observedIp = Data(observed.prefix(16))
        let mapped = observedIp.prefix(10).allSatisfy { $0 == 0 } && observedIp[10] == 0xff && observedIp[11] == 0xff
        if mapped, let host = IPv4Address(Data(observedIp.suffix(4))) {
          addresses.append("\(host):\(observedPort)")
        } else if let host = IPv6Address(observedIp) {
          addresses.append("[\(host)]:\(observedPort)")
        }
        add(local, 0, 4)
        add(local, 6, 4)
        add(local, 12, 16)
        add(local, 30, 16)
        try? control.close(errorCode: 0, reason: Data())
        return EndpointAddr(id: desktop, relayUrl: nil, addresses: addresses)
      } catch {
        try? control.close(errorCode: 0, reason: Data())
        throw error
      }
    }
  }

  private func upload(_ socket: NWConnection, _ sender: IrohLib.SendStream) {
    socket.receive(minimumIncompleteLength: 1, maximumLength: 32768) { [weak self] data, _, done, error in
      guard let self, error == nil else { self?.close(); return }
      Task {
        do {
          if let data, !data.isEmpty { try await sender.writeAll(buf: data) }
          if done { try await sender.finish(); self.close() }
          else { self.upload(socket, sender) }
        } catch { self.close() }
      }
    }
  }

  private func download(_ socket: NWConnection, _ receiver: IrohLib.RecvStream) {
    Task {
      do {
        let data = try await receiver.read(sizeLimit: 65536)
        guard !data.isEmpty else { close(); return }
        socket.send(content: data, completion: .contentProcessed { [weak self] error in
          if error != nil { self?.close() } else { self?.download(socket, receiver) }
        })
      } catch { close() }
    }
  }

  func path() -> String? {
    queue.sync {
      guard let current = connection?.paths().first(where: { $0.isSelected }) else { return nil }
      return current.isIp ? "direct" : nil
    }
  }

  func close() { queue.async { self.stop() } }

  private func stop() {
    guard !closed else { return }
    closed = true
    if !ready { reject("CONNECT_UNAVAILABLE", "请稍后重试", nil) }
    knockTask?.cancel()
    knockTask = nil
    listener?.cancel()
    socket?.cancel()
    if let endpoint { Task { try? await endpoint.close() } }
    connection = nil
    endpoint = nil
    listener = nil
    socket = nil
  }
}

private extension Data {
  var hexString: String { map { String(format: "%02x", $0) }.joined() }
}
#endif
