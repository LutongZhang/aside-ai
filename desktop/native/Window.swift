import AppKit
import ApplicationServices
import ScreenCaptureKit

func axWindowBounds(_ window: AXUIElement) -> CGRect? {
    guard let p = attr(window, kAXPositionAttribute), let s = attr(window, kAXSizeAttribute),
          CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero, size = CGSize.zero
    guard AXValueGetValue(p as! AXValue, .cgPoint, &point),
          AXValueGetValue(s as! AXValue, .cgSize, &size) else { return nil }
    return CGRect(origin: point, size: size)
}
func windowIdentity(_ app: NSRunningApplication, _ ax: AXUIElement?) throws -> [String: Any] {
    let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
        .filter { ($0[kCGWindowOwnerPID as String] as? Int) == Int(app.processIdentifier) && ($0[kCGWindowLayer as String] as? Int) == 0 }
    let matches = windows.filter { info in
        guard let ax else { return true }
        guard let frame = axWindowBounds(ax), let b = info[kCGWindowBounds as String] as? NSDictionary,
              let cg = CGRect(dictionaryRepresentation: b) else { return false }
        return abs(frame.minX - cg.minX) < 2 && abs(frame.minY - cg.minY) < 2 &&
            abs(frame.width - cg.width) < 2 && abs(frame.height - cg.height) < 2
    }
    // Without AX, never guess between a main window, another document and a popup.
    guard let info = matches.first, matches.count == 1,
          let id = info[kCGWindowNumber as String] as? Int, let started = app.launchDate else {
        try fail("无法确定原应用窗口，请回到需要讨论的窗口后打开助手")
    }
    return ["id": id, "pid": Int(app.processIdentifier), "startedAt": started.timeIntervalSince1970 * 1000]
}
func readableWindow(_ window: AXUIElement) -> (String, Bool, Set<String>) {
    var pending = [window], visited = Set<CFHashCode>(), parts: [String] = [], unique = Set<String>(), length = 0
    var urls = Set<String>()
    let deadline = Date().addingTimeInterval(2)
    // Bound AX traversal so an unresponsive or very large tree cannot stall the assistant.
    while let e = pending.popLast() {
        if !visited.insert(CFHash(e)).inserted { continue }
        if visited.count > 500 || length >= 30000 || Date() > deadline { return (parts.joined(separator: "\n"), true, urls) }
        AXUIElementSetMessagingTimeout(e, 0.2)
        if string(e, kAXSubroleAttribute) == kAXSecureTextFieldSubrole { continue }
        if string(e, kAXRoleAttribute) == "AXWebArea", let source = attr(e, "AXURL"),
           let raw = (source as? URL)?.absoluteString ?? (source as? String),
           let url = URL(string: raw), ["http", "https"].contains(url.scheme ?? "") { urls.insert(raw) }
        let value = string(e, kAXValueAttribute)
        let text = value.isEmpty ? string(e, kAXTitleAttribute) : value
        if !text.isEmpty, unique.insert(text).inserted {
            let remaining = 30000 - length
            parts.append(String(text.prefix(remaining)))
            length += text.count
        }
        pending.append(contentsOf: ((attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []).reversed())
    }
    return (parts.joined(separator: "\n"), length > 30000, urls)
}
extension Assistant {
    func readWindow(_ input: [String: Any]) throws -> [String: Any] {
        guard let identity = input["window"] as? [String: Any], let pid = identity["pid"] as? Int,
              let windowID = identity["id"] as? Int, let started = identity["startedAt"] as? Double,
              let app = NSRunningApplication(processIdentifier: pid_t(pid)), !app.isTerminated,
              app.bundleIdentifier == input["bundleId"] as? String,
              app.bundleIdentifier != "dev.aside.desktop", pid_t(pid) != ownPID,
              app.launchDate.map({ abs($0.timeIntervalSince1970 * 1000 - started) < 1 }) == true else {
            try fail("缺少有效的原窗口身份或原应用已重启，请回到原窗口并用讨论快捷键继续这条讨论")
        }
        guard let info = (CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(windowID)) as? [[String: Any]])?.first,
              info[kCGWindowOwnerPID as String] as? Int == pid,
              info[kCGWindowIsOnscreen as String] as? Bool == true,
              let bounds = info[kCGWindowBounds as String] as? NSDictionary,
              let frame = CGRect(dictionaryRepresentation: bounds) else { try fail("原窗口已关闭或最小化，请回到原窗口后重试") }
        guard AXIsProcessTrusted() else { try fail("读取窗口文字需要辅助功能权限，请在系统设置 → 隐私与安全性 → 辅助功能中允许 Aside") }
        let application = AXUIElementCreateApplication(pid_t(pid))
        AXUIElementSetMessagingTimeout(application, 0.2)
        let matches = ((attr(application, kAXWindowsAttribute) as? [AXUIElement]) ?? []).filter { axWindowBounds($0) == frame }
        guard matches.count == 1, let ax = matches.first else { try fail("无法读取绑定窗口的文字，可调用截图工具核对画面") }
        let (text, truncated, urls) = readableWindow(ax)
        var result = input
        result.removeValue(forKey: "visual")
        result.removeValue(forKey: "url")
        result["document"] = string(ax, kAXTitleAttribute)
        result["page"] = ["text": text, "capturedAt": Date().timeIntervalSince1970 * 1000, "truncated": truncated]
        if urls.count == 1 { result["url"] = urls.first }
        return result
    }
    func captureWindow() throws -> [String: Any] {
        trackApplication()
        guard let pid = lastExternal, let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated,
              pid != ownPID, app.bundleIdentifier != "dev.aside.desktop" else {
            try fail("请先打开需要截图的原窗口，再使用「截图」")
        }
        let application = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(application, 0.2)
        let ax = AXIsProcessTrusted() ? element(attr(application, kAXFocusedWindowAttribute)) : nil
        let identity = try windowIdentity(app, ax)
        let info = (CGWindowListCopyWindowInfo(.optionIncludingWindow, CGWindowID(identity["id"] as? Int ?? 0)) as? [[String: Any]])?.first
        return ["id": UUID().uuidString, "app": app.localizedName ?? app.bundleIdentifier ?? "应用",
                "bundleId": app.bundleIdentifier ?? "", "document": ax.map { string($0, kAXTitleAttribute) } ?? info?[kCGWindowName as String] as? String ?? "",
                "text": "", "label": "原窗口截图", "adapter": "screenshot", "writable": false,
                "capturedAt": Date().timeIntervalSince1970 * 1000, "window": identity]
    }
    @MainActor func visualContext(_ input: [String: Any], _ directory: String) async throws -> [String: Any] {
        guard #available(macOS 14.0, *) else { try fail("窗口截图需要 macOS 14 或更高版本") }
        guard let identity = input["window"] as? [String: Any], let pid = identity["pid"] as? Int,
              let windowID = identity["id"] as? Int, let started = identity["startedAt"] as? Double,
              let app = NSRunningApplication(processIdentifier: pid_t(pid)), !app.isTerminated,
              app.bundleIdentifier == input["bundleId"] as? String,
              app.bundleIdentifier != "dev.aside.desktop", pid_t(pid) != ownPID,
              app.launchDate.map({ abs($0.timeIntervalSince1970 * 1000 - started) < 1 }) == true else {
            try fail("原应用已关闭或重启，请回到原窗口后打开助手")
        }
        guard CGPreflightScreenCaptureAccess() else {
            CGRequestScreenCaptureAccess()
            try fail("读取原窗口截图需要屏幕录制权限：请在系统设置 → 隐私与安全性 → 屏幕与系统音频录制中允许 Aside，然后重启 Aside")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
        guard let window = content.windows.first(where: {
            Int($0.windowID) == windowID && Int($0.owningApplication?.processID ?? 0) == pid
        }), window.isOnScreen, !window.frame.isEmpty else {
            try fail("原窗口已关闭或最小化，请回到原窗口后打开助手")
        }
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let config = SCStreamConfiguration()
        let frame = filter.contentRect
        let scale = CGFloat(filter.pointPixelScale)
        config.width = Int(ceil(frame.width * scale))
        config.height = Int(ceil(frame.height * scale))
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        let path = URL(fileURLWithPath: directory).appendingPathComponent("window.png")
        guard let bytes = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else { try fail("无法生成窗口截图") }
        try bytes.write(to: path, options: .atomic)
        var visual: [String: Any] = [
            "capturedAt": Date().timeIntervalSince1970 * 1000, "images": [path.path],
            "scope": "window", "size": ["width": image.width, "height": image.height],
            "bounds": ["x": frame.minX, "y": frame.minY, "width": frame.width, "height": frame.height]
        ]
        var result = input
        result.removeValue(forKey: "url")
        result.removeValue(forKey: "page")
        result["document"] = window.title ?? ""
        var ax = (input["id"] as? String).flatMap { targets[$0]?.window }
        if ax == nil, AXIsProcessTrusted() {
            let application = AXUIElementCreateApplication(pid_t(pid))
            AXUIElementSetMessagingTimeout(application, 0.2)
            let matches = ((attr(application, kAXWindowsAttribute) as? [AXUIElement]) ?? [])
                .filter { axWindowBounds($0) == window.frame }
            if matches.count == 1 { ax = matches.first }
        }
        if let ax {
            AXUIElementSetMessagingTimeout(ax, 0.2)
            let (text, truncated, urls) = readableWindow(ax)
            if !text.isEmpty { visual["text"] = text }
            if truncated { visual["truncated"] = true }
            if urls.count == 1 { result["url"] = urls.first }
            // Only an actual AX document URL is a file identity; window titles are never paths.
            if let url = URL(string: string(ax, kAXDocumentAttribute)), url.isFileURL,
               FileManager.default.fileExists(atPath: url.path) { visual["filePath"] = url.path }
        }
        // Refresh geometry from the retained selection. After scrolling or a helper
        // restart, an old screen coordinate must not be presented as a new closeup.
        var selectionBounds = input["visual"] == nil ? input["bounds"] as? [String: Double] : nil
        if let target = (input["id"] as? String).flatMap({ targets[$0] }) {
            if let web = target.webArea, let marker = attr(web, "AXSelectedTextMarkerRange"),
               parameter(web, "AXStringForTextMarkerRange", marker) as? String == input["text"] as? String {
                selectionBounds = rectBounds(parameter(web, "AXBoundsForTextMarkerRange", marker))
            } else if let e = target.ax, target.range.length > 0, string(e, kAXValueAttribute) == target.value {
                var range = target.range
                if let r = AXValueCreate(.cfRange, &range) {
                    selectionBounds = rectBounds(parameter(e, kAXBoundsForRangeParameterizedAttribute, r))
                }
            }
        }
        if let bounds = selectionBounds,
           let x = bounds["x"], let y = bounds["y"], let w = bounds["width"], let h = bounds["height"] {
            let crop = CGRect(x: x - frame.minX, y: y - frame.minY, width: w, height: h)
                .insetBy(dx: -24, dy: -24).intersection(CGRect(origin: .zero, size: frame.size))
            let pixels = CGRect(x: crop.minX * scale, y: crop.minY * scale, width: crop.width * scale, height: crop.height * scale).integral
            if !crop.isNull, !crop.isEmpty, let closeup = image.cropping(to: pixels),
               let data = NSBitmapImageRep(cgImage: closeup).representation(using: .png, properties: [:]) {
                let closePath = URL(fileURLWithPath: directory).appendingPathComponent("selection.png")
                try data.write(to: closePath, options: .atomic)
                visual["images"] = [path.path, closePath.path]
            }
        }
        if (result["document"] as? String ?? "").isEmpty { result["document"] = window.title ?? "" }
        result["visual"] = visual
        return result
    }
}
