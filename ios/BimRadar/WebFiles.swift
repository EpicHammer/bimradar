import Foundation
import UniformTypeIdentifiers
import WebKit

/// Answers every request the page makes to its own address, bimradar://app/…
/// Files come from the "web" folder in the app; /api/ and /push/ are passed on
/// to our server. To the page both look like its own site, as in the browser.
final class WebFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "bimradar"
    static let home = "bimradar://app/index.html"
    private static let server = "https://bimradar.at"

    private let root = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true).standardizedFileURL
    private var running: [ObjectIdentifier: URLSessionDataTask] = [:]      // main thread only
    private let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral                          // no cookies, nothing kept on disk
        c.requestCachePolicy = .reloadIgnoringLocalCacheData
        c.timeoutIntervalForRequest = 30
        return URLSession(configuration: c)
    }()

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        if url.path.hasPrefix("/api/") || url.path.hasPrefix("/push/") { forward(task, url) } else { serve(task, url) }
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        running.removeValue(forKey: ObjectIdentifier(task))?.cancel()
    }

    private func serve(_ task: WKURLSchemeTask, _ url: URL) {
        let name = url.path == "/" || url.path.isEmpty ? "index.html" : String(url.path.dropFirst())
        let file = root.appendingPathComponent(name).standardizedFileURL
        guard file.path.hasPrefix(root.path + "/"), let data = try? Data(contentsOf: file) else {
            return answer(task, url, 404, ["Content-Type": "text/plain"], Data())
        }
        answer(task, url, 200, ["Content-Type": Self.type(of: file), "Cache-Control": "no-cache"], data)
    }

    private static func type(of file: URL) -> String {
        switch file.pathExtension {
        case "html": return "text/html; charset=utf-8"
        case "js": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        default: return UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        }
    }

    private func forward(_ task: WKURLSchemeTask, _ url: URL) {
        var parts = URLComponents(string: Self.server)!
        parts.percentEncodedPath = url.path(percentEncoded: true)
        parts.percentEncodedQuery = url.query(percentEncoded: true)
        guard let target = parts.url else { return task.didFailWithError(URLError(.badURL)) }
        var request = URLRequest(url: target)
        request.httpMethod = task.request.httpMethod
        request.httpBody = task.request.httpBody
        if let type = task.request.value(forHTTPHeaderField: "Content-Type") { request.setValue(type, forHTTPHeaderField: "Content-Type") }

        let key = ObjectIdentifier(task)
        let load = session.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                // the page gave up on it meanwhile: answering now would be an exception
                guard let self, self.running.removeValue(forKey: key) != nil else { return }
                guard let http = response as? HTTPURLResponse else {
                    return task.didFailWithError(error ?? URLError(.badServerResponse))
                }
                let type = http.value(forHTTPHeaderField: "Content-Type") ?? "application/octet-stream"
                self.answer(task, url, http.statusCode, ["Content-Type": type, "Cache-Control": "no-store"], data ?? Data())
            }
        }
        running[key] = load
        load.resume()
    }

    private func answer(_ task: WKURLSchemeTask, _ url: URL, _ status: Int, _ headers: [String: String], _ data: Data) {
        var headers = headers
        headers["Content-Length"] = String(data.count)
        task.didReceive(HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!)
        task.didReceive(data)
        task.didFinish()
    }
}
