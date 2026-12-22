import UIKit
import WebKit

/// The whole screen is the web app from the bundle (see WebFiles.swift); what
/// a web page cannot do on the iPhone goes through the bridge (Bridge.swift).
final class MapViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var web: WKWebView!
    private let files = WebFiles()
    private let bridge = Bridge()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "LaunchBackground")

        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(files, forURLScheme: WebFiles.scheme)
        bridge.install(in: config.userContentController)

        web = WKWebView(frame: view.bounds, configuration: config)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsLinkPreview = false
        web.isOpaque = false                       // no white flash before the page has drawn
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never   // the page handles the notch itself
        bridge.web = web
        view.addSubview(web)
        start()
    }

    private func start() {
        var query = ""
        #if DEBUG
        if let q = ProcessInfo.processInfo.environment["BIM_QUERY"] { query = "?" + q }
        #endif
        web.load(URLRequest(url: URL(string: WebFiles.home + query)!))
    }

    // MARK: links

    /// Only the app itself opens in here; every other address opens in the browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url, let scheme = url.scheme else { return decisionHandler(.cancel) }
        if scheme == WebFiles.scheme || scheme == "about" || scheme == "blob" { return decisionHandler(.allow) }
        decisionHandler(.cancel)
        openOutside(url)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = action.request.url { openOutside(url) }
        return nil
    }

    private func openOutside(_ url: URL) {
        guard ["https", "http", "mailto"].contains(url.scheme ?? "") else { return }
        UIApplication.shared.open(url)
    }

    // MARK: life of the page

    /// iOS may drop the page of an app in the background to free memory.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { start() }

    #if DEBUG
    /// The check on the build machine: runs ios/selfcheck.js in the page and leaves its answer in Documents.
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard let js = ProcessInfo.processInfo.environment["BIM_CHECK"] else { return }
        webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { result in
            let text: String
            switch result {
            case .success(let value): text = value as? String ?? "null"
            case .failure(let error): text = "{\"failed\":\"\(String(describing: error).replacingOccurrences(of: "\"", with: "'").replacingOccurrences(of: "\n", with: " "))\"}"
            }
            let dir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            try? text.write(to: dir.appendingPathComponent("check.json"), atomically: true, encoding: .utf8)
        }
    }
    #endif
}
