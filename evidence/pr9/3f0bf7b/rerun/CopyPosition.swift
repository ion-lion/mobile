import Foundation
import Vision

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
try VNImageRequestHandler(url: URL(fileURLWithPath: CommandLine.arguments[1])).perform([request])
// Clipper's dedicated simulator: 1206x2622 at 3x, portrait.
let copies = (request.results ?? []).filter {
    $0.topCandidates(1).first?.string == "Copy" && $0.boundingBox.midY < 0.5
}
guard copies.count == 1 else { fatalError("Expected one visible Copy label in the bottom sheet; found \(copies.count)") }
let box = copies[0].boundingBox
print(Int(402 * box.midX), Int(874 * (1 - box.midY)) - 20)
