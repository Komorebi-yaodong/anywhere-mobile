import CryptoKit
import Darwin
import Foundation
import React
import Security


import AVFoundation

@objc(MediaCapture)
final class MediaCapture: NSObject, RCTBridgeModule {
  static func moduleName() -> String! { "MediaCapture" }
  static func requiresMainQueueSetup() -> Bool { true }
  private var recorder: AVAudioRecorder?
  private var recordingURL: URL?
  private var generation = 0
  private let root = FileManager.default.temporaryDirectory

  @objc(startAudio:rejecter:)
  func startAudio(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard self.recorder == nil else {reject("MEDIA_BUSY", "录音正在进行。", nil);return}
      self.generation += 1
      let token = self.generation
      AVAudioSession.sharedInstance().requestRecordPermission { granted in
        DispatchQueue.main.async {
          guard granted, token == self.generation else {reject("MEDIA_PERMISSION", "麦克风权限未允许或录音已取消。", nil);return}
          do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            let url = self.root.appendingPathComponent("remote-audio-\(UUID().uuidString).wav")
            self.recordingURL = url
            let recorder = try AVAudioRecorder(url: url, settings: [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false])
            self.recorder = recorder
            guard recorder.record(forDuration: 120) else {throw NSError(domain: "MediaCapture", code: 1)}
            resolve(nil)
          } catch {self.cleanup();reject("MEDIA_RECORD_START_FAILED", "无法开始录音。", nil)}
        }
      }
    }
  }
  @objc(stopAudio:rejecter:)
  func stopAudio(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard let recorder=self.recorder, let url=self.recordingURL else {reject("MEDIA_NOT_RECORDING", "没有录音。", nil);return}
      let duration=recorder.currentTime * 1000
      recorder.stop();self.recorder=nil;self.recordingURL=nil
      try? AVAudioSession.sharedInstance().setActive(false)
      do {
        let size=(try FileManager.default.attributesOfItem(atPath:url.path)[.size] as? NSNumber)?.intValue ?? 0
        guard size>44, size<5*1024*1024 else {throw NSError(domain:"MediaCapture",code:2)}
        resolve(["captureId":url.lastPathComponent,"name":"语音消息.wav","type":"audio/wav","size":size,"durationMs":duration])
      }catch{try? FileManager.default.removeItem(at:url);reject("MEDIA_RECORD_STOP_FAILED","录音处理失败。",nil)}
    }
  }
  @objc(cancelAudio:rejecter:)
  func cancelAudio(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {DispatchQueue.main.async {self.generation += 1;self.cleanup();resolve(nil)}}
  private func capture(_ id: String) throws -> URL {
    guard id.range(of:"^remote-audio-[0-9a-fA-F-]{36}\\.wav$",options:.regularExpression) != nil else {throw NSError(domain:"MediaCapture",code:3)}
    let url=root.appendingPathComponent(id)
    let values=try url.resourceValues(forKeys:[.isRegularFileKey,.isSymbolicLinkKey])
    guard values.isRegularFile==true,values.isSymbolicLink != true else {throw NSError(domain:"MediaCapture",code:4)}
    return url
  }
  @objc(readCaptureChunk:offset:length:resolver:rejecter:)
  func readCaptureChunk(_ id: String, offset: Double, length: Double, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    do {
      guard offset.isFinite,length.isFinite,offset>=0,length>0,length<=8388608,offset.rounded()==offset,length.rounded()==length else {throw NSError(domain:"MediaCapture",code:5)}
      let file=try FileHandle(forReadingFrom:capture(id));defer{try? file.close()}
      try file.seek(toOffset:UInt64(offset))
      let data=try file.read(upToCount:Int(length)) ?? Data()
      guard data.count==Int(length) else {throw NSError(domain:"MediaCapture",code:6)}
      resolve(data.base64EncodedString())
    }catch{reject("MEDIA_READ_FAILED","录音读取失败。",nil)}
  }
  @objc(deleteCapture:resolver:rejecter:)
  func deleteCapture(_ id:String,resolver resolve:RCTPromiseResolveBlock,rejecter reject:RCTPromiseRejectBlock) {do{try FileManager.default.removeItem(at:capture(id));resolve(nil)}catch{reject("MEDIA_DELETE_FAILED","录音清理失败。",nil)}}
  private func cleanup(){recorder?.stop();recorder=nil;if let url=recordingURL{try? FileManager.default.removeItem(at:url)};recordingURL=nil;try? AVAudioSession.sharedInstance().setActive(false)}
  deinit {cleanup()}
}

@objc(PinnedGateway)
final class PinnedGateway: RCTEventEmitter, URLSessionDelegate, URLSessionWebSocketDelegate {
  private enum TLSPolicy {
    case system
    case pinned(fingerprint: String, host: String)
  }

  private struct SocketContext {
    let connectionId: String
    let session: URLSession
    let pingTimer: DispatchSourceTimer
    let native: GatewayNativeSession
    let uploads: GatewayNativeUploads
  }

  #if canImport(IrohLib)
  private var tunnels: [String: ConnectTunnel] = [:]

  @objc(openTunnel:desktop:capability:resolver:rejecter:)
  func openTunnel(_ handle: String, desktop: String, capability: String,
                  resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    let tunnel = ConnectTunnel(resolve: resolve, reject: reject)
    withStateLock { tunnels.updateValue(tunnel, forKey: handle) }?.close()
    tunnel.open(desktop: desktop, capability: capability)
  }

  @objc(closeTunnel:)
  func closeTunnel(_ handle: String) {
    withStateLock { tunnels.removeValue(forKey: handle) }?.close()
  }
  #else
  @objc(openTunnel:desktop:capability:resolver:rejecter:)
  func openTunnel(_ handle: String, desktop: String, capability: String,
                  resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    reject("CONNECT_UNAVAILABLE", "请连接同一 Wi-Fi 后重试", nil)
  }
  @objc(closeTunnel:)
  func closeTunnel(_ handle: String) {}
  #endif

  @objc(localPrefixes:rejecter:)
  func localPrefixes(_ resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    var first: UnsafeMutablePointer<ifaddrs>?
    guard getifaddrs(&first) == 0, let first else { resolve([]); return }
    defer { freeifaddrs(first) }
    var prefixes = [String]()
    var current: UnsafeMutablePointer<ifaddrs>? = first
    while let item = current {
      current = item.pointee.ifa_next
      guard let address = item.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET),
            String(cString: item.pointee.ifa_name).hasPrefix("en") else { continue }
      var buffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
      if getnameinfo(address, socklen_t(address.pointee.sa_len), &buffer, socklen_t(NI_MAXHOST), nil, 0, NI_NUMERICHOST) == 0 {
        prefixes.append(String(cString: buffer).split(separator: ".").prefix(3).joined(separator: ".") + ".")
      }
    }
    resolve(prefixes)
  }

  private let stateLock = NSLock()
  private var sessionPolicies: [ObjectIdentifier: TLSPolicy] = [:]
  private var sockets: [String: URLSessionWebSocketTask] = [:]
  private var socketContexts: [ObjectIdentifier: SocketContext] = [:]

  override static func requiresMainQueueSetup() -> Bool { false }
  override func supportedEvents() -> [String] { [Self.eventName] }

  @objc(postJson:resolver:rejecter:)
  func postJson(
    _ options: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    do {
      let endpoint = try normalizedEndpoint(try required(options, "endpoint"))
      let path = try normalizedPath(try required(options, "path"))
      let body = try rawString(options, "body")
      let policy = try tlsPolicy(options, endpoint: endpoint)
      guard let url = joinedURL(endpoint: endpoint, path: path) else {
        throw GatewayError.invalid("HTTPS 请求地址无效。")
      }

      var request = URLRequest(url: url)
      request.httpMethod = "POST"
      request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
      request.httpBody = Data(body.utf8)

      let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
      setPolicy(policy, for: session)
      let task = session.dataTask(with: request) { [weak self, weak session] data, response, error in
        if let session {
          self?.removePolicy(for: session)
          session.finishTasksAndInvalidate()
        }
        if let error {
          reject("HTTPS_REQUEST_FAILED", self?.safeError(error) ?? "安全连接失败。", error)
          return
        }
        guard let http = response as? HTTPURLResponse else {
          reject("HTTPS_REQUEST_FAILED", "桌面未返回有效 HTTP 响应。", nil)
          return
        }
        let responseData = data ?? Data()
        guard responseData.count <= Self.maxResponseBytes else {
          reject("HTTPS_RESPONSE_TOO_LARGE", "桌面响应超过大小限制。", nil)
          return
        }
        guard let responseBody = String(data: responseData, encoding: .utf8) else {
          reject("HTTPS_RESPONSE_INVALID", "桌面响应不是有效 UTF-8。", nil)
          return
        }
        resolve(["status": http.statusCode, "body": responseBody])
      }
      task.resume()
    } catch {
      reject("INVALID_TRANSPORT_OPTIONS", safeError(error), error)
    }
  }

  @objc(connectSocket:resolver:rejecter:)
  func connectSocket(
    _ options: NSDictionary,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    do {
      let connectionId = try required(options, "connectionId")
      let endpoint = try normalizedEndpoint(try required(options, "endpoint"))
      let path = try normalizedPath(try required(options, "path"))
      let policy = try tlsPolicy(options, endpoint: endpoint)
      guard let httpsURL = joinedURL(endpoint: endpoint, path: path),
            var components = URLComponents(url: httpsURL, resolvingAgainstBaseURL: false) else {
        throw GatewayError.invalid("WebSocket 地址无效。")
      }
      components.scheme = "wss"
      guard let socketURL = components.url else {
        throw GatewayError.invalid("WebSocket 地址无效。")
      }

      closeSocket(connectionId, code: .goingAway)
      let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
      setPolicy(policy, for: session)
      let socket = session.webSocketTask(with: socketURL)
      socket.maximumMessageSize = 16 * 1024 * 1024
      let pingTimer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
      pingTimer.schedule(deadline: .now() + .seconds(15), repeating: .seconds(15))
      pingTimer.setEventHandler { [weak socket] in
        socket?.sendPing { _ in
          // A failed ping is followed by URLSession receive/delegate failure.
          // Let the shared close path emit exactly one transport event.
        }
      }
      let native = GatewayNativeSession(send: { [weak socket] text, completion in
        guard let socket else { completion(NativeGatewayFailure(code: "remote_client_closed")); return }
        socket.send(.string(text), completionHandler: completion)
      }, binary: { [weak socket] data, completion in
        guard let socket else {completion(NativeGatewayFailure(code: "remote_client_closed"));return}
        socket.send(.data(data), completionHandler: completion)
      }, deliver: { [weak self, weak socket] text in
        guard let self, let socket, self.withStateLock({ self.sockets[connectionId] === socket }) else { return }
        self.emit(connectionId, type: "message", message: text)
      }, failure: { [weak self, weak socket] code in
        guard let self, let socket, self.withStateLock({ self.sockets[connectionId] === socket }) else { return }
        self.closeSocket(connectionId, code: .protocolError)
        self.emit(connectionId, type: "error", failureKind: "protocol", failureCode: code)
      })
      let uploads = GatewayNativeUploads(session: native) { [weak self, weak socket] task, stage, bytes, total in
        guard let self, let socket, self.withStateLock({ self.sockets[connectionId] === socket }),
              let text = try? GatewayNativeCrypto.json(["taskId": task, "stage": stage, "bytes": bytes, "total": total]) else { return }
        self.emit(connectionId, type: "uploadProgress", message: text)
      }

      withStateLock {
        sockets[connectionId] = socket
        socketContexts[ObjectIdentifier(socket)] = SocketContext(
          connectionId: connectionId,
          session: session,
          pingTimer: pingTimer, native: native, uploads: uploads
        )
      }
      pingTimer.resume()
      socket.resume()
      receiveNext(socket, connectionId: connectionId)
      resolve(nil)
    } catch {
      reject("SOCKET_CONNECT_FAILED", safeError(error), error)
    }
  }

  @objc(sendText:text:resolver:rejecter:)
  func sendText(
    _ connectionId: String,
    text: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard let context = nativeContext(connectionId) else { reject("remote_client_closed", "连接已关闭。", nil); return }
    context.native.send(text, encrypted: false, completion: bridge(resolve, reject))
  }



  private func nativeContext(_ id: String) -> SocketContext? {
    withStateLock { guard let socket = sockets[id] else { return nil }; return socketContexts[ObjectIdentifier(socket)] }
  }
  private func bridge(_ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock) -> GatewayNativeSession.Reply {
    { result in switch result { case .success(let value): resolve(value); case .failure(let error): let code = (error as? NativeGatewayFailure)?.code ?? "remote_transport_error"; reject(code, code, nil) } }
  }
  @objc(installSession:sessionId:sendKey:receiveKey:resolver:rejecter:)
  func installSession(_ id: String, sessionId: String, sendKey: String, receiveKey: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let context = nativeContext(id) else { reject("remote_client_closed", "连接已关闭。", nil); return }
    context.native.install(id: sessionId, send: sendKey, receive: receiveKey, completion: bridge(resolve, reject))
  }
  @objc(enableSessionTransfers:resolver:rejecter:)
  func enableSessionTransfers(_ id: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let context = nativeContext(id) else { reject("remote_client_closed", "连接已关闭。", nil); return }
    context.native.adaptive(bridge(resolve, reject))
  }
  @objc(sendPayload:payload:resolver:rejecter:)
  func sendPayload(_ id: String, payload: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let context = nativeContext(id) else { reject("remote_client_closed", "连接已关闭。", nil); return }
    context.native.send(payload, completion: bridge(resolve, reject))
  }
  @objc(registerImage:path:name:type:resolver:rejecter:)
  func registerImage(_ id: String, path: String, name: String, type: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let context = nativeContext(id) else { reject("remote_client_closed", "连接已关闭。", nil); return }
    context.uploads.register(path: path, name: name, type: type, completion: bridge(resolve, reject))
  }
  @objc(uploadImage:handle:task:wrapped:resolver:rejecter:)
  func uploadImage(_ id: String, handle: String, task: String, wrapped: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard let context = nativeContext(id) else { reject("remote_client_closed", "连接已关闭。", nil); return }
    context.uploads.upload(handle: handle, task: task, wrapped: wrapped, completion: bridge(resolve, reject))
  }
  @objc(cancelImage:task:resolver:rejecter:)
  func cancelImage(_ id: String, task: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { nativeContext(id)?.uploads.cancel(task); resolve(nil) }
  @objc(releaseImage:handle:resolver:rejecter:)
  func releaseImage(_ id: String, handle: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) { nativeContext(id)?.uploads.release(handle); resolve(nil) }


  @objc(socketState:resolver:rejecter:)
  func socketState(_ connectionId: String, resolver resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    let connected = withStateLock {
      guard let socket = sockets[connectionId] else { return false }
      return socket.state == .running && socket.closeCode == .invalid
    }
    var result: [String: Any] = ["connected": connected, "queuedBytes": 0]
    #if canImport(IrohLib)
    if let tunnel = withStateLock({ tunnels[connectionId] }) { result["path"] = tunnel.path() }
    #endif
    resolve(result)
  }


  @objc(disconnect:resolver:rejecter:)
  func disconnect(
    _ connectionId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    closeSocket(connectionId, code: .normalClosure)
    resolve(nil)
  }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    handleChallenge(session: session, challenge: challenge, completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    handleChallenge(session: session, challenge: challenge, completionHandler: completionHandler)
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didOpenWithProtocol protocol: String?
  ) {
    guard let context = withStateLock({ socketContexts[ObjectIdentifier(webSocketTask)] }) else { return }
    emit(context.connectionId, type: "connected")
  }

  func urlSession(
    _ session: URLSession,
    webSocketTask: URLSessionWebSocketTask,
    didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
    reason: Data?
  ) {
    guard let context = removeSocket(webSocketTask) else { return }
    context.pingTimer.cancel()

    context.uploads.close()
    context.native.close()
    context.session.finishTasksAndInvalidate()
    removePolicy(for: context.session)
    emit(context.connectionId, type: "disconnected", closeCode: closeCode.rawValue,
      closeReason: String(data: reason ?? Data(), encoding: .utf8))
  }

  private func receiveNext(_ socket: URLSessionWebSocketTask, connectionId: String) {
    socket.receive { [weak self, weak socket] result in
      guard let self, let socket else { return }
      switch result {
      case .success(let message):
        switch message {
        case .string(let text):
          guard self.withStateLock({ self.sockets[connectionId] === socket }) else { return }
          self.nativeContext(connectionId)?.native.receive(text)
          self.receiveNext(socket, connectionId: connectionId)
        case .data:
          socket.cancel(with: .unsupportedData, reason: nil)
          self.emit(connectionId, type: "error", failureKind: "binary_frame")
        @unknown default:
          socket.cancel(with: .unsupportedData, reason: nil)
          self.emit(connectionId, type: "error", failureKind: "protocol")
        }
      case .failure(let error):
        if let context = self.removeSocket(socket) {
          context.pingTimer.cancel()

          context.uploads.close()
          context.native.close()
          context.session.invalidateAndCancel()
          self.removePolicy(for: context.session)
          if socket.closeCode != .invalid {
            self.emit(connectionId, type: "disconnected", closeCode: socket.closeCode.rawValue,
              closeReason: socket.closeReason.flatMap { String(data: $0, encoding: .utf8) })
          } else {
            self.emit(connectionId, type: "error", failureKind: self.socketFailureKind(error))
          }
        }
      }
    }
  }

  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    // Remote endpoints are identity-bound. Never forward pairing proofs via redirects.
    completionHandler(nil)
  }


  private func handleChallenge(
    session: URLSession,
    challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    guard let policy = withStateLock({ sessionPolicies[ObjectIdentifier(session)] }) else {
      completionHandler(.cancelAuthenticationChallenge, nil)
      return
    }
    switch policy {
    case .system:
      completionHandler(.performDefaultHandling, nil)
    case .pinned(let fingerprint, let host):
      guard let trust = challenge.protectionSpace.serverTrust,
            challenge.protectionSpace.host.caseInsensitiveCompare(host) == .orderedSame,
            pinnedTrustMatches(trust, fingerprint: fingerprint, host: host) else {
        completionHandler(.cancelAuthenticationChallenge, nil)
        return
      }
      completionHandler(.useCredential, URLCredential(trust: trust))
    }
  }

  private func pinnedTrustMatches(_ trust: SecTrust, fingerprint: String, host: String) -> Bool {
    guard let certificate = SecTrustGetCertificateAtIndex(trust, 0) else { return false }
    let certificateData = SecCertificateCopyData(certificate) as Data
    guard sha256(certificateData) == fingerprint else { return false }

    // Trust only the pinned leaf while still enforcing its validity period and
    // the SSL hostname policy. This supports Desktop self-signed certificates
    // without accepting any other untrusted certificate.
    SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString))
    SecTrustSetAnchorCertificates(trust, [certificate] as CFArray)
    SecTrustSetAnchorCertificatesOnly(trust, true)
    return SecTrustEvaluateWithError(trust, nil)
  }

  private func tlsPolicy(_ options: NSDictionary, endpoint: URL) throws -> TLSPolicy {
    switch try required(options, "tlsMode") {
    case "system":
      return .system
    case "pinned":
      guard let host = endpoint.host else { throw GatewayError.invalid("桌面端地址缺少主机名。") }
      return .pinned(
        fingerprint: try normalizedFingerprint(try required(options, "certificateFingerprint")),
        host: host
      )
    default:
      throw GatewayError.invalid("tlsMode 必须是 pinned 或 system。")
    }
  }

  private func normalizedEndpoint(_ input: String) throws -> URL {
    guard let components = URLComponents(string: input),
          components.scheme?.lowercased() == "https",
          components.host != nil,
          components.user == nil,
          components.password == nil,
          components.query == nil,
          components.fragment == nil,
          let url = components.url else {
      throw GatewayError.invalid("桌面端地址必须是无凭据、查询或片段的 HTTPS 地址。")
    }
    return url
  }

  private func normalizedPath(_ path: String) throws -> String {
    let segments = path.split(separator: "/", omittingEmptySubsequences: false)
    guard path.hasPrefix("/"),
          !path.hasPrefix("//"),
          !path.contains("?"),
          !path.contains("#"),
          !segments.contains(where: { $0 == ".." }) else {
      throw GatewayError.invalid("请求路径无效。")
    }
    return path
  }

  private func joinedURL(endpoint: URL, path: String) -> URL? {
    guard var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false) else { return nil }
    let basePath = components.percentEncodedPath.hasSuffix("/")
      ? String(components.percentEncodedPath.dropLast())
      : components.percentEncodedPath
    components.percentEncodedPath = basePath + path
    components.query = nil
    components.fragment = nil
    return components.url
  }

  private func closeSocket(_ connectionId: String, code: URLSessionWebSocketTask.CloseCode) {
    let record: (URLSessionWebSocketTask, SocketContext)? = withStateLock {
      guard let socket = sockets.removeValue(forKey: connectionId),
            let context = socketContexts.removeValue(forKey: ObjectIdentifier(socket)) else { return nil }
      return (socket, context)
    }
    guard let (socket, context) = record else { return }
    context.uploads.close()
    context.native.close()
    context.pingTimer.cancel()
    socket.cancel(with: code, reason: nil)
    context.session.invalidateAndCancel()
    removePolicy(for: context.session)
  }

  private func removeSocket(_ socket: URLSessionWebSocketTask) -> SocketContext? {
    withStateLock {
      guard let context = socketContexts.removeValue(forKey: ObjectIdentifier(socket)) else { return nil }
      if sockets[context.connectionId] === socket {
        sockets.removeValue(forKey: context.connectionId)
      }
      return context
    }
  }

  private func setPolicy(_ policy: TLSPolicy, for session: URLSession) {
    withStateLock { sessionPolicies[ObjectIdentifier(session)] = policy }
  }

  private func removePolicy(for session: URLSession) {
    withStateLock { sessionPolicies.removeValue(forKey: ObjectIdentifier(session)) }
  }

  private func withStateLock<T>(_ action: () -> T) -> T {
    stateLock.lock()
    defer { stateLock.unlock() }
    return action()
  }

  private func sha256(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02X", $0) }.joined()
  }

  private func required(_ map: NSDictionary, _ key: String) throws -> String {
    guard let value = map[key] as? String,
          !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw GatewayError.invalid("缺少字段：\(key)")
    }
    return value.trimmingCharacters(in: .whitespacesAndNewlines)
  }

  private func rawString(_ map: NSDictionary, _ key: String) throws -> String {
    guard let value = map[key] as? String else {
      throw GatewayError.invalid("缺少字段：\(key)")
    }
    return value
  }

  private func normalizedFingerprint(_ input: String) throws -> String {
    let hex = input.filter { $0.isHexDigit }.uppercased()
    guard hex.range(of: "^[A-F0-9]{64}$", options: .regularExpression) != nil else {
      throw GatewayError.invalid("证书指纹必须是 SHA-256 十六进制值。")
    }
    return hex
  }

  private func safeError(_ error: Error) -> String {
    String(error.localizedDescription.prefix(300))
  }

  private func socketFailureKind(_ error: Error) -> String {
    let native = error as NSError
    guard native.domain == NSURLErrorDomain else { return "transport" }
    switch native.code {
    case NSURLErrorTimedOut: return "timeout"
    case NSURLErrorCancelled: return "cancelled"
    case NSURLErrorSecureConnectionFailed, NSURLErrorServerCertificateHasBadDate,
      NSURLErrorServerCertificateUntrusted, NSURLErrorServerCertificateHasUnknownRoot,
      NSURLErrorServerCertificateNotYetValid, NSURLErrorClientCertificateRejected,
      NSURLErrorClientCertificateRequired: return "tls"
    default: return "network_io"
    }
  }

  private static let safeCloseReasons: Set<String> = [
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
  ]


  private func emit(
    _ connectionId: String, type: String, message: String? = nil,
    closeCode: Int? = nil, closeReason: String? = nil, failureKind: String? = nil, failureCode: String? = nil
  ) {
    var body: [String: Any] = ["connectionId": connectionId, "type": type]
    if let message { body["message"] = message }

    if let closeCode, (1000...4999).contains(closeCode) { body["closeCode"] = closeCode }
    if let closeReason {
      body["closeReason"] = Self.safeCloseReasons.contains(closeReason) ? closeReason : "other"
    }
    if let failureKind { body["failureKind"] = failureKind }

    if let failureCode, failureCode.range(of: "^remote_[a-z0-9_]+$", options: .regularExpression) != nil { body["failureCode"] = failureCode }
    sendEvent(withName: Self.eventName, body: body)
  }

  private enum GatewayError: LocalizedError {
    case invalid(String)
    var errorDescription: String? {
      if case .invalid(let text) = self { return text }
      return nil
    }
  }

  private static let eventName = "AnywhereGatewayEvent"
  private static let maxResponseBytes = 512 * 1024
}
