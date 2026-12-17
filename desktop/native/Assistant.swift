import AppKit
import ApplicationServices
import Carbon

// The helper keeps AX elements and native selection identities in memory.
// A token from an earlier process never authorizes a write.
struct Failure: Error { let message: String }
struct EmptySelection: Error {}
func fail(_ text: String) throws -> Never { throw Failure(message: text) }
func attr(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func element(_ value: CFTypeRef?) -> AXUIElement? {
    guard let value, CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}
func string(_ e: AXUIElement, _ name: String) -> String { attr(e, name) as? String ?? "" }
func parameter(_ e: AXUIElement, _ name: String, _ value: CFTypeRef) -> CFTypeRef? {
    var result: CFTypeRef?
    return AXUIElementCopyParameterizedAttributeValue(e, name as CFString, value, &result) == .success ? result : nil
}
func rectBounds(_ value: CFTypeRef?) -> [String: Double]? {
    guard let value, CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
    var rect = CGRect.zero
    guard AXValueGetValue(value as! AXValue, .cgRect, &rect), !rect.isEmpty,
          rect.minX.isFinite, rect.minY.isFinite, rect.width.isFinite, rect.height.isFinite else { return nil }
    return ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
}
func quoted(_ s: String) -> String {
    "\"" + s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
}
func script(_ source: String, writing: Bool = false, timeout: Int = 5, prelude: String = "") throws -> NSAppleEventDescriptor {
    var error: NSDictionary?
    guard let s = NSAppleScript(source: prelude + "\nwith timeout of \(timeout) seconds\n" + source + "\nend timeout") else { try fail("无法编译原生应用脚本") }
    let result = s.executeAndReturnError(&error)
    if let error {
        let code = error[NSAppleScript.errorNumber] as? Int ?? 0
        if code == -1743 { try fail("请在系统设置 → 隐私与安全性 → 自动化中允许 Aside 控制 Office") }
        let message = error[NSAppleScript.errorMessage] as? String ?? "原生应用没有返回选区"
        if writing && !message.contains("重新选择") && !message.contains("身份不明确") {
            try fail("回写结果未确认，请检查原应用后重新选择：\(message)")
        }
        try fail(message)
    }
    return result
}
func list(_ d: NSAppleEventDescriptor) -> [String] {
    guard d.numberOfItems > 0 else { return [] }
    return (1...d.numberOfItems).map { d.atIndex($0)?.stringValue ?? "" }
}
struct Target {
    var info: [String: Any]
    let pid: pid_t
    let ax: AXUIElement?
    let window: AXUIElement?
    let windowTitle: String
    let value: String
    let range: CFRange
    let native: [String]
    let webArea: AXUIElement?
}
func webpageText(_ web: AXUIElement) -> String? {
    guard let start = attr(web, "AXStartTextMarker"), let end = attr(web, "AXEndTextMarker"),
          let range = parameter(web, "AXTextMarkerRangeForUnorderedTextMarkers", [start, end] as CFArray),
          let text = parameter(web, "AXStringForTextMarkerRange", range) as? String,
          !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
    return text
}
final class Assistant {
    var targets: [String: Target] = [:]
    var enabled = false
    var following = false
    var last = ""
    var monitored: String?
    var pinned = Set<String>()
    var ownPID: pid_t = 0
    var lastExternal: pid_t?
    var browserReady: [pid_t: Date] = [:]
    func prepareBrowser(_ app: NSRunningApplication) -> Date? {
        guard ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser",
               "company.thebrowser.Browser", "com.vivaldi.Vivaldi"].contains(app.bundleIdentifier ?? "") else { return nil }
        if browserReady[app.processIdentifier] == nil {
            let ax = AXUIElementCreateApplication(app.processIdentifier)
            AXUIElementSetMessagingTimeout(ax, 1)
            // Allow Chromium's two-second debounce plus one monitor interval for the renderer's AX tree.
            AXUIElementSetAttributeValue(ax, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
            browserReady[app.processIdentifier] = Date().addingTimeInterval(2.8)
        }
        return browserReady[app.processIdentifier]
    }
    func trackApplication() {
        guard let app = NSWorkspace.shared.frontmostApplication,
              app.processIdentifier != ownPID, app.processIdentifier != ProcessInfo.processInfo.processIdentifier,
              app.bundleIdentifier != "dev.aside.desktop" else { return }
        lastExternal = app.processIdentifier
    }
    func output(_ object: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: object), var text = String(data: data, encoding: .utf8) else { return }
        text += "\n"; FileHandle.standardOutput.write(text.data(using: .utf8)!)
    }
    func capture(monitoring: Bool = false) throws -> [String: Any] {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != ownPID,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { try fail("请先回到原应用中选中文字，再打开助手") }
        let bundle = app.bundleIdentifier ?? ""
        if officeBundles.contains(bundle) {
            if monitoring {
                let address = NSAppleEventDescriptor(bundleIdentifier: bundle)
                guard AEDeterminePermissionToAutomateTarget(address.aeDesc, typeWildCard, typeWildCard, false) == noErr else {
                    try fail("尚未获得 Office 自动化权限，请在原应用中按快捷键授权后重试")
                }
            }
            trackApplication()
            guard let file = try fileContext(), let selection = file["selection"] as? [String: Any] else { try fail("无法读取当前 Office 文档") }
            let id = UUID().uuidString
            let info: [String: Any] = ["id": id, "app": file["app"]!, "bundleId": bundle, "document": file["path"]!,
                "text": selection["text"] ?? "", "label": selection["label"]!, "adapter": selection["kind"]!,
                "writable": true, "capturedAt": file["capturedAt"]!, "file": file]
            targets[id] = Target(info: info, pid: app.processIdentifier, ax: nil, window: nil,
                                 windowTitle: "", value: "", range: CFRange(location: 0, length: 0), native: [], webArea: nil)
            return info
        }
        let trusted = AXIsProcessTrusted()
        if monitoring && !trusted { try fail("辅助功能权限未授权，无法跟随当前选区") }
        if trusted, let ready = prepareBrowser(app), ready.timeIntervalSinceNow > 0 {
            if monitoring { try fail("正在等待浏览器提供选区") }
            // Only the first explicit capture waits; monitoring keeps polling without blocking.
            Thread.sleep(forTimeInterval: max(0, ready.timeIntervalSinceNow))
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier else {
                try fail("原应用已切换，请重新选中文字后打开助手")
            }
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(axApp, 1)
        let browsers = ["com.apple.Safari", "com.google.Chrome", "com.microsoft.edgemac",
                        "com.brave.Browser", "company.thebrowser.Browser", "org.mozilla.firefox", "com.vivaldi.Vivaldi"]
        var focused = trusted ? element(attr(axApp, kAXFocusedUIElementAttribute)) : nil
        let window = trusted ? element(attr(axApp, kAXFocusedWindowAttribute)) : nil
        if focused == nil, browsers.contains(bundle), let window {
            // Static webpage selections may have no focused control. Read the window's web area instead.
            var pending = [window], visited: [AXUIElement] = []
            while let e = pending.popLast() {
                if visited.contains(where: { CFEqual($0, e) }) { continue }
                visited.append(e)
                if string(e, kAXRoleAttribute) == "AXWebArea" { focused = e; break }
                pending.append(contentsOf: (attr(e, kAXChildrenAttribute) as? [AXUIElement]) ?? [])
            }
        }
        var adapter = browsers.contains(bundle) ? "browser" : "accessibility", text = "", label = ""
        let document = window.map { string($0, kAXTitleAttribute) } ?? ""
        var value = "", range = CFRange(location: 0, length: 0), native: [String] = []
        var bounds: [String: Double]?
        var url: String?
        var webArea: AXUIElement?
        var writable = false
        var selectionReadable = false
        do {
            guard !officeBundles.contains(bundle), let focused else { throw Failure(message: "未读取到选文") }
            guard string(focused, kAXSubroleAttribute) != kAXSecureTextFieldSubrole else { try fail("无法读取密码选区") }
            if let selected = attr(focused, kAXSelectedTextAttribute) as? String {
                text = selected; selectionReadable = true
            }
            value = string(focused, kAXValueAttribute)
            var current: AXUIElement? = focused
            var visited = Set<CFHashCode>()
            while let e = current, visited.insert(CFHash(e)).inserted {
                if string(e, kAXSubroleAttribute) == kAXSecureTextFieldSubrole { try fail("无法读取密码选区") }
                if string(e, kAXRoleAttribute) == "AXWebArea" {
                    webArea = e
                    adapter = "browser"
                    if let source = attr(e, "AXURL") {
                        url = (source as? URL)?.absoluteString ?? (source as? String)
                    }
                }
                if let marker = attr(e, "AXSelectedTextMarkerRange"),
                   let selected = parameter(e, "AXStringForTextMarkerRange", marker) as? String {
                    // Browser text markers locate selections spanning multiple DOM nodes.
                    text = selected
                    selectionReadable = true
                    if bounds == nil { bounds = rectBounds(parameter(e, "AXBoundsForTextMarkerRange", marker)) }
                } else if text.isEmpty, let selected = attr(e, kAXSelectedTextAttribute) as? String {
                    text = selected; selectionReadable = true
                }
                if string(e, kAXRoleAttribute) == kAXWindowRole { break }
                current = element(attr(e, kAXParentAttribute))
            }
            if browsers.contains(bundle) { adapter = "browser" }
            if let r = attr(focused, kAXSelectedTextRangeAttribute), CFGetTypeID(r) == AXValueGetTypeID(),
               AXValueGetValue(r as! AXValue, .cfRange, &range) {
                if bounds == nil { bounds = rectBounds(parameter(focused, kAXBoundsForRangeParameterizedAttribute, r)) }
                let ns = value as NSString
                if adapter != "browser", range.location >= 0, range.length > 0, range.location <= ns.length,
                   range.length <= ns.length - range.location,
                   ns.substring(with: NSRange(location: range.location, length: range.length)) == text {
                    var settable = DarwinBoolean(false)
                    AXUIElementIsAttributeSettable(focused, kAXSelectedTextAttribute as CFString, &settable)
                    writable = settable.boolValue
                }
            }
            label = adapter == "browser" ? "网页选区" : (app.localizedName ?? "应用") + " · 文字选区"
        } catch {
            // A missing text interface still permits an explicit window discussion.
            if monitoring || (error as? Failure)?.message == "无法读取密码选区" { throw error }
        }
        let hasText = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if !hasText {
            if monitoring {
                guard selectionReadable else { try fail("原应用未提供可读取的选区，无法确认当前引用") }
                throw EmptySelection()
            }
            writable = false
            label = "当前窗口"
        }
        let id = UUID().uuidString
        var info: [String: Any] = ["id": id, "app": app.localizedName ?? bundle, "bundleId": bundle, "document": document,
                                 "text": text, "label": label, "adapter": adapter, "writable": writable,
                                 "capturedAt": Date().timeIntervalSince1970 * 1000]
        if let bounds { info["bounds"] = bounds }
        if let url { info["url"] = url }
        // Monitoring only reads the selection; explicit opening captures the surrounding page.
        if !monitoring, let webArea, let text = webpageText(webArea) {
            info["page"] = ["text": text, "capturedAt": info["capturedAt"]!]
        }
        if !monitoring {
            info["window"] = try windowIdentity(app, window)
        }
        // Keep all discussion targets until quit; active discussions must not be evicted by monitoring.
        targets[id] = Target(info: info, pid: app.processIdentifier, ax: focused, window: window,
                             windowTitle: window.map { string($0, kAXTitleAttribute) } ?? "", value: value, range: range, native: native, webArea: webArea)
        return info
    }
    func apply(_ id: String, _ replacement: String) throws {
        guard AXIsProcessTrusted() else { try fail("辅助功能权限已撤销") }
        guard let t = targets[id], let app = NSRunningApplication(processIdentifier: t.pid),
              !app.isTerminated, app.bundleIdentifier == t.info["bundleId"] as? String else { try fail("原应用已关闭或助手已重启，请重新选择原文") }
        guard t.info["writable"] as? Bool == true else { try fail("此应用只支持讨论，未提供安全回写接口") }
        guard let originalWindow = t.window, !t.windowTitle.isEmpty,
              string(originalWindow, kAXTitleAttribute) == t.windowTitle else { try fail("原窗口已关闭或变化，请重新选择") }
        let n = t.native
        switch t.info["adapter"] as? String {
        case "word":
            guard let start = Int(n[2]), let end = Int(n[3]) else { try fail("Word 范围无效") }
            _ = try script("""
            tell application id "com.microsoft.Word"
                set ds to every document whose full name is \(quoted(n[0]))
                if (count ds) is not 1 then error "原文档已关闭或身份不明确"
                if content of text object of (item 1 of ds) is not \(quoted(n[4])) then error "Word 正文已变化，请重新选择"
                set r to create range (item 1 of ds) start \(start) end \(end)
                if content of r is not \(quoted(n[1])) then error "原文已变化，请重新选择"
                set content of r to \(quoted(replacement))
                set verifiedRange to create range (item 1 of ds) start \(start) end \(start + replacement.utf16.count)
                if content of verifiedRange is not \(quoted(replacement)) then error "回写结果未确认，请检查原应用后重新选择"
            end tell
            """, writing: true)
        case "excel":
            // One assignment through Excel itself preserves workbook, style and formula computation.
            _ = try script("""
            tell application id "com.microsoft.Excel"
                set bs to every workbook whose full name is \(quoted(n[0]))
                if (count bs) is not 1 then error "原工作簿已关闭或身份不明确"
                set r to range \(quoted(n[2])) of worksheet \(quoted(n[1])) of (item 1 of bs)
                if ((formula of r) as text) is not \(quoted(n[3])) then error "单元格已变化，请重新选择"
                set formula of r to \(quoted(replacement))
                if ((formula of r) as text) is not \(quoted(replacement)) then error "回写结果未确认，请检查原应用后重新选择"
            end tell
            """, writing: true)
        case "powerpoint":
            // PowerPoint exposes a selection text range. Never replace a guessed shape.
            let original = n[6] as NSString
            guard let offset = Int(n[3]), let length = Int(n[4]), offset >= 1, length >= 0,
                  offset - 1 + length <= original.length,
                  original.substring(with: NSRange(location: offset - 1, length: length)) == n[2] else { try fail("PPT 范围无效，请重新选择") }
            let expected = original.replacingCharacters(in: NSRange(location: offset - 1, length: length), with: replacement)
            _ = try script("""
            tell application id "com.microsoft.Powerpoint"
                if full name of active presentation is not \(quoted(n[0])) then error "请回到原 PPT 文档并重新选择"
                if ((slide ID of slide of view of active window) as text) is not \(quoted(n[1])) then error "当前幻灯片已变化，请重新选择"
                if caption of active window is not \(quoted(n[7])) then error "PPT 窗口已变化，请重新选择"
                set s to selection of active window
                set r to text range of s
                if name of shape range of s is not \(quoted(n[5])) then error "文本框已变化，请重新选择"
                set sl to slide of view of active window
                set matches to {}
                repeat with candidate in (get every shape of sl)
                    if (get name of candidate) is \(quoted(n[5])) then set end of matches to contents of candidate
                end repeat
                if (count matches) is not 1 then error "文本框身份不明确，请重新选择"
                if content of text range of text frame of shape range of s is not \(quoted(n[6])) then error "文本框内容已变化，请重新选择"
                if content of r is not \(quoted(n[2])) or ((offset of r) as text) is not \(quoted(n[3])) or ((text length of r) as text) is not \(quoted(n[4])) then error "PPT 选区已变化，请重新选择"
                set content of r to \(quoted(replacement))
                if content of text range of text frame of (item 1 of matches) is not \(quoted(expected)) then error "回写结果未确认，请检查原应用后重新选择"
            end tell
            """, writing: true)
        default:
            guard let e = t.ax, let w = t.window,
                  string(w, kAXTitleAttribute) == t.info["document"] as? String,
                  string(e, kAXValueAttribute) == t.value else { try fail("原文或窗口已变化，请重新选择") }
            var range = t.range
            guard let rv = AXValueCreate(.cfRange, &range),
                  AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, rv) == .success,
                  string(e, kAXSelectedTextAttribute) == t.info["text"] as? String else { try fail("无法恢复原选区，请重新选择") }
            guard AXUIElementSetAttributeValue(e, kAXSelectedTextAttribute as CFString, replacement as CFString) == .success else { try fail("应用拒绝回写，原文未确认修改") }
            let ns = t.value as NSString
            let expected = ns.replacingCharacters(in: NSRange(location: range.location, length: range.length), with: replacement)
            guard string(e, kAXValueAttribute) == expected else { try fail("回写结果未确认，请检查原应用后重新选择") }
        }
        // A successful target is consumed, preventing duplicate writes after a persistence failure.
        targets.removeValue(forKey: id)
        pinned.remove(id)
    }
    func handle(_ input: [String: Any]) {
        let id = input["id"] ?? NSNull()
        do {
            let params = input["params"] as? [String: Any] ?? [:]
            var result: Any = NSNull()
            switch input["method"] as? String {
            case "status": result = ["trusted": AXIsProcessTrusted()]
            case "enable":
                enabled = params["enabled"] as? Bool ?? false; ownPID = pid_t(params["pid"] as? Int ?? 0)
                last = ""; result = ["trusted": AXIsProcessTrusted()]
            case "follow":
                following = params["following"] as? Bool ?? false
                last = ""
            case "permission":
                let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                result = ["trusted": AXIsProcessTrustedWithOptions(options)]
            case "capture": result = try capture()
            case "readWindow":
                ownPID = pid_t(params["pid"] as? Int ?? 0)
                result = try readWindow(params["target"] as? [String: Any] ?? captureWindow())
            case "captureWindow":
                ownPID = pid_t(params["pid"] as? Int ?? 0)
                guard let directory = params["directory"] as? String else { try fail("窗口参数无效") }
                let target = try captureWindow()
                Task { @MainActor in
                    do { self.output(["id": id, "result": try await self.visualContext(target, directory)]) }
                    catch { self.output(["id": id, "error": (error as? Failure)?.message ?? error.localizedDescription]) }
                }
                return
            case "visualContext":
                guard let target = params["target"] as? [String: Any], let directory = params["directory"] as? String else { try fail("窗口参数无效") }
                Task { @MainActor in
                    do { self.output(["id": id, "result": try await self.visualContext(target, directory)]) }
                    catch { self.output(["id": id, "error": (error as? Failure)?.message ?? error.localizedDescription]) }
                }
                return
            case "fileContext": result = try fileContext(params["target"] as? [String: Any], save: params["save"] as? Bool ?? false) as Any? ?? NSNull()
            case "refreshFile":
                guard let target = params["target"] as? [String: Any] else { try fail("文档刷新参数无效") }
                result = try refreshFile(target)
            case "pin":
                guard let token = params["id"] as? String, var target = targets[token] else { try fail("选区已变化，请重新选择") }
                // Freeze the surrounding page only when opening or sending a monitored selection.
                if let web = target.webArea, let source = attr(web, "AXURL"),
                   ((source as? URL)?.absoluteString ?? (source as? String)) != target.info["url"] as? String {
                    try fail("网页已切换，请重新选择后发送")
                }
                if target.info["page"] == nil, let web = target.webArea,
                   let source = attr(web, "AXURL"),
                   ((source as? URL)?.absoluteString ?? (source as? String)) == target.info["url"] as? String,
                   let text = webpageText(web) {
                    target.info["page"] = ["text": text, "capturedAt": Date().timeIntervalSince1970 * 1000]
                    targets[token] = target
                }
                if target.info["file"] == nil && target.info["window"] == nil {
                    guard let app = NSRunningApplication(processIdentifier: target.pid), !app.isTerminated else { try fail("原应用已关闭") }
                    target.info["window"] = try windowIdentity(app, target.window)
                    targets[token] = target
                }
                pinned.insert(token)
                result = target.info
            case "apply":
                guard let token = params["id"] as? String, let replacement = params["replacement"] as? String else { try fail("回写参数无效") }
                try apply(token, replacement)
            default: try fail("未知助手命令")
            }
            output(["id": id, "result": result])
        } catch {
            output(["id": id, "error": (error as? Failure)?.message ?? error.localizedDescription])
        }
    }
    func monitor() {
        trackApplication()
        guard enabled && following else { return }
        if let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == ownPID { return }
        // Do not show the action while the user is still dragging the selection.
        if NSEvent.pressedMouseButtons & 1 != 0 { return }
        do {
            let info = try capture(monitoring: true)
            let token = info["id"] as! String
            let target = targets[token]!
            let identity = target.ax.map { CFHash($0) } ?? 0
            let geometry = info["bounds"] as? [String: Double] ?? [:]
            let fileSelection = (info["file"] as? [String: Any])?["selection"] as? [String: Any] ?? [:]
            let fileKey = String(data: try JSONSerialization.data(withJSONObject: fileSelection, options: .sortedKeys), encoding: .utf8) ?? ""
            let key = "\(info["bundleId"] ?? "")|\(info["document"] ?? "")|\(info["url"] ?? "")|\(info["text"] ?? "")|\(fileKey)|\(target.range.location):\(target.range.length)|\(identity)|\(target.value.hashValue)|\(geometry["x"] ?? 0):\(geometry["y"] ?? 0):\(geometry["width"] ?? 0):\(geometry["height"] ?? 0)"
            if key != last {
                if let previous = monitored, !pinned.contains(previous) { targets.removeValue(forKey: previous) }
                monitored = token; last = key; output(["event": "selection", "selection": info, "selectionState": "selected"])
            }
            else { targets.removeValue(forKey: token) }
        } catch {
            if let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == ownPID { return }
            if error is EmptySelection {
                if last == "empty" { return }
                if let previous = monitored, !pinned.contains(previous) { targets.removeValue(forKey: previous) }
                monitored = nil; last = "empty"
                output(["event": "selection", "selection": NSNull(), "selectionState": "empty"])
            } else {
                let message = (error as? Failure)?.message ?? error.localizedDescription
                if last == "unknown|\(message)" { return }
                last = "unknown|\(message)"
                output(["event": "selection", "selectionState": "unknown", "selectionError": message])
            }
        }
    }
}
