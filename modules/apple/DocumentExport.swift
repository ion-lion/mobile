import Foundation
#if os(iOS)
import UIKit
#endif

final class DocumentExport: ExactModule {
    override func later(_ request: [String: Any], reply: ExactReply) {
        if AppDiagnostics.handle(request, reply: reply) { return }
        guard request["op"] as? String == "shareDocumentFolder" else {
            reply.send(["status": "failed", "error": "Unsupported document export operation."])
            return
        }
        #if os(iOS)
        guard let id = request["id"] as? String, Self.isSafeComponent(id),
              let folder = request["folder"] as? String, Self.isSafeComponent(folder) else {
            reply.send(["status": "failed", "error": "Invalid document export folder."])
            return
        }
        guard let directory = Self.exportDirectory(in: context.temporary, id: id, folder: folder) else {
            reply.send(["status": "failed", "error": "The staged document export folder is unavailable."])
            return
        }
        DispatchQueue.main.async { [context] in
            Self.share(directory, from: context.sessionView as? UIView, reply: reply)
        }
        #else
        reply.send(["status": "failed", "error": "Folder sharing is only available on iOS."])
        #endif
    }

    #if os(iOS)
    private static func isSafeComponent(_ value: String) -> Bool {
        !value.isEmpty && value != "." && value != ".." && value.utf8.count <= 255 &&
            value.unicodeScalars.allSatisfy {
                $0 != "/" && $0 != "\\" && $0 != ":" && $0.properties.generalCategory != .control
            }
    }

    private static func exportDirectory(in temporary: URL, id: String, folder: String) -> URL? {
        var directory = temporary
        // Check each component below Exact's trusted temporary root without following symlinks.
        for component in ["document-export", id, folder] {
            directory = directory.appendingPathComponent(component, isDirectory: true)
            guard let attributes = try? FileManager.default.attributesOfItem(atPath: directory.path),
                  attributes[.type] as? FileAttributeType == .typeDirectory else { return nil }
        }
        return directory
    }

    @MainActor
    private static func share(_ directory: URL, from sessionView: UIView?, reply: ExactReply) {
        guard let window = sessionView?.window, !window.isHidden,
              window.windowScene?.activationState == .foregroundActive,
              let presenter = presenter(in: window), let anchor = presenter.viewIfLoaded,
              anchor.window === window, !anchor.bounds.isEmpty else {
            reply.send(["status": "canceled", "error": ""])
            return
        }

        let sheet = UIActivityViewController(activityItems: [directory], applicationActivities: nil)
        sheet.popoverPresentationController?.sourceView = anchor
        sheet.popoverPresentationController?.sourceRect = CGRect(
            x: anchor.bounds.midX, y: anchor.bounds.midY, width: 0, height: 0
        )
        // The caller owns the staged files and may clean up once this reply arrives.
        sheet.completionWithItemsHandler = { _, completed, _, error in
            if let error = error as NSError? {
                if error.domain == NSCocoaErrorDomain && error.code == CocoaError.userCancelled.rawValue {
                    reply.send(["status": "canceled", "error": ""])
                } else {
                    reply.send(["status": "failed", "error": error.localizedDescription])
                }
            } else {
                reply.send(["status": completed ? "shared" : "canceled", "error": ""])
            }
        }
        presenter.present(sheet, animated: true)
    }

    @MainActor
    private static func presenter(in window: UIWindow) -> UIViewController? {
        // Stay in this Exact session's window, including when it has an open modal.
        guard var current = window.rootViewController else { return nil }
        while true {
            guard !current.isBeingPresented, !current.isBeingDismissed, !current.isMovingFromParent,
                  current.transitionCoordinator == nil,
                  !(current is UIActivityViewController), !(current is UIAlertController) else { return nil }
            if let presented = current.presentedViewController {
                current = presented
            } else if let top = (current as? UINavigationController)?.topViewController {
                current = top
            } else if let selected = (current as? UITabBarController)?.selectedViewController {
                current = selected
            } else {
                return current
            }
        }
    }
    #endif
}

let exactModule: ExactModule.Type = DocumentExport.self
