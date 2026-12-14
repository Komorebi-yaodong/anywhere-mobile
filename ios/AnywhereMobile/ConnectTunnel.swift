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
  private var closed = false
  private var ready = false
  private let relay = "https://pp.141277.xyz/"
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
        let timestamp = Int64(Date().timeIntervalSince1970 * 1000)
        let message = Data("Anywhere Connect v1\npp.141277.xyz\n\(peer)\n\(timestamp)".utf8)
        var request = URLRequest(url: URL(string: relay + "v1/register")!, timeoutInterval: 7)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: ["id": peer, "timestamp": timestamp,
          "signature": key.sign(message: message).toBytes().hexString])
        let (body, response) = try await URLSession.shared.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200, body == Data("true".utf8) else { throw URLError(.cannotConnectToHost) }
        let base64 = capability.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        guard let secret = Data(base64Encoded: base64 + "="), secret.count == 32 else { throw URLError(.badURL) }
        let proof = Data(HMAC<SHA256>.authenticationCode(for: Data("Anywhere Connect tunnel v1\n\(desktop)\n\(peer)".utf8), using: SymmetricKey(data: secret)))
        let builder = EndpointBuilder()
        builder.applyMinimal()
        try builder.secretKey(bytes: key.toBytes())
        let relays = RelayMap.empty()
        try relays.insert(config: RelayConfig(url: relay, quicPort: 7842))
        builder.relayMode(mode: .custom(map: relays))
        let address = EndpointAddr(id: try EndpointId.fromString(s: desktop), relayUrl: relay, addresses: [])
        let endpoint = try await builder.bind()
        queue.async {
          if self.closed { Task { try? await endpoint.close() } } else { self.endpoint = endpoint }
        }
        let connection = try await endpoint.connect(addr: address, alpn: Data("anywhere/remote/2".utf8))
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
      return current.isRelay ? "relay" : (current.isIp ? "direct" : nil)
    }
  }

  func close() { queue.async { self.stop() } }

  private func stop() {
    guard !closed else { return }
    closed = true
    if !ready { reject("CONNECT_UNAVAILABLE", "智能连接暂不可用", nil) }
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
