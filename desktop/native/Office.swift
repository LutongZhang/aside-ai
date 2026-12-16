import AppKit

let officeBundles = ["com.microsoft.Word", "com.microsoft.Excel", "com.microsoft.Powerpoint"]

struct WorkbookSnapshot {
    let content: Data
    let disk: Data
}

// Decode values, not AppleEvent storage: integer/real representations and text
// encodings can differ between two reads of the same workbook.
func workbookValue(_ item: NSAppleEventDescriptor) throws -> Any {
    if item.descriptorType == typeAEList {
        return try (0..<item.numberOfItems).map { index -> Any in
            guard let child = item.atIndex(index + 1) else { try fail("Excel 返回了不完整的工作簿内容") }
            return try workbookValue(child)
        }
    }
    if [typeBoolean, typeTrue, typeFalse].contains(item.descriptorType) { return item.booleanValue }
    if [typeSInt16, typeSInt32, typeSInt64, typeUInt32, typeIEEE32BitFloatingPoint, typeIEEE64BitFloatingPoint].contains(item.descriptorType) {
        guard let text = item.coerce(toDescriptorType: typeUnicodeText)?.stringValue,
              let number = Double(text), number.isFinite else { try fail("Excel 返回了无法读取的数值") }
        return number
    }
    if item.descriptorType == typeNull || item.descriptorType == typeType && item.typeCodeValue == 0x6d736e67 { return NSNull() } // 'msng'
    guard let text = item.stringValue else { try fail("Excel 返回了无法读取的工作簿内容") }
    return text
}

func officePath(_ raw: String, format: String) throws -> String {
    let path = raw.hasPrefix("/") ? raw : try script("POSIX path of \(quoted(raw))").stringValue ?? ""
    guard path.hasPrefix("/"), URL(fileURLWithPath: path).pathExtension.lowercased() == format,
          FileManager.default.fileExists(atPath: path) else {
        try fail("请先将当前文档保存为 .\(format) 文件，再向 Aside 提问")
    }
    return URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath().path
}

extension Assistant {
    // Resolve aliases in Swift, then recheck the exact live Office identity inside each transaction.
    func officeWindowPath(_ path: String, bundle: String) throws -> String? {
        guard NSRunningApplication.runningApplications(withBundleIdentifier: bundle).contains(where: { !$0.isTerminated }) else { return nil }
        let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
        let collection = bundle == "com.microsoft.Word" ? "documents" : bundle == "com.microsoft.Excel" ? "workbooks" : "presentations"
        let names = list(try script("tell application id \(quoted(bundle)) to get \(identity) of every \(collection)"))
        let canonical = URL(fileURLWithPath: path).standardizedFileURL.resolvingSymlinksInPath().path
        let matches = names.filter { (try? officePath($0, format: URL(fileURLWithPath: path).pathExtension.lowercased())) == canonical }
        guard matches.count <= 1 else { try fail("文档窗口身份不明确") }
        return matches.first
    }
    func workbookContent(_ path: String) throws -> Data {
        guard let live = try officeWindowPath(path, bundle: "com.microsoft.Excel") else { try fail("工作簿已关闭或路径已变化") }
        let result = try script("""
        tell application id "com.microsoft.Excel"
            set matches to every workbook whose full name is \(quoted(live))
            if (count matches) is not 1 then error "工作簿已关闭或路径已变化"
            set snapshotRows to {}
            repeat with ws in (get every worksheet of item 1 of matches)
                set chartRows to {}
                repeat with co in (get every chart object of ws)
                    set c to chart of co
                    set titleText to ""
                    if has title of c then set titleText to chart title text of chart title of c
                    set seriesRows to {}
                    repeat with s in (get every series of c)
                        set end of seriesRows to {name of s, formula of s}
                    end repeat
                    set end of chartRows to {name of co, (chart type of c) as text, titleText, seriesRows, left position of co, top of co, width of co, height of co}
                end repeat
                set end of snapshotRows to {name of ws, get address used range of ws, formula of used range of ws, chartRows}
            end repeat
            return snapshotRows
        end tell
        """, timeout: 60)
        guard result.descriptorType == typeAEList, result.numberOfItems > 0 else { try fail("Excel 未返回完整工作簿内容") }
        return try JSONSerialization.data(withJSONObject: workbookValue(result), options: [.sortedKeys, .fragmentsAllowed])
    }
    func checkpointWorkbook(_ path: String) throws {
        // A failed read after a successful save must not keep a stale baseline.
        workbookSnapshots.removeValue(forKey: path)
        workbookSnapshots[path] = WorkbookSnapshot(content: try workbookContent(path), disk: try Data(contentsOf: URL(fileURLWithPath: path)))
    }
    func fileContext(_ target: [String: Any]? = nil, save: Bool = false) throws -> [String: Any]? {
        trackApplication()
        let recent = lastExternal.flatMap { NSRunningApplication(processIdentifier: $0) }
        let bundle = (recent?.bundleIdentifier).flatMap { officeBundles.contains($0) ? $0 : nil }
            ?? target?["bundleId"] as? String
        guard let bundle, officeBundles.contains(bundle) else { return nil }
        guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first,
              !running.isTerminated else { try fail("原 Office 应用已关闭，请打开文档后重试") }
        let expected = save ? target?["path"] as? String : nil
        var path = "", format = "", selection: [String: Any] = [:]
        switch bundle {
        case "com.microsoft.Word":
            format = "docx"
            let descriptor = try script("""
            tell application id "com.microsoft.Word"
                if (count documents) is 0 then error "请先打开 Word 文档"
                set d to active document
                set s to selection
                return {posix full name of d, story type of s, (selection start of s) as text, (selection end of s) as text, content of s}
            end tell
            """)
            let data = list(descriptor)
            guard data.count == 5 else { try fail("Word 未返回当前文档和选区") }
            path = try officePath(data[0], format: format)
            // Raw enum codes avoid collisions with AppKit's AppleScript terminology.
            let code = descriptor.atIndex(2)?.enumCodeValue ?? 0
            let stories = ["main text story", "footnotes story", "endnotes story", "comments story", "text frame story",
                           "even pages header story", "primary header story", "even pages footer story", "primary footer story",
                           "first page header story", "first page footer story", "footnote separator story",
                           "footnote continuation separator story", "footnote continuation notice story", "endnote separator story",
                           "endnote continuation separator story", "endnote continuation notice story"]
            let index = Int(code & 0xffff) - 1
            let story = code & 0xffff0000 == 0x02300000 && stories.indices.contains(index) ? stories[index] : "story \(code)"
            selection = ["kind": "word", "label": "Word · \(story) · \(data[2])–\(data[3])",
                         "story": story, "start": Int(data[2]) ?? 0, "end": Int(data[3]) ?? 0,
                         "text": data[2] == data[3] ? "" : data[4]]
        case "com.microsoft.Excel":
            format = "xlsx"
            let data = try script("""
            tell application id "com.microsoft.Excel"
                if (count workbooks) is 0 then error "请先打开 Excel 工作簿"
                set b to active workbook
                set ws to active sheet
                set addresses to {}
                repeat with a in (get areas of selection)
                    set end of addresses to get address (contents of a)
                end repeat
                return {full name of b, name of ws, addresses, get address used range of ws}
            end tell
            """)
            guard data.numberOfItems == 4, let addresses = data.atIndex(3) else { try fail("Excel 未返回当前工作簿和选区") }
            path = try officePath(data.atIndex(1)?.stringValue ?? "", format: format)
            let sheet = data.atIndex(2)?.stringValue ?? "", ranges = list(addresses)
            guard !ranges.isEmpty else { try fail("Excel 没有可读取的单元格选区，请结束单元格编辑后重试") }
            selection = ["kind": "excel", "label": "\(sheet)!\(ranges.joined(separator: ", "))",
                         "sheet": sheet, "ranges": ranges, "usedRange": data.atIndex(4)?.stringValue ?? ""]
        default:
            format = "pptx"
            let data = try script("""
            tell application id "com.microsoft.Powerpoint"
                if (count presentations) is 0 then error "请先打开 PowerPoint 文档"
                set s to selection of active window
                set selectionKind to (selection type of s) as text
                set ids to {}
                try
                    repeat with sl in (get every slide of slide range of s)
                        set end of ids to (slide ID of sl) as text
                    end repeat
                end try
                if (count ids) is 0 then
                    try
                        set ids to {(slide ID of slide of view of active window) as text}
                    end try
                end if
                set names to {}
                try
                    repeat with sh in (get every shape of shape range of s)
                        set end of names to name of sh
                    end repeat
                end try
                set selectedText to ""
                set textOffset to ""
                set textLength to ""
                try
                    set r to text range of s
                    set selectedText to content of r
                    set textOffset to (offset of r) as text
                    set textLength to (text length of r) as text
                end try
                return {full name of active presentation, selectionKind, ids, names, selectedText, textOffset, textLength}
            end tell
            """)
            guard data.numberOfItems == 7 else { try fail("PPT 未返回当前文档和选区") }
            path = try officePath(data.atIndex(1)?.stringValue ?? "", format: format)
            let ids = data.atIndex(3).map { list($0).compactMap(Int.init) } ?? []
            let names = data.atIndex(4).map(list) ?? []
            selection = ["kind": "powerpoint", "label": "PPT · \(ids.map(String.init).joined(separator: ", ")) · \(names.joined(separator: ", "))",
                         "type": data.atIndex(2)?.stringValue ?? "", "slideIds": ids, "shapeNames": names,
                         "text": data.atIndex(5)?.stringValue ?? ""]
            if let offset = Int(data.atIndex(6)?.stringValue ?? "") { selection["offset"] = offset }
            if let length = Int(data.atIndex(7)?.stringValue ?? "") { selection["length"] = length }
        }
        if save {
            guard let expected, try officePath(expected, format: format) == path else { try fail("当前文档已切换，本次未发送，请重试") }
            let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
            let collection = bundle == "com.microsoft.Word" ? "documents" : bundle == "com.microsoft.Excel" ? "workbooks" : "presentations"
            guard let live = try officeWindowPath(path, bundle: bundle) else { try fail("当前文档已关闭或路径已变化") }
            // Match the captured path again before saving; a renamed or closed file cannot be substituted.
            _ = try script("""
            tell application id \(quoted(bundle))
                set matches to every \(collection) whose \(identity) is \(quoted(live))
                if (count matches) is not 1 then error "当前文档已关闭或路径已变化"
                set d to item 1 of matches
                save d
                if not (saved of d) then error "Office 未保存当前修改，请先保存后重试"
            end tell
            """)
            if bundle == "com.microsoft.Excel" { try checkpointWorkbook(path) }
        }
        return ["path": path, "format": format, "app": running.localizedName ?? bundle, "bundleId": bundle,
                "selection": selection, "capturedAt": Date().timeIntervalSince1970 * 1000]
    }

    func refreshFile(_ target: [String: Any], retry: Bool = false, sync: [String: Any]? = nil) throws -> [String: Any] {
        guard let bundle = target["bundleId"] as? String, officeBundles.contains(bundle),
              let path = target["path"] as? String else { try fail("文档刷新参数无效") }
        if bundle == "com.microsoft.Excel", let sync { return try syncWorkbook(path, sync: sync) }
        guard let live = try officeWindowPath(path, bundle: bundle) else { return ["status": "refreshed", "method": "closed"] }
        let identity = bundle == "com.microsoft.Word" ? "posix full name" : "full name"
        let collection = bundle == "com.microsoft.Word" ? "documents" : bundle == "com.microsoft.Excel" ? "workbooks" : "presentations"
        if bundle == "com.microsoft.Excel" {
            // Retrying always repeats the checks; it never authorizes discarding edits.
            let current: Data
            do { current = try workbookContent(path) }
            catch { return ["status": "error", "reason": "read", "error": "无法读取 Excel 窗口内容，本次未关闭或覆盖窗口，请稍后重试：\((error as? Failure)?.message ?? error.localizedDescription)"] }
            if let previous = workbookSnapshots[path] {
                if current != previous.content {
                    return ["status": "pending", "reason": "conflict", "error": "Excel 窗口中的单元格、公式或图表在执行期间发生了变化，已保留。可保留窗口副本后打开 AI 新版。"]
                }
                if try Data(contentsOf: URL(fileURLWithPath: path)) == previous.disk {
                    return ["status": "refreshed", "method": "inPlace"]
                }
                let saved = try script("tell application id \(quoted(bundle)) to get saved of (item 1 of (every workbook whose full name is \(quoted(live))))").booleanValue
                if !saved {
                    // A recalculation can mark an unchanged workbook dirty. Keep a
                    // complete copy too, since the cell snapshot cannot prove every
                    // formatting/metadata edit absent.
                    return try preserveWorkbook(target)
                }
            }
        }
        let result = try script("""
        tell application id \(quoted(bundle))
            set matches to every \(collection) whose \(identity) is \(quoted(live))
            if (count matches) is 0 then return "closed"
            if (count matches) is not 1 then error "文档窗口身份不明确"
            set d to item 1 of matches
            if not (saved of d) then return "pending"
            close d saving no
            \(bundle == "com.microsoft.Excel" ? "" : "open POSIX file \(quoted(path))")
            return "refreshed"
        end tell
        """).stringValue ?? ""
        if result == "pending" {
            return ["status": "pending", "reason": "conflict", "error": "Office 窗口有未保存内容，已保留；请先处理这些内容再重新打开文件，以免覆盖磁盘上的修改。"]
        }
        guard result == "closed" || result == "refreshed" else { try fail("Office 未确认刷新文档") }
        if bundle == "com.microsoft.Excel", result == "refreshed" { try openWorkbook(path) }
        // Restore the Excel location after reopening, without changing any cell.
        if bundle == "com.microsoft.Excel", result == "refreshed",
           let selection = target["selection"] as? [String: Any], let sheet = selection["sheet"] as? String,
           let ranges = selection["ranges"] as? [String], !ranges.isEmpty {
            _ = try? script("""
            tell application id "com.microsoft.Excel"
                set matches to every workbook whose full name is \(quoted(live))
                if (count matches) is not 1 then error "工作簿窗口身份已变化"
                set ws to worksheet \(quoted(sheet)) of item 1 of matches
                activate object ws
                select range \(quoted(ranges.joined(separator: ","))) of ws
            end tell
            """)
        }
        if bundle != "com.microsoft.Excel" || result == "closed" { workbookSnapshots.removeValue(forKey: path) }
        return ["status": "refreshed", "method": result == "closed" ? "closed" : "reopened"]
    }

    func openWorkbook(_ path: String) throws {
        _ = try script("tell application id \"com.microsoft.Excel\" to open POSIX file \(quoted(path))", timeout: 60)
        guard let live = try officeWindowPath(path, bundle: "com.microsoft.Excel") else { try fail("Excel 未确认打开 AI 新版") }
        _ = try script("""
        tell application id "com.microsoft.Excel"
            set matches to every workbook whose full name is \(quoted(live))
            if (count matches) is not 1 then error "工作簿窗口身份已变化"
            set d to item 1 of matches
            calculate full
            save d
            if not (saved of d) then error "Excel 未保存重新计算结果"
        end tell
        """, timeout: 60)
        try checkpointWorkbook(path)
    }

    func preserveWorkbook(_ target: [String: Any], backupPath: String? = nil) throws -> [String: Any] {
        guard target["bundleId"] as? String == "com.microsoft.Excel", let path = target["path"] as? String else { try fail("目标 Excel 参数无效") }
        if let backupPath, FileManager.default.fileExists(atPath: backupPath) {
            if let live = try officeWindowPath(path, bundle: "com.microsoft.Excel"),
               !(try script("tell application id \"com.microsoft.Excel\" to get saved of (item 1 of (every workbook whose full name is \(quoted(live))))")).booleanValue {
                guard let previous = workbookSnapshots[path],
                      try workbookContent(path) == previous.content,
                      try Data(contentsOf: URL(fileURLWithPath: path)) == previous.disk else {
                    try fail("AI 新版窗口中有未保存的编辑，请先在 Excel 中处理后重试；此前的窗口副本仍保留")
                }
            }
            try openWorkbook(path)
            return ["status": "refreshed", "method": "reopened", "backupPath": backupPath]
        }
        guard let live = try officeWindowPath(path, bundle: "com.microsoft.Excel") else {
            try fail("目标 Excel 窗口已关闭或路径已变化，请在 Excel 中确认窗口副本后重试")
        }
        let original = URL(fileURLWithPath: path)
        // Keep copies in the original directory so Office can reuse its folder
        // authorization. Excel also requires distinct names for open workbooks.
        let copy = original.deletingLastPathComponent().appendingPathComponent(original.deletingPathExtension().lastPathComponent + "-窗口副本-" + UUID().uuidString + ".xlsx").path
        let disk = try Data(contentsOf: original)
        do {
            _ = try script("""
            tell application id "com.microsoft.Excel"
                set matches to every workbook whose full name is \(quoted(live))
                if (count matches) is not 1 then error "工作簿窗口身份已变化"
                set d to item 1 of matches
                save workbook as d filename \(quoted(copy))
                if not (saved of d) then error "Excel 未确认保存窗口副本"
                return full name of d
            end tell
            """, timeout: 60)
            guard FileManager.default.fileExists(atPath: copy),
                  try officeWindowPath(copy, bundle: "com.microsoft.Excel") != nil else { try fail("Excel 未确认窗口副本，原窗口未关闭") }
            guard try Data(contentsOf: original) == disk else { try fail("磁盘文件在保存副本期间发生变化，本次未打开新版") }
            // Leave the backup open. Even an open failure cannot lose its edits.
            try openWorkbook(path)
            return ["status": "refreshed", "method": "reopened", "backupPath": copy]
        } catch {
            var result: [String: Any] = ["status": "error", "reason": "refresh",
                                        "error": "窗口副本恢复未完成，已保存的副本或原窗口仍保留。若 Excel 弹出文件访问授权，请先在 Excel 中完成授权或保存副本，再重试：\((error as? Failure)?.message ?? error.localizedDescription)"]
            // Save As can finish after its AppleEvent times out while Office
            // waits for folder authorization. Retain the attempted location so
            // a later retry can find that copy without saving the AI file.
            result["backupPath"] = copy
            return result
        }
    }
}

// Preserve literals, structured references and intersection spaces. Only normalize Excel's
// identifier case, optional simple sheet quotes and OOXML function/local-name prefixes.
private let formulaComparison = #"""
use framework "Foundation"
use scripting additions
on formulaPart(s)
    set v to (current application's NSString's stringWithString:s)'s uppercaseString()
    return (v's stringByReplacingOccurrencesOfString:"(?<![A-Z0-9_.])_(?:XLFN|XLWS|XLPM)\\." withString:"" options:1024 range:{0, v's |length|()}) as text
end formulaPart
on normalizedFormula(s)
    set v to current application's NSString's stringWithString:s
    set rx to current application's NSRegularExpression's regularExpressionWithPattern:"\"(?:[^\"]|\"\")*\"|'(?:[^']|'')*'|\\[[^\\]]*\\]" options:0 |error|:(missing value)
    set hits to rx's matchesInString:v options:0 range:{0, v's |length|()}
    set output to ""
    set startAt to 0
    repeat with hit in hits
        set r to hit's range()
        set p to location of r
        set n to |length| of r
        set output to output & my formulaPart((v's substringWithRange:{startAt, p - startAt}) as text)
        set token to (v's substringWithRange:r) as text
        if token starts with "'" then
            set t to (current application's NSString's stringWithString:token)'s uppercaseString()
            set token to t as text
            if p + n < v's |length|() then
                if (v's substringWithRange:{p + n, 1}) as text is "!" then
                    set token to (t's stringByReplacingOccurrencesOfString:"^'([\\p{L}\\p{N}_.]+)'$" withString:"$1" options:1024 range:{0, t's |length|()}) as text
                end if
            end if
        else if token starts with "[" then
            set token to ((current application's NSString's stringWithString:token)'s uppercaseString()) as text
        end if
        set output to output & token
        set startAt to p + n
    end repeat
    return output & my formulaPart((v's substringFromIndex:startAt) as text)
end normalizedFormula
on sameFormula(a, b)
    if class of a is list and class of b is list then
        if (count a) is not (count b) then return false
        repeat with i from 1 to count a
            if not my sameFormula(item i of a, item i of b) then return false
        end repeat
        return true
    end if
    if class of a is not text or class of b is not text then return false
    considering case
        return my normalizedFormula(a) is my normalizedFormula(b)
    end considering
end sameFormula
"""#

private struct ExcelChange {
    let sheet: String
    let column: String
    let row: Int
    let beforeKind: String
    let afterKind: String
    let before: String
    let after: String
    let expectedBefore: String
    let expected: String
    var address: String { "\(column)\(row)" }
}
private func excelLiteral(_ value: [String: Any], input: Bool = false) throws -> (String, String) {
    guard let kind = value["kind"] as? String else { try fail("单元格类型无效") }
    switch kind {
    case "empty": return (kind, quoted(""))
    case "text", "formula":
        guard let text = value["value"] as? String else { try fail("单元格文字无效") }
        if kind == "formula", !text.hasPrefix("=") { try fail("单元格公式无效") }
        return (kind, quoted(input && kind == "text" ? "'" + text : text))
    case "number":
        guard let number = value["value"] as? NSNumber, number.doubleValue.isFinite,
              CFGetTypeID(number) != CFBooleanGetTypeID() else { try fail("单元格数值无效") }
        return (kind, number.stringValue)
    case "boolean":
        guard let boolean = value["value"] as? NSNumber, CFGetTypeID(boolean) == CFBooleanGetTypeID() else { try fail("单元格布尔值无效") }
        return (kind, boolean.boolValue ? "true" : "false")
    default: try fail("不支持的单元格类型")
    }
}
extension Assistant {
    func inspectWorkbook(_ path: String) throws -> [String: Any] {
        guard let live = try officeWindowPath(path, bundle: "com.microsoft.Excel") else { try fail("本轮工作簿未打开，无法取得 Excel 真实计算结果") }
        let result = try script("""
        tell application id "com.microsoft.Excel"
            set matches to every workbook whose full name is \(quoted(live))
            if (count matches) is not 1 then error "本轮工作簿已关闭或路径已变化"
            set d to item 1 of matches
            if not (saved of d) then error "Excel 有未保存的窗口编辑，请先处理；本次未保存或覆盖文件"
            calculate full
            save d
            if not (saved of d) then error "Excel 未保存重算结果"
            set sheetRows to {}
            repeat with ws in (get every worksheet of d)
                set chartRows to {}
                repeat with co in (get every chart object of ws)
                    set c to chart of co
                    set titleText to ""
                    if has title of c then set titleText to chart title text of chart title of c
                    set seriesRows to {}
                    repeat with s in (get every series of c)
                        set end of seriesRows to {name of s, formula of s, xvalues of s, series values of s}
                    end repeat
                    set axisRows to {}
                    repeat with groupType in {primary axis, secondary axis}
                        repeat with axisKind in {category axis, value axis}
                            set existsAxis to get has axis c axis type (contents of axisKind) axis group (contents of groupType)
                            set labelPosition to ""
                            set axisTitle to ""
                            if existsAxis then
                                set a to get axis c axis type (contents of axisKind) which axis (contents of groupType)
                                set labelPosition to (tick label position of a) as text
                                if has title of a then set axisTitle to axis title text of axis title of a
                            end if
                            set end of axisRows to {(contents of axisKind) as text, (contents of groupType) as text, existsAxis, labelPosition, axisTitle}
                        end repeat
                    end repeat
                    set end of chartRows to {name of co, (chart type of c) as text, titleText, seriesRows, axisRows, left position of co, top of co, width of co, height of co}
                end repeat
                set end of sheetRows to {name of ws, get address used range of ws, value2 of used range of ws, formula of used range of ws, chartRows, string value of used range of ws}
            end repeat
            return sheetRows
        end tell
        """, timeout: 60)
        func value(_ item: NSAppleEventDescriptor) -> Any {
            if item.descriptorType == typeAEList {
                return item.numberOfItems == 0 ? [] : (1...item.numberOfItems).compactMap { item.atIndex($0).map(value) }
            }
            if [typeBoolean, typeTrue, typeFalse].contains(item.descriptorType) { return item.booleanValue }
            if [typeSInt16, typeSInt32, typeIEEE32BitFloatingPoint, typeIEEE64BitFloatingPoint, typeSInt64, typeUInt32].contains(item.descriptorType) {
                if let text = item.stringValue ?? item.coerce(toDescriptorType: typeUnicodeText)?.stringValue, let number = Double(text), number.isFinite { return number }
            }
            return item.stringValue ?? NSNull() as Any
        }
        // Excel's value2 returns "" for formula errors. Keep numeric values intact and
        // recover the displayed error text only where the native value is empty.
        func cellValues(_ actual: Any, _ displayed: Any) -> Any {
            if let values = actual as? [Any], let texts = displayed as? [Any], values.count == texts.count {
                return zip(values, texts).map { cellValues($0.0, $0.1) }
            }
            if let text = actual as? String, text.isEmpty, let display = displayed as? String, display.hasPrefix("#") {
                return display
            }
            return actual
        }
        let records = value(result) as? [[Any]] ?? []
        let sheets = records.compactMap { row -> [String: Any]? in
            guard row.count == 6 else { return nil }
            let charts = (row[4] as? [[Any]] ?? []).filter { $0.count == 9 }.map { chart -> [String: Any] in
                let series = (chart[3] as? [[Any]] ?? []).filter { $0.count == 4 }.map { ["name": $0[0], "formula": $0[1], "x": $0[2], "y": $0[3]] }
                let axes = (chart[4] as? [[Any]] ?? []).filter { $0.count == 5 }.map { ["type": $0[0], "group": $0[1], "exists": $0[2], "labelPosition": $0[3], "title": $0[4]] }
                return ["name": chart[0], "type": chart[1], "title": chart[2], "series": series, "axes": axes,
                        "left": chart[5], "top": chart[6], "width": chart[7], "height": chart[8]]
            }
            return ["name": row[0], "range": row[1], "values": cellValues(row[2], row[5]), "formulas": row[3], "charts": charts]
        }
        guard sheets.count == records.count, !sheets.isEmpty else { try fail("Excel 未返回完整验收数据") }
        try checkpointWorkbook(path)
        return ["path": path, "saved": true, "sheets": sheets]
    }
    func syncWorkbook(_ path: String, sync: [String: Any]) throws -> [String: Any] {
        guard let live = try officeWindowPath(path, bundle: "com.microsoft.Excel") else { return ["status": "refreshed", "method": "closed"] }
        guard let input = sync["changes"] as? [[String: Any]] else { try fail("工作簿同步参数无效") }
        var changes: [ExcelChange] = [], identities = Set<String>()
        for cell in input {
            guard let sheet = cell["sheet"] as? String, let address = cell["address"] as? String,
                  address.range(of: "^[A-Z]{1,3}[1-9][0-9]*$", options: .regularExpression) != nil,
                  let before = cell["before"] as? [String: Any], let after = cell["after"] as? [String: Any],
                  identities.insert(sheet + "\0" + address).inserted else { try fail("工作簿同步单元格无效") }
            let column = String(address.prefix(while: { $0.isLetter }))
            let row = Int(address.dropFirst(column.count)) ?? 0
            let columnIndex = column.utf8.reduce(0) { $0 * 26 + Int($1) - 64 }
            guard row <= 1048576, columnIndex <= 16384 else { try fail("单元格超出 Excel 范围") }
            let old = try excelLiteral(before), new = try excelLiteral(after)
            changes.append(ExcelChange(sheet: sheet, column: column, row: row, beforeKind: old.0, afterKind: new.0,
                                       before: try excelLiteral(before, input: true).1, after: try excelLiteral(after, input: true).1,
                                       expectedBefore: old.1, expected: new.1))
        }
        changes.sort { ($0.sheet, $0.column, $0.row) < ($1.sheet, $1.column, $1.row) }
        // Consecutive cells share one range read/write; no selection or window activation is needed.
        var blocks: [[ExcelChange]] = []
        for change in changes {
            if let last = blocks.last?.last, last.sheet == change.sheet, last.column == change.column,
               last.row + 1 == change.row, last.beforeKind == change.beforeKind, last.afterKind == change.afterKind {
                blocks[blocks.count - 1].append(change)
            } else { blocks.append([change]) }
        }
        let matrix: ([String]) -> String = { "{" + $0.map { "{\($0)}" }.joined(separator: ",") + "}" }
        var prepare = "", writes = "", verify = "", rollback = ""
        for (index, block) in blocks.enumerated() {
            let first = block.first!, last = block.last!, name = first.address == last.address ? first.address : "\(first.address):\(last.address)"
            let ref = "r\(index)"
            // Excel returns a scalar for one cell and a matrix for a multi-cell range.
            let old = block.count == 1 ? first.before : matrix(block.map(\.before))
            let new = block.count == 1 ? first.after : matrix(block.map(\.after))
            let expectedBefore = block.count == 1 ? first.expectedBefore : matrix(block.map(\.expectedBefore))
            let expected = block.count == 1 ? first.expected : matrix(block.map(\.expected))
            let beforeProperty = ["number", "boolean"].contains(first.beforeKind) ? "value2" : "formula"
            let afterProperty = ["number", "boolean"].contains(first.afterKind) ? "value2" : "formula"
            let beforeMismatch = first.beforeKind == "formula" ? "not my sameFormula(formula of \(ref), \(expectedBefore))" : "(\(beforeProperty) of \(ref)) is not \(expectedBefore)"
            let afterMismatch = first.afterKind == "formula" ? "not my sameFormula(formula of \(ref), \(expected))" : "(\(afterProperty) of \(ref)) is not \(expected)"
            prepare += """
            set \(ref) to range \(quoted(name)) of worksheet \(quoted(first.sheet)) of d
            if (merge cells of \(ref)) or (has array of \(ref)) then return "pending:合并单元格或数组公式需要完整刷新，请重新打开文件。"
            considering case
                if \(beforeMismatch) then return \(quoted("pending:\(first.sheet)!\(name) 在执行期间发生变化，已保留。请处理这些编辑后重新打开文件。"))
            end considering
            if (has formula of \(ref)) is not \(first.beforeKind == "formula" ? "true" : "false") then return "pending:目标单元格公式类型发生变化，已保留。"

            """
            writes += "set written to \(index + 1)\nset \(afterProperty) of \(ref) to \(new)\n"
            verify += """
            considering case
                if \(afterMismatch) then error \(quoted("\(first.sheet)!\(name) 同步结果未确认"))
            end considering
            if (has formula of \(ref)) is not \(first.afterKind == "formula" ? "true" : "false") then error "同步后公式类型未确认"

            """
            rollback = """
            if written >= \(index + 1) then
                try
                    set \(beforeProperty) of \(ref) to \(old)
                on error
                    set rollbackFailed to true
                end try
            end if

            """ + rollback
        }
        let result = try script("""
        tell application id "com.microsoft.Excel"
            set matches to every workbook whose full name is \(quoted(live))
            if (count matches) is 0 then return "closed"
            if (count matches) is not 1 then error "工作簿窗口身份不明确"
            set d to item 1 of matches
            \(prepare)
            set updating to screen updating
            set written to 0
            try
                set screen updating to false
                \(writes)
                \(verify)
                save d
                if not (saved of d) then error "Excel 未保存同步结果"
            on error errorText number errorCode
                set rollbackFailed to false
                \(rollback)
                set screen updating to updating
                if rollbackFailed then return "pending:同步失败，部分窗口内容未能恢复；磁盘中的修改已保留，请检查原应用后重新打开文件。" & errorText
                return "pending:同步失败，窗口内容已恢复，磁盘中的修改已保留。请检查原应用后重新打开文件。" & errorText
            end try
            set screen updating to updating
            return "refreshed"
        end tell
        """, timeout: 60, prelude: formulaComparison).stringValue ?? ""
        if result.hasPrefix("pending:") { return ["status": "pending", "reason": "conflict", "error": String(result.dropFirst(8))] }
        guard result == "refreshed" || result == "closed" else { try fail("Excel 未确认同步结果") }
        if result == "refreshed" { try checkpointWorkbook(path) }
        else { workbookSnapshots.removeValue(forKey: path) }
        return ["status": "refreshed", "method": result == "closed" ? "closed" : "inPlace"]
    }
}
