import AppKit
import ApplicationServices

// The helper keeps AX elements and native selection identities in memory.
// A token from an earlier process never authorizes a write.
struct Failure: Error { let message: String }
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
func quoted(_ s: String) -> String {
    "\"" + s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
}
func script(_ source: String, writing: Bool = false, timeout: Int = 5) throws -> NSAppleEventDescriptor {
    var error: NSDictionary?
    guard let s = NSAppleScript(source: "with timeout of \(timeout) seconds\n" + source + "\nend timeout") else { try fail("无法编译原生应用脚本") }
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
    let info: [String: Any]
    let pid: pid_t
    let ax: AXUIElement?
    let window: AXUIElement?
    let windowTitle: String
    let value: String
    let range: CFRange
    let native: [String]
}
final class Assistant {
    var targets: [String: Target] = [:]
    var enabled = false
    var last = ""
    var monitored: String?
    var pinned = Set<String>()
    var ownPID: pid_t = 0
    var lastExternal: pid_t?
    var workbookSnapshots: [String: Data] = [:]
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
    func capture(office: Bool = true) throws -> [String: Any] {
        guard let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier != ownPID,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { try fail("请先在原应用中选中文字，再按 ⌘⇧Enter") }
        let bundle = app.bundleIdentifier ?? ""
        if office && officeBundles.contains(bundle) {
            trackApplication()
            guard let file = try fileContext(), let selection = file["selection"] as? [String: Any] else { try fail("无法读取当前 Office 文档") }
            let id = UUID().uuidString
            let info: [String: Any] = ["id": id, "app": file["app"]!, "bundleId": bundle, "document": file["path"]!,
                "text": selection["text"] ?? "", "label": selection["label"]!, "adapter": selection["kind"]!,
                "writable": true, "capturedAt": file["capturedAt"]!, "file": file]
            targets[id] = Target(info: info, pid: app.processIdentifier, ax: nil, window: nil,
                                 windowTitle: "", value: "", range: CFRange(location: 0, length: 0), native: [])
            return info
        }
        guard AXIsProcessTrusted() else { try fail("请在系统设置 → 隐私与安全性 → 辅助功能中授权 Aside") }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(axApp, 1)
        let focused = element(attr(axApp, kAXFocusedUIElementAttribute))
        let window = element(attr(axApp, kAXFocusedWindowAttribute))
        var adapter = "accessibility", text = "", label = "", document = window.map { string($0, kAXTitleAttribute) } ?? ""
        var value = "", range = CFRange(location: 0, length: 0), native: [String] = []
        var bounds: [String: Double]?
        var writable = false
        do {
            guard !["com.microsoft.Word", "com.microsoft.Excel", "com.microsoft.Powerpoint"].contains(bundle), let focused,
                  string(focused, kAXSubroleAttribute) != kAXSecureTextFieldSubrole else { try fail("请在 Office 中选区后按 ⌘⇧Enter") }
            text = string(focused, kAXSelectedTextAttribute)
            value = string(focused, kAXValueAttribute)
            guard let r = attr(focused, kAXSelectedTextRangeAttribute), CFGetTypeID(r) == AXValueGetTypeID(),
                  AXValueGetValue(r as! AXValue, .cfRange, &range) else { try fail("此应用没有提供可定位的文字选区") }
            let ns = value as NSString
            guard range.location >= 0, range.length > 0, range.location + range.length <= ns.length,
                  ns.substring(with: NSRange(location: range.location, length: range.length)) == text else { try fail("此选区暂不支持精确回写") }
            var settable = DarwinBoolean(false)
            AXUIElementIsAttributeSettable(focused, kAXSelectedTextAttribute as CFString, &settable)
            writable = settable.boolValue
            var rcopy = range
            if let rv = AXValueCreate(.cfRange, &rcopy) {
                var b: CFTypeRef?
                if AXUIElementCopyParameterizedAttributeValue(focused, kAXBoundsForRangeParameterizedAttribute as CFString, rv, &b) == .success,
                   let b, CFGetTypeID(b) == AXValueGetTypeID() {
                    var rect = CGRect.zero
                    if AXValueGetValue(b as! AXValue, .cgRect, &rect) {
                        bounds = ["x": rect.minX, "y": rect.minY, "width": rect.width, "height": rect.height]
                    }
                }
            }
            label = (app.localizedName ?? "应用") + " · 文字选区"
        }
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { try fail("请先选中需要讨论的内容") }
        let id = UUID().uuidString
        var info: [String: Any] = ["id": id, "app": app.localizedName ?? bundle, "bundleId": bundle, "document": document,
                                 "text": text, "label": label, "adapter": adapter, "writable": writable,
                                 "capturedAt": Date().timeIntervalSince1970 * 1000]
        if let bounds { info["bounds"] = bounds }
        // Keep all discussion targets until quit; active discussions must not be evicted by monitoring.
        targets[id] = Target(info: info, pid: app.processIdentifier, ax: focused, window: window,
                             windowTitle: window.map { string($0, kAXTitleAttribute) } ?? "", value: value, range: range, native: native)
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
            case "permission":
                let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
                result = ["trusted": AXIsProcessTrustedWithOptions(options)]
            case "capture": result = try capture()
            case "fileContext": result = try fileContext(params["target"] as? [String: Any], save: params["save"] as? Bool ?? false) as Any? ?? NSNull()
            case "returnFile":
                guard let target = params["target"] as? [String: Any] else { try fail("原文参数无效") }
                try returnFile(target)
            case "refreshFile":
                guard let target = params["target"] as? [String: Any] else { try fail("文档刷新参数无效") }
                result = try refreshFile(target, retry: params["retry"] as? Bool ?? false, sync: params["sync"] as? [String: Any])
            case "pin":
                guard let token = params["id"] as? String, targets[token] != nil else { try fail("选区已变化，请重新选择") }
                pinned.insert(token)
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
        guard enabled else { return }
        // Office capture is explicit: do not repeatedly trigger Automation dialogs in the background.
        do {
            let info = try capture(office: false)
            let token = info["id"] as! String
            let target = targets[token]!
            let identity = target.ax.map { CFHash($0) } ?? 0
            let geometry = info["bounds"] as? [String: Double] ?? [:]
            let key = "\(info["bundleId"] ?? "")|\(info["document"] ?? "")|\(target.range.location):\(target.range.length)|\(identity)|\(target.value.hashValue)|\(geometry["x"] ?? 0):\(geometry["y"] ?? 0):\(geometry["width"] ?? 0):\(geometry["height"] ?? 0)"
            if key != last {
                if let previous = monitored, !pinned.contains(previous) { targets.removeValue(forKey: previous) }
                monitored = token; last = key; output(["event": "selection", "selection": info])
            }
            else { targets.removeValue(forKey: token) }
        } catch {
            if let app = NSWorkspace.shared.frontmostApplication, app.processIdentifier == ownPID { return }
            if !last.isEmpty {
                if let previous = monitored, !pinned.contains(previous) { targets.removeValue(forKey: previous) }
                monitored = nil; last = ""; output(["event": "selection", "selection": NSNull()])
            }
        }
    }
}
