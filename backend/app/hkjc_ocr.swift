import Foundation
import Vision
import CoreGraphics
import ImageIO

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: hkjc_ocr <image_path>\n", stderr)
    exit(1)
}

let imagePath = CommandLine.arguments[1]
let url = URL(fileURLWithPath: imagePath)

guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
      let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
    fputs("Failed to load image: \(imagePath)\n", stderr)
    exit(1)
}

let width = cgImage.width
let height = cgImage.height

// 1. Run Apple Neural Engine Vision OCR (Traditional Chinese + English)
var ocrItems: [[String: Any]] = []
let request = VNRecognizeTextRequest { req, _ in
    guard let obs = req.results as? [VNRecognizedTextObservation] else { return }
    for o in obs {
        guard let top = o.topCandidates(1).first else { continue }
        let box = o.boundingBox
        // Convert bottom-left Vision coords to top-left normalized coords [0..1]
        let x = Double(box.minX)
        let y = Double(1.0 - box.maxY)
        let w = Double(box.width)
        let h = Double(box.height)
        ocrItems.append([
            "text": top.string,
            "x": (x * 10000).rounded() / 10000,
            "y": (y * 10000).rounded() / 10000,
            "w": (w * 10000).rounded() / 10000,
            "h": (h * 10000).rounded() / 10000
        ])
    }
}
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hant", "en-US"]
request.usesLanguageCorrection = false

let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
try? handler.perform([request])

// 2. Sample RGBA pixels into a 100x200 red & green intensity grid for exact mark detection
// (red ✓, green ✓, crossed-out green ✓, red horizontal push line ——)
let gridCols = 100
let gridRows = 200
var redGrid = Array(repeating: Array(repeating: 0, count: gridCols), count: gridRows)
var greenGrid = Array(repeating: Array(repeating: 0, count: gridCols), count: gridRows)

let bytesPerPixel = 4
let bytesPerRow = width * bytesPerPixel
var rawBytes = [UInt8](repeating: 0, count: height * bytesPerRow)
let colorSpace = CGColorSpaceCreateDeviceRGB()
if let ctx = CGContext(
    data: &rawBytes,
    width: width,
    height: height,
    bitsPerComponent: 8,
    bytesPerRow: bytesPerRow,
    space: colorSpace,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
) {
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
    let stepY = max(1, height / 600)
    let stepX = max(1, width / 300)
    var py = 0
    while py < height {
        let gr = min(gridRows - 1, (py * gridRows) / height)
        var px = 0
        while px < width {
            let offset = py * bytesPerRow + px * 4
            let r = Int(rawBytes[offset])
            let g = Int(rawBytes[offset + 1])
            let b = Int(rawBytes[offset + 2])
            // Strong red pen stroke (excluding pink clock icon by requiring high saturation)
            if r > 165 && g < 85 && b < 85 && (r - g) > 100 {
                let gc = min(gridCols - 1, (px * gridCols) / width)
                redGrid[gr][gc] += 1
            } else if g > 135 && r < 70 && b < 110 && (g - r) > 85 {
                let gc = min(gridCols - 1, (px * gridCols) / width)
                greenGrid[gr][gc] += 1
            }
            px += stepX
        }
        py += stepY
    }
}

let output: [String: Any] = [
    "width": width,
    "height": height,
    "texts": ocrItems,
    "red_grid": redGrid,
    "green_grid": greenGrid
]

if let jsonData = try? JSONSerialization.data(withJSONObject: output, options: []),
   let jsonStr = String(data: jsonData, encoding: .utf8) {
    print(jsonStr)
}
