import Foundation
import Network

final class LocalWebServer {
    private var listener: NWListener?
    private let queue = DispatchQueue(label: "com.aistudio.livefyiptv.webserver")
    private let rootDirectory: URL
    private(set) var port: UInt16 = 0

    var baseURL: URL? {
        guard port > 0 else { return nil }
        return URL(string: "http://127.0.0.1:\(port)/WEB/index.html")
    }

    init(rootDirectory: URL) {
        self.rootDirectory = rootDirectory
    }

    func start() throws {
        let parameters = NWParameters.tcp
        let nwListener = try NWListener(using: parameters, on: .any)
        let semaphore = DispatchSemaphore(value: 0)

        nwListener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                if let assignedPort = nwListener.port?.rawValue {
                    self?.port = assignedPort
                }
                semaphore.signal()
            case .failed, .cancelled:
                semaphore.signal()
            default:
                break
            }
        }

        nwListener.newConnectionHandler = { [weak self] connection in
            self?.handleConnection(connection)
        }

        self.listener = nwListener
        nwListener.start(queue: queue)
        _ = semaphore.wait(timeout: .now() + 3.0)
    }

    func stop() {
        listener?.cancel()
        listener = nil
    }

    private func handleConnection(_ connection: NWConnection) {
        connection.start(queue: queue)
        connection.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, _, _ in
            guard let self = self,
                  let data = data,
                  let requestString = String(data: data, encoding: .utf8) else {
                connection.cancel()
                return
            }

            let firstLine = requestString.components(separatedBy: "\r\n").first ?? ""
            let parts = firstLine.split(separator: " ")
            var rawPath = parts.count >= 2 ? String(parts[1]) : "/index.html"
            if let qIndex = rawPath.firstIndex(of: "?") {
                rawPath = String(rawPath[..<qIndex])
            }
            if rawPath == "/" || rawPath.isEmpty {
                rawPath = "/index.html"
            }

            let sanitized = rawPath.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            var fileURL = self.rootDirectory.appendingPathComponent(sanitized).standardizedFileURL
            var isDir: ObjCBool = false
            if FileManager.default.fileExists(atPath: fileURL.path, isDirectory: &isDir), isDir.boolValue {
                fileURL = fileURL.appendingPathComponent("index.html")
            }
            if !fileURL.path.hasPrefix(self.rootDirectory.standardizedFileURL.path) ||
                !FileManager.default.fileExists(atPath: fileURL.path) {
                let webFallback = self.rootDirectory.appendingPathComponent("WEB/index.html")
                fileURL = FileManager.default.fileExists(atPath: webFallback.path)
                    ? webFallback
                    : self.rootDirectory.appendingPathComponent("index.html")
            }

            guard let body = try? Data(contentsOf: fileURL) else {
                let notFound = "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found"
                connection.send(content: notFound.data(using: .utf8), completion: .contentProcessed { _ in
                    connection.cancel()
                })
                return
            }

            let mime = Self.mimeType(for: fileURL.pathExtension.lowercased())
            let header = "HTTP/1.1 200 OK\r\nContent-Type: \(mime)\r\nContent-Length: \(body.count)\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n"
            var responseData = Data(header.utf8)
            responseData.append(body)

            connection.send(content: responseData, completion: .contentProcessed { _ in
                connection.cancel()
            })
        }
    }

    private static func mimeType(for ext: String) -> String {
        switch ext {
        case "html": return "text/html; charset=utf-8"
        case "js": return "application/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "svg": return "image/svg+xml"
        case "webp": return "image/webp"
        default: return "application/octet-stream"
        }
    }
}
