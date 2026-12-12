import Foundation
#if os(iOS)
import UIKit
import UniformTypeIdentifiers
#endif

enum AppDiagnostics {
    static func handle(_ request: [String: Any], reply: ExactReply) -> Bool {
        switch request["op"] as? String {
        case "appDiagnosticMetadata":
            #if os(iOS)
            DispatchQueue.main.async {
                var hardware = utsname()
                uname(&hardware)
                let machine = withUnsafeBytes(of: &hardware.machine) { bytes in
                    String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
                }
                #if targetEnvironment(simulator)
                let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? ""
                #else
                let model = machine
                #endif
                reply.send([
                    "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                    "build": Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "",
                    "phoneModel": model,
                    "iosVersion": UIDevice.current.systemVersion,
                ])
            }
            #else
            reply.send([:])
            #endif
            return true
        case "copyAppDiagnostics":
            #if os(iOS)
            guard let text = request["text"] as? String, !text.isEmpty, text.utf8.count <= 4096 else {
                reply.send(["ok": false])
                return true
            }
            DispatchQueue.main.async {
                UIPasteboard.general.setItems([[UTType.utf8PlainText.identifier: text]], options: [.localOnly: true])
                // UIKit's setter is synchronous and has no error result. Do not read the pasteboard.
                reply.send(["ok": true])
            }
            #else
            reply.send(["ok": false])
            #endif
            return true
        default:
            return false
        }
    }
}
