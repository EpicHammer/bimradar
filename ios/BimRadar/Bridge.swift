import CoreLocation
import UIKit
import UserNotifications
import WebKit

/// What the page asks the iPhone for: location, reminders, a tick under the
/// finger, light or dark. bridge.js is the other end, in the page.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply, CLLocationManagerDelegate, UNUserNotificationCenterDelegate {
    weak var web: WKWebView?
    private let location = CLLocationManager()
    private let tick = UIImpactFeedbackGenerator(style: .light)
    private var locating = false

    func install(in content: WKUserContentController) {
        let js = try! String(contentsOf: Bundle.main.url(forResource: "bridge", withExtension: "js")!, encoding: .utf8)
        content.addUserScript(WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        content.addScriptMessageHandler(self, contentWorld: .page, name: "bim")
        location.delegate = self
        UNUserNotificationCenter.current().delegate = self
    }

    func userContentController(_ content: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == WebFiles.scheme,
              let ask = message.body as? [String: Any], let what = ask["do"] as? String else { return reply(nil, "not understood") }
        switch what {
        case "locate":                             // start or stop sending positions to the page
            locating = ask["on"] as? Bool ?? false
            if locating { startLocating(precise: ask["precise"] as? Bool ?? false) } else { location.stopUpdatingLocation() }
            reply(true, nil)
        case "locationState":
            reply(state, nil)
        case "remind":
            remind(ask, reply)
        case "reminders":
            UNUserNotificationCenter.current().getPendingNotificationRequests { list in
                let left = list.map { r -> [String: Any] in
                    ["id": r.identifier, "title": r.content.title, "body": r.content.body, "at": r.content.userInfo["at"] as? Double ?? 0]
                }
                DispatchQueue.main.async { reply(left, nil) }
            }
        case "forget":
            guard let id = ask["id"] as? String else { return reply(nil, "not understood") }
            UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
            reply(true, nil)
        case "tick":
            tick.impactOccurred()
            reply(true, nil)
        case "look":                               // status bar and keyboard follow the look chosen in the app
            let look = ask["value"] as? String
            web?.window?.overrideUserInterfaceStyle = look == "dark" ? .dark : look == "light" ? .light : .unspecified
            reply(true, nil)
        case "phoneLook":                          // the phone's own setting, also while the app has another look
            reply(web?.window?.windowScene?.traitCollection.userInterfaceStyle == .dark ? "dark" : "light", nil)
        case "share":                              // the iPhone's own share sheet
            guard let text = ask["text"] as? String, let page = web?.window?.rootViewController else { return reply(nil, "not understood") }
            let sheet = UIActivityViewController(activityItems: [text], applicationActivities: nil)
            sheet.popoverPresentationController?.sourceView = web
            sheet.popoverPresentationController?.sourceRect = CGRect(x: web?.bounds.midX ?? 0, y: web?.bounds.midY ?? 0, width: 0, height: 0)
            page.present(sheet, animated: true)
            reply(true, nil)
        default:
            reply(nil, "not understood")
        }
    }

    // MARK: location

    private var state: String {
        switch location.authorizationStatus {
        case .authorizedAlways, .authorizedWhenInUse: return "granted"
        case .denied, .restricted: return "denied"
        default: return "prompt"
        }
    }

    private func startLocating(precise: Bool) {
        location.desiredAccuracy = precise ? kCLLocationAccuracyBest : kCLLocationAccuracyHundredMeters
        location.distanceFilter = precise ? 3 : kCLDistanceFilterNone
        switch state {
        case "granted": location.startUpdatingLocation()
        case "prompt": location.requestWhenInUseAuthorization()          // goes on in the callback below
        default: tellPage("__bimLocation(null, 1)")
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard locating else { return }
        if state == "granted" { manager.startUpdatingLocation() }
        if state == "denied" { tellPage("__bimLocation(null, 1)") }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations list: [CLLocation]) {
        guard locating, let p = list.last, p.horizontalAccuracy >= 0 else { return }
        tellPage("__bimLocation({latitude:\(p.coordinate.latitude),longitude:\(p.coordinate.longitude),accuracy:\(p.horizontalAccuracy)}, 0, \(p.timestamp.timeIntervalSince1970 * 1000))")
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if (error as? CLError)?.code == .locationUnknown { return }      // it keeps trying by itself
        tellPage("__bimLocation(null, 2)")
    }

    private func tellPage(_ js: String) { web?.evaluateJavaScript(js, completionHandler: nil) }

    // MARK: reminders

    /// One notification at a given moment. It needs no server and rings without
    /// a connection, but does not learn of a delay that comes up later.
    private func remind(_ ask: [String: Any], _ reply: @escaping (Any?, String?) -> Void) {
        guard let id = ask["id"] as? String, let at = ask["at"] as? Double,
              let title = ask["title"] as? String, let body = ask["body"] as? String else { return reply(nil, "not understood") }
        var options: UNAuthorizationOptions = [.alert, .sound]
        #if DEBUG
        if ProcessInfo.processInfo.environment["BIM_CHECK"] != nil { options.insert(.provisional) }   // no question on the build machine
        #endif
        let center = UNUserNotificationCenter.current()
        center.requestAuthorization(options: options) { granted, _ in
            guard granted else { return DispatchQueue.main.async { reply("denied", nil) } }
            let note = UNMutableNotificationContent()
            note.title = title
            note.body = body
            note.sound = .default
            note.userInfo = ["at": at]                // for the list of reminders in the app
            note.interruptionLevel = .active
            let wait = max(1, at / 1000 - Date().timeIntervalSince1970)
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: wait, repeats: false)
            center.add(UNNotificationRequest(identifier: id, content: note, trigger: trigger)) { error in
                DispatchQueue.main.async { if let error { reply(nil, error.localizedDescription) } else { reply("set", nil) } }
            }
        }
    }

    /// Shown while the app is open, too.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }
}
