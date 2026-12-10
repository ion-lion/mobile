import Foundation
import XCTest
import XCUIAutomation

final class Recorder: XCTestCase {
    func emit(_ row: [String: Any]) throws {
        let json = try JSONSerialization.data(withJSONObject: row, options: [.sortedKeys])
        print("SEED_VO " + String(decoding: json, as: UTF8.self))
    }
    @MainActor func testWalk() throws {
        continueAfterFailure = false
        let env = ProcessInfo.processInfo.environment
        let seed = XCUIApplication(bundleIdentifier: "media.hyper.seed")
        let vo = XCUIDevice.shared.voiceOverService
        let enabled = vo.isEnabled
        defer { if !enabled && vo.isEnabled { do { try vo.disable() } catch { XCTFail("Restore VoiceOver: \(error)") } } }
        seed.activate()
        XCTAssertTrue(seed.wait(for: .runningForeground, timeout: 15))
        // Explicit opt-in only. Never pass launch arguments or relaunch Seed.
        if let url = env["EXACT_LAUNCH_URL"], !url.isEmpty {
            let inputs = seed.descendants(matching: .any).matching(NSPredicate(format: "elementType IN %@", [XCUIElement.ElementType.textField.rawValue, XCUIElement.ElementType.searchField.rawValue]))
            let open = seed.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Open site")).firstMatch
            if open.exists && open.isHittable { open.tap() }
            let named = inputs.matching(NSPredicate(format: "label CONTAINS[c] 'site' OR placeholderValue CONTAINS[c] 'site' OR placeholderValue CONTAINS[c] 'URL' OR label CONTAINS[c] 'address'")).firstMatch
            let field = named.exists ? named : inputs.firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 8), "Open site field unavailable")
            XCTAssertTrue(named.exists || inputs.count == 1, "Ambiguous input")
            field.tap()
            if let value = field.value as? String, !value.isEmpty, value != field.placeholderValue {
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: value.count))
            }
            field.typeText(url + "\n")
            Thread.sleep(forTimeInterval: 2)
        }
        if !enabled { try vo.enable() }
        var history = [String]()
        let cap = min(1200, max(1, Int(env["EXACT_STEPS"] ?? "") ?? 320))
        try emit(["event":"start", "mode":env["EXACT_LAUNCH_URL", default: ""].isEmpty ? "activate" : "field", "cap":cap])
        var silent = 0
        for i in 0..<cap {
            let op = i == 0 ? "currentSpeech" : "moveForward"
            do {
                let speech = try (i == 0 ? vo.currentSpeech() : vo.moveForward()).utterance
                try emit(["event":"speech", "step":i, "op":op, "utterance":speech])
                let fields = speech.lowercased().components(separatedBy: CharacterSet.letters.inverted).filter { !$0.isEmpty }
                if speech.lowercased() == env["FOCUS_LABEL"]! {
                    let pt = seed.coordinate(withNormalizedOffset: CGVector(dx:0.12,dy:0.13))
                    try emit(["event":"doubleTapAwayFromLink", "focus":speech, "x":pt.screenPoint.x,"y":pt.screenPoint.y]);pt.doubleTap()
                    Thread.sleep(forTimeInterval:3); let arrived = seed.descendants(matching:.any)["unsupported-type-0"].firstMatch.exists; let focusAfter = (try? vo.currentSpeech().utterance) ?? "(none)"; try emit(["event":"after", "focus":focusAfter, "tree":seed.debugDescription])
                    try emit(["event":"destination", "arrived":arrived]);XCTAssertTrue(arrived);return
                }
                history.append(speech)
                silent = 0
                // Three identical adjacent phrases alone are weak evidence. Require
                // six for a stuck focus, or three full repeats of a multi-item cycle.
                for p in 1...max(1, history.count / 3) {
                    let copies = p == 1 ? 6 : 3
                    if history.count < p * copies { continue }
                    let tail = Array(history.suffix(p * copies))
                    if (p..<tail.count).allSatisfy({ tail[$0] == tail[$0-p] }) {
                        try emit(["event":"stop", "reason":"repeatedSpeechCycle", "step":i, "period":p]); return
                    }
                }
            } catch {
                let e = error as NSError
                try emit(["event":"error", "step":i, "op":op, "domain":e.domain, "code":e.code, "message":e.localizedDescription])
                guard e.domain == XCUIVoiceOverService.Error.errorDomain && e.code == XCUIVoiceOverService.Error.Code.noSpeech.rawValue else { throw error }
                silent += 1
                if silent >= 3 {
                    try emit(["event":"stop", "reason":"repeatedNoSpeech", "step":i]); XCTAssertFalse(history.isEmpty, "No VoiceOver transcript"); return
                }
                Thread.sleep(forTimeInterval: 0.35)
            }
        }
        try emit(["event":"stop", "reason":"stepCap", "steps":cap]); XCTFail("Traversal truncated at step cap")
    }
}
